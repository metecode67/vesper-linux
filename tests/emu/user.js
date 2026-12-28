// node user.js [--root DIR] PROGRAM [ARG...]: a program of the image, or any static one, in the emulator, without a kernel.
// To measure and look at translated code: one thread, no fork, no signals, no terminal. Files are read from DIR (or as they are), written to memory.
// MODS=DIR keeps the translated modules there, named as profiles (--cpu-prof) show them; STATS=1, with -DJIT_STATS also ENTRIES=how many; JIT=threshold; INSNS=size of a translation; NOSIMD=1
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const args = process.argv.slice(2); let root = '';
if (args[0] === '--root') root = path.resolve(args[1]), args.splice(0, 2);
let x, mem, dv, u8, table, imp, njit = 0, jitBytes = 0; const free = [], log = [], trace = process.env.TRACE;
const views = () => { if (!mem || mem !== x.memory.buffer) mem = x.memory.buffer, dv = new DataView(mem), u8 = new Uint8Array(mem); };
const env = {
  jit: (p, n) => {
    let b = new Uint8Array(x.memory.buffer, p, n).slice();
    if (process.env.MODS) {
      const nm = Buffer.from('j' + njit + '_' + where(reg(16))), sec = Buffer.concat([Buffer.from([4]), Buffer.from('name'), Buffer.from([0, nm.length + 1, nm.length]), nm]);
      b = Buffer.concat([b, Buffer.from([0, sec.length]), sec]); fs.writeFileSync(path.join(process.env.MODS, 'j' + njit + '.wasm'), b);
    }
    njit++; jitBytes += n;
    try { const s = free.length ? free.pop() : table.grow(1); table.set(s, new WebAssembly.Instance(new WebAssembly.Module(b), imp).exports.f); return s; }
    catch (e) { fs.writeFileSync('/tmp/bad.wasm', b); console.error('INVALID MODULE', e.message); process.exit(2); }
  },
  retire: s => table.set(s, x.x86_retired),
  unjit: s => { table.set(s, null); free.push(s); },
  now: () => performance.now(),
  fault: why => { console.error(`\n[fault ${why} at ${reg(16).toString(16)}, address ${dv.getBigUint64(cpu + 184, true).toString(16)}]`); code = 139; },
  sys: () => { views(); const r = syscall(Number(reg(0)), ...[7, 6, 2, 10, 8, 9].map(i => Number(BigInt.asIntN(64, reg(i))))); if (r === undefined) return 0; views(); dv.setBigInt64(cpu, BigInt(Math.trunc(r)), true); return 1; },
};
x = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(process.env.WASM || path.join(__dirname, '../../build/emutest/user.wasm'))), { env }).exports;
table = x.__indirect_function_table; imp = { e: { m: x.memory, t: table } };
for (const k in x) if (k.startsWith('x86_jh_')) imp.e[k.slice(7)] = x[k];
if (process.env.NOSIMD) x.x86_set_simd(0);
x.init(+process.env.JIT || 0, +process.env.INSNS || 0); views();
const cpu = x.cpu(), reg = i => dv.getBigUint64(cpu + i * 8, true), setReg = (i, v) => dv.setBigUint64(cpu + i * 8, BigInt(v), true);
let code = 0;

// ---- memory
const R = 1, W = 2, X = 4, pg = v => Math.floor(v / 4096) * 4096, up = v => Math.ceil(v / 4096) * 4096;
function* pieces(va, n) { while (n > 0) { const k = Math.min(n, 4096 - va % 4096), h = x.at(va, 0); views(); if (!h) throw 14; yield [h, k]; va += k; n -= k; } }
const put = (va, b) => { let o = 0; for (const [h, k] of pieces(va, b.length)) u8.set(b.subarray(o, o + k), h), o += k; };
const get = (va, n) => { const b = Buffer.alloc(n); let o = 0; for (const [h, k] of pieces(va, n)) b.set(u8.subarray(h, h + k), o), o += k; return b; };
const str = va => { let s = []; for (;; va++) { const h = x.at(va, 0); views(); if (!h) throw 14; if (!u8[h]) return Buffer.from(s).toString(); s.push(u8[h]); } };
const p32 = (va, v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); put(va, b); }, p64 = (va, v) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); put(va, b); };
const g64 = va => Number(get(va, 8).readBigInt64LE());
let top = 0x7f8000000000, brk = 0, images = 0; const code_ = [], where = rip => { const a = Number(BigInt.asUintN(48, BigInt(rip))), f = code_.find(([lo, hi]) => a >= lo && a < hi); return f ? f[3].replace(/.*\//, '').replace(/\..*/, '') + '_' + (a - f[0] + f[2]).toString(16) : a.toString(16); }; const holes = new Map(), imageOf = new Map();
const mmap = (at, n, prot, file, off) => {
  n = up(n);
  if (!at) { const l = holes.get(n); if (l && l.length) at = l.pop(); else at = top -= n; }
  x.map(at, n, prot || 0x40, 0); views();
  if (!prot) x.map(at, n, 0, 1);
  if (file && prot & 4) code_.unshift([at, at + n, off, file.path]);
  if (file) for (let o = 0; o < n && off + o < file.data.length; o += 4096) { const h = x.at(at + o, file.img || (file.img = imageOf.get(file.path) || (imageOf.set(file.path, ++images), images))); views(); u8.set(file.data.subarray(off + o, Math.min(off + o + 4096, file.data.length)), h); }
  return at;
};

// ---- files
const mfs = new Map(), fds = new Map([[0, { tty: 1, path: '/dev/stdin' }], [1, { out: 1, path: '/dev/stdout' }], [2, { out: 2, path: '/dev/stderr' }]]); let cwd = root ? '/' : process.cwd();
const E = { ENOENT: 2, EACCES: 13, EEXIST: 17, ENOTDIR: 20, EISDIR: 21, EINVAL: 22, ELOOP: 40 };
const bind = (process.env.BIND || '').split('='), host = q => bind[1] && (q + '/').startsWith(bind[0] + '/') ? bind[1] + q.slice(bind[0].length) : root + q;       // BIND=/b=DIR: a directory more
const real = p => { // links stay inside the root
  let at = '', rest = p.split('/').filter(Boolean), n = 0;
  while (rest.length) { const c = rest.shift(); if (c === '.') continue; if (c === '..') { at = path.dirname(at); if (at === '/' || at === '.') at = ''; continue; } const f = host(at + '/' + c); let l; try { l = fs.readlinkSync(f); } catch { at += '/' + c; continue; } if (++n > 40) throw 40; if (l[0] === '/') at = ''; rest.unshift(...l.split('/').filter(Boolean)); }
  return at || '/';
};
const abs = (dir, p) => p[0] === '/' ? p : (dir === -100 ? cwd : fds.get(dir).path) + '/' + p;
const nofd = () => { let i = 0; while (fds.has(i)) i++; return i; };
const load = p => { const q = real(p); if (mfs.has(q)) return mfs.get(q); const h = host(q), st = fs.statSync(h); const f = { path: q, st, data: st.isFile() ? fs.readFileSync(h) : null, names: st.isDirectory() ? fs.readdirSync(h, { withFileTypes: true }) : null }; return f; };
const stat = (va, f) => { const b = Buffer.alloc(144), s = f.st || {}, d = f.data ? f.data.length : 0; b.writeBigUInt64LE(1n, 0); b.writeBigUInt64LE(BigInt(s.ino || 7), 8); b.writeBigUInt64LE(1n, 16); b.writeUInt32LE(f.out || f.tty ? 0x1000 | 0o600 : s.mode || 0x81a4, 24); b.writeBigInt64LE(BigInt(d), 48); b.writeBigInt64LE(4096n, 56); b.writeBigInt64LE(BigInt(Math.ceil(d / 512)), 64); b.writeBigInt64LE(BigInt(Math.floor((s.mtimeMs || 0) / 1e3)), 88); put(va, b); return 0; };
const write = (f, b) => { if (f.out) { fs.writeSync(f.out, b); return b.length; } const end = f.pos + b.length; if (end > (f.file.data.buffer.byteLength - f.file.data.byteOffset) || !f.file.own) { const n = Buffer.alloc(Math.max(end, f.file.data.length) * 2 + 4096); f.file.data.copy(n); f.file.data = n.subarray(0, f.file.data.length); f.file.own = 1; } if (end > f.file.data.length) f.file.data = Buffer.from(f.file.data.buffer, f.file.data.byteOffset, end); b.copy(f.file.data, f.pos); f.pos = end; return b.length; };
const open = (dir, p, fl) => { p = abs(dir, p); if (p === '/dev/null' || p === '/dev/tty') return p === '/dev/tty' ? -6 : (fds.set(dir = nofd(), { null: 1, path: p }), dir); let f; try { f = load(p); if (fl & 0x40 && fl & 0x80) return -17; } catch (e) { if (!(fl & 0x40)) throw e; const q = real(p); mfs.set(q, f = { path: q, st: { mode: 0x81a4, ino: 1000 + mfs.size }, data: Buffer.alloc(0) }); } if (fl & 3 && f.data) mfs.set(f.path, f); if (fl & 0x200) f.data = Buffer.alloc(0), f.own = 0; const n = nofd(); fds.set(n, { path: f.path, file: f, pos: fl & 0x400 ? f.data.length : 0, append: fl & 0x400 }); return n; };
const iov = (va, n) => Array.from({ length: n }, (_, i) => [g64(va + 16 * i), g64(va + 16 * i + 8)]);
const read = (f, va, n, pos) => { if (f.null || f.tty) return 0; if (!f.file.data) return -21; const b = f.file.data.subarray(pos ?? f.pos, (pos ?? f.pos) + n); put(va, b); if (pos === undefined) f.pos += b.length; return b.length; };
const NR = {
  0: (fd, p, n) => read(fds.get(fd), p, n), 17: (fd, p, n, o) => read(fds.get(fd), p, n, o),
  1: (fd, p, n) => { const f = fds.get(fd); return f.null ? n : write(f, get(p, n)); }, 18: (fd, p, n, o) => { const f = fds.get(fd), s = f.pos; f.pos = o; write(f, get(p, n)); f.pos = s; return n; },
  20: (fd, v, n) => iov(v, n).reduce((a, [p, l]) => a + (l ? NR[1](fd, p, l) : 0), 0), 19: (fd, v, n) => { let a = 0; for (const [p, l] of iov(v, n)) { const k = l ? NR[0](fd, p, l) : 0; a += k; if (k < l) break; } return a; },
  2: (p, fl) => open(-100, str(p), fl), 257: (d, p, fl) => open(d, str(p), fl), 3: fd => fds.delete(fd) ? 0 : -9,
  4: (p, b) => stat(b, load(abs(-100, str(p)))), 6: (p, b) => stat(b, load(abs(-100, str(p)))), 5: (fd, b) => stat(b, fds.get(fd).file || fds.get(fd)), 262: (d, p, b, fl) => { const s = str(p); return stat(b, s ? load(abs(d, s)) : fds.get(d).file || fds.get(d)); },
  8: (fd, o, w) => { const f = fds.get(fd); if (!f.file) return -29; return f.pos = o + (w === 1 ? f.pos : w === 2 ? f.file.data.length : 0); },
  9: (at, n, prot, fl, fd, off) => mmap(fl & 0x10 ? at : 0, n, prot & 7, fl & 0x20 ? null : fds.get(fd).file, off), 10: (at, n, prot) => { x.map(at, up(n), prot & 7, 1); return 0; }, 11: (at, n) => { n = up(n); x.map(at, n, 0, 0); if (!holes.has(n)) holes.set(n, []); holes.get(n).push(at); return 0; },
  12: a => { if (a > brk) x.map(up(brk), up(a) - up(brk), 3, 0); if (a) brk = a; return brk; }, 25: (at, n, m, fl) => { if (m <= n) return at; if (!(fl & 1)) return -12; const to = mmap(0, m, 3); for (let o = 0; o < n; o += 4096) { const a = x.at(at + o, 0), b = x.at(to + o, 0); views(); u8.copyWithin(b, a, a + 4096); } NR[11](at, n); return to; },
  21: p => (load(abs(-100, str(p))), 0), 269: (d, p) => (load(abs(d, str(p))), 0), 79: (p, n) => { put(p, Buffer.from(cwd + '\0')); return cwd.length + 1; }, 80: p => { cwd = real(abs(-100, str(p))); return 0; },
  89: (p, b, n) => { const q = abs(-100, str(p)); if (q === '/proc/self/exe') { put(b, Buffer.from(exe)); return exe.length; } const l = Buffer.from(fs.readlinkSync(host(real(path.dirname(q)) + '/' + path.basename(q)))); put(b, l.subarray(0, n)); return Math.min(n, l.length); }, 267: (d, p, b, n) => NR[89](p, b, n),
  217: (fd, p, n) => { const f = fds.get(fd), l = [{ name: '.', isDirectory: () => true }, { name: '..', isDirectory: () => true }, ...f.file.names]; let o = 0; for (; f.pos < l.length; f.pos++) { const nm = Buffer.from(l[f.pos].name + '\0'), len = (19 + nm.length + 7) & ~7, b = Buffer.alloc(len); if (o + len > n) break; b.writeBigInt64LE(BigInt(f.pos + 5), 0); b.writeBigInt64LE(BigInt(f.pos + 1), 8); b.writeUInt16LE(len, 16); b[18] = l[f.pos].isDirectory() ? 4 : 8; nm.copy(b, 19); put(p + o, b); o += len; } return o; },
  16: () => -25, 72: (fd, c, a) => c === 0 || c === 1030 ? (() => { const n = nofd(); fds.set(n, fds.get(fd)); return n; })() : c === 3 ? 2 : 0, 32: fd => NR[72](fd, 0), 33: (a, b) => { fds.set(b, fds.get(a)); return b; }, 77: (fd, n) => { const f = fds.get(fd).file; f.data = f.data.length > n ? f.data.subarray(0, n) : f.data; return 0; },
  87: p => { const q = real(abs(-100, str(p))); return mfs.delete(q) ? 0 : -2; }, 263: (d, p) => NR[87](p), 82: (a, b) => { const p = real(abs(-100, str(a))), q = real(abs(-100, str(b))), f = mfs.get(p); if (!f) return -2; mfs.delete(p); f.path = q; mfs.set(q, f); return 0; },
  158: (c, a) => { if (c === 0x1002) dv.setBigUint64(cpu + 192, BigInt(a), true); else return -22; return 0; }, 218: () => 100, 39: () => 100, 186: () => 100, 110: () => 1, 102: () => 0, 104: () => 0, 107: () => 0, 108: () => 0, 95: () => 18, 63: p => { ['Linux', 'user', '6.18.0', '#1', 'x86_64', ''].forEach((s, i) => put(p + 65 * i, Buffer.from(s + '\0'))); return 0; },
  228: (c, p) => { const t = c ? performance.now() : Date.now(); p64(p, Math.floor(t / 1e3)); p64(p + 8, Math.floor(t % 1e3 * 1e6)); return 0; }, 229: (c, p) => { p64(p, 0); p64(p + 8, 1); return 0; }, 96: p => { p64(p, Math.floor(Date.now() / 1e3)); p64(p + 8, Date.now() % 1e3 * 1e3); return 0; }, 201: () => Math.floor(Date.now() / 1e3), 98: (w, p) => { put(p, Buffer.alloc(144)); return 0; }, 318: (p, n) => { put(p, crypto.randomBytes(n)); return n; },
  13: (s, a, o) => { if (o) put(o, Buffer.alloc(32)); return 0; }, 14: (h, a, o) => { if (o) put(o, Buffer.alloc(8)); return 0; }, 131: () => 0, 28: () => 0, 202: () => 0, 273: () => 0, 203: () => 0, 204: (p, n, m) => { p64(m, 1); return 8; }, 302: (p, r, n, o) => { if (o) p64(o, 8388608), p64(o + 8, 8388608); return 0; }, 97: (r, o) => NR[302](0, r, 0, o), 7: (p, n) => 0, 74: () => 0, 75: () => 0, 91: () => 0, 90: () => 0, 83: () => 0, 137: () => -38, 99: () => -38, 334: () => -38, 332: () => -38, 439: () => -38, 221: () => 0, 24: () => 0, 35: () => 0, 230: () => 0, 160: () => 0, 111: () => 100, 121: () => 100, 124: () => 100, 268: () => 0, 260: () => 0, 280: () => 0, 157: () => 0, 109: () => 0, 145: () => 0, 290: () => -38, 62: () => 0,
  60: c => { code = c; }, 231: c => { code = c; },
};
const syscall = (n, ...a) => { let r; try { r = NR[n] ? NR[n](...a) : (console.error('[no system call ' + n + ']'), -38); } catch (e) { r = typeof e === 'number' ? -e : e.code && E[e.code] ? -E[e.code] : (console.error('[system call ' + n + ': ' + e.message + ']'), -9); } if (trace) console.error(`${n}(${a.map(v => v.toString(16)).join(', ')}) = ${r}`); return r; };

// ---- the program
const exe = root ? real(args[0].includes('/') ? args[0] : '/usr/bin/' + args[0]) : path.resolve(args[0]);
function elf(p, base) {
  const f = load(p), b = f.data, dyn = b.readUInt16LE(16) === 3, n = b.readUInt16LE(56), po = Number(b.readBigUInt64LE(32)); if (!dyn) base = 0; let interp, last = 0, phdr = 0;
  for (let i = 0; i < n; i++) {
    const o = po + i * 56, t = b.readUInt32LE(o), fl = b.readUInt32LE(o + 4), [off, va, , fsz, msz] = [8, 16, 24, 32, 40].map(k => Number(b.readBigUInt64LE(o + k)));
    if (t === 3) interp = b.toString('latin1', off, off + fsz - 1);
    if (t !== 1) continue;
    const prot = (fl & 4 ? R : 0) | (fl & 2 ? W : 0) | (fl & 1 ? X : 0), at = base + pg(va);
    mmap(at, up(va + msz) - pg(va), R | W | X, f, pg(off)); if (msz > fsz) put(base + va + fsz, Buffer.alloc(Math.min(msz - fsz, up(va + fsz) - va - fsz))); for (let z = up(va + fsz); z < up(va + msz); z += 4096) put(base + z, Buffer.alloc(4096));
    x.map(at, up(va + msz) - pg(va), prot, 1); last = Math.max(last, base + va + msz); if (off <= po && po < off + fsz) phdr = base + va + po - off;
  }
  return { entry: base + Number(b.readBigUInt64LE(24)), interp, last, phdr, n, base };
}
const m = elf(exe, 0x555555554000), ld = m.interp ? elf(m.interp, 0x7f8000001000) : null; brk = up(m.last) + 0x1000000;
{
  const sz = 8 << 20, hi = 0x7ffd00000000; x.map(hi - sz, sz, 3, 0); let sp = hi - 64;
  const s = v => { const b = Buffer.from(v + '\0'); sp -= b.length; put(sp, b); return sp; };
  const av = args.map(s), ev = ['PATH=/usr/bin:/bin', 'HOME=/root', 'LANG=C.UTF-8', 'TERM=xterm', 'USER=root', ...(process.env.GENV || '').split(',').filter(Boolean)].map(s), rnd = sp -= 16, pf = s('x86_64'), ex = s(exe);
  const aux = [3, m.phdr, 4, 56, 5, m.n, 6, 4096, 7, ld ? ld.base : 0, 8, 0, 9, m.entry, 11, 0, 12, 0, 13, 0, 14, 0, 16, 0x078bfbff, 17, 100, 23, 0, 25, rnd, 15, pf, 31, ex, 0, 0], v = [args.length, ...av, 0, ...ev, 0, ...aux];
  sp = Math.floor(sp / 16) * 16 - Math.ceil(v.length / 2) * 16; v.forEach((q, i) => p64(sp + 8 * i, q)); setReg(4, sp); setReg(16, (ld || m).entry);
}
const t0 = performance.now(); x.run();
if (process.env.STATS) { console.error(`[${(performance.now() - t0).toFixed(0)} ms, ${njit} modules, ${jitBytes} bytes]`); if (x.x86_stats_ptr) { views(); const v = new BigUint64Array(mem, x.x86_stats_ptr() >>> 0, 4096), top = []; for (let i = 1024; i < 2048; i++) if (v[i]) top.push([Number(v[i]), (i - 1024).toString(16)]); console.error(`[dispatches ${v[0]} slow ${v[1]} interpreted ${v[2]} regions entered ${v[4]} inner returns ${v[5]}; left by call ${v[10]} predicted ${v[11]} jump ${v[12]} jcc ${v[13]} other ${v[14]} indirect ${v[16]}; returns ${v[17]}; called ${v[20]}, of these came back ${v[21]}; ${v[18]} instructions, ${v[19]} blocks helper: ${top.sort((a, b) => b[0] - a[0]).slice(0, 24).map(q => q[1] + ':' + q[0]).join(' ')}]`);
  const n = +process.env.ENTRIES, u = (k, l) => new Uint32Array(mem, Number(v[k]), l), best = (g, f) => [...g.keys()].filter(i => g[i] > 1000).sort((a, b) => g[b] - g[a]).slice(0, n).map(i => f(i) + ':' + g[i]).join(' ');
  if (n) { console.error('[from table slot > to: ' + best(u(1020, 1 << 18), i => (i >> 9) + '>' + (i & 511)) + ']'); for (const [k, w] of [[1023, 'entered'], [1022, 'interpreted'], [1021, 'slow'], [1019, 'left from, or to']]) if (v[k]) console.error(`[${w}: ` + best(u(k, 1 << 20), i => i.toString(16) + '(' + code_.flatMap(([lo, hi]) => { const l = []; for (let a = lo - lo % 0x100000 + i; a < hi; a += 0x100000) if (a >= lo) l.push(where(a)); return l; }).slice(0, 5).join('|') + ')') + ']'); } } }
process.exit(code);
