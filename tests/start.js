// node tests/start.js PAGE.html: the website form of the page with a server that counts: little room, tabs that are closed too early, two tabs,
// a storage that is cleared, a new version on the server, what Vesper 3.0 has left in the browser, no connection at all
'use strict';
const { chromium } = require('playwright'), { execFileSync, spawnSync } = require('child_process'), fs = require('fs'), path = require('path'), { makeSite, Site, watch, temp } = require('./startlib.js');
const only = process.argv.slice(3), limit = setTimeout(() => { console.log('LIMIT'); process.exit(3); }, (+process.env.T || 600) * 1000); let bad = 0;
const check = (ok, what, more = '') => { console.log(ok ? 'ok  ' : 'FAIL', what, more); if (!ok) bad++; return ok; }, MB = n => (n / 1e6).toFixed(1) + ' MB';
const dir = makeSite(process.argv[2] || 'vesper.html'), all = fs.readdirSync(path.join(dir, 'machine')).reduce((n, f) => n + fs.statSync(path.join(dir, 'machine', f)).size, 0);
const open = async (user = temp('user')) => { const c = await chromium.launchPersistentContext(user, { viewport: { width: 1200, height: 800 } }); await c.addInitScript(watch); await c.addInitScript(() => { if (parent === window && !localStorage.getItem('vesper')) localStorage.setItem('vesper', JSON.stringify({ wisp: '' })); window.toasts = []; new MutationObserver(l => { for (const m of l) for (const n of m.addedNodes) if (n.classList && n.classList.contains('toast')) toasts.push(n.textContent); }).observe(document, { subtree: true, childList: true }); }); c.user = user; return c; };
const visit = async (c, s, p) => { p ||= await c.newPage(); p.on('pageerror', e => { console.log('page error:', e.message); bad++; }); p.on('console', m => /could not|Error/.test(m.text()) && console.log('  page:', m.text().slice(0, 300))); await p.goto(s.url, { waitUntil: 'commit' }); return p; };
const desktop = p => p.waitForFunction(() => window.marks && marks.t.desktop, null, { timeout: 60000, polling: 100 }), loaded = p => p.waitForFunction(() => !document.querySelector('#t-load'), null, { timeout: 90000, polling: 200 });
const run = (p, cmd) => p.evaluate(async cmd => { const r = await vesper.fs.call('exec', '/', cmd); return new TextDecoder().decode(r.data); }, cmd), said = (p, re) => p.evaluate(re => toasts.some(t => new RegExp(re).test(t)), re.source);
const quota = async (p, s, quotaSize) => { const cdp = await p.context().newCDPSession(p); await cdp.send('Storage.overrideQuotaForOrigin', { origin: s.url.slice(0, -1), quotaSize }); return cdp; }, usage = p => p.evaluate(async () => (await navigator.storage.estimate()).usage);
const kept = p => p.evaluate(() => new Promise(ok => { const r = indexedDB.open('vesper-system'); r.onsuccess = () => { const db = r.result, q = db.transaction('system').objectStore('system').getAllKeys(); q.onsuccess = () => { db.close(); ok(q.result.length); }; }; }));

const parts = {
  async room() {      // the browser gives 200 MB and does not say so beforehand
    const s = await new Site(dir).listen(), c = await open(), p = await c.newPage(); await c.addInitScript(() => { const e = StorageManager.prototype.estimate; window.really = () => e.call(navigator.storage); StorageManager.prototype.estimate = async function () { return { usage: 0, quota: 10e9 }; }; });
    const cdp = await quota(p, s, 200e6); await visit(c, s, p); await desktop(p); await loaded(p); await p.waitForTimeout(6000);
    const u = await p.evaluate(async () => (await really()).usage); check(u < 130e6 && u > 30e6, 'the system takes about half of 200 MB', MB(u)); check(await said(p, /gives the page little room/), 'and says so', JSON.stringify(await p.evaluate(() => toasts)));
    const was = await kept(p); s.forget(); await p.reload({ waitUntil: 'commit' }); await desktop(p); await p.waitForTimeout(3000); check(s.bytes(/machine/) < 6e6, 'the next start is one without a download', `${s.count(/machine/)} requests, ${MB(s.bytes(/machine/))}`); check(!await said(p, /little room|not let/), 'and says nothing');
    check(/OpenJDK|openjdk/.test(await run(p, 'java -version 2>&1')), 'programs that are not kept are loaded', `${s.count(/machine/)} requests, ${MB(s.bytes(/machine/))}`);
    // files of the person: 140 MB that cannot be compressed do not fit next to the system
    console.log('  ', (await run(p, 'cd /root; dd if=/dev/urandom of=big bs=1M count=140 2>&1 | tail -1; md5sum big | tee big.md5; sync')).trim().split('\n').join(' | '));
    await p.waitForFunction(() => toasts.some(t => /to make room for your files/.test(t)) || document.querySelector('.dialog, .ask'), null, { timeout: 60000 }).catch(() => {}); check(await said(p, /to make room for your files/), 'files get the room of the system', JSON.stringify(await p.evaluate(() => toasts)).slice(0, 400)); const now = await kept(p); check(now < was, 'pieces kept', `${was} -> ${now}`);
    await run(p, 'sync'); await p.waitForTimeout(1500); s.forget(); await p.reload({ waitUntil: 'commit' }); await desktop(p); check(/big: OK/.test(await run(p, 'cd /root; md5sum -c big.md5')), 'and are there after the next start'); await c.close(); s.close();
  },
  async closed() {     // a tab is closed in the middle, a browser is killed, and the connection goes away
    const s = await new Site(dir, 200, 10).listen(), user = temp('user'); let c = await open(user), p = await visit(c, s); await desktop(p); await p.waitForTimeout(1500); const n = s.bytes(/machine/); await p.close();
    s.forget(); p = await visit(c, s); await p.waitForFunction(() => marks.t.boot); const again = s.bytes(/machine/); await desktop(p); check(s.log.every(e => !/kernel/.test(e.p)), 'after a tab that was closed nothing that is there is loaded again', `${MB(n)} before, ${MB(again)} until it boots`);
    await p.waitForTimeout(1000); spawnSync('pkill', ['-9', '-f', user]); await c.close().catch(() => {}); fs.rmSync(path.join(user, 'SingletonLock'), { force: true });
    c = await open(user); s.forget(); p = await visit(c, s); await desktop(p); check(s.log.every(e => !/kernel/.test(e.p)), 'nor after a browser that was killed');
    s.cut(); await p.waitForTimeout(3000); s.down = false; s.rate = 0; await loaded(p); check(await said(p, /whole system is in this browser/), 'the connection was gone for a moment, and all of it arrives'); check(await usage(p) > all, 'all is kept', MB(await usage(p)));
    s.forget(); await p.reload({ waitUntil: 'commit' }); await desktop(p); await p.waitForTimeout(2000); check(!s.count(/machine/), 'a later visit loads nothing of the system', JSON.stringify(await p.evaluate(() => marks.t)));
    // cleared while the tab is open
    const cdp = await c.newCDPSession(p); await cdp.send('Storage.clearDataForOrigin', { origin: s.url.slice(0, -1), storageTypes: 'indexeddb' }); check(/Python 3/.test(await run(p, 'python3 -c "import json, sqlite3, sys; print(\\"Python\\", sys.version)"')), 'the storage is cleared, and programs still start', `${MB(s.bytes(/machine/))} loaded`);
    await c.close(); s.close();
  },
  async tabs() {
    const s = await new Site(dir, 400, 5).listen(), c = await open(), a = await visit(c, s); await a.waitForFunction(() => marks.t.boot); const b = await visit(c, s); await Promise.all([desktop(a), desktop(b)]); check(true, 'two tabs start at the same time'); await Promise.all([loaded(a), loaded(b)]); const n = s.bytes(/machine/); check(n < all * 1.15, 'and load the system once', `${MB(n)} of ${MB(all)}`);
    // a new version: another name for every file, and the old ones are gone
    const next = temp('next'); fs.cpSync(dir, next, { recursive: true }); let h = fs.readFileSync(path.join(next, 'index.html'), 'utf8'); for (const f of fs.readdirSync(path.join(next, 'machine'))) { const to = f.replace(/-[0-9a-f]{16}/, '-0123456789abcdef'); fs.renameSync(path.join(next, 'machine', f), path.join(next, 'machine', to)); h = h.split(`machine/${f}:`).join(`machine/${to}:`); } fs.writeFileSync(path.join(next, 'index.html'), h); s.dir = next; s.rate = 0; s.forget();
    await b.reload({ waitUntil: 'commit' }); await desktop(b); await loaded(b); check(s.count(/0123456789abcdef/) > 3, 'the next visit has the new version', `${s.count(/machine/)} requests`); check(/Python 3/.test(await run(a, 'python3 --version; ls -R /usr/lib | md5sum; vim --version | head -1')), 'and the open tab goes on with its own'); const both = await kept(b); await a.close(); await b.waitForTimeout(2500); const one = await kept(b); check(one < both * 0.6, 'whose files go when it is closed', `${both} -> ${one} pieces`);
    await c.close(); s.close();
  },
  async offline() {    // web/sw.js: a start without a connection, and a new version on the server that comes first all the same
    const s = await new Site(dir).listen(), c = await open(), p = await visit(c, s); await desktop(p); await loaded(p); await p.evaluate(() => navigator.serviceWorker.ready.then(() => 1)); await p.waitForTimeout(1000);
    s.cut(); await p.reload({ waitUntil: 'commit' }); await desktop(p); check(/Python 3/.test(await run(p, 'python3 --version')), 'a start without a connection'); s.down = false;
    const next = temp('next'); fs.cpSync(dir, next, { recursive: true }); const f = path.join(next, 'index.html'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('<title>Vesper Linux', '<title>Newer Vesper Linux')); s.dir = next;
    await p.reload({ waitUntil: 'commit' }); await desktop(p); check(await p.evaluate(() => /Newer/.test(document.head.innerHTML)), 'a new version is there at the next visit'); await p.waitForTimeout(1500);
    s.cut(); await p.reload({ waitUntil: 'commit' }); await desktop(p); check(await p.evaluate(() => /Newer/.test(document.head.innerHTML)), 'and without a connection after that'); s.down = false;
    const q = await visit(c, s); await desktop(q); const t = await q.evaluate(() => { const n = performance.getEntriesByType('navigation')[0]; return [n.workerStart, n.responseStart].map(Math.round); }); console.log('  ', 'worker, first byte:', t.join(', '), 'ms');
    await q.close(); await p.evaluate(() => { vesper.openSettings('disk'); }); await p.getByRole('button', { name: /^Wipe/ }).first().click(); await p.getByRole('button', { name: 'Wipe everything', exact: true }).click(); await p.waitForTimeout(4000);
    check(await p.evaluate(async () => !(await caches.keys()).length && !(await navigator.serviceWorker.getRegistrations()).length), 'wiping takes that away as well', JSON.stringify(await p.evaluate(() => caches.keys()))); await c.close(); s.close();
  },
  async old() {       // from Vesper 3.0, as it is on the web, to this one
    const live = temp('live'), git = (...a) => execFileSync('git', a, { stdio: ['ignore', 'ignore', 'inherit'] }); git('fetch', '-q', '--depth', '1', 'origin', 'gh-pages'); execFileSync('sh', ['-c', 'git archive FETCH_HEAD | tar x -C "$1"', 'sh', live]);
    const s = await new Site(live).listen(), c = await open(), p = await visit(c, s); await desktop(p); await loaded(p); await p.waitForTimeout(3000); const was = await kept(p); await run(p, 'cd /root; echo from 3.0 > mine; sync'); await p.waitForTimeout(1500);
    s.dir = dir; s.forget(); await p.reload({ waitUntil: 'commit' }); await desktop(p); check(/from 3.0/.test(await run(p, 'cat /root/mine')), 'the disk of the version before goes on'); await loaded(p); await p.waitForTimeout(2000);
    check(await p.evaluate(() => new Promise(ok => { const r = indexedDB.open('vesper-system'); r.onsuccess = () => { const q = r.result.transaction('system').objectStore('system').getAllKeys(); q.onsuccess = () => ok(q.result.length > 100 && q.result.every(Array.isArray)); }; })), 'and its copy of the system is gone', `${was} files; now ${MB(await usage(p))} of ${MB(all)}`);
    s.forget(); await p.reload({ waitUntil: 'commit' }); await desktop(p); check(!s.count(/machine/), 'the visit after that loads nothing of the system');
    const [d] = await Promise.all([p.waitForEvent('download', { timeout: 120000 }), (async () => { await p.evaluate(() => { vesper.openSettings('disk'); }); await p.getByRole('button', { name: 'Save as HTML', exact: true }).click(); await p.getByRole('button', { name: 'Save', exact: true }).click(); })()]), file = path.join(temp('saved'), d.suggestedFilename()); await d.saveAs(file); await c.close(); s.close();
    const o = await open(), q = await o.newPage(); await q.goto('file://' + file, { waitUntil: 'commit' }); await desktop(q); check(/from 3.0/.test(await run(q, 'cat /root/mine; python3 --version')), 'saved from the website as one file, it goes on', MB(fs.statSync(file).size)); await o.close();
  },
};
(async () => { for (const [k, f] of Object.entries(parts)) if (!only.length || only.includes(k)) { console.log('== ' + k); try { await f(); } catch (e) { check(false, k, e.stack.slice(0, 600)); } } clearTimeout(limit); console.log(bad ? `${bad} failed` : 'all good'); process.exit(bad ? 1 : 0); })();
