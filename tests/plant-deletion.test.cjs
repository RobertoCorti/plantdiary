const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function load() {
  const exports = {};
  const js = ts.transpileModule(fs.readFileSync('src/lib/plants.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(js, { exports, require(name) {
    if (name === './logger') return { log: { warn() {} } };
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
    switchAfterRead: false, switchAfterStorage: false, calls: [],
  };
  s.db = {
    auth: { getSession: async () => ({ data: { session: s.user ? { user: { id: s.user } } : null }, error: null }) },
    rpc: async (name, args) => {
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
      let action = 'read';
      let limit = Infinity;
      const filters = [];
      const query = {
        select() { return query; }, delete() { action = 'ack'; return query; },
        eq(key, value) { filters.push([key, value]); return query; },
        order() { return query; }, limit(value) { limit = value; return query; },
        then(resolve, reject) {
          return Promise.resolve().then(() => {
            assert(filters.some(([key, value]) => key === 'user_id' && value === 'owner'));
            const matches = (row) => row.user_id === s.user && filters.every(([key, value]) => row[key] === value);
            s.calls.push(action);
            if (action === 'read') {
              if (s.readError) throw new Error('read failed');
              const rows = s.queue.filter(matches).slice(0, limit).map(row => ({ ...row }));
              if (s.switchAfterRead) s.user = 'other';
              return { data: rows, error: null };
            }
            if (s.ackError) return { error: new Error('ack failed') };
            s.queue = s.queue.filter(row => !matches(row));
            return { error: null };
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
        for (const path of paths) {
          assert(path.startsWith(`${s.user}/`));
          s.objects.delete(path);
        }
        if (s.switchAfterStorage) s.user = 'other';
        if (s.lostStorageResponse) throw new Error('storage response lost');
        return { data: [], error: null };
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
