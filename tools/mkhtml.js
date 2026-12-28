// node tools/mkhtml.js OUT.html: pack everything into one file
// SITE=1 node tools/mkhtml.js DIR: index.html and the system in files next to it, for a web server such as GitHub Pages
//   build/vmlinux.wasm, build/root.sqfs, build/initrd.cpio, build/disk.img
// FROM=SITE node tools/mkhtml.js ...: the page anew, but with the system of a finished website (a checkout of gh-pages), so that a change to
// the page can be tried without building anything else.  What is in build/ all the same, such as a new kernel, goes first with WITH=kernel,root
// FROM=vesper.html ...: with that of a finished single file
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
const { pack: text7, unpack } = require('../web/text7.js');
const FROM = env('FROM') && path.resolve(env('FROM')), WITH = (env('WITH') || '').split(','), whole = FROM && fs.statSync(FROM).isFile() && fs.readFileSync(FROM), site = FROM && (whole ? whole.subarray(0, 4 << 20) : fs.readFileSync(path.join(FROM, 'index.html'))).toString('latin1');
// the elements of a finished single file: id -> [attributes, where its text starts, and ends]
const parts = new Map(); if (whole) for (let at = 0, mark = '<script type="text/plain" id="'; (at = whole.indexOf(mark, at)) >= 0;) { const from = whole.indexOf('>', at) + 1, end = whole.indexOf('</script>', from), [, id, more] = /id="([^"]*)"([^>]*)/.exec(whole.subarray(at, from)); parts.set(id, [more, from, end]); at = end; }
const old = k => {
  if (!whole) return Buffer.concat(new RegExp(`id="p-${k}"[^>]* data-src="([^"]*)"`).exec(site)[1].split(' ').map(x => fs.readFileSync(path.join(FROM, x.split(':')[0]))));
  const n = +/ data-n="(\d+)"/.exec(parts.get('p-' + k)[0])[1], bytes = (id, n) => { const [, from, end] = parts.get(id); return Buffer.from(unpack(whole.toString('utf8', from, end), n).buffer); };
  return k !== 'root' ? bytes('p-' + k, n) : Buffer.concat(Array.from({ length: Math.ceil(n / 458752) }, (_, i) => bytes('r-' + i, Math.min(458752, n - i * 458752))));
};
const take = (k, make) => FROM && !WITH.includes(k) ? old(k) : make();
const kver = FROM && !WITH.includes('kernel') ? /,KERNEL="([^"]+)"/.exec(site)[1] : /UTS_RELEASE "([^"]+)"/.exec(txt('build/linux/include/generated/utsrelease.h'))[1];
fs.mkdirSync(path.join(R, 'build'), { recursive: true });
const version = txt('distro/VERSION').trim();
const lib = n => strip(txt(`${npm}${n === 'xterm' ? 'xterm/lib/xterm' : `addon-${n}/lib/addon-${n}`}.js`));
for (const [o, ...f] of [['chacha', '-msimd128'], ['chacha0']]) require('child_process').execFileSync('clang', ['--target=wasm32-unknown-unknown', '-ffreestanding', '-nostdlib', ...f, '-mbulk-memory', '-O3', '-Wall', '-Wl,--no-entry', '-Wl,-z,stack-size=8192', path.join(R, 'web/chacha.c'), '-o', path.join(R, `build/${o}.wasm`)], { stdio: 'inherit' });
if (FROM && !fs.existsSync(path.join(R, 'build/linux/lib/xz'))) fs.writeFileSync(path.join(R, 'build/unpack.wasm'), Buffer.from(/const UNPACK = Uint8Array\.from\(atob\('([^']+)'/.exec(site)[1], 'base64'));      // needs parts of Linux
else require('child_process').execFileSync('clang', ['--target=wasm32-unknown-unknown', '-ffreestanding', '-nostdlib', '-mbulk-memory', '-msign-ext', '-O3', '-Wall', '-Wno-unused-function', '-Wno-macro-redefined', '-Iweb/unpack', '-Ibuild/linux/lib/xz',
  '-idirafter', 'build/linux/include/linux', '-Wl,--no-entry', '-Wl,-z,stack-size=65536', '-Wl,--export=__heap_base', 'web/unpack.c', '-o', 'build/unpack.wasm'], { stdio: 'inherit', cwd: R });
const inline = f => `Uint8Array.from(atob('${rd(f).toString('base64')}'), c => c.charCodeAt(0))`;
const kernel = take('kernel', () => gz(rd('build/vmlinux.wasm'))), pixels = require('../kernel/arch/wasm/drivers/pixels-simd.js').pixelVariant(require('zlib').gunzipSync(kernel));       // the same kernel converts the pixels of windows with SIMD
const worker = strip(['tls', 'net', 'tgsi', 'gpu', 'gpudraw', 'text7', 'flat', 'soundcard', 'machine', 'blocks', 'disk', 'unpack', 'folder', 'worker'].map(f => txt(`web/${f}.js`)).join('\n').replace('/*@chacha*/', () => `useChaCha(() => ${inline('build/chacha.wasm')}, () => ${inline('build/chacha0.wasm')});`).replace('/*@pixels*/null', () => JSON.stringify(pixels)).replace('/*@unpack*/null', () => inline('build/unpack.wasm')));
const ui = strip("(() => {\n'use strict';\n" + ['blocks', 'text7', 'base', 'site', 'system', 'icons', 'desk', 'apps', 'netui', 'mixer', 'sound', 'term', 'transfer', 'jobs', 'files', 'text', 'editor', 'media', 'webmedia', 'webscript', 'browser', 'guest', 'panel', 'touch', 'software', 'windows', 'monitor', 'state', 'share', 'main'].map(f => txt(`web/${f}.js`)).join('\n') + '\n})();').replace("/*@wisp*/''", () => JSON.stringify(txt('tools/wisp.py')).replace(/</g, '\\x3c')).replace('/*@apps*/[]', () => JSON.stringify(JSON.parse(txt('distro/apps.json'))));
const data = { kernel, root: take('root', () => rd(env('ROOT') || 'build/root.sqfs')), initrd: take('initrd', () => gz(rd('build/initrd.cpio'))), disk: take('disk', () => gz(sparse('build/disk.img'))) };
// a running machine can only go on with the very same kernel and programs
const machine = [data.kernel, data.root].reduce((h, b) => h.update(b), require('crypto').createHash('sha256')).digest('hex').slice(0, 16);
const js = [...['xterm', 'fit', 'web-links', 'webgl', 'unicode11', 'serialize'].map(lib), `const VERSION=${JSON.stringify(version)},KERNEL=${JSON.stringify(kver)},MACHINE=${JSON.stringify(machine)};`, ui].join('\n;\n');
const page = txt('web/index.html').replace('/*@css*/', () => txt(`${npm}xterm/css/xterm.css`) + txt('web/style.css') + txt('web/files.css') + txt('web/touch.css')).replace('/*@js*/', () => js);
new (require('vm').Script)(ui, { filename: 'web/*.js together' });      // they are one scope: a name that two of them declare stops here, not in the browser
const tag = (id, more = '', text = '') => `<script type="text/plain" id="${id}"${more}>${text}</script>\n`;
// The page's code comes first, then what the machine needs to start (web/system.js): of the image first its end, from the table
// of inodes on, and its beginning, where distro/build.sh puts the files of distro/start.list.
const STEP = 458752, root = data.root, pieces = Math.ceil(root.length / STEP), tail = Math.floor(Number(root.readBigUInt64LE(64)) / STEP), first = Math.min(+env('FIRST') || 28, tail);
const about = ` data-n="${root.length}" data-tail="${tail}" data-first="${first}"`;
if (env('SITE')) {
  const P = 72 * STEP, build = require('crypto').createHash('sha256'); for (const b of Object.values(data)) build.update(b);
  const id = build.digest('hex').slice(0, 16); fs.mkdirSync(path.join(out, 'machine'), { recursive: true });
  const meta = Object.entries(data).map(([k, b]) => {
    const l = []; for (let i = 0; i * P < b.length; i++) { const p = b.subarray(i * P, (i + 1) * P), f = `machine/${k}-${id}${b.length > P ? '-' + (i + 1) : ''}.bin`; fs.writeFileSync(path.join(out, f), p); l.push(`${f}:${p.length}`); }
    return tag('p-' + k, `${k === 'root' ? about : ''} data-src="${l.join(' ')}"`);
  });
  fs.writeFileSync(path.join(out, 'index.html'), page.replace('</title>', () => '</title>\n<meta name="description" content="A Linux distribution in a web page: a real Linux kernel compiled to WebAssembly, with a desktop, Wayland, X11, Windows and Java programs.">').replace('<!--@meta-->\n', () => meta.join('')).replace('<!--@payload-->\n', () => tag('p-worker', '', worker)));
  fs.writeFileSync(path.join(out, 'sw.js'), txt('web/sw.js'));
  fs.writeFileSync(path.join(out, '.nojekyll'), ''); console.log(out, id); process.exit(0);
}
const [before, after] = page.replace('<!--@meta-->\n', () => tag('p-root', about)).split('<!--@payload-->\n');
const fd = fs.openSync(out, 'w'); let size = 0; const put = b => { if (typeof b === 'string') b = Buffer.from(b); size += b.length; fs.writeFileSync(fd, b); };
const packed = (id, b, more = '') => { put(`<script type="text/plain" id="${id}"${more}>`); put(text7(b)); put('</script>\n'); };
put(before); put(tag('p-worker', '', worker));
for (const k of ['kernel', 'initrd', 'disk']) packed('p-' + k, data[k], ` data-n="${data[k].length}"`);
for (let i = tail; i < pieces; i++) packed('r-' + i, root.subarray(i * STEP, (i + 1) * STEP));
for (let i = 0; i < tail; i++) packed('r-' + i, root.subarray(i * STEP, (i + 1) * STEP));
put(after); fs.closeSync(fd);
for (const [k, b] of Object.entries(data)) console.log(k.padEnd(8), (b.length / 1e6).toFixed(2), 'MB');
console.log(out, (size / 1e6).toFixed(1), 'MB,', first + pieces - tail, 'of', pieces, 'pieces first');
