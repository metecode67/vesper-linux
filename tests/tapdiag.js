// [SHOT=PREFIX] node tests/touch.js FILE.html: the desktop on a phone and a tablet, with fingers and the keyboard on their screens, and on a large screen with the keyboard alone
const { chromium } = require('playwright'), path = require('path');
(async () => {
  const b = await chromium.launch(), t0 = Date.now(), only = process.env.ONLY; let bad = 0, p, cdp, name; setTimeout(() => { console.log('TIME LIMIT'); process.exit(3); }, (+process.env.T || 400) * 1000);
  const check = (what, ok, more = '') => { console.log(ok ? 'ok  ' : 'FAIL', ((Date.now() - t0) / 1000).toFixed(1).padStart(5), `${name}: ${what}`, ok ? '' : typeof more === 'string' ? more : JSON.stringify(more)); if (!ok) bad++; };
  const js = (f, a) => p.evaluate(f, a), wait = ms => p.waitForTimeout(ms), until = async (f, a, ms = 15000) => { try { await p.waitForFunction(f, a, { timeout: ms, polling: 50 }); return true; } catch { return false; } };
  let n = 0; const shot = async s => { if (process.env.SHOT) { await wait(250); await p.screenshot({ path: `${process.env.SHOT}-${name}-${String(n++).padStart(2, '0')}-${s}.jpg`, type: 'jpeg', quality: 45, scale: 'css' }); } };
  const sh = c => js(async c => new TextDecoder().decode((await vesper.fs.call('exec', '/root', c)).data), c), says = async (f, want) => { let t = ''; for (let i = 0; i < 50 && t !== want; i++) { t = await sh(`cat ${f} 2>/dev/null`); if (t !== want) await wait(150); } return t; };
  const open = async (what, o) => {
    name = what; n = 0; const c = await b.newContext(o); p = await c.newPage(); p.on('pageerror', e => check('no error in the page', false, e.message)); cdp = await c.newCDPSession(p);
    await p.goto('file://' + path.resolve(process.argv[2] || 'vesper.html')); check('starts', await until('document.body.dataset.ready==="1"', null, 60000)); await until(() => /❯/.test([...Array(vesper.terms.get(0).term.rows).keys()].map(i => { const b = vesper.terms.get(0).term.buffer.active; return (b.getLine(b.viewportY + i) || { translateToString: () => '' }).translateToString(); }).join('\n'))); await wait(300); return c;
  };
  // fingers
  const pts = l => l.map(([x, y], id) => ({ x, y, id })), finger = (type, ...l) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts(l) });
  await open('phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await js(() => { window.L = []; const T0 = () => L.t0 || 0; for (const t of ['pointerdown', 'pointerup', 'pointercancel', 'touchstart', 'touchend', 'touchcancel', 'contextmenu', 'click', 'dragstart', 'dragend', 'mousedown', 'selectstart', 'focusin']) addEventListener(t, e => L.push(`${Math.round(performance.now() - T0())}:${t}${e.isTrusted ? '' : '!'}>${e.target.tagName}.${String(e.target.className && e.target.className.baseVal === undefined ? e.target.className : '').slice(0, 20)}`), true); });
  const at = n => js(n => { const x = [...document.querySelectorAll('.win.active .item, #icons .item')].find(x => x.dataset.n === n) || document.querySelector(n), r = x && x.getBoundingClientRect(); return r && [r.x + r.width / 2, r.y + Math.min(24, r.height / 2)]; }, n);
  const hold = async (what, where, ms = 700, prep = '') => {
    await js(() => { for (const m of document.querySelectorAll('.menu')) m.remove(); vesper.openFiles('/usr'); }); await until(() => [...document.querySelectorAll('.win.active .item')].some(x => x.dataset.n === 'lib')); await wait(600); if (prep) await js(prep);
    const a = Array.isArray(where) ? where : await at(where); await js(() => { L.length = 0; L.t0 = performance.now(); }); await finger('touchStart', a); await wait(ms); await finger('touchEnd'); await wait(500);
    console.log(what, JSON.stringify(a), '\n   ', await js(() => L.join(' ') + ' | menus ' + document.querySelectorAll('.menu').length + ' title ' + vesper.Win.active.title + ' sel ' + [...document.querySelectorAll('.win.active .item.sel')].map(x => x.dataset.n) + ' drag ' + [...document.querySelectorAll('.win.active .item')].map(x => x.draggable).join()));
  };
  await hold('title', [120, 20]); await hold('item', 'lib'); await hold('item 1500', 'lib', 1500); await hold('item again', 'share'); await hold('empty', [300, 700]);
  await hold('no focus', 'lib', 900, 'document.querySelector(".win.active .fileview").focus = () => {}');
  await hold('never draggable', 'lib', 900, 'document.querySelectorAll(".win.active .item, .win.active .item img").forEach(x => { x.draggable = false; })');
  await hold('not draggable at all', 'lib', 900, 'document.querySelectorAll(".win.active .item, .win.active .item img").forEach(x => { x.removeAttribute("draggable"); })');
  await hold('no user-select', 'lib', 900, 'document.querySelector(".win.active .fileview").style.userSelect = "none"');
  await hold('user-select', 'lib', 900, 'document.querySelector(".win.active .fileview").style.userSelect = "text"');
  await hold('button', '.win.active .pathbar button, .win.active .tb button'); await hold('panel', '#tasks .task');
  await b.close(); process.exit(0);
})().catch(e => { console.log('FAILED', e.message); process.exit(1); });
