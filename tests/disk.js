// node tests/disk.js [SEED]: web/disk.js against a plain array, with a store that is slow, fails, and gets closed.  What is stored has to be
// what the disk was at one moment, after every single transaction, and everything has to be there after a flush.  Several requests are
// under way at the same time, as those of the kernel: they may meet in a block, but not in a sector.
globalThis.BLOCK = 65536;
const { KeptDisk, RomDisk } = require('../web/disk.js'), B = BLOCK, N = 48; KeptDisk.CACHE = 12; KeptDisk.MOST = 5; KeptDisk.RETRY = 15; const STEPS = +process.argv[3] || 8000, MOST = 6;
let seed = +process.argv[2] || 1; const rnd = n => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) % n; };
const tick = () => new Promise(r => setTimeout(r, rnd(3))), truth = new Uint8Array(N * B); let changes = 0;       // the disk as it has to be, and how often it changed
// writing what is there already is no change: nothing has to be stored for it
const change = (b, off) => { const t = truth.subarray(off, off + b.length); if (Buffer.compare(t, b)) { t.set(b); changes++; } };
const same = (d, t) => d ? !Buffer.compare(d, t) : !t.some(x => x), part = i => truth.subarray(i * B, i * B + B);
class Store {
  constructor() { this.m = new Map(); this.opened = 0; this.db = null; this.puts = this.failed = this.gets = this.has = 0; }
  async open() { if (!this.db) { await tick(); this.db = {}; this.opened++; } }
  async count() { return this.m.size; } async keys() { await this.open(); return [...this.m.keys()]; }
  // what it gives is what was there when it was asked, or later
  async range(a, b) { this.gets++; const look = () => { const l = []; for (let i = a; i <= b; i++) if (this.m.has(i)) l.push([i, this.m.get(i).slice()]); return l; }, old = rnd(2) && look(); await tick(); if (!rnd(8)) await new Promise(r => setTimeout(r, 12)); return old || look(); }
  async putAll(ids, get) {
    if (!this.db) throw Object.assign(new Error('closed'), { name: 'InvalidStateError' });
    const then = truth.slice(), has = changes, now = []; this.puts++;
    for (const i of ids) { const d = get(i); now.push([i, d && d.slice()]); if (!rnd(3)) await tick(); } await tick();
    const x = rnd(20); if (x < 2) { this.failed++; if (!x) this.db = null; throw Object.assign(new Error('no'), { name: x ? 'QuotaExceededError' : 'InvalidStateError' }); }
    for (const [i, d] of now) if (d) this.m.set(i, d); else this.m.delete(i);
    for (let i = 0; i < N; i++) if (!same(this.m.get(i), then.subarray(i * B, i * B + B))) { console.log(`FAILED: after transaction ${this.puts}, block ${i} is not what it was at its beginning`); process.exit(1); }       // an error would only look like a full disk
    this.has = has;
  }
}
class Disk extends KeptDisk {          // tells truth[] of every change at the moment when it is made
  room() { this.done = true; return super.room(); }
  rw(wr, off, b) { this.done = false; const r = super.rw(wr, off, b); if (wr && this.done) change(b, off); return r; }
  discard(off, len) {
    let end = off + len; for (let i = Math.floor(off / B); i * B < end; i++) if ((i * B < off || (i + 1) * B > off + len) && this.have.has(i) && !this.cache.has(i)) { end = Math.max(off, i * B); break; }
    change(new Uint8Array(end - off), off); return super.discard(off, len);
  }
}
// web/blocks.js itself, on a database of a few lines: requests are answered one after the other, a transaction ends when none is left, and then all of it counts or nothing
async function blocks() {
  let data = new Map(), full = 0, turns = 0, turn = null; const saved = { indexedDB: globalThis.indexedDB, IDBKeyRange: globalThis.IDBKeyRange };
  class Tx {
    constructor(mode) { Object.assign(this, { mode, now: new Map(data), q: [], error: null }); setImmediate(() => this.step()); }
    ask(f) { if (this.over) throw new DOMException('it is over', 'TransactionInactiveError'); const r = { f }; this.q.push(r); return r; }
    objectStore() {
      const n = this.now, sorted = q => [...n.keys()].filter(k => !q || k >= q.a && k <= q.b).sort((a, b) => a - b);
      return { put: (v, k) => { const c = v.slice(0); return this.ask(() => { if (full && n.size >= full) throw new DOMException('it is full', 'QuotaExceededError'); n.set(k, c); }); }, delete: k => this.ask(() => { n.delete(k); }), clear: () => this.ask(() => { n.clear(); }),
        count: () => this.ask(() => n.size), get: k => this.ask(() => n.get(k)), getAllKeys: (q, most = 1e9) => this.ask(() => sorted(q).slice(0, most)), getAll: (q, most = 1e9) => this.ask(() => sorted(q).slice(0, most).map(k => n.get(k))) };
    }
    abort() { this.over = true; this.onabort(); }
    step() {
      if (this.over) return; const r = this.q.shift(); if (!r) { this.over = true; if (this.mode === 'readwrite') data = this.now; this.oncomplete(); return; }
      try { r.result = r.f(); if (r.onsuccess) { turns++; if (turn) turn(); r.onsuccess(); } } catch (e) { this.error = e; this.abort(); return; } setImmediate(() => this.step());
    }
  }
  globalThis.IDBKeyRange = { bound: (a, b) => ({ a, b }) };
  globalThis.indexedDB = { open() { const r = {}; setImmediate(() => { r.result = { createObjectStore() {}, close() {}, transaction: (_, mode) => new Tx(mode) }; r.onupgradeneeded(); r.onsuccess(); }); return r; } };
  const { readFileSync } = require('fs'), BlockStore = new Function(readFileSync(require('path').join(__dirname, '../web/blocks.js'), 'utf8') + ';return BlockStore')(), s = new BlockStore('test'), fill = v => new Uint8Array(B).fill(v), sure = (what, ok) => { if (!ok) throw new Error('the store: ' + what); };
  const holds = (i, v) => { const b = data.get(i); return !!b && Buffer.compare(new Uint8Array(b), fill(v)) === 0; };
  // as the page puts the shipped disk, or one that is loaded, into it
  await s.put([[0, fill(1)], [5, fill(2)], [6, fill(3)]]); await s.put([[5, null], [7, fill(4)]]); sure('put() of a list', data.size === 3 && holds(0, 1) && holds(6, 3) && holds(7, 4));
  const l = []; for await (const x of s.all()) l.push(...x.map(([i, b]) => i + ':' + b[9])); sure('all of it ' + l, l.join() === '0:1,6:3,7:4');
  // as the machine does: in parts, one step all the same, and with what the blocks held at the beginning
  const n = BlockStore.PART * 3 + 7, size = 1024 * B, tell = () => {}, d = new KeptDisk({ size, store: s, tell }), most = [KeptDisk.MOST, KeptDisk.CACHE]; KeptDisk.MOST = KeptDisk.CACHE = 1024; await d.open(); const before = data; turns = 0;
  for (let i = 10; i < 10 + n; i++) if (d.rw(true, i * B, fill(i % 200 + 1)) !== true) throw new Error('a write waits'); d.discard(6 * B, B);
  turn = () => { sure('nothing is there before all is', data === before); if (turns === 1) { d.rw(true, (9 + n) * B, fill(250)); d.rw(true, 11 * B, fill(251)); } };
  const now = d.flush(); while (d.stored < now) await tick(); turn = null;
  sure('the last blocks, as they were', holds(9 + n, (9 + n) % 200 + 1) && holds(11, 12) && !data.has(6) && data.size === n + 2 && turns === 4); await d.finish(); sure('and as they are now', holds(9 + n, 250) && holds(11, 251));
  // full in the middle: nothing of it counts, nothing is lost
  full = data.size + 60; const old = data; for (let i = 300; i < 400; i++) d.rw(true, i * B, fill(7)); d.rw(true, 12 * B, fill(252)); await d.save(); sure('all or nothing', data === old && d.bad && holds(12, 13)); full = 0; await d.save(); await d.finish(); sure('stored when there is room again', !d.bad && holds(12, 252) && holds(300, 7) && holds(399, 7));
  clearTimeout(d.timer); [KeptDisk.MOST, KeptDisk.CACHE] = most; Object.assign(globalThis, saved); console.log(`store: ${data.size} blocks in transactions of several parts, one of them refused: all or none`);
}
(async () => {
  let at = 0; const store = new Store(); setTimeout(() => { console.log(`TIME LIMIT at step ${at}`, disk.busy, disk.dirty.size, disk.waiting.length, disk.coming.size, disk.hold, disk.bad); process.exit(3); }, 50000); let most = 0, together = 0, copies = 0, badcopies = 0, flushes = 0;
  const make = async () => { const d = new Disk({ size: N * B, store, tell: m => { if (m.t === 'gone') throw new Error('gone'); } }); await d.open(); return d; };
  let disk = await make(); process.on('unhandledRejection', e => { console.log('FAILED', e.stack.slice(0, 500)); process.exit(1); });
  // a copy is what is stored with what is not stored on top: also when the browser refuses to store
  const copy = n => { const more = new Map(disk.unstored()); copies++; if (disk.bad) badcopies++; for (let i = 0; i < N; i++) if (!same(more.has(i) ? more.get(i) : store.m.get(i), part(i))) throw new Error(`step ${n}: block ${i} of a copy is not right`); };
  const jobs = new Set(), quiet = async () => { while (jobs.size) await Promise.race([...jobs].map(j => j.p)); };
  const start = (off, len, f) => { const j = { off, end: off + len }; j.p = f().then(() => { jobs.delete(j); }); jobs.add(j); together = Math.max(together, jobs.size); };
  const ok = async (what, r) => { if (r !== true && !await r) throw new Error(what); };
  for (let n = 0; n < STEPS; n++) {
    at = n; while (jobs.size >= MOST) await Promise.race([...jobs].map(j => j.p));
    if (disk.bad && !disk.busy && !rnd(3)) copy(n);
    const len = 512 * (1 + rnd(rnd(4) ? 16 : 300)), off = 512 * rnd((N * B - len) / 512), what = rnd(20), free = (a, l) => ![...jobs].some(j => a < j.end && j.off < a + l);
    if (what < 9) { const b = new Uint8Array(len); if (rnd(6)) for (let i = 0; i < len; i += 1 + rnd(40)) b[i] = rnd(256); if (free(off, len)) start(off, len, () => ok('write', disk.rw(true, off, b))); }
    else if (what < 18) { if (free(off, len)) start(off, len, async () => { const b = new Uint8Array(len).fill(7); await ok('read', disk.rw(false, off, b)); if (Buffer.compare(b, truth.subarray(off, off + len))) throw new Error(`step ${n}: read ${off}+${len} differs`); }); }
    else if (what === 18) { const e = rnd(2) ? [off, len] : [Math.floor(off / B) * B, B * (1 + rnd(3))], l = Math.min(e[1], N * B - e[0]); if (free(e[0], l)) start(e[0], l, () => ok('discard', disk.discard(e[0], l))); }
    else if (rnd(3)) start(-1, 0, async () => {        // others write on while it waits
      const had = changes, t = disk.flush(), d = disk; if (!t) { if (!d.bad && store.has < had) throw new Error(`step ${n}: nothing to flush, but not all is stored`); return; }
      while (d.stored < t) await tick(); if (!d.bad) { flushes++; if (store.has < had) throw new Error(`step ${n}: a flush was answered before all was stored`); }
    });
    else if (!rnd(4)) { await quiet(); await disk.freeze();
      copy(n);
      if (!disk.bad) { const p = store.puts; for (let k = 0; k < 3; k++) { const r = disk.rw(true, k * 512, new Uint8Array(512).fill(k + 1)); if (r !== true) start(k * 512, 512, () => ok('write', r)); } await tick(); if (store.puts !== p) throw new Error('stored while frozen'); } disk.settle(); }
    else if (!rnd(30)) { await quiet(); while (disk.dirty.size || disk.sending.size) { await disk.finish(); if (disk.bad) disk.bad = false; } if (rnd(2)) disk = await make(); }
    most = Math.max(most, disk.cache.size); if (!rnd(50)) await tick();
  }
  await quiet(); while (disk.dirty.size || disk.sending.size) { await disk.finish(); disk.bad = false; }
  for (let i = 0; i < N; i++) if (!same(store.m.get(i), part(i))) throw new Error('at the end block ' + i);
  console.log(`disk: ${STEPS} steps, up to ${together} at a time, ${store.puts} transactions (${store.failed} failed), ${store.gets} reads, ${flushes} flushes, ${copies} copies (${badcopies} while nothing could be stored), at most ${most} blocks in memory: all as it should be`);
  // the read-only one: pieces that several want are read once, and one that failed is read again
  const image = new Uint8Array(20 * RomDisk.STEP + 5120).map(() => rnd(256)), asked = new Map(); let no = 3;
  const rom = new RomDisk({ size: image.length, read: async i => { asked.set(i, (asked.get(i) || 0) + 1); await tick(); if (i === 4 && no-- > 0) throw new Error('not now'); return image.slice(i * RomDisk.STEP, (i + 1) * RomDisk.STEP); } });
  let refused = 0; const look = async (o, l) => { const b = new Uint8Array(l); let r; try { r = rom.rw(false, o, b); if (r !== true) r = await r; } catch (e) { refused++; return; } if (!r || Buffer.compare(b, image.subarray(o, o + l))) throw new Error(`the image at ${o}+${l} differs`); };
  for (let k = 0; k < 60; k++) await Promise.all(Array.from({ length: 5 }, () => { const l = 512 * (1 + rnd(1200)); return look(512 * rnd((image.length - l) / 512), l); }));
  if (!refused || [...asked].some(([i, n]) => n > (i === 4 ? 4 : 1))) throw new Error('pieces of the image were asked for more often than needed: ' + [...asked]);
  console.log(`image: 300 reads, ${asked.size} pieces fetched once, one refused ${asked.get(4) - 1} times and fetched then`);
  await blocks(); process.exit(0);
})().catch(e => { console.log('FAILED', e.stack.slice(0, 600)); process.exit(1); });
