// node tests/site.js [SEED]: what the website form loads, keeps and gives up (web/site.js), with a server and a store that count and fail
'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), { SiteFiles } = require('../web/site.js');
const STEP = 1000, seed0 = +process.argv[2] || 1, real = ms => new Promise(f => setTimeout(f, ms));
const random = s => () => (s = Math.imul(s ^ s >>> 15, 1 | s) + 0x6d2b79f5 | 0, ((s ^ s >>> 14) >>> 0) / 2 ** 32);
const content = (name, n) => { const b = new Uint8Array(n), r = random([...name].reduce((h, c) => h * 31 + c.charCodeAt(0) | 0, 7)); for (let i = 0; i < n; i++) b[i] = r() * 256; return b; };
SiteFiles.LAP = 300; SiteFiles.NEAR = 2500;
const FILES = v => [['kernel', 5300], ['initrd', 400], ['disk', 100], ['root1', 40000], ['root2', 40000], ['root3', 17500]].map(([k, size]) => ({ name: `machine/${k}-${v}`, size }));
const FIRST = [[1, 0], [2, 0], ...Array.from({ length: 6 }, (_, i) => [0, i]), [5, 16], [5, 17], ...Array.from({ length: 8 }, (_, i) => [3, i])], TOTAL = 103300;

class Server {
  constructor(v = 1, o = {}) { Object.assign(this, { files: new Map(FILES(v).map(f => [f.name, content(f.name, f.size)])), log: [], sent: 0, gap: 0, ranges: true, down: false, breaks: () => false }, o); }
  fetch = async (name, { headers, signal } = {}) => {
    this.log.push(name + (headers ? ' ' + headers.Range : '')); await real(1); if (this.down || this.breaks()) throw new TypeError('Failed to fetch');
    const b = this.files.get(name); if (!b) return new Response(null, { status: 404 });
    const m = this.ranges && headers && /bytes=(\d+)-(\d+)/.exec(headers.Range), from = m ? +m[1] : 0, end = m ? +m[2] + 1 : b.length; let at = from; const self = this;
    const body = new ReadableStream({ async pull(c) { if (signal && signal.aborted) return c.error(new DOMException('aborted', 'AbortError')); if (self.gap) await real(self.gap); if (self.down || self.breaks()) return c.error(new TypeError('network error')); const e = Math.min(end, at + 700); c.enqueue(b.slice(at, e)); self.sent += e - at; at = e; if (at >= end) c.close(); } }, { highWaterMark: 0 });
    return new Response(body, { status: m ? 206 : 200, headers: m ? { 'content-range': `bytes ${from}-${end - 1}/${b.length}` } : {} });
  };
}
class Store {        // like PieceStore; quota in bytes
  constructor(quota = Infinity) { this.m = new Map(); this.quota = quota; this.other = 0; }
  get used() { let n = 0; for (const b of this.m.values()) n += b.byteLength; return n; }
  async keys() { await real(1); return [...this.m.keys()].map(k => JSON.parse(k)); }
  async get(name, i) { await real(1); return this.m.get(JSON.stringify([name, i]))?.slice(0); }
  async put(l) { const c = l.map(([n, i, b]) => [JSON.stringify([n, i]), b.slice(0)]); await real(1); if (this.used + this.other + c.reduce((n, [, b]) => n + b.byteLength, 0) > this.quota) throw new DOMException('full', 'QuotaExceededError'); for (const [k, b] of c) this.m.set(k, b); }
  async drop(l) { await real(1); for (const k of l) this.m.delete(JSON.stringify(k)); }
}
class Locks {        // as much of navigator.locks as is used
  constructor() { this.held = []; this.queue = []; }
  request(name, o, f) {
    if (!f) { f = o; o = {}; }
    return new Promise((ok, no) => { const q = { name, shared: o.mode === 'shared', f, ok, no }; if (o.ifAvailable && !this.free(q)) return Promise.resolve(f(null)).then(ok, no); this.queue.push(q); this.run(); });
  }
  free(q) { return !this.held.some(h => h.name === q.name && !(h.shared && q.shared)); }
  run() { for (const q of [...this.queue]) if (this.free(q)) { this.queue.splice(this.queue.indexOf(q), 1); this.held.push(q); const end = () => { this.held = this.held.filter(h => h !== q); this.run(); }; q.end = end; Promise.resolve().then(() => q.f({})).then(v => { end(); q.ok(v); }, e => { end(); q.no(e); }); } }
}
const memory = () => { let v = null; return { get: () => v, set: x => { v = x; } }; };
const visit = async (server, store, o = {}) => { const s = new SiteFiles({ files: FILES(o.v || 1), first: FIRST, step: STEP, store, fetch: server.fetch, wait: ms => real(ms / 100), ...o }); s.server = server; await s.look(); return s; };
const whole = async (s, v = 1) => { for (const [k, f] of s.files.entries()) assert.deepEqual(Buffer.from(await s.file(k)), Buffer.from(content(`machine/${FILES(v)[k].name.split('/')[1]}`, f.size)), f.name); };

test('a first visit loads everything once, first what a start needs, and a later one nothing', async () => {
  const server = new Server(), store = new Store(), s = await visit(server, store); assert.equal(s.ready, false);
  await s.fill(); assert.equal(server.sent, TOTAL); assert.equal(s.got, TOTAL); assert.equal(store.used, TOTAL);
  assert.deepEqual(server.log.slice(0, 5), ['machine/initrd-1', 'machine/disk-1', 'machine/kernel-1', 'machine/root3-1 bytes=16000-17499', 'machine/root1-1 bytes=0-7999']); assert.equal(s.here.size, 0); await whole(s);
  const later = await visit(server, store); assert.equal(later.ready, true); assert.equal(later.got, TOTAL); server.log = []; await later.fill(); await whole(later); assert.equal(server.log.length, 0);
});
test('what Vesper 3.0 has kept goes, also under the hands of its tab', async () => {
  const server = new Server(), store = new Store(), l = FILES(1).map(f => f.name); for (const k of [...l, 'machine/root9-0']) store.m.set(JSON.stringify(k), new Uint8Array(20000));
  const s = await visit(server, store, { locks: new Locks() }); assert.equal(store.used, 0); await s.fill(); assert.equal(store.used, TOTAL); await whole(s);
});
test('a tab that is closed in the middle loses only the last piece', async () => {
  const server = new Server(1, { gap: 1 }), store = new Store(), s = await visit(server, store); s.fill(); while (store.used < TOTAL / 2) await real(1); server.down = true; await real(20); const had = store.used; for (const x of s.streams) x.stop.abort(); s.gone = true;
  server.down = false; server.sent = 0; const later = await visit(server, store); await later.fill(); assert.equal(server.sent, TOTAL - had); await whole(later);
});
test('what the machine waits for comes at once, and the rest goes on behind it', async () => {
  const server = new Server(1, { gap: 2 }), store = new Store(), s = await visit(server, store); const all = s.fill(); await s.piece(3, true); while (!s.phase2) await real(1);
  const u = s.files[4].at + 20, before = server.sent, b = await s.piece(u); assert.deepEqual(Buffer.from(b), Buffer.from(content('machine/root2-1', 40000).subarray(20000, 21000))); assert.ok(server.sent - before <= 3000, `${server.sent - before} bytes until then`);
  const two = await Promise.all([s.piece(s.files[4].at + 38), s.piece(s.files[4].at + 39), s.piece(s.files[4].at + 2)]); assert.equal(two[1].length, 1000); assert.ok(server.log.includes('machine/root2-1 bytes=38000-39999'), 'neighbours in one request');
  await all; assert.ok(server.sent < TOTAL * 1.15, `${server.sent} of ${TOTAL} bytes`); await whole(s); assert.equal(store.used, TOTAL);
});
test('the system takes half of the room, keeps what a start needs, and does not try again on every visit', async () => {
  const server = new Server(), store = new Store(60000), m = memory(), s = await visit(server, store, { memory: m }); await s.fill(); assert.ok(s.upto < s.count);
  assert.ok(store.used <= 30000 && store.used >= 20000, `${store.used} stored`); assert.ok(s.ready); assert.ok(server.sent < 95000, `${server.sent} loaded`); await whole(s);
  server.log = []; const later = await visit(server, store, { memory: m }); assert.ok(later.ready); await later.fill(); assert.equal(server.log.length, 0, 'a start needs no download');
  assert.equal((await later.piece(later.files[4].at + 5)).length, 1000); assert.equal(server.log.length, 1); assert.ok(store.used <= 30000);
});
test('an honest browser is not even asked for more than half', async () => {
  const server = new Server(), store = new Store(100000); store.other = 20000; const s = await visit(server, store, { estimate: async () => ({ quota: 100000, usage: store.used + store.other }) });
  await s.fill(); assert.ok(store.used <= 40000 && store.used > 38000, `${store.used} stored`); assert.ok(server.sent <= 60000);
});
test('the files of the person get the room of the system', async () => {
  const server = new Server(), store = new Store(), s = await visit(server, store, { memory: memory() }); await s.fill(); const first = FIRST.reduce((n, [f, i]) => n + Math.min(STEP, FILES(1)[f].size - i * STEP), 0);
  assert.equal(await s.giveWay(), TOTAL - first); assert.equal(store.used, first); assert.equal(await s.giveWay(), first); assert.equal(store.used, 0); assert.equal(await s.giveWay(), 0); await whole(s);
});
test('a browser that stores nothing', async () => {
  const server = new Server(), store = { keys: async () => { throw new Error('no'); } }, s = await visit(server, store); await s.fill(); assert.equal(s.keeps, false); assert.ok(server.sent < 30000, 'only what a start needs'); await whole(s);
  const none = new Store(0), t = await visit(new Server(), none); await t.fill(); assert.equal(t.upto, 0); assert.equal(t.stored, 0); await whole(t);
});
test('the storage is cleared while the tab is open', async () => {
  const server = new Server(), store = new Store(), s = await visit(server, store); await s.fill(); store.m.clear(); await whole(s); await s.keep(); assert.equal(store.used, TOTAL, 'and it is stored again');
});
test('a connection that breaks again and again', async () => {
  for (let k = seed0; k < seed0 + 5; k++) {
    const r = random(k), told = [], server = new Server(1, { breaks: () => r() < 0.12 }), s = await visit(server, new Store(), { hooks: { lost: on => told.push(on) } }), all = s.fill();
    for (let i = 0; i < 20; i++) { const u = Math.floor(r() * s.count), b = await s.piece(u); assert.equal(b.length, s.bytesOf(u)); } await all; await whole(s); assert.equal(s.got, TOTAL); assert.notEqual(told.at(-1), true);
  }
});
test('a page of the network one is in, instead of a file, does not get into the pieces', async () => {
  for (const length of [true, false]) for (const parts of [true, false]) {
    const server = new Server(), store = new Store(), page = new TextEncoder().encode('<html>Please sign in to the network</html>'), real_ = server.fetch; let n = 0;
    server.fetch = async (name, o = {}) => { if (n++ % 3) return real_(name, o); const m = parts && o.headers && /=(\d+)-/.exec(o.headers.Range); return new Response(page, { status: m ? 206 : 200, headers: { ...(length ? { 'content-length': page.length } : {}), ...(m ? { 'content-range': `bytes ${m[1]}-${+m[1] + page.length - 1}/${+m[1] + page.length}` } : {}) } }); };
    const s = await visit(server, store); await s.fill(); await whole(s); const later = await visit(new Server(), store); await whole(later);
  }
});
test('the page for a start without a connection goes with its pieces', async () => {
  const store = new Store(); let gone = 0; const hooks = { old: () => { gone++; } }, one = await visit(new Server(), store, { hooks }); await one.fill(); assert.equal(gone, 0); await visit(new Server(), store, { hooks }); assert.equal(gone, 0, 'not while they are there'); await visit(new Server(2), store, { v: 2, hooks }); assert.equal(gone, 1);
});
test('a server that knows no parts', async () => { const server = new Server(1, { ranges: false }), s = await visit(server, new Store()), all = s.fill(); await s.piece(s.files[4].at + 30); await all; await whole(s); assert.ok(server.sent < TOTAL * 2); });
test('a new version on the server', async () => {
  const locks = new Locks(), store = new Store(), told = [], server = new Server(1, { gap: 3 }), old = await visit(server, store, { locks, hooks: { renewed: w => told.push(w) } }); old.fill(); while (store.used < TOTAL / 4) await real(1);
  const now = new Server(2); server.files = now.files; now.log = server.log; await real(500); assert.deepEqual(told, [false], 'the open tab is told, once');
  const b = await old.piece(old.files[3].at + 1); assert.equal(b.length, 1000); old.piece(old.count - 3); await real(150); assert.deepEqual(told, [false, true], 'and when it needs what is gone'); assert.ok(server.log.length < 25, `${server.log.length} requests`);
  const had = store.used, next = await visit(now, store, { locks, v: 2 }); await next.fill(); await whole(next, 2); assert.equal(store.used, had + TOTAL, 'the pieces of the open tab are still there');
  for (const h of [...locks.held]) if (h.name.endsWith('-1')) h.end(); await real(30); assert.equal(store.used, TOTAL, 'until it is closed');
});
test('two tabs load it once', async () => {
  const locks = new Locks(), store = new Store(), server = new Server(1, { gap: 1 }), a = await visit(server, store, { locks }), fa = a.fill(); while (!a.phase2) await real(1);
  const b = await visit(server, store, { locks }), fb = b.fill(); assert.equal((await b.piece(b.files[4].at + 33)).length, 1000); await Promise.all([fa, fb]); assert.ok(b.ready && a.ready); await whole(b); await whole(a); assert.ok(server.sent < TOTAL * 1.1, `${server.sent} of ${TOTAL}`);
});
