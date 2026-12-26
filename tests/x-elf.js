// for trying things out only: which file in which store path asks for which other store path, and which libraries are linked
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib'), { spawn } = require('child_process');
const C = 'https://cache.nixos.org/', info = new Map(), T0 = Date.now(); let n = 0; const waiting = []; const slot = (max, st = { n: 0, w: [] }) => async f => { while (st.n >= max) await new Promise(r => st.w.push(r)); st.n++; try { return await f(); } finally { st.n--; const w = st.w.shift(); if (w) w(); } };
const net = slot(48), cpu = slot(5);
const get = h => { if (!info.has(h)) info.set(h, net(async () => { for (let t = 0; t < 5; t++) try { const r = await fetch(C + h + '.narinfo'); if (r.status === 404 || r.status === 403) return null; const o = {}; for (const l of (await r.text()).split('\n')) { const i = l.indexOf(': '); if (i > 0) o[l.slice(0, i)] = l.slice(i + 2); } return { h, name: o.StorePath.slice(44), url: o.URL, file: +o.FileSize, nar: +o.NarSize, comp: o.Compression, refs: (o.References || '').split(' ').filter(Boolean).map(x => x.slice(0, 32)) }; } catch (e) { if (t === 4) throw e; } })); return info.get(h); };
async function closure(h) { const seen = new Map(), go = async h => { if (seen.has(h)) return; seen.set(h, null); const i = await get(h); if (!i) return; seen.set(h, i); await Promise.all(i.refs.map(go)); }; await go(h); return seen; }
// the parts of an ELF file that say what it needs
function elf(b) {
  if (b.length < 64 || b.readUInt32BE(0) !== 0x7f454c46 || b[4] !== 2) return null; const ph = Number(b.readBigUInt64LE(32)), n = b.readUInt16LE(56), seg = []; let dyn = null, interp = '';
  try {
    for (let i = 0; i < n; i++) { const o = ph + i * 56, t = b.readUInt32LE(o), off = Number(b.readBigUInt64LE(o + 8)), va = Number(b.readBigUInt64LE(o + 16)), sz = Number(b.readBigUInt64LE(o + 32)); if (t === 1) seg.push([va, off, sz]); if (t === 2) dyn = [off, sz]; if (t === 3) interp = b.toString('latin1', off, off + sz - 1); }
    if (!dyn) return { needed: [], runpath: [], interp }; const need = []; let str = 0, run = 0; const s = [];
    for (let o = dyn[0]; o + 16 <= dyn[0] + dyn[1]; o += 16) { const t = Number(b.readBigInt64LE(o)), v = Number(b.readBigUInt64LE(o + 8)); if (!t) break; if (t === 1) need.push(v); if (t === 5) str = v; if (t === 15 || t === 29) run = v; if (t === 14) s.push(v); }
    const q = seg.find(([va, , sz]) => str >= va && str < va + sz), so = str - q[0] + q[1], z = o => { const e = b.indexOf(0, so + o); return b.toString('latin1', so + o, e); };
    return { needed: need.map(z), runpath: run ? z(run).split(':').filter(Boolean) : [], interp, soname: s.length ? z(s[0]) : '' };
  } catch (e) { return { needed: [], runpath: [], interp, bad: true }; }
}
async function nar(i) {        // -> what is in it
  const r = await fetch(C + i.url); if (!r.ok) throw new Error(i.url + r.status); const packed = Buffer.from(await r.arrayBuffer()); let b;
  if (i.comp === 'xz') b = await new Promise((ok, no) => { const p = spawn('xz', ['-dc'], { stdio: ['pipe', 'pipe', 'inherit'] }), l = []; p.stdout.on('data', d => l.push(d)).on('end', () => ok(Buffer.concat(l))); p.on('error', no); p.stdin.on('error', () => {}); p.stdin.end(packed); }); else if (i.comp === 'zstd') b = zlib.zstdDecompressSync(packed); else b = packed;
  let o = 0; const str = () => { const n = Number(b.readBigUInt64LE(o)); const s = b.toString('latin1', o + 8, o + 8 + n); o += 8 + ((n + 7) & ~7); return s; }; str(); const out = { n: 0, dirs: 0, elf: {}, links: {}, refs: {}, sizes: {}, scripts: {} };
  const node = p => {
    str(); str(); const t = str();
    if (t === 'regular') { let x = str(), exec = false; if (x === 'executable') { str(); exec = true; x = str(); } let c = b.subarray(0, 0); if (x === 'contents') { const n = Number(b.readBigUInt64LE(o)); c = b.subarray(o + 8, o + 8 + n); o += 8 + ((n + 7) & ~7); str(); } out.n++;
      const k = p.split('/').slice(1, 4).join('/'); const d = out.sizes[k] || (out.sizes[k] = [0, 0]); d[0]++; d[1] += c.length;
      const e = elf(c); if (e) out.elf[p] = e; if (c[0] === 35 && c[1] === 33) out.scripts[p] = c.toString('latin1', 0, Math.min(4000, c.length)).slice(0, exec && /^\/(s?bin|libexec)\//.test(p) ? 4000 : 120);
      const seen = new Set(); for (let at = 0; (at = c.indexOf('/nix/store/', at)) >= 0; at += 43) seen.add(c.toString('latin1', at + 11, at + 43)); for (const h of seen) if (h !== i.h && /^[0-9a-z]{32}$/.test(h)) (out.refs[h] = out.refs[h] || []).push(p); return; }
    if (t === 'symlink') { str(); const to = str(); str(); out.links[p] = to; const m = /^\/nix\/store\/([0-9a-z]{32})/.exec(to); if (m && m[1] !== i.h) (out.refs[m[1]] = out.refs[m[1]] || []).push(p); return; }
    out.dirs++; while (str() === 'entry') { str(); str(); const n = str(); str(); node(p + '/' + n); str(); }
  }; node('');
  for (const h of Object.keys(out.refs)) out.refs[h] = [out.refs[h].length, ...out.refs[h].slice(0, 12)]; return out;
}
(async () => {
  const pk = fs.readFileSync(path.join(__dirname, 'x-packages'), 'utf8').split('\n'), [, x86, arm] = pk[0].split('\t'), by = new Map(pk.slice(1).map(l => l.split('\t')).map(f => [f[0], f]));
  const names = fs.readFileSync(path.join(__dirname, 'x-names2'), 'utf8').split(/\s+/).filter(Boolean), roots = {}, all = new Map();
  for (const name of names) { const f = by.get(name); if (!f) { console.log(name, 'is not there'); continue; } const l = []; for (const h of f[2].match(/.{32}/g)) { const c = [...(await closure(h)).values()].filter(Boolean); if (c.some(x => arm.includes(x.h))) continue; l.push({ h, nar: c.reduce((a, x) => a + x.nar, 0), c }); } l.sort((a, b) => a.nar - b.nar); roots[name] = l.map(x => x.h); for (const x of l) for (const i of x.c) all.set(i.h, i); }
  const todo = [...all.values()].sort((a, b) => b.nar - a.nar); console.log(todo.length, 'paths', (todo.reduce((a, x) => a + x.nar, 0) / 1e9).toFixed(1), 'GB', ((Date.now() - T0) / 1000).toFixed(0)); const out = {}; let done = 0;
  await Promise.all(todo.map(i => cpu(async () => { let d = null; if (i.nar < 1.9e9) for (let t = 0; t < 3; t++) try { d = await nar(i); break; } catch (e) { if (t === 2) console.log(i.name, e.message.slice(0, 200)); } out[i.h] = { name: i.name, file: i.file, nar: i.nar, comp: i.comp, refs: i.refs, d }; if (!(++done % 200)) console.log(done, ((Date.now() - T0) / 1000).toFixed(0)); })));
  const z = zlib.brotliCompressSync(Buffer.from(JSON.stringify({ roots, paths: out })), { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 7, [zlib.constants.BROTLI_PARAM_LGWIN]: 24 } }); console.log('data', z.length); fs.mkdirSync('shots', { recursive: true }); fs.writeFileSync('shots/x-elf.json.br', z);
})().catch(e => { console.log('FAILED', e.stack); process.exit(1); });
