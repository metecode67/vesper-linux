// throwaway: real sites in the Web window, the live 3.0 against this page
'use strict';
const { chromium } = require('playwright'), path = require('path'), { spawn } = require('child_process'); setTimeout(() => { console.log('LIMIT'); process.exit(3); }, 560000);
const SITES = ['https://en.wikipedia.org/wiki/Linux', 'https://news.ycombinator.com/', 'https://developer.mozilla.org/en-US/docs/Web/JavaScript', 'https://github.com/torvalds/linux', 'https://www.bbc.com/news', 'https://archlinux.org/', 'https://www.python.org/', 'http://info.cern.ch/', 'http://neverssl.com/', 'https://www.npmjs.com/package/express', 'https://stackoverflow.com/questions/11227809', 'https://react.dev/', 'https://vite.dev/', 'https://www.nasa.gov/', 'https://www.openstreetmap.org/', 'https://threejs.org/examples/webgl_animation_keyframes.html'];
(async () => {
  const r = spawn('python3', ['-I', __dirname + '/../tools/wisp.py', '--listen', '127.0.0.1:0', '--key', 'k', '--quiet'], { stdio: ['ignore', 'pipe', 'inherit'] }); process.on('exit', () => r.kill()); const relay = await new Promise(ok => { let s = ''; r.stdout.on('data', d => { s += d; const m = /ws:\S+/.exec(s); if (m) ok(m[0]); }); });
  await Promise.all([['3.0', 'https://metecode67.github.io/vesper-linux/'], ['new', 'file://' + path.resolve(process.argv[2])]].map(async ([name, at]) => {
    const b = await chromium.launch({ args: ['--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessChecksWebSockets'] }), p = await b.newPage({ viewport: { width: 1200, height: 800 } }); let l = []; p.on('pageerror', e => l.push(e.message.split('\n')[0].slice(0, 150)));
    await p.addInitScript(u => { if (parent === window) try { localStorage.setItem('vesper', JSON.stringify({ wisp: u })); } catch {} }, relay); await p.goto(at); await p.waitForFunction('document.body.dataset.ready==="1"', null, { timeout: 120000 }); await p.evaluate(() => { vesper.openWeb('http://info.cern.ch/'); }); await p.waitForTimeout(6000);
    for (const u of SITES) {
      l = []; const t0 = Date.now(); let x = {}; try {
        await p.fill('.web .ftools input', u); await p.press('.web .ftools input', 'Enter'); await p.waitForTimeout(800); await p.waitForFunction(() => document.querySelector('.web .ftools [title=Reload]'), null, { timeout: 15000 }).catch(() => {}); const t = Date.now() - t0; await p.waitForTimeout(3000);
        const f = await (await p.$('.webview:not([hidden]) iframe')).contentFrame(); x = await Promise.race([f.evaluate(() => { const i = [...document.images].filter(i => i.loading !== 'lazy' || i.complete); return { title: document.title.slice(0, 40), images: `${i.filter(i => i.naturalWidth).length}/${i.length}`, text: document.body.innerText.length, height: document.documentElement.scrollHeight, fonts: [...document.fonts].filter(f => f.status === 'error').length }; }), new Promise(r => setTimeout(() => r({ stuck: true }), 5000))]); x.ms = t;
        await p.screenshot({ path: `${process.env.SHOT}-${name}-${new URL(u).hostname.replace(/^www\.|\.\w+$/g, '')}.jpg`, type: 'jpeg', quality: 40 });
      } catch (e) { x.failed = e.message.slice(0, 100); }
      console.log(`${name} | ${u.slice(0, 50)} | errors ${l.length} | ${JSON.stringify(x)} | ${[...new Set(l)].slice(0, 5).join(' ## ')}`);
    }
    await b.close();
  })); process.exit(0);
})();
