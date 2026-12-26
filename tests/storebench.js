// node tests/storebench.js: how fast browsers store blocks, in IndexedDB as web/blocks.js does it and in files of the page (OPFS).  Needs no page.
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http'), pw = require('playwright'); setTimeout(() => { console.log('LIMIT'); process.exit(3); }, 400000);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-')), blocks = fs.readFileSync(path.join(__dirname, '../web/blocks.js'), 'utf8');
const work = async () => {
  const out = [], say = s => { out.push(s); }, now = () => performance.now(), B = 65536, blk = k => { const b = new Uint8Array(B); for (let i = 0; i < B; i += 8) b[i] = Math.random() * 256; b[0] = k; return b; };
  const est = async () => { try { return ((await navigator.storage.estimate()).usage / 1048576).toFixed(1) + ' MB'; } catch (e) { return e.message; } };
  const times = async (what, n, f, per = 1) => { const l = []; for (let i = 0; i < n; i++) { const t = now(); await f(i); l.push(now() - t); } l.sort((a, b) => a - b); const sum = l.reduce((a, b) => a + b, 0); say(`${what}: median ${(l[n >> 1]).toFixed(3)} ms, mean ${(sum / n).toFixed(3)}, worst ${l[n - 1].toFixed(1)}${per > 1 ? `, ${(n * per * B / 1048576 / sum * 1000).toFixed(0)} MB/s` : ''}`); };
  const some = Array.from({ length: 512 }, (_, i) => blk(i));
  try {
    const s = new BlockStore('bench'); await s.clear(); await s.open();
    await times('IDB put 1 block', 100, i => s.put([[i, some[i % 512]]])); await times('IDB put 3 blocks', 60, i => s.put([[i, some[i]], [i + 500, some[i]], [i + 900, some[i]]])); await times('IDB put 16 blocks', 30, i => s.put(some.slice(0, 16).map((b, k) => [1000 + i * 16 + k, b])), 16);
    await times('IDB put 128 blocks', 8, i => s.put(some.slice(0, 128).map((b, k) => [2000 + i * 128 + k, b])), 128); await times('IDB put 512 blocks', 6, i => s.put(some.map((b, k) => [4000 + i * 512 + k, b])), 512);
    { const orig = s.tx; const strict = i => new Promise((ok, no) => { const t = s.db.transaction('disk', 'readwrite', { durability: 'strict' }); t.oncomplete = ok; t.onabort = no; t.objectStore('disk').put(some[i].buffer, i); }); await times('IDB put 1 block, strict', 50, strict); }
    say('usage ' + await est()); await times('IDB get 1', 100, i => s.range(4000 + i * 7, 4000 + i * 7)); await times('IDB get 1 again', 100, i => s.range(4000 + i * 7, 4000 + i * 7)); await times('IDB get 8', 60, i => s.range(4000 + i * 8, 4007 + i * 8), 8); await times('IDB get 32', 40, i => s.range(4000 + i * 32, 4031 + i * 32), 32); await times('IDB get 128', 20, i => s.range(4000 + i * 128, 4127 + i * 128), 128);
    await times('IDB 32 gets at once', 40, i => Promise.all(Array.from({ length: 32 }, (_, k) => s.range(4000 + i * 32 + k, 4000 + i * 32 + k))), 32); await times('IDB keys', 5, () => s.keys()); await times('IDB count', 10, () => s.count());
    await times('IDB delete 512', 6, i => s.put(some.map((b, k) => [4000 + i * 512 + k, null])), 512); say('usage after deleting ' + await est()); s.close();
  } catch (e) { say('IDB: ' + e.stack); }
  try {
    const root = await navigator.storage.getDirectory(); const f = await root.getFileHandle('disk', { create: true }), h = await f.createSyncAccessHandle(); h.truncate(0); say('OPFS works, usage ' + await est());
    const four = new Uint8Array(4096).fill(5), mb = new Uint8Array(1 << 20).fill(6); await times('OPFS write 64 KB, new', 2000, i => h.write(some[i % 512], { at: i * B }), 1); await times('OPFS write 64 KB, over', 2000, i => h.write(some[i % 512], { at: i * B }), 1); await times('OPFS write 4 KB', 2000, i => h.write(four, { at: (i * 7919 % 32000) * 4096 })); await times('OPFS write 4 KB + flush', 100, i => { h.write(four, { at: (i * 7919 % 32000) * 4096 }); h.flush(); });
    await times('OPFS write 1 MB', 100, i => h.write(mb, { at: i << 20 }), 16); await times('OPFS flush', 10, () => h.flush()); await times('OPFS read 4 KB', 2000, i => h.read(four, { at: (i * 7919 % 32000) * 4096 })); await times('OPFS read 64 KB', 1000, i => h.read(some[0], { at: (i * 79 % 2000) * B })); await times('OPFS read 1 MB', 100, i => h.read(mb, { at: i << 20 }), 16);
    say('usage ' + await est()); h.write(four, { at: 3e9 }); h.flush(); say('after a write at 3 GB: size ' + h.getSize() + ', usage ' + await est());
    try { const g = await f.getFile(), t = now(); const b = new Uint8Array(await g.slice(0, 1 << 20).arrayBuffer()); say(`getFile() while it is open: ${b.length} bytes, ${(now() - t).toFixed(1)} ms`); } catch (e) { say('getFile() while it is open: ' + e.name); }
    try { const h2 = await f.createSyncAccessHandle({ mode: 'readwrite-unsafe' }); say('second handle, unsafe: works'); h2.close(); } catch (e) { say('second handle, unsafe: ' + e.name); }
    h.truncate(1 << 20); h.flush(); say('after truncate: usage ' + await est()); h.close(); const t = now(); await root.removeEntry('disk'); say(`removed in ${(now() - t).toFixed(1)} ms, usage ${await est()}`);
  } catch (e) { say('OPFS: ' + e.name + ' ' + e.message); }
  postMessage(out);
};
fs.writeFileSync(dir + '/w.html', `<!DOCTYPE html><title>x</title><script type="text/plain" id="w">const BLOCKS = 1;\n${blocks}\n(${work})();</script><script>window.res = new Promise(ok => { const w = new Worker(URL.createObjectURL(new Blob([document.getElementById('w').textContent], { type: 'text/javascript' }))); w.onmessage = e => ok(e.data); w.onerror = e => ok(['error ' + e.message]); });</script>`);
const srv = http.createServer((q, s) => { s.writeHead(200, { 'Content-Type': 'text/html' }); s.end(fs.readFileSync(dir + '/w.html')); });
(async () => {
  await new Promise(r => srv.listen(0, r)); try { require('child_process').execSync('npx playwright install --with-deps firefox', { stdio: 'ignore' }); } catch (e) { console.log('no firefox: ' + e.message.slice(0, 200)); }
  for (const kind of ['chromium', 'firefox']) for (const url of ['file://' + dir + '/w.html', `http://localhost:${srv.address().port}/`]) try {
    const c = await pw[kind].launchPersistentContext(path.join(dir, kind + url.slice(0, 4))), p = c.pages()[0]; await p.goto(url); console.log(`\n== ${kind} ${c.browser()?.version() || ''} ${url.slice(0, 16)}`); for (const l of await p.evaluate(() => window.res)) console.log('  ' + l); await c.close();
  } catch (e) { console.log(kind, url.slice(0, 5), e.message.slice(0, 300)); }
  process.exit(0);
})();
