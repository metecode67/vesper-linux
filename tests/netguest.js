// node tests/netguest.js [speed | run 'COMMAND']: a machine in Node with the servers, the browser's fetch and the relay (tools/wisp.py) on this computer.
// Checks what programs get through the network; with "speed" it measures and checks nothing, with "run" it shows what a command says.  Needs build/vmlinux.wasm, root.sqfs, initrd.cpio
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto'), http = require('http'), net = require('net'), { fork, spawn } = require('child_process');
const md5 = b => crypto.createHash('md5').update(b).digest('hex'), wait = ms => new Promise(r => setTimeout(r, ms)), here = path.join(__dirname, '..'), cors = { 'Access-Control-Allow-Origin': '*' };
const block = crypto.createHash('sha512').update('vesper').digest(), part = Buffer.alloc(1 << 20); for (let i = 0; i < part.length; i += 64) { block.copy(part, i); part.writeUInt32LE(i, i); }
const data = mb => Buffer.concat(Array(mb).fill(part));

if (process.argv[2] === 'serve') {       // in a process of its own, as servers are
  const web = http.createServer((q, s) => {
    const [, what, n = 1] = q.url.split('/');
    if (what === 'data') { s.writeHead(200, { ...cors, 'Content-Type': 'application/octet-stream', 'Content-Length': n * part.length }); let i = 0; const more = () => { while (i < n) { i++; if (!s.write(part)) { s.once('drain', more); return; } } s.end(); }; more(); }
    else if (what === 'sum') { const h = crypto.createHash('md5'); let k = 0; q.on('data', d => { h.update(d); k += d.length; }).on('end', () => { s.writeHead(200, cors); s.end(`${k} ${h.digest('hex')}\n`); }); }
    else if (what === 'slow') setTimeout(() => { s.writeHead(200, cors); s.end('late\n'); }, n * 1000);
    else { s.writeHead(200, { ...cors, 'Content-Type': 'text/plain' }); s.end(`small ${n}\n`); }
  });
  // answers with the number of bytes only once the other side has nothing more to say
  const half = net.createServer({ allowHalfOpen: true }, s => { let n = 0; s.on('data', d => { n += d.length; }).on('end', () => setTimeout(() => s.end(`got ${n}\n`), 1500)).on('error', () => {}); });
  const cut = net.createServer(s => { s.on('error', () => {}).resume(); s.write(part.subarray(0, 300000)); setTimeout(() => s.resetAndDestroy(), 300); });
  Promise.all([web, half, cut].map(s => new Promise(ok => s.listen(0, '127.0.0.1', () => ok(s.address().port))))).then(p => process.send(p));
  return;
}

const WEB = process.env.WEB || path.join(here, 'web'), { Machine } = require(WEB + '/machine.js'), { Network } = require(WEB + '/net.js'), speed = process.argv[2] === 'speed';
let out = '', bad = 0, m, N, port, half, cut, asked = []; const log = [];
// the browser's part: it reads what allows it.  nocors.test does not
const browser = (u, o) => { asked.push(u); const x = new URL(u); if (/^nocors/.test(x.host)) return Promise.reject(new TypeError('Failed to fetch')); return fetch(`http://127.0.0.1:${port}${x.pathname}${x.search}`, o); };
async function run(cmd, seconds = 60) {
  const id = 'X' + crypto.randomBytes(4).toString('hex'), from = out.length; m.consoleInput(0, Buffer.from(`${cmd}; echo "${id.slice(0, 3)}""${id.slice(3)}"\n`));
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(5)) { const s = out.slice(from).replace(/\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\r/g, ''), k = s.lastIndexOf(id); if (k >= 0) { const at = s.lastIndexOf('""' + id.slice(3), k); return s.slice(s.indexOf('\n', at) + 1, k).trim(); } }
  return 'NO ANSWER ' + out.slice(from).slice(-300);
}
const is = (name, got, want, more = '') => { const ok = want instanceof RegExp ? want.test(got) : got === want; bad += !ok; console.log(ok ? 'ok    ' : 'FAILED', name, more, ok ? '' : `\n   got  ${got}\n   want ${want}`); };
const relay = (...a) => new Promise(ok => { const env = { ...process.env }; delete env.HTTPS_PROXY; delete env.https_proxy; const p = spawn('python3', ['-I', process.env.RELAY || here + '/tools/wisp.py', '--listen', '127.0.0.1:0', '--key', 'k', '--quiet', '--lan', ...['site', 'nocors', 'half'].flatMap(n => ['--name', n + '.test=127.0.0.1']), ...a], { env, stdio: ['ignore', 'pipe', 'inherit'] }); p.stdout.once('data', d => ok([p, /ws:\S+/.exec(d)[0]])); process.on('exit', () => p.kill('SIGKILL')); });

(async () => {
  const s = fork(__filename, ['serve']); process.on('exit', () => s.kill()); [port, half, cut] = await new Promise(ok => s.once('message', ok));
  const disk = fs.openSync(process.env.ROOT || here + '/build/root.sqfs'), kernel = process.env.KERNEL || here + '/build/vmlinux.wasm';
  m = new Machine({ memoryMB: 1024, startMB: 0, disks: [{ size: fs.fstatSync(disk).size, readonly: true, rw(w, o, b) { if (w) return false; fs.readSync(disk, b, 0, b.length, o); return true; } }],
    console: (_, b) => { out += Buffer.from(b).toString('latin1'); if (process.env.SHOW) process.stdout.write(b); }, halt: () => process.exit(bad ? 1 : 0), panic: e => { console.log('PANIC', e); process.exit(2); }, crash: e => { console.log('CRASH', e.stack); process.exit(2); }, log: () => {} });
  N = m.o.net = new Network({ toGuest: (f, raw) => m.netInput(f, raw), big: true, fetch: browser, log: x => { log.push(x); if (process.env.SHOW) console.error('[net: ' + x + ']'); } });
  N.caPem().then(pem => { const t = setInterval(() => { if (m.ctlInput(Buffer.from('C' + pem))) clearInterval(t); }, 50); });
  m.sizes[0] = [200, 40]; m.boot(new WebAssembly.Module(fs.readFileSync(kernel)), 'console=hvc0 vesper.ram quiet', fs.readFileSync(here + '/build/initrd.cpio'));
  while (!/❯/.test(Buffer.from(out, 'latin1').toString())) await wait(20);
  await run('export PS1="$ "; cd /tmp; ip -br a | grep -c eth0');
  if (speed) await fast(); else if (process.argv[2] === 'run') console.log(await run(process.argv[3])); else await tests();
  console.log(bad ? `${bad} FAILED` : 'all good'); process.exit(bad ? 1 : 0);
})();

async function fast() {
  const rate = async (name, cmd) => { const a = [await run(cmd, 120), await run(cmd, 120)].map(x => +x.split(/\s+/).pop()); console.log(name.padEnd(42), a.map(b => (b / 1e6).toFixed(1)).join(' '), 'MB/s'); };
  const each = async (name, cmd, n) => { const a = []; for (let i = 0; i < 2; i++) { const t = performance.now(); const r = await run(cmd, 120); a.push((performance.now() - t) / n); if (/NO ANS|curl:/.test(r)) console.log(r.slice(-300)); } console.log(name.padEnd(42), a.map(b => b.toFixed(1)).join(' '), 'ms each'); };
  const c = `curl -sS -o /dev/null -w '%{speed_download}\\n'`, up = `curl -sS -o /dev/null -T big -w '%{speed_upload}\\n'`; await run('head -c 32000000 /dev/zero > big');
  const [p, url] = await relay(); const D = process.env.MB || 64;
  await rate(`browser, http, ${D} MB`, `${c} http://site.test/data/${D}`); await rate(`browser, https, ${D} MB`, `${c} https://site.test/data/${D}`); await rate('browser, http, 32 MB up', `${up} http://site.test/sum`); await rate('browser, https, 32 MB up', `${up} https://site.test/sum`);
  await each('browser, 200 requests, one connection', `curl -sS 'http://site.test/small/[1-200]' > /dev/null`, 200); await each('browser, 100 requests, a connection each', `curl -sS -H 'Connection: close' 'http://site.test/small/[1-100]' > /dev/null`, 100); await each('browser, https, 50, a connection each', `curl -sS -H 'Connection: close' 'https://site.test/small/[1-50]' > /dev/null`, 50);
  N.setWisp(url); await wait(500); const at = `http://site.test:${port}`;
  await rate(`relay, ${D} MB`, `${c} ${at}/data/${D}`); await rate('relay, 32 MB up', `${up} ${at}/sum`);
  await each('relay, 200 requests, one connection', `curl -sS '${at}/small/[1-200]' > /dev/null`, 200); await each('relay, 100 requests, a connection each', `curl -sS -H 'Connection: close' '${at}/small/[1-100]' > /dev/null`, 100); await each('relay, 200 requests, 40 at a time', `curl -sS -Z -H 'Connection: close' '${at}/small/[1-200]' > /dev/null`, 200);
  await rate(`relay, ${D / 4} MB, 4 at a time`, `curl -sS -Z -o /dev/null -o /dev/null -o /dev/null -o /dev/null -w '%{speed_download}\\n' ${`${at}/data/${D / 4} `.repeat(4)}`);
}
async function tests() {
  const zeros = n => md5(Buffer.alloc(n)), at = `http://site.test:${port}`, own = md5(data(5));
  is('the browser: http', await run('curl -sS http://site.test/small/1'), 'small 1'); is('the browser: https', await run('curl -sS https://site.test/small/2'), 'small 2');
  is('the browser: 5 MB, both ways', await run('for s in http https; do curl -sS $s://site.test/data/5 | md5sum; head -c 9000000 /dev/zero | curl -sS -T - $s://site.test/sum; done'), `${own}  -\n9000000 ${zeros(9e6)}\n${own}  -\n9000000 ${zeros(9e6)}`);
  is('a site that does not allow it', await run('curl -sS http://nocors.test/small/3 | head -1'), /^Vesper: the browser could not fetch/); is('another port, without a relay', await run(`curl -sS ${at}/ 2>&1`), /onnect/);
  const [p, url] = await relay(); N.setWisp(url);
  is('the relay, at once after it is chosen', await run(`curl -sS ${at}/small/4`), 'small 4');
  is('the relay: 8 downloads at the same time', await run(`(for i in 1 2 3 4 5 6 7 8; do curl -sS ${at}/data/5 | md5sum & done; wait)`), Array(8).fill(own + '  -').join('\n'));
  is('the relay: an upload', await run(`head -c 30000000 /dev/zero | curl -sS -T - ${at}/sum`), `30000000 ${zeros(3e7)}`);
  is('a program that has said all still gets its answer', await run(`printf 12345 | nc half.test ${half}`), 'got 5');
  is('a slow reader holds only itself up', await run(`((curl -sS --limit-rate 3M ${at}/data/40 | md5sum) & sleep 1; time -p curl -sS ${at}/small/5; wait)`), new RegExp(`small 5\nreal +[0-2]\\.[^]*${md5(data(40))}`));
  is('a connection that is cut', await run(`curl -sS http://half.test:${cut}/ 2>&1 | tail -c 60; echo; curl -sS http://site.test:1/ 2>&1`), /onnect/);
  is('nobody left behind', String([...N.conns.values()].filter(c => c.state !== 'closed' && !c.gotFin).length + N.wisp.streams.size), '0');
  // The relay goes away: the browser takes over what it can
  asked = []; p.kill('SIGKILL'); await wait(100); is('without the relay the browser does it', await run('curl -sS --max-time 5 https://site.test/small/6'), 'small 6'); is('and was asked', String(asked.length > 0), 'true');
}
