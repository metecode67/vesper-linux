// node tests/plug.js [SEED]: pulls the plug.  Programs write and read a disk whose store is slow, small caches in between, and at random moments this keeps
//  - what is stored, as if the tab had been closed right then: a second machine repairs that with e2fsck, which may find nothing wrong but an open journal,
//    and every file has to be there that was written, fsynced and reported as done before that moment;
//  - the running machine with a copy of its disk, as Save does: it has to go on in a new one, with requests of the disk under way when it was asked.
// KERNEL, ROOT, MB, T, V as in the other tests.
'use strict';
globalThis.BLOCK = 65536; const fs = require('fs'), path = require('path'), crypto = require('crypto'), B = path.join(__dirname, '../build/'), { Machine } = require('../web/machine.js'), { RomDisk, KeptDisk } = require('../web/disk.js'), { Network } = require('../web/net.js');
let seed = +process.argv[2] || 1; const rnd = n => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) % n; };
const wait = ms => new Promise(r => setTimeout(r, ms)), t0 = performance.now(), mod = new WebAssembly.Module(fs.readFileSync(process.env.KERNEL || B + 'vmlinux.wasm')), memoryMB = +process.env.MB || 512, MOMENTS = 9;      // every third one a machine saved, else a plug
let bad = 0, now = null; const check = (what, ok, more = '') => { console.log(ok ? 'ok  ' : 'FAIL', ((performance.now() - t0) / 1000).toFixed(1).padStart(5), what, ok ? '' : String(more).slice(0, 600)); if (!ok) bad++; return ok; };
setTimeout(() => { console.log('TIME LIMIT', now && now.plain().slice(-1200)); process.exit(3); }, (+process.env.T || 110) * 1000);
class Store {                          // as BlockStore, and as slow as a browser on a bad day
  constructor(m = new Map()) { this.m = m; this.opened = 0; }
  async open() { this.opened ||= 1; } close() {} async count() { return this.m.size; } async keys() { return [...this.m.keys()]; }
  async range(a, b) { const l = []; await wait(1 + rnd(8)); for (let i = a; i <= b; i++) if (this.m.has(i)) l.push([i, this.m.get(i).slice()]); return l; }
  async putAll(ids, get) { const l = []; for (const i of ids) { const d = get(i); l.push([i, d && d.slice()]); if (l.length % 16 === 0) await wait(rnd(3)); } await wait(2 + rnd(30)); for (const [i, d] of l) if (d) this.m.set(i, d); else this.m.delete(i); }
}
const rootfs = fs.readFileSync(process.env.ROOT || B + 'root.sqfs'), rom = () => new RomDisk({ size: rootfs.length, read: async i => { await wait(rnd(4)); return rootfs.subarray(i * RomDisk.STEP, (i + 1) * RomDisk.STEP); } });
const img = fs.openSync(B + 'disk.img'), size = fs.fstatSync(img).size, first = new Map();
{ const b = Buffer.alloc(BLOCK), z = Buffer.alloc(BLOCK); for (let i = 0; i * BLOCK < size; i++) { if (i > 2000 && i % 2048 > 40) continue; fs.readSync(img, b, 0, BLOCK, i * BLOCK); if (!b.equals(z)) first.set(i, new Uint8Array(b)); } }
class Tab {                            // a machine with its disks and a terminal
  constructor(kept, more = []) {
    this.out = ''; this.n = 0; this.kept = kept; for (const d of [kept, ...more]) d.onstored = () => { if (this.m) this.m.diskStored(); }; const m = this.m = new Machine({ memoryMB, disks: [rom(), kept, ...more], console: (p, b) => { if (process.env.V) process.stdout.write(b); this.out += Buffer.from(b).toString('latin1'); }, halt: () => {},
      panic: s => { console.log('PANIC', s, this.plain().slice(-3000)); process.exit(1); }, crash: e => { console.log('CRASH', e.stack.slice(0, 2500)); process.exit(1); }, log: s => console.log('log:', s), save: (img, why) => this.saved(img, why) });
    m.o.net = new Network({ toGuest: f => m.netInput(f), log: () => {} }); m.sizes[0] = [150, 30]; now = this;
    // Node lets messages go before timers for as long as there are any, browsers take turns
    m.chan = { port2: { postMessage() { setImmediate(() => { const y = m.yields; m.yields = []; for (const f of y) f(); }); } } };
  }
  async start() { await this.m.boot(mod, 'console=hvc0 quiet', fs.readFileSync(B + 'initrd.cpio')); if (!await this.until(/❯ $/)) throw new Error('no prompt: ' + this.plain().slice(-600)); await this.sh('PS1="$ "'); return this; }
  plain() { return Buffer.from(this.out, 'latin1').toString().replace(/\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\r/g, ''); }
  async until(re, ms = 60000) { for (const e = performance.now() + ms; performance.now() < e; await wait(5)) if (re.test(this.plain())) return true; return false; }
  async sh(c, ms) { const n = ++this.n, re = new RegExp(`beg${n}\\.\\n([^]*?)end${n}\\.\\s`); this.out = ''; this.m.consoleInput(0, Buffer.from(`echo beg$((${n})).; ${c}; echo end$((${n})).\n`)); if (!await this.until(re, ms)) throw new Error('no answer to ' + c.slice(0, 80) + ': ' + this.plain().slice(-500)); return re.exec(this.plain())[1].trim(); }
  // -> the machine and its disk, as saveState() of web/worker.js takes them; the machine waits for that
  save() { return new Promise((ok, no) => { this.saved = async (img, why) => { if (!img) return no(new Error(why)); const parts = [...img.data()].map(p => p.slice()), state = JSON.parse(JSON.stringify(img.state)); await this.kept.freeze(); const m = new Map(this.kept.store.m); for (const [i, b] of this.kept.unstored()) if (b) m.set(i, b); else m.delete(i); this.kept.settle(); ok({ state, parts, m }); }; this.m.ctlInput(Buffer.from('Z')); }); }
}
const disk = async m => { const d = new KeptDisk({ size, store: new Store(m), tell: x => { if (x.t === 'gone' || x.ok === false) { console.log('FAIL disk', JSON.stringify(x)); process.exit(1); } } }); await d.open(); return d; };
const WRITE = `import os,sys,random,hashlib
me=sys.argv[1]; r=random.Random(me); os.makedirs(me,exist_ok=True); d=os.open(me,os.O_RDONLY); log=open(me+'.log','w'); n=0
while True:
    n+=1; name='%s/f%d'%(me,n%40); b=r.randbytes(r.choice([10,3000,5000,70000,400000])); f=os.open(name+'.new',os.O_CREAT|os.O_WRONLY|os.O_TRUNC); os.write(f,b); os.fsync(f); os.close(f)
    os.rename(name+'.new',name); os.fsync(d); log.write('done %s %s\\n'%(name,hashlib.md5(b).hexdigest())); log.flush(); os.write(9,b'done %s %d %s.\\n'%(name.encode(),n,hashlib.md5(b).hexdigest().encode()))
`, FILL = `import os,random
r=random.Random(9); n=0
while True:
    n+=1; open('fill/%d'%(n%60),'wb').write(r.randbytes(r.randint(1,900000)))
    if n%7==0: os.remove('fill/%d'%(n%60))
    if n%50==0: open('/proc/sys/vm/drop_caches','w').write('3')
`, READ = `import glob,time
while True:
    n=0
    for f in glob.glob('/usr/lib/python3*/**/*.py',recursive=True)[::9]+glob.glob('fill/*'):
        try: n+=len(open(f,'rb').read())
        except OSError: pass
    open('read','w').write(str(n)); time.sleep(.01)
`;
(async () => {
  KeptDisk.CACHE = 300; KeptDisk.MOST = 64; const kept = await disk(new Map(first)); let a = await new Tab(kept).start(); const b64 = s => Buffer.from(s).toString('base64');
  await a.sh(`mkdir -p /root/p/fill; cd /root/p; ${Object.entries({ WRITE, FILL, READ }).map(([n, s]) => `echo ${b64(s)} | base64 -d > ${n}`).join('; ')}`);
  const done = new Map(), reports = new Map(), plugs = []; await a.sh('exec 9>/dev/hvc0; python3 WRITE a & python3 WRITE b & python3 FILL & python3 READ & sleep 1'); a.out = '';
  // what the programs reported so far: file -> [which time, checksum]
  const look = t => { const l = t.plain().split('\n'); t.out = Buffer.from(l.pop()).toString('latin1'); for (const x of l) { const g = /done (\S+) (\d+) (\w{32})\./.exec(x); if (g) { done.set(g[1], [+g[2], g[3]]); reports.set(g[1] + g[3], +g[2]); } } return done.size; };
  // the files in dir that are older than what was reported, or are not what a program wrote.  Newer is fine; `loose`: that many were written without a report
  const wrong = async (t, dir, d, loose = 0) => { const have = new Map((await t.sh(`cd ${dir}; md5sum a/f* b/f*`)).split('\n').map(l => l.split(/\s+/).reverse())); return [...d].filter(([f, [n]]) => { const at = reports.get(f + have.get(f)); return at === undefined ? !have.has(f) || --loose < 0 : at < n; }).map(([f]) => f); };
  for (let i = 0; i < 1500 && look(a) < 6; i++) await wait(20);          // Python has started
  let s = 0; const under = [];
  for (let k = 0; k < MOMENTS; k++) {
    await wait(700 + rnd(900)); look(a);
    if (k % 3 !== 2) { plugs.push({ m: new Map(a.kept.store.m), done: new Map(done) }); continue; }
    under.push(a.kept.coming.size + a.kept.waiting.length + a.kept.dirty.size); let c; try { c = await a.save(); } catch (e) { check(`save ${++s}`, false, e.message); continue; }
    look(a); const old = a; old.m.halted = true; a = new Tab(await disk(c.m)); a.out = old.out; await a.m.load(mod, c.state, c.parts); old.m.memory = null; a.m.resume(c.state); a.m.ctlInput(Buffer.from('Y'));
    const had = done.size && [...done.values()].reduce((x, y) => Math.max(x, y[0]), 0); for (let i = 0; i < 400 && !(look(a), [...done.values()].some(y => y[0] > had + 3)); i++) await wait(20);
    check(`saved while files were written, and the programs go on in a new machine, ${++s}`, [...done.values()].some(y => y[0] > had + 3), a.plain().slice(-400));
  }
  a.out = ''; a.m.consoleInput(0, Buffer.from('kill %1 %2 %3 %4; wait; stty -echo\n')); await wait(1500); a.out = '';
  const errors = t => t.sh('dmesg | grep -i "ext4-fs error\\|ext4-fs warning\\|I/O error\\|BUG\\|jbd2.*error\\|blocked for" | head -5'); let e = await errors(a); check(`${done.size} files written again and again, and no errors of the kernel`, !e && done.size > 20, e); await a.sh('sync; echo 3 > /proc/sys/vm/drop_caches');
  check('they are right after the caches are dropped', !(e = await wrong(a, '/root/p', done, 2)).length, e.join(' ')); check('something waited when it was saved', under.some(x => x > 0), under);
  a.m.halted = true; a.m.memory = null;
  const v = await new Tab(await disk(new Map(first)), await Promise.all(plugs.map(p => disk(p.m)))).start();
  for (const [i, p] of plugs.entries()) {
    // files that were being shortened or deleted at that moment ("orphaned") are noted by ext4 for this case, and dealt with along with the journal
    const d = '/dev/vd' + 'cdefgh'[i], r = await v.sh(`e2fsck -fp ${d}; echo "code $?"; e2fsck -fn ${d} > /tmp/c 2>&1; echo "again $?"; grep -v "^Pass\\|^e2fsck\\|files (" /tmp/c`);
    check(`plug ${i + 1}: the file system is whole`, /code [01]\b/.test(r) && /again 0/.test(r) && !/WARNING|Inode|Free|wrong|UNEXPECTED/i.test(r.replace(/files \(.*\n/, '').replace(/(Truncating|Clearing) orphaned inode .*\n/g, '')), r);
    await v.sh(`mkdir -p /mnt/${i}; mount -r ${d} /mnt/${i}`); const root = await v.sh(`ls -d /mnt/${i}/root/p /mnt/${i}/*/root/p 2>/dev/null | head -1`);
    check(`plug ${i + 1}: all ${p.done.size} files are there that were reported as written`, p.done.size > 5 && !(e = await wrong(v, root, p.done)).length, e.join(' ') + ' in ' + root);
  }
  console.log(bad ? `${bad} FAILED` : 'all good'); process.exit(bad ? 1 : 0);
})().catch(e => { console.log('FAIL', e.stack.slice(0, 900)); process.exit(1); });
