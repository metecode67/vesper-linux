// what the live page does when there is little room, or in a private window
'use strict';
const { chromium } = require('playwright'), { execFileSync } = require('child_process'), { makeSite, Site, watch, temp } = require('./startlib.js'); setTimeout(() => process.exit(3), 500000);
(async () => {
  const sites = { now: makeSite(process.argv[2] || 'vesper.html') }; const d = temp('live'); execFileSync('git', ['fetch', '-q', '--depth', '1', 'origin', 'gh-pages']); execFileSync('sh', ['-c', 'git archive FETCH_HEAD | tar x -C "$1"', 'sh', d]); sites.live = d;
  for (const [name, dir] of Object.entries(sites)) for (const [how, q] of [['private', 0], ['normal', 150e6], ['normal', 260e6], ['normal', 480e6]]) {
    const s = await new Site(dir).listen(); let b, c; if (how === 'private') { b = await chromium.launch(); c = await b.newContext(); } else c = await chromium.launchPersistentContext(temp('user'));
    const p = await c.newPage(), log = []; p.on('console', m => { if (/cache/.test(m.text())) log.push(m.text()); }); await p.addInitScript(watch); await p.addInitScript(() => { if (!localStorage.vesper) localStorage.vesper = JSON.stringify({ wisp: '' }); window.toasts = []; new MutationObserver(l => { for (const m of l) for (const n of m.addedNodes) if (n.classList && n.classList.contains('toast')) toasts.push(n.textContent); }).observe(document, { subtree: true, childList: true }); });
    if (q) { const cdp = await c.newCDPSession(p); await cdp.send('Storage.overrideQuotaForOrigin', { origin: s.url.slice(0, -1), quotaSize: q }); p.cdp = cdp; }
    await p.goto(s.url); await p.waitForFunction(() => marks.t.desktop, null, { timeout: 60000 }); await p.waitForFunction(() => !document.querySelector('#t-load'), null, { timeout: 90000 }).catch(() => log.push('never done')); await p.waitForTimeout(7000);
    const r = await p.evaluate(async () => ({ e: await navigator.storage.estimate(), toasts })); console.log(`${name} ${how} ${q / 1e6}: usage ${(r.e.usage / 1e6).toFixed(1)} quota ${(r.e.quota / 1e6).toFixed(0)}`, JSON.stringify(r.e.usageDetails), log.join(' / ').slice(0, 500), '|', r.toasts.join(' / ').slice(0, 400)); s.forget();
    await p.reload(); await p.waitForFunction(() => marks.t.desktop, null, { timeout: 60000 }); await p.waitForTimeout(4000); console.log(`   next visit: ${s.count(/machine/)} requests, ${(s.bytes(/machine/) / 1e6).toFixed(1)} MB`); await c.close(); if (b) await b.close(); s.close();
  }
  process.exit(0);
})().catch(e => { console.log(e.stack); process.exit(1); });
