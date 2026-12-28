// node tests/diskperf.js [NAME...]: what people do with files, timed in Node with a disk that is kept: how long it takes, what crosses between the kernel and
// the page, and what is stored.  The store is one in memory that takes about as long as a browser's (PUT, COMMIT: ms per block and per transaction).
// IMAGE: ms until a piece of the image is there, as over a network.  BEAT=1: how long a program that wants a turn every 5 ms had to wait at most, and in all.
// MB, ROOT, KERNEL as in tests/state.js; D=DIR: files for the machine, at /mnt (tests/diskperf.py makes them); WEB: the web/ of another version.
'use strict';
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process'), B = path.join(__dirname, '../build/'), W = path.resolve(process.env.WEB || path.join(__dirname, '../web'));
globalThis.BLOCK = 65536; const { Machine } = require(W + '/machine.js'), { RomDisk, KeptDisk } = require(W + '/disk.js'), { Network } = require(W + '/net.js');
const wait = ms => new Promise(r => setTimeout(r, ms)), D = process.env.D || B + 'bench/d', PUT = +(process.env.PUT || .12), COMMIT = +(process.env.COMMIT || 2), IMAGE = +(process.env.IMAGE || 0);
class Store {                          // as BlockStore
  constructor() { this.m = new Map(); this.opened = 0; this.n = { tx: 0, put: 0, del: 0, get: 0, got: 0 }; }
  async open() { this.opened ||= 1; } close() {} async count() { return this.m.size; } async keys() { return [...this.m.keys()]; }
  async range(a, b) { this.n.get++; const l = []; for (let i = a; i <= b; i++) if (this.m.has(i)) l.push([i, this.m.get(i).slice()]); this.n.got += l.length; await wait(COMMIT / 4 + l.length * PUT); return l; }
  put(l) { return this.putAll(l); }
  async putAll(l, get) { const now = []; if (get) for (const i of l) { const d = get(i); now.push([i, d && d.slice()]); if (!(now.length % 48)) await wait(0); } else for (const [i, d] of l) now.push([i, d && d.slice()]); await wait(COMMIT + l.length * PUT); this.n.tx++; for (const [i, d] of now) if (d) { this.m.set(i, d); this.n.put++; } else { this.m.delete(i); this.n.del++; } }
}
const sq = path.join(B, 'bench/d.sqfs'); if (!fs.existsSync(sq) || fs.statSync(sq).mtimeMs < fs.statSync(D).mtimeMs) execFileSync(path.join(__dirname, '../tools/hostrun'), ['mksquashfs', D, sq, '-comp', 'zstd', '-Xcompression-level', '1', '-noappend', '-quiet', '-no-progress'], { stdio: 'ignore' });
const file = f => { const d = fs.readFileSync(f); return new RomDisk({ size: d.length, read: async i => { if (IMAGE) await wait(IMAGE); return d.subarray(i * RomDisk.STEP, (i + 1) * RomDisk.STEP); } }); };
const store = new Store(), img = fs.openSync(B + 'disk.img'), size = fs.fstatSync(img).size;
{ const b = Buffer.alloc(BLOCK), z = Buffer.alloc(BLOCK); for (let i = 0; i * BLOCK < size && i < 2000; i++) { fs.readSync(img, b, 0, BLOCK, i * BLOCK); if (!b.equals(z)) store.m.set(i, new Uint8Array(b)); }
  for (let i = 2000; i * BLOCK < size; i++) { if (i % 2048 > 40) continue; fs.readSync(img, b, 0, BLOCK, i * BLOCK); if (!b.equals(z)) store.m.set(i, new Uint8Array(b)); } }
let m, out = ''; const kept = new KeptDisk({ size, store, tell: x => console.log('disk:', JSON.stringify(x)), stored: () => m && m.diskStored() });
const disks = [file(process.env.ROOT || B + 'root.sqfs'), kept, file(sq)], io = disks.map(() => ({ r: 0, rb: 0, w: 0, wb: 0, ms: 0, waits: 0 }));
disks.forEach((d, i) => { const f = d.rw.bind(d), c = io[i]; d.rw = (wr, off, b) => { const t = performance.now(), r = f(wr, off, b); c.ms += performance.now() - t; c[wr ? 'w' : 'r']++; c[wr ? 'wb' : 'rb'] += b.length; if (r !== true) c.waits++; return r; }; });
const plain = () => Buffer.from(out, 'latin1').toString().replace(/\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\r/g, ''), until = async (re, ms) => { for (const e = performance.now() + ms; performance.now() < e; await wait(2)) if (re.test(plain())) return true; return false; };
let n = 0; const sh = async (c, ms = 100000) => { const e = `end${++n}.`; out = ''; m.consoleInput(0, Buffer.from(`${c}; echo end$((${n})).\n`)); if (!await until(new RegExp(`\\n?end${n}\\.\\s`), ms)) { console.log('NO ANSWER', c, plain().slice(-800)); process.exit(3); } return plain().split('\n').slice(1).join('\n').replace(new RegExp(e.replace('.', '\\.') + '[^]*'), '').trim(); };
const cold = 'sync; echo 3 > /proc/sys/vm/drop_caches', c1 = 'cd /root/b';
const tests = {
  start: ['python3 -c 1, first', cold, 'python3 -c 1'], again: ['python3 -c 1, again', '', 'python3 -c 1'],
  startgit: ['git --version; vim --version, first', cold, 'git --version >/dev/null; vim --version > /dev/null'],
  tar: ['tar xf, 5,000 files', cold + '; cat /mnt/many.tar > /dev/null', 'tar xf /mnt/many.tar'], sync1: ['sync after that', '', 'sync'],
  targz: ['tar xzf, 5,000 files, and sync', 'rm -rf many; cat /mnt/many.tar.gz > /dev/null; sync', 'tar xzf /mnt/many.tar.gz; sync'],
  gitinit: ['git init, add, commit', '', 'cd many; git init -q . 2>/dev/null; git add .; git -c user.name=a -c user.email=a@a commit -qm a; cd ..'],
  clone: ['git clone', cold, 'git clone -q many copy'], status: ['git status, first', cold, 'cd copy; git status > /dev/null; cd ..'], status2: ['git status, again', '', 'cd copy; git status > /dev/null; cd ..'],
  readall: ['cat of 5,000 files, first', cold, 'cat $(find many -name "*.c") | wc -c'], rm: ['rm -r of 15,000 files, sync', cold, 'rm -r copy many; sync'],
  pip: ['pip install a wheel of 1,200 files', cold, 'pip install -q --no-index --no-deps --root-user-action=ignore /mnt/bigpkg-1.0-py3-none-any.whl 2>/dev/null; sync'],
  ddw: ['dd 256 MB to a file, sync', cold, 'dd if=/mnt/many.tar bs=1M of=/dev/null 2>/dev/null; dd if=/dev/urandom of=/tmp/r bs=1M count=16 2>/dev/null; for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16; do cat /tmp/r; done > big; sync'], ddr: ['reading it', cold, 'cat big > /dev/null'], ddr2: ['reading it again', '', 'cat big > /dev/null'],
  rmbig: ['rm of it, sync', '', 'rm big; sync'],
  fsync: ['300 times: 4 KB, fsync', '', 'python3 -c "import os,time\nf=os.open(\'fs\',os.O_CREAT|os.O_WRONLY)\nt=time.time()\nfor i in range(300): os.write(f,b\'x\'*4096); os.fsync(f)\nprint(round((time.time()-t)*1000),\'ms\')"'],
  sqlite: ['sqlite, 200 transactions', '', 'python3 -c "import sqlite3,time\nd=sqlite3.connect(\'a.db\',isolation_level=None)\nd.execute(\'create table t(a,b)\')\nt=time.time()\nfor i in range(200): d.execute(\'insert into t values(?,?)\',(i,\'x\'*100))\nprint(round((time.time()-t)*1000),\'ms\')"'],
  apt: ['200 times: write, fsync, rename', '', 'python3 -c "import os,time\nt=time.time()\nfor i in range(200):\n f=os.open(\'n\',os.O_CREAT|os.O_WRONLY|os.O_TRUNC); os.write(f,b\'x\'*3000); os.fsync(f); os.close(f); os.rename(\'n\',\'s%d\'%(i%20))\nprint(round((time.time()-t)*1000),\'ms\')"'],
  find: ['find /, first', cold, 'find / -xdev | wc -l'], find2: ['find /, again', '', 'find / -xdev | wc -l'],
  grep: ['grep -r over Python\'s library, first', cold, 'grep -r abstractmethod /usr/lib/python3.14 | wc -l'], grep2: ['grep -r, again', '', 'grep -r abstractmethod /usr/lib/python3.14 | wc -l'],
  readbin: ['cat /usr/bin/* /usr/lib/*.so*, first', cold, 'cat /usr/bin/* /usr/lib/*.so* 2>/dev/null | wc -c'],
};
setTimeout(() => { console.log('TIME LIMIT'); console.log(plain().slice(-1500)); process.exit(3); }, (+process.env.T || 300) * 1000);
// Node lets messages go before timers for as long as there are any, browsers take turns; so the machine yields through setImmediate() here.
(async () => {
  await kept.open(); m = new Machine({ memoryMB: +process.env.MB || 1024, startMB: +process.env.START || 0, disks, console: (p, b) => { if (process.env.V) process.stdout.write(b); out += Buffer.from(b).toString('latin1'); }, halt: () => {}, panic: s => { console.log('PANIC', s, plain().slice(-3000)); process.exit(1); }, crash: e => { console.log('CRASH', e.stack.slice(0, 2500)); process.exit(1); }, log: s => console.log('log:', s) });
  m.o.net = new Network({ toGuest: f => m.netInput(f), log: () => {} }); m.sizes[0] = [200, 30]; m.chan = { port2: { postMessage() { setImmediate(() => { const y = m.yields; m.yields = []; for (const f of y) f(); }); } } }; const t0 = performance.now(); await m.boot(new WebAssembly.Module(fs.readFileSync(process.env.KERNEL || B + 'vmlinux.wasm')), 'console=hvc0 quiet', fs.readFileSync(B + 'initrd.cpio'));
  if (!await until(/❯ $/, 60000)) { console.log('no prompt', plain()); process.exit(1); } console.log(`prompt after ${(performance.now() - t0).toFixed(0)} ms`);
  await sh('echo aW1wb3J0IHRpbWUsc2lnbmFsCnc9W10KZGVmIHNheSgqYSk6CiAgICBvcGVuKCcvdG1wL2JlYXQnLCd3Jykud3JpdGUoJyVkICVkJyUobWF4KHcgb3IgWzBdKSxzdW0oeCBmb3IgeCBpbiB3IGlmIHg+MjApKSk7IHcuY2xlYXIoKQpzaWduYWwuc2lnbmFsKHNpZ25hbC5TSUdVU1IxLHNheSkKbD10aW1lLnRpbWUoKQp3aGlsZSAxOgogICAgdGltZS5zbGVlcCguMDA1KTsgbj10aW1lLnRpbWUoKTsgdy5hcHBlbmQoKG4tbCkqMTAwMC01KTsgbD1uCg== | base64 -d > /tmp/beat.py');
  if (process.env.BEAT) await sh('python3 /tmp/beat.py & sleep 1');
  await sh('PS1="$ "; mount -r /dev/vdc /mnt; mkdir -p /root/b; cd /root/b'); if (process.env.PRE) await sh(process.env.PRE); const names = process.argv.slice(2); console.log(`${''.padEnd(38)} ${'ms'.padStart(7)}  image: requests, MB, ms   disk: read, MB; written, MB; ms, waits   stored: times, blocks, deleted; fetched, blocks`);
  for (const k of names.length ? names : Object.keys(tests)) {
    const [what, before, run] = tests[k]; if (before) await sh(before); await sh('cd /root/b'); io.forEach(c => { for (const k in c) c[k] = 0; }); for (const k in store.n) store.n[k] = 0; if (k === process.env.PROF) await prof(true);
    const beat = process.env.BEAT && (() => sh('pkill -USR1 -f beat.py; sleep .1; cat /tmp/beat')); if (beat) await beat(); const t = performance.now(), r = await sh(run), ms = performance.now() - t; if (k === process.env.PROF) await prof(false); const [a, b] = io, mb = x => (x / 1048576).toFixed(1);
    console.log(what.padEnd(38), ms.toFixed(0).padStart(7), `  ${a.r}, ${mb(a.rb)}, ${a.ms.toFixed(0)}`.padEnd(26), `${b.r}, ${mb(b.rb)}; ${b.w}, ${mb(b.wb)}; ${b.ms.toFixed(0)}, ${b.waits}`.padEnd(38), `${store.n.tx}, ${store.n.put}, ${store.n.del}; ${store.n.get}, ${store.n.got}`, r.replace(/\n/g, ' | ').slice(0, 60), beat ? 'others waited (most, sum): ' + await beat() : '');
  }
  await sh('sync'); console.log(`cached by the page: ${(kept.cache.size / 16).toFixed(0)} MB, stored: ${(store.m.size / 16).toFixed(0)} MB`); console.log(await sh('df -m / | tail -1; free -m | head -2 | tail -1; dmesg | grep -i "error\\|warn\\|bug" | tail -5')); process.exit(0);
})();
let ses = null; const prof = on => new Promise(r => { if (on) { ses = new (require('inspector').Session)(); ses.connect(); ses.post('Profiler.enable', () => ses.post('Profiler.setSamplingInterval', { interval: 200 }, () => ses.post('Profiler.start', r))); } else ses.post('Profiler.stop', (e, { profile: p }) => {
  const self = new Map(), by = new Map(p.nodes.map(n => [n.id, n])); let all = 0; p.samples.forEach((s, i) => { const c = by.get(s).callFrame, k = c.functionName || c.url.slice(-30), d = p.timeDeltas[i]; self.set(k, (self.get(k) || 0) + d); all += d; });
  console.log('   ' + [...self].sort((a, b) => b[1] - a[1]).slice(0, +process.env.TOP || 45).map(([k, v]) => `${k} ${(v / all * 100).toFixed(1)}%`).join(', ')); r(); }); });
