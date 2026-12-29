// node tests/wisp.js: the relay (tools/wisp.py) and the page's end of it, over TCP and UDP, with much data, refusals and a lost connection
const net = require('net'), dgram = require('dgram'), { spawn } = require('child_process'), crypto = require('crypto'); const { Wisp } = require('../web/net.js');
let bad = 0; const check = (n, ok, more = '') => { console.log(ok ? 'ok    ' : 'FAILED', n, more); bad += !ok; }, wait = ms => new Promise(r => setTimeout(r, ms)), limit = (p, ms = 15000) => Promise.race([p, wait(ms).then(() => 'timed out')]);
const relay = (...a) => new Promise(ok => { const env = { ...process.env }; delete env.HTTPS_PROXY; delete env.https_proxy; const p = spawn('python3', ['-I', __dirname + '/../tools/wisp.py', '--listen', '127.0.0.1:0', '--key', 'k', '--quiet', ...a], { env, stdio: ['ignore', 'pipe', 'inherit'] }); p.stdout.once('data', d => ok([p, /ws:\S+/.exec(d)[0]])); });
(async () => {
  // counts, and says how much it was only once the other end has nothing more to say
  const count = net.createServer({ allowHalfOpen: true }, s => { let n = 0; s.on('data', d => { n += d.length; }).on('end', () => s.end('got ' + n)).on('error', () => {}); }).listen(0, '127.0.0.1');
  const echo = net.createServer({ allowHalfOpen: true }, s => { s.on('error', () => {}); s.pipe(s); }).listen(0, '127.0.0.1'), big = crypto.randomBytes(40e6), give = net.createServer(s => { s.on('error', () => {}); s.end(big); }).listen(0, '127.0.0.1'), u = dgram.createSocket('udp4'); u.on('message', (m, r) => u.send(Buffer.concat([Buffer.from('re:'), m]), r.port, r.address)); u.bind(0, '127.0.0.1'); await wait(300);
  const [p, url] = await relay('--lan'); let on = 0; const w = new Wisp(url, { log: () => {}, backlog: () => 0, state: s => { on += s; } });
  const talk = (kind, host, port, send, until) => limit(new Promise(ok => { const got = []; let n = 0; const s = w.open(kind, host, port, b => { got.push(Buffer.from(b)); n += b.length; if (n >= until) { s.close(); ok(Buffer.concat(got)); } }, why => ok({ why, data: Buffer.concat(got) })); for (const b of send) s.write(b); }));
  check('TCP, begun before there is a connection', (await talk(1, 'localhost', echo.address().port, [Buffer.from('hello')], 5)).toString() === 'hello');
  let t = Date.now(), r = await talk(1, '127.0.0.1', give.address().port, [], Infinity); check('40 MB from the server, then its end', r.why === 2 && r.data.equals(big), `${(40 / ((Date.now() - t) / 1e3)).toFixed(0)} MB/s`);
  t = Date.now(); const parts = []; for (let i = 0; i < 20e6; i += 16384) parts.push(big.subarray(i, Math.min(20e6, i + 16384))); r = await talk(1, '127.0.0.1', echo.address().port, parts, 20e6); check('20 MB there and back, no faster than the relay allows', Buffer.isBuffer(r) && r.equals(big.subarray(0, 20e6)), `${(40 / ((Date.now() - t) / 1e3)).toFixed(0)} MB/s`);
  check('30 at the same time', (await Promise.all([...Array(30).keys()].map(i => talk(1, '127.0.0.1', echo.address().port, [Buffer.from('n' + i)], 2 + (i > 9))))).every((b, i) => b.toString() === 'n' + i));
  check('UDP', (await talk(2, '127.0.0.1', u.address().port, [Buffer.from('ping')], 7)).toString() === 're:ping');
  check('nobody listens', (await talk(1, '127.0.0.1', 1, [], 1)).why === 0x44); check('no such name', (await talk(1, 'nothing.invalid', 80, [], 1)).why === 0x42);
  check('odd names of hosts do no harm', (await Promise.all(['a b', 'x\r\nHost: y', '\x1b[2J', '', 'x'.repeat(300), 'é.test'].map(h => talk(1, h, 80, [], 1)))).every(r => r.why === 0x42 || r === 'timed out'));
  r = await limit(new Promise(ok => { let t = ''; const s = w.open(1, '127.0.0.1', count.address().port, b => { t += Buffer.from(b); }, why => ok(t + ' ' + why)); s.write(big.subarray(0, 3e6)); s.half(); })); check('half-closed: all has been said, the answer still comes', r === 'got 3000000 2', r);
  const many = [...Array(1010)].map(() => { const x = {}; x.p = new Promise(ok => { x.s = w.open(1, '127.0.0.1', echo.address().port, () => {}, ok); }); return x; }); check('no more than a thousand at a time', (await Promise.all(many.slice(1000).map(x => limit(x.p)))).every(y => y === 0x49)); for (const x of many) x.s.close(); await wait(300);
  check('and then again', (await talk(1, '127.0.0.1', echo.address().port, [Buffer.from('again')], 5)).toString() === 'again');
  { const p = spawn('sh', ['-c', `ulimit -n 100; exec python3 -I ${__dirname}/../tools/wisp.py --listen 127.0.0.1:0 --key k --quiet --lan`], { stdio: ['ignore', 'pipe', 'ignore'] }), url = await new Promise(ok => p.stdout.once('data', d => ok(/ws:\S+/.exec(d)[0]))), w = new Wisp(url, { log: () => {}, state: () => {} }), l = [...Array(150)].map(() => new Promise(ok => { w.open(1, '127.0.0.1', echo.address().port, () => {}, ok); setTimeout(() => ok('open'), 3000); })), r = await Promise.all(l), n = x => r.filter(y => y === x).length; check('a computer that allows no more connections: the page is told to wait', n('open') > 50 && n(0x49) > 30 && n('open') + n(0x49) === 150, JSON.stringify([n('open'), n(0x49), n(3)])); w.stop(); p.kill(); }
  const [p2, url2] = await relay(); const w2 = new Wisp(url2, { log: () => {}, backlog: () => 0, state: () => {} }); check('without --lan this computer is closed', (await limit(new Promise(ok => w2.open(1, 'localhost', echo.address().port, () => ok('open'), ok)))) === 0x48);
  let no = 0; new Wisp(url2.replace('/k/', '/x/'), { log: () => { no++; }, backlog: () => 0, state: s => { if (s) no = -9; } }); await wait(600); check('a wrong key is refused', no > 0);
  // a site on the internet whose name leads into the own network; the answers to the lookups are made up
  { const c = require('child_process').spawnSync('python3', ['-I', '-c', `
import sys, socket, runpy
sys.argv = ['wisp.py', '--lan', '--key', 'k', '--name', 'git.example.com=10.1.2.3', '--proxy', '', '--quiet']
import asyncio as x; run = x.run; x.run = lambda c: c.close()
m = runpy.run_path(${JSON.stringify(__dirname + '/../tools/wisp.py')}, run_name='w'); x.run = run
where = {'evil.example': ['192.168.1.1'], 'mixed.example': ['192.168.1.1', '93.184.215.14'], 'site.example': ['93.184.215.14'], 'nas.local': ['192.168.1.5'], 'nas': ['192.168.1.5'], '10.1.2.3': ['10.1.2.3'], '192.168.1.1': ['192.168.1.1'], 'a.fritz.box': ['192.168.178.2'], 'fake.fritz.box.example': ['192.168.178.2']}
async def look(host, all_of_them=False):
    l = x.get_running_loop()
    async def got(name, port, **o): return [(socket.AF_INET, 1, 6, '', (i, port)) for i in where[name]]
    l.getaddrinfo = got
    try: return ','.join(i[4][0] for i in await m['addresses'](host, 80, 1, all_of_them))
    except m['Refused']: return 'no'
async def main():
    for h in ['evil.example', 'mixed.example', 'site.example', 'nas.local', 'nas', 'git.example.com', '192.168.1.1', 'a.fritz.box', 'fake.fritz.box.example']: print(await look(h), end=' ')
    print(await look('mixed.example', True))
run(main())`], { encoding: 'utf8' }); check('with --lan: addresses and devices, but no site on the internet that leads into the network', c.stdout.trim() === 'no 93.184.215.14 93.184.215.14 192.168.1.5 192.168.1.5 10.1.2.3 192.168.1.1 192.168.178.2 no no', c.stdout + c.stderr.slice(-300)); }
  const lost = limit(new Promise(ok => w.open(1, '127.0.0.1', echo.address().port, () => {}, ok))); await wait(200); p.kill('SIGKILL'); check('a relay that dies ends the streams', await lost === 3); p2.kill();
  console.log(bad ? `${bad} FAILED` : 'all good'); process.exit(bad ? 1 : 0);
})();
