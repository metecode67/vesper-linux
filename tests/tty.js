// node tests/tty.js: the terminals of the machine without a page: large pastes, fast output with a slow reader, many terminals, Ctrl+O, a shell's start.
// KERNEL, ROOT, MB as in the other tests; MARK=1 prints only the timings, also with a kernel from before 3.1.
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto'), B = path.join(__dirname, '../build/'), { Machine } = require('../web/machine.js'), { Network } = require('../web/net.js');
const rom = f => { const d = fs.readFileSync(f); return { size: d.length, readonly: true, rw(w, o, b) { if (w) return false; b.set(d.subarray(o, o + b.length)); return true; } }; }, wait = ms => new Promise(r => setTimeout(r, ms));
const mod = new WebAssembly.Module(fs.readFileSync(process.env.KERNEL || B + 'vmlinux.wasm')), MARK = !!process.env.MARK, now = () => performance.now();
let bad = 0, slow = 0, m; const check = (what, ok, more = '') => { if (!MARK) console.log(ok ? 'ok    ' : 'FAILED', what, ok ? '' : String(more).slice(-600)); if (!ok) bad++; return ok; }, say = (what, v) => console.log('      ', what.padEnd(52), v);
setTimeout(() => { console.log('TIME LIMIT', JSON.stringify((ports[0].out || '').slice(-300))); process.exit(3); }, (+process.env.T || 110) * 1000);
// a page: what comes in is read at a speed (bytes per ms), and only then acknowledged
class Port {
  q = []; got = 0; queued = 0; max = 0; calls = 0; parts = [];
  get out() { if (this.parts.length > 1) this.parts = [Buffer.concat(this.parts).subarray(-300000)]; return this.parts.length ? this.parts[0].toString('latin1') : ''; }
  set out(s) { this.parts = []; }
  // what comes between two @ goes into a sum
  watch(b) { while (b.length && this.sum[0] < 2) { const i = b.indexOf(64), part = i < 0 ? b : b.subarray(0, i); if (this.sum[0]) this.sum[1].update(part); if (i < 0) return; this.sum[0]++; b = b.subarray(i + 1); } }
  add(b) { if (this.sum) this.watch(b); this.parts.push(Buffer.from(b)); if (this.parts.length > 20000) this.out; }
}
const ports = Array.from({ length: 64 }, () => new Port());
function output(port, b) {
  const p = ports[port]; p.calls++; p.queued += b.length; p.max = Math.max(p.max, p.queued); p.q.push(b);
  const take = () => { const b = p.q.shift(); p.queued -= b.length; p.got += b.length; p.add(b); if (m.consoleRead) m.consoleRead(port, b.length); };
  if (!slow) take(); else { p.at = Math.max(p.at || 0, now()) + b.length / slow; setTimeout(take, Math.max(0, p.at - now())); }
}
const plain = p => Buffer.from(ports[p].out, 'latin1').toString().replace(/\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\r/g, ''), type = (s, p = 0) => m.consoleInput(p, Buffer.from(s));
const until = async (f, ms = 20000) => { for (const e = now() + ms; now() < e; await wait(1)) if (f()) return true; return false; }; let n = 0;
const sh = async (c, ms, p = 0) => { const k = `end${++n}.`; ports[p].out = ''; type(`${c}; echo end$((${n})).\n`, p); const re = new RegExp(`(^|\\n|[^)])${k.replace('.', '\\.')}`); if (!await until(() => re.test(plain(p)), ms)) return 'NO ANSWER ' + plain(p); return plain(p).split('\n').slice(1).join('\n').replace(new RegExp(k.replace('.', '\\.') + '[^]*'), '').trim(); };
const open = p => { m.resize(p, 100, 30); ports[p].out = ''; m.ctlInput(Buffer.concat([Buffer.from('L'), Buffer.from([p])])); }, prompt = p => /❯ $/.test(plain(p)), ms = t => t.toFixed(0) + ' ms';
(async () => {
  m = new Machine({ memoryMB: +process.env.MB || 1024, disks: [rom(process.env.ROOT || B + 'root.sqfs')], console: output, flow: true, halt: () => {}, panic: s => { console.log('PANIC', s, ports[0].out.slice(-2000)); process.exit(1); }, crash: e => { console.log('CRASH', e.stack.slice(0, 2500)); process.exit(1); }, log: s => console.log('log:', s) });
  m.o.net = new Network({ toGuest: f => m.netInput(f), log: () => {} }); m.sizes[0] = [100, 30]; let t = now(); await m.boot(mod, 'console=hvc0 vesper.ram quiet', fs.readFileSync(process.env.INITRD || B + 'initrd.cpio'));
  check('starts', await until(() => prompt(0)), plain(0)); say('the first prompt, from the start of the kernel', ms(now() - t)); await wait(1500);
  const starts = []; for (let i = 0; i < 4; i++) { t = now(); open(1); if (!await until(() => prompt(1))) break; starts.push(now() - t); type('\x04', 1); await wait(400); } check('a new terminal', starts.length === 4, plain(1)); say('a new terminal, until its prompt', starts.map(ms).join(', '));
  open(1); await until(() => prompt(1)); await wait(300);
  const keys = []; for (let i = 0; i < 30; i++) { const c = 'abcdefghij'[i % 10]; ports[1].out = ''; t = now(); type(c, 1); await until(() => ports[1].out.includes(c)); keys.push(now() - t); } keys.sort((a, b) => a - b); say('a key, until it is seen: median, slowest', `${keys[15].toFixed(1)} ms, ${keys[29].toFixed(1)} ms`); type('\x15', 1);
  // a paste of 2 MB into a program that reads lines
  const text = Array.from({ length: 25000 }, (_, i) => `${i} ` + crypto.createHash('sha256').update('' + i).digest('hex').repeat(2).slice(0, 78 - String(i).length)).join('\n') + '\n', sum = s => crypto.createHash('sha256').update(s).digest('hex');
  type('stty -echo; cat > /tmp/paste; stty echo\n', 1); await wait(300); t = now(); m.consoleInput(1, Buffer.from(text)); say('  of that, what the page itself waits for', ms(now() - t)); type('\x04', 1); await sh('while ! [ -s /tmp/paste ] || pidof cat > /dev/null; do sleep .02; done', 60000); say(`a paste of ${(text.length / 1e6).toFixed(1)} MB`, ms(now() - t));
  let r = await sh('sha256sum < /tmp/paste'); check('a paste of 2 MB arrives as it is', r.startsWith(sum(text)), r + ' ' + await sh('ls -l /tmp/paste'));
  const part = text.slice(0, 200000).replace(/\n[^\n]*$/, '\n'); type('PS1="$ "; PROMPT_COMMAND=\n', 1); await wait(300); t = now();
  m.consoleInput(1, Buffer.from(`\x1b[200~cat > /tmp/part <<"E"\n${part}E\x1b[201~\n`)); await sh('while ! [ -s /tmp/part ]; do sleep .02; done', 60000); say('a paste of 0.2 MB into the shell', ms(now() - t));
  r = await sh('sha256sum < /tmp/part'); check('a paste into the shell arrives as it is', r.startsWith(sum(part)), r + ' ' + await sh('ls -l /tmp/part'));
  // output
  await sh('cp /tmp/paste /tmp/a; cat /tmp/a /tmp/a /tmp/a /tmp/a /tmp/a > /tmp/b'); const p1 = ports[1], flood = async (c, n) => { p1.got = p1.calls = p1.max = 0; type(c, 1); const t = now(); await until(() => p1.got >= n, 60000); return `${ms(now() - t)}, ${(n / 1e6 / (now() - t) * 1e3).toFixed(0)} MB/s, in ${p1.calls} pieces`; };
  say('cat of a file with 10 MB', await flood('cat /tmp/b\n', 10e6)); await wait(300); say('seq 1000000', await flood('seq 1000000\n', 7888896)); await wait(300);
  // a page that draws 5 MB per second: how much waits there, and how soon is Ctrl+C obeyed?
  slow = 5000; p1.max = 0; type('yes 0123456789012345678901234567890123456789\n', 1); await wait(1000); const before = p1.got; await wait(1500); const waits = p1.max, more = p1.got - before; ports[1].out = ''; t = now(); type('\x03', 1); await until(() => /\$ $/.test(plain(1)), 60000); const took = now() - t; slow = 0;
  say('yes, on a slow page: waiting there, Ctrl+C works after', `${(waits / 1e6).toFixed(1)} MB, ${ms(took)}`); check('the program waits for the page', waits < 2e6 && took < 1000, `${waits} ${took}`); check('and goes on when the page has drawn', MARK || more > 1e6, more);
  if (!MARK) {
    slow = 5000; r = await sh('stty size; head -c 3000000 /dev/zero | tr "\\0" x | fold -w 90 | tee /tmp/c | cat; sha256sum < /tmp/c', 20000, 1); slow = 0; await until(() => !p1.queued, 5000); check('nothing is lost on the way', plain(1).includes('x'.repeat(90)) && p1.queued === 0, r.slice(-200));
    for (let p = 2; p < 20; p++) { open(p); if (!await until(() => prompt(p), 5000)) { check(`terminal ${p}`, false, plain(p)); break; } } check('twenty terminals at the same time', prompt(19), plain(19)); check('each has its size', await sh('stty size; tty', 5000, 19) === '30 100\n/dev/hvc19', plain(19));
    m.resize(19, 133, 41); await wait(100); check('a new size', await sh('stty size', 5000, 19) === '41 133', plain(19));
    await sh('stty raw -echo; dd bs=1 count=3 2>/dev/null | od -An -tx1; stty sane', 100); ports[0].out = ''; type('\x0fo\x0f'); check('Ctrl+O reaches the program, also in the first terminal', await until(() => /0f 6f 0f/.test(plain(0)), 3000), plain(0)); await wait(200);
    // the program in front in a shell, and one that has a terminal of its own, are told that their window is gone
    const hup = 'trap "echo hung up >> /tmp/hup; exit" HUP; while :; do sleep .05; done'; type(`sh -c '${hup}'\n`, 19); ports[21].out = ''; m.ctlInput(Buffer.concat([Buffer.from('R'), Buffer.from([21]), Buffer.from(`echo on; ${hup}`)])); await until(() => /on/.test(plain(21)));
    await wait(300); for (const p of [19, 21]) m.ctlInput(Buffer.from([72, p])); check('a window that is closed hangs up', await sh('for i in 1 2 3 4 5 6 7 8 9; do sleep .1; done; cat /tmp/hup') === 'hung up\nhung up', plain(0));
    // Ctrl+S and Ctrl+Q; a new size while output runs; keys while output runs
    slow = 20000; type('yes\n', 1); await wait(300); const go = async (c, more) => { type(c, 1); await wait(100); const n = p1.got; await wait(300); check(`${more ? 'the output goes on after' : 'the output stops at'} ${{ '\x13': 'Ctrl+S', '\x11': 'Ctrl+Q', x: 'any key' }[c]}`, more ? p1.got > n + 1e5 : p1.got === n, p1.got - n); }; await go('\x13'); await go('\x11', true); await go('\x13'); await go('x', true);
    m.resize(1, 91, 27); type('\x13', 1); await wait(50); type('\x03', 1); check('Ctrl+C after Ctrl+S', await until(() => /\$ $/.test(plain(1)), 5000), plain(1)); check('a new size while output runs', await sh('stty size', 5000, 1) === '27 91', plain(1));
    slow = 0; type('(seq 300000; echo done) & cat > /tmp/typed\n', 1); for (let i = 0; i < 200; i++) { type(i % 20 === 19 ? '\n' : 'abcdefghij'[i % 10], 1); await wait(1); } await until(() => /done/.test(plain(1))); type('\x04', 1); check('keys while output runs', (await sh('tr -d "\\n" < /tmp/typed; wc -l < /tmp/typed', 5000, 1)).includes(Array.from({ length: 200 }, (_, i) => i % 20 === 19 ? '' : 'abcdefghij'[i % 10]).join('') + '10'), plain(1));
    // every byte once and in order, to a page that draws slowly, from two programs at once
    slow = 8000; [2, 3].forEach(p => { ports[p].sum = [0, crypto.createHash('sha256')]; type(`${p === 3 ? 'stty -opost; ' : ''}printf '\\100'; cat /tmp/b; printf '\\100'; stty sane\n`, p); });
    const whole = [2, 3].map(p => sum((p === 3 ? text : text.replace(/\n/g, '\r\n')).repeat(5))); await until(() => [2, 3].every(p => ports[p].sum[0] === 2), 30000); slow = 0;
    check('every byte once and in order, on two slow pages', [2, 3].every((p, i) => ports[p].sum[0] === 2 && ports[p].sum[1].digest('hex') === whole[i]) && ports[2].max < 6e5, [2, 3].map(p => [ports[p].sum[0], ports[p].max]));
    // programs that fill the screen
    m.resize(4, 100, 30); for (const [c, see, keys] of [['less /tmp/b', /0 [0-9a-f]{76}/, 'Gq'], ['vi /tmp/part', /- \/tmp\/part/, 'G:q\r'], ['htop', /Load average/, 'q'], ['tmux -f /dev/null', /\[0\] 0:/, 'exit\r'], ['nano /tmp/part', /GNU nano/, '\x18']]) {
      await until(() => prompt(4)); ports[4].out = ''; type(c + '\n', 4); const up = await until(() => see.test(plain(4)), 8000); await wait(300); for (const k of keys.match(/exit\r|:q\r|[^]/g)) { type(k, 4); await wait(400); } check(`${c.split(' ')[0]} and back`, up && await until(() => prompt(4), 5000), plain(4)); }
    check('nothing in the log of the kernel', !/WARN|BUG|Call|stack/i.test(await sh('dmesg | grep -i "warn\\|bug\\|stall" | head -5')), plain(0));
  }
  console.log(MARK ? '' : bad ? `${bad} FAILED` : 'all good'); process.exit(bad && !MARK ? 1 : 0);
})();
