// the vpkg of 3.0 and this one, in the page of 3.0 and in this one, on the same computer
const { chromium } = require('playwright'), path = require('path'), os = require('os'), fsn = require('fs'); setTimeout(() => { console.log('LIMIT'); process.exit(0); }, 840e3);
(async () => {
  let old = ''; const L = ['superTux', 'openttd', 'dosbox', 'nodejs'];
  for (const [name, url] of [['3.0', 'https://metecode67.github.io/vesper-linux/'], ['now', 'file://' + path.resolve(process.argv[2])]]) {
    const c = await chromium.launchPersistentContext(fsn.mkdtempSync(path.join(os.tmpdir(), 'prof-'))), p = c.pages()[0] || await c.newPage(); await p.addInitScript(() => { if (!localStorage.getItem('vesper')) localStorage.setItem('vesper', JSON.stringify({ wisp: '' })); });
    await p.goto(url); await p.waitForFunction('document.body.dataset.ready==="1"', null, { timeout: 120000 }); await p.waitForTimeout(4000);
    const sh = x => p.evaluate(async x => { const r = await vesper.fs.call('exec', '/root', x); return new TextDecoder().decode(r.data).trim(); }, x);
    if (name === '3.0') { old = await sh('base64 -w0 /usr/bin/vpkg'); fsn.writeFileSync('/tmp/old.b64', old); } else await p.evaluate(async b => { await vesper.fs.call('exec', '/root', 'true'); }, '').then(async () => { for (let i = 0; i < old.length; i += 30000) await sh(`printf %s '${old.slice(i, i + 30000)}' >> /tmp/o`); console.log(await sh('base64 -d /tmp/o > /root/oldvpkg; chmod 755 /root/oldvpkg; /root/oldvpkg list; ls -la /root/oldvpkg')); });
    for (const round of [1, 2]) for (const v of name === '3.0' ? ['vpkg'] : ['/root/oldvpkg', 'vpkg']) for (const n of L) { const r = await sh(`t0=$(date +%s%N); ${v} install ${n} > /tmp/o1 2>&1; t1=$(date +%s%N); sync; t2=$(date +%s%N); ${v} remove ${n} > /tmp/o2 2>&1; sync; t3=$(date +%s%N); echo install $(((t1-t0)/1000000)) sync $(((t2-t1)/1000000)) remove $(((t3-t2)/1000000)) ms; grep -h ' to load' /tmp/o1; tail -n 1 /tmp/o1; rm -rf /nix/var/vpkg/info`); console.log(name, v, round, n, r.replace(/\x1b\[[\d;]*[mK]|\r/g, '').replace(/\n/g, ' | ').slice(0, 260)); }
    await c.close();
  }
  process.exit(0);
})().catch(e => { console.log('FAILED', e.stack.slice(0, 500)); process.exit(0); });
