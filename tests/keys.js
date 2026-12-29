// node tests/keys.js URL-or-FILE: keys for a Windows program right after another window has opened
'use strict';
const { chromium } = require('playwright'), path = require('path'), wait = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  let bad = 0, n = 0; const url = /^https?:/.test(process.argv[2]) ? process.argv[2] : 'file://' + path.resolve(process.argv[2]), T = Date.now();
  while (Date.now() - T < 420000) {
    const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), c = await b.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] }), p = await c.newPage(), js = (f, a) => p.evaluate(f, a), has = s => p.waitForFunction(s => [...vesper.Win.all].some(w => new RegExp(s, 'i').test(w.title)), s, { timeout: 60000 });
    const act = () => js(() => { const a = vesper.Win.active; return a ? a.title : 'none'; }), log = [];
    try {
      await p.goto(url); await p.waitForFunction('document.body.dataset.ready==="1"', null, { timeout: 90000 });
      for (const [c, w] of [["xterm -T counter -e sh -c 'i=0; while :; do i=$((i+1)); echo $i | tee /tmp/count; sleep .2; done'", 'counter'], ["foot -T wayland sh -c 'read x; sleep 100'", 'wayland'], ['wine notepad', 'notepad'], ['glxgears', 'gears']]) { await js(c => { vesper.launch(c); }, c); await has(w); }
      await js(() => { [...vesper.Win.all].find(w => /notepad/i.test(w.title)).focus(); }); log.push(await act()); await wait(1200); log.push(await act()); await p.keyboard.type('Not saved yet'); log.push(await act()); await wait(3000); log.push(await act());
      let got = ''; for (let i = 0; i < 6 && !got; i++) { await js(() => { [...vesper.Win.all].find(w => /notepad/i.test(w.title)).focus(); return navigator.clipboard.writeText(''); }); await wait(700); await p.keyboard.press('Control+A'); await wait(300); await p.keyboard.press('Control+C'); await wait(900); got = await js(() => navigator.clipboard.readText()); }
      n++; if (!/^Not saved yet/.test(got)) { bad++; console.log('LOST', JSON.stringify(got), log.join(' | ')); await p.keyboard.type('again'); await wait(1500); await p.screenshot({ path: `shots/lost-${n}.png` }); } else console.log('there', log.join(' | '));
    } catch (e) { console.log('broke off', e.message.slice(0, 200)); } await b.close();
  }
  console.log('==', bad, 'of', n, 'lost'); process.exit(0);
})();
