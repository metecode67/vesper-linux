'use strict'; process.env.DEBUG = 'pw:browser';
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), { chromium } = require('playwright'), wait = ms => new Promise(r => setTimeout(r, ms));
const page = `<title>x</title><body style="margin:0"><div id=d style="width:400px;height:300px;background:#ccc">drop</div><script>
const dbo = () => new Promise((ok, no) => { const r = indexedDB.open('x', 1); r.onupgradeneeded = () => r.result.createObjectStore('f', { keyPath: 'name' }); r.onerror = () => no(r.error); r.onsuccess = () => ok(r.result); });
const op = async (m, f) => { const db = await dbo(); return new Promise((ok, no) => { const r = f(db.transaction('f', m).objectStore('f')); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); };
d.ondragover = e => e.preventDefault(); d.ondrop = e => { e.preventDefault(); const h = e.dataTransfer.items[0].getAsFileSystemHandle(); h.then(h => { window.h = h; }); };
const read = async how => { const x = how === 'getAll' ? (await op('readonly', s => s.getAll()))[0] : how === 'cursor' ? (await op('readonly', s => s.openCursor())).value : await op('readonly', s => s.get('P')); if (!x) return 'nothing'; const l = []; for await (const [n] of x.handle.entries()) l.push(n); return x.handle.name + ' ' + await x.handle.queryPermission({ mode: 'read' }) + ' ' + l.join(); };
</script>`;
(async () => {
  setTimeout(() => process.exit(3), 280000); const srv = http.createServer((q, s) => { s.writeHead(200, { 'Content-Type': 'text/html' }); s.end(page); }); await new Promise(r => srv.listen(0, '127.0.0.1', r)); const site = `http://127.0.0.1:${srv.address().port}/`;
  const real = fs.mkdtempSync(path.join(os.tmpdir(), 'real-')); fs.writeFileSync(real + '/a', 'a');
  const run = async ({ keep, local, how = 'getAll', where = 'new', full }) => {
    const name = [keep ? 'profile' : 'private', local ? 'local' : 'opfs', how, where, full ? 'chromium' : 'shell'].join(' '), o = full ? { channel: 'chromium' } : {}; let b, c, ended = false, r, said = [];
    try {
      if (keep) { c = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'prof-')), o); c.on('close', () => { ended = true; }); } else { b = await chromium.launch(o); c = await b.newContext(); b.on('disconnected', () => { ended = true; }); }
      const p = await c.newPage(); await p.goto(site);
      if (local) { const cdp = await c.newCDPSession(p), at = { x: 50, y: 50, data: { items: [], files: [real], dragOperationsMask: 7 } }; for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, ...at }); await p.waitForFunction('window.h', null, { timeout: 5000 }); }
      else await p.evaluate(async () => { window.h = await (await navigator.storage.getDirectory()).getDirectoryHandle('P', { create: true }); await h.getFileHandle('a', { create: true }); });
      await p.evaluate(() => op('readwrite', s => s.put({ name: 'P', handle: h }))); said.push('put'); await wait(300); let n = p; if (where === 'new') { n = await c.newPage(); await n.goto(site); await p.close(); } else if (where === 'reload') await p.reload(); await wait(300);
      said.push(await n.evaluate(how => read(how), how)); await wait(500);
    } catch (e) { said.push(e.message.split('\n')[0].slice(0, 80)); }
    await wait(700); console.log('RESULT', name, '|', said.join(' | '), '|', ended ? 'BROWSER ENDED' : 'fine'); await (keep ? c : b).close().catch(() => {});
  };
  for (const o of [{}, { where: 'same' }, { where: 'reload' }, { how: 'get' }, { how: 'cursor' }, { keep: 1 }, { local: 1 }, { local: 1, where: 'same' }, { keep: 1, local: 1 }, { full: 1 }, { full: 1, local: 1 }, { full: 1, keep: 1 }, { full: 1, keep: 1, local: 1 }, { full: 1, keep: 1, local: 1, where: 'reload' }]) await run(o).catch(e => console.log('RESULT', JSON.stringify(o), 'FAILED', e.message.split('\n')[0]));
  process.exit(0);
})();
