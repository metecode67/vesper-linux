// The disks of the machine.  rw() gives true or false, or a promise of that when the machine has to wait for the browser.
class RomDisk {
  constructor(data) { this.parts = Array.isArray(data) ? data : [data]; this.each = this.parts[0].length; this.size = this.parts.reduce((n, p) => n + p.length, 0) & ~511; this.readonly = true; }
  rw(wr, off, b) {
    if (wr) return false;
    for (let p = 0; p < b.length;) { const i = Math.floor((off + p) / this.each), o = off + p - i * this.each, s = this.parts[i].subarray(o, o + b.length - p); b.set(s, p); p += s.length; }
    return true;
  }
}
const isZero = (b, i, e) => { while (i < e && !b[i]) i++; return i >= e; };
/*
 * The writable one.  Its blocks are in a BlockStore; here are the ones used last, and those that are not stored yet.  All that
 * was changed up to some moment goes into one transaction: what is stored is always a state the disk really was in, and the
 * journal of its file system can deal with that.  When MOST blocks wait to be stored, the machine waits, too: so neither the
 * transactions nor the memory they need grow with the files.  Without a store everything stays here.
 */
class KeptDisk {
  static CACHE = 2048; static MOST = 512; static RETRY = 10000;
  constructor({ size, store, blocks, hold, tell, stored }) {
    Object.assign(this, { size, store, hold, tell, onstored: stored || (() => {}) });
    this.cache = blocks || new Map(); this.have = new Set(this.cache.keys()); this.dirty = new Set(); this.sending = new Set();
    this.ticket = this.stored = 0; this.waiting = []; this.next = -1; this.ahead = 1; this.timer = 0;
  }
  async open() { if (this.store) { this.have = new Set(await this.store.keys()); this.opened = this.store.opened; this.kept = this.have.size > 0; } }

  // ---- what the machine asks for
  rw(wr, off, b) {
    const from = Math.floor(off / BLOCK), to = Math.floor((off + b.length - 1) / BLOCK);
    for (let i = from; i <= to; i++)
      if (!this.cache.has(i) && this.have.has(i) && !(wr && i * BLOCK >= off && (i + 1) * BLOCK <= off + b.length))
        return this.fetch(i).then(() => this.rw(wr, off, b));
    for (let p = 0; p < b.length;) {
      const i = Math.floor((off + p) / BLOCK), o = (off + p) % BLOCK, n = Math.min(BLOCK - o, b.length - p);
      let d = this.cache.get(i);
      if (d && i !== this.last && this.store) { this.cache.delete(i); this.cache.set(i, d); this.last = i; }      // used last
      if (wr) {
        if (!d && !this.have.has(i) && isZero(b, p, p + n)) { p += n; continue; }
        if (!d) { this.cache.set(i, d = new Uint8Array(BLOCK)); this.have.add(i); }
        d.set(b.subarray(p, p + n), o); this.touch(i);
      } else if (d) b.set(d.subarray(o, o + n), p); else b.fill(0, p, p + n);
      p += n;
    }
    return !wr || this.room();
  }
  discard(off, len) {                  // zeroes, and whole blocks are given back
    for (const end = off + len; off < end;) {
      const i = Math.floor(off / BLOCK), o = off % BLOCK, n = Math.min(BLOCK - o, end - off);
      if (this.have.has(i)) {
        let d = this.cache.get(i);
        if (n < BLOCK && !d) return this.fetch(i).then(() => this.discard(off, end - off));
        if (n < BLOCK) d.fill(0, o, o + n);
        if (n === BLOCK || isZero(d, 0, BLOCK)) { this.cache.delete(i); this.have.delete(i); }
        this.touch(i);
      }
      off += n;
    }
  }
  flush() {                            // -> 0, or the number that `stored` has to reach
    if (!this.store || this.bad || this.gone || this.hold === 'size' || !this.dirty.size && !this.sending.size) return 0;
    this.ticket++; this.save(); return this.ticket;
  }

  // ---- between here and the store
  touch(i) { if (this.store) { this.dirty.add(i); this.timer ||= setTimeout(() => this.save(), 1200); } }
  room() {
    if (this.dirty.size < KeptDisk.MOST || !this.store || this.bad || this.gone || this.hold === 'size') return true;
    this.save();                       // takes what there is, unless it is at work or not allowed to
    return this.dirty.size < KeptDisk.MOST ? true : new Promise(r => this.waiting.push(r));
  }
  async fetch(i) {
    this.ahead = i === this.next ? Math.min(32, this.ahead * 2) : 1; this.next = i + this.ahead;
    for (const [k, d] of await this.store.range(i, i + this.ahead - 1)) if (!this.cache.has(k) && this.have.has(k)) this.cache.set(k, d);
    if (!this.cache.has(i)) throw new Error(`block ${i} is gone`);
    this.trim(i);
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
          await this.store.put([...this.sending].map(i => [i, this.cache.get(i) || null]));
          this.sending = new Set(); this.kept = again = true; this.stored = upto;
          if (this.bad) { this.bad = false; this.tell({ t: 'storing', ok: true }); }
          this.trim(); this.after();
        } catch (e) {
          for (const i of this.sending) this.dirty.add(i);              // or later saves would lack them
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
  settle() { this.hold = null; this.after(); return this.save(); }
}
if (typeof module !== 'undefined') module.exports = { RomDisk, KeptDisk };
