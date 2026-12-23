// node tests/state.js KERNEL-ARGS...: starts programs, saves the machine while they run, goes on in a new one, and looks whether they noticed.
// MB, ROOT as in the other tests.  Prints ok or FAIL lines.
const fs = require('fs'), path = require('path'), B = path.join(__dirname, '../build/'), { Machine } = require('../web/machine.js'), { Network } = require('../web/net.js'), { execFileSync } = require('child_process');
const t0 = performance.now(), secs = () => ((performance.now() - t0) / 1000).toFixed(1).padStart(5), rom = f => { const d = fs.readFileSync(f); return { size: d.length, readonly: true, rw(w, o, b) { if (w) return false; b.set(d.subarray(o, o + b.length)); return true; } }; };
const memoryMB = +process.env.MB || 1024, mod = new WebAssembly.Module(fs.readFileSync(process.env.KERNEL || B + 'vmlinux.wasm')), disks = [rom(process.env.ROOT || B + 'root.sqfs')], work = fs.mkdtempSync(path.join(require('os').tmpdir(), 'state-')), wait = ms => new Promise(r => setTimeout(r, ms));
let bad = 0, out = '', m, saved = null; const check = (what, ok, more = '') => { console.log(ok ? 'ok  ' : 'FAIL', secs(), what, ok ? '' : more); if (!ok) bad++; return ok; };
setTimeout(() => { console.log('TIME LIMIT'); console.log(out.slice(-1500)); process.exit(3); }, (+process.env.T || 55) * 1000);
const make = () => { const x = new Machine({ memoryMB, disks, console: (p, b) => { if (process.env.V) process.stdout.write(b); out += Buffer.from(b).toString('latin1'); }, halt: () => {}, panic: s => { console.log('PANIC', s); console.log(out.slice(-3000)); process.exit(1); }, crash: e => { console.log('CRASH', e.stack.slice(0, 2500)); process.exit(1); }, log: s => console.log('log:', s), save: (img, why) => saved(img, why) }); x.o.net = new Network({ toGuest: f => x.netInput(f), log: () => {} }); return x; };
const plain = () => Buffer.from(out, 'latin1').toString().replace(/\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\r/g, ''), until = async (re, ms = 20000) => { for (const e = performance.now() + ms; performance.now() < e; await wait(10)) if (re.test(plain())) return true; return false; };
const type = s => m.consoleInput(0, Buffer.from(s)); let n = 0;
const sh = async (c, ms) => { const e = `end${++n}.`; out = ''; type(`${c}; echo end$((${n})).\n`); await until(new RegExp(`\\n?${e.replace('.', '\\.')}\\s`), ms); return plain().split('\n').slice(1).join('\n').replace(new RegExp(e.replace('.', '\\.') + '[^]*'), '').trim(); };
// -> the state as it would be in a file
const save = async () => { const p = new Promise(r => { saved = (img, why) => { if (!img) { r({ why }); return; } const parts = [...img.data()]; r({ state: JSON.parse(JSON.stringify(img.state)), parts }); }; }); m.ctlInput(Buffer.from('Z')); return p; };
const go = async s => { m.halted = true; const old = m; m = make(); await m.load(mod, s.state, s.parts); old.memory = null; m.resume(s.state); m.ctlInput(Buffer.from('Y')); };
module.exports = { check, sh, save, go, type, until, wait, plain, clear: () => { out = ''; }, done: () => { console.log(bad ? `${bad} FAILED` : 'all good'); process.exit(bad ? 1 : 0); }, get m() { return m; } };
const extra = (name, files) => { fs.mkdirSync(`${work}/${name}`); for (const f in files) fs.writeFileSync(`${work}/${name}/${f}`, files[f]); execFileSync(path.join(__dirname, '../tools/hostrun'), ['mksquashfs', `${work}/${name}`, `${work}/${name}.sqfs`, '-comp', 'zstd', '-noappend', '-quiet', '-no-progress'], { stdio: 'ignore' }); disks.push(rom(`${work}/${name}.sqfs`)); };
process.on('exit', () => fs.rmSync(work, { recursive: true, force: true }));
const signals = path.join(work, 'signals'); execFileSync(path.join(__dirname, '../tools/mcc'), ['-static', path.join(__dirname, 'signals.c'), '-o', signals]);      // time-outs, a signal, vfork()
extra('d', {
  'signals': fs.readFileSync(signals),
  'e.py': `import select,os,time,socket
r,w=os.pipe(); e=select.epoll(); e.register(r,1)
s=socket.socket(); s.bind(('127.0.0.1',7777)); s.listen(); e.register(s.fileno(),1)
f=open('/tmp/e.log','a',1); f.write('start\\n')
while True:
  l=e.poll(3.0)
  if not l: f.write('.')
  for fd,ev in l:
    c,a=s.accept(); c.sendall(b'hello '+str(os.getpid()).encode()+b'\\n'); c.close()
`,
  'start.sh': `(i=0; while :; do i=$((i+1)); echo $i > n; sleep .1; done) &
python3 /mnt/e.py 2> e.err &
(sleep 6; echo woke > s) &
mkfifo p; cat < p > got &
exec 7> p; echo one >&7; sleep 1000 &
kill -STOP $!
cp /mnt/signals sig; chmod +x sig; (./sig > sig.out &)
`, ...(process.env.FILES ? Object.fromEntries(process.env.FILES.split(':').map(f => [path.basename(f), fs.readFileSync(f)])) : {}) });
(async () => {
  m = make(); m.sizes[0] = [100, 30]; await m.boot(mod, 'console=hvc0 vesper.ram quiet ' + process.argv.slice(2).join(' '), fs.readFileSync(B + 'initrd.cpio')); if (process.env.USE) return require(path.resolve(process.env.USE));
  check('starts', await until(/❯ $/)); await sh('PS1="$ "; cd /tmp');
  // what must go on: a counter, a pipe that waits, timers, a long sleep, a stopped job, epoll without EINTR, a server, open files
  await sh('mount -r /dev/vdb /mnt; . /mnt/start.sh; V=kept');
  const pid = await sh('pidof -s python3'); check('programs run', /^\d+$/.test(pid) && +await sh('sleep .5; cat n') > 2, pid);
  let s = await save(); if (!check('saves', !!s.state, s.why)) return module.exports.done(); console.log('     ', secs(), `${(s.state.used / 1048576).toFixed(0)} MB of memory in ${s.state.runs.length / 2} pieces`);
  check('the machine goes on after saving', await sh('echo $V') === 'kept');
  for (let k = 1; k <= 3; k++) {
    if (k > 1) { s = await save(); if (!check('saves again', !!s.state, s.why)) return module.exports.done(); }
    await go(s); check(`loaded, ${k}`, /^kept\b/.test(await sh('echo $V', 8000)), plain().slice(-800));
    const a = +await sh('cat n'), b = +await sh('sleep .5; cat n'); check('a loop goes on', b > a && a > 0, `${a} ${b}`);
    const j = await sh('jobs'); check('jobs', /Stopped.*sleep 1000/.test(j) && (j.match(/Running/g) || []).length >= 3, j);
    check('a server', (await sh('python3 -c "import socket;s=socket.create_connection((\\"127.0.0.1\\",7777));print(s.recv(99).decode())"')).startsWith('hello ' + pid), plain().slice(-700)); await sh('echo two$RANDOM >&7');
    check('nothing in the log of the kernel', !/WARN|BUG|Call|stack/i.test(await sh('dmesg | grep -i "warn\\|bug\\|corrupt\\|bad\\|stall" | head -5')), plain().slice(-1200));
    check('new programs, files, translated code', /^[0-9a-f]{64}/.test(await sh('head -c 3000000 /dev/zero | sha256sum; python3 -c "print(sum(range(3000000)))"')) && /4499998500000/.test(plain()));
  }
  await until(/x/, 1); await sh('sleep 2'); { const o = await sh('cat sig.out'); check('signals, time-outs, vfork()', o === 'poll -1 1 alarms 1\nselect 0\nchild\nend 0', o); }
  check('timers', await until(/x/, 1) || await sh('sleep 3; cat s') === 'woke'); await sh('exec 7>&-; sleep .3'); check('a pipe', /^one\ntwo\d+\ntwo\d+\ntwo\d+$/.test(await sh('cat got')), plain());
  check('no system call failed', !/Error|Interrupted/.test(await sh('cat e.log e.err; jobs')), plain()); await sh('kill %4 %5 %6; kill %1 %2 %3; kill -9 $(jobs -p)');
  module.exports.done();
})();
