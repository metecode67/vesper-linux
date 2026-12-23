// node tools/mkhtml.js OUT.html: pack everything into one file
// SITE=1 node tools/mkhtml.js DIR: index.html and the system in files next to it, for a web server such as GitHub Pages
// ARTIFACT=1 node tools/mkhtml.js OUT.html: the page without the system, to be hosted as a Claude artifact; it asks for a vesper.html
//   build/vmlinux.wasm, build/root.sqfs, build/initrd.cpio, build/disk.img
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const R = path.join(__dirname, '..'), rd = f => fs.readFileSync(path.join(R, f)), txt = f => rd(f).toString();
const out = process.argv[2] || path.join(R, 'vesper.html'), npm = 'build/dl/npm/_xterm_';
const env = k => process.env[k];
const gz = b => zlib.gzipSync(b, { level: env('FAST') ? 1 : 9 });
const strip = s => s.replace(/\n?\/\/# sourceMappingURL=.*/g, '').replace(/<\/script/gi, '<\\/script');

// the disk image: only the blocks that hold something
function sparse(file) {
  const B = 65536, fd = fs.openSync(path.join(R, file)), size = fs.fstatSync(fd).size, buf = Buffer.alloc(B), zero = Buffer.alloc(B), parts = [];
  const head = Buffer.alloc(8); head.writeUInt32BE(0x56535052, 0); head.writeUInt32BE(size / 1048576, 4); parts.push(head);
  for (let i = 0; i * B < size; i++) { fs.readSync(fd, buf, 0, B, i * B); if (!buf.equals(zero)) { const h = Buffer.alloc(4); h.writeUInt32BE(i); parts.push(h, Buffer.from(buf)); } }
  return Buffer.concat(parts);
}
// Bytes as text, seven bits to a character: an eighth smaller than base64.  Three characters mean something to HTML: they
// are written as U+0080 to U+0082.  unpack() in web/base.js reads it.
function text7(b) {
  const out = Buffer.allocUnsafe(Math.ceil(b.length * 8 / 7 * 1.2) + 16); let o = 0, acc = 0, bits = 0;
  const put = c => { if (c === 0 || c === 13 || c === 60) { out[o++] = 0xc2; out[o++] = c === 0 ? 0x80 : c === 13 ? 0x81 : 0x82; } else out[o++] = c; };
  for (let i = 0; i < b.length; i++) { acc = acc << 8 | b[i]; bits += 8; while (bits >= 7) { bits -= 7; put(acc >> bits & 127); } acc &= 127; }
  if (bits) put(acc << 7 - bits & 127);
  return out.subarray(0, o);
}
const kver = /UTS_RELEASE "([^"]+)"/.exec(txt('build/linux/include/generated/utsrelease.h'))[1];
const version = txt('distro/VERSION').trim();
const lib = n => strip(txt(`${npm}${n === 'xterm' ? 'xterm/lib/xterm' : `addon-${n}/lib/addon-${n}`}.js`));
const worker = strip(['tls', 'net', 'machine', 'blocks', 'disk', 'worker'].map(f => txt(`web/${f}.js`)).join('\n'));
const ui = strip("(() => {\n'use strict';\n" + ['blocks', 'base', 'icons', 'desk', 'apps', 'files', 'guest', 'panel', 'main'].map(f => txt(`web/${f}.js`)).join('\n') + '\n})();').replace('/*@apps*/[]', () => JSON.stringify(JSON.parse(txt('distro/apps.json'))));
const js = [...['xterm', 'fit', 'web-links', 'webgl', 'unicode11'].map(lib), `const VERSION=${JSON.stringify(version)},KERNEL=${JSON.stringify(kver)};`, ui].join('\n;\n');
const data = { kernel: gz(rd('build/vmlinux.wasm')), root: rd(env('ROOT') || 'build/root.sqfs'), initrd: gz(rd('build/initrd.cpio')), disk: gz(sparse('build/disk.img')) };
const [before, after] = txt('web/index.html').replace('/*@css*/', () => txt(`${npm}xterm/css/xterm.css`) + txt('web/style.css')).replace('/*@js*/', () => js).split('<!--@payload-->');
if (env('ARTIFACT')) {
  const about = 'A Linux computer in a web page: a real Linux kernel compiled to WebAssembly with a desktop, terminals, a file manager, and programs for Linux (x86_64, Wayland, X11), Windows (through Wine) and Java. It asks once for the file vesper.html, which holds the system. Dark, with a dusk landscape as wallpaper. Similar to a virtual machine or JSLinux in the browser.';
  const tags = Object.keys(data).map(k => `<script type="text/plain" id="p-${k}" data-src="pick"></script>\n`).join('');
  fs.writeFileSync(out, before.replace('</title>', () => `</title>\n<meta name="claude:search" content="${about}">`) + `<script type="text/plain" id="p-worker">${worker}</script>\n` + tags + after);
  console.log(out, (fs.statSync(out).size / 1e6).toFixed(1), 'MB, without the system'); process.exit(0);
}
if (env('SITE')) {
  const P = 31.5 * 1048576, build = require('crypto').createHash('sha256'); for (const b of Object.values(data)) build.update(b);
  const id = build.digest('hex').slice(0, 16); fs.mkdirSync(path.join(out, 'machine'), { recursive: true });
  const tags = Object.entries(data).map(([k, b]) => {
    const l = []; for (let i = 0; i * P < b.length; i++) { const p = b.subarray(i * P, (i + 1) * P), f = `machine/${k}-${id}${b.length > P ? '-' + (i + 1) : ''}.bin`; fs.writeFileSync(path.join(out, f), p); l.push(`${f}:${p.length}`); }
    return `<script type="text/plain" id="p-${k}" data-build="${id}" data-src="${l.join(' ')}"></script>\n`;
  });
  fs.writeFileSync(path.join(out, 'index.html'), before.replace('</title>', () => '</title>\n<meta name="description" content="A Linux distribution in a web page: a real Linux kernel compiled to WebAssembly, with a desktop, Wayland, X11, Windows and Java programs.">') + `<script type="text/plain" id="p-worker">${worker}</script>\n` + tags.join('') + after);
  fs.writeFileSync(path.join(out, '.nojekyll'), ''); console.log(out, id); process.exit(0);
}
const fd = fs.openSync(out, 'w'); let size = 0; const put = b => { size += b.length; fs.writeFileSync(fd, b); };
put(Buffer.from(before + `<script type="text/plain" id="p-worker">${worker}</script>\n`));
for (const [k, b] of Object.entries(data)) { put(Buffer.from(`<script type="text/plain" id="p-${k}" data-n="${b.length}">`)); put(text7(b)); put(Buffer.from('</script>\n')); }
put(Buffer.from(after)); fs.closeSync(fd);
for (const [k, b] of Object.entries(data)) console.log(k.padEnd(8), (b.length / 1e6).toFixed(2), 'MB');
console.log(out, (size / 1e6).toFixed(1), 'MB');
