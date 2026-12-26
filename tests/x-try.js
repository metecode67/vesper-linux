// for trying things out only: installs programs, starts each, takes pictures.  PROGRAMS="id[=command] ..."
'use strict';
const { chromium } = require('playwright'), path = require('path'), os = require('os'), fsn = require('fs'), { spawn } = require('child_process');
const T0 = Date.now(), at = () => ((Date.now() - T0) / 1000).toFixed(1).padStart(6); setTimeout(() => { console.log('LIMIT'); process.exit(0); }, 960e3);
const list = process.env.PROGRAMS.split(/\s*;\s*/).filter(Boolean).map(x => { const i = x.indexOf('='); return i < 0 ? [x] : [x.slice(0, i), x.slice(i + 1)]; }), M = x => (x / 1e6).toFixed(1);
(async () => {
  const r = spawn('python3', ['-I', __dirname + '/../tools/wisp.py', '--listen', '127.0.0.1:0', '--key', 'k', '--quiet'], { stdio: ['ignore', 'pipe', 'inherit'] }); process.on('exit', () => r.kill()); const relay = await new Promise(ok => { let s = ''; r.stdout.on('data', d => { s += d; const m = /ws:\S+/.exec(s); if (m) ok(m[0]); }); });
  const c = await chromium.launchPersistentContext(fsn.mkdtempSync(path.join(os.tmpdir(), 'prof-')), { viewport: { width: 1100, height: 760 } }), p = c.pages()[0] || await c.newPage(); await p.addInitScript(u => { if (!localStorage.getItem('vesper')) localStorage.setItem('vesper', JSON.stringify({ wisp: u })); }, relay);
  p.on('pageerror', e => console.log('page error:', e.message.slice(0, 300))); p.on('console', m => { if (/unpack|disk|panic|BUG|Oops|out of/i.test(m.text())) console.log('  console:', m.text().slice(0, 300)); });
  await p.goto('file://' + path.resolve(process.argv[2])); await p.waitForFunction('document.body.dataset.ready==="1"', null, { timeout: 60000 }); console.log(at(), 'ready');
  const sh = c => p.evaluate(async c => { const r = await fs.call('exec', '/root', c); return dec.decode(r.data).trim(); }, c), wait = ms => p.waitForTimeout(ms); await wait(3000);
  const shot = n => p.screenshot({ path: `${process.env.SHOT || '/tmp/x'}-${n}.jpg`, type: 'jpeg', quality: 45 }).catch(e => console.log(e.message));
  for (const [id, cmd] of list) try {
    const t = Date.now(), l = await p.evaluate(async id => { const t = performance.now(), l = []; let rest = ''; const r = await fs.call('exec', '/', `VPKG_PAGE=1 vpkg install ${id} 2>&1`, { onpart: d => { const x = (rest + dec.decode(d)).split('\n'); rest = x.pop(); for (const s of x) l.push([performance.now() - t, s]); } }); return { l, code: r.text, ms: performance.now() - t }; }, id);
    const head = l.l.find(x => / to load, /.test(x[1])), bars = l.l.filter(x => /^@/.test(x[1])), full = bars.find(x => { const [, a, b] = x[1].split(' '); return +a >= +b; }), said = l.l.filter(x => !/^@/.test(x[1])).map(x => x[1].replace(/\x1b\[[0-9;]*[a-zA-Z]|\r/g, '')).join(' / ');
    console.log(at(), `${id}: installed in ${(l.ms / 1000).toFixed(1)} s, looked up in ${head ? (head[0] / 1000).toFixed(1) : '-'}, all loaded at ${full ? (full[0] / 1000).toFixed(1) : '-'}, status ${l.code}; ${said.slice(0, 700)}`);
    for (const x of l.l) if (/^# /.test(x[1])) console.log('      ', x[1]);
    if (cmd === '-') continue;
    const before = await p.evaluate(() => [...Win.all].map(w => w.id)), t1 = Date.now();
    const what = await p.evaluate(async ([id, cmd]) => { await loadApps(); const h = (await fs.call('exec', '/', 'vpkg installed')), l = dec.decode(h.data).split('\n').map(x => x.split('\t')).find(x => x[0] === id), progs = l ? l[2].split(', ') : []; const a = extra.find(a => !a.hidden && a.exec && progs.includes(a.exec.trim().split(/\s+/)[0].replace(/^"|"$/g, '').split('/').pop())); const c = cmd || a && execOf(a); if (!c) return 'nothing to start; programs ' + progs.slice(0, 20); if (cmd && cmd[0] === '$') { const r = await fs.call('exec', '/root', cmd.slice(1) + ' 2>&1'); return '$ ' + dec.decode(r.data).slice(-600); } launch(`(${c}) > /tmp/out.txt 2>&1`, id); return (a ? `[${a.id} pic=${!!a.pic} term=${a.term}] ` : '[no menu entry] ') + c; }, [id, cmd]); console.log(at(), '  starts:', what);
    if (/^nothing|^\$/.test(what)) continue;
    const ok = await p.waitForFunction(b => [...Win.all].some(w => !b.includes(w.id) && !w.title.startsWith('Vesper')), before, { timeout: 100e3, polling: 100 }).then(() => true, () => false), t2 = Date.now(); await wait(ok ? 9000 : 100); await shot(id.replace(/\W/g, '_'));
    console.log(at(), `  ${ok ? 'a window after ' + ((t2 - t1) / 1000).toFixed(1) + ' s' : 'NO WINDOW'}:`, JSON.stringify(await p.evaluate(b => [...Win.all].filter(w => !b.includes(w.id)).map(w => [w.title, w.w, w.h, w.app]), before)), 'toasts', JSON.stringify(await p.evaluate(() => [...document.querySelectorAll('.toast')].map(x => x.textContent.slice(0, 300)))));
    console.log('   out:', (await sh('tail -c 1500 /tmp/out.txt')).split('\n').slice(-14).join('\n        '));
    await sh(`for i in 1 2; do for x in /proc/[0-9]*; do case $(readlink $x/exe) in /nix/store/*) kill -9 \${x#/proc/};; esac; done; sleep .3; done`); await wait(800); await p.evaluate(b => { for (const w of [...Win.all]) if (!b.includes(w.id)) try { w.destroy(); } catch {} }, before);
  } catch (e) { console.log(at(), id, 'FAILED', e.message.slice(0, 400)); await shot('err_' + id.replace(/\W/g, '_')); }
  console.log(at(), await sh('df -h / | tail -n 1; free -m | head -n 2 | tail -n 1; ls /nix/store | wc -l'));
  if (process.env.REMOVE) for (const [id] of list.slice().reverse()) { const t = Date.now(), o = await sh(`vpkg remove ${id} 2>&1; df -m / | tail -n 1`); console.log(at(), `removed ${id} in ${((Date.now() - t) / 1000).toFixed(1)} s: ${o.replace(/\x1b\[[0-9;]*m/g, '').replace(/\n/g, ' / ')}`); }
  console.log('end'); process.exit(0);
})().catch(e => { console.log('FAILED', e.stack.slice(0, 900)); process.exit(1); });
