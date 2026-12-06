const assert = require("node:assert/strict");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { test } = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

const js = ts.transpileModule(fs.readFileSync("src/lib/initialPlantPhoto.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const cameraUri = "file:///cache/camera.jpg";
const session = { user: { id: "user-a" }, access_token: "account-token" };

function setup({ files = new Map(), keys = new Map(), replies = [], failPersist = false,
  platform = "ios" } = {}) {
  const calls = [];
  const exports = {};
  vm.runInNewContext(js, {
    exports,
    process: { env: { EXPO_PUBLIC_SUPABASE_URL: "https://example.test" } },
    FormData: class {
      append(field, value, name) { this.part = { field, value, name }; }
    },
    XMLHttpRequest: class {
      headers = {};
      open(method, url) { this.method = method; this.url = url; }
      setRequestHeader(name, value) { this.headers[name] = value; }
      send(body) {
        calls.push({ method: this.method, url: this.url, headers: this.headers, body });
        const response = replies.shift();
        if (typeof response === "number") {
          this.status = response;
          this.onload();
        } else {
          this.ontimeout();
        }
      }
    },
    require(name) {
      if (name === "react-native") return { Platform: { OS: platform } };
      if (name === "expo-crypto") return { randomUUID };
      if (name === "expo-secure-store") return {
        getItemAsync: async (key) => keys.get(key) ?? null,
        setItemAsync: async (key, value) => {
          if (failPersist) throw new Error("Cannot persist photo path");
          keys.set(key, value);
        },
        deleteItemAsync: async (key) => keys.delete(key),
      };
      if (name === "expo-file-system/legacy") return {
        documentDirectory: "file:///documents/",
        copyAsync: async ({ from, to }) => files.set(to, from),
        deleteAsync: async (path) => files.delete(path),
        getInfoAsync: async (path) => ({ exists: files.has(path) }),
        readAsStringAsync: async (path) => files.get(path),
        writeAsStringAsync: async (path, value) => files.set(path, value),
      };
      throw new Error("Unexpected module: " + name);
    },
  });
  return { ...exports, calls, files, keys };
}

test("a photo is copied and its account-specific path survives a restart", async () => {
  const first = setup();
  const draft = await first.prepareInitialPhoto(session.user.id, cameraUri);
  assert.match(draft.path, /^user-a\/[0-9a-f-]{36}\.jpg$/);
  assert.equal(first.files.get(draft.uri), cameraUri);
  const restarted = setup({ keys: first.keys, files: first.files });
  assert.equal((await restarted.readInitialPhoto("user-a")).path, draft.path);
  assert.equal(await restarted.readInitialPhoto("user-b"), null);
});

test("a failed local write prevents upload and preserves the previous selection", async () => {
  const first = setup();
  const previous = await first.prepareInitialPhoto("user-a", cameraUri);
  const restarted = setup({ keys: first.keys, files: first.files, failPersist: true });
  await assert.rejects(restarted.prepareInitialPhoto("user-a", cameraUri), /persist/);
  assert.deepEqual([...restarted.files.keys()], [previous.uri]);
  assert.equal((await restarted.readInitialPhoto("user-a")).path, previous.path);
  assert.equal(restarted.calls.length, 0);
});

test("a new selection uses a new path and releases the previous local files", async () => {
  const s = setup();
  const first = await s.prepareInitialPhoto("user-a", cameraUri);
  await s.savePhotoIdentification(first, { analysis: null });
  const next = await s.prepareInitialPhoto("user-a", cameraUri);
  assert.notEqual(first.path, next.path);
  assert.deepEqual([...s.files.keys()], [next.uri]);
});

test("lost POST response confirms the exact path without another upload", async () => {
  const s = setup({ replies: ["timeout", 200] });
  const draft = await s.prepareInitialPhoto("user-a", cameraUri);
  await s.uploadInitialPhoto(session, draft, false);
  assert.deepEqual(s.calls.map(({ method }) => method), ["POST", "HEAD"]);
  assert.equal(s.calls[0].url, s.calls[1].url);
  assert.equal(s.calls[0].headers["x-upsert"], "false");
  assert.equal(s.calls[0].headers.Authorization, "Bearer account-token");
  assert.equal(s.calls[0].body.part.value.uri, draft.uri);
  assert.equal(s.calls[0].body.part.value.type, "image/jpeg");
});

test("restart skips upload when the exact object already exists", async () => {
  const first = setup();
  await first.prepareInitialPhoto("user-a", cameraUri);
  const restarted = setup({ files: first.files, keys: first.keys, replies: [200] });
  const draft = await restarted.readInitialPhoto("user-a");
  await restarted.uploadInitialPhoto(session, draft, true);
  assert.deepEqual(restarted.calls.map(({ method }) => method), ["HEAD"]);
});

test("restart uploads a missing object to the original path", async () => {
  const first = setup({ replies: ["timeout", 404] });
  const original = await first.prepareInitialPhoto("user-a", cameraUri);
  await assert.rejects(first.uploadInitialPhoto(session, original, false), /confirmed/);
  const restarted = setup({ files: first.files, keys: first.keys, replies: [404, 200] });
  const draft = await restarted.readInitialPhoto("user-a");
  await restarted.uploadInitialPhoto(session, draft, true);
  assert.deepEqual(restarted.calls.map(({ method }) => method), ["HEAD", "POST"]);
  assert.equal(restarted.calls[1].url, first.calls[0].url);
  assert.equal(restarted.calls[1].body.part.value.uri, original.uri);
});

test("authorization and account failures do not trigger another POST", async () => {
  const s = setup({ replies: [403] });
  const draft = await s.prepareInitialPhoto("user-a", cameraUri);
  await assert.rejects(s.uploadInitialPhoto(session, draft, true), /check/);
  await assert.rejects(s.uploadInitialPhoto({ ...session, user: { id: "user-b" } }, draft, true),
    /same account/);
  assert.deepEqual(s.calls.map(({ method }) => method), ["HEAD"]);
});

test("local analysis and photo are released when the draft is handed off", async () => {
  const first = setup();
  const draft = await first.prepareInitialPhoto("user-a", cameraUri);
  await first.savePhotoIdentification(draft, { analysis: { species: "Pothos" } });
  const restarted = setup({ keys: first.keys, files: first.files });
  assert.equal((await restarted.readPhotoIdentification(draft)).analysis.species, "Pothos");
  await restarted.clearInitialPhoto("user-a");
  await restarted.clearInitialPhoto("user-a");
  assert.equal(await restarted.readInitialPhoto("user-a"), null);
  assert.equal(restarted.files.size, 0);
});

test("web uses the selected browser file and can retry in the open form", async () => {
  const s = setup({ platform: "web", replies: [404, 200] });
  const file = { name: "plant.png" };
  const draft = await s.prepareInitialPhoto("user-a", "blob:preview", file);
  await s.uploadInitialPhoto(session, draft, true);
  assert.equal(s.calls[1].body.part.value, file);
  assert.match(draft.path, /\.png$/);
  assert.equal(await s.readInitialPhoto("user-a"), null);
});
