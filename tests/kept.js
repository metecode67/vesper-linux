// node tests/kept.js PAGE.html: the disk that a browser keeps.  A disk made by the published version goes on in this one; the browser is killed while files
// are written, and every file that was reported as stored is there afterwards; a browser with no more room, or that stores nothing, is told as such.
// Both versions come from one server here, because a browser keeps a disk for each address: the page itself, or what the website has.
'use strict';
const { chromium } = require('playwright'), fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), { execFileSync } = require('child_process');
const SITE = 'https://metecode67.github.io/vesper-linux/', dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kept-')), user = dir + '/user', page = path.resolve(process.argv[2] || 'vesper.html');
let bad = 0, published = false, ORIGIN; const check = (n, ok, more = '') => { console.log(ok ? 'ok    ' : 'FAILED', n, ok ? '' : String(more).slice(0, 400)); bad += !ok; return ok; }, wait = ms => new Promise(r => setTimeout(r, ms));
setTimeout(() => { console.log('LIMIT'); process.exit(3); }, +(process.env.T || 600) * 1000);
const srv = http.createServer(async (q, s) => {
  if (!published) { if (q.url !== '/') { s.writeHead(404); return s.end(); } s.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': fs.statSync(page).size }); return fs.createReadStream(page).pipe(s); }
  try { const r = await fetch(SITE + q.url.slice(1), { headers: q.headers.range ? { range: q.headers.range } : {} }), h = { 'Cache-Control': 'no-store' }; for (const k of ['content-type', 'content-range', 'accept-ranges']) if (r.headers.get(k)) h[k] = r.headers.get(k); s.writeHead(r.status, h); s.end(Buffer.from(await r.arrayBuffer())); } catch (e) { s.writeHead(502); s.end(); }
});
async function open(ours, at = user, init) {
  const c = await chromium.launchPersistentContext(at, { viewport: { width: 1000, height: 700 }, serviceWorkers: 'block' }); published = !ours;
  const p = await c.newPage(), cdp = await c.newCDPSession(p); await cdp.send('Network.setCacheDisabled', { cacheDisabled: true }); await p.addInitScript("window.said = []; window.Worker = class extends Worker { constructor(...a) { super(...a); this.addEventListener('message', e => { if (e.data && e.data.t === 'storing') said.push([Math.round(performance.now()), e.data.ok, e.data.first, e.data.name, e.data.message].join(' ')); }); } }"); if (init) await p.addInitScript(init); p.on('pageerror', e => console.log('page error:', e.message)); await p.goto(ORIGIN + '/');
  await p.waitForFunction('document.body.dataset.ready==="1"', null, { timeout: 120000 }); console.log(ours ? 'this version' : 'the published version', 'has started');
  const sh = s => p.evaluate(async s => new TextDecoder().decode((await vesper.fs.call('exec', '/root', s)).data).trim(), s);
  return { c, p, cdp, sh, kill() { execFileSync('pkill', ['-9', '-f', '--', '--user-data-dir=' + at]); return wait(1500).then(() => c.close()).catch(() => {}); } };
}
const sums = new Map(), errors = t => t.sh('dmesg | grep -i "ext4-fs error\\|I/O error\\|BUG:\\|jbd2.*error" | head -5');
// files one after the other, each reported when it is stored, while others write as much as they can; then the browser is gone
async function write(t, name, ms) {
  await t.sh('mkdir -p /root/k; cd /root/k; (setsid sh -c "while :; do head -c 30000000 /dev/zero | tr \'\\\\0\' x > /root/fill; head -c 9000000 /dev/urandom > /root/fill2; done" > /dev/null 2>&1 &)'); let n = 0;
  for (const end = Date.now() + ms; Date.now() < end;) { const l = await Promise.all([0, 1].map(() => { const f = `${name}-${n++}`; return t.sh(`cd /root/k; dd if=/dev/urandom of=${f} bs=977 count=${1 + n * 37 % 400} conv=fsync 2>/dev/null && md5sum ${f}`); })); for (const x of l) { const [m, f] = x.split(/\s+/); sums.set(f, m); } }
  await t.kill(); return n;
}
const right = async (t, what) => { const have = new Map((await t.sh('cd /root/k; md5sum *')).split('\n').map(l => l.split(/\s+/).reverse())), l = [...sums].filter(([f, m]) => have.get(f) !== m).map(([f]) => f), e = await errors(t); check(`${what}: all ${sums.size} files are there that were reported as stored`, !l.length && sums.size > 5, l.join(' ')); check('  and the kernel has nothing to complain about', !e, e); };
(async () => {
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); ORIGIN = `http://127.0.0.1:${srv.address().port}`;
  let t = await open(false); await t.p.waitForTimeout(8000); console.log('the published version wrote', await write(t, 'old', 9000), 'files and was killed');
  t = await open(true); await right(t, 'a disk of the published version'); await t.p.screenshot({ path: `${process.env.SHOT || '/tmp/kept'}-old.jpg`, type: 'jpeg', quality: 60 });
  for (let i = 1; i <= 3; i++) { await t.p.waitForTimeout(3000); console.log('this version wrote', await write(t, 'new' + i, 6000 + i * 1300), 'files and was killed'); t = await open(true); await right(t, `killed while it wrote, ${i}`); }
  // no more room
  await t.sh('rm -f /root/fill*; sync'); await t.p.waitForTimeout(3000); const usage = await t.p.evaluate(async () => (await navigator.storage.estimate()).usage);
  await t.cdp.send('Storage.overrideQuotaForOrigin', { origin: ORIGIN, quotaSize: usage + 2e7 }); const big = await t.sh('head -c 90000000 /dev/urandom > /root/k/big; sync; md5sum < /root/k/big | cut -c1-32');
  // the browser remembers for half a minute how much room there was
  let told = false; for (let i = 0; i < 60 && !told; i++) { await t.sh('head -c 3000000 /dev/urandom > /root/k/more; sync'); await wait(1000); told = await t.p.evaluate(() => /Changes are not stored/.test(document.body.innerText)); } await t.sh('rm /root/k/more');
  check('no more room: the page says that changes are not stored', told, await t.p.evaluate(async u => JSON.stringify([Math.round(performance.now()), said, u, await navigator.storage.estimate(), document.querySelector('.modal, dialog, .dialog')?.innerText]), usage)); await t.p.screenshot({ path: `${process.env.SHOT || '/tmp/kept'}-full.jpg`, type: 'jpeg', quality: 60 });
  check('  the machine goes on', await t.sh('echo a > /root/k/a; sync; cat /root/k/a') === 'a'); await t.sh('rm /root/k/a'); await t.cdp.send('Storage.overrideQuotaForOrigin', { origin: ORIGIN });
  check('  with room again, everything is stored', await t.p.waitForFunction(() => /Everything is stored again/.test(document.body.innerText), null, { timeout: 60000, polling: 100 }).then(() => true, () => false)); await t.sh('sync'); sums.set('big', big); await t.kill();
  t = await open(true); await right(t, 'after that'); await t.c.close();
  // stores nothing
  t = await open(true, dir + '/none', "Object.defineProperty(self, 'indexedDB', { value: { open() { throw new DOMException('not here', 'SecurityError'); } } })");
  check('a browser that stores nothing: the page says so', await t.p.waitForFunction(() => /does not let the page store anything/.test(document.body.innerText), null, { timeout: 20000, polling: 100 }).then(() => true, () => false));
  check('  and files are kept in the tab', /^40000000$/m.test(await t.sh('head -c 40000000 /dev/urandom > /root/big; sync; echo 3 > /proc/sys/vm/drop_caches; cat /root/big | wc -c'))); await t.c.close();
  console.log(bad ? `${bad} FAILED` : 'all good'); process.exit(bad ? 1 : 0);
})().catch(e => { console.log('FAILED', e.stack.slice(0, 900)); process.exit(1); });
