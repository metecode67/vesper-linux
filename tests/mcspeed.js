// node tests/mcspeed.js FILE.html: how fast Minecraft runs, for one world with a fixed seed: on the published site and with FILE, or with several settings of
// the same page, one after the other on the same computer.  RUNS says what.  Prints pictures per second and which threads needed the processor.
// Leaves in shots/ the profile of the worker (jitnames: with the addresses of the guest's code) and what the threads of Java were doing.
const { chromium } = require('playwright'), path = require('path'), fs = require('fs'), os = require('os'), zlib = require('zlib'), E = process.env, { execSync } = require('child_process');
const LIVE = process.env.OTHER ? 'file://' + path.resolve(process.env.OTHER) : 'https://metecode67.github.io/vesper-linux/', HERE = 'file://' + path.resolve(process.argv[2] || 'vesper.html');
// page; vars: put in front of the command; options: of the game, other than the launcher writes them; edit: a sed script for the launcher; before: a command; prof: with profiles; loud: with sounds;
// term: end the program in its menu, for a second start
const RUNS = JSON.parse(E.RUNS || 'null') || [{ name: 'this page' }, { name: 'published', page: 'live' }];
const t0 = Date.now(), s = () => ((Date.now() - t0) / 1000).toFixed(0).padStart(4), wait = ms => new Promise(r => setTimeout(r, ms)), say = (...a) => console.log(s(), ...a);
setTimeout(() => { say('TIME LIMIT'); process.exit(3); }, (+E.LIMIT || 1100) * 1000);
let p, c;
const DUMP = `
import socket, sys, os, time, signal, glob, gzip
pid, n, gap = int(sys.argv[1]), int(sys.argv[2]), float(sys.argv[3]); sock = '/tmp/.java_pid%d' % pid
def ask(*a):
    s = socket.socket(socket.AF_UNIX); s.connect(sock); a = list(a) + [''] * (4 - len(a)); s.sendall(b'1\\0' + b''.join(x.encode() + b'\\0' for x in a)); r = b''
    while True:
        b = s.recv(65536)
        if not b: return r
        r += b
if not os.path.exists(sock):
    f = '/proc/%d/cwd/.attach_pid%d' % (pid, pid); open(f, 'w').close(); os.kill(pid, signal.SIGQUIT)
    for i in range(100):
        if os.path.exists(sock): break
        time.sleep(0.1)
    os.unlink(f)
with gzip.open('/tmp/dumps.gz', 'wb', 1) as f:
    for i in range(n): f.write(ask('threaddump')); time.sleep(gap)
print(ask('jcmd', 'Compiler.perfmap /tmp/perf.map')[-200:])
print(ask('jcmd', 'Compiler.codecache')[-600:].decode())
print(ask('jcmd', 'GC.heap_info')[-600:].decode())
`;
const run = async c => Buffer.from(await p.evaluate(async c => [...(await vesper.fs.call('exec', '/root', c)).data], c)), sh = async c => (await run(c)).toString().trim();
const put = (name, b) => { fs.mkdirSync('shots', { recursive: true }); fs.writeFileSync(`${process.env.SHOT || 'shots/mc'}-${name}`, b); }, shot = n => p.screenshot({ path: `${process.env.SHOT || 'shots/mc'}-${n}.jpg`, type: 'jpeg', quality: 60 }).catch(() => 0);
const says = async (re, ms) => { for (const t = Date.now(); Date.now() - t < ms; await wait(500)) { const l = await sh('cat /tmp/mc.log 2>/dev/null'); if (re.test(l)) return true; if (/Crash Report|cannot be set up|Could not create the Java/.test(l)) { say(l.slice(-3000)); return false; } } say('waited in vain for', re, (await sh('tail -c 1500 /tmp/mc.log'))); return false; };
const box = () => p.evaluate(() => { const w = [...vesper.Win.all].find(w => /Minecraft 1/.test(w.title)); if (!w) return null; const c = w.root.querySelector('canvas').getBoundingClientRect(); return [c.x, c.y, c.width, c.height]; });
const click = async (x, y, then = 4000) => { const [X, Y] = await box(); await p.mouse.move(X + x, Y + y, { steps: 3 }); await wait(400); await p.mouse.down(); await wait(300); await p.mouse.up(); await wait(then); };
const shown = async () => { const got = p.waitForEvent('console', m => /^machine: diag /.test(m.text())); await p.evaluate(() => vesper.post({ t: 'diag' })); return [JSON.parse((await got).text().slice(14)).shown, Date.now()]; };
const threads = async () => { const o = {}; for (const l of (await sh('for t in /proc/$(pgrep -x java | head -1)/task/*; do cat $t/stat; done')).split('\n')) { const m = /^(\d+) \((.*)\) (.*)/.exec(l); if (m) { const f = m[3].split(' '); o[m[1] + ' ' + m[2]] = [+f[11], +f[12]]; } } return o; };
const outside = () => { const o = {}; for (const l of execSync('ps -eLo cputimes,comm,args --no-headers').toString().split('\n')) { const m = /^\s*(\d+) (.{15}) (.*)/.exec(l); if (m && /chrom/.test(m[3])) { const k = (/--type=(\S+)/.exec(m[3]) || [, 'browser'])[1] + '/' + m[2].trim(); o[k] = (o[k] || 0) + +m[1]; } } return o; };
const garbage = async () => (await sh("awk '/Pause/ { n++; t += $NF } END { print n + 0, t + 0 }' /tmp/gc.log")).split(' ').map(Number);
const diff = (a, b, sec) => Object.keys(b).map(k => [k, [].concat(b[k]).map((v, i) => v - ([].concat(a[k] || 0)[i] || 0))]).filter(([, v]) => v.reduce((x, y) => x + y) > 0).sort((x, y) => y[1].reduce((q, w) => q + w) - x[1].reduce((q, w) => q + w)).slice(0, 12).map(([k, v]) => `${k} ${v.map(x => Math.round(x / sec * (v.length > 1 ? 1 : 100))).join('+')}%`).join(', ');
const stop = async () => { await sh('pkill -9 -x java; sleep 1; rm -f /tmp/mc.log'); };
const start = async r => { const t = Date.now(); await p.evaluate(c => { vesper.launch(c); }, `sh -c '${r.vars || ''} minecraft > /tmp/mc.log 2>&1'`); if (!await says(/Realms module missing/, 300000)) return false; await wait(3000); say('menu after', ((Date.now() - t) / 1000).toFixed(0), 's'); return true; };
// what the worker does, by the browser's own profiler
const profile = async (name, sec) => {
  const q = await c.newCDPSession(p), pend = new Map(), sids = []; let id = 0; q.on('Target.attachedToTarget', e => { sids.push([e.sessionId, e.targetInfo]); }); q.on('Target.receivedMessageFromTarget', e => { const m = JSON.parse(e.message); if (pend.has(m.id)) { pend.get(m.id)(m.result || m); pend.delete(m.id); } });
  await q.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: false }); await wait(500); const call = (sid, method, params = {}) => Promise.race([wait(60000), new Promise(r => { pend.set(++id, r); q.send('Target.sendMessageToTarget', { sessionId: sid, message: JSON.stringify({ id, method, params }) }); })]);
  for (const [sid] of sids) { await call(sid, 'Profiler.enable'); await call(sid, 'Profiler.setSamplingInterval', { interval: 1000 }); await call(sid, 'Profiler.start'); }
  await wait(sec * 1000); let k = 0; for (const [sid] of sids) { const r = await call(sid, 'Profiler.stop'); if (r && r.profile && r.profile.nodes.length > 5) put(`${name}-${k++}.cpuprofile.gz`, zlib.gzipSync(JSON.stringify(r.profile))); await call(sid, 'Profiler.disable'); }
  await q.send('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: false }); await q.detach().catch(() => 0);
};
const measure = async (r, k) => {
  await wait((r.settle || 90) * 1000); await shot(`run${k}`); const g0 = await garbage(), a = await threads(), o = outside(), t = Date.now(), n = await shown(), l = []; let v = n;
  for (let i = 0; i < 5; i++) { await wait(10000); const w = await shown(); l.push(((w[0] - v[0]) / (w[1] - v[1]) * 1000).toFixed(1)); v = w; }
  const b = await threads(), sec = (Date.now() - t) / 1000; say(`RUN ${k} ${r.name}: pictures per second ${((v[0] - n[0]) / (v[1] - n[1]) * 1000).toFixed(2)} (${l.join(' ')})`); say('  threads (user+system):', diff(a, b, sec)); { const cpu = k => Object.keys(b).filter(x => x.endsWith(k)).reduce((q, x) => q + b[x][0] + b[x][1] - (a[x] ? a[x][0] + a[x][1] : 0), 0) * 10; say(`  client thread: ${(cpu('Client thread') / (v[0] - n[0])).toFixed(1)} ms of the processor for each picture; server thread: ${(cpu('Server thread') / sec / 20).toFixed(1)} ms for each twentieth of a second`); } say('  browser:', diff(o, outside(), sec)); const g1 = await garbage(); say(`  garbage: ${g1[0] - g0[0]} pauses, ${(g1[1] - g0[1]).toFixed(0)} ms in ${sec.toFixed(0)} s; before that ${g0}`, await sh('tail -2 /tmp/gc.log'));
  if (r.prof) { await profile(`run${k}`, 20); const pid = await sh('pgrep -x java | head -1'); await sh(`echo ${Buffer.from(DUMP).toString('base64')} | base64 -d > /tmp/dump.py`); say(await sh(`cat /proc/${pid}/maps > /tmp/maps; python3 /tmp/dump.py ${pid} 120 0.1 2>&1; cat /proc/meminfo | head -4`)); for (const f of ['dumps.gz', 'perf.map', 'maps']) put(`run${k}-${f}.gz`, f === 'dumps.gz' ? await run('cat /tmp/dumps.gz') : zlib.gzipSync(await run('cat /tmp/' + f))); }
};
(async () => {
  say(execSync("grep -m1 'model name' /proc/cpuinfo; nproc").toString().replace(/\n/g, ' ')); let cur = null, dir;
  for (const [k, r] of RUNS.entries()) {
    const page = r.page === 'live' ? LIVE : HERE, key = page + (r.cmdline || '');
    if (key !== cur) {
      if (c) await c.close(); cur = key; dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-'));
      c = await chromium.launchPersistentContext(dir, { headless: false, viewport: { width: 1280, height: 800 }, args: ['--window-position=0,0', '--window-size=1300,950', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }); p = c.pages()[0]; p.on('pageerror', e => say('ERROR', e.message));
      if (r.cmdline) await p.addInitScript(x => { try { const o = JSON.parse(localStorage.getItem('vesper') || '{}'); o.cmdline = x; localStorage.setItem('vesper', JSON.stringify(o)); } catch {} }, r.cmdline);
      await p.goto(page); await p.waitForFunction(() => document.querySelector('#cover .btn.main') || document.body.dataset.ready, null, { timeout: 60000 }); if (!await p.evaluate(() => document.body.dataset.ready)) await p.locator('#cover .btn.main').first().click(); await p.waitForFunction('document.body.dataset.ready==="1"', null, { timeout: 90000 });
      say(`== ${page}`, await sh('uname -v; cat /proc/cmdline')); await sh('cp /usr/bin/minecraft /tmp/minecraft.loud; sed -i "s/loud = sounds()/loud = False/" /usr/bin/minecraft; cp /usr/bin/minecraft /tmp/minecraft.orig');
      if (!await start({})) process.exit(1); await click(427, 236); await click(584, 396); await click(427, 394, 2000); await click(427, 140, 1000); await p.keyboard.type('4711', { delay: 200 }); await wait(1000); await shot(`seed${k}`); await click(267, 444, 0); const t = Date.now(); if (!await says(/logged in with entity/, 300000)) { await shot('failed'); process.exit(1); } say('world after', ((Date.now() - t) / 1000).toFixed(0), 's');
      if (r.fresh) { await measure(r, k); continue; }
      await wait(15000); await p.keyboard.press('Escape'); await wait(4000); await click(427, 348, 0); await says(/Stopping server/, 25000); await wait(12000); await stop(); await sh('rm -rf /tmp/saves; cp -a .minecraft/saves /tmp/saves; cp .minecraft/options.txt /tmp/options');
    }
    await stop(); await sh('rm -rf /tmp/gc.log .minecraft/saves; cp -a /tmp/saves .minecraft/saves; cp /tmp/minecraft.orig /usr/bin/minecraft; cp /tmp/options .minecraft/options.txt'); if (r.before) await sh(r.before); if (r.loud) await sh('cp /tmp/minecraft.loud /usr/bin/minecraft'); for (const [k, v] of Object.entries(r.options || {})) await sh(`sed -i /^${k}:/d .minecraft/options.txt; echo ${k}:${v} >> .minecraft/options.txt`); if (r.edit) await sh(`sed -i ${JSON.stringify(r.edit)} /usr/bin/minecraft`);
    if (r.java || !r.vars) r.vars = `${r.vars || ''} JDK_JAVA_OPTIONS="-Xlog:gc:file=/tmp/gc.log ${r.java || ''}"`; if (!await start(r)) { await shot(`run${k}-failed`); continue; } if (r.term) { const t = Date.now(); await sh('kill -TERM $(pgrep -x java); while pgrep -x java > /dev/null; do sleep 0.2; done'); say(`RUN ${k} ${r.name}: ended after`, ((Date.now() - t) / 1000).toFixed(0), 's', await sh('ls -la .minecraft/*.jsa; tail -5 /tmp/mc.log | cut -c1-200')); continue; } await click(427, 236); await click(427, 100, 1500); const t = Date.now(); await click(269, 396, 0); if (!await says(/logged in with entity/, 120000)) { await shot(`run${k}-failed`); continue; } say('in the world after', ((Date.now() - t) / 1000).toFixed(0), 's'); await measure(r, k);
  }
  process.exit(0);
})().catch(async e => { say('FAILED', e.stack.slice(0, 1500)); await shot('failed'); process.exit(1); });
