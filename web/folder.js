// Folders of the computer that the page runs on, as the kernel's file system "hostfolder" sees them (arch/wasm/drivers/folder.c).
// It asks what FUSE asks (include/uapi/linux/fuse.h), request by request.  What is known here is answered at once, everything
// else has to wait for the browser and is answered later.  A folder is a FileSystemDirectoryHandle, or a FolderList below.
//
// Nothing of the person's is ever half written: what Linux writes is gathered in a Draft, and goes to the computer when the
// last program that has the file open closes it, or one calls fsync().  The browser then writes a second file and puts it into the
// place of the first.  sync does not touch files that programs are still writing.  If the tab closes before, the file is as it was.
// Neither does a program that a signal ended bring half a file at once: that waits for LATE, in which a machine that is being switched off has stopped.
class Folders {
  static LATER = -65536; static LATE = 5000; static BLOCK = 1 << 20; static HOT = 48;       // so many blocks stay in memory, the browser may put the others on its disk
  static E = { PERM: -1, NOENT: -2, IO: -5, ACCES: -13, BUSY: -16, EXIST: -17, NOTDIR: -20, ISDIR: -21, INVAL: -22, FBIG: -27, NOSPC: -28, ROFS: -30, NOSYS: -38, NOTEMPTY: -39, OPNOTSUPP: -95, NOTCONN: -107, STALE: -116 };
  static low = s => s.normalize().toLowerCase();       // Windows and macOS take names that differ only in this for the same
  // tell(name, what, more): 'lost': the browser took the permission back; 'failed': a file could not be written
  constructor({ tell = () => {}, log = () => {} } = {}) { Object.assign(this, { tell, log, shared: new Map(), mounts: new Map(), dirty: new Set(), late: [], cur: null, stopped: false, dec: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }), enc: new TextEncoder() }); }
  attach(u8, irq) { this.u8 = u8; this.v = new DataView(u8.buffer); this.irq = irq; }

  // ---- what the page does
  connect(name, handle, write = false) { this.disconnect(name); const s = { name, handle, write: !!write, trees: new Set(), since: Date.now(), seen: 0 }; this.shared.set(name, s); this.watch(s); return s; }
  disconnect(name) { const s = this.shared.get(name); if (!s) return; this.shared.delete(name); s.gone = true; if (s.eye) s.eye.disconnect(); for (const t of s.trees) { for (const n of t.nodes.values()) this.note(n, false); t.nodes.clear(); } }
  allow(name, write) { const s = this.shared.get(name); if (s) s.write = !!write; }
  // the browser's own file for a path in a folder, with everything that Linux has written to it
  async file(name, path) {
    const s = this.shared.get(name); if (!s) return null; const t = [...s.trees].pop() || new FolderTree(s, this); let n = t.root;
    for (const p of path.split('/')) if (p) n = n.dir ? await t.lookup(n, p) : null, n || t.fail('NOENT');
    if (n.dir) return null; const d = n.draft; return d ? new File(d.parts(0, d.size), n.name, { lastModified: Math.floor(d.mtime) }) : (await t.handle(n)).getFile();
  }
  *trees() { for (const s of this.shared.values()) yield* s.trees; }
  // files that hold something the computer does not have yet
  note(n, on) { const had = this.dirty.size; if (on) this.dirty.add(n); else this.dirty.delete(n); if (!had !== !this.dirty.size) this.tell('', 'unsaved', this.dirty.size); }
  async unsaved(name) { const l = []; await this.settle(); for (const t of this.trees()) if (t.share.name === name) for (const n of this.dirty) if (t.nodes.get(n.id) === n) l.push(t.path(n)); return l; }
  async settle() { for (const t of [...this.trees()]) await t.settle().catch(() => {}); }       // what programs are done with
  // newer browsers say when something changes in a folder; others are asked again after a moment
  async watch(s) {
    if (typeof FileSystemObserver !== 'function' || s.handle.list) return;
    try {
      const eye = new FileSystemObserver(l => { s.told = true; for (const r of l) { if (r.type === 'errored') { s.eye = null; eye.disconnect(); } for (const p of [r.relativePathComponents, r.relativePathMovedFrom]) if (p) for (const t of s.trees) t.stale(p); if (r.type === 'unknown' || r.type === 'errored') for (const t of s.trees) t.staleAll(); } if (s.eye) this.tell(s.name, 'changed', [...new Set(l.map(r => (r.relativePathComponents || []).slice(0, -1).join('/')))]); });
      await eye.observe(s.handle, { recursive: true }); if (s.gone) eye.disconnect(); else s.eye = eye;
    } catch {}
  }

  // ---- what the kernel calls.  The request, `msg` in folder.c: u32 mount, unique, in_len, segs, then 258 pairs of address and length, 1 KB in, 1 KB out
  open(name) { const s = this.shared.get(name); if (!s) return 0; const t = new FolderTree(s, this); do t.id = Math.floor(Math.random() * 2 ** 31) + 1; while (this.mounts.has(t.id)); this.mounts.set(t.id, t); s.trees.add(t); return t.id; }
  close(id) { const t = this.mounts.get(id); if (!t) return; this.mounts.delete(id); this.late = this.late.filter(l => l.id !== id); t.settle().catch(() => {}).then(() => t.share.trees.delete(t)); }
  forget(id, node, count) { const t = this.mounts.get(id); if (t) t.forget(node, count); }
  ask(p) {
    p >>>= 0; const id = this.v.getUint32(p, true), unique = this.v.getUint32(p + 4, true), t = this.mounts.get(id); if (!t || t.share.gone) return Folders.E.NOTCONN;
    let r; try { r = t.request(p + 2080, this.v.getUint32(p + 8, true), p); } catch (e) { r = t.why(e); }
    if (!(r instanceof Promise)) return this.put(p, r);
    r.catch(e => t.why(e)).then(r => { if (!this.mounts.has(id)) return; this.late.push({ id, unique, r: t.share.gone ? Folders.E.NOTCONN : r, t }); this.irq(); }); return Folders.LATER;
  }
  next(p) { const l = this.cur = this.late.shift(); if (!l) return 0; this.v.setUint32((p >>> 0) + 4, l.unique, true); return l.id; }
  take(p) { const { r, t } = this.cur; if (p) return this.put(p >>> 0, r); if (r.node) t.forget(r.node, 1); if (r.undo) r.undo(); return 0; }
  put(p, r) {
    if (typeof r === 'number') return r; const { u8, v } = this; if (!r.pages) { u8.set(r.out || r, p + 3104); return (r.out || r).length; }
    let i = 0, at = 0, room = 0, n = 0; const segs = v.getUint32(p + 12, true);
    for (const b of r.pages) for (let k = 0; k < b.length;) { if (!room) { if (i === segs) return n; at = v.getUint32(p + 16 + i * 8, true); room = v.getUint32(p + 20 + i++ * 8, true); } const l = Math.min(room, b.length - k); u8.set(k || l < b.length ? b.subarray(k, k + l) : b, at); at += l; room -= l; k += l; n += l; }
    return n;
  }
  pages(p) { const { u8, v } = this, l = []; for (let i = 0, n = v.getUint32(p + 12, true); i < n; i++) { const a = v.getUint32(p + 16 + i * 8, true); l.push(u8.subarray(a, a + v.getUint32(p + 20 + i * 8, true))); } return l; }
}

// What Linux has written to a file: blocks over the file as it was
class Draft {
  constructor(base) { this.base = base; this.from = this.size = base ? base.size : 0; this.blocks = new Map(); this.dirty = false; this.mtime = Date.now(); this.hot = 0; this.put = []; this.cut = Infinity; this.adds = true; }       // put: [from, to] of each write, cut: the shortest it was, adds: all of it was appended
  static length = b => b instanceof Blob ? b.size : b.length;
  // -> undefined, or a promise when something has to be read before
  write(off, parts, add = false) {
    if (add) off = this.size; else this.adds = false;
    const B = Folders.BLOCK, end = off + parts.reduce((n, b) => n + b.length, 0), first = Math.floor(off / B), last = Math.floor((end - 1) / B), wait = [];
    for (let i = first; i <= last; i++) {
      const b = this.blocks.get(i), s = i * B, old = b ? 0 : Math.min(B, Math.max(0, this.from - s));
      if (b instanceof Blob) wait.push([i, b]); else if (old && (off > s || end < s + old)) wait.push([i, this.base.slice(s, s + old)]); else if (!b) this.blocks.set(i, new Uint8Array(0)), this.hot++;
    }
    const go = () => {
      const l = this.put[this.put.length - 1]; if (l && off <= l[1] && end >= l[0]) { l[0] = Math.min(l[0], off); l[1] = Math.max(l[1], end); } else this.put.push([off, end]);
      for (const b of parts) for (let k = 0; k < b.length;) {
        const i = Math.floor(off / B), at = off - i * B, n = Math.min(B - at, b.length - k); let to = this.blocks.get(i);
        if (to.length < at + n) { const l = new Uint8Array(Math.min(B, Math.max(at + n, to.length * 2, 4096))); l.set(to); this.blocks.set(i, to = l); }
        to.set(b.subarray(k, k + n), at); k += n; off += n;
      }
      this.size = Math.max(this.size, end); this.dirty = true; this.mtime = Date.now();
      if (this.hot > Folders.HOT) for (const [i, b] of this.blocks) if (i !== last && !(b instanceof Blob)) { this.blocks.set(i, new Blob([b])); if (--this.hot <= Folders.HOT / 2) break; }
    };
    if (!wait.length) return go(); parts = parts.map(b => b.slice());
    return Promise.all(wait.map(async ([i, b]) => { this.blocks.set(i, new Uint8Array(await b.arrayBuffer())); this.hot++; })).then(go);
  }
  truncate(n) {
    const B = Folders.BLOCK; this.dirty = true; this.adds = false; this.mtime = Date.now(); this.cut = Math.min(this.cut, n); if (n < this.size) { this.put = this.put.filter(l => l[0] < n); for (const l of this.put) l[1] = Math.min(l[1], n);
      this.from = Math.min(this.from, n); for (const [i, b] of this.blocks) if (i * B >= n) { this.blocks.delete(i); if (!(b instanceof Blob)) this.hot--; } else if (i * B + Draft.length(b) > n) this.blocks.set(i, b.slice(0, n - i * B)); } this.size = n;
  }
  // [bytes or blobs] from a to z
  parts(a, z) {
    const B = Folders.BLOCK, l = []; z = Math.min(z, this.size);
    while (a < z) {
      const i = Math.floor(a / B), s = i * B, b = this.blocks.get(i), n = b ? Draft.length(b) : 0, end = Math.min(z, s + B); let e = end;
      if (b && a - s < n) { e = Math.min(end, s + n); l.push(b instanceof Blob ? b.slice(a - s, e - s) : b.subarray(a - s, e - s)); } else if (!b && a < this.from) { e = Math.min(end, this.from); l.push(this.base.slice(a, e)); } else l.push(new Uint8Array(e - a));
      a = e;
    }
    return l;
  }
  // The file was changed on the computer meanwhile: then it goes as on any computer, what Linux has written, and only that, is put over what is there now, and what it has appended comes after it
  async rebase(f) {
    if (this.adds) {
      const d = new Draft(f); for (const b of this.parts(this.base ? this.base.size : 0, this.size)) await d.write(0, [b instanceof Blob ? new Uint8Array(await b.arrayBuffer()) : b], true);
      const { base, from, size, blocks, hot, put } = d; Object.assign(this, { base, from, size, blocks, hot, put }); return;
    }
    const B = Folders.BLOCK, from = Math.min(this.cut, f.size), size = this.cut < Infinity ? this.size : this.put.reduce((n, l) => Math.max(n, l[1]), f.size), blocks = new Map(); let hot = 0;
    for (const [i, b] of this.blocks) {
      const s = i * B, n = Draft.length(b), l = this.put.filter(l => l[0] < s + B && l[1] > s); if (!l.length) continue; if (l.some(l => l[0] <= s && l[1] >= Math.min(s + B, size))) { blocks.set(i, b); if (!(b instanceof Blob)) hot++; continue; }
      const to = new Uint8Array(Math.min(B, size - s)), had = b instanceof Blob ? new Uint8Array(await b.arrayBuffer()) : b; if (from > s) to.set(new Uint8Array(await f.slice(s, Math.min(s + B, from)).arrayBuffer())); for (const [a, z] of l) to.set(had.subarray(Math.max(0, a - s), Math.min(n, z - s)), Math.max(0, a - s)); blocks.set(i, to); hot++;
    }
    Object.assign(this, { base: f, from, size, blocks, hot });
  }
  get whole() { for (let a = 0; a < this.from; a += Folders.BLOCK) if (!this.blocks.has(a / Folders.BLOCK)) return false; return true; }       // nothing of it is only in the file as it was
  // everything into the file, all or nothing.  same(): is what this was made from still there?  -> false: no, and nothing was written
  async store(h, same) {
    const B = Folders.BLOCK, keep = !this.whole;
    const w = await h.createWritable({ keepExistingData: keep });
    try {
      if (keep && this.from < this.base.size) await w.truncate(this.from);
      for (const i of [...this.blocks.keys()].sort((a, b) => a - b)) { const b = this.blocks.get(i), n = Math.min(Draft.length(b), this.size - i * B); if (n > 0) await w.write({ type: 'write', position: i * B, data: b instanceof Blob ? b.slice(0, n) : b.subarray(0, n) }); }
      await w.truncate(this.size); if (same && !await same()) { await w.abort(); return false; } await w.close(); return true;
    } catch (e) { try { await w.abort(); } catch {} throw e; }
  }
}

// One folder as one mount sees it
class FolderTree {
  constructor(share, all) { Object.assign(this, { share, all, id: 0, nodes: new Map(), next: 1, dirs: new Map(), fh: 2, busy: new Set(), holds: new Set() }); this.root = this.node(null, '', share.handle); this.root.look = 1; }
  fail(e) { throw Folders.E[e]; }
  why(e) {               // what the browser says, in numbers of Linux
    if (typeof e === 'number') return e; const E = Folders.E;
    if (e.name === 'NotAllowedError' || e.name === 'SecurityError') this.allowed();
    const r = { NotFoundError: E.NOENT, TypeMismatchError: E.INVAL, NotAllowedError: E.ACCES, SecurityError: E.ACCES, NoModificationAllowedError: E.BUSY, InvalidModificationError: E.NOTEMPTY, QuotaExceededError: E.NOSPC, AbortError: E.PERM, TypeError: E.INVAL }[e.name] || E.IO; if (r === E.IO) this.all.log(`folder: ${e.name}: ${e.message}`); return r;
  }
  // Is it one file that nobody may read, or did the browser take the permission for the folder back?
  async allowed() {
    const s = this.share; if (s.lost || s.gone || !s.handle.queryPermission || await s.handle.queryPermission({ mode: s.write ? 'readwrite' : 'read' }).catch(() => 'granted') === 'granted' || s.lost || s.gone) return; s.lost = true; this.all.tell(s.name, 'lost');
  }
  path(n) { return n.parent ? this.path(n.parent) + '/' + n.name : this.share.name; }
  // The numbers of files are made from their paths: git compares them, and they have to be the same the next time
  node(parent, name, h) {
    const n = { id: this.next++, parent, name, h, dir: h.kind === 'directory', look: 0, opens: 0, writers: 0, at: 0, mtime: this.share.since }; let a = 0xdeadbeef ^ (parent ? parent.ino : 0), b = 0x41c6ce57;
    for (let i = 0; i < name.length; i++) { const c = name.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); } a = Math.imul(a ^ a >>> 16, 2246822507) ^ Math.imul(b ^ b >>> 13, 3266489909); b = Math.imul(b ^ b >>> 16, 2246822507) ^ Math.imul(a ^ a >>> 13, 3266489909);
    n.ino = (b & 0x1fffff) * 2 ** 32 + (a >>> 0) || 1; if (n.dir) { n.kids = new Map(); n.listed = n.changed = n.misses = 0; } this.nodes.set(n.id, n); return n;
  }
  forget(id, count) { const n = this.nodes.get(id); if (!n || !n.parent) return; n.look -= count; if (n.look <= 0) this.drop(n); }
  // what Linux has forgotten is forgotten here, too, unless there are only few
  drop(n) { if (n.look > 0 || n.opens || n.draft || !n.gone && this.nodes.size < 50000 || n.dir && [...n.kids.values()].some(k => k.look > 0 || k.dir)) return; if (n.dir) for (const k of n.kids.values()) this.nodes.delete(k.id); this.nodes.delete(n.id); if (n.parent.kids.get(n.name) === n) { n.parent.kids.delete(n.name); n.parent.listed = 0; } }
  stale(path) { let d = this.root; path.forEach((p, i) => { if (!d || !d.dir) return; if (i === path.length - 1) d.listed = 0; d = d.kids.get(p); }); if (d) { d.at = 0; if (d.dir) d.listed = 0; } }
  staleAll() { for (const n of this.nodes.values()) { n.at = 0; if (n.dir) n.listed = 0; } }
  fresh(t) { return performance.now() - t < (this.share.eye && this.share.told ? 5000 : 1500) && t > 0; }       // told: the browser really says when something changes; some do so late, or never
  // One thing after the other with each file, at once if nothing is going on
  inTurn(n, f) { if (!n.turn) { const r = f(); if (!(r instanceof Promise)) return r; f = () => r; } const p = n.turn = (n.turn || Promise.resolve()).catch(() => {}).then(f).finally(() => { if (n.turn === p) n.turn = null; }); return p; }
  async each(l, most, f) { let i = 0, bad; await Promise.all(Array.from({ length: Math.min(most, l.length) }, async () => { while (i < l.length && !bad) try { await f(l[i++]); } catch (e) { bad ||= { e }; } })); if (bad) throw bad.e; }       // when it throws, nothing goes on

  // ---- finding things
  async handle(n) { if (n.gone) this.fail('NOENT'); if (n.h) return n.h; const d = await this.handle(n.parent); return n.h = n.dir ? await d.getDirectoryHandle(n.name) : await d.getFileHandle(n.name); }
  async see(n) {         // how large and how old a file is
    if (n.gone || n.dir) return n; return n.seeing ||= (async () => {
      const f = await (await this.handle(n)).getFile(), same = n.file && n.file.size === f.size && n.file.lastModified === f.lastModified; n.file = f; n.at = performance.now();
      if (!same) { n.exec = false; if (f.size > 3 && /^[^.]+$|\.(sh|bash|py|pl|rb|run|appimage|bin|exe|out|so(\.\d+)*)$/i.test(n.name)) { const b = new Uint8Array(await f.slice(0, 4).arrayBuffer()); n.exec = b[0] === 35 && b[1] === 33 || b[0] === 127 && b[1] === 69 || b[0] === 77 && b[1] === 90; } }       // #!, ELF, MZ: the browser does not say what may be run
      if (n.set && n.set.of !== f.lastModified && n.set.of >= 0) n.set = null; return n;
    })().finally(() => { n.seeing = null; });
  }
  async list(d) {
    return d.listing ||= (async () => {
      for (let tries = 0; ; tries++) {
        const kids = new Map(), start = d.changed, t = performance.now(), h = await this.handle(d); let other = false;
        for await (const [name, k] of h.entries()) { let n = d.kids.get(name); if (!n || n.dir !== (k.kind === 'directory')) { if (n) this.lose(n); n = this.node(d, name, k); other = true; } else if (!n.h) n.h = k; kids.set(name, n); }
        if (d.changed !== start && tries < 3) { for (const [name, n] of kids) if (!d.kids.has(name)) this.nodes.delete(n.id); continue; }       // Linux has changed something meanwhile
        const old = [...d.kids].filter(([name, n]) => kids.get(name) !== n && !n.gone), by = old.length && new Map([...kids].map(([k, n]) => [Folders.low(k), n]));
        for (const [name, n] of old) {
          const w = by.get(Folders.low(name)); other = true; if (w && w.dir === n.dir && kids.get(w.name) === w && d.kids.get(w.name) !== w) { this.nodes.delete(w.id); n.name = w.name; n.h = w.h; n.at = 0; kids.set(n.name, n); }       // somebody asked for "a", and it is called "A"
          else if (n.draft && n.draft.dirty && !kids.has(name)) kids.set(name, n); else this.lose(n);       // commit() says what becomes of one that is being written to
        }
        if (other && d.listed !== 0) d.mtime = Date.now(); d.kids = kids; d.low = null; d.listed = t; return d;
      }
    })().finally(() => { d.listing = null; });
  }
  keep(d, n) { d.kids.set(n.name, n); if (d.low) d.low.set(Folders.low(n.name), n); }
  // what is there under almost the same name.  Whether that is the same for this computer only the browser knows: see alias()
  twin(d, name) { const m = d.low ||= new Map([...d.kids].map(([k, n]) => [Folders.low(k), n])), n = m.get(Folders.low(name)); return n && n.name !== name && d.kids.get(n.name) === n ? n : null; }
  async alias(d, name) {
    if (!await this.there(d, name)) return null; d.listed = 0; await this.list(d); let n = d.kids.get(name); if (!n && (n = this.twin(d, name))) this.share.folds = true; return !n || n.dir || n.draft ? n : this.see(n);
  }
  // what the browser says now, not what was known a moment ago
  async there(d, name) { const h = await this.handle(d); try { await h.getFileHandle(name); } catch (e) { if (e.name === 'NotFoundError') return false; if (e.name !== 'TypeMismatchError') throw e; } return true; }
  // The same before something is made or gets another name, so that nothing is lost that the person has just put there
  async now(d, name) { if (!name || name === '.' || name === '..' || /[/\\\0]/.test(name)) this.fail('INVAL'); const n = await this.lookup(d, name); if (n) return n; return await this.there(d, name) ? await this.alias(d, name) || this.fail('EXIST') : null; }
  lose(n) { n.gone = true; if (n.dir) for (const k of n.kids.values()) this.lose(k); if (n.look <= 0) this.drop(n); }
  // -> a node or null, or a promise of it
  lookup(d, name) {
    if (!d.dir) this.fail('NOTDIR'); if (d.gone || !name || name === '.' || name === '..' || /[/\\\0]/.test(name)) return null; const k = d.kids.get(name);
    if (this.fresh(d.listed)) return !k ? this.twin(d, name) ? this.alias(d, name).catch(e => { if (e.name !== 'TypeError') throw e; return null; }) : null : k.dir || k.draft || this.fresh(k.at) ? k : this.sweep(d, k); if (k && k.draft) return k; if (k && k.dir && this.fresh(k.at)) return k; return this.find(d, name, k);
  }
  // Somebody looks at one file after the other: then look at all of them at the same time
  async sweep(d, k) { const t = performance.now(); if (t - d.swept > 1000 || !d.swept) { d.swept = t; d.misses = 0; } if (++d.misses === 4 && d.kids.size < 20000) this.each([...d.kids.values()].filter(n => !n.dir && !n.draft && !this.fresh(n.at)), 64, n => this.see(n).catch(() => {})); try { return await this.see(k); } catch (e) { if (e.name !== 'NotFoundError') throw e; d.listed = 0; return this.find(d, k.name, k); } }
  async find(d, name, k) {
    const t = performance.now(); if (d.listing) { await d.listing; return this.lookup(d, name); } if (t - d.asked > 1000 || !d.asked) { d.asked = t; d.many = 0; } if (++d.many > 3) { await this.list(d); return this.lookup(d, name); }
    const h = await this.handle(d), get = async (f, ...a) => { try { return await f.apply(h, a); } catch (e) { if (e.name === 'NotFoundError' || e.name === 'TypeError') return null; if (e.name === 'TypeMismatchError') return undefined; throw e; } };
    let x = k && k.dir ? undefined : await get(h.getFileHandle, name); if (x === undefined) x = await get(h.getDirectoryHandle, name); k = d.kids.get(name);
    if (!x) { if (k && !k.draft) { d.kids.delete(name); d.changed++; this.lose(k); } return k && k.draft ? k : null; }
    if (k && k.dir !== (x.kind === 'directory')) { this.lose(k); k = null; } if (!k && this.twin(d, name)) return this.alias(d, name); if (!k) this.keep(d, k = this.node(d, name, x)); if (k.dir) { k.at = t; return k; }
    try { return k.draft ? k : await this.see(k); } catch (e) { if (e.name === 'NotFoundError') return null; throw e; }
  }

  // ---- answers
  size(n) { return n.draft ? n.draft.size : n.file ? n.file.size : 0; }
  mtime(n) { return n.set ? n.set.time : n.draft ? n.draft.mtime : n.file ? n.file.lastModified : n.mtime; }
  attr(v, o, n) {
    const size = n.dir ? 4096 : this.size(n), t = this.mtime(n), s = BigInt(Math.floor(t / 1000)), ns = Math.floor((t - Math.floor(t / 1000) * 1000) * 1e6); const own = n.own || {}; v.setBigUint64(o, BigInt(n.ino), true); v.setBigUint64(o + 8, BigInt(size), true); v.setBigUint64(o + 16, BigInt(Math.ceil(size / 512)), true);
    for (let i = 0; i < 3; i++) { v.setBigInt64(o + 24 + i * 8, s, true); v.setUint32(o + 48 + i * 4, ns, true); }
    v.setUint32(o + 60, n.dir ? 0o40000 | (own.mode ?? 0o755) : 0o100000 | (own.mode ?? (n.exec ? 0o755 : 0o644)), true); v.setUint32(o + 64, n.gone ? 0 : 1, true); v.setUint32(o + 68, own.uid || 0, true); v.setUint32(o + 72, own.gid || 0, true); v.setUint32(o + 80, 4096, true);
  }
  entry(v, o, n) { if (n) { v.setBigUint64(o, BigInt(n.id), true); n.look++; this.attr(v, o + 40, n); } v.setBigUint64(o + 16, this.share.folds ? 0n : 1n, true); v.setBigUint64(o + 24, 1n, true); }       // Linux may believe it for a second, but not where a file has several names
  gotEntry(n, open) { const b = new Uint8Array(open ? 144 : 128); this.entry(new DataView(b.buffer), 0, n); if (open) b.set(open.out, 128); return n ? { out: b, node: n.id, undo: open && open.undo } : b; }
  gotAttr(n) { const b = new Uint8Array(104), v = new DataView(b.buffer); v.setBigUint64(0, 1n, true); this.attr(v, 16, n); return b; }
  gotOpen(fh, flags = 0) { const b = new Uint8Array(16), v = new DataView(b.buffer); v.setUint32(0, fh, true); v.setUint32(8, flags, true); return b; }

  // While something gets another name, whatever has to do with it waits, so that nothing is written to, or looked for in, a place that is about to go.
  // hold: { dirs: folders whose names change, under: what moves or is replaced, over: a promise }; busy: what is being answered, { at: nodes, r: a promise }
  touches(h, l) { return l.some(n => { if (h.dirs.includes(n)) return true; for (; n; n = n.parent) if (h.under.includes(n)) return true; return false; }); }
  held(l) { for (const h of this.holds) if (this.touches(h, l)) return h.over; return null; }
  async quiet(h, self) { await Promise.all([...this.busy].filter(x => x !== self && this.touches(h, x.at)).map(x => x.r.catch(() => {}))); }
  request(p, len, msg) { return this.serve({ v: this.all.v, u8: this.all.u8, p, len, pages: () => this.all.pages(msg) }); }
  serve(q) {
    const { v, u8, p, len } = q, op = v.getUint32(p + 4, true), x = { at: [16, op === 12 || op === 45 ? 40 : 16].map(o => this.nodes.get(v.getUint32(p + o, true))).filter(n => n) }, over = this.holds.size ? this.held(x.at) : null;
    if (over) { const b = u8.slice(p, p + len), l = op === 16 ? q.pages().map(b => b.slice()) : []; x.r = over.then(() => this.serve({ v: new DataView(b.buffer), u8: b, p: 0, len, pages: () => l })); } else { x.r = this.answer(q, op, x); if (!(x.r instanceof Promise)) return x.r; }
    this.busy.add(x); return x.r.finally(() => this.busy.delete(x));
  }
  answer({ v, u8, p, len, pages }, op, self) {
    const { dec } = this.all, a = p + 40, u32 = o => v.getUint32(a + o, true), u64 = o => v.getUint32(a + o, true) + v.getUint32(a + o + 4, true) * 2 ** 32, E = Folders.E, write = this.share.write;
    const names = o => dec.decode(u8.slice(a + o, p + len)).split('\0'), n = this.nodes.get(v.getUint32(p + 16, true)), then = (r, f) => r instanceof Promise ? r.then(f) : f(r), ro = () => { if (!write) throw E.ROFS; };
    if (op === 26) { const b = new Uint8Array(64), o = new DataView(b.buffer); o.setUint32(0, 7, true); o.setUint32(4, 45, true); o.setUint32(8, 1 << 20, true);       // INIT
      o.setUint32(12, 1 | 1 << 3 | 1 << 5 | 1 << 12 | 1 << 13 | 1 << 14 | 1 << 18 | 1 << 22, true); o.setUint16(16, 24, true); o.setUint16(18, 18, true); o.setUint32(20, 1 << 20, true); o.setUint32(24, 1e6, true); o.setUint16(28, 256, true); return b; }       // reads in advance, big writes, readdirplus; 1 MB, times in ms
    if (op === 17) { const b = new Uint8Array(80), o = new DataView(b.buffer); for (const [i, x] of [[0, 2 ** 28], [8, 2 ** 28], [16, 2 ** 28], [24, 2 ** 28], [32, 2 ** 28]]) o.setBigUint64(i, BigInt(x), true); o.setUint32(40, 4096, true); o.setUint32(44, 255, true); o.setUint32(48, 4096, true); return b; }       // STATFS: the browser does not say how much room there is
    if (op === 38) return 0; if (op === 50) return this.settle().then(() => 0); if (!n) return E.STALE;       // DESTROY, SYNCFS
    switch (op) {
      case 1: return then(this.lookup(n, names(0)[0]), k => this.gotEntry(k));
      case 3: return n.dir || n.draft || n.gone || this.fresh(n.at) ? this.gotAttr(n) : this.sweep(n.parent, n).then(k => k === n ? this.gotAttr(n) : E.STALE);
      case 14: return this.open(n, u32(0));
      case 15: return this.read(n, u64(8), u32(16));
      case 18: return this.release(n, u32(0) === 1, u32(12) >>> 31);
      case 27: { const fh = this.fh++; this.dirs.set(fh, null); return this.gotOpen(fh); }
      case 28: case 44: return this.readdir(n, u32(0), u32(8), u32(16), op === 44);
      case 29: this.dirs.delete(u32(0)); return 0;
      case 25: return n.draft && u32(0) === 1 && u32(12) && n.writers < 2 ? this.inTurn(n, () => this.commit(n, n.writers < 2)) : 0;       // FLUSH: the last one that has it closes it (see generic.patch), and wants to know whether that worked
      case 20: return n.draft ? this.inTurn(n, () => this.commit(n)) : 0;
      case 30: return 0;
      case 6: case 13: ro(); return E.PERM;       // no links
      case 4: ro(); return this.setattr(n, u32(0), { size: u64(16), mtime: u32(0) & 256 ? Date.now() : u64(40) * 1000 + u32(60) / 1e6, mode: u32(68), uid: u32(76), gid: u32(80) });
      case 8: ro(); return (u32(0) & 0o170000) === 0o100000 ? this.create(n, names(16)[0], u32(0), 0, false) : E.PERM;
      case 9: ro(); return this.mkdir(n, names(8)[0], u32(0));
      case 10: case 11: ro(); return this.remove(n, names(0)[0], op === 11);
      case 12: case 45: { ro(); const l = names(op === 12 ? 8 : 16), to = this.nodes.get(u32(0)); return to ? this.rename(n, l[0], to, l[1], op === 12 ? 0 : u32(8), self) : E.STALE; }
      case 16: ro(); return this.write(n, u64(8), pages(), !!(u32(32) & 1024));       // O_APPEND: where the end is now, which Linux may not know yet
      case 35: ro(); return this.create(n, names(16)[0], u32(4), u32(0), true);
    }
    return E.NOSYS;
  }
  open(n, flags) {
    if (n.dir) return Folders.E.ISDIR; const w = flags & 3; if (w && !this.share.write) return Folders.E.ROFS;
    const go = () => { const stamp = n.file ? n.file.size + '/' + n.file.lastModified : '', keep = n.draft || n.stamp === stamp; n.stamp = stamp; n.opens++; if (w) n.writers++; const r = { out: this.gotOpen(w ? 1 : 0, (keep ? 2 : 0) | (w ? 0 : 32)), undo: () => this.release(n, w, true) };       // undo: whoever wanted it was killed       // 2: Linux may keep what it has read, 32: no FLUSH
      return flags & 512 && w && this.size(n) ? this.inTurn(n, () => { this.draft(n).truncate(0); this.wrote(n); return r; }) : r; };
    return n.draft || n.gone || this.fresh(n.at) && n.file ? go() : this.see(n).then(go);
  }
  // killed: a signal ended the program, so perhaps this is half of what it wanted to write
  release(n, w, killed) {
    n.opens--; if (w) n.writers--; const end = () => { if (!n.opens && n.draft && (n.gone || !n.draft.dirty)) n.draft = null; this.drop(n); return 0; }; if (!w || !n.draft || n.writers) return end();
    if (killed && n.draft.dirty && !n.gone) { const d = n.draft; n.killed = true; setTimeout(() => { if (n.draft === d && n.killed && !n.writers && !this.all.stopped) { n.killed = false; this.whenFree(n, () => this.commit(n, !n.writers)); } }, Folders.LATE); return end(); }
    return this.inTurn(n, () => this.commit(n, !n.writers)).then(end);
  }
  read(n, off, size) {
    if (n.draft) return this.inTurn(n, () => this.again(n, () => { if (!n.draft) return this.read(n, off, size); const l = n.draft.parts(off, off + size); return l.some(b => b instanceof Blob) ? new Blob(l).arrayBuffer().then(b => ({ pages: [new Uint8Array(b)] })) : { pages: l }; }));
    const get = f => f.slice(off, off + size).arrayBuffer().then(b => ({ pages: [new Uint8Array(b)] })); if (n.file && off >= n.file.size) return { pages: [] };
    return n.file ? get(n.file).catch(async e => { if (e.name !== 'NotReadableError' && e.name !== 'NotFoundError') throw e; return get((await this.see(n)).file); }) : this.see(n).then(() => get(n.file));       // it was changed on the computer: then what is in it now
  }
  readdir(d, fh, off, size, plus) {
    if (!off || !this.dirs.get(fh)) { const go = () => { this.dirs.set(fh, [...d.kids.values()]); return this.entries(d, fh, off, size, plus); }; return this.fresh(d.listed) ? go() : this.list(d).then(go); }
    return this.entries(d, fh, off, size, plus);
  }
  entries(d, fh, off, size, plus) {
    const l = this.dirs.get(fh), all = [], head = plus ? 152 : 24; let room = size;
    for (let i = off; i < l.length + 2; i++) { const name = this.all.enc.encode(i ? i === 1 ? '..' : l[i - 2].name : '.'), n = head + name.length + 7 & ~7; if (n > room) break; room -= n; all.push([i, name, n]); }
    const go = () => {
      const b = new Uint8Array(size - room), v = new DataView(b.buffer); let o = 0;
      for (const [i, name, len] of all) { const n = i < 2 ? i && d.parent || d : l[i - 2], h = o + (plus ? 128 : 0); if (plus && i > 1 && !n.gone && (n.dir || n.draft || n.at)) this.entry(v, o, n); v.setBigUint64(h, BigInt(n.ino), true); v.setUint32(h + 8, i + 1, true); v.setUint32(h + 16, name.length, true); v.setUint32(h + 20, n.dir ? 4 : 8, true); b.set(name, h + 24); o += len; }
      return { pages: [b] };
    };
    const old = plus ? all.filter(([i]) => i > 1).map(([i]) => l[i - 2]).filter(n => !n.dir && !n.draft && !n.gone && !this.fresh(n.at)) : []; if (!old.length) return go();
    if (off) this.each(l.slice(off + all.length - 2).filter(n => !n.dir && !n.draft && !n.gone && !this.fresh(n.at)), 32, n => this.see(n).catch(() => {}));       // ls -l wants the others next
    return this.each(old, 64, n => this.see(n).catch(() => {})).then(go);
  }

  // ---- writing
  draft(n) { return n.draft ||= new Draft(n.gone ? null : n.file); }
  wrote(n) { n.set = null; if (!n.gone) this.all.note(n, true); }
  // f(), and once more if what the file held before cannot be read any more because it was changed on the computer
  again(n, f) { const r = f(); return !(r instanceof Promise) ? r : r.catch(async e => { if (n.gone || !['NotReadableError', 'NotFoundError'].includes(e.name)) throw e; await this.see(n); if (n.draft) await n.draft.rebase(n.file); return f(); }); }
  write(n, off, parts, add = false) {
    const now = n.draft || n.gone || n.file && this.fresh(n.at); if (n.turn || !now || (n.draft ? n.draft.from : n.file && n.file.size)) parts = parts.map(b => b.slice()); const size = parts.reduce((k, b) => k + b.length, 0), then = (r, f) => r instanceof Promise ? r.then(f) : f();
    const go = () => then(this.again(n, () => this.draft(n).write(off, parts, add)), () => { this.wrote(n); const b = new Uint8Array(8); new DataView(b.buffer).setUint32(0, size, true); return b; });
    return this.inTurn(n, () => n.draft || n.gone || n.file && this.fresh(n.at) ? go() : this.see(n).then(go));
  }
  // What Linux has written goes to the computer.  last: nobody has the file open for writing any more
  async commit(n, last = false) {
    const d = n.draft; if (!d || n.gone) return 0; if (!d.dirty) { if (last) n.draft = null; return 0; } if (this.share.gone) return Folders.E.NOTCONN; if (!this.share.write) return Folders.E.ROFS;
    try {
      // What was in it counts, unless all of it was cut off: then the file must not change between here and the moment in which the new one takes its place
      const old = d.base && (d.from || d.adds), same = f => f.size === d.base.size && f.lastModified === d.base.lastModified;
      for (let i = 0; ; i++) try {
        const h = await this.handle(n); if (old) { const f = await h.getFile(); if (!same(f)) await d.rebase(f); } if (await d.store(h, old && i < 9 ? async () => same(await h.getFile()) : null)) break;
      } catch (e) {
        if (e.name !== 'NotFoundError' || !d.whole || i > 9) throw e;       // somebody has deleted it on the computer: then it is made anew, or, when there is another one by now, that one is meant
        try { n.h = (await this.make(await this.handle(n.parent), n.name, false))[0]; } catch (x) { if (x !== Folders.E.EXIST) throw x; n.h = null; continue; } await d.store(n.h); break;
      }
      if (n.seeing) await n.seeing.catch(() => {}); d.dirty = n.killed = false; n.file = null; await this.see(n); n.stamp = n.file.size + '/' + n.file.lastModified; if (n.set) n.set.of = n.file.lastModified; n.draft = null; this.all.note(n, false); return 0;
    } catch (e) { const r = this.why(e); if (last) { n.draft = n.stamp = null; n.at = 0; this.all.note(n, false); this.all.tell(this.share.name, 'failed', { path: this.path(n), why: e.message || String(e) }); } return r; }
  }
  async settle() { if (this.share.gone) return; await this.each([...this.all.dirty].filter(n => !n.writers && !n.killed && this.nodes.get(n.id) === n), 4, n => this.whenFree(n, () => this.commit(n))); }
  async whenFree(n, f) { for (let h; (h = this.held([n]));) await h; return this.inTurn(n, f); }       // for what the kernel has not asked for
  // before d gets another name.  Files in it that programs are still writing go on afterwards, with what they have
  async settleBelow(d) { await this.each([...this.all.dirty].filter(n => { for (let x = n; x; x = x.parent) if (x === d) return this.nodes.get(n.id) === n; return false; }), 4, async n => { const r = await this.inTurn(n, () => n !== d && (n.writers || n.killed) ? 0 : this.commit(n)); if (r) throw r; }); if (d.turn) await d.turn.catch(() => {}); }
  added(d, name, h, mode) { const n = this.node(d, name, h); n.own = { mode: mode & 0o7777 }; n.at = performance.now(); n.mtime = Date.now(); this.keep(d, n); this.touched(d); return n; }
  touched(d) { d.changed++; d.mtime = Date.now(); }
  // A new and empty one.  What the browser does not show, links above all, is in the way and stays
  async make(h, name, dir) {
    const x = await (dir ? h.getDirectoryHandle(name, { create: true }) : h.getFileHandle(name, { create: true })); let f = null;
    try { if (dir) await h.getDirectoryHandle(name); else f = await x.getFile(); } catch (e) { if (e.name !== 'NotFoundError') throw e; this.fail('EXIST'); } if (f && f.size) this.fail('EXIST'); return [x, f];
  }
  async create(d, name, mode, flags, open) {
    let n = await this.now(d, name); if (n) { if (n.dir) return Folders.E.ISDIR; if (!open || flags & 128) return Folders.E.EXIST; const r = await this.open(n, flags); return typeof r === 'number' ? r : this.gotEntry(n, r); }
    const [h, f] = await this.make(await this.handle(d), name, false); n = this.added(d, name, h, mode); n.file = f; return this.gotEntry(n, open ? this.open(n, flags) : null);
  }
  async mkdir(d, name, mode) { if (await this.now(d, name)) return Folders.E.EXIST; const n = this.added(d, name, (await this.make(await this.handle(d), name, true))[0], mode); n.listed = performance.now(); return this.gotEntry(n); }
  // A program that has a file open goes on with it when its name is gone.  The browser would not let it: so take a copy
  async orphan(n) {
    if (n.dir || !n.opens) return; if (!n.file && !n.draft) await this.see(n); const d = this.draft(n), l = [], B = 8 << 20; if (!d.base || d.from > 256 << 20) return;
    for (let a = 0; a < d.from; a += B) l.push(new Blob([await d.base.slice(a, Math.min(a + B, d.from)).arrayBuffer()])); d.base = new Blob(l);
  }
  left(d, name, n) { if (d.kids.get(name) === n) d.kids.delete(name); this.touched(d); this.all.note(n, false); n.own = { ...n.own }; this.lose(n); }
  async remove(d, name, dir) {
    const n = await this.lookup(d, name); if (!n) return Folders.E.NOENT; if (n.dir !== dir) return dir ? Folders.E.NOTDIR : Folders.E.ISDIR; 
    return this.inTurn(n, async () => { await this.orphan(n); await (await this.handle(d)).removeEntry(n.name); this.left(d, n.name, n); return 0; });       // in turn: what a program has just closed is not written after that
  }
  moved(n) { n.h = null; n.at = 0; if (n.dir) { n.listed = 0; for (const k of n.kids.values()) this.moved(k); } }
  // Browsers can rename files only in some places.  Elsewhere a copy is made, and when it is complete the old one goes
  async rename(d, name, e, to, flags, self) {
    let open; const hold = { dirs: [d, e], under: [], over: new Promise(r => { open = r; }) }; this.holds.add(hold);
    try { await this.quiet(hold, self); return await this.renamed(d, name, e, to, flags, async (...l) => { hold.under = l; await this.quiet(hold, self); }); } finally { this.holds.delete(hold); open(); }
  }
  async renamed(d, name, e, to, flags, hold) {
    const E = Folders.E, n = await this.lookup(d, name); if (!n) return E.NOENT; if (flags & ~1) return E.INVAL; name = n.name; let t = await this.now(e, to), done = false; if (t === n) return 0; for (let x = e; x; x = x.parent) if (x === n) return E.INVAL;       // not into itself
    if (t && flags & 1) return E.EXIST; if (t && t.dir !== n.dir) return t.dir ? E.ISDIR : E.NOTDIR; await hold(n, ...(t ? [t] : [])); await this.settleBelow(n);
    if (t && t.dir) { await (await this.handle(e)).removeEntry(t.name); this.left(e, t.name, t); t = null; } else if (t) { if (t.turn) await t.turn.catch(() => {}); await this.orphan(t); to = t.name; }
    const h = await this.handle(n), from = await this.handle(d), into = await this.handle(e), time = n.dir ? 0 : this.mtime(n), made = [], can = 'nomove ' + h.kind;
    try {
      if (typeof h.move === 'function' && !this.share[can]) try { if (!t) { await this.make(into, to, n.dir); await into.removeEntry(to); } await (d === e ? h.move(to) : h.move(into, to)); done = true; } catch (x) { if (typeof x === 'number' || x.name === 'NotFoundError') throw x; if (!t) this.share[can] = true; }
      if (!done) { let l; try { l = await this.copy(h, into, to, name, made, t); } catch (x) { await this.unmake(made); throw x; } await this.erase(from, l); }
    } catch (x) { d.listed = e.listed = 0; throw x; }
    if (t) this.left(e, to, t); d.kids.delete(name); this.touched(d); n.parent = e; n.name = to; this.keep(e, n); this.touched(e); this.moved(n);
    if (!n.dir) { await this.see(n).catch(() => {}); if (n.file && n.file.lastModified !== time) n.set = { time, of: n.file.lastModified }; } return 0;
  }
  // -> what was copied, for erase(): [name, handle, what is in it, or the file as it was].  made: what is new because of it, for unmake()
  async copy(h, to, name, old, made, over) {
    if (this.share.gone) this.fail('NOTCONN'); if (h.kind === 'directory') { const [d] = await this.make(to, name, true), l = [], r = []; made.push({ to, name }); for await (const x of h.entries()) l.push(x); await this.each(l, 8, async ([k, x]) => r.push(await this.copy(x, d, k, k, made))); return [old, h, r]; }
    const f = await h.getFile(), t = over ? await to.getFileHandle(name) : (await this.make(to, name, false))[0], m = { to, name, t, size: 0 }; if (!over) made.push(m); const w = await t.createWritable(); try { await w.write(f); await w.close(); } catch (e) { try { await w.abort(); } catch {} throw e; } m.size = f.size; if ((await t.getFile()).size !== f.size) throw new Error(`${name}: the copy is not complete`); return [old, h, f];
  }
  // Only what copy() has made, and a folder only when nothing else is in it
  async unmake(made) { for (const m of made.reverse()) try { if (!m.t || [0, m.size].includes((await m.t.getFile()).size)) await m.to.removeEntry(m.name); } catch {} }
  // One by one, only what was copied and is still the same.  What came or changed meanwhile stays, and what the browser does not show, such as links
  async erase(from, [name, h, l]) {
    if (h.kind === 'directory') { await this.each(l, 8, x => this.erase(h, x)); return from.removeEntry(name).catch(() => {}); } const f = await h.getFile(); if (f.size === l.size && f.lastModified === l.lastModified) await from.removeEntry(name);
  }
  setattr(n, valid, a) {
    if (valid & 7) { n.own ||= {}; if (valid & 1) n.own.mode = a.mode & 0o7777; if (valid & 2) n.own.uid = a.uid; if (valid & 4) n.own.gid = a.gid; }       // as long as the folder is connected: the browser cannot store that
    const times = () => { if (valid & 32) { if (n.dir) n.mtime = a.mtime; else n.set = { time: a.mtime, of: n.draft && n.draft.dirty ? -1 : n.file ? n.file.lastModified : 0 }; } return this.gotAttr(n); };
    if (!(valid & 8)) return n.dir || n.draft || n.file ? times() : this.see(n).then(times); if (n.dir) return Folders.E.ISDIR;
    return this.inTurn(n, async () => { if (!n.draft && !n.gone) await this.see(n); if (this.size(n) !== a.size) { this.draft(n).truncate(a.size); this.wrote(n); } if (!n.writers) { const r = await this.commit(n, true); if (r) return r; } return times(); });
  }
}

// Files that came from <input webkitdirectory>, for browsers that have nothing better: to be read, as they were at that moment
class FolderList {
  constructor(name, files = [], paths = []) { this.kind = 'directory'; this.name = name; this.list = true; this.kids = new Map(); files.forEach((f, i) => { const p = paths[i].split('/').slice(1); let d = this; for (const x of p.slice(0, -1)) { if (!d.kids.has(x)) d.kids.set(x, new FolderList(x)); d = d.kids.get(x); } const name = p[p.length - 1]; d.kids.set(name, { kind: 'file', name, getFile: async () => f }); }); }
  async *entries() { yield* this.kids; }
  async get(name, kind) { const k = this.kids.get(name); if (!k) throw new DOMException('', 'NotFoundError'); if (k.kind !== kind) throw new DOMException('', 'TypeMismatchError'); return k; }
  getFileHandle(name) { return this.get(name, 'file'); }
  getDirectoryHandle(name) { return this.get(name, 'directory'); }
}
if (typeof module !== 'undefined') module.exports = { Folders, FolderTree, FolderList, Draft };
