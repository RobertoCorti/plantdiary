const assert = require("node:assert/strict");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { test } = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

const js = ts.transpileModule(fs.readFileSync("src/lib/plantCreation.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

const photo = "user-a/first.jpg";
const weather = { temperature: 19, humidity: 80, precipitation: 0 };
const plant = {
  name: "Fern",
  species: null,
  location: null,
  photo_url: null,
  watering_frequency_days: null,
  last_watered_at: null,
  aiAnalysis: null,
};

function setup({ files = new Map(), platform = "ios", account = "user-a",
  homeWeather = weather, failWrite = false, failMove = false, failDelete = false,
  failPhotoHandoff = false } = {}) {
  const calls = [];
  let captureCount = 0;
  let reply;
  const exports = {};
  vm.runInNewContext(js, {
    exports,
    localStorage: {
      getItem: (key) => files.get(key) ?? null,
      setItem: (key, value) => files.set(key, value),
      removeItem: (key) => files.delete(key),
    },
    require(name) {
      if (name === "react-native") return { Platform: { OS: platform } };
      if (name === "expo-crypto") return { randomUUID };
      if (name === "./events") return {
        captureWeather: async () => { captureCount++; return homeWeather; },
      };
      if (name === "./initialPlantPhoto") return {
        clearInitialPhoto: async () => {
          assert.ok(JSON.parse([...files.values()][0]).p_plant_id);
          if (failPhotoHandoff) throw new Error("Cannot clear the photo selection yet");
        },
      };
      if (name === "expo-file-system/legacy") return {
        documentDirectory: "file:///test/",
        getInfoAsync: async (path) => ({ exists: files.has(path) }),
        readAsStringAsync: async (path) => files.get(path),
        writeAsStringAsync: async (path, value) => {
          if (failWrite) throw new Error("Cannot persist pending creation");
          files.set(path, value);
        },
        moveAsync: async ({ from, to }) => {
          if (failMove) throw new Error("Cannot finalize pending creation");
          files.set(to, files.get(from));
          files.delete(from);
        },
        deleteAsync: async (path) => {
          if (failDelete) throw new Error("Cannot clear pending creation");
          files.delete(path);
        },
      };
      throw new Error("Unexpected module: " + name);
    },
  });
  const db = {
    auth: { getSession: async () => ({
      data: { session: { user: { id: account }, access_token: "account-token" } },
      error: null,
    }) },
    rpc(name, payload) {
      return {
        single() {
          return {
            async setHeader(header, token) {
              calls.push({ name, payload: JSON.parse(JSON.stringify(payload)), header, token });
              assert.equal(JSON.parse([...files.values()][0]).p_plant_id, payload.p_plant_id);
              return reply ?? { data: { id: payload.p_plant_id, user_id: account }, error: null };
            },
          };
        },
      };
    },
  };
  return { ...exports, db, calls, files, captured: () => captureCount,
    respondWith: (result) => { reply = result; } };
}

test("name-only creation submits once with unknown fields null", async () => {
  const s = setup();
  const saved = await s.savePlantCreation(s.db, "user-a", { ...plant, name: "  Fern  " });
  assert.equal(s.calls.length, 1);
  assert.deepEqual(s.calls[0], {
    name: "create_plant_with_initial_event",
    payload: {
      p_plant_id: saved.id, p_name: "Fern", p_species: null, p_location: null,
      p_photo_path: null, p_watering_frequency_days: null, p_last_watered_at: null,
      p_ai_analysis: null, p_weather: null,
    },
    header: "Authorization", token: "Bearer account-token",
  });
  assert.equal(s.captured(), 0);
  assert.equal(await s.pendingPlantName("user-a"), null);
});

test("photo payload keeps analysis, home weather, and known care fields", async () => {
  const s = setup();
  const lastWatered = "2026-09-06T12:00:00Z";
  const analysis = JSON.stringify({ species: "Nephrolepis exaltata" });
  await s.savePlantCreation(s.db, "user-a", {
    ...plant, species: " Boston fern ", location: " Living room ",
    photo_url: photo, aiAnalysis: analysis,
    last_watered_at: lastWatered, watering_frequency_days: 7,
  });
  const payload = s.calls[0].payload;
  assert.equal(payload.p_species, "Boston fern");
  assert.equal(payload.p_location, "Living room");
  assert.equal(payload.p_photo_path, photo);
  assert.equal(payload.p_ai_analysis, analysis);
  assert.deepEqual(payload.p_weather, weather);
  assert.equal(payload.p_last_watered_at, lastWatered);
  assert.equal(payload.p_watering_frequency_days, 7);
  assert.equal(s.captured(), 1);
});

for (const platform of ["ios", "android", "web"]) {
  test(platform + " can recover the same creation after losing the response and restarting", async () => {
    const first = setup({ platform, homeWeather: null });
    first.respondWith({ data: null, error: new Error("response lost") });
    await assert.rejects(first.savePlantCreation(first.db, "user-a", { ...plant, photo_url: photo }),
      /response lost/);

    const restarted = setup({ platform, files: first.files });
    assert.equal(await restarted.pendingPlantName("user-a"), "Fern");
    assert.equal(await restarted.pendingPlantName("user-b"), null);
    await restarted.savePlantCreation(restarted.db, "user-a");
    assert.deepEqual(restarted.calls[0], first.calls[0]);
    assert.equal(restarted.captured(), 0);
    assert.equal(await restarted.pendingPlantName("user-a"), null);
  });
}

test("blank name and failures to persist the draft prevent any RPC", async () => {
  const clean = setup();
  await assert.rejects(clean.savePlantCreation(clean.db, "user-a", { ...plant, name: " " }), /name/);
  assert.equal(clean.calls.length, 0);
  for (const options of [{ failWrite: true }, { failMove: true }]) {
    const s = setup(options);
    await assert.rejects(s.savePlantCreation(s.db, "user-a", plant), /pending creation/);
    assert.equal(s.calls.length, 0);
    assert.equal(await s.pendingPlantName("user-a"), null);
  }
});

test("same-account double submission shares one request", async () => {
  const s = setup();
  const first = s.savePlantCreation(s.db, "user-a", plant);
  const second = s.savePlantCreation(s.db, "user-a", plant);
  assert.equal(first, second);
  await first;
  assert.equal(s.calls.length, 1);
});

test("photo selection is handed off only after persisting the pending creation", async () => {
  const first = setup({ failPhotoHandoff: true });
  await assert.rejects(first.savePlantCreation(first.db, "user-a", { ...plant, photo_url: photo }),
    /photo selection/);
  assert.equal(first.calls.length, 0);
  const restarted = setup({ files: first.files });
  await restarted.savePlantCreation(restarted.db, "user-a");
  assert.equal(restarted.calls[0].payload.p_photo_path, photo);
});

test("account switching blocks submission and leaves the original action pending", async () => {
  const s = setup({ account: "user-b" });
  await assert.rejects(s.savePlantCreation(s.db, "user-a", plant), /same account/);
  assert.equal(s.calls.length, 0);
  assert.equal(await s.pendingPlantName("user-a"), "Fern");
});

test("an invalid confirmation or failed local cleanup leaves the original action pending", async () => {
  const s = setup();
  s.respondWith({ data: null, error: null });
  await assert.rejects(s.savePlantCreation(s.db, "user-a", plant), /confirm/);
  const retry = setup({ files: s.files, failDelete: true });
  await assert.rejects(retry.savePlantCreation(retry.db, "user-a"), /clear/);
  const restarted = setup({ files: s.files });
  await restarted.savePlantCreation(restarted.db, "user-a");
  assert.deepEqual(restarted.calls[0], s.calls[0]);
});
