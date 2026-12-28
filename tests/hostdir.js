// A folder of this computer with the handles that browsers have (FileSystemDirectoryHandle), for tests in Node (tests/share.js).
//   FOLDER=NAME:PATH ./run.sh ...: tests/boot.js connects it, for mount -t hostfolder NAME /mnt/NAME; RO=1 read-only, MOVE=0 as in browsers that cannot rename
'use strict';
const fs = require('fs'), path = require('path'), P = fs.promises;
const no = (name, msg = '') => { throw new DOMException(msg, name); }, stat = p => P.lstat(p).catch(() => null);       // links are not there for a browser: it neither lists nor opens them
const seen = s => s && !s.isSymbolicLink();
const good = n => { if (typeof n !== 'string' || !n || n === '.' || n === '..' || /[/\\]/.test(n) || /[.\s]$/.test(n)) throw new TypeError('Name is not allowed.'); return n; };
const count = {}, slow = () => module.exports.slow && new Promise(r => setTimeout(r, module.exports.slow));       // so that something else can happen meanwhile
// fold: as on Windows and macOS, where README and readme are the same file
const fold = s => s.normalize().toLowerCase(), real = (dir, name) => { const n = good(name); if (!module.exports.fold) return path.join(dir, n); let l = []; try { l = fs.readdirSync(dir); } catch {} return path.join(dir, l.includes(n) ? n : l.find(x => fold(x) === fold(n)) || n); };
class Handle {
  constructor(at) { this.at = at; this.name = path.basename(at); if (process.env.MOVE === '0') this.move = undefined; }
  async move(a, b) { const to = b === undefined ? path.join(path.dirname(this.at), good(a)) : path.join(a.at, good(b)); if (!await stat(this.at)) no('NotFoundError'); if (seen(await stat(to)) && !(module.exports.fold && fold(to) === fold(this.at))) no('InvalidModificationError'); await P.rename(this.at, to); await slow(); this.at = to; this.name = path.basename(to); }
}
class HostFile extends Handle {
  kind = 'file';
  async getFile() { count.getFile = (count.getFile || 0) + 1; const s = await stat(this.at); if (!s || !s.isFile()) no('NotFoundError'); const b = s.size ? await fs.openAsBlob(this.at) : new Blob([]); return Object.defineProperties(b, { name: { value: this.name }, lastModified: { value: Math.floor(s.mtimeMs) } }); }
  async createWritable({ keepExistingData = false } = {}) {
    count.createWritable = (count.createWritable || 0) + 1; if (!(await stat(this.at))?.isFile()) no('NotFoundError'); const swap = `${this.at}.${Math.random().toString(36).slice(2)}.crswap`; if (keepExistingData) await P.copyFile(this.at, swap); const f = await P.open(swap, keepExistingData ? 'r+' : 'w'); let pos = 0, open = true; if (module.exports.meanwhile) module.exports.meanwhile(this.at);
    const bytes = async d => typeof d === 'string' ? Buffer.from(d) : new Uint8Array(await new Blob([d]).arrayBuffer());
    return { write: async d => { if (!open) throw new TypeError('closed'); const w = d.type === 'write' ? d : { data: d, position: pos }, b = await bytes(w.data); if (module.exports.full) no('QuotaExceededError'); if (b.length) await f.write(b, 0, b.length, w.position); pos = w.position + b.length; },
      truncate: n => f.truncate(n), close: async () => { open = false; await f.close(); await P.rename(swap, this.at); }, abort: async () => { if (!open) return; open = false; await f.close(); await P.unlink(swap); } };
  }
}
class HostDir extends Handle {
  kind = 'directory';
  async *entries() { count.entries = (count.entries || 0) + 1; for (const e of await P.readdir(this.at, { withFileTypes: true }).catch(() => no('NotFoundError'))) if (!e.name.endsWith('.crswap')) if (e.isDirectory()) yield [e.name, new HostDir(path.join(this.at, e.name))]; else if (e.isFile()) yield [e.name, new HostFile(path.join(this.at, e.name))]; }
  async get(name, dir, create) {
    const p = real(this.at, name); let s = await stat(p); if (s && s.isSymbolicLink()) { if (!create) no('NotFoundError'); s = await P.stat(p).catch(() => null); if (!s || s.isDirectory() !== dir) no('TypeMismatchError'); return dir ? new HostDir(p) : new HostFile(p); } if (!s) { if (!create || !await stat(this.at)) no('NotFoundError'); if (dir) await P.mkdir(p); else await P.writeFile(p, ''); s = await stat(p); }
    if (s.isDirectory() !== dir) no('TypeMismatchError'); return dir ? new HostDir(p) : new HostFile(p);
  }
  getFileHandle(name, { create = false } = {}) { return this.get(name, false, create); }
  getDirectoryHandle(name, { create = false } = {}) { return this.get(name, true, create); }
  async removeEntry(name, { recursive = false } = {}) { const p = real(this.at, name), s = await stat(p); if (!seen(s)) no('NotFoundError'); if (s.isDirectory() && !recursive && (await P.readdir(p)).length) no('InvalidModificationError'); await P.rm(p, { recursive: s.isDirectory() }); await slow(); }
}
module.exports = { HostDir, HostFile, count, full: false, fold: false, slow: 0, meanwhile: null };
