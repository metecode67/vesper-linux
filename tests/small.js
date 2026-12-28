// [SHOT=PREFIX] node tests/small.js FILE.html [WINDOW...]: each window of the desktop itself on a phone, a tablet and a large screen with a mouse, light and dark: is all of it there, and large enough for a finger?
const { chromium } = require('playwright'), path = require('path');
const WINDOWS = {      // what opens them, what to wait for, and what then happens in them
  terminal: ['newShell'], tabs: ['newShell', undefined, '.win.active .term', () => { const w = [...vesper.terms.values()].map(t => t.host).filter(Boolean).pop(); w.newTab(); w.newTab(); w.search(); }], files: ['openFiles', '/usr', '.filewin .item'], editor: ['openEditor', '/etc/profile', '.win.active textarea, .win.active [contenteditable]'], find: ['openEditor', '/etc/profile', '.win.active .tl', () => document.querySelector('.win.active [title^="Find and"]').click()], picker: ['openEditor', '/etc/profile', '.win.active .tl', () => document.querySelector('.win.active [title^="Open"]').click()], player: ['openPlayer'], monitor: ['openMonitor'], software: ['openSoftware'], windows: ['openWindowsPrograms'], web: ['openWeb', 'http://127.0.0.1:1/'],
  look: ['openSettings', 'look'], keys: ['openSettings', 'keys'], machine: ['openSettings', 'machine'], disk: ['openSettings', 'disk'], net: ['openSettings', 'net'], about: ['openSettings', 'about'],
};
const SCREENS = [['phone', { width: 390, height: 844 }, 'light'], ['phone', { width: 390, height: 844 }, 'dark'], ['tablet', { width: 820, height: 1180 }, 'light'], ['tablet', { width: 820, height: 1180 }, 'dark'], ['desk', { width: 1280, height: 800 }, 'light'], ['desk', { width: 1280, height: 800 }, 'dark']];
(async () => {
  const b = await chromium.launch(); let bad = 0; setTimeout(() => { console.log('TIME LIMIT'); process.exit(3); }, 400000); const want = process.argv.slice(3);
  for (const [name, viewport, look] of SCREENS) {
    const mouse = name === 'desk', c = await b.newContext(mouse ? { viewport } : { viewport, hasTouch: true, isMobile: true }), p = await c.newPage(); p.on('pageerror', e => { bad++; console.log('FAIL', name, look, 'error in the page', e.message); });
    await p.goto('file://' + path.resolve(process.argv[2] || 'vesper.html')); await p.waitForFunction('document.body.dataset.ready==="1"', null, { timeout: 60000 }); await p.waitForTimeout(1500); await p.evaluate(l => { document.documentElement.dataset.look = l; }, look);
    for (const [what, [open, arg, there, then]] of Object.entries(WINDOWS)) {
      if (want.length && !want.includes(what)) continue;
      await p.evaluate(([f, a]) => { vesper[f](a); }, [open, arg]);
      if (there) await p.waitForSelector(there, { timeout: 10000 }).catch(() => {}); if (then) await p.evaluate(then); await p.waitForTimeout(900);
      const r = await p.evaluate(() => {
        const w = vesper.Win.active, out = [], small = []; if (!w) return { out: ['no window'], small }; const W = innerWidth, name = x => `${x.tagName.toLowerCase()}${x.className && x.className.baseVal === undefined ? '.' + x.className.split(' ').join('.') : ''} "${(x.getAttribute('aria-label') || x.textContent || x.title || '').trim().slice(0, 24)}"`;
        const scrolls = x => { for (let e = x.parentElement; e && e !== w.root.parentElement; e = e.parentElement) { const o = getComputedStyle(e).overflowX; if ((o === 'auto' || o === 'scroll') && e.scrollWidth > e.clientWidth) return true; } return false; };
        for (const x of w.root.querySelectorAll('button, input, select, textarea, a, label, p, h2, h3, td, canvas, .place, .crumb')) { if (!x.checkVisibility() || x.closest('svg, .xterm')) continue; const r = x.getBoundingClientRect(); if (!r.width || !r.height) continue; if ((r.right > W + 1 || r.left < -1) && !scrolls(x)) out.push(`${name(x)} ${Math.round(r.left)}..${Math.round(r.right)}`); if (/^(BUTTON|SELECT|INPUT)$/.test(x.tagName) && x.type !== 'checkbox' && x.type !== 'radio' && x.type !== 'range' && (r.height < 35 || r.width < 31)) small.push(`${name(x)} ${Math.round(r.width)}x${Math.round(r.height)}`); }
        const wide = [...w.root.querySelectorAll('*')].filter(x => /auto|scroll/.test(getComputedStyle(x).overflowX) && x.scrollWidth > x.clientWidth + 2 && x.clientWidth > 200 && !x.closest('.xterm')).map(name); return { out: out.slice(0, 6), small: small.slice(0, 8), wide: wide.slice(0, 3) };
      });
      if (mouse) r.small = []; const ok = !r.out.length && !r.small.length; if (!ok) bad++; console.log(ok ? 'ok  ' : 'FAIL', name, look, what, r.out.length ? 'cut off: ' + r.out.join('; ') : '', r.small.length ? 'too small: ' + r.small.join('; ') : '', r.wide && r.wide.length ? '(goes sideways: ' + r.wide.join('; ') + ')' : '');
      if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}-${name}-${look}-${what}.jpg`, type: 'jpeg', quality: 45, scale: 'css' }); await p.keyboard.press('Escape').catch(() => {}); if (name !== 'phone') await p.evaluate(() => { const w = vesper.Win.active; if (w) w.close(); });
    }
    await c.close();
  }
  console.log(bad ? `${bad} failed` : 'all good'); await b.close(); process.exit(bad ? 1 : 0);
})().catch(e => { console.log('FAILED', e.message.slice(0, 700)); process.exit(1); });
