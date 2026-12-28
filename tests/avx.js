// node tests/avx.js: programs for x86-64-v3 (AVX, AVX2, FMA, BMI) in a machine without a browser: they compute what they do on this processor,
// their registers survive signals, switches and a saved machine, and only "v3" shows AVX. T=seconds, KERNEL, ROOT as in tests/state.js.
const fs = require('fs'), path = require('path'), { execFileSync, spawnSync } = require('child_process');
if (require.main === module) {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'avx-')), prog = path.join(dir, 'avx');
  execFileSync(path.join(__dirname, '../tools/mcc'), ['-O3', '-march=x86-64-v3', '-static', path.join(__dirname, 'guest/avx.c'), '-o', prog, '-lm']);
  const real = /\bavx2\b/.test(fs.readFileSync('/proc/cpuinfo', 'latin1')) ? spawnSync(prog, { encoding: 'latin1' }).stdout : '';
  if (real) fs.writeFileSync(path.join(dir, 'want'), real); else console.log('     this processor has no AVX2: nothing to compare the numbers with');
  const r = spawnSync(process.execPath, [...process.execArgv, path.join(__dirname, 'state.js'), ...process.argv.slice(2)], { stdio: 'inherit', env: { T: 100, ...process.env, USE: __filename, FILES: prog + (real ? ':' + path.join(dir, 'want') : '') } });
  fs.rmSync(dir, { recursive: true }); process.exit(r.status ?? 1);
}
const s = module.parent.exports, { check, sh } = s;
(async () => {
  check('starts', await s.until(/❯ $/)); await sh('PS1="$ "; cd /tmp; mount -r /dev/vdb /mnt; cp /mnt/avx .; chmod +x avx');
  let o = await sh('v3 ./avx > v3.out; echo code $?; grep wrong v3.out', 60000); check('a program for x86-64-v3 runs', o === 'code 0', o);
  if (/want/.test(await sh('ls /mnt'))) { o = await sh('diff v3.out /mnt/want && echo same'); check('and prints what it prints on this processor', o === 'same', o); }
  o = await sh('./avx > no.out; diff no.out v3.out', 60000); check('without v3, too, but is not told of AVX', /CPUID: wrong/.test(o) && !/ints|bits|lanes|strings|signal|debugger/.test(o), o);
  o = await sh('grep -c avx2 /proc/cpuinfo; v3 sh -c "grep -c avx2 /proc/cpuinfo"; v3 nothere; echo $?'); check('v3 is inherited', /^0\n1\n.*nothere.*\n127$/s.test(o), o);
  await sh('v3 ./avx watch > w1 & ./avx watch > w2 &'); await sh('sleep 2');
  for (let k = 1; k <= 2; k++) {
    const img = await s.save(); if (!check('saves', !!img.state, img.why)) break; await s.go(img); await sh('sleep 1');
    const a = await sh('tail -qn1 w1 w2'); await sh('sleep 2'); const b = await sh('tail -qn1 w1 w2'); check(`its registers in a loaded machine, ${k}`, /^round \d+\nround \d+$/.test(b) && a !== b, `${a} ${b}`);
  }
  await sh('kill -9 $(jobs -p)'); check('nothing in the log of the kernel', !(await sh('dmesg | grep -i "warn\\|bug\\|corrupt" | head -5'))); s.done();
})();
