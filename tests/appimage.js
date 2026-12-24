// node tests/appimage.js PAGE.html: makes a tiny AppImage of each kind of compression and runs it: by its name, with arguments, from the menu
'use strict';
const { chromium } = require('playwright'), { execFileSync } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path'); const limit = setTimeout(() => { console.log('LIMIT'); process.exit(3); }, +(process.env.T || 60) * 1000);
let bad = 0; const check = (n, ok, more = '') => { console.log(ok ? 'ok    ' : 'FAILED', n, ok ? '' : JSON.stringify(String(more)).slice(0, 700)); bad += !ok; };
const make = comp => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-')), r = d + '/root'; fs.mkdirSync(r);
  fs.writeFileSync(r + '/AppRun', '#!/bin/sh\necho "running from $APPDIR as ${APPIMAGE##*/} with $# arguments: $*"; cat "$APPDIR/data"\nread x && echo "read $x"; exit 7\n', { mode: 0o755 });
  fs.writeFileSync(r + '/data', `packed with ${comp}\n` + 'x'.repeat(5000) + '\n'); fs.writeFileSync(r + '/tiny.desktop', '[Desktop Entry]\nType=Application\nName=Tiny Test\nExec=tiny %f\nIcon=tiny\nCategories=Utility;\n');
  fs.writeFileSync(r + '/tiny.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="red"/></svg>');
  execFileSync(path.join(__dirname, '../tools/hostrun'), ['mksquashfs', r, d + '/fs', '-comp', comp, '-all-root', '-quiet', '-no-progress'], { stdio: 'ignore' });
  // the head of a 64-bit program without contents: the file system begins where its table of sections ends
  const h = Buffer.alloc(64 + 64); h.write('\x7fELF\x02\x01\x01\x00AI\x02', 'latin1'); h.writeUInt16LE(2, 16); h.writeUInt16LE(62, 18); h.writeUInt32LE(1, 20); h.writeBigUInt64LE(64n, 40); h.writeUInt16LE(64, 52); h.writeUInt16LE(56, 54); h.writeUInt16LE(64, 58); h.writeUInt16LE(1, 60);
  const all = Buffer.concat([h, fs.readFileSync(d + '/fs')]); fs.rmSync(d, { recursive: true }); return all;
};
(async () => {
  const b = await chromium.launch(), p = await b.newPage(); await p.goto('file://' + path.resolve(process.argv[2] || 'vesper.html')); await p.waitForFunction('document.body.dataset.ready==="1"', null, { timeout: 40000 });
  const sh = c => p.evaluate(async c => new TextDecoder().decode((await vesper.fs.call('exec', '/root', c)).data).trim(), c);
  for (const comp of ['gzip', 'zstd', 'xz']) {
    await sh(`mkdir -p t; echo ${make(comp).toString('base64')} | base64 -d > "t/Tiny ${comp}.AppImage"; chmod +x t/*`);
    const o = await sh(`cd t; echo hello | "./Tiny ${comp}.AppImage" one "two three" | cut -c1-120; echo "\${PIPESTATUS}"; echo a | ./Tiny*${comp}.AppImage > /dev/null; echo "status $?"; ls -d /tmp/.mount* 2>/dev/null | wc -l; grep -c /tmp/.mount /proc/mounts`);
    check(comp, /^running from \/tmp\/\.mount_\S+ as Tiny \w+\.AppImage with 2 arguments: one two three\npacked with \w+\n/.test(o) && o.includes('read hello') && /status 7\n0\n0$/.test(o), o);
  }
  const x = await sh('cd t; ./"Tiny gzip.AppImage" --appimage-offset; ./"Tiny gzip.AppImage" --appimage-extract > /dev/null; ls squashfs-root | tr "\\n" " "'); check('offset and unpacking', /^128\nAppRun data tiny\.desktop tiny\.svg$/.test(x), x);
  const a = await sh('appimage --add "t/Tiny gzip.AppImage"; cat .local/share/applications/appimage-*.desktop; ls .local/share/icons'); check('in the menu', /Exec=appimage "\/root\/t\/Tiny gzip\.AppImage" %f/.test(a) && /Icon=\/root\/.*svg/.test(a) && /appimage-\w+\.svg/.test(a), a);
  const r = await sh('appimage --remove "t/Tiny gzip.AppImage"; ls .local/share/applications .local/share/icons | grep -c appimage-'); check('and out again', r === '0', r);
  console.log(bad ? bad + ' FAILED' : 'all good'); process.exit(bad ? 1 : 0);
})().catch(e => { console.log('FAILED', e.message.slice(0, 500)); process.exit(1); });
