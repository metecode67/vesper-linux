// node --expose-gc tests/scene.js [pairs] [vmlinux.wasm]
// Run a native checksum reference, then boot the same static x86 program as
// /init under each JIT profile. Requires Linux x86-64, GCC and Python 3.
'use strict';
const { execFileSync } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict');
const { Machine } = require('../web/machine');
const root = path.join(__dirname, '..');
const kernel = new WebAssembly.Module(fs.readFileSync(process.argv[3] || path.join(root, 'build/vmlinux.wasm')));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vesper-scene-'));
const bin = path.join(dir, 'scene'), archive = path.join(dir, 'scene.cpio');
let initrd, checksum;
try {
  execFileSync('gcc', ['-static','-O2','-msse4.2','-ffp-contract=off',path.join(__dirname,'guest/scene.c'),'-o',bin]);
  checksum = execFileSync(bin, { encoding: 'utf8' }).split(' ')[1];
  execFileSync('python3', [path.join(root,'tools/mkcpio.py'), archive, bin + '=init']);
  initrd = fs.readFileSync(archive);
} finally { fs.rmSync(dir, { recursive: true, force: true }); }

const pct = (a, p) => [...a].sort((x,y) => x-y)[Math.ceil(a.length*p)-1];
const total = a => a.reduce((x,y) => x+y,0) / 1000;
async function run(cmdline) {
  let out = '', timer;
  const m = new Machine({ memoryMB: 4096, startMB: 512, simd: !process.env.NOSIMD,
    console(port, b) { out += Buffer.from(b).toString(); } });
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error('Guest timed out\n' + out.slice(-500))), 30000);
      Object.assign(m.o, { halt: resolve, panic: reject, crash: reject, jitError: (_, e) => reject(e) });
      m.boot(kernel, 'console=hvc0 quiet ' + cmdline, initrd).catch(reject);
    });
    const match = out.match(/scene (\d+) (\d+) ([\d ]+)/);
    assert.ok(match, out.slice(-500));
    assert.equal(match[1], checksum);
    const a = match[3].trim().split(/ +/).map(Number);
    assert.equal(a.length, 120);
    return { first20ms: total(a.slice(0,20)), totalMs: total(a), medianMs: pct(a,.5)/1000,
      p95Ms: pct(a,.95)/1000, syscallMs: +match[2]/1000, regions: m.stats.jit, bytes: m.stats.jitBytes };
  } finally { clearTimeout(timer); m.chan.port1.close(); m.chan.port2.close(); }
}
(async () => {
  const profiles = (process.env.JIT || 'jit=6000,301,800 jit=3000,100,1600').split(' ').concat('');
  const rows = Object.fromEntries(profiles.map(p => [p, []])), pairs = Number(process.argv[2] || 7);
  assert.ok(Number.isInteger(pairs) && pairs > 0);
  await run(profiles[0]); // warm kernel code before timing
  for (let i = 0; i < pairs; i++) {
    for (const p of profiles) { global.gc?.(); rows[p].push(await run(p)); }
    profiles.reverse();
  }
  console.log(pairs, 'pairs, 120 CPU frames each, native checksum', checksum);
  for (const [p, samples] of Object.entries(rows)) {
    console.log(p || 'default', Object.fromEntries(Object.keys(samples[0]).map(k => [k,pct(samples.map(v=>v[k]),.5)])));
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
