// for one run only: pictures of the live page and of this one, the names a screen reader gets, and where the focus can be seen
const { chromium } = require('playwright'), path = require('path');
(async () => {
  const b = await chromium.launch(); setTimeout(() => process.exit(3), 300000);
  for (const [who, url] of [['live', 'https://metecode67.github.io/vesper-linux/'], ['new', 'file://' + path.resolve(process.argv[2])]]) for (const look of who === 'new' ? ['light', 'dark'] : ['light']) {
    const c = await b.newContext({ viewport: { width: 1280, height: 800 } }), p = await c.newPage(); p.on('pageerror', e => console.log(who, 'ERROR', e.message)); let n = 0; const shot = async s => { await p.waitForTimeout(350); await p.screenshot({ path: `${process.env.SHOT}-${who}-${look}-${String(n++).padStart(2, '0')}-${s}.jpg`, type: 'jpeg', quality: 50 }); };
    await p.goto(url); await p.waitForFunction('document.body.dataset.ready==="1"', null, { timeout: 90000 }); await p.waitForTimeout(3000); await p.evaluate(l => { document.documentElement.dataset.look = l; }, look);
    await p.click('#start'); await p.hover('.menu .mi:has-text("Preferences")'); await shot('menu'); await p.keyboard.press('Escape'); await p.keyboard.press('Escape'); await p.click('.win .bar .name', { button: 'right' }); await shot('winmenu'); await p.keyboard.press('Escape');
    await p.evaluate(() => { vesper.openFiles('/usr'); vesper.openSettings('machine'); }); await shot('windows');
    if (who === 'new') {
      await p.keyboard.press('Tab'); await p.keyboard.press('Tab'); await shot('focus-nav'); for (let i = 0; i < 6; i++) await p.keyboard.press('Tab'); await shot('focus-body'); await p.keyboard.press('Control+Alt+KeyP'); await shot('focus-panel'); await p.keyboard.press('Home'); await shot('focus-start'); await p.keyboard.press('Escape'); await p.evaluate(() => vesper.openMonitor()); await p.keyboard.press('Tab'); await shot('focus-monitor'); await p.evaluate(() => vesper.openSoftware()); await p.waitForTimeout(800); await p.keyboard.press('Tab'); await p.keyboard.press('Tab'); await shot('focus-software');
      if (look === 'light') { await p.click('#start'); console.log('MENU\n' + await p.locator('.menu').first().ariaSnapshot()); await p.keyboard.press('Escape'); console.log('PAGE\n' + (await p.locator('body').ariaSnapshot()).slice(0, 14000)); }
      // text zoomed to 200 %: a page of half the size
      await p.setViewportSize({ width: 640, height: 400 }); await shot('zoomed');
    }
    await c.close();
  }
  await b.close();
})().catch(e => { console.log('FAILED', e.message.slice(0, 700)); process.exit(1); });
