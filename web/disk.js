// The disks of the machine.  rw() gives true or false, or a promise of that when the browser has to fetch or store something first.  The machine
// goes on meanwhile and may ask for more, so several may be under way; the kernel sees to it that they do not depend on one another.
// The read-only one, which comes in pieces of STEP bytes: read(i) gives one, or a promise of it.  Starting takes a small part of them.
class RomDisk {
  static STEP = 7 << 16; static MOST = 96;       // 458752 bytes are 2^19 characters of text7
  constructor({ size, read }) { Object.assign(this, { size: size & ~511, read, readonly: true, parts: new Map(), coming: new Map(), last: -1 }); }
  part(i) {
    const c = this.coming.get(i); if (c) return c;
    const p = Promise.resolve(this.read(i)).then(b => { this.coming.delete(i); this.parts.set(i, b); if (this.parts.size > RomDisk.MOST) this.parts.delete(this.parts.keys().next().value); return b; }, e => { this.coming.delete(i); throw e; });
    this.coming.set(i, p); return p;
  }
  rw(wr, off, b) {
    if (wr) return false; const S = RomDisk.STEP, from = Math.floor(off / S), to = Math.floor((off + b.length - 1) / S);
    // Almost all requests are a single page inside one cached piece.
    if (from === to) {
      const d = this.parts.get(from), at = off - from * S;
      if (!d) return this.part(from).then(part => { b.set(part.subarray(at, at + b.length)); return true; });
      if (from !== this.last) { this.parts.delete(from); this.parts.set(from, d); this.last = from; }
      b.set(d.subarray(at, at + b.length)); return true;
    }
    for (let i = from; i <= to; i++) if (!this.parts.has(i)) return Promise.all(Array.from({ length: to - from + 1 }, (_, k) => this.parts.get(from + k) || this.part(from + k))).then(l => { this.fill(l, from, off, b); return true; });
    const l = []; for (let i = from; i <= to; i++) { const d = this.parts.get(i); l.push(d); if (i !== this.last) { this.parts.delete(i); this.parts.set(i, d); } } this.last = to; this.fill(l, from, off, b); return true;
  }
  fill(l, from, off, b) { const S = RomDisk.STEP; for (let p = 0; p < b.length;) { const i = Math.floor((off + p) / S), o = off + p - i * S, s = l[i - from].subarray(o, o + b.length - p); b.set(s, p); p += s.length; } }
}
// Most writes are nonzero near the start. Scan long zero runs four bytes at a time.
function isZero(b, i, e) {
  if (e - i >= 64 && !b[i]) {
    while (i < e && (b.byteOffset + i) % 4) if (b[i++]) return false;
    const words = new Uint32Array(b.buffer, b.byteOffset + i, (e - i) >>> 2);
    for (let j = 0; j < words.length; j++) if (words[j]) return false;
    i += words.byteLength;
  }
  while (i < e) if (b[i++]) return false;
  return true;
}
/*
 * The writable one.  Its blocks are in a BlockStore; here are the ones used last, and those that are not stored yet.  All that
 * was changed up to some moment goes into one transaction: what is stored is always a state the disk really was in, and the
 * journal of its file system can deal with that.  When MOST blocks wait to be stored, a write is done only when they are: so
 * neither the transactions nor the memory they need grow with the files.  Without a store everything stays here.
 */
class KeptDisk {
  static CACHE = 2048; static MOST = 512; static RETRY = 10000;
  constructor({ size, store, blocks, hold, tell, stored }) {
    Object.assign(this, { size, store, hold, tell, onstored: stored || (() => {}) });
    this.cache = blocks || new Map(); this.have = new Set(this.cache.keys()); this.dirty = new Set(); this.sending = new Set(); this.unsent = new Map();
    this.count = { puts: 0, blocks: 0, ms: 0, flushes: 0, full: 0, reads: 0 }; this.ticket = this.stored = 0; this.waiting = []; this.timer = 0;
    this.coming = new Map(); this.ends = new Map(); this.marks = new Map();       // blocks that are being fetched; what would follow on what was fetched, and how much; where to fetch that
  }
  async open() { if (this.store) { this.have = new Set(await this.store.keys()); this.opened = this.store.opened; this.kept = this.have.size > 0; } }

  // ---- what the machine asks for
  rw(wr, off, b) {
    const from = Math.floor(off / BLOCK), to = Math.floor((off + b.length - 1) / BLOCK);
    for (let i = from; i <= to; i++)
      if (!this.cache.has(i) && this.have.has(i) && !(wr && i * BLOCK >= off && (i + 1) * BLOCK <= off + b.length))
        return this.fetch(i, wr ? i : to).then(() => this.rw(wr, off, b));
    for (let p = 0; p < b.length;) {
      const i = Math.floor((off + p) / BLOCK), o = (off + p) % BLOCK, n = Math.min(BLOCK - o, b.length - p);
      let d = this.cache.get(i);
      if (d && i !== this.last && this.store) { this.cache.delete(i); this.cache.set(i, d); this.last = i; if (this.marks.has(i)) this.follow(i); }      // used last
      if (wr) {
        if (!d && !this.have.has(i) && isZero(b, p, p + n)) { p += n; continue; }
        if (!d) { this.cache.set(i, d = new Uint8Array(BLOCK)); this.have.add(i); }
        this.own(i, d).set(b.subarray(p, p + n), o); this.touch(i);
      } else if (d) b.set(d.subarray(o, o + n), p); else b.fill(0, p, p + n);
      p += n;
    }
    return !wr || this.room();
  }
  discard(off, len) {                  // zeroes, and whole blocks are given back -> as rw()
    for (const end = off + len; off < end;) {
      const i = Math.floor(off / BLOCK), o = off % BLOCK, n = Math.min(BLOCK - o, end - off);
      if (this.have.has(i)) {
        let d = this.cache.get(i);
        if (n < BLOCK && !d) return this.fetch(i).then(() => this.discard(off, end - off));
        if (n < BLOCK) (d = this.own(i, d)).fill(0, o, o + n);
        if (n === BLOCK || isZero(d, 0, BLOCK)) { this.cache.delete(i); this.have.delete(i); }
        this.touch(i);
      }
      off += n;
    }
    return true;
  }
  flush() {                            // -> 0, or the number that `stored` has to reach
    if (!this.store || this.bad || this.gone || this.hold === 'size' || !this.dirty.size && !this.sending.size) return 0;
    this.count.flushes++; this.ticket++; this.save(); return this.ticket;
  }

  // ---- between here and the store
  own(i, d) {                          // a block that is about to change.  The transaction under way gets it as it was
    if (this.unsent.get(i) !== d) return d;
    this.unsent.set(i, d.slice()); return d;
  }
  touch(i) { if (this.store) { this.coming.delete(i); this.dirty.add(i); this.timer ||= setTimeout(() => this.save(), 1200); } }
  room() {
    if (this.dirty.size < KeptDisk.MOST || !this.store || this.bad || this.gone || this.hold === 'size') return true;
    this.save();                       // takes what there is, unless it is at work or not allowed to
    if (this.dirty.size < KeptDisk.MOST) return true; this.count.full++; return new Promise(r => this.waiting.push(r));
  }
  // Block i, those up to `to` that are missing, too, and more behind them when somebody seems to read on and on -> when they are here
  fetch(i, to = i) {
    if (this.coming.has(i)) return this.coming.get(i);
    const more = Math.min(32, (this.ends.get(i) || 0) * 2), most = Math.max(to - i + 1, more); this.ends.delete(i); let n = 1;
    while (n < most && !this.cache.has(i + n) && !this.coming.has(i + n)) n++;
    this.count.reads++; this.ends.set(i + n, n); if (this.ends.size > 8) this.ends.delete(this.ends.keys().next().value);
    if (more >= 8 && n === most) { this.marks.set(i + (n >> 1), i + n); if (this.marks.size > 8) this.marks.delete(this.marks.keys().next().value); }
    // what was changed meanwhile is no longer `coming` (touch()): the store may have given its old bytes
    const mine = f => { for (let k = i; k < i + n; k++) if (this.coming.get(k) === p) { this.coming.delete(k); f(k); } };
    const p = this.store.range(i, i + n - 1).then(l => {
      const got = new Map(l); let gone = false;
      mine(k => { const d = got.get(k); if (d && !this.cache.has(k) && this.have.has(k)) this.cache.set(k, d); else if (!d && k === i && this.have.has(k)) gone = true; });
      if (gone) throw new Error(`block ${i} is gone`);
      this.trim(i);
    }, e => { mine(() => {}); throw e; });
    for (let k = i; k < i + n; k++) this.coming.set(k, p);
    return p;
  }
  follow(i) {                          // half of what was fetched is read: the next part, before somebody waits for it
    const k = this.marks.get(i); this.marks.delete(i);
    if (this.have.has(k) && !this.cache.has(k)) this.fetch(k).catch(() => {});       // whoever really needs it gets the error
  }
  trim(but) {
    let n = this.cache.size - this.dirty.size - this.sending.size - KeptDisk.CACHE; if (n <= 0 || !this.store) return;
    n += KeptDisk.CACHE >> 3;
    for (const i of this.cache.keys()) { if (n <= 0) break; if (i !== but && !this.dirty.has(i) && !this.sending.has(i)) { this.cache.delete(i); n--; } }
  }
  save() {                             // -> when nothing is left to do, or it is no use now
    clearTimeout(this.timer); this.timer = 0;
    if (!this.store || this.gone) return Promise.resolve();
    return this.busy ? this.saving : this.saving = this.work();
  }
  async work() {
    this.busy = true;
    try {
      for (let again = true; !this.hold && !this.gone;) {
        if (!this.dirty.size) { this.stored = this.ticket; this.after(); return; }
        let upto = this.ticket;
        try {
          await this.store.open();
          if (this.store.opened !== this.opened) {                      // it was closed in between.  Is everything still there?
            if (this.kept && this.have.size && !await this.store.count()) { this.gone = true; this.tell({ t: 'gone' }); this.stored = this.ticket; this.after(); return; }
            this.opened = this.store.opened;
          }
          if (this.hold) return;
          // from here to the requests nothing else runs: this is the moment that is stored
          upto = this.ticket; this.sending = this.dirty; this.dirty = new Set();
          const t = performance.now(); for (const i of this.sending) this.unsent.set(i, this.cache.get(i) || null);
          await this.store.putAll([...this.sending], i => { const d = this.unsent.get(i); if (!this.unsent.delete(i)) throw new Error(`block ${i} is not part of this`); return d; }); this.count.puts++; this.count.blocks += this.sending.size; this.count.ms += performance.now() - t;
          this.sending = new Set(); this.kept = again = true; this.stored = upto;
          if (this.bad) { this.bad = false; this.tell({ t: 'storing', ok: true }); }
          this.trim(); this.after();
        } catch (e) {
          this.unsent.clear(); for (const i of this.sending) this.dirty.add(i);              // or later saves would lack them
          this.sending = new Set();
          if (e.name === 'InvalidStateError' && again) { again = false; continue; }
          // The machine goes on, and all changes stay here.
          const first = !this.bad; this.bad = true; this.stored = this.ticket; this.after();
          this.tell({ t: 'storing', ok: false, first, name: e.name, message: e.message }); clearTimeout(this.timer); this.timer = setTimeout(() => this.save(), KeptDisk.RETRY); return;
        }
        if (this.dirty.size && this.ticket <= this.stored && !this.waiting.length && !this.closing && this.dirty.size < KeptDisk.MOST / 2) { this.timer ||= setTimeout(() => this.save(), 600); return; }
      }
    } finally { this.busy = false; }       // in the same moment as the last look at what is left to do, or a request in between would be lost
  }
  after() { this.onstored(); const l = this.waiting; this.waiting = []; for (const f of l) f(true); }
  async finish() { this.closing = true; while (this.store && !this.gone && !this.bad && !this.hold && (this.dirty.size || this.busy)) await this.save(); this.closing = false; }
  async freeze() { await this.finish(); if (!this.hold) this.hold = 'copy'; }       // what is stored stays as it is, until settle()
  unstored() { return (this.store ? [...this.dirty, ...this.sending] : [...this.cache.keys()]).map(i => [i, this.cache.has(i) ? this.cache.get(i).slice() : null]); }      // what a copy needs besides the store
  settle() { this.hold = null; this.after(); return this.save(); }
}
if (typeof module !== 'undefined') module.exports = { RomDisk, KeptDisk };
