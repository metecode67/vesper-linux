// node tests/software.js PAGE.html: installing programs.  First without a browser: what the page loads for vpkg, over connections that break.
// Then in the Software window, from the real cache of Nixpkgs: sizes, progress, a broken connection, starting, stopping, removing.
'use strict';
const http = require('http'), path = require('path'), os = require('os'), fsn = require('fs'), crypto = require('crypto'), { execFileSync, spawn } = require('child_process'); const limit = setTimeout(() => { console.log('LIMIT'); process.exit(3); }, +(process.env.T || 400) * 1000);
let bad = 0; const check = (n, ok, more = '') => { console.log(ok ? 'ok    ' : 'FAILED', n, ok ? '' : String(more).slice(0, 600)); bad += !ok; }, T0 = Date.now(), at = () => ((Date.now() - T0) / 1000).toFixed(1) + ' s';
const file = path.resolve(process.argv[2] || 'vesper.html');

async function unpacker() {
  const plain = Buffer.concat([crypto.randomBytes(3e6), Buffer.alloc(5e6, 'vesper ')]), xz = execFileSync('xz', ['-6c'], { input: plain, maxBuffer: 1e9 }), sha = crypto.createHash('sha256').update(plain).digest('hex');
  const h = n => String(n).padStart(32, '0'), info = n => `StorePath: /nix/store/${h(n)}-x\nReferences: ${[n * 2, n * 2 + 1].filter(x => x < 40).map(x => h(x) + '-x').join(' ')}\n`, seen = new Map();
  const srv = http.createServer((q, s) => {
    const n = seen.get(q.url) || 0; seen.set(q.url, n + 1); const m = /^\/(0{30}\d\d)\.narinfo$/.exec(q.url);
    if (m) { if (n < 1 && +m[1] % 5 === 0) { s.writeHead(503); s.end(); } else if (+m[1] < 40 && +m[1] !== 7) s.end(info(+m[1])); else { s.writeHead(404); s.end(); } return; }
    const from = q.url.startsWith('/range') && q.headers.range ? +/\d+/.exec(q.headers.range)[0] : 0, b = xz.subarray(from); if (q.url.startsWith('/refuses') && q.headers.range) { q.socket.destroy(); return; }
    s.writeHead(from ? 206 : 200, { 'Content-Length': b.length }); if (n < 4 && !q.url.endsWith('damaged.xz')) { s.write(b.subarray(0, Math.min(b.length - 1, 700000 * (n + 1))), () => setTimeout(() => s.destroy(), 20)); return; }
    s.end(q.url.endsWith('damaged.xz') ? Buffer.concat([b.subarray(0, 100000), Buffer.alloc(100, 1), b.subarray(100100)]) : b);
  });
  await new Promise(f => srv.listen(0, '127.0.0.1', f)); const base = `http://127.0.0.1:${srv.address().port}/`;
  const { unpackWorker } = new Function(fsn.readFileSync(__dirname + '/../web/unpack.js', 'utf8') + '; return { unpackWorker, Unpacker };')(), wasm = Buffer.from(/const UNPACK = Uint8Array\.from\(atob\('([^']+)'/.exec(fsn.readFileSync(file, 'latin1'))[1], 'base64');
  const jobs = new Map(), tell = new Function('postMessage', `let onmessage; (${unpackWorker})(); return d => onmessage({ data: d });`)(m => { const j = jobs.get(m.id); if (m.b) { j.parts.push(Buffer.from(m.b)); tell({ id: m.id, credit: m.b.length }); } else j.done(m); }); tell({ wasm });
  let id = 0; const get = u => new Promise(ok => { const j = { parts: [], done: m => ok({ ...m, data: Buffer.concat(j.parts) }) }; jobs.set(++id, j); tell({ id, url: base + u, credit: 1 << 20 }); });
  for (const [u, what] of [['range/a.xz', 'goes on where the connection broke'], ['again/a.xz', 'a server that only begins anew'], ['refuses/a.xz', 'a server that refuses to go on']]) { const r = await get(u); check(what, r.sha && Buffer.from(r.sha).toString('hex') === sha && r.data.equals(plain), r.err); }
  const d = await get('damaged.xz'); check('what is damaged is seen', d.err || Buffer.from(d.sha).toString('hex') !== sha); const none = await get('gone/404'.replace('gone/404', h(77) + '.closure')); check('nothing there', none.data.toString() === `${h(77)} 0\n\n`, none.data);
  const c = await get(`${h(1)}+${h(3)}.closure`), t = c.data.toString(), got = [...t.matchAll(/^(\d{32}) (\d+)$/gm)]; check('descriptions of all parts', c.sha && got.length === 33 && got.every(x => +x[1] === 7 ? x[2] === '0' : t.includes(`${x[0]}\n${info(+x[1])}\n`)), c.err || got.length);
  srv.close(); srv.closeAllConnections();
}

async function browser() {
  const { chromium } = require('playwright'), c = await chromium.launchPersistentContext(fsn.mkdtempSync(path.join(os.tmpdir(), 'prof-')), { viewport: { width: 1200, height: 800 } }), p = c.pages()[0] || await c.newPage(); p.on('pageerror', e => { check('no errors in the page', false, e.message); });
  await p.goto('file://' + file); await p.waitForFunction('document.body.dataset.ready==="1"', null, { timeout: 60000 }); const wait = ms => p.waitForTimeout(ms), shot = n => process.env.SHOT && p.screenshot({ path: `${process.env.SHOT}-${n}.jpg`, type: 'jpeg', quality: 60 });
  const sh = c => p.evaluate(async c => { const r = await vesper.fs.call('exec', '/root', c); return new TextDecoder().decode(r.data).trim(); }, c), mb = x => (x / 1e6).toFixed(0) + ' MB', text = s => p.locator(s).first().textContent({ timeout: 5000 }).catch(() => ''), row = n => p.locator('.srow', { has: p.locator(`b:text-is("${n}")`) }).first();
  let t = Date.now(); const [load, disk] = (await sh('vpkg size firefox 2>&1')).split(' ').map(Number); check(`Firefox: ${mb(load)} to load, ${mb(disk)} on the disk, known after ${Date.now() - t} ms`, disk > 5e8 && disk < 1.5e9); t = Date.now(); await sh('vpkg size firefox'); check(`and then after ${Date.now() - t} ms`, true);
  await p.evaluate(() => { vesper.openSoftware(); }); await p.waitForSelector('.srow'); await wait(1500); await shot('window');
  // DOSBox, with a pause of the network in the middle
  await row('DOSBox').click(); await p.waitForFunction(() => / to load/.test((document.querySelector('.softinfo dd:nth-of-type(2)') || {}).textContent), null, { timeout: 60000 }).catch(() => {}); console.log('      ', at(), await text('.softinfo dl')); t = Date.now(); await p.locator('.sact .btn', { hasText: 'Install' }).click(); const said = [];
  const cut = setTimeout(async () => { await c.setOffline(true); setTimeout(() => c.setOffline(false), 8000); }, 2500);
  for (let i = 0; i < 900; i++) { const s = await p.evaluate(() => { const x = document.querySelector('.sact small'), t = document.querySelector('.toast b'); return [x && x.textContent, t && t.textContent]; }); if (s[0] && s[0] !== said[said.length - 1]) said.push(s[0]); if (s[1]) break; await wait(100); } clearTimeout(cut);
  check(`installed in ${((Date.now() - t) / 1000).toFixed(1)} s`, /installed/.test(await text('.toast')), await text('.toast')); check('progress moves: ' + said.length + ' steps, ' + said.filter((x, i) => !(i % Math.ceil(said.length / 5))).join(' | '), said.length > 3, said.join('|')); console.log('      ', at(), await text('.softinfo dl')); await shot('installed');
  const opened = async (n, w) => { t = Date.now(); const ok = await p.waitForFunction(w => [...vesper.Win.all].some(x => new RegExp(w).test(x.title)), w, { timeout: 60000 }).then(() => true, () => false); await wait(2500); await shot(n); check(`${n} has a window after ${((Date.now() - t) / 1000).toFixed(1)} s`, ok, await p.evaluate(() => [...vesper.Win.all].map(x => x.title).join(', '))); };
  await p.locator('.sact .btn', { hasText: 'Open' }).click(); await opened('dosbox', 'DOSBox');
  // a program that does not want to run as root
  console.log('      ', at(), (await sh('vpkg install hexchat 2>&1 | tail -n 1'))); await p.evaluate(() => { vesper.launch('hexchat --existing', 'hexchat'); }); await opened('hexchat', 'Network List|HexChat'); check('files it writes belong to root', /^0$/.test(await sh('stat -c %u /root/.config/hexchat | head -n 1')), await sh('ls -ln /root/.config')); await sh('pkill hexchat; pkill dosbox');
  // stopping, and what that leaves
  await p.evaluate(() => { vesper.openSoftware('gimp'); }); await wait(1000); await p.locator('.sact .btn', { hasText: 'Install' }).click(); await p.waitForFunction(() => / of /.test((document.querySelector('.sact small') || {}).textContent), null, { timeout: 60000 }); await wait(4000); await shot('progress'); await p.locator('.sact .btn', { hasText: 'Cancel' }).click();
  const gone = await p.waitForFunction(() => [...document.querySelectorAll('.toast')].some(x => /not installed/.test(x.textContent)), null, { timeout: 20000 }).then(() => true, () => false); check('can be stopped', gone, await text('.toast')); check('nothing of it runs on', await sh('pgrep vpkg | wc -l') === '0'); const o = await sh('vpkg clean'); check('and cleaned up: ' + o, /parts removed/.test(o));
  await p.locator('.place', { hasText: 'Installed' }).click(); await wait(500); await shot('list'); const l = await p.evaluate(() => [...document.querySelectorAll('.srow')].map(x => x.innerText.replace(/\n/g, ' '))); check('what is installed: ' + l.join('; '), l.length === 2 && l.every(x => /MB/.test(x)));
  const df = async () => +(await sh("sync; df -B1 / | awk 'END{print $4}'")), f0 = await df(); t = Date.now(); await row('DOSBox').click(); await p.locator('.sact .btn', { hasText: 'Remove' }).click(); await p.waitForFunction(() => document.querySelectorAll('.srow').length === 1, null, { timeout: 30000 }).catch(() => {}); const f1 = await df(); check(`removed in ${Date.now() - t} ms, ${mb(f1 - f0)} are free again`, f1 - f0 > 5e7, await text('.toast'));
  check('hexchat still starts', /hexchat/i.test(await sh('hexchat --version 2>&1'))); check('an unknown name: ' + (await sh('vpkg install gimpp 2>&1; vpkg install firefo 2>&1 | tail -n 1')).replace(/\x1b\[[\d;]*[mK]|\r/g, ''), true); await c.close();
}
(async () => { await unpacker(); if (!process.env.LOCAL) await browser(); console.log(bad ? `${bad} FAILED` : 'all well'); process.exit(bad ? 1 : 0); })().catch(e => { console.log('FAILED', e.stack.slice(0, 900)); process.exit(1); });
