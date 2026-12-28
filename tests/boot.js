// node tests/boot.js [-m MB] [-i initrd] [-d disk] [-t seconds] [-a cmdline] [--in text]
const fs = require('fs'), path = require('path');
const { Machine, IRQ } = require('../web/machine.js');
const { Network } = require('../web/net.js');
const a = process.argv.slice(2), opt = { m: '256', t: '20', a: '' }, disks = [];
for (let i = 0; i < a.length; i++) { const k = a[i].replace(/^-+/, ''); if (k === 'd') disks.push(a[++i]); else opt[k] = a[++i]; }
const t0 = performance.now();
let out = '';
let folders;
if (process.env.FOLDER) {
  const { Folders } = require('../web/folder.js'), { HostDir } = require('./hostdir.js'), [name, at] = process.env.FOLDER.split(':');
  folders = new Folders({ tell: (...a) => { if (a[1] !== 'unsaved') console.error('[folder: ' + JSON.stringify(a) + ']'); }, log: s => console.error('[' + s + ']') }); folders.connect(name, new HostDir(at), !process.env.RO);
}
const m = new Machine({ simd: !process.env.NOSIMD, folders,
  memoryMB: +opt.m, startMB: +(process.env.START || 0),
  disks: disks.map(f => { const d = fs.readFileSync(f); return { size: d.length, readonly: true, rw(w, o, b) { if (w) return false; b.set(d.subarray(o, o + b.length)); return true; } }; }),
  console: (port, b) => { process.stdout.write(b); out += Buffer.from(b).toString('latin1'); if (opt.until && out.includes(opt.until)) done(0); },
  halt: why => { done(0, 'halt ' + why); },
  panic: s => { console.error('\nPANIC ' + s); setTimeout(() => done(1), 200); },
  crash: e => { console.error('\nCRASH', e.stack.replace(/wasm:\/\/wasm\/[^:]*:/g, '')); done(2); },
  log: s => console.error('[' + s + ']'),
  jitError: (b) => fs.writeFileSync(require('path').join(require('os').tmpdir(), 'bad.wasm'), b),
});
function emuStats() {
  const f = m.x && m.x.x86_stats_ptr;
  if (!f) return;
  const v = new BigUint64Array(m.memory.buffer, f() >>> 0, 2048), top = [];
  for (let i = 1024; i < 2048; i++) if (v[i]) top.push([Number(v[i]), (i - 1024).toString(16)]);
  if (process.env.ENTRIES) {
    const g = new Uint32Array(m.memory.buffer, Number(v[1020]), 1 << 18);
    console.error('edges: ' + [...g.keys()].filter(i => g[i] > 1000).sort((a, b) => g[b] - g[a]).slice(0, +process.env.ENTRIES).map(i => (i >> 9) + '>' + (i & 511) + ':' + g[i]).join(' '));
    for (const [j, n] of [[1023, 'regions'], [1022, 'interpreted'], [1021, 'slow']]) {
    const e = new Uint32Array(m.memory.buffer, Number(v[j]), 1 << 20);
    console.error(n + ': ' + [...e.keys()].filter(i => e[i] > 1000).sort((a, b) => e[b] - e[a]).slice(0, +process.env.ENTRIES).map(i => i.toString(16) + ':' + e[i]).join(' '));
    }
  }
  if (process.env.HIST) { const e = new Uint32Array(m.memory.buffer, Number(v[1022]), 1 << 20), h = Array.from({ length: 14 }, () => [0, 0]); for (const n of e) if (n) { const b = Math.min(13, Math.floor(Math.log2(n))); h[b][0]++; h[b][1] += n; } console.error('dispatches by how often a block was interpreted: ' + h.map(([a, b], i) => `${2 ** i}+: ${a} blocks ${(b / 1e3).toFixed(0)}k`).join(', ')); }
  console.error(`dispatches ${v[0]} slow ${v[1]} interpreted ${v[2]} regions entered ${v[4]} inner returns ${v[5]}; flush-all ${v[6]} moved ${v[7]} switches ${v[8]} new-ctx ${v[9]} codepages ${v[10]} flushed ${v[11]}; helper: ` + top.sort((a, b) => b[0] - a[0]).slice(0, 24).map(x => x[1] + ':' + x[0]).join(' '));
}
function done(c, why) { emuStats(); console.error(`\n[${why || 'done'}: ${((performance.now() - t0) / 1000).toFixed(2)}s`, JSON.stringify(m.stats), ']'); process.exit(c); }
if (opt.net) {
  const net = m.o.net = new Network({ toGuest: (f, raw) => m.netInput(f, raw), big: true, log: s => console.error('[net: ' + s + ']') });
  net.caPem().then(pem => { const t = setInterval(() => { if (m.ctlInput(Buffer.from('C' + pem))) clearInterval(t); }, 50); });
  if (opt.get) setTimeout(() => net.get(+opt.get, '/').then(r => console.error('\n[GET ' + r.status + ' ' + JSON.stringify(r.headers) + ' ' + Buffer.from(r.body).toString().slice(0, 300) + ']'), e => console.error('[GET failed ' + e.message + ']')), +(opt.getat || 3) * 1000);
}
module.exports = { m, opt, folders };
setTimeout(() => done(0, 'timeout'), +opt.t * 1000);
if (opt.spin) { let n = 0; const im = m.imports.bind(m); m.imports = () => { const i = im(), f = i.env.host_now_ms; i.env.host_now_ms = () => { if (++n > +opt.spin) throw new Error('spin limit'); return f(); }; return i; }; }
const bin = fs.readFileSync(opt.k || path.join(__dirname, '../build/vmlinux.wasm'));
m.sizes[0] = [100, 30];
m.boot(new WebAssembly.Module(bin), 'console=hvc0 ' + opt.a, opt.i && fs.readFileSync(opt.i)).then(() => {
  if (!opt.in) return;
  // --in: lines separated by \n; each is typed when the shell prompt shows up again (--ps, default '# ')
  const lines = opt.in.replace(/\\n/g, '\n').replace(/\\x([0-9a-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).split('\n');
  const ps = Buffer.from(opt.ps || '# ').toString('latin1');
  let seen = 0;
  setInterval(() => {
    if (!lines.length || out.length <= seen || !out.slice(seen).replace(/\x1b(\[[0-9;?]*[a-zA-Z]|\][^\x07]*\x07)/g, '').trimEnd().endsWith(ps.trimEnd())) return;
    seen = out.length;
    m.consoleInput(0, Buffer.from(lines.shift() + '\n'));
  }, 5);
});
