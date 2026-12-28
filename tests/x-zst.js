// for trying things out only: which parts of programs are packed with zstd
const { chromium } = require('playwright'), path = require('path'), os = require('os'), fsn = require('fs'); setTimeout(() => { console.log('LIMIT'); process.exit(0); }, 700e3);
(async () => {
  const c = await chromium.launchPersistentContext(fsn.mkdtempSync(path.join(os.tmpdir(), 'prof-'))), p = c.pages()[0] || await c.newPage(); p.on('console', m => { if (/unpack|relay/i.test(m.text())) console.log('  console:', m.text().slice(0, 300)); });
  await p.goto('file://' + path.resolve(process.argv[2])); await p.waitForFunction('document.body.dataset.ready==="1"', null, { timeout: 120000 }); await p.waitForTimeout(4000);
  const sh = x => p.evaluate(async x => { const r = await vesper.fs.call('exec', '/root', x); return new TextDecoder().decode(r.data).trim(); }, x);
  for (const n of ['dosbox', 'netsurf-browser', 'mupdf', 'abiword', 'geany', 'firefox', 'gimp', 'transmission_4-gtk', 'gnuplot', 'feh', 'pidgin', 'filezilla']) { const t = Date.now(), r = (await sh(`vpkg install ${n} 2>&1 | tail -n 3`)).replace(/\x1b\[[\d;]*[mK]|\r/g, '').split('\n').pop(); console.log(n, ((Date.now() - t) / 1000).toFixed(1), 's', r.slice(0, 200), '| new with zstd:', (await sh(`cd /nix/var/vpkg/info; for f in $(grep -l 'Compression: zstd' *); do [ -e /tmp/seen-$f ] || { touch /tmp/seen-$f; sed -n 's/StorePath: .nix.store.//p; s/^FileSize: //p' $f | tr '\\n' ' '; }; done`)).replace(/[0-9a-z]{32}-/g, '')); }
  console.log('toasts', await p.evaluate(() => [...document.querySelectorAll('.toast')].map(x => x.textContent.slice(0, 200)))); process.exit(0);
})().catch(e => { console.log('FAILED', e.stack.slice(0, 500)); process.exit(0); });
