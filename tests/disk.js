// node tests/disk.js [SEED]: web/disk.js against a plain array, with a store that is slow, fails, and gets closed.  What is stored has to be
// what the disk was at one moment, after every single transaction, and everything has to be there after a flush.
globalThis.BLOCK = 65536;
const { KeptDisk } = require('../web/disk.js'), B = BLOCK, N = 48; KeptDisk.CACHE = 12; KeptDisk.MOST = 5; KeptDisk.RETRY = 15; const STEPS = +process.argv[3] || 8000;
let seed = +process.argv[2] || 1; const rnd = n => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) % n; };
class Store {
  constructor() { this.m = new Map(); this.opened = 0; this.db = null; this.puts = this.failed = this.gets = 0; }
  async open() { if (!this.db) { await tick(); this.db = {}; this.opened++; } }
  async count() { return this.m.size; } async keys() { await this.open(); return [...this.m.keys()]; }
  async range(a, b) { this.gets++; const l = []; await tick(); for (let i = a; i <= b; i++) if (this.m.has(i)) l.push([i, this.m.get(i).slice()]); return l; }
  async put(l) {
    if (!this.db) throw Object.assign(new Error('closed'), { name: 'InvalidStateError' });
    const now = l.map(([i, d]) => [i, d && d.slice()]), then = truth.slice(); this.puts++; await tick();
    const x = rnd(20); if (x < 2) { this.failed++; if (!x) this.db = null; throw Object.assign(new Error('no'), { name: x ? 'QuotaExceededError' : 'InvalidStateError' }); }
    for (const [i, d] of now) if (d) this.m.set(i, d); else this.m.delete(i);
    for (let i = 0; i < N; i++) { const d = this.m.get(i), t = then.subarray(i * B, i * B + B); if (d ? Buffer.compare(d, t) : t.some(x => x)) throw new Error(`after transaction ${this.puts}, block ${i} is not what it was at its beginning`); }
  }
}
const tick = () => new Promise(r => setTimeout(r, rnd(3))), truth = new Uint8Array(N * B);
(async () => {
  let at = 0; const store = new Store(); setTimeout(() => { console.log(`TIME LIMIT at step ${at}`, disk.busy, disk.dirty.size, disk.waiting.length, disk.hold, disk.bad); process.exit(3); }, 50000); let written = null, most = 0, said = 0, copies = 0, badcopies = 0;
  const make = async () => { const d = new KeptDisk({ size: N * B, store, tell: m => { if (m.t === 'gone') throw new Error('gone'); said++; } }); d.onstored = () => {}; d.room = function () { if (written) { truth.set(written[0], written[1]); written = null; } return KeptDisk.prototype.room.call(this); }; await d.open(); return d; };       // room() comes when a write has just been done
  let disk = await make(); process.on('unhandledRejection', e => { console.log('FAILED', e.message); process.exit(1); });
  // a copy is what is stored with what is not stored on top: also when the browser refuses to store
  const copy = n => { const more = new Map(disk.unstored()); copies++; if (disk.bad) badcopies++; for (let i = 0; i < N; i++) { const d = more.has(i) ? more.get(i) : store.m.get(i), t = truth.subarray(i * B, i * B + B); if (d ? Buffer.compare(d, t) : t.some(x => x)) throw new Error(`step ${n}: block ${i} of a copy is not right`); } };
  for (let n = 0; n < STEPS; n++) {
    at = n;
    if (disk.bad && !rnd(3)) copy(n);
    const len = 512 * (1 + rnd(rnd(4) ? 16 : 300)), off = 512 * rnd((N * B - len) / 512), what = rnd(20);
    if (what < 9) { const b = new Uint8Array(len); if (rnd(6)) for (let i = 0; i < len; i += 1 + rnd(40)) b[i] = rnd(256); written = [b, off]; const r = disk.rw(true, off, b); if (r !== true && !await r || written) throw new Error('write'); }
    else if (what < 18) { const b = new Uint8Array(len).fill(7), r = disk.rw(false, off, b); if (r !== true && !await r) throw new Error('read'); if (Buffer.compare(b, truth.subarray(off, off + len))) throw new Error(`step ${n}: read ${off}+${len} differs`); }
    else if (what === 18) { const e = rnd(2) ? [off, len] : [Math.floor(off / B) * B, B * (1 + rnd(3))], l = Math.min(e[1], N * B - e[0]), r = disk.discard(e[0], l); if (r) await r; truth.fill(0, e[0], e[0] + l); }
    else if (!rnd(3)) { const t = disk.flush(); if (t && !rnd(3)) { while (disk.stored < t) await tick(); } }
    else if (!rnd(4)) { await disk.freeze();
      copy(n);
      if (!disk.bad) { const p = store.puts; for (let k = 0; k < 3; k++) { const b = new Uint8Array(512).fill(k + 1); written = [b, k * 512]; const r = disk.rw(true, k * 512, b); if (r !== true && written) await r; } await tick(); if (store.puts !== p) throw new Error('stored while frozen'); } disk.settle(); }
    else if (!rnd(30)) { while (disk.dirty.size || disk.sending.size) { await disk.finish(); if (disk.bad) disk.bad = false; } if (rnd(2)) disk = await make(); }
    most = Math.max(most, disk.cache.size); if (!rnd(50)) await tick();
  }
  while (disk.dirty.size || disk.sending.size) { await disk.finish(); disk.bad = false; }
  for (let i = 0; i < N; i++) { const d = store.m.get(i), t = truth.subarray(i * B, i * B + B); if (d ? Buffer.compare(d, t) : t.some(x => x)) throw new Error('at the end block ' + i); }
  console.log(`disk: ${STEPS} steps, ${store.puts} transactions (${store.failed} failed), ${store.gets} reads, ${copies} copies (${badcopies} while nothing could be stored), at most ${most} blocks in memory: all as it should be`); process.exit(0);
})().catch(e => { console.log('FAILED', e.stack.slice(0, 600)); process.exit(1); });
