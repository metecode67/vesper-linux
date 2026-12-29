// [OLD=1] [SHOT=PREFIX] node tests/desktop.js FILE.html or URL: the desktop, the file manager, and programs for Wayland, X11, Windows and Java in Chromium
const { chromium } = require('playwright'), path = require('path');
(async () => {
  const b = await chromium.launch({ args: process.env.OLD ? ['--js-flags=--no-enable-sse4-1'] : [] }), c = await b.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] }), p = await c.newPage(), errors = []; let bad = 0;
  p.on('pageerror', e => errors.push(e.message)); setTimeout(() => { console.log('TIME LIMIT'); process.exit(3); }, (+process.env.T || 170) * 1000);
  const t0 = Date.now(), check = (what, ok, more = '') => { console.log(ok ? 'ok  ' : 'FAIL', ((Date.now() - t0) / 1000).toFixed(1).padStart(5), what, ok ? '' : more); if (!ok) bad++; };
  const js = (f, a) => p.evaluate(f, a), until = async (f, a, ms = 45000) => { try { await p.waitForFunction(f, a, { timeout: ms, polling: 50 }); return true; } catch { return false; } }, wait = ms => p.waitForTimeout(ms);
  const sh = c => js(async c => { const r = await vesper.fs.call('exec', '/root', c); return new TextDecoder().decode(r.data); }, c);
  const says = async f => { for (let i = 0; i < 40; i++) { const t = await sh(`cat ${f} 2>/dev/null`); if (t) return t; await wait(200); } return ''; };       // under load it takes a while
  const win = async re => { await until(s => [...vesper.Win.all].some(w => new RegExp(s, 'i').test(w.title)), re); return js(s => { const w = [...vesper.Win.all].filter(w => new RegExp(s, 'i').test(w.title)).pop(); return w && { x: w.x, y: w.y, w: w.w, h: w.h, bare: w.bare }; }, re); };
  const closed = re => until(s => ![...vesper.Win.all].some(w => new RegExp(s, 'i').test(w.title)), re, 15000), launch = c => js(c => vesper.launch(c), c);
  const page = process.argv[2] || 'vesper.html'; await p.goto(/^https?:/.test(page) ? page : 'file://' + path.resolve(page));
  check('starts without a prompt', await until(() => document.body.dataset.ready));
  check('public Wisp relay by default', await js(() => vesper.cfg.wisp === 'wss://wisp.mercurywork.shop/'));
  { const l = await js(() => vesper.late); check('with the first pieces of the image', !l.length, `distro/start.list lacks something: ${l}`); }

  const mem = parseInt((await sh("awk '/^MemTotal:/ {print $2}' /proc/meminfo")).trim(), 10);
  check('4 GB memory with space for the kernel', mem > 3900 * 1024 && mem < 4096 * 1024, mem);
  check('10 GB initial filesystem', await until(async () => {
    const space = await vesper.fs.call('space', '/');
    return Math.ceil(Number(space.text.split(' ')[1]) / 2 ** 30) === 10;
  }));

  // ---- files
  const item = n => p.locator('.filewin .fileview:not([hidden]) .item', { hasText: n }).first(), names = () => js(() => [...document.querySelectorAll('.filewin .fileview:not([hidden]) .item .n')].map(x => x.textContent).join()), dialog = async (v, b) => { if (v !== null) await p.locator('.dialog input[type=text]').first().fill(v); await p.locator('.dialog .btn', { hasText: b }).click(); };
  const shows = s => until(s => [...document.querySelectorAll('.filewin .fileview:not([hidden]) .item .n')].map(x => x.textContent).join() === s, s, 8000);
  await sh('mkdir -p t/sub; cd t; echo one > one.txt; echo two > two.txt; seq 3000 > big.txt'); await js(() => { vesper.openFiles('/root/t'); }); check('a folder', await shows('sub,big.txt,one.txt,two.txt'), await names());
  await item('one.txt').click(); await p.keyboard.press('F2'); await dialog('eins.txt', 'Rename'); check('rename', await shows('sub,big.txt,eins.txt,two.txt'), await names());
  await p.keyboard.press('Control+C'); await item('sub').dblclick(); await shows(''); await p.keyboard.press('Control+V'); check('copy and paste', await shows('eins.txt') && await sh('cat t/sub/eins.txt') === 'one\n', await names());
  await p.keyboard.press('Backspace'); await shows('sub,big.txt,eins.txt,two.txt');
  { // the folder that is left looks at itself again, and its answer comes last
    await js(() => { const l = vesper.fs.list; vesper.fs.list = async p => { const r = await l.call(vesper.fs, p); await new Promise(f => setTimeout(f, p === '/root/t' ? 500 : 100)); return r; }; vesper.fs.list.was = l; }); await sh('touch t/two.txt'); await wait(60); await item('sub').dblclick(); await wait(900); const n = await names();
    await js(() => { vesper.fs.list = vesper.fs.list.was; }); check('a late answer does not bring the old folder back', n === 'eins.txt', n); await p.keyboard.press('Backspace'); await shows('sub,big.txt,eins.txt,two.txt'); }
  await item('big.txt').dragTo(item('sub')); check('drag into a folder', await shows('sub,eins.txt,two.txt') && /big/.test(await sh('ls t/sub')), await names());
  await item('two.txt').click(); await p.keyboard.press('Delete'); check('trash', await shows('sub,eins.txt') && /two.txt/.test(await sh('ls ~/.local/share/Trash/files')), await names());
  await sh('echo x > t/new.txt'); check('changes from outside show up', await shows('sub,eins.txt,new.txt'), await names());
  await item('eins.txt').dblclick(); await until(() => document.querySelector('.editor textarea') && document.querySelector('.editor textarea').value); await p.keyboard.press('Control+End'); await p.keyboard.type('more'); await p.keyboard.press('Control+KeyS'); check('editor', await until(() => !/^•/.test([...vesper.Win.all].find(w => w.editing).title), null, 8000) && await sh('cat t/eins.txt') === 'one\nmore'); await p.locator('.win.active .wb.x').click();
  const [d] = await Promise.all([p.waitForEvent('download'), js(() => vesper.ctl('G', 200, '/root/t/eins.txt'))]); check('download', d.suggestedFilename() === 'eins.txt');
  await p.locator('.filewin .wb.x').first().click();

  // ---- programs with windows
  await launch("foot sh -c 'read x; echo $x > /tmp/w; sleep 60'"); let w = await win('foot'); check('Wayland', !!w); await wait(700); await p.keyboard.type('wayland\n'); check('its keyboard', await says('/tmp/w') === 'wayland\n', await sh('cat /tmp/w')); await p.locator('.win.active .wb.x').click(); check('closes', await closed('foot'));
  await launch("xterm -e sh -c 'read x; echo $x > /tmp/x; sleep 60'"); w = await win('xterm|sh'); check('X11', !!w); await wait(1200); await p.keyboard.type('x11 äß€ä'); await p.keyboard.press('Enter'); check('its keyboard', await says('/tmp/x') === 'x11 äß€ä\n', await sh('cat /tmp/x')); await p.locator('.win.active .wb.x').click(); await closed('xterm|^sh');
  await js(() => navigator.clipboard.writeText('from outside')); await launch("xterm -T paste -e sh -c 'read x; echo $x > /tmp/c; sleep 60'"); await win('paste'); await wait(1200); await p.keyboard.press('Shift+Insert'); await p.keyboard.press('Enter'); check('paste', await says('/tmp/c') === 'from outside\n', await sh('cat /tmp/c')); await p.locator('.win.active .wb.x').click(); await closed('paste');
  await launch('wine notepad'); w = await win('notepad'); check('Windows program', !!w); if (w) { await wait(1500); await p.mouse.click(w.x + 20, w.y + 10); check('its menu', await until(() => document.querySelectorAll('#free .guest').length, null, 8000)); await p.keyboard.press('Escape'); await p.locator('.win.active .wb.x').click(); check('closes', await closed('notepad')); }
  if (!(await sh('command -v java'))) console.log('no Java in this one'); else { await sh('cd /tmp; javac -d . /usr/share/vesper/examples/Clock.java'); await js(() => vesper.launch('java -cp /tmp Clock')); w = await win('clock'); check('Java', !!w && Math.abs(w.w - 280) < 3, JSON.stringify(w)); if (w) { await p.locator('.win.active .wb.x').click(); check('closes', await closed('clock')); } }
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT + '.jpg', type: 'jpeg', quality: 60 });
  check('nothing broke in the compositor', !/Assert|SEGV/.test(await sh('cat /var/log/desktop.log')) && errors.length === 0, errors.join());
  if (await js(() => !!document.querySelector('#p-root').dataset.src)) {
    check('system image finished loading', await until(() => !document.querySelector('#t-load')));
    const downloads = [];
    p.on('request', r => { if (new URL(r.url()).pathname.includes('/machine/')) downloads.push(r.url()); });
    await p.reload();
    check('boots again from the browser cache', await until(() => document.body.dataset.ready));
    check('no system files requested on reload', !downloads.length, downloads.join());
  }
  console.log(bad ? `${bad} failed` : 'all good'); await b.close(); process.exit(bad ? 1 : 0);
})().catch(e => { console.log('FAILED', e.message.slice(0, 700)); process.exit(1); });
