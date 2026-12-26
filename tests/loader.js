// node tests/loader.js — exercise the Pages loader without a network or a browser.
'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs'), path = require('node:path');
const source = name => fs.readFileSync(path.join(__dirname, '..', 'web', name + '.js'), 'utf8');
const main = source('main');
const push = main.slice(main.indexOf('let pushing ='), main.indexOf('async function start()'));
const step = 458752;
function loader(fetch, { files = [8], first = 0, tail = 0, db } = {}) {
  const root = { n: files.reduce((sum, size) => sum + size, 0), first, tail, src: files.map((size, i) => 'part' + i + ':' + size).join(' ') };
  const $ = id => ({ dataset: id === '#p-root' ? root : { src: id.slice(3) + ':1' } });
  const indexedDB = { open() { const r = { result: db }; queueMicrotask(() => r.onsuccess()); return r; } };
  const worker = { pieces: new Map(), postMessage(data, transfer) {
    assert.ok(!this.pieces.has(data.i), 'duplicate piece ' + data.i);
    this.pieces.set(data.i, structuredClone(data, { transfer }).v);
  } };
  const code = source('system') + '\n' + push + '\nreturn { remote, worker, pushFirst, active: () => reading };';
  const build = Function('$', 'document', 'MutationObserver', 'indexedDB', 'fetch', 'worker', 'wait', 'console', code);
  return build($, { addEventListener() {} }, class { observe() {} }, indexedDB, fetch, worker,
    () => assert.fail('unexpected network retry'), { warn() {} });
}
function storage(records, onWrite = () => {}) {
  return {
    closed: false,
    close() { this.closed = true; },
    transaction() {
      assert.ok(!this.closed);
      const t = {}, work = [];
      function request(f) {
        const q = {};
        work.push(async () => { q.result = await f(); q.onsuccess?.(); });
        return q;
      }
      t.objectStore = () => ({
        getAllKeys: () => request(() => [...records.keys()]),
        delete: k => request(() => records.delete(k)),
        get: k => request(() => records.get(k)),
        put: (v, k) => request(async () => { await onWrite(k, v); records.set(k, v); return k; }),
      });
      queueMicrotask(async () => {
        try { for (const job of work) await job(); t.oncomplete(); }
        catch (e) { t.error = e; t.onabort(); }
      });
      return t;
    },
  };
}
test('boot reads finish while the cache is blocked, completion waits for commits', async () => {
  const gate = Promise.withResolvers(), records = new Map([['old', null]]), db = storage(records, () => gate.promise);
  const requests = [], { remote } = loader(async name => {
    requests.push(name); return new Response(new Uint8Array(name.startsWith('part') ? 8 : 1).fill(7));
  }, { db, files: [8,8,8] });
  await remote.look();
  const filled = remote.fill();
  assert.deepEqual(requests, ['kernel', 'initrd', 'disk', 'part0']);
  assert.deepEqual(await remote.bytes('kernel'), Uint8Array.of(7));
  await remote.file(remote.files.root[0]);
  assert.equal(records.size, 0);
  assert.ok(!remote.done);
  gate.resolve(); await filled;
  assert.equal(records.size, 6);
  assert.equal(requests.length, 6);
  assert.equal(remote.got, remote.size);
  assert.ok(remote.done && db.closed);
});
test('cache quota failure skips other large writes but leaves smaller files usable', async () => {
  const records = new Map(), writes = [];
  const db = storage(records, (k, v) => {
    writes.push(k);
    if (v.size >= 8) throw new DOMException('full', 'QuotaExceededError');
  });
  const { remote } = loader(async name => new Response(new Uint8Array(name === 'part0' || name === 'part1' ? 8 : 1)), { files: [8,8,1], db });
  await remote.look(); await remote.fill();
  assert.ok(remote.unkept && remote.done);
  assert.ok(writes.includes('part0') && !writes.includes('part1'));
  assert.ok(records.has('part2'));
  assert.equal(remote.files.root[1].blob.size, 8);
  const fetched = [];
  const next = loader(async name => {
    fetched.push(name);
    return new Response(new Uint8Array(8));
  }, { files: [8,8,1], db: storage(records) }).remote;
  await next.look(); await next.fill();
  assert.deepEqual(fetched, ['part0', 'part1']);
  assert.equal(next.got, next.size);
});
test('a successful range read leaves the full download and its progress independent', async () => {
  const requests = [];
  const { remote } = loader(async (_, opts) => {
    requests.push(opts.headers?.Range);
    if (opts.headers) return new Response(Uint8Array.of(3,4), { status: 206 });
    return new Response(Uint8Array.of(0,1,2,3,4,5,6,7));
  });
  const f = remote.files.root[0];
  assert.deepEqual(await remote.part(f, 3, 5), Uint8Array.of(3,4));
  assert.equal(f.waiting.size, 0);
  assert.equal(remote.got, 0);
  await remote.file(f);
  assert.deepEqual(requests, ['bytes=3-4', undefined]);
  assert.equal(remote.got, 8);
});
test('a server ignoring Range supplies the complete file in one request', async () => {
  const requests = [];
  const { remote } = loader(async (name, options) => {
    requests.push(options.headers?.Range);
    return new Response(Uint8Array.of(0,1,2,3,4,5,6,7));
  });
  const f = remote.files.root[0];
  assert.deepEqual(await remote.part(f, 2, 5), Uint8Array.of(2,3,4));
  await remote.file(f);
  assert.deepEqual(requests, ['bytes=2-4']);
  assert.equal(f.blob.size, 8);
  assert.deepEqual(await remote.part(f, 6, 8), Uint8Array.of(6,7));
});
test('a completed stream cancels a slower range without retrying', async () => {
  let signal;
  const { remote } = loader(async (_, opts) => {
    if (!opts.headers) return new Response(Uint8Array.of(0,1,2,3,4,5,6,7));
    signal = opts.signal;
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  });
  const f = remote.files.root[0], urgent = remote.part(f, 2, 4);
  await remote.file(f);
  assert.deepEqual(await urgent, Uint8Array.of(2,3));
  assert.ok(signal.aborted && !remote.lost);
  assert.equal(f.waiting.size, 0);
});
test('warm boot sends each piece once, including a tail spanning two files', async () => {
  const records = new Map(), db = storage(records), files = [6 * step, 31];
  const { remote, worker, pushFirst, active } = loader(assert.fail, { db, files, first: 5, tail: 5 });
  remote.PER = 6;
  for (const f of remote.all) records.set(f.name, new Blob([new Uint8Array(f.size).fill(f.name === 'part1' ? 42 : 11)]));
  await remote.look(); await remote.fill();
  const run = pushFirst(worker);
  assert.deepEqual([...active()].sort(), [0,1,2,3,5,6]);
  await run;
  assert.equal(active().size, 0);
  assert.equal(worker.pieces.size, 7);
  for (const [i, bytes] of worker.pieces) {
    assert.equal(bytes.length, i === 6 ? 31 : step);
    assert.equal(bytes[0], i === 6 ? 42 : 11);
  }
});
