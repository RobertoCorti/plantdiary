const assert = require("node:assert/strict");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { test } = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

function transpile(path) {
  return ts.transpileModule(fs.readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

const js = transpile("src/lib/initialPlantPhoto.ts");
const uploadJs = transpile("src/lib/plantPhotoUpload.ts");
const cameraUri = "file:///cache/camera.jpg";
const session = { user: { id: "user-a" }, access_token: "account-token" };

function setup({ files = new Map(), keys = new Map(), replies = [], failPersist = false,
  platform = "ios", account = session.user.id, rpcReplies = [], webStorage = {} } = {}) {
  const calls = [];
  const rpcCalls = [];
  const timeline = [];
  const exports = {};
  const context = {
    exports, AbortController, setTimeout, clearTimeout,
    localStorage: Object.assign(webStorage, {
      setItem(key, value) { this[key] = value; },
      removeItem(key) { delete this[key]; },
    }),
    process: { env: { EXPO_PUBLIC_SUPABASE_URL: "https://example.test" } },
    FormData: class {
      append(field, value, name) { this.part = { field, value, name }; }
    },
    XMLHttpRequest: class {
      headers = {};
      open(method, url) { this.method = method; this.url = url; }
      setRequestHeader(name, value) { this.headers[name] = value; }
      send(body) {
        timeline.push(this.method);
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
      if (name === "./plantPhotoUpload") {
        const uploadExports = {};
        vm.runInNewContext(uploadJs, { ...context, exports: uploadExports });
        return uploadExports;
      }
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
        readDirectoryAsync: async (directory) => [...files.keys()]
          .filter((path) => path.startsWith(directory))
          .map((path) => path.slice(directory.length)),
        copyAsync: async ({ from, to }) => files.set(to, from),
        deleteAsync: async (path) => files.delete(path),
        getInfoAsync: async (path) => ({ exists: files.has(path) }),
        readAsStringAsync: async (path) => files.get(path),
        writeAsStringAsync: async (path, value) => files.set(path, value),
      };
      throw new Error("Unexpected module: " + name);
    },
  };
  vm.runInNewContext(js, context);
  const db = {
    auth: { getSession: async () => ({ data: {
      session: { ...session, user: { id: account } },
    }, error: null }) },
    rpc(name, payload) {
      return {
        setHeader(header, token) {
          timeline.push(name);
          rpcCalls.push({ name, path: payload.p_object_path, header, token });
          const reply = Promise.resolve(rpcReplies.shift() ?? { data: true, error: null });
          reply.abortSignal = () => reply;
          return reply;
        },
      };
    },
  };
  return { ...exports, calls, db, files, keys, rpcCalls, timeline, webStorage };
}

test("a photo is copied and its account-specific path survives a restart", async () => {
  const first = setup();
  const draft = await first.prepareInitialPhoto(session.user.id, cameraUri);
  assert.match(draft.path, /^user-a\/initial-[0-9a-f-]{36}\.jpg$/);
  assert.equal(first.files.get(draft.uri), cameraUri);
  const restarted = setup({ keys: first.keys, files: first.files });
  assert.equal((await restarted.readInitialPhoto("user-a")).path, draft.path);
  assert.equal(await restarted.readInitialPhoto("user-b"), null);
});

test("a failed local write prevents upload and keeps the replaced path queued", async () => {
  const first = setup();
  const previous = await first.prepareInitialPhoto("user-a", cameraUri);
  const restarted = setup({ keys: first.keys, files: first.files, failPersist: true });
  await assert.rejects(restarted.prepareInitialPhoto("user-a", cameraUri), /persist/);
  assert.ok(restarted.files.has(previous.uri));
  assert.equal(await restarted.readInitialPhoto("user-a"), null);
  assert.ok([...restarted.files.keys()].some((path) => path.includes("discard-initial-photo")));
  assert.equal(restarted.calls.length, 0);
});

test("a new selection uses a new path and releases the previous local files", async () => {
  const s = setup();
  const first = await s.prepareInitialPhoto("user-a", cameraUri);
  await s.savePhotoIdentification(first, { analysis: null });
  const next = await s.prepareInitialPhoto("user-a", cameraUri);
  assert.notEqual(first.path, next.path);
  assert.ok(s.files.has(next.uri));
  assert.ok(!s.files.has(first.uri));
  assert.ok([...s.files.keys()].some((path) => path.includes("discard-initial-photo")));
});

test("lost POST response confirms the exact path without another upload", async () => {
  const s = setup({ replies: ["timeout", 200] });
  const draft = await s.prepareInitialPhoto("user-a", cameraUri);
  await s.uploadInitialPhoto(s.db, session, draft, false);
  assert.deepEqual(s.timeline, ["reserve_initial_plant_photo", "POST", "HEAD"]);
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
  await restarted.uploadInitialPhoto(restarted.db, session, draft, true);
  assert.deepEqual(restarted.calls.map(({ method }) => method), ["HEAD"]);
});

test("restart uploads a missing object to the original path", async () => {
  const first = setup({ replies: ["timeout", 404] });
  const original = await first.prepareInitialPhoto("user-a", cameraUri);
  await assert.rejects(first.uploadInitialPhoto(first.db, session, original, false), /confirmed/);
  const restarted = setup({ files: first.files, keys: first.keys, replies: [404, 200] });
  const draft = await restarted.readInitialPhoto("user-a");
  await restarted.uploadInitialPhoto(restarted.db, session, draft, true);
  assert.deepEqual(restarted.calls.map(({ method }) => method), ["HEAD", "POST"]);
  assert.equal(restarted.calls[1].url, first.calls[0].url);
  assert.equal(restarted.calls[1].body.part.value.uri, original.uri);
});

test("authorization and account failures do not trigger another POST", async () => {
  const s = setup({ replies: [403] });
  const draft = await s.prepareInitialPhoto("user-a", cameraUri);
  await assert.rejects(s.uploadInitialPhoto(s.db, session, draft, true), /check/);
  await assert.rejects(s.uploadInitialPhoto(s.db, { ...session, user: { id: "user-b" } }, draft, true),
    /same account/);
  assert.deepEqual(s.calls.map(({ method }) => method), ["HEAD"]);
});

test("local analysis and photo are released when the draft is handed off", async () => {
  const first = setup();
  const draft = await first.prepareInitialPhoto("user-a", cameraUri);
  await first.savePhotoIdentification(draft, { analysis: { species: "Pothos" } });
  const restarted = setup({ keys: first.keys, files: first.files });
  assert.equal((await restarted.readPhotoIdentification(draft)).analysis.species, "Pothos");
  await restarted.clearInitialPhoto("user-a", draft.path);
  await restarted.clearInitialPhoto("user-a", draft.path);
  assert.equal(await restarted.readInitialPhoto("user-a"), null);
  assert.equal(restarted.files.size, 0);
});

test("web uses the selected browser file and can retry in the open form", async () => {
  const s = setup({ platform: "web", replies: [404, 200] });
  const file = { name: "plant.png" };
  const draft = await s.prepareInitialPhoto("user-a", "blob:preview", file);
  await s.uploadInitialPhoto(s.db, session, draft, true);
  assert.equal(s.calls[1].body.part.value, file);
  assert.match(draft.path, /\.png$/);
  assert.equal(await s.readInitialPhoto("user-a"), null);
});

test("failed reservation makes no Storage request", async () => {
  const s = setup({ rpcReplies: [{ error: new Error("offline") }] });
  const draft = await s.prepareInitialPhoto("user-a", cameraUri);
  await assert.rejects(s.uploadInitialPhoto(s.db, session, draft, false), /offline/);
  assert.deepEqual(s.timeline, ["reserve_initial_plant_photo"]);
});

test("discard persists offline and is retried after restart with the original path", async () => {
  const first = setup({ rpcReplies: [{ error: new Error("offline") }] });
  const draft = await first.prepareInitialPhoto("user-a", cameraUri);
  const notifications = [];
  const unsubscribe = first.onInitialPhotoDiscard((owner) => {
    assert.ok([...first.files.keys()].some((path) => path.includes("discard-initial-photo")));
    notifications.push(owner);
  });
  await first.discardInitialPhoto("user-a", draft.path);
  unsubscribe();
  assert.deepEqual(notifications, ["user-a"]);
  assert.equal(await first.readInitialPhoto("user-a"), null);
  assert.equal(await first.resumeInitialPhotoDiscards(first.db, "user-a"), true);
  assert.deepEqual(first.timeline, ["reserve_initial_plant_photo"]);

  const restarted = setup({ files: first.files, keys: first.keys });
  assert.equal(await restarted.resumeInitialPhotoDiscards(restarted.db, "user-a"), false);
  assert.deepEqual(restarted.timeline, ["reserve_initial_plant_photo", "discard_initial_plant_photo"]);
  assert.ok(restarted.rpcCalls.every(({ path, token }) =>
    path === draft.path && token === "Bearer account-token"));
  assert.equal(restarted.files.size, 0);
});

test("discard survives a lost response and accepts an already-closed reservation", async () => {
  const first = setup({ rpcReplies: [{ error: null }, { error: new Error("lost response") }] });
  const draft = await first.prepareInitialPhoto("user-a", cameraUri);
  await first.clearInitialPhoto("user-a", null);
  assert.equal(await first.resumeInitialPhotoDiscards(first.db, "user-a"), true);
  const restarted = setup({
    files: first.files, keys: first.keys,
    rpcReplies: [{ error: { code: "22023" } }, { data: true, error: null }],
  });
  assert.equal(await restarted.resumeInitialPhotoDiscards(restarted.db, "user-a"), false);
  assert.deepEqual(restarted.timeline, ["reserve_initial_plant_photo", "discard_initial_plant_photo"]);
  assert.equal(restarted.rpcCalls[1].path, draft.path);
  assert.equal(restarted.files.size, 0);
});

test("a replacement stays selected while the older path is reconciled", async () => {
  const s = setup();
  const old = await s.prepareInitialPhoto("user-a", cameraUri);
  const replacement = await s.prepareInitialPhoto("user-a", cameraUri);
  assert.equal(await s.resumeInitialPhotoDiscards(s.db, "user-a"), false);
  assert.ok(s.rpcCalls.every(({ path }) => path === old.path));
  assert.equal((await s.readInitialPhoto("user-a")).path, replacement.path);
});

test("another signed-in account cannot submit saved discards", async () => {
  const s = setup({ account: "user-b" });
  const draft = await s.prepareInitialPhoto("user-a", cameraUri);
  await s.discardInitialPhoto("user-a", draft.path);
  assert.equal(await s.resumeInitialPhotoDiscards(s.db, "user-a"), true);
  assert.equal(await s.resumeInitialPhotoDiscards(s.db, "user-b"), false);
  assert.equal(s.rpcCalls.length, 0);
});

test("browser discard markers survive a page reload", async () => {
  const first = setup({ platform: "web" });
  const draft = await first.prepareInitialPhoto("user-a", "blob:preview", { name: "plant.png" });
  await first.discardInitialPhoto("user-a", draft.path);
  const restarted = setup({ platform: "web", webStorage: first.webStorage });
  assert.equal(await restarted.resumeInitialPhotoDiscards(restarted.db, "user-a"), false);
  assert.deepEqual(restarted.timeline, ["reserve_initial_plant_photo", "discard_initial_plant_photo"]);
  assert.equal(restarted.rpcCalls[1].path, draft.path);
});
