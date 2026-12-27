// For tests/start.js and tests/starttime.js: the website form of the page, and a web server like that of GitHub Pages that counts and slows down
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), zlib = require('zlib'), { execFileSync } = require('child_process'), R = path.join(__dirname, '..');
const temp = name => fs.mkdtempSync(path.join(os.tmpdir(), `vesper-${name}-`));
// a finished single file -> a folder with the same system in files, and with the page's code of this checkout
function makeSite(page, env = {}) {
  if (!fs.existsSync(path.join(R, 'build/dl/npm/_xterm_xterm/lib'))) execFileSync(path.join(R, 'tools/fetch.sh'), ['page'], { stdio: 'inherit' });
  const dir = temp('site'); execFileSync(process.execPath, [path.join(R, 'tools/mkhtml.js'), dir], { env: { ...process.env, FROM: path.resolve(page), SITE: '1', FAST: '1', ...env }, stdio: ['ignore', 'ignore', 'inherit'] }); return dir;
}
// dir: what it serves, may be changed; rate: Mbit/s for all requests together, 0 without a limit; delay: ms until an answer starts
class Site {
  constructor(dir, rate = 0, delay = 0) { Object.assign(this, { dir, rate, delay, log: [], live: new Set(), down: false, broken: null }); this.tick = setInterval(() => this.pump(), 5); this.last = performance.now(); this.open = new Set(); }
  async listen(port = 0) { this.srv = http.createServer((q, s) => this.answer(q, s)); this.srv.on('connection', c => { this.open.add(c); c.on('close', () => this.open.delete(c)); }); await new Promise(ok => this.srv.listen(port, '127.0.0.1', ok)); this.port = this.srv.address().port; this.url = `http://localhost:${this.port}/`; return this; }
  cut() { this.down = true; for (const c of this.open) c.destroy(); this.live.clear(); }       // the connection is gone; down = false brings it back
  async answer(q, s) {
    if (this.down) return q.socket.destroy(); if (this.delay) await new Promise(r => setTimeout(r, this.delay));
    const p = decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'), f = path.join(this.dir, p), entry = { p, from: 0, sent: 0, at: performance.now(), range: q.headers.range || '' }; this.log.push(entry);
    if (f.indexOf(this.dir) || !fs.existsSync(f) || this.broken && this.broken(p)) { entry.status = this.broken && this.broken(p) || 404; s.writeHead(entry.status, { 'Content-Length': 0 }); return s.end(); }
    let b = fs.readFileSync(f); const type = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', wasm: 'application/wasm', json: 'application/json', webmanifest: 'application/manifest+json', png: 'image/png', svg: 'image/svg+xml' }[f.split('.').pop()] || 'application/octet-stream';
    const st = fs.statSync(f), tag = `"${st.size.toString(16)}-${Math.round(st.mtimeMs).toString(16)}"`, h = { 'Content-Type': type, ETag: tag, 'Cache-Control': 'max-age=600', 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*' };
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
// notes in the page when what happens, in ms since the navigation: window.marks
const watch = `if (parent === window) { const M = window.marks = { t: {}, out: '', lines: [] }, W = Worker, mark = n => { if (!(n in M.t)) M.t[n] = Math.round(performance.now()); };
  M.long = 0; try { new PerformanceObserver(l => { for (const e of l.getEntries()) { M.long += e.duration; M.longest = Math.max(M.longest || 0, e.duration); (M.tasks ||= []).push([Math.round(e.startTime), Math.round(e.duration)]); } }).observe({ entryTypes: ['longtask'], buffered: true }); } catch {}
  window.Worker = class extends W { constructor(...a) { super(...a); mark('worker'); this.addEventListener('message', e => { const d = e.data; if (!d || !d.t) return; mark(d.t); if (d.t === 'rom') (M.rom ||= []).push([Math.round(performance.now()), d.i]); if (d.t === 'ctl' && d.ch === 0) mark('ctl ' + String.fromCharCode(d.b[0])); if (d.t === 'out' && d.port === 0) { M.out += String.fromCharCode(...d.b); if (/\\u276f|\\xe2\\x9d\\xaf/.test(M.out)) mark('prompt'); if (/Run \\/init/.test(M.out)) mark('init'); } }); }
    postMessage(m, ...a) { if (m && m.t === 'boot') mark('boot'); if (m && m.t === 'rom') { M.pieces = (M.pieces || 0) + 1; M.lastPiece = Math.round(performance.now()); } super.postMessage(m, ...a); } };
  new MutationObserver(() => { if (document.body && document.body.dataset.ready) mark('desktop'); }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-ready'] }); }`;
module.exports = { temp, makeSite, Site, watch };
