const assert = require("node:assert/strict");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { test } = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

const js = ts.transpileModule(fs.readFileSync("src/lib/photoCheckIn.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const input = {
  uri: "file:///cache/camera.JPG",
  capturedAt: "2026-12-06T09:00:00Z",
  notes: "Morning light",
  plant: { name: "Fern", species: null },
  previous_events: [{ event_type: "watered", created_at: "2026-12-05", notes: null, ai_analysis: null }],
};
const analysis = { status: "healthy", observations: "New leaf", recommended_action: null };
const weather = { temperature: 20, humidity: 45, precipitation: 0 };

function setup(state = {
  files: new Map(), uploaded: new Set(), saved: new Map(), calls: [], owner: "owner", weather,
}, platform = "ios") {
  const exports = {};
  vm.runInNewContext(js, {
    exports, AbortController, setTimeout, clearTimeout,
    process: { env: { EXPO_PUBLIC_SUPABASE_URL: "https://example.test" } },
    async fetch(url, request) {
      assert.equal(url, "https://example.test/functions/v1/analyze-plant");
      assert.equal(request.headers.Authorization, "Bearer token");
      state.calls.push(["analysis", JSON.parse(request.body)]);
      return { ok: !state.failAnalysis, status: 502, text: async () => "AI unavailable",
        json: async () => analysis };
    },
    require(name) {
      if (name === "react-native") return { Platform: { OS: platform } };
      if (name === "expo-crypto") return { randomUUID };
      if (name === "./logger") return { log: { warn() {} } };
      if (name === "./events") return { captureWeather: async () => {
        state.calls.push(["weather"]);
        return state.weather;
      } };
      if (name === "./plantPhotoUpload") return { uploadPlantPhoto: async (session, photo, retry) => {
        assert.equal(session.user.id, "owner");
        assert.ok(state.files.has(photo.uri));
        state.calls.push(["upload", photo.path, retry]);
        if (retry && state.uploaded.has(photo.path)) return;
        state.uploaded.add(photo.path);
        if (state.loseUpload) throw new Error("upload response lost");
      } };
      if (name === "expo-file-system/legacy") return {
        documentDirectory: "file:///documents/",
        readDirectoryAsync: async (directory) => [...state.files.keys()]
          .filter((name) => name.startsWith(directory))
          .map((name) => name.slice(directory.length)),
        getInfoAsync: async (path) => ({ exists: state.files.has(path) }),
        readAsStringAsync: async (path) => state.files.get(path),
        copyAsync: async ({ from, to }) => state.files.set(to, from),
        writeAsStringAsync: async (path, value) => {
          if (state.failWrite || (state.failAnalysisWrite && path.endsWith(".analysis.json.tmp"))) {
            throw new Error("local write failed");
          }
          state.files.set(path, value);
        },
        moveAsync: async ({ from, to }) => {
          assert.ok(!state.files.has(to), "a retained snapshot must never be replaced");
          state.files.set(to, state.files.get(from));
          state.files.delete(from);
        },
        deleteAsync: async (path) => {
          if (state.failCleanup) throw new Error("local cleanup failed");
          state.files.delete(path);
        },
      };
      throw new Error("Unexpected module: " + name);
    },
  });
  const db = {
    auth: { getSession: async () => ({ data: { session: {
      user: { id: state.owner }, access_token: "token",
    } }, error: null }) },
    rpc(name, payload) {
      const query = {
        single() { return query; },
        setHeader(key, value) {
          const reply = submit(key, value);
          reply.abortSignal = () => reply;
          return reply;
        },
      };
      async function submit(key, value) {
        assert.equal(key, "Authorization");
        assert.equal(value, "Bearer token");
        const args = JSON.parse(JSON.stringify(payload));
        state.calls.push([name, args]);
        if (name === "reserve_plant_photo") {
          if (state.offline) return { error: new Error("offline") };
          if (state.discarded?.has(args.p_object_path)) return { error: { code: "22023" } };
          return {};
        }
        if (name === "discard_plant_photo") {
          if ([...state.saved.values()].some(({ event }) => event.photo_url === args.p_object_path)) {
            return { data: false };
          }
          state.discarded ??= new Set();
          state.discarded.add(args.p_object_path);
          return state.loseDiscard ? { error: new Error("discard response lost") } : { data: true };
        }
        assert.equal(name, "record_photo_check_in");
        if (state.failSave) return { error: new Error("save failed") };
        const previous = state.saved.get(args.p_event_id);
        if (previous) assert.deepEqual(args, previous.args);
        const event = previous?.event ?? {
          id: args.p_event_id, plant_id: args.p_plant_id, user_id: state.owner, event_type: "photo",
          photo_url: args.p_photo_path, ai_analysis: args.p_ai_analysis, created_at: args.p_captured_at,
          notes: args.p_notes, weather: args.p_weather,
        };
        state.saved.set(event.id, { args, event });
        return state.loseSave ? { error: new Error("save response lost") } : { data: event };
      }
      return query;
    },
  };
  return {
    state,
    save: (draft, plant = "plant") => exports.savePhotoCheckIn(db, "owner", plant, draft),
    pending: (plant = "plant") => exports.hasPendingPhotoCheckIn("owner", plant),
    discard: () => exports.discardPendingPhotoCheckIn("owner", "plant"),
    resumeDiscards: (owner = "owner") => exports.resumePhotoCheckInDiscards(db, owner),
    onDiscard: exports.onPhotoCheckInDiscard,
  };
}

test("a lost upload resumes with the same local photo, original context, time and weather", async () => {
  const first = setup();
  first.state.loseUpload = true;
  await assert.rejects(first.save(input), /upload response lost/);
  assert.equal(await first.pending(), true);
  assert.equal(await first.pending("other"), false);
  const restarted = setup(first.state, "android");
  await assert.rejects(restarted.save(input), /Resume the pending check-in/);
  first.state.weather = null;
  const { event } = await restarted.save();
  const uploads = first.state.calls.filter(([name]) => name === "upload");
  assert.deepEqual(uploads, [["upload", event.photo_url, false], ["upload", event.photo_url, true]]);
  assert.match(event.photo_url, /^owner\/check-in-[0-9a-f-]{36}\.jpg$/);
  assert.equal(event.created_at, input.capturedAt);
  assert.equal(event.notes, input.notes);
  assert.deepEqual(event.weather, weather);
  assert.deepEqual(first.state.calls.find(([name]) => name === "analysis")[1], {
    plant: input.plant, previous_events: input.previous_events, photo_path: event.photo_url,
  });
  assert.equal(await restarted.pending(), false);
  assert.equal(first.state.files.size, 0);
});

test("analysis failure leaves a resumable upload and missing weather permits saving", async () => {
  const first = setup();
  first.state.weather = null;
  first.state.failAnalysis = true;
  await assert.rejects(first.save(input), /Analysis failed/);
  assert.equal(first.state.saved.size, 0);
  assert.equal(await first.pending(), true);
  first.state.failAnalysis = false;
  const restarted = setup(first.state);
  const { event } = await restarted.save();
  assert.equal(event.weather, null);
  assert.equal(first.state.uploaded.size, 1);
});

for (const failure of ["failSave", "loseSave"]) {
  test(`restart after ${failure} submits the identical payload without repeating analysis`, async () => {
    const first = setup();
    first.state[failure] = true;
    await assert.rejects(first.save(input), /save.*failed|save response lost/);
    const previousCalls = first.state.calls.length;
    first.state[failure] = false;
    const restarted = setup(first.state);
    const { event } = await restarted.save();
    assert.equal(first.state.saved.size, 1);
    assert.deepEqual(JSON.parse(event.ai_analysis), analysis);
    const retry = first.state.calls.slice(previousCalls);
    assert.deepEqual(retry, [first.state.calls.find(([name]) => name === "record_photo_check_in")]);
  });
}

test("a local write failure stops the upload or save at the respective boundary", async () => {
  const s = setup();
  s.state.failWrite = true;
  await assert.rejects(s.save(input), /local write failed/);
  assert.deepEqual(s.state.calls, []);
  s.state.failWrite = false;
  s.state.failAnalysisWrite = true;
  await assert.rejects(s.save(input), /local write failed/);
  assert.equal(s.state.saved.size, 0);
  assert.equal(await s.pending(), true);
  s.state.failAnalysisWrite = false;
  await setup(s.state).save();
  assert.equal(s.state.saved.size, 1);
});

test("local cleanup failure preserves server success and a safe retry", async () => {
  const s = setup();
  s.state.failCleanup = true;
  const { event } = await s.save(input);
  assert.equal(await s.pending(), true);
  s.state.failCleanup = false;
  assert.equal((await setup(s.state).save()).event.id, event.id);
  assert.equal(s.state.saved.size, 1);
  assert.equal(await s.pending(), false);
});

test("a second account cannot submit the original account's pending check-in", async () => {
  const s = setup();
  s.state.failAnalysis = true;
  await assert.rejects(s.save(input), /Analysis failed/);
  const previousCalls = s.state.calls.length;
  s.state.owner = "other";
  await assert.rejects(setup(s.state).save(), /same account/);
  assert.equal(s.state.calls.length, previousCalls);
  assert.equal(await s.pending(), true);
});

test("offline discard survives restart and retires the original upload path", async () => {
  const first = setup();
  first.state.failAnalysis = true;
  await assert.rejects(first.save(input), /Analysis failed/);
  const oldPath = [...first.state.uploaded][0];
  const notified = [];
  const unsubscribe = first.onDiscard((owner) => notified.push(owner));
  first.state.offline = true;
  await first.discard();
  unsubscribe();
  assert.deepEqual(notified, ["owner"]);
  assert.equal(await first.pending(), false);
  assert.equal(await first.resumeDiscards(), true);
  await assert.rejects(first.save(), /no pending photo/);

  first.state.offline = false;
  const restarted = setup(first.state);
  assert.equal(await restarted.resumeDiscards(), false);
  assert.deepEqual([...first.state.discarded], [oldPath]);
  assert.equal(first.state.files.size, 0);
});

test("discard retries a lost reply even when the server already closed the path", async () => {
  const first = setup();
  first.state.failAnalysis = true;
  await assert.rejects(first.save(input), /Analysis failed/);
  await first.discard();
  first.state.loseDiscard = true;
  assert.equal(await first.resumeDiscards(), true);
  assert.equal(first.state.discarded.size, 1);
  first.state.loseDiscard = false;
  assert.equal(await setup(first.state).resumeDiscards(), false);
  assert.equal(first.state.files.size, 0);
});

test("discard preserves a check-in whose save confirmation was lost", async () => {
  const first = setup();
  first.state.loseSave = true;
  await assert.rejects(first.save(input), /save response lost/);
  const [saved] = first.state.saved.values();
  await first.discard();
  assert.equal(await setup(first.state).resumeDiscards(), false);
  assert.equal(first.state.saved.size, 1);
  assert.ok(first.state.uploaded.has(saved.event.photo_url));
  assert.equal(first.state.discarded, undefined);
  assert.equal(first.state.files.size, 0);
});

test("discard recovery leaves another account's requests on the device", async () => {
  const first = setup();
  first.state.failAnalysis = true;
  await assert.rejects(first.save(input), /Analysis failed/);
  await first.discard();
  const previousCalls = first.state.calls.length;
  first.state.owner = "other";
  const restarted = setup(first.state);
  assert.equal(await restarted.resumeDiscards("other"), false);
  assert.equal(await restarted.resumeDiscards(), true);
  assert.equal(first.state.calls.length, previousCalls);
  assert.ok(first.state.files.size > 0);
});
