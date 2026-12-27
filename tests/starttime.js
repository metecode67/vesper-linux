// node tests/starttime.js PAGE.html [N]: how long it takes from opening the website to a prompt and to the desktop, the first time and later, with slow
// connections, with an image that is packed as in a release (not with QUICK=1); next to it the page that is on the web now (the branch gh-pages), if git can get it.  Medians of N visits
'use strict';
const { chromium } = require('playwright'), fs = require('fs'), path = require('path'), { execFileSync } = require('child_process'), { makeSite, best, Site, watch, temp } = require('./startlib.js');
const N = +process.argv[3] || 3, limit = setTimeout(() => { console.log('LIMIT'); process.exit(3); }, (+process.env.T || 600) * 1000), mid = l => l.slice().sort((a, b) => a - b)[l.length >> 1];
(async () => {
  const page = process.argv[2] || 'vesper.html', quick = makeSite(page), t0 = Date.now(), sites = { now: process.env.QUICK ? quick : makeSite(page, { WITH: 'root', ROOT: best(quick) }) }; console.log(`packed in ${Math.round((Date.now() - t0) / 1000)} s`);
  if (!process.env.ALONE) try { const d = temp('live'); execFileSync('git', ['fetch', '-q', '--depth', '1', 'origin', 'gh-pages']); execFileSync('sh', ['-c', 'git archive FETCH_HEAD | tar x -C "$1"', 'sh', d]); sites.live = d; } catch (e) { console.log('no page to compare with:', e.message.split('\n')[0]); }
  for (const [name, dir] of Object.entries(sites)) {
    console.log(`== ${name}: index.html ${fs.statSync(path.join(dir, 'index.html')).size}`);
    const visit = async (s, user, full) => {
      s.forget(); const c = await chromium.launchPersistentContext(user, { viewport: { width: 1200, height: 800 } }), p = c.pages()[0] || await c.newPage(); await p.addInitScript(watch); p.on('pageerror', e => console.log('page error:', e.message));
      await p.addInitScript(() => { if (parent === window && !localStorage.getItem('vesper')) localStorage.setItem('vesper', JSON.stringify({ wisp: '' })); });
      await p.goto(s.url, { waitUntil: 'commit' }); await p.waitForFunction(() => window.marks && marks.t.desktop, null, { timeout: 150000, polling: 100 }); const bytes = s.bytes(), requests = s.count(/machine/); await p.waitForFunction(() => marks.t.prompt, null, { timeout: 60000 }).catch(() => {}); const r = await p.evaluate(() => { const n = performance.getEntriesByType('navigation')[0]; return { ...marks, html: Math.round(n.responseEnd), out: undefined }; }); r.bytes = bytes; r.requests = requests;
      if (full) { const w = s.rate; s.rate = 0; await p.waitForFunction(() => !document.querySelector('#t-load'), null, { timeout: 60000 }).catch(() => console.log('not all of it arrived')); await p.waitForTimeout(1500); s.rate = w; const e = await p.evaluate(async () => ({ e: await navigator.storage.estimate(), t: [...document.querySelectorAll('.toast')].map(t => t.textContent) })); r.usage = e.e.usage; r.toasts = e.t.join(' | '); }
      await c.close(); return r;
    };
    const show = (what, l) => { const k = ['html', 'worker', 'boot', 'compiled', 'init', 'prompt', 'desktop']; console.log(what.padEnd(24), k.map(k => `${k} ${mid(l.map(r => k === 'html' ? r.html : r.t[k] ?? -1))}`).join('  '), ` ${(mid(l.map(r => r.bytes)) / 1e6).toFixed(1)} MB in ${mid(l.map(r => r.requests))}; asked for ${mid(l.map(r => (r.rom || []).length))}; page busy ${Math.round(mid(l.map(r => r.long)))}, longest ${Math.round(mid(l.map(r => r.longest || 0)))}`); };
    let kept;
    for (const [rate, delay] of [[10, 40], [50, 20], [0, 0]]) {
      const s = await new Site(dir, rate, delay).listen(), l = []; for (let i = 0; i < N; i++) { const u = temp('user'); l.push(await visit(s, u, !rate && i === N - 1)); if (!rate && i === N - 1) kept = u; else fs.rmSync(u, { recursive: true, force: true }); }
      show(rate ? `first, ${rate} Mbit/s` : 'first, no limit', l); if (process.env.V) console.log(JSON.stringify(l[0].tasks), JSON.stringify(l[0].rom));
      if (!rate) {
        console.log('  kept:', l.at(-1).usage, l.at(-1).toasts);
        // the same address again, so that it is the same site for the browser
        for (const [rate, delay] of [[0, 0], [10, 40]]) { s.rate = rate; s.delay = delay; const l = []; for (let i = 0; i < N; i++) l.push(await visit(s, kept)); show(rate ? `later, ${rate} Mbit/s` : 'later, no limit', l); console.log('  ', JSON.stringify(l[0].tasks)); }
      }
      s.close();
    }
  }
  clearTimeout(limit); process.exit(0);
})().catch(e => { console.log('FAILED', e.stack); process.exit(1); });
