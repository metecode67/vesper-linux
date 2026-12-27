// node tests/gl/run.js FILE.html or URL [NAME]: gltest.c on Vesper's graphics card in a browser, compared with expected.txt, the output of Mesa's
// llvmpipe on a real processor.  NAME: only cases with that in their name.  Also says how long pictures of many small batches take (scenes.c).
// tests/gl.js is the same.  host.js does without a browser and without a machine, in seconds.
const { chromium } = require('playwright'), { execFileSync } = require('child_process'), path = require('path'), fs = require('fs'), os = require('os'), R = path.join(__dirname, '../..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
// A program for the machine: with the compiler of a build here, or with musl-gcc.  The libraries are in the machine; only their names are needed to link
exports.guest = (name, out = path.join(dir, name)) => {
  const cc = fs.existsSync(path.join(R, 'build/sysroot/usr/lib/crt1.o')) ? path.join(R, 'tools/mcc') : 'musl-gcc', sh = (c, a) => execFileSync(c, a, { stdio: ['ignore', 'pipe', 'inherit'] }).toString(), src = path.join(__dirname, name + '.c'), o = path.join(dir, name + '.o'), inc = path.join(dir, 'inc');
  if (cc === 'musl-gcc' && !fs.existsSync('/usr/bin/musl-gcc') || !fs.existsSync('/usr/include/EGL/egl.h') || !fs.existsSync('/usr/include/GL/gl.h')) sh('sudo', ['apt-get', 'install', '-y', '-qq', 'musl-tools', 'libegl-dev', 'libgl-dev']);
  if (!fs.existsSync(inc)) { fs.mkdirSync(inc); for (const d of ['EGL', 'GL', 'KHR']) fs.symlinkSync('/usr/include/' + d, path.join(inc, d)); } sh(cc, ['-std=gnu2x', '-O1', '-w', '-I' + inc, '-c', src, '-o', o]);
  const need = sh('nm', ['-u', o]).split('\n').map(l => l.trim().split(' ').pop()), libs = ['EGL', 'GL'].map(l => { const s = path.join(dir, `lib${l}.so`), c = s + '.c'; fs.writeFileSync(c, need.filter(n => n.startsWith(l.toLowerCase())).map(n => `void ${n}(void) {}`).join('\n')); sh('cc', ['-shared', '-nostdlib', `-Wl,-soname,lib${l}.so.1`, '-o', s, c]); return s; });
  sh(cc, [o, ...libs, '-lm', '-o', out]); return out;
};
exports.open = async (page, args = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']) => {
  const b = await chromium.launch({ args }), p = await b.newPage(); await p.goto(/^https?:/.test(page) ? page : 'file://' + path.resolve(page)); p.on('console', m => { if (/gpu/.test(m.text())) console.log(m.text().slice(0, 1500)); });
  await p.waitForFunction(() => document.querySelector('#cover .btn.main') || document.body.dataset.ready, null, { timeout: 60000 }); if (!await p.evaluate(() => document.body.dataset.ready)) await p.locator('#cover .btn.main').click(); await p.waitForFunction(() => document.body.dataset.ready, null, { timeout: 90000 });
  const run = c => p.evaluate(async c => new TextDecoder().decode((await vesper.fs.call('exec', '/tmp', c)).data), c), put = async f => { const n = path.basename(f), b64 = fs.readFileSync(f).toString('base64'); for (let i = 0; i < b64.length; i += 30000) await run(`echo ${b64.slice(i, i + 30000)} >> ${n}.b64`); await run(`base64 -d ${n}.b64 > ${n}; chmod +x ${n}; rm ${n}.b64`); };
  return { b, p, run, put };
};
if (require.main === module || process.env.GLTEST) (async () => {
  const page = process.argv[2] || path.join(R, 'vesper.html'), name = process.argv[3]; setTimeout(() => { console.log('TIME LIMIT'); process.exit(3); }, (+process.env.T || 300) * 1000);
  const m = await exports.open(page); await m.put(exports.guest('gltest')); await m.put(exports.guest('scenes')); const out = await m.run(`./gltest ${name ? `'${name}'` : ''} 2>/dev/null`);
  const f = path.join(dir, 'out'); fs.writeFileSync(f, out); let bad = 0; const no = await m.p.evaluate(() => { const x = new OffscreenCanvas(1, 1).getContext('webgl2').getSupportedExtensions(); return x.includes('WEBGL_blend_func_extended') ? [] : ['second colour']; }); if (no.length) console.log('this browser cannot do:', no.join()); if (name) no.push(...fs.readFileSync(path.join(__dirname, 'expected.txt'), 'utf8').split('\n').map(l => l.split(':')[0]).filter(l => l && !l.includes(name))); try { console.log(execFileSync('python3', [path.join(__dirname, 'compare.py'), path.join(__dirname, 'expected.txt'), f, ...no]).toString()); } catch (e) { console.log(String(e.stdout)); bad = 1; }
  if (!name) console.log(await m.run('./scenes -n 10 2>&1')); await m.b.close(); process.exit(bad);
})().catch(e => { console.log('FAILED', e.stack.slice(0, 600)); process.exit(1); });
