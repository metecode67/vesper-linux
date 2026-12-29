// [ONLY=java,python,chromium] [PROFILE=1] node tests/start.js PAGE.html or URL: how long large programs take to start, the first time and again.  PROFILE says where the machine's worker spends it.
// Chromium and GIMP come from Alpine through a relay of this test.
'use strict';
const { chromium } = require('playwright'), path = require('path'), { spawn } = require('child_process'), E = process.env; const limit = setTimeout(() => { console.log('LIMIT'); process.exit(3); }, +(E.T || 600) * 1000);
let bad = 0; const check = (n, ok, more = '') => { console.log(ok ? 'ok    ' : 'FAILED', n, ok ? '' : String(more).slice(0, 600)); bad += !ok; return ok; };
E.PROFILE = E.PROFILE ?? '1'; const only = E.ONLY && E.ONLY.split(','), wants = n => !only || only.includes(n), PORT = 9300 + process.pid % 600;
// ---- the browser's profiler, for the workers of the page
async function profiler(url) {
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(), ws = new WebSocket(webSocketDebuggerUrl), wait = new Map(), workers = new Set(); let id = 0;
  const send = (method, params = {}, sessionId) => new Promise((ok, no) => { wait.set(++id, [ok, no]); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { const [ok, no] = wait.get(m.id); wait.delete(m.id); m.error ? no(new Error(m.error.message)) : ok(m.result); } else if (m.method === 'Target.attachedToTarget' && m.params.targetInfo.type === 'worker') workers.add(m.params.sessionId); };
  await new Promise(ok => { ws.onopen = ok; }); const { targetInfos } = await send('Target.getTargets'), t = targetInfos.find(t => t.type === 'page' && t.url.startsWith(url)); const { sessionId } = await send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId); await new Promise(ok => setTimeout(ok, 500));
  return { start: () => Promise.all([...workers].map(async s => { await send('Profiler.enable', {}, s); await send('Profiler.setSamplingInterval', { interval: 500 }, s); await send('Profiler.start', {}, s); })),
    async stop(title) {
      let best = null; for (const s of workers) { const { profile } = await send('Profiler.stop', {}, s); if (profile.nodes.some(n => n.callFrame.functionName === 'x86_run') && (!best || profile.samples.length > best.samples.length)) best = profile; }
      if (!best) return console.log('  no profile'); const N = new Map(best.nodes.map(n => [n.id, n])), by = new Map(), tiers = new Set(); let all = 0;
      best.samples.forEach((s, i) => { const d = best.timeDeltas[i + 1] || 0, c = N.get(s).callFrame; let n = c.functionName; if (c.url.startsWith('wasm://') && /^wasm-function\[|^f$|^$/.test(n)) { tiers.add(c.url); n = 'TRANSLATED CODE'; } by.set(n, (by.get(n) || 0) + d); all += d; });
      console.log(`  ${title}: ${(all / 1e6).toFixed(2)} s, ${tiers.size} regions seen; ` + [...by].sort((a, b) => b[1] - a[1]).slice(0, 48).map(([n, d]) => `${n} ${(d / 1e6).toFixed(2)}`).join(', '));
    } };
}
(async () => {
  const env = { ...E }; delete env.HTTPS_PROXY; delete env.https_proxy; const r = spawn('python3', ['-I', __dirname + '/../tools/wisp.py', '--listen', '127.0.0.1:0', '--key', 'k', '--quiet'], { env, stdio: ['ignore', 'pipe', 'inherit'] }); process.on('exit', () => r.kill());
  const relay = await new Promise(ok => { let s = ''; r.stdout.on('data', d => { s += d; const m = /ws:\S+/.exec(s); if (m) ok(m[0]); }); });
  const b = await chromium.launch({ args: ['--remote-debugging-port=' + PORT, '--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessChecksWebSockets'] }), p = await b.newPage({ viewport: { width: 1280, height: 800 } }), wait = ms => p.waitForTimeout(ms), page = process.argv[2] || 'vesper.html', url = /^https?:/.test(page) ? page : 'file://' + path.resolve(page);
  await p.addInitScript(u => { if (parent === window && !localStorage.getItem('vesper')) localStorage.setItem('vesper', JSON.stringify({ wisp: u })); }, relay); p.on('pageerror', e => console.log('page error:', e.message)); await p.goto(url); await p.waitForFunction('document.body.dataset.ready==="1"', null, { timeout: 90000 });
  await wait(4000); const prof = E.PROFILE ? await profiler(url) : { start() {}, stop() {} }, sh = c => p.evaluate(async c => new TextDecoder().decode((await vesper.fs.call('exec', '/root', c)).data).trim(), c), shot = n => E.SHOT ? p.screenshot({ path: `${E.SHOT}-${n}.jpg`, quality: 60 }) : 0;
  const line = async (name, cmd, times = 2) => { const t = []; let out = ''; for (let i = 0; i < times; i++) { await prof.start(); const at = Date.now(); out = await sh(cmd); t.push(((Date.now() - at) / 1000).toFixed(2)); await prof.stop(name + ' ' + (i + 1)); } console.log(`time   ${name}: ${t.join(', ')} s`); return out; };
  const window_ = async (name, cmd, re, end, times = 2) => { const t = []; for (let i = 0; i < times; i++) { await prof.start(); const at = Date.now(); await p.evaluate(c => { vesper.launch(c); }, cmd); let ok = true; try { await p.waitForFunction(s => [...vesper.Win.all].some(w => new RegExp(s, 'i').test(w.title)), re, { timeout: 200000, polling: 50 }); } catch { ok = false; } t.push(((Date.now() - at) / 1000).toFixed(2)); await prof.stop(name + ' ' + (i + 1)); await wait(1500); await shot(name.replace(/\W+/g, '-') + i); if (!check(name, ok, await sh('ps | tail -n 20'))) break; await sh(end); await wait(3000); } console.log(`time   ${name}: ${t.join(', ')} s`); };
  if (wants('java')) { await line('java -version', 'java -version 2>&1'); await sh('cd /tmp; echo "public class H { public static void main(String[] a) { System.out.println(java.util.stream.IntStream.range(0, 100).sum()); } }" > H.java'); check('javac', await line('javac', 'cd /tmp && javac H.java && java H') === '4950'); }
  if (wants('python')) check('python', await line('python3 with imports', 'python3 -c "import asyncio, json, http.client, unittest; print(1)"') === '1');
  if (wants('wine')) check('wine', /Windows/.test(await line('wine cmd', 'wine cmd /c ver')));
  if (wants('git')) await line('git', 'cd /tmp && rm -rf g && git init -q g && cd g && cp -r /usr/share/vim . 2>/dev/null; git add . && git -c user.name=a -c user.email=a@b.c commit -qm x && git log --stat | tail -n 1');
  if (wants('chromium') && check('Chromium is there', /OK/.test(await sh('apk update > /dev/null 2>&1; apk --wait 60 add chromium 2>&1 | tail -n 3')))) await window_('Chromium', "chromium 'data:text/html,<title>Hello page</title><h1>Hello</h1>'", 'Hello page', 'pkill -f chromium; sleep 1');
  if (wants('gimp') && check('GIMP is there', /OK/.test(await sh('apk update > /dev/null 2>&1; apk --wait 60 add gimp 2>&1 | tail -n 3')))) await window_('GIMP', 'gimp', 'GNU Image', 'pkill -f gimp; sleep 1');
  console.log(bad ? `${bad} FAILED` : 'all good'); clearTimeout(limit); await b.close(); process.exit(bad ? 1 : 0);
})().catch(e => { console.log('FAILED', e.stack.slice(0, 800)); process.exit(1); });
