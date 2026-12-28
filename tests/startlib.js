// For tests/start.js and tests/starttime.js: the website form of the page, and a web server like that of GitHub Pages that counts and slows down
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), zlib = require('zlib'), { execFileSync } = require('child_process'), R = path.join(__dirname, '..');
const temp = name => fs.mkdtempSync(path.join(os.tmpdir(), `vesper-${name}-`));
// a finished single file -> a folder with the same system in files, and with the page's code of this checkout
function makeSite(page, env = {}) {
  if (!fs.existsSync(path.join(R, 'build/dl/npm/_xterm_xterm/lib'))) execFileSync(path.join(R, 'tools/fetch.sh'), ['page'], { stdio: 'inherit' });
  const dir = temp('site'); execFileSync(process.execPath, [path.join(R, 'tools/mkhtml.js'), dir], { env: { ...process.env, FROM: path.resolve(page), SITE: '1', FAST: '1', ...env }, stdio: ['ignore', 'ignore', 'inherit'] }); return dir;
}
// the image of a site, packed as tightly as in a release (tools/again.sh is quicker about it, and its images are a seventh larger) -> its path for ROOT
function best(dir) {
  const d = temp('best'), l = fs.readdirSync(path.join(dir, 'machine')).filter(f => /^root-/.test(f)).sort((a, b) => a.split('-')[2].localeCompare(b.split('-')[2], 'en', { numeric: true })), img = path.join(d, 'a.sqfs'); for (const f of l) fs.appendFileSync(img, fs.readFileSync(path.join(dir, 'machine', f)));
  const sh = (c, ...a) => execFileSync('sudo', ['-n', c, ...a], { cwd: d, stdio: ['ignore', 'ignore', 'inherit'] }); sh('unsquashfs', '-q', '-n', '-d', 'root', img); execFileSync('sudo', ['-n', 'env', 'START=distro/start.list', 'BS=262144', path.join(R, 'tools/mksq.sh'), path.join(d, 'root'), path.join(d, 'b.sqfs'), '19'], { stdio: ['ignore', 'ignore', 'inherit'] }); return path.relative(R, path.join(d, 'b.sqfs'));
}
// dir: what it serves, may be changed; other: path -> text in place of a file; age: seconds that a browser may take it from its own cache; rate: Mbit/s for all requests together, 0 without a limit; delay: ms until an answer starts
class Site {
  constructor(dir, rate = 0, delay = 0) { Object.assign(this, { dir, rate, delay, log: [], live: new Set(), down: false, broken: null, other: {}, age: 600 }); this.tick = setInterval(() => this.pump(), 5); this.last = performance.now(); this.open = new Set(); }
  async listen(port = 0) { this.srv = http.createServer((q, s) => this.answer(q, s)); this.srv.on('connection', c => { this.open.add(c); c.on('close', () => this.open.delete(c)); }); await new Promise(ok => this.srv.listen(port, '127.0.0.1', ok)); this.port = this.srv.address().port; this.url = `http://localhost:${this.port}/`; return this; }
  cut() { this.down = true; for (const c of this.open) c.destroy(); this.live.clear(); }       // the connection is gone; down = false brings it back
  async answer(q, s) {
    if (this.down) return q.socket.destroy(); if (this.delay) await new Promise(r => setTimeout(r, this.delay));
    const p = decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'), f = path.join(this.dir, p), entry = { p, from: 0, sent: 0, at: performance.now(), range: q.headers.range || '' }; this.log.push(entry);
    const own = this.other[p]; if (own === undefined && (f.indexOf(this.dir) || !fs.existsSync(f)) || this.broken && this.broken(p)) { entry.status = this.broken && this.broken(p) || 404; s.writeHead(entry.status, { 'Content-Length': 0 }); return s.end(); }
    let b = own === undefined ? fs.readFileSync(f) : Buffer.from(own); const type = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', wasm: 'application/wasm', json: 'application/json', webmanifest: 'application/manifest+json', png: 'image/png', svg: 'image/svg+xml' }[f.split('.').pop()] || 'application/octet-stream';
    const st = own === undefined && fs.statSync(f), tag = st ? `"${st.size.toString(16)}-${Math.round(st.mtimeMs).toString(16)}"` : `"${require('crypto').createHash('sha1').update(b).digest('hex')}"`, h = { 'Content-Type': type, ETag: tag, 'Cache-Control': `max-age=${this.age}`, 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*' };
    if (q.headers['if-none-match'] === tag) { entry.status = 304; s.writeHead(304, h); return s.end(); }
    const m = /^bytes=(\d+)-(\d+)$/.exec(q.headers.range || ''); let status = 200;
    if (m) { status = 206; const e = Math.min(+m[2], b.length - 1); h['Content-Range'] = `bytes ${m[1]}-${e}/${b.length}`; entry.from = +m[1]; b = b.subarray(+m[1], e + 1); }
    else if (/html|javascript|json/.test(type) && /gzip/.test(q.headers['accept-encoding'] || '')) { b = zlib.gzipSync(b); h['Content-Encoding'] = 'gzip'; }
    h['Content-Length'] = b.length; entry.status = status; entry.size = b.length; s.writeHead(status, h); if (q.method === 'HEAD') return s.end(); if (!this.rate) { entry.sent = b.length; return s.end(b); }
    const job = { b, at: 0, s, entry }; this.live.add(job); s.on('close', () => this.live.delete(job)); s.flushHeaders();
  }
  pump() {     // the same share for each request that is under way
    const now = performance.now(); let left = this.rate ? this.rate * 125 * Math.min(now - this.last, 100) : Infinity; this.last = now;
    while (left > 0 && this.live.size) { const share = Math.max(1460, left / this.live.size); let any = false; for (const j of this.live) { if (left <= 0) break; if (j.s.writableLength > 1 << 20) continue; const n = Math.min(share, j.b.length - j.at, left) | 0; if (!n) { if (j.at >= j.b.length) { j.s.end(); this.live.delete(j); } else left = 0; continue; } j.s.write(j.b.subarray(j.at, j.at + n)); j.at += n; j.entry.sent = j.at; left -= n; any = true; if (j.at >= j.b.length) { j.s.end(); this.live.delete(j); } } if (!any) break; }
  }
  bytes(re = /./) { return this.log.filter(e => re.test(e.p)).reduce((n, e) => n + e.sent, 0); }
  count(re = /./) { return this.log.filter(e => re.test(e.p)).length; }
  forget() { this.log = this.log.filter(e => 0); }
  close() { clearInterval(this.tick); this.cut(); this.srv.close(); }
}
// the files of a squashfs image, by where their data lies: [{ path, at, size (packed), full }...]; small ones share a fragment block, which is listed as [n files]
function squashFiles(img) {
  const zlib = require('zlib'), u16 = o => img.readUInt16LE(o), u64 = o => Number(img.readBigUInt64LE(o)), BS = img.readUInt32LE(12), inodes = u64(64), dirs = u64(72), frags = u64(80);
  const table = (from, to) => { const out = [], at = new Map(); let n = 0; while (from < to) { at.set(from, n); const h = u16(from), len = h & 0x7fff, d = img.subarray(from + 2, from + 2 + len), b = h & 0x8000 ? d : zlib.zstdDecompressSync(d); out.push(b); n += b.length; from += 2 + len; } return { b: Buffer.concat(out), at }; };
  const nfrag = img.readUInt32LE(16), blocks = Math.ceil(nfrag / 512), fb = nfrag ? u64(frags) : 0, I = table(inodes, dirs), D = table(dirs, fb || frags), F = nfrag ? table(fb, frags) : { b: Buffer.alloc(0) };
  const frag = Array.from({ length: nfrag }, (_, i) => ({ at: Number(F.b.readBigUInt64LE(i * 16)), size: F.b.readUInt32LE(i * 16 + 8) & 0xffffff, names: [] })), files = [];
  const inode = (block, off) => {
    const b = I.b, o = I.at.get(inodes + block) + off, type = b.readUInt16LE(o);
    if (type === 1) return { dir: b.readUInt32LE(o + 16), off: b.readUInt16LE(o + 26), size: b.readUInt16LE(o + 24) }; if (type === 8) return { dir: b.readUInt32LE(o + 24), off: b.readUInt16LE(o + 34), size: b.readUInt32LE(o + 20) };
    if (type !== 2 && type !== 9) return {}; const x = type === 9, at = x ? Number(b.readBigUInt64LE(o + 16)) : b.readUInt32LE(o + 16), full = x ? Number(b.readBigUInt64LE(o + 24)) : b.readUInt32LE(o + 28), f = b.readUInt32LE(o + (x ? 44 : 20)), n = f === 0xffffffff ? Math.ceil(full / BS) : Math.floor(full / BS);
    let size = 0; for (let i = 0; i < n; i++) size += b.readUInt32LE(o + (x ? 56 : 32) + i * 4) & 0xffffff; return { file: true, at, size, full, f };
  };
  const walk = (d, path) => {
    let o = D.at.get(dirs + d.dir) + d.off; const end = o + d.size - 3;
    while (o < end) { const n = D.b.readUInt32LE(o) + 1, block = D.b.readUInt32LE(o + 4); o += 12; for (let i = 0; i < n; i++) { const off = D.b.readUInt16LE(o), len = D.b.readUInt16LE(o + 6) + 1, name = path + D.b.toString('utf8', o + 8, o + 8 + len); o += 8 + len; const x = inode(block, off); if (x.file) { if (x.f !== 0xffffffff) frag[x.f].names.push(name); if (x.size) files.push({ path: name, at: x.at, size: x.size, full: x.full }); } else if (x.dir !== undefined && x.size > 3) walk(x, name + '/'); } }
  };
  const root = Number(img.readBigUInt64LE(32)); walk(inode(Math.floor(root / 65536), root % 65536), '');
  for (const [i, f] of frag.entries()) files.push({ path: `[fragment ${i}: ${f.names.length} files]`, names: f.names, at: f.at, size: f.size });
  return files.sort((a, b) => a.at - b.at);
}
// notes in the page when what happens, in ms since the navigation: window.marks
const watch = `if (parent === window) { const M = window.marks = { t: {}, out: '', lines: [] }, W = Worker, mark = n => { if (!(n in M.t)) M.t[n] = Math.round(performance.now()); };
  M.long = 0; try { new PerformanceObserver(l => { for (const e of l.getEntries()) { M.long += e.duration; M.longest = Math.max(M.longest || 0, e.duration); (M.tasks ||= []).push([Math.round(e.startTime), Math.round(e.duration)]); } }).observe({ entryTypes: ['longtask'], buffered: true }); } catch {}
  window.Worker = class extends W { constructor(...a) { super(...a); mark('worker'); this.addEventListener('message', e => { const d = e.data; if (!d || !d.t) return; mark(d.t); if (d.t === 'rom') (M.rom ||= []).push([Math.round(performance.now()), d.i]); if (d.t === 'ctl' && d.ch === 0) mark('ctl ' + String.fromCharCode(d.b[0])); if (d.t === 'out' && d.port === 0) { M.out += String.fromCharCode(...d.b); if (/\\u276f|\\xe2\\x9d\\xaf/.test(M.out)) mark('prompt'); if (/Run \\/init/.test(M.out)) mark('init'); } }); }
    postMessage(m, ...a) { if (m && m.t === 'boot') mark('boot'); if (m && m.t === 'rom') { M.pieces = (M.pieces || 0) + 1; M.lastPiece = Math.round(performance.now()); } super.postMessage(m, ...a); } };
  new MutationObserver(() => { if (document.body && document.body.dataset.ready) mark('desktop'); }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-ready'] }); }`;
module.exports = { temp, makeSite, best, Site, watch, squashFiles };
