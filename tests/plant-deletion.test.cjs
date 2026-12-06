const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function load(timers = { setTimeout, clearTimeout }) {
  const exports = {};
  const js = ts.transpileModule(fs.readFileSync('src/lib/plants.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(js, { exports, ...timers, require(name) {
    if (name === './logger') return { log: { warn() {} } };
    if (name === './photoCheckIn') return { resumePhotoCheckInDiscards: async () => false };
    if (name === './initialPlantPhoto') return { resumeInitialPhotoDiscards: async () => false };
    if (name === './location' || name === './weather') return {};
    throw new Error(`Unexpected dependency ${name}`);
  } });
  return exports;
}

function setup() {
  const s = {
    user: 'owner', queue: [], objects: new Set(['owner/a.jpg']), deleted: false,
    rpcError: false, lostRpcResponse: false, readError: false,
    storageError: false, lostStorageResponse: false, ackError: false,
    retainedPaths: new Set(), malformedAck: false, lostAckResponse: false,
    switchAfterRead: false, switchAfterStorage: false, calls: [],
  };
  s.db = {
    auth: { getSession: async () => ({ data: { session: s.user ? { user: { id: s.user } } : null }, error: null }) },
    rpc: async (name, args) => {
      if (name === 'acknowledge_plant_photo_cleanup') {
        s.calls.push('ack');
        if (s.ackError) return { data: null, error: new Error('ack failed') };
        if (s.malformedAck) return { data: null, error: null };
        const matches = row => row.user_id === s.user &&
          row.plant_id === args.p_plant_id && row.object_path === args.p_object_path;
        if (s.queue.some(matches) && s.objects.has(args.p_object_path)) {
          return { data: false, error: null };
        }
        s.queue = s.queue.filter(row => !matches(row));
        return { data: true, error: s.lostAckResponse ? new Error('ack response lost') : null };
      }
      assert.equal(name, 'delete_plant');
      assert.equal(args.p_plant_id, 'plant');
      s.calls.push('rpc');
      if (s.rpcError) return { error: new Error('database failed') };
      if (!s.deleted) {
        s.deleted = true;
        s.queue.push({ user_id: 'owner', plant_id: 'plant', object_path: 'owner/a.jpg' });
      }
      return { error: s.lostRpcResponse ? new Error('response lost') : null };
    },
    from(table) {
      assert.equal(table, 'plant_photo_cleanup', 'client must not directly delete plant/history');
      let first = 0; let last = Infinity;
      const filters = [];
      const query = {
        select() { return query; },
        eq(key, value) { filters.push([key, value]); return query; },
        order() { return query; }, range(start, end) { first = start; last = end; return query; },
        then(resolve, reject) {
          return Promise.resolve().then(() => {
            assert(filters.some(([key, value]) => key === 'user_id' && value === 'owner'));
            const matches = (row) => row.user_id === s.user && filters.every(([key, value]) => row[key] === value);
            s.calls.push('read');
            if (s.readError) throw new Error('read failed');
            const rows = s.queue.filter(matches).sort((a,b) => a.plant_id.localeCompare(b.plant_id) || a.object_path.localeCompare(b.object_path)).slice(first, last + 1).map(row => ({ ...row }));
            if (s.switchAfterRead) s.user = 'other';
            return { data: rows, error: null };
          }).then(resolve, reject);
        },
      };
      return query;
    },
    storage: { from(bucket) {
      assert.equal(bucket, 'plant-photos');
      return { async remove(paths) {
        s.calls.push('storage');
        if (s.storageError) return { error: new Error('storage failed') };
        const removed = [];
        for (const path of paths) {
          assert(path.startsWith(`${s.user}/`));
          if (!s.retainedPaths.has(path) && s.objects.delete(path)) removed.push({ name: path });
        }
        if (s.switchAfterStorage) s.user = 'other';
        if (s.lostStorageResponse) throw new Error('storage response lost');
        return { data: removed, error: null };
      } };
    } },
  };
  return s;
}
const plant = { id: 'plant', user_id: 'owner' };

test('deletion uses RPC then Storage then exact acknowledgement', async () => {
  const s = setup();
  const result = await load().deletePlant(s.db, plant);
  assert.equal(result.photoCleanupPending, false);
  assert.deepEqual(s.calls, ['rpc', 'read', 'storage', 'ack', 'read']);
  assert.equal(s.queue.length, 0);
  assert.equal(s.objects.size, 0);
});

test('database failure never removes photos or acknowledges cleanup', async () => {
  const s = setup(); s.rpcError = true;
  await assert.rejects(load().deletePlant(s.db, plant), /database failed/);
  assert.deepEqual(s.calls, ['rpc']);
  assert.equal(s.objects.size, 1);
});

test('lost RPC response can be retried without losing persisted cleanup', async () => {
  const s = setup(); s.lostRpcResponse = true;
  await assert.rejects(load().deletePlant(s.db, plant), /response lost/);
  assert.equal(s.queue.length, 1);
  s.lostRpcResponse = false;
  assert.equal((await load().deletePlant(s.db, plant)).photoCleanupPending, false);
  assert.equal(s.queue.length, 0);
});

for (const failure of ['readError', 'storageError', 'lostStorageResponse', 'ackError']) {
  test(`${failure} preserves durable work and a fresh client resumes it`, async () => {
    const s = setup(); s[failure] = true;
    assert.equal((await load().deletePlant(s.db, plant)).photoCleanupPending, true);
    assert.equal(s.deleted, true);
    assert.equal(s.queue.length, 1);
    s[failure] = false;
    // A fresh module has no in-memory state or original plant/timeline.
    assert.equal(await load().resumePlantPhotoCleanup(s.db, 'owner'), false);
    assert.equal(s.queue.length, 0);
    assert.equal(s.objects.size, 0);
  });
}

for (const phase of ['switchAfterRead', 'switchAfterStorage']) {
  test(`account change at ${phase} stops cleanup without acknowledging`, async () => {
    const s = setup(); s[phase] = true;
    assert.equal((await load().deletePlant(s.db, plant)).photoCleanupPending, true);
    assert.equal(s.queue.length, 1);
    assert(!s.calls.includes('ack'));
    if (phase === 'switchAfterRead') assert(!s.calls.includes('storage'));
  });
}

test('a different account cannot start deletion', async () => {
  const s = setup(); s.user = 'other';
  await assert.rejects(load().deletePlant(s.db, plant), /same account/);
  assert.equal(s.calls.length, 0);
});

test('cleanup handles multiple pages without touching another account', async () => {
  const s = setup();
  s.queue = Array.from({ length: 205 }, (_, i) => ({
    user_id: 'owner', plant_id: `plant-${i}`, object_path: `owner/${i}.jpg`,
  }));
  s.queue.push({ user_id: 'other', plant_id: 'foreign', object_path: 'other/a.jpg' });
  assert.equal(await load().resumePlantPhotoCleanup(s.db, 'owner'), false);
  assert.equal(s.queue.length, 1);
  assert.equal(s.queue[0].user_id, 'other');
  assert.equal(s.calls.filter(call => call === 'storage').length, 3);
});

test('foreign photo reference fails closed without removing files', async () => {
  const s = setup();
  s.queue.push({ user_id: 'owner', plant_id: 'plant', object_path: 'other/a.jpg' });
  assert.equal(await load().resumePlantPhotoCleanup(s.db, 'owner'), true);
  assert(!s.calls.includes('storage'));
  assert.equal(s.queue.length, 1);
});

test('empty Storage success retains the queue when the object still exists', async () => {
  const s = setup(); s.retainedPaths.add('owner/a.jpg');
  assert.equal((await load().deletePlant(s.db, plant)).photoCleanupPending, true);
  assert.equal(s.queue.length, 1);
  assert.equal(s.objects.size, 1);
  s.retainedPaths.clear();
  assert.equal(await load().resumePlantPhotoCleanup(s.db, 'owner'), false);
  assert.equal(s.queue.length, 0);
});

test('partial Storage success acknowledges only the absent files', async () => {
  const s = setup();
  s.queue = ['a', 'b', 'c'].map(name => ({ user_id: 'owner', plant_id: 'plant', object_path: `owner/${name}.jpg` }));
  s.objects = new Set(s.queue.map(row => row.object_path));
  s.retainedPaths.add('owner/b.jpg');
  assert.equal(await load().resumePlantPhotoCleanup(s.db, 'owner'), true);
  assert.deepEqual(s.queue.map(row => row.object_path), ['owner/b.jpg']);
  assert.deepEqual([...s.objects], ['owner/b.jpg']);
});

test('already absent object is acknowledged even with an empty Storage response', async () => {
  const s = setup(); s.objects.clear();
  assert.equal((await load().deletePlant(s.db, plant)).photoCleanupPending, false);
  assert.equal(s.queue.length, 0);
});

test('malformed acknowledgement cannot report completion or discard work', async () => {
  const s = setup(); s.malformedAck = true;
  assert.equal((await load().deletePlant(s.db, plant)).photoCleanupPending, true);
  assert.equal(s.queue.length, 1);
});

test('lost acknowledgement response converges on a fresh recovery pass', async () => {
  const s = setup(); s.lostAckResponse = true;
  assert.equal((await load().deletePlant(s.db, plant)).photoCleanupPending, true);
  assert.equal(s.queue.length, 0);
  s.lostAckResponse = false;
  assert.equal(await load().resumePlantPhotoCleanup(s.db, 'owner'), false);
});

function queueRows(s, count) {
  s.queue = Array.from({ length: count }, (_, i) => ({
    user_id: 'owner', plant_id: 'plant', object_path: `owner/${String(i).padStart(4, '0')}.jpg`,
  }));
  s.objects = new Set(s.queue.map(row => row.object_path));
}

// A virtual clock fires only the timeout of a deliberately stalled request.
function virtualTimers() {
  const callbacks = new Map(); let next = 0;
  return {
    setTimeout(callback, ms) { assert.equal(ms, 10_000); callbacks.set(++next, callback); return next; },
    clearTimeout(id) { callbacks.delete(id); },
    fire() { const callback = [...callbacks.values()][0]; assert(callback); callback(); },
    get size() { return callbacks.size; },
  };
}

for (const failure of ['storage', 'ack', 'retained']) {
  test(`${failure} failure at the start does not starve later rows or pages`, async () => {
    const s = setup(); queueRows(s, 205);
    if (failure === 'storage') {
      const from = s.db.storage.from;
      s.db.storage.from = bucket => {
        const api = from(bucket);
        return { remove: paths => paths.includes('owner/0000.jpg')
          ? Promise.resolve({ error: new Error('one batch failed') }) : api.remove(paths) };
      };
    } else if (failure === 'ack') {
      const rpc = s.db.rpc;
      s.db.rpc = (name, args) => args.p_object_path === 'owner/0000.jpg'
        ? Promise.resolve({ error: new Error('one acknowledgement failed') }) : rpc(name, args);
    } else s.retainedPaths.add('owner/0000.jpg');
    assert.equal(await load().resumePlantPhotoCleanup(s.db, 'owner'), true);
    assert.equal(s.queue.length, failure === 'storage' ? 100 : 1);
    assert(!s.queue.some(row => row.object_path === 'owner/0204.jpg'));
  });
}

test('more than ten failing pages do not starve the final page', async () => {
  const s = setup(); queueRows(s, 1101);
  for (let i = 0; i < 1100; i++) s.retainedPaths.add(s.queue[i].object_path);
  assert.equal(await load().resumePlantPhotoCleanup(s.db, 'owner'), true);
  assert.equal(s.queue.length, 1100);
  assert(!s.queue.some(row => row.object_path === 'owner/1100.jpg'));
});

for (const stage of ['session', 'delete', 'read', 'storage', 'ack']) {
  test(`${stage} timeout settles safely and clears its timer`, async () => {
    const s = setup();
    const timers = virtualTimers();
    let entered;
    const reached = new Promise(resolve => { entered = resolve; });
    let finish;
    const stalled = () => { entered(); return new Promise(resolve => { finish = resolve; }); };
    const rpc = s.db.rpc;
    if (stage === 'session') s.db.auth.getSession = stalled;
    if (stage === 'delete' || stage === 'ack') s.db.rpc = (name, args) =>
      name === (stage === 'delete' ? 'delete_plant' : 'acknowledge_plant_photo_cleanup') ? stalled() : rpc(name,args);
    if (stage === 'read') s.db.from = () => {
      const query = { select() { return query; }, eq() { return query; }, order() { return query; },
        range() { return stalled(); } };
      return query;
    };
    if (stage === 'storage') s.db.storage.from = () => ({ remove: stalled });
    const api = load(timers);
    const result = api.deletePlant(s.db, plant).then(value => ({ value }), error => ({ error }));
    await reached;
    timers.fire();
    const outcome = await result;
    if (stage === 'session' || stage === 'delete') assert.match(outcome.error.message, /timed out/);
    else {
      assert.equal(outcome.value.photoCleanupPending, true);
      assert.equal(s.queue.length, 1);
    }
    assert.equal(timers.size, 0);
    finish({ data: true, error: null }); // Late response must not start more acknowledgement work.
    await new Promise(resolve => setImmediate(resolve));
    if (stage !== 'session' && stage !== 'delete') assert.equal(s.queue.length, 1);
  });
}

test('stalled first Storage batch times out while the final page is processed', async () => {
  const s = setup(); queueRows(s, 101);
  const timers = virtualTimers();
  let entered; const reached = new Promise(resolve => { entered = resolve; });
  const from = s.db.storage.from;
  s.db.storage.from = bucket => {
    const api = from(bucket);
    return { remove: paths => {
      if (paths.includes('owner/0000.jpg')) { entered(); return new Promise(() => {}); }
      return api.remove(paths);
    } };
  };
  const work = load(timers).resumePlantPhotoCleanup(s.db, 'owner');
  await reached; timers.fire();
  assert.equal(await work, true);
  assert.equal(s.queue.length, 100);
  assert(!s.queue.some(row => row.object_path === 'owner/0100.jpg'));
  assert.equal(timers.size, 0);
});


test('new work arriving after the initial read keeps cleanup pending', async () => {
  const s = setup();
  const rpc = s.db.rpc;
  let added = false;
  s.db.rpc = async (name, args) => {
    const result = await rpc(name, args);
    if (name === 'acknowledge_plant_photo_cleanup' && !added) {
      added = true;
      s.queue.push({ user_id: 'owner', plant_id: 'plant', object_path: 'owner/new.jpg' });
    }
    return result;
  };
  assert.equal((await load().deletePlant(s.db, plant)).photoCleanupPending, true);
  assert.equal(s.queue.length, 1);
});
