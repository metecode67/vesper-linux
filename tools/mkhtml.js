// node tools/mkhtml.js OUT.html: pack everything into one file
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
const kver = /UTS_RELEASE "([^"]+)"/.exec(txt('build/linux/include/generated/utsrelease.h'))[1];
const version = txt('distro/VERSION').trim();
const lib = n => strip(txt(`${npm}${n === 'xterm' ? 'xterm/lib/xterm' : `addon-${n}/lib/addon-${n}`}.js`));
const worker = strip(['tls', 'net', 'machine', 'worker'].map(f => txt(`web/${f}.js`)).join('\n'));
const ui = strip(txt('web/ui.js')).replace('/*@apps*/[]', () => JSON.stringify(JSON.parse(txt('distro/apps.json'))));
const js = [...['xterm', 'fit', 'web-links', 'webgl', 'unicode11'].map(lib), `const VERSION=${JSON.stringify(version)},KERNEL=${JSON.stringify(kver)};`, ui].join('\n;\n');
const data = { kernel: gz(rd('build/vmlinux.wasm')), root: rd('build/root.sqfs'), initrd: gz(rd('build/initrd.cpio')), disk: gz(sparse('build/disk.img')) };
const tag = (id, body) => `<script type="text/plain" id="p-${id}">${body}</script>\n`;
const payload = tag('worker', worker) + Object.entries(data).map(([k, b]) => tag(k, b.toString('base64'))).join('');
const html = txt('web/index.html').replace('/*@css*/', () => txt(`${npm}xterm/css/xterm.css`) + txt('web/style.css')).replace('<!--@payload-->', () => payload).replace('/*@js*/', () => js);
fs.writeFileSync(out, html);
for (const [k, b] of Object.entries(data)) console.log(k.padEnd(8), (b.length / 1e6).toFixed(2), 'MB');
console.log(out, (html.length / 1e6).toFixed(1), 'MB');
