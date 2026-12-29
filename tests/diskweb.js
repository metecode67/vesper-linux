// node tests/diskweb.js PAGE.html [other page or URL]: what people do with files, timed in Chromium with a disk that is kept there: unpack 5,000 files, git,
// large files, many small fsyncs, first and second start of programs; and that the browser gets its space back.  With two pages: both, to compare.
'use strict';
const pw = require('playwright'), fs = require('fs'), os = require('os'), http = require('http'), path = require('path'); setTimeout(() => { console.log('LIMIT'); process.exit(3); }, +(process.env.T || 600) * 1000);
let bad = 0; const check = (n, ok, more = '') => { console.log(ok ? 'ok    ' : 'FAILED', n, ok ? '' : String(more).slice(0, 300)); bad += !ok; };
const MAKE = `import random, os, tarfile, io
r = random.Random(5); w = [bytes(r.choices(b'abcdefghijklmnopqrstuvwxyz_', k=r.randint(2, 9))) for i in range(4000)]; t = tarfile.open('/tmp/many.tar', 'w')
for i in range(5000):
    n = int(r.lognormvariate(8, 1.1)); b = b' '.join(r.choices(w, k=n // 6 + 1)); e = tarfile.TarInfo('many/d%d/e%d/f%d.c' % (i % 17, i % 211, i)); e.size = len(b); t.addfile(e, io.BytesIO(b))
t.close(); open('/tmp/r', 'wb').write(r.randbytes(16 << 20))
open('/tmp/fs.py', 'w').write("import os,sqlite3,time\\nf=os.open('fs',os.O_CREAT|os.O_WRONLY)\\nt=time.time()\\nfor i in range(300): os.write(f,b'x'*4096); os.fsync(f)\\nprint(round((time.time()-t)*1000))\\nd=sqlite3.connect('a.db',isolation_level=None)\\nd.execute('create table t(a,b)')\\nt=time.time()\\nfor i in range(200): d.execute('insert into t values(?,?)',(i,'x'*100))\\nprint(round((time.time()-t)*1000))\\n")`;
const cold = 'sync; echo 3 > /proc/sys/vm/drop_caches';
const steps = [
  ['tar xf, 5,000 files', cold + '; cat /tmp/many.tar > /dev/null', 'tar xf /tmp/many.tar'], ['  sync after that', '', 'sync'],
  ['git init, add, commit', '', 'cd many; git init -q .; git add .; git -c user.name=a -c user.email=a@a commit -qm a'], ['git clone', cold, 'git clone -q many copy; sync'],
  ['git status, first', cold, 'cd copy; git status'], ['git status, again', '', 'cd copy; git status'], ['cat of 5,000 files, first', cold, 'cat $(find many -name "*.c")'], ['rm -r of 15,000 files, sync', cold, 'rm -r copy many; sync'],
  ['256 MB to a file, sync', 'cat /tmp/r > /dev/null', 'for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16; do cat /tmp/r; done > big; sync'], ['  reading it', cold, 'cat big'], ['  reading it again', '', 'cat big'],
  ['300 times 4 KB and fsync, sqlite: 200 transactions', '', 'python3 /tmp/fs.py >&2'],
];
const starts = [['python3 -c 1', 'python3 -c 1'], ['git --version', 'git --version'], ['vim --version', 'vim --version'], ['qjs, lua, sqlite3', 'qjs -e 1; lua -e a=1; sqlite3 :memory: .quit'], ['java -version', 'java -version'], ['tcc', 'tcc -v'], ['find /usr', 'find /usr']];
async function run(what) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'disk-')), res = [], srv = http.createServer((q, s) => { s.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); fs.createReadStream(what).pipe(s); }); await new Promise(r => srv.listen(0, r));
  const url = /^https?:/.test(what) ? what : `http://localhost:${srv.address().port}/`, c = await pw.chromium.launchPersistentContext(dir, { viewport: { width: 1000, height: 700 } }); let p, logs;
  const open = async () => {
    p = await c.newPage(); logs = []; p.on('console', m => logs.push(m.text())); p.on('pageerror', e => console.log('page error:', e.message)); await p.goto(url); const t = Date.now(); await p.waitForFunction('document.body.dataset.ready==="1"', null, { timeout: 200000 }); return Date.now() - t;
  };
  const sh = async s => { const r = await p.evaluate(async s => { const r = await vesper.fs.call('exec', '/root', s); return new TextDecoder().decode(r.data).trim(); }, s); return r; };
  const time = async s => +(await sh(`cd /root/b 2>/dev/null; a=$(date +%s%N); ( ${s} ) > /dev/null 2>/tmp/err; echo $(( ($(date +%s%N) - a) / 1000000 ))`)), usage = () => p.evaluate(async () => { const e = await navigator.storage.estimate(); return Math.round((e.usageDetails ? e.usageDetails.indexedDB || 0 : e.usage) / 1048576); });
  const all = () => p.evaluate(() => { if (vesper.late) return vesper.late.all; }).catch(() => {});
  res.push(['the desktop, new disk', await open()]); await sh('sleep 8; mkdir -p /root/b'); await sh(`cat > /tmp/make.py <<'X'\n${MAKE}\nX\npython3 /tmp/make.py`); await sh('echo aW1wb3J0IHRpbWUsc2lnbmFsCnc9W10KZGVmIHNheSgqYSk6CiAgICBvcGVuKCcvdG1wL2JlYXQnLCd3Jykud3JpdGUoJyVkICVkJyUobWF4KHcgb3IgWzBdKSxzdW0oeCBmb3IgeCBpbiB3IGlmIHg+MjApKSk7IHcuY2xlYXIoKQpzaWduYWwuc2lnbmFsKHNpZ25hbC5TSUdVU1IxLHNheSkKbD10aW1lLnRpbWUoKQp3aGlsZSAxOgogICAgdGltZS5zbGVlcCguMDA1KTsgbj10aW1lLnRpbWUoKTsgdy5hcHBlbmQoKG4tbCkqMTAwMC01KTsgbD1uCg== | base64 -d > /tmp/beat.py; (setsid python3 /tmp/beat.py > /dev/null 2>&1 &); sleep 1'); const beat = () => sh('pkill -USR1 -f beat.py; sleep .2; cat /tmp/beat'), start = await usage();       // what a program that wants a turn every 5 ms has to wait
  for (const [n, before, s] of steps) { if (before) await sh('cd /root/b; ' + before); await beat(); const ms = await time(s), held = await beat(), e = n.startsWith('300') ? (await sh('cat /tmp/err')).split('\n') : null; if (e) res.push(['300 times 4 KB and fsync', +e[0]], ['sqlite, 200 transactions', +e[1]]); else res.push([n, ms, held]); }
  const most = await usage(); await sh('cd /root/b; rm -r *; sync'); await p.waitForTimeout(3000); const sum = await sh("mkdir -p /root/k; cd /root/k; tar xf /tmp/many.tar; cd many; find . -type f | sort | xargs md5sum | md5sum; sync"); const after = await usage(); await p.close();
  res.push(['the desktop, used disk', await open()]); await sh('sleep 6'); check('the files are there after a new start', await sh("cd /root/k/many; find . -type f | sort | xargs md5sum | md5sum") === sum); await sh(cold);
  for (const [n, s] of starts) res.push([n + ', first', await time(s)], ['  again', await time(s)]);
  check('no errors of the kernel', !(await sh('dmesg | grep -i "ext4-fs error\\|I/O error\\|BUG\\|warning" | head -5')), await sh('dmesg | tail -20'));
  await p.waitForTimeout(15000); res.push(['MB stored: at first', start], ['  with 256 MB more', most], ['  that deleted, 20 MB of files', after], ['  later', await usage()]); await c.close(); srv.close(); return res;
}
(async () => {
  const a = await run(process.argv[2] || 'vesper.html'), other = process.argv[3] || process.env.OTHER || 'https://metecode67.github.io/vesper-linux/'; let b = []; try { if (other !== 'no') b = await run(other); } catch (e) { console.log('the other page:', e.message.slice(0, 200)); }
  console.log(`${''.padEnd(44)}${'this'.padStart(8)}${other !== 'no' ? 'other'.padStart(8) : ''}`); a.forEach(([n, v, w], i) => console.log(n.padEnd(44) + String(v).padStart(8) + (b[i] ? String(b[i][1]).padStart(8) : '') + (w ? `   others waited (most, sum): ${w}; ${b[i] ? b[i][2] : ''}` : ''))); process.exit(bad ? 1 : 0);
})().catch(e => { console.log('FAILED', e.stack.slice(0, 600)); process.exit(1); });
