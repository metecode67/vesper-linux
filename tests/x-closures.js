// for trying things out only: what the closures of popular programs hold
'use strict';
const fs = require('fs'), path = require('path'), { execSync } = require('child_process');
const site = process.env.RUNNER_TEMP;
const C = 'https://cache.nixos.org/', info = new Map();
let n = 0; const wait = []; async function slot(f) { while (n >= 64) await new Promise(r => wait.push(r)); n++; try { return await f(); } finally { n--; const w = wait.shift(); if (w) w(); } }
const get = h => { if (!info.has(h)) info.set(h, slot(async () => { for (let t = 0; t < 4; t++) try { const r = await fetch(C + h + '.narinfo'); if (r.status === 404 || r.status === 403) return null; const o = {}; for (const l of (await r.text()).split('\n')) { const i = l.indexOf(': '); if (i > 0) o[l.slice(0, i)] = l.slice(i + 2); } return { h, name: o.StorePath.slice(44), file: +o.FileSize, nar: +o.NarSize, comp: o.Compression, refs: (o.References || '').split(' ').filter(Boolean).map(x => x.slice(0, 32)) }; } catch (e) { if (t === 3) throw e; } })); return info.get(h); };
async function closure(h) { const seen = new Map(), go = async h => { if (seen.has(h)) return; seen.set(h, null); const i = await get(h); if (!i) return; seen.set(h, i); await Promise.all(i.refs.map(go)); }; await go(h); return seen; }
const M = x => (x / 1e6).toFixed(1);
(async () => {
  const idx = (await (await fetch('https://raw.githubusercontent.com/metecode67/vesper-linux/main/README.md')).text()).length; void idx;
  const pk = fs.readFileSync(path.join(__dirname, 'x-packages'), 'utf8').split('\n'), [, x86, arm] = pk[0].split('\t'), by = new Map(pk.slice(1).map(l => l.split('\t')).map(f => [f[0], f]));
  const names = (process.env.NAMES || fs.readFileSync(path.join(__dirname, 'x-names'), 'utf8')).split(/\s+/).filter(Boolean), out = {};
  for (const name of names) {
    const f = by.get(name); if (!f) { console.log(`${name}: not in the index`); continue; }
    const hs = f[2].match(/.{32}/g), t0 = Date.now(), all = await Promise.all(hs.map(closure)), l = [];
    hs.forEach((h, i) => { const c = [...all[i].values()], miss = [...all[i]].filter(x => !x[1]).map(x => x[0]), k = c.filter(Boolean), nar = k.reduce((a, x) => a + x.nar, 0), file = k.reduce((a, x) => a + x.file, 0), keys = new Set(all[i].keys()), kind = [...keys].some(x => x86.includes(x)) ? 'x86' : [...keys].some(x => arm.includes(x)) ? 'arm' : '?'; l.push({ h, kind, nar, file, n: k.length, miss, k }); });
    console.log(`== ${name} ${f[1]}: ` + l.map(x => `${x.kind} ${x.n} parts ${M(x.file)}/${M(x.nar)}${x.miss.length ? ' MISSING ' + x.miss : ''}`).join(' | '), `${Date.now() - t0} ms`);
    const w = l.filter(x => x.kind !== 'arm').sort((a, b) => a.nar - b.nar)[0]; if (!w) continue; out[name] = w;
    const big = [...w.k].sort((a, b) => b.nar - a.nar).slice(0, name.startsWith('firefox') ? 90 : 14); console.log('   ' + big.map(x => `${x.name} ${M(x.file)}/${M(x.nar)}`).join(', '));
    if (name === 'firefox' || name === 'libreoffice' || name === 'gimp') { const root = w.k.find(x => x.h === w.h); console.log('   refs of the root: ' + root.refs.map(r => (w.k.find(x => x.h === r) || {}).name).join(' ')); for (const b of big.slice(0, 40)) console.log(`     ${b.name} <- ${w.k.filter(x => x.refs.includes(b.h) && x.h !== b.h).slice(0, 8).map(x => x.name).join(' ')}`); }
  }
  // sharing: how much is new for each, if everything before it is there
  const have = new Set(); let line = []; for (const [n, w] of Object.entries(out)) { const f = w.k.filter(x => !have.has(x.h)); line.push(`${n} ${M(f.reduce((a, x) => a + x.nar, 0))}`); f.forEach(x => have.add(x.h)); } console.log('new on disk, one after the other: ' + line.join(', '));
  const comp = {}; for (const i of info.values()) { const x = await i; if (x) comp[x.comp] = (comp[x.comp] || 0) + 1; } console.log('compression', comp);
  for (const u of ['https://download.mozilla.org/?product=firefox-latest-ssl&os=linux64&lang=en-US', 'https://download-installer.cdn.mozilla.net/pub/firefox/releases/', 'https://archive.mozilla.org/pub/firefox/releases/', 'https://product-details.mozilla.org/1.0/firefox_versions.json', 'https://dl.flathub.org/repo/config', 'https://cache.nixos.org/nix-cache-info', 'https://dl-cdn.alpinelinux.org/alpine/v3.23/community/x86_64/APKINDEX.tar.gz'])
    try { const r = await fetch(u, { headers: { Origin: 'https://metecode67.github.io', Range: 'bytes=0-10' } }); console.log(u, r.status, r.url, 'acao', r.headers.get('access-control-allow-origin'), r.headers.get('content-range'), r.headers.get('content-length'), r.headers.get('accept-ranges')); r.body && r.body.cancel(); } catch (e) { console.log(u, String(e.cause || e)); }
  const c = await fetch(C + 'nar/', { method: 'OPTIONS', headers: { Origin: 'https://x.y', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'range' } }); console.log('range preflight', c.status, [...c.headers].map(x => x.join('=')).join('; '));
  const root = Object.values(out)[0]; const t = await (await fetch(C + root.h + '.narinfo')).text(); const u = /URL: (\S+)/.exec(t)[1]; const r = await fetch(C + u, { headers: { Range: 'bytes=5-9' } }); console.log('a range of an archive', r.status, r.headers.get('content-range'), r.headers.get('cache-control'));
})().catch(e => { console.log('FAILED', e.stack); process.exit(1); });
