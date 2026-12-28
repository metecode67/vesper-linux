// node tests/timers.js PAGE.html|URL...: how long programs that ask for a short sleep really sleep, in a browser.  Browsers let a timer that was set
// by a timer wait 4 ms, so a game that sleeps for 1 ms between pictures, or a player that waits for its sound card, came late.
'use strict';
const { chromium } = require('playwright'), path = require('path'); const limit = setTimeout(() => { console.log('LIMIT'); process.exit(3); }, +(process.env.T || 150) * 1000);
let bad = 0; const check = (n, ok, more = '') => { console.log(ok ? 'ok    ' : 'FAILED', n, more); bad += !ok; };
const PY = `import time,select,os
def m(f,n):
    for _ in range(20): f()
    t=time.monotonic()
    for _ in range(n): f()
    return round((time.monotonic()-t)/n*1000,3)
r,w=os.pipe(); p=select.poll(); p.register(r,select.POLLIN)
print(m(lambda: time.sleep(.0001),300), m(lambda: time.sleep(.001),300), m(lambda: time.sleep(.0025),200), m(lambda: p.poll(1),300), m(lambda: time.sleep(.01),50))`;
(async () => {
  const b = await chromium.launch();
  for (const at of [...process.argv.slice(2), 'https://metecode67.github.io/vesper-linux/']) {
    const p = await b.newPage({ viewport: { width: 1000, height: 700 } }); p.on('pageerror', e => console.log('page error:', e.message));
    await p.goto(/^https?:/.test(at) ? at : 'file://' + path.resolve(at)); await p.waitForFunction('document.body.dataset.ready==="1"', null, { timeout: 60000 }); await p.waitForTimeout(3000);
    const sh = c => p.evaluate(async c => new TextDecoder().decode((await vesper.fs.call('exec', '/root', c)).data).trim(), c);
    const t = (await sh(`python3 -c '${PY}'`)).split(/\s+/).map(Number); console.log(at, 'asked for 0.1, 1, 2.5, 1 (poll), 10 ms, got', t.join(', '));
    if (/^https?:/.test(at)) { await p.close(); continue; }
    check('a sleep of 0.1 ms', t[0] < 1.6, t[0]); check('a sleep of 1 ms', t[1] >= 1 && t[1] < 2.2, t[1]); check('a sleep of 2.5 ms', t[2] >= 2.5 && t[2] < 3.7, t[2]); check('poll() for 1 ms', t[3] >= 1 && t[3] < 2.2, t[3]); check('a sleep of 10 ms', t[4] >= 10 && t[4] < 12, t[4]);
    await p.close();
  }
  console.log(bad ? `${bad} FAILED` : 'all good'); clearTimeout(limit); await b.close(); process.exit(bad ? 1 : 0);
})();
