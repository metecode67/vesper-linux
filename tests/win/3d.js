// node tests/win/3d.js FILE.html [new|old|nogl]...: Direct3D 9, 11 and OpenGL under Wine, for 32 and 64 bits, for everyone who may open the page:
//   new   with a new disk       old   with a disk from 2.0 or 2.1, whose Windows settings say that there is no graphics card
//   nogl  in a browser without WebGL
// All have to draw the same, and Wine has nothing to complain about 3D or Vulkan.  Needs g++-mingw-w64.
const { chromium } = require('playwright'), path = require('path'), fs = require('fs'), os = require('os'), { execFileSync } = require('child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), '3d-')), page = 'file://' + path.resolve(process.argv[2] || 'vesper.html'), modes = process.argv[3] ? process.argv.slice(3) : ['new', 'old', 'nogl']; process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
setTimeout(() => { console.log('TIME LIMIT'); process.exit(3); }, (+process.env.T || 100) * 1000); let bad = 0; const V = process.env.VERBOSE;
const exe = { 64: 'x86_64', 32: 'i686' }; for (const b in exe) { execFileSync(exe[b] + '-w64-mingw32-g++', ['-O2', '-msse2', '-static', '-s', '-o', `${dir}/${b}.exe`, __dirname + '/d3dtest.cpp', '-lgdi32', '-lopengl32', '-luser32']); exe[b] = fs.readFileSync(`${dir}/${b}.exe`).toString('base64'); }
const want = ['Direct3D 9', 'Direct3D 11', 'OpenGL'];
const run = async mode => {
  const t0 = Date.now(), check = (what, ok, more = '') => { console.log(ok ? 'ok  ' : 'FAIL', ((Date.now() - t0) / 1000).toFixed(1).padStart(5), `${mode}: ${what}`, ok ? '' : more); if (!ok) bad++; };
  const b = await chromium.launch({ args: mode === 'nogl' ? ['--disable-gpu', '--disable-3d-apis', '--disable-software-rasterizer'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  await p.goto(page); await p.waitForFunction('document.body.dataset.ready==="1"', null, { timeout: 60000 }); const sh = c => p.evaluate(async c => new TextDecoder().decode((await vesper.fs.call('exec', '/root', c)).data).trim(), c);
  if (mode === 'old') { await sh(`cd .wine; sed -i '/^"Settings"=dword/d; /^"UseEGL"=/d; s/^"csmt"=.*/"csmt"=dword:00000000\\n"renderer"="no3d"/' user.reg`); check('prepared', await sh('grep -c no3d .wine/user.reg') === '1'); }
  check(mode === 'nogl' ? 'no graphics card' : 'a graphics card', await sh('[ -e /dev/dri/renderD128 ] && echo yes || echo no') === (mode === 'nogl' ? 'no' : 'yes'));
  const all = {}; for (const bits of [64, 32]) {
    for (let i = 0; i < exe[bits].length; i += 30000) await sh(`echo ${exe[bits].slice(i, i + 30000)} >> /tmp/${bits}.b64`); await sh(`base64 -d /tmp/${bits}.b64 > /tmp/${bits}.exe`);
    await p.evaluate(c => { vesper.launch(c); }, `sh -c 'cd /tmp; WINEDEBUG=err+all,fixme-all wine ./${bits}.exe ${mode === 'nogl' ? '-n 3 -s 64' : '-n 30'} > o${bits} 2> e${bits}; echo "exit $?" >> o${bits}'`);
    let o = ''; for (let i = 0; i < 300 && !/exit/.test(o = await sh(`cat /tmp/o${bits} 2>/dev/null`)); i++) await p.waitForTimeout(200); const e = await sh(`cat /tmp/e${bits}`); if (V) console.log(mode, bits, o, '\n' + e.slice(0, 3000)); else for (const l of e.split('\n')) if (/per second/.test(l)) console.log(`          ${mode}, ${bits} bits: ${l}`);
    check(`${bits} bits: draws`, want.every(w => new RegExp(`^${w}: middle (?!000000)\\w+`, 'm').test(o)) && /exit 0/.test(o), o); all[bits] = o; const c = e.split('\n').filter(l => /Disabling 3D|libvulkan|no3d/i.test(l)); check(`${bits} bits: no complaints`, !c.length, c.join('\n'));
  }
  if (mode === 'old') check('the settings are renewed', await sh(`wineserver -k; sleep 1; grep -c no3d .wine/user.reg`) === '0'); await b.close(); return all[64] + all[32];
};
Promise.all(modes.map(m => run(m).catch(e => { console.log('FAIL', m, e.message.slice(0, 300)); bad++; }))).then(l => { if (new Set(l.map(s => String(s).replace(/\r/g, ''))).size > 1) { console.log('FAIL not the same pictures', l); bad++; } console.log(bad ? `${bad} FAILED` : 'all good'); process.exit(bad ? 1 : 0); });
