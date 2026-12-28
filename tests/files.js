// [SHOT=PREFIX] [LIVE=URL] node tests/files.js FILE.html: the file manager: undo, the trash, questions, large copies, files from and to this computer, a folder with 10,000 files
const { chromium } = require('playwright'), path = require('path'), fs = require('fs'), os = require('os'), { execFileSync } = require('child_process');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'files-')), t0 = Date.now(); let bad = 0, shown = null;
setTimeout(() => { console.log('TIME LIMIT'); process.exit(3); }, (+process.env.T || 300) * 1000);
const check = (what, ok, more = '') => { console.log(ok ? 'ok  ' : 'FAIL', ((Date.now() - t0) / 1000).toFixed(1).padStart(5), what, ok ? '' : more); if (!ok) bad++; };
// opening, scrolling through and selecting a folder with 10,000 files
async function measure(b, url) {
  const c = await b.newContext({ viewport: { width: 1280, height: 800 } }), p = await c.newPage(); await p.goto(url); await p.waitForFunction(() => document.body.dataset.ready, null, { timeout: 120000 });
  const r = await p.evaluate(async () => {
    const frame = () => new Promise(r => requestAnimationFrame(r)), wait = ms => new Promise(r => setTimeout(r, ms)), out = {};
    await vesper.fs.call('exec', '/root', 'mkdir -p /tmp/many; cd /tmp/many; seq -f "%05g holiday picture.txt" 10000 | while read -r l; do : > "$l"; done');
    for (const view of ['icons', 'list']) {
      vesper.cfg.view = view; const l = []; let w; for (let i = 0; i < 3; i++) { if (w) w.win.close(); await wait(300); const t = performance.now(); w = vesper.openFiles('/tmp/many'); while (!/10,?000 items/.test(w.stat1.textContent)) await wait(1); await frame(); await frame(); l.push(performance.now() - t); }
      out[view + ': open, ms'] = l.map(x => Math.round(x)).join(' '); const e = w.view.el, f = []; let last = performance.now(); for (let i = 1; i <= 90; i++) { e.scrollTop = (e.scrollHeight - e.clientHeight) * i / 90; await frame(); const n = performance.now(); f.push(n - last); last = n; } f.sort((a, b) => a - b);
      out[view + ': scroll, ms per picture, middle and longest'] = `${f[45].toFixed(0)} ${f[89].toFixed(0)}`; e.focus(); const t = performance.now(); e.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true })); await frame(); await frame(); out[view + ': select all, ms'] = Math.round(performance.now() - t);
      const s = performance.now(); w.view.draw(); await frame(); await frame(); out[view + ': draw anew, ms'] = Math.round(performance.now() - s); out[view + ': elements'] = e.querySelectorAll('*').length; w.win.close();
    }
    vesper.cfg.view = 'icons'; return out;
  });
  await c.close(); return r;
}
(async () => {
  const b = await chromium.launch(), c = await b.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] }), p = await c.newPage(), errors = [], arg = process.argv[2] || 'vesper.html', url = /^https?:/.test(arg) ? arg : 'file://' + path.resolve(arg);
  shown = p; p.on('pageerror', e => errors.push(e.message)); await p.goto(url);
  const js = (f, a) => p.evaluate(f, a), until = async (f, a, ms = 20000) => { try { await p.waitForFunction(f, a, { timeout: ms, polling: 50 }); return true; } catch { return false; } }, wait = ms => p.waitForTimeout(ms), later = async (f, ms = 20000) => { for (const t = Date.now(); Date.now() - t < ms; await wait(100)) if (await js(f)) return true; return false; };
  const sh = c => js(async c => { const r = await vesper.fs.call('exec', '/root', c); return new TextDecoder().decode(r.data); }, c), shot = async n => { if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}-${n}.jpg`, type: 'jpeg', quality: 70 }); };
  const shows = s => until(s => window.fw.view.shown.map(e => e.name).join() === s, s, 8000), names = () => js(() => fw.view.shown.map(e => e.name).join()), item = n => p.locator('.filewin .fileview:not([hidden]) .item', { hasText: n }).first(), press = k => p.keyboard.press(k);
  const dialog = async (b, v, all) => { const d = p.locator('.dialog').last(); await d.waitFor(); if (v != null) await d.locator('input[type=text]').first().fill(v); if (all) await d.locator('input[type=checkbox]').check(); await d.locator('.btn', { hasText: b }).last().click(); };
  const quiet = () => until(() => !document.querySelector('.job') && !document.querySelector('.dialog'), null, 60000), open = async d => { await js(d => { if (window.fw) fw.win.close(); window.fw = vesper.openFiles(d); }, d); await until(d => fw.view.path === d, d); await js(() => fw.view.el.focus()); };
  check('starts', await until(() => document.body.dataset.ready, null, 90000));

  // one part that fails does not keep the others from running
  const part = async (name, f) => { try { await f(); } catch (e) { check(name, false, e.stack.slice(0, 700)); await shot('failed-' + name.split(/[ ,]/)[0]); for (let i = 0; i < 5 && await js(() => { const b = document.querySelector('.dialog .btn'); if (b) b.click(); return !!b; }); i++) await wait(300); await js(() => { for (const b of document.querySelectorAll('.job .btn:last-child')) b.click(); }); } };

  await part('undo', async () => {
    await sh('mkdir -p t/sub; cd t; echo one > one; echo two > two; echo three > three'); await open('/root/t'); await shows('sub,one,three,two');
    await item('one').click(); await press('F2'); await dialog('Rename', 'eins'); check('rename', await shows('sub,eins,three,two'), await names()); await press('Control+z'); check('undone', await shows('sub,one,three,two'), await names()); await press('Control+y'); check('and done again', await shows('sub,eins,three,two'), await names()); await press('Control+z'); await shows('sub,one,three,two');
    await item('one').click(); await press('Control+c'); await item('sub').dblclick(); await shows(''); await press('Control+v'); await shows('one'); await press('Control+z'); check('a copy, undone', await shows(''), await names()); await press('Backspace'); await shows('sub,one,three,two');
    await item('three').dragTo(item('sub')); check('moved by dragging', await shows('sub,one,two')); await press('Control+z'); check('undone', await shows('sub,one,three,two'), await names());
    await item('one').click(); await item('two').click({ modifiers: ['Control'] }); await press('Delete'); check('two into the trash', await shows('sub,three'), await names()); await shot('undo'); await p.locator('.toast .btn', { hasText: 'Undo' }).last().click(); check('back with the button of the message', await shows('sub,one,three,two') && await sh('cat t/one t/two') === 'one\ntwo\n', await names());
    await item('two').click(); await press('Delete'); await shows('sub,one,three'); await js(() => fw.go('/root/.local/share/Trash/files')); await until(() => fw.view.was && fw.view.shown.length === 1); await item('two').click(); check('the trash says where it was', await until(() => /was in \/root\/t$/.test(fw.stat1.textContent)), await js(() => fw.stat1.textContent)); await item('two').click({ button: 'right' }); await p.locator('.menu .mi, .menu button', { hasText: 'Put back' }).first().click(); check('and puts it back', await until(() => fw.view.shown.length === 0) && await sh('cat t/two') === 'two\n');
  });

  await part('questions', async () => {
    await sh('rm -rf t; mkdir -p t/sub; cd t; echo one > one; echo two > two; echo three > three; echo old > sub/one; echo old > sub/two'); await open('/root/t'); await shows('sub,one,three,two'); await press('Control+a'); await item('sub').click({ modifiers: ['Control'] }); await press('Control+c'); await item('sub').dblclick(); await shows('one,two'); await press('Control+v');
    await p.locator('.dialog .askfile').first().waitFor(); check('it asks when a name is there', await js(() => /“one” is already in/.test(document.querySelector('.dialog').textContent) && document.querySelectorAll('.dialog .askfile').length === 2)); await shot('question'); await dialog('Keep both', null, true); check('both are kept', await shows('one,one (2),three,two,two (2)'), await names()); await quiet(); await press('Control+z'); check('undone', await shows('one,two') && await sh('cat t/sub/one') === 'old\n', await names());
    await press('Control+v'); await p.locator('.dialog .askfile').first().waitFor(); await dialog('Replace', null, true); await shows('one,three,two'); await quiet(); check('replaced', await sh('cat t/sub/one t/sub/two') === 'one\ntwo\n'); await press('Control+z'); check('undone: the old ones are back', await shows('one,two') && await later(async () => { const r = await vesper.fs.call('exec', '/root/t/sub', 'cat one two'); return new TextDecoder().decode(r.data) === 'old\nold\n'; }), await sh('cat t/sub/*'));
  });

  await part('something large, and a disk that is full', async () => {
    await sh('mkdir -p big out small; for i in 1 2 3 4; do head -c 100000000 /dev/urandom > big/$i; done; mount -t tmpfs -o size=150m none small'); await open('/root/big'); await press('Control+a'); await press('Control+c'); await js(() => fw.go('/root/out')); await shows('');
    await press('Control+v'); const seen = await until(() => document.querySelector('.job progress') && document.querySelector('.job progress').value > .05, null, 30000); if (seen) { await shot('progress'); await p.locator('.job .btn', { hasText: 'Stop' }).click(); await quiet(); } const left = await sh('cd out; for f in *; do [ -e "$f" ] && stat -c %s "$f"; done | sort -u'); check('progress of a large copy, and stopping it leaves nothing half done', seen && (left === '' || left === '100000000\n'), `${seen} ${left}`); await js(() => fw.view.el.focus()); await press('Control+z'); check('what was copied by then can be undone', await shows(''), await names());
    await js(() => fw.go('/root/small')); await shows(''); await press('Control+v'); await p.locator('.dialog', { hasText: 'The disk is full' }).waitFor({ timeout: 30000 }).then(() => check('a full disk: it asks', true), () => check('a full disk: it asks', false)); await shot('full'); await dialog('Stop'); await quiet(); check('and nothing is half there', await sh('stat -c %s small/*') === '100000000\n', await sh('ls -l small')); await sh('umount small');
  });

  await part('files from this computer and to it', async () => {
    fs.mkdirSync(path.join(tmp, 'pics/deep/er'), { recursive: true }); fs.writeFileSync(path.join(tmp, 'pics/a.txt'), 'a'); fs.writeFileSync(path.join(tmp, 'pics/deep/er/b ä.txt'), 'b'); for (let i = 0; i < 500; i++) fs.writeFileSync(path.join(tmp, `pics/deep/${i}`), String(i)); execFileSync('sh', ['-c', `head -c 300000000 /dev/urandom > ${tmp}/large`]); const sum = execFileSync('sha256sum', [tmp + '/large']).toString().slice(0, 64);
    await sh('rm -rf out; mkdir out'); await open('/root/out'); await shows(''); const pick = async (what, files) => { await p.locator('.menubar button', { hasText: 'Tools' }).click(); const [f] = await Promise.all([p.waitForEvent('filechooser'), (async () => { await p.locator('.menu button, .menu .mi', { hasText: 'Upload from your computer' }).first().click(); await p.locator('.menu button, .menu .mi', { hasText: what }).last().click(); })()]); await f.setFiles(files); };
    await pick('A folder', tmp + '/pics'); check('a folder comes in', await shows('pics') && await later(async () => { const r = await vesper.fs.call('exec', '/root/out', 'find . -type f | wc -l; cat pics/a.txt "pics/deep/er/b ä.txt" pics/deep/499'); return new TextDecoder().decode(r.data) === '502\nab499'; }), await sh('cd out; find . | wc -l')); await quiet();
    const t1 = Date.now(); await pick('Files', tmp + '/large'); await until(() => document.querySelector('.job progress') && document.querySelector('.job progress').value > .1); await shot('upload'); await quiet(); const secs = (Date.now() - t1) / 1000; check(`300 MB come in (${(300 / secs).toFixed(0)} MB/s)`, await sh('sha256sum < out/large | cut -c1-64') === sum + '\n', await sh('ls -l out')); await js(() => fw.view.el.focus()); await press('Control+z'); check('undone', await shows('pics'), await names());
    { const get = async f => { const [d] = await Promise.all([p.waitForEvent('download', { timeout: 60000 }), f()]); const to = path.join(tmp, 'got-' + d.suggestedFilename()); await d.saveAs(to); return to; }, menu = n => async () => { await p.locator('.menubar button', { hasText: 'Tools' }).click(); await p.locator('.menu button, .menu .mi', { hasText: n }).first().click(); };
      await item('pics').click(); const f = await get(menu('Download')); check('a folder goes out as an archive', f.endsWith('pics.tar.gz') && execFileSync('sh', ['-c', `cd ${tmp}; mkdir x; tar xzf "${f}" -C x; diff -r pics x/pics && echo same`]).toString() === 'same\n', f);
      await js(() => fw.go('/root/big')); await item('1').click(); const g = await get(menu('Download')); check('a file of 100 MB goes out', (await sh('sha256sum < big/1')) === execFileSync('sh', ['-c', `sha256sum < "${g}"`]).toString()); }
  });

  await part('archives', async () => {
    await open('/root/out'); await item('pics').click(); for (const [kind, name] of [['.zip', 'pics.zip'], ['.tar.gz', 'pics.tar.gz'], ['.7z', 'pics.7z'], ['.tar.xz', 'pics.tar.xz']]) {
      await js(() => fw.view.select(['pics'])); await js(() => fw.view.el.focus()); await item('pics').click({ button: 'right' }); await p.locator('.menu button, .menu .mi', { hasText: 'Compress' }).first().click(); await p.locator('.dialog select').selectOption(kind); await dialog('Compress'); const there = await until(n => fw.view.get(n), name, 30000); await quiet();
      await js(async n => { const v = fw.view; v.select([n]); v.open(n); }, name); const ok = there && await until(() => fw.view.get('pics (2)'), null, 30000); check(`${name}: made and opened`, ok && await sh(`cd out; diff -r pics "pics (2)" && echo same`) === 'same\n', await names()); await quiet(); await sh(`cd out; rm -rf "pics (2)" ${name}`); await shows('pics'); }
    await sh('cd out; tar czf big.tar.gz ../big'); await shows('big.tar.gz,pics'); await js(() => fw.view.open('big.tar.gz')); const at = await until(() => document.querySelector('.job .btn'), null, 20000); if (at) await p.locator('.job .btn', { hasText: 'Stop' }).click(); await quiet();
    check('one that is stopped leaves nothing behind', at && await later(async () => { const r = await vesper.fs.call('exec', '/root/out', 'ls -A'); return new TextDecoder().decode(r.data) === 'big.tar.gz\npics\n'; }), await sh('ls -A out')); await sh('rm -r out/big.tar.gz');
  });

  await part('finding, permissions, many names', async () => {
    await js(() => fw.search('*', 'b')); check('finds text in files', await until(() => /1 found below/.test(document.querySelector('.searchhead').textContent) && /b ä\.txt/.test(document.querySelector('.result').textContent)), await js(() => document.querySelector('.searchhead')?.textContent)); await shot('search'); await p.locator('.win.active .wb.x').click();
    check('nothing broke', !errors.length, errors.join());
  });

  await part('10,000 files', async () => {
    await sh('mkdir -p many; cd many; seq -f "%05g holiday picture.txt" 10000 | while read -r l; do : > "$l"; done'); await open('/root/many'); await until(() => fw.view.shown.length === 10000);
    for (const view of ['icons', 'compact', 'list', 'thumbs']) {
      await js(v => { vesper.cfg.view = v; fw.view.draw(); fw.view.select(['05000 holiday picture.txt'], true); fw.view.el.focus(); }, view); const seen = async () => js(() => { const r = fw.view.el.getBoundingClientRect(), i = fw.view.el.querySelector('.item.sel'), b = i && i.getBoundingClientRect(); return !!b && b.top >= r.top && b.bottom <= r.bottom + 1 && b.left >= r.left - 1 && document.elementFromPoint(b.left + 15, b.top + 9)?.closest('.item') === i && i.dataset.n; });
      const a = await seen(); await press('ArrowDown'); const d = await seen(), n = await js(() => fw.view.el.querySelectorAll('.item').length); await press('End'); const z = await seen(); await press('Home'); const h = await seen(); check(`${view}: goes to a name, by keys, to the end and back`, a === '05000 holiday picture.txt' && d && d > a && z === '10000 holiday picture.txt' && h === '00001 holiday picture.txt' && n < 700, JSON.stringify([a, d, z, h, n]));
      // where the arithmetic says an item is, there it is
      check(`${view}: places are right`, await js(() => { const v = fw.view, e = v.el.getBoundingClientRect(); return [...v.drawn].every(([i, n]) => { const r = n.getBoundingClientRect(), b = v.box(i); return Math.abs(r.left - e.left + v.el.scrollLeft - b.l) < 2 && Math.abs(r.top - e.top + v.el.scrollTop - b.t) < 2 && Math.abs(r.bottom - r.top - (b.b - b.t)) < 2; }); }), await js(() => { const v = fw.view, e = v.el.getBoundingClientRect(), [i, n] = [...v.drawn].at(-1), r = n.getBoundingClientRect(); return JSON.stringify([i, r.left - e.left + v.el.scrollLeft, r.top - e.top + v.el.scrollTop, r.height, v.box(i)]); }));
      await js(() => { fw.view.scrollTo(7000); }); await wait(200); await shot('many-' + view);
    }
    await js(() => { vesper.cfg.view = 'icons'; fw.view.draw(); }); await press('Control+a'); await press('Delete'); check('all of them into the trash', await until(() => fw.view.shown.length === 0, null, 60000)); await quiet(); await press('Control+z'); check('and back', await until(() => fw.view.shown.length === 10000, null, 60000), await js(() => fw.view.shown.length)); await quiet();
    { const r = await js(() => fw.view.el.getBoundingClientRect().toJSON()); await js(() => fw.view.select([])); await p.mouse.move(r.x + 12, r.y + 4); await p.mouse.down(); await p.mouse.move(r.x + r.width - 40, r.y + r.height - 8, { steps: 4 }); for (let i = 0; i < 20; i++) await p.mouse.move(r.x + r.width - 40 - i, r.y + r.height - 8); await p.mouse.up(); const n = await js(() => [fw.view.sel.size, fw.view.el.scrollTop]); check('a rubber band goes beyond what is drawn', n[0] > 20 && n[1] > 100, n.join()); }
  });
  check('still nothing broke', !errors.length, errors.join()); await c.close();
  if (process.env.LIVE !== '') for (const [n, u] of [['before (the live site)', process.env.LIVE || 'https://metecode67.github.io/vesper-linux/'], ['now', url]]) console.log(n, JSON.stringify(await measure(b, u).catch(e => e.message.slice(0, 200)), null, 1));
  console.log(bad ? `${bad} FAILED` : 'all good'); await b.close(); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(bad ? 1 : 0);
})().catch(async e => { console.log('FAILED', e.stack.slice(0, 900)); if (process.env.SHOT && shown) await shown.screenshot({ path: `${process.env.SHOT}-failed.jpg`, type: 'jpeg', quality: 70 }).catch(() => {}); process.exit(1); });
