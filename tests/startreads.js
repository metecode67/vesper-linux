// node tests/startreads.js PAGE.html: which bytes of the image a start reads, in 4 KiB blocks, and when
'use strict';
const { chromium } = require('playwright'), fs = require('fs'), path = require('path'), { makeSite, Site, watch, temp, squashFiles } = require('./startlib.js');
setTimeout(() => process.exit(3), 200000);
(async () => {
  const dir = makeSite(process.argv[2] || 'vesper.html'), f = path.join(dir, 'index.html'); let h = fs.readFileSync(f, 'utf8');
  h = h.replace("if (wr) return false; const S = RomDisk.STEP", "postMessage({ t: 'read', off, n: b.length }); if (wr) return false; const S = RomDisk.STEP"); fs.writeFileSync(f, h);
  const s = await new Site(dir).listen(), c = await chromium.launchPersistentContext(temp('user')), p = c.pages()[0]; await p.addInitScript(watch);
  await p.addInitScript(() => { window.reads = []; const W = Worker; window.Worker = class extends W { constructor(...a) { super(...a); this.addEventListener('message', e => { if (e.data.t === 'read') reads.push([Math.round(performance.now()), e.data.off, e.data.n]); }); } }; if (!localStorage.vesper) localStorage.vesper = JSON.stringify({ wisp: '' }); });
  for (const what of ['first', 'later']) {
    await p.goto(s.url); await p.waitForFunction(() => marks.t.desktop && marks.t.prompt, null, { timeout: 60000 }).catch(e => console.log(e.message)); await p.waitForFunction(() => !document.querySelector('#t-load')); await p.waitForTimeout(2000);
    const r = await p.evaluate(() => ({ t: marks.t, reads, out: marks.out })), at = new Map(); for (const [t, off, n] of r.reads) for (let i = off >> 12; i < (off + n + 4095) / 4096 | 0; i++) if (!at.has(i)) at.set(i, t);
    console.log(what, JSON.stringify(r.t)); const l = [...at].sort((a, b) => a[0] - b[0]), out = []; for (const [i, t] of l) { const e = out.at(-1); if (e && e[1] === i && e[2] === t) e[1]++; else out.push([i, i + 1, t]); }
    for (const k of ['prompt', 'desktop']) console.log(k, [...at.values()].filter(t => t <= r.t[k]).length * 4096 / 1e6, 'MB'); if (what === 'later') {
      const l = fs.readdirSync(path.join(dir, 'machine')).filter(f => /^root-/.test(f)).sort((a, b) => a.split('-')[2].localeCompare(b.split('-')[2], 'en', { numeric: true })), img = Buffer.concat(l.map(f => fs.readFileSync(path.join(dir, 'machine', f)))), end = squashFiles(img).filter(f => f.size);
      for (const f of end) { const t = []; let n = 0; for (let i = f.at >> 12; i <= (f.at + f.size - 1) >> 12; i++) if (at.has(i)) { t.push(at.get(i)); n++; } if (n || f.at < 28 * 458752) console.log(`F ${(f.at / 458752).toFixed(2)} ${Math.ceil(f.size / 1024)}K read ${Math.min(n * 4, Math.ceil(f.size / 1024))}K ${n ? Math.min(...t) + '-' + Math.max(...t) : 'never'} ${f.path} ${f.names ? f.names.join(' ').slice(0, 600) : ''}`); }
    }
  }
  process.exit(0);
})();
