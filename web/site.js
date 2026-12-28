// The system of the website form: it is in files next to the page (SITE=1, tools/mkhtml.js), and stays in the browser once it was loaded.
// All files are cut into pieces of `step` bytes.  A piece is what is loaded, stored, looked for and given up: so a tab that is closed in the
// middle of a download loses nothing but the last one, and where the browser has little room, the pieces that every start needs are there.
//
// What comes first: the order of `first`, then the rest of the files, in one stream.  When the machine waits for something else, that goes
// through a request of its own, and the stream stops for as long, because it would take half of the connection.  Afterwards it goes on behind
// the piece that was asked for: what a program needs next is mostly there.
//
// Room: the files of the person come first.  The system takes no more than half of what the browser allows, and gives all of it back when
// the disk cannot be stored otherwise (giveWay).  Browsers do not say beforehand how much that is (Chromium promises 10 GB even in a private
// window), so the limit is what it was when storing failed the last time; after some days it is tried again.

// Where the pieces are: IndexedDB, [name of the file, number of the piece] -> ArrayBuffer
class PieceStore {
  constructor(name = 'vesper-system') { this.name = name; this.db = null; }
  open() {
    if (this.db) return Promise.resolve(this.db);
    return this.opening ||= new Promise((ok, no) => {
      const r = indexedDB.open(this.name, 1); r.onupgradeneeded = () => r.result.createObjectStore('system'); r.onerror = () => no(r.error);
      r.onsuccess = () => { const db = r.result; this.db = db; db.onclose = () => { if (this.db === db) this.db = null; }; db.onversionchange = () => this.close(); ok(db); };
    }).finally(() => { this.opening = null; });
  }
  close() { if (this.db) this.db.close(); this.db = null; }
  async tx(mode, f, again = true) {
    const db = await this.open();
    try {
      return await new Promise((ok, no) => {
        const t = db.transaction('system', mode, { durability: 'relaxed' }); let why = null, q;
        t.onerror = e => { why ||= e.target.error; }; t.onabort = () => no(t.error || why || new DOMException('the browser closed its database', 'InvalidStateError')); t.oncomplete = () => ok(q && q.result);
        try { q = f(t.objectStore('system')); } catch (e) { why = e; t.abort(); }
      });
    } catch (e) { if (e.name !== 'InvalidStateError' || !again) throw e; if (this.db === db) this.close(); return this.tx(mode, f, false); }      // it was closed, as when the person clears the storage
  }
  keys() { return this.tx('readonly', s => s.getAllKeys()); }
  get(name, i) { return this.tx('readonly', s => s.get([name, i])); }
  put(l) { return this.tx('readwrite', s => { for (const [name, i, b] of l) s.put(b, [name, i]); }); }
  drop(keys) { return this.tx('readwrite', s => { for (const k of keys) s.delete(k); }); }
}

class SiteFiles {
  static NEAR = 2 << 20;               // what the stream brings within so many bytes needs no request of its own
  static LAP = 1 << 18;                // the next stream starts when so much of the last one is missing, not to lose time in between
  static AGAIN = 3 * 86400e3;          // how long a limit is believed
  // files: [{ name, size }...]; first: pieces as [file number, piece] in the order in which a start needs them; fetch: like that of the page
  // hooks: tell() when something has arrived, lost(on) when the connection is gone or back, renewed() when the server has another version now, old() when the pieces of another version go
  constructor({ files, first, step, store, fetch, hooks = {}, locks, estimate, memory, wait = ms => new Promise(f => setTimeout(f, ms)), now = () => performance.now() }) {
    Object.assign(this, { step, store, fetch, locks, estimate, memory, wait, now, hooks: { tell() {}, lost() {}, renewed() {}, old() {}, ...hooks } });
    let at = 0; this.files = files.map(({ name, size }) => { const n = Math.ceil(size / step), f = { name, size, at, n }; at += n; return f; });
    this.count = at; this.size = files.reduce((n, f) => n + f.size, 0); this.fileOf = this.files.flatMap(f => Array(f.n).fill(f));
    const l = new Set(first.map(([f, i]) => this.files[f].at + i)); this.first = l.size; for (let u = 0; u < at; u++) l.add(u);
    this.order = [...l]; this.rank = []; this.order.forEach((u, i) => { this.rank[u] = i; });
    this.kept = new Set();             // pieces that are in the store
    this.here = new Map();             // and those that are only in this tab: Uint8Array while they are being stored, a Blob if they cannot be
    this.waiting = new Map();          // somebody waits for these; hurry: the machine does
    this.half = new Map();             // what has arrived of others
    this.urgent = new Set(); this.streams = new Set(); this.running = new Set(); this.toKeep = []; this.retries = new Set();
    Object.assign(this, { cursor: 0, upto: at, most: Infinity, keeps: !!store, got: 0, down: false, pause: null, gone: false, ranges: true, lazy: false, phase2: false, done: false, filling: null });
  }
  bytesOf(u) { const f = this.fileOf[u]; return Math.min(this.step, f.size - (u - f.at) * this.step); }
  // upto: so many of the order are kept; the others are loaded when somebody needs them, and stay in this tab
  has(u) { return this.kept.has(u) || this.here.has(u); }
  sum(l) { let n = 0; for (const u of l) n += this.bytesOf(u); return n; }
  get stored() { return this.sum(this.kept); }
  count_() { this.got = this.sum(this.kept) + this.sum(this.here.keys()); }

  // ---- what is there already
  async look() {
    if (!this.store) return; const names = new Map(this.files.map(f => [f.name, f])), old = new Map(), l = await this.store.keys().catch(e => { this.keeps = false; this.why = e; return []; });
    this.kept.clear();
    for (const k of l) { const [name, i] = Array.isArray(k) ? k : [k], f = names.get(name); if (f && i >= 0 && i < f.n) this.kept.add(f.at + i); else { const whole = i === undefined ? '' : name; if (!old.has(whole)) old.set(whole, []); old.get(whole).push(k); } }
    // Other versions go, but not under the hands of a tab that still runs them: each tab holds its files.
    const drop = keys => this.store.drop(keys).catch(() => {}), waits = [];
    if (old.has('')) { await drop(old.get('')); old.delete(''); }      // whole files, as Vesper 3.0 kept them
    if (!this.locks) { for (const k of old.values()) await drop(k); }
    else {
      if (!this.holds) { this.holds = true; for (const f of this.files) this.locks.request('vesper-system ' + f.name, { mode: 'shared' }, () => new Promise(() => {})).catch(() => {}); }
      for (const [name, keys] of old) waits.push(new Promise(ok => this.locks.request('vesper-system ' + name, { ifAvailable: true }, async l => { if (l) await drop(keys); else this.locks.request('vesper-system ' + name, () => drop(keys)).catch(() => {}); ok(); }).catch(ok)));
    }
    if (old.size) this.hooks.old(); await Promise.all(waits); this.count_();
    const m = this.memory && this.memory.get(); if (m && m.most >= 0 && Date.now() - m.at < SiteFiles.AGAIN && Date.now() >= m.at) this.most = m.most;
    const e = this.estimate && await this.estimate().catch(() => null); if (e && e.quota < Infinity) { const mine = this.stored; this.most = Math.min(this.most, Math.max(0, (e.quota - Math.max(0, e.usage - mine)) / 2)); }
    let n = 0; this.upto = this.count; for (let i = 0; i < this.count; i++) if ((n += this.bytesOf(this.order[i])) > this.most) { this.upto = i; break; }
  }
  get goal() { return this.sum(this.order.slice(0, this.all ? this.count : this.keeps && !this.lazy ? Math.max(this.upto, this.first) : this.first)); }
  // all that is going to be kept is there
  get ready() { for (let i = 0; i < (this.lazy ? this.first : Math.max(this.upto, this.first)); i++) if (!this.has(this.order[i])) return false; return true; }

  // ---- storing
  arrived(u, b) {
    this.got += b.length; this.here.set(u, b); const w = this.waiting.get(u); this.waiting.delete(u); if (w) w.ok(b);
    if (this.keeps && this.rank[u] < this.upto) { this.toKeep.push(u); if (this.toKeep.length >= 8 || !this.timer) { clearTimeout(this.timer); this.timer = setTimeout(() => this.keep(), this.toKeep.length >= 8 ? 0 : 400); } }
    else this.here.set(u, new Blob([b]));          // the browser may put that on its disk
    this.hooks.tell();
  }
  keep() { clearTimeout(this.timer); this.timer = 0; return this.keeping ||= (async () => { while (this.toKeep.length) await this.keepSome(this.toKeep.splice(0, 8)); })().finally(() => { this.keeping = null; }); }
  async keepSome(l) {
    l = l.filter(u => this.here.get(u) instanceof Uint8Array); const loose = l => { for (const u of l) if (this.here.get(u) instanceof Uint8Array) this.here.set(u, new Blob([this.here.get(u)])); };
    if (!this.keeps) return loose(l);
    const over = l.filter(u => this.rank[u] >= this.upto); loose(over); l = l.filter(u => this.rank[u] < this.upto); if (!l.length) return;
    try { await this.store.put(l.map(u => { const f = this.fileOf[u]; return [f.name, u - f.at, this.here.get(u).buffer]; })); for (const u of l) { this.kept.add(u); this.here.delete(u); } }
    catch (e) {
      this.why = e;
      const full = e && e.name === 'QuotaExceededError'; if (full) await this.shrink();
      const some = full ? l.filter(u => this.rank[u] < this.upto) : l; loose(l.filter(u => !some.includes(u)));
      if (some.length && full && !this.tight) { this.tight = true; await this.wait(3000); this.toKeep.unshift(...some); }      // the browser takes a moment to free what was deleted
      else if (some.length) { this.keeps = false; loose(some); this.retune(); }
    }
  }
  // Nothing more fits.  Half of what there was stays: the other half is for the files of the person.
  async shrink(to = Math.max(this.sum(this.order.slice(0, this.first).filter(u => this.kept.has(u))), this.stored / 2)) {
    this.most = Math.min(this.most, to); let n = 0, i = 0; while (i < this.count && (n += this.bytesOf(this.order[i])) <= this.most) i++; this.upto = i; this.limited = true;
    const l = [...this.kept].filter(u => this.rank[u] >= this.upto), freed = this.sum(l); if (this.memory) this.memory.set({ most: this.most, at: Date.now() });
    for (const u of l) this.kept.delete(u); this.count_(); this.retune();
    if (l.length) await this.store.drop(l.map(u => { const f = this.fileOf[u]; return [f.name, u - f.at]; })).catch(() => {});
    return freed;
  }
  retune() { if (!this.all) for (const s of this.streams) if (!s.urgent) s.stop.abort(); }      // the stream may be loading what is not kept any more
  // The person's disk cannot be stored: all but the pieces that a start needs go, and when that is not enough, those too -> bytes
  async giveWay() { const need = this.sum(this.order.slice(0, this.first)); return this.stored > need ? this.shrink(need) : this.stored ? this.shrink(0) : 0; }

  // ---- reading
  async piece(u, patient) {
    const b = this.here.get(u); if (b instanceof Uint8Array) return b.slice(); if (b) return new Uint8Array(await b.arrayBuffer());
    const was = this.kept.has(u); if (was || this.others) {        // another tab may have stored it by now
      const f = this.fileOf[u], v = await this.store.get(f.name, u - f.at).catch(() => null);
      if (v && v.byteLength === this.bytesOf(u)) { if (!this.kept.has(u)) { this.kept.add(u); this.count_(); } return new Uint8Array(v); }
      if (was) { this.kept.delete(u); this.count_(); }                    // the storage was cleared, or it is no good
      if (this.has(u)) return this.piece(u, patient);
    }
    let w = this.waiting.get(u); if (!w) { w = {}; w.p = new Promise(ok => { w.ok = ok; }); this.waiting.set(u, w); }
    if (!patient) w.hurry = true; if ((!patient || this.phase2) && !this.soon(u)) { w.hurry = true; this.urgent.add(u); if (!this.soonPump) { this.soonPump = true; queueMicrotask(() => { this.soonPump = false; this.pump(); }); } } else if (!this.filling) this.fill();
    return (await w.p).slice();
  }
  soon(u) { const f = this.fileOf[u], end = (u - f.at) * this.step + this.bytesOf(u); for (const s of this.streams) if (s.f === f && s.at < end && s.end >= end && (end - s.at <= SiteFiles.NEAR || !this.ranges || s.urgent)) return true; return false; }
  file(k) { const f = this.files[k]; return Promise.all(Array.from({ length: f.n }, (_, i) => this.piece(f.at + i, true))).then(l => { if (l.length === 1) return l[0]; const r = new Uint8Array(f.size); l.forEach((b, i) => r.set(b, i * this.step)); return r; }); }

  // ---- loading
  // What the machine waits for: neighbours in one request, four at a time, and nothing else meanwhile
  pump() {
    if (this.ranges) { for (const s of this.streams) if (!s.urgent) s.stop.abort(); for (const [u, w] of this.waiting) if (w.hurry && !this.loads(u)) this.urgent.add(u); }
    const busy = [...this.streams].filter(s => s.urgent).length; let left = 4 - busy;
    for (const u of [...this.urgent].sort((a, b) => a - b)) {
      if (left <= 0) break; if (this.has(u) || this.loads(u)) { if (this.has(u)) this.urgent.delete(u); continue; }
      const f = this.fileOf[u]; let e = u + 1; while (this.urgent.has(e) && this.fileOf[e] === f && !this.loads(e)) e++;
      left--; this.stream(f, u, e, true).then(() => { if (this.phase2) this.cursor = this.rank[Math.min(e, this.count - 1)]; for (let i = u; i < e; i++) if (this.has(i)) this.urgent.delete(i); if (this.gone) { this.urgent.clear(); this.wake(); } else if (this.urgent.size) this.pump(); else this.wake(); });
    }
  }
  loads(u) { const f = this.fileOf[u], o = (u - f.at) * this.step; for (const s of this.streams) if (s.f === f && s.at < o + this.bytesOf(u) && s.end > o && !s.stop.signal.aborted) return true; return false; }
  // pieces u..e-1 of a file, again and again until they are there or it was stopped
  async stream(f, u, e, urgent, nearly = () => {}) {
    const s = { f, urgent, at: 0, end: 0, stop: new AbortController() }; this.streams.add(s);
    for (let n = 1; !s.stop.signal.aborted; n = Math.min(n * 2, 10)) {
      while (u < e && this.has(u)) u++; if (u >= e) break;
      const h = this.half.get(u), from = (u - f.at) * this.step + (h ? h.got : 0), end = Math.min(f.size, (e - f.at) * this.step); s.at = from; s.end = end; const before = this.here.size + this.kept.size;
      try { await this.receive(s, from, end, nearly); this.gone = false; }
      catch (x) {
        if (s.stop.signal.aborted) break; if (this.here.size + this.kept.size > before) n = 1;
        const waits = urgent || this.waitsFor(u, e);
        if (x.gone && n > 2) { this.gone = true; this.hooks.renewed(waits); s.stop.abort(); break; }          // not only for a moment
        if (n > 1 && waits && !this.down && !x.gone) { this.down = true; this.hooks.lost(true, x); }
        await Promise.race([this.wait(n * 1000), new Promise(ok => this.retries.add(ok)), new Promise(ok => s.stop.signal.addEventListener('abort', ok))]);
      }
    }
    this.streams.delete(s); nearly();
  }
  waitsFor(u, e) { for (; u < e; u++) if (this.waiting.has(u)) return true; return false; }
  retry() { const l = [...this.retries]; this.retries.clear(); for (const f of l) f(); }           // now, because the connection is back
  async receive(s, from, end, nearly) {
    const { f } = s, whole = from === 0 && end === f.size, r = await this.fetch(f.name, { signal: s.stop.signal, cache: 'no-store', priority: s.urgent ? 'high' : 'auto', ...(whole ? {} : { headers: { Range: `bytes=${from}-${end - 1}` } }) });
    if (r.status === 404 || r.status === 410) throw Object.assign(new Error(`${f.name} is gone`), { gone: true });
    if (r.status !== 200 && r.status !== 206) throw new Error(`${f.name}: ${r.status}`);
    // a page of the network one is in, or another file: none of it may get into the pieces
    const all = r.status === 206 ? (/\/(\d+)$/.exec(r.headers.get('content-range')) || [])[1] : !r.headers.get('content-encoding') && r.headers.get('content-length'); if (all && +all !== f.size) throw new Error(`${f.name} is not the file it should be`);
    let at = from; if (r.status === 200) { at = 0; s.at = 0; s.end = end = f.size; if (!whole) this.ranges = false; } else if (whole ? 0 : !new RegExp(`^bytes ${from}-`).test(r.headers.get('content-range') || `bytes ${from}-`)) throw new Error(`${f.name}: another part than the one asked for`);
    if (this.down) { this.down = false; this.hooks.lost(false); } const body = r.body.getReader();
    for (;;) {
      const { done, value } = await body.read(); if (done) break;
      if (at + value.length > end) throw new Error(`${f.name} is not the file it should be`);
      for (let p = 0; p < value.length;) {
        const i = Math.floor(at / this.step), u = f.at + i, o = at - i * this.step, size = this.bytesOf(u), n = Math.min(size - o, value.length - p);
        if (!this.has(u)) {
          let h = this.half.get(u); if (!h && !o) this.half.set(u, h = { b: new Uint8Array(size), got: 0 });
          if (h && h.got >= o && o + n > h.got) { h.b.set(value.subarray(p, p + n), o); h.got = o + n; if (h.got === size) { this.half.delete(u); this.arrived(u, h.b); } }
        }
        p += n; at += n; s.at = at;
      }
      if (end - at <= SiteFiles.LAP) nearly(); if (this.toKeep.length > 24 && !s.urgent) await this.keep();
    }
    if (at !== end) { this.half.delete(f.at + Math.floor(at / this.step)); throw new Error(`${f.name} was cut off`); }      // it ended as if that were all: what came may be something else
  }
  wake() { const f = this.pause; this.pause = null; if (f) f(); }
  // The next pieces that are missing, from the cursor on and then from the start: [first, end, file], at most up to place `to` of the order
  next(to) {
    for (const [a, b] of [[Math.min(this.cursor, to), to], [0, Math.min(this.cursor, to)]]) for (let i = a; i < b; i++) {
      const u = this.order[i]; if (this.has(u) || this.loads(u)) continue;
      let e = u + 1; for (let k = i + 1; k < b && this.order[k] === e && this.fileOf[e] === this.fileOf[u] && !this.has(e) && !this.loads(e); k++) e++; return [u, e, this.fileOf[u]];
    }
    return null;
  }
  async fillTo(to) {
    for (;;) {
      if (this.gone) return; if (this.urgent.size && this.ranges) { await new Promise(ok => { this.pause = ok; }); continue; }
      const n = this.next(to()); if (!n) { if (!this.running.size) return; await Promise.race(this.running); continue; }
      await new Promise(ok => { const p = this.stream(n[2], n[0], n[1], false, ok).then(() => { this.running.delete(p); }); this.running.add(p); });
    }
  }
  // Everything that is kept, or with `all` everything.  What a start needs is loaded at once; the rest by one tab at a time.
  fill(all) {
    if (all) { this.all = true; if (this.done) this.filling = null; }
    return this.filling ||= (async () => {
      const to = () => this.all ? this.count : this.keeps && !this.lazy ? Math.max(this.upto, this.first) : this.first;
      this.done = false; await this.fillTo(() => this.first); this.phase2 = true;
      const rest = async () => { if (!this.isAll()) await this.refresh(); await this.fillTo(to); await this.keep(); };
      if (this.locks && !this.all && this.next(to())) { let mine = false; this.others = true; const l = this.locks.request('vesper-system', () => { mine = true; return rest(); }); while (!mine) { await Promise.race([l, this.wait(2000)]); if (!mine) await this.refresh(); } this.others = false; await l; } else await rest();
      await this.keep(); this.done = true; this.hooks.tell();
    })();
  }
  isAll() { for (let u = 0; u < this.count; u++) if (!this.has(u)) return false; return true; }
  // another tab loads: what has it stored?
  async refresh() {
    if (!this.keeps) return; const names = new Map(this.files.map(f => [f.name, f])), l = await this.store.keys().catch(() => []); let any = false;
    for (const k of l) { const f = Array.isArray(k) && names.get(k[0]); if (f && k[1] < f.n && !this.has(f.at + k[1])) { const u = f.at + k[1]; this.kept.add(u); any = true; if (this.waiting.has(u)) { const w = this.waiting.get(u); this.waiting.delete(u); this.piece(u).then(w.ok); } } }
    if (any) { this.count_(); this.hooks.tell(); }
  }
}
if (typeof module !== 'undefined') module.exports = { PieceStore, SiteFiles };
