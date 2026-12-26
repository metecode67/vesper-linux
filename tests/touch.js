// [SHOT=PREFIX] node tests/touch.js FILE.html: the desktop on phones and tablets, and with the keyboard alone
const { chromium } = require('playwright'), path = require('path');
(async () => {
  const b = await chromium.launch(); setTimeout(() => { console.log('TIME LIMIT'); process.exit(3); }, (+process.env.T || 300) * 1000);
  for (const [name, w, h, touch] of [['phone', 390, 844, 1], ['tablet', 820, 1180, 1], ['desk', 1280, 800, 0]]) {
    const c = await b.newContext({ viewport: { width: w, height: h }, hasTouch: !!touch, isMobile: !!touch, deviceScaleFactor: touch ? 2 : 1 }), p = await c.newPage(); p.on('pageerror', e => console.log(name, 'page error', e.message));
    let n = 0; const shot = async s => { await p.waitForTimeout(500); await p.screenshot({ path: `${process.env.SHOT || 'touch'}-${name}-${n++}-${s}.jpg`, type: 'jpeg', quality: 45, scale: 'css' }); };
    await p.goto('file://' + path.resolve(process.argv[2] || 'vesper.html')); await p.waitForFunction('document.body.dataset.ready==="1"', null, { timeout: 60000 }); await p.waitForTimeout(1500);
    console.log(name, await p.evaluate(() => JSON.stringify([innerWidth, innerHeight, matchMedia('(pointer: coarse)').matches, matchMedia('(hover: none)').matches, navigator.maxTouchPoints, visualViewport.height, navigator.virtualKeyboard && 1, navigator.deviceMemory])));
    await shot('start'); await (touch ? p.tap('#start') : p.click('#start')); await shot('menu'); await (touch ? p.tap('.mi >> nth=0') : p.click('.mi >> nth=0')); await shot('sub'); await p.keyboard.press('Escape');
    await p.evaluate(() => { vesper.openFiles('/'); }); await shot('files'); await p.evaluate(() => { vesper.openSettings('machine'); }); await shot('settings'); await p.evaluate(() => { vesper.openEditor('/etc/profile'); }); await shot('editor');
    await p.evaluate(() => { vesper.launch('foot'); }); await p.waitForFunction(() => vesper.dusk.views.size, null, { timeout: 40000 }).catch(() => {}); await p.waitForTimeout(1500); await shot('foot');
    await p.evaluate(() => { vesper.launch('wine notepad'); }); await p.waitForFunction(() => vesper.dusk.views.size > 1, null, { timeout: 60000 }).catch(() => {}); await p.waitForTimeout(2500); await shot('notepad');
    await p.evaluate(() => { vesper.openSoftware(); }); await shot('software'); await p.evaluate(() => { vesper.openWeb('about:blank'); }); await shot('web'); await p.evaluate(() => { vesper.openMonitor(); }); await shot('monitor');
    await c.close();
  }
  process.exit(0);
})().catch(e => { console.log('FAILED', e.message.slice(0, 700)); process.exit(1); });
