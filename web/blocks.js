// Where the disk is kept: an IndexedDB store of 64 KiB blocks, those that were ever written.  In the page and in the worker.
const BLOCK = 65536;
class BlockStore {
  static PART = 48;
  constructor(name) { this.name = name; this.db = null; this.opened = 0; }
  open() {
    if (this.db) return Promise.resolve(this.db);
    return this.opening ||= new Promise((ok, no) => {
      const r = indexedDB.open(this.name, 1);
      r.onupgradeneeded = () => r.result.createObjectStore('disk');
      r.onerror = () => no(r.error);
      r.onsuccess = () => { const db = r.result; this.db = db; this.opened++; db.onclose = () => { if (this.db === db) this.db = null; }; ok(db); };
    }).finally(() => { this.opening = null; });
  }
  close() { if (this.db) this.db.close(); this.db = null; }
  // f(object store) makes requests -> the result of the one it returns, or of several.  With an open database f runs at once.
  async tx(mode, f) {
    if (!this.db) await this.open();
    const db = this.db;
    try {
      return await new Promise((ok, no) => {
        const t = db.transaction('disk', mode, { durability: 'relaxed' }); let why = null, r;
        t.onerror = e => { why ||= e.target.error; };                 // the first is the reason, the others only follow from it
        t.onabort = () => no(t.error || why || new DOMException('the browser closed its database', 'InvalidStateError'));
        t.oncomplete = () => ok(Array.isArray(r) ? r.map(q => q.result) : r && r.result);
        try { r = f(t.objectStore('disk')); } catch (e) { why = e; t.abort(); }
      });
    } catch (e) { if (e.name === 'InvalidStateError' && this.db === db) this.close(); throw e; }       // the next one opens it again
  }
  async read(f) { try { return await this.tx('readonly', f); } catch (e) { if (e.name !== 'InvalidStateError') throw e; return this.tx('readonly', f); } }
  put(blocks) { return this.tx('readwrite', s => { for (const [i, b] of blocks) if (b) s.put(b.buffer, i); else s.delete(i); }); }
  // The same for the running machine: blocks ids, get(i) being the bytes of one or null.  Still one step, all or none, but they are handed over (and so
  // copied) in parts, for the machine to have a turn in between.
  putAll(ids, get) {
    return this.tx('readwrite', s => {
      let at = 0;
      const part = () => {
        const first = at;
        for (const end = Math.min(ids.length, at + BlockStore.PART); at < end; at++) { const i = ids[at], b = get(i), q = b ? s.put(b.buffer, i) : s.delete(i); if (at === first) q.onsuccess = () => { if (at < ids.length) part(); }; }
      };
      part();
    });
  }
  clear() { return this.tx('readwrite', s => s.clear()); }
  count() { return this.read(s => s.count()); }
  keys() { return this.read(s => s.getAllKeys()); }
  async range(from, to, most) {
    if (from === to) {
      const b = await this.read(s => s.get(from));
      return b ? [[from, new Uint8Array(b)]] : [];
    }
    const q = IDBKeyRange.bound(from, to), [k, v] = await this.read(s => [s.getAllKeys(q, most), s.getAll(q, most)]);
    return k.map((i, n) => [i, new Uint8Array(v[n])]);
  }
  async *all() { for (let at = 0; ;) { const l = await this.range(at, 2 ** 40, 128); if (!l.length) return; yield l; at = l[l.length - 1][0] + 1; } }
}
