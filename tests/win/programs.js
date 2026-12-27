// Small Windows programs and shortcuts for the tests, made with mingw-w64: make(DIR) -> { name: file }
'use strict';
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process'), zlib = require('zlib');
const run = (c, ...a) => execFileSync(c, a, { stdio: ['ignore', 'pipe', 'inherit'] });
exports.compiler = () => { try { run('x86_64-w64-mingw32-gcc', '--version'); run('i686-w64-mingw32-gcc', '--version'); } catch (e) { if (!process.env.CI) throw Error('this needs gcc-mingw-w64'); run('sudo', 'apt-get', 'install', '-y', '-qq', 'gcc-mingw-w64'); } };

// a picture of one colour, as PNG in an .ico and as a bitmap in it
const crc = b => { let c = ~0; for (const x of b) { c ^= x; for (let i = 0; i < 8; i++) c = c >>> 1 ^ (c & 1 ? 0xedb88320 : 0); } return ~c >>> 0; };
const png = (n, [r, g, b]) => { const part = (t, d) => { const h = Buffer.alloc(4), e = Buffer.alloc(4), x = Buffer.concat([Buffer.from(t), d]); h.writeUInt32BE(d.length); e.writeUInt32BE(crc(x)); return Buffer.concat([h, x, e]); }, h = Buffer.alloc(13), l = Buffer.concat([Buffer.from([0]), Buffer.concat(Array(n).fill(Buffer.from([r, g, b, 255])))]); h.writeUInt32BE(n, 0); h.writeUInt32BE(n, 4); h[8] = 8; h[9] = 6; return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part('IHDR', h), part('IDAT', zlib.deflateSync(Buffer.concat(Array(n).fill(l)))), part('IEND', Buffer.alloc(0))]); };
const bmp = (n, [r, g, b]) => { const h = Buffer.alloc(40); h.writeUInt32LE(40, 0); h.writeInt32LE(n, 4); h.writeInt32LE(2 * n, 8); h.writeUInt16LE(1, 12); h.writeUInt16LE(32, 14); return Buffer.concat([h, Buffer.concat(Array(n * n).fill(Buffer.from([b, g, r, 255]))), Buffer.alloc((n + 31 >> 5) * 4 * n)]); };
exports.ico = l => { const h = Buffer.alloc(6 + 16 * l.length); h.writeUInt16LE(1, 2); h.writeUInt16LE(l.length, 4); let at = h.length; l.forEach(([n, d], i) => { const o = 6 + 16 * i; h[o] = h[o + 1] = n & 255; h.writeUInt16LE(1, o + 4); h.writeUInt16LE(32, o + 6); h.writeUInt32LE(d.length, o + 8); h.writeUInt32LE(at, o + 12); at += d.length; }); return Buffer.concat([h, ...l.map(x => x[1])]); };

// a shortcut as Windows writes it: where it leads, with which arguments, from which folder
exports.lnk = ({ target, args, dir, about, icon, index = 0 }) => {
  const h = Buffer.alloc(76), wide = s => { const b = Buffer.alloc(2 + 2 * s.length); b.writeUInt16LE(s.length); b.write(s, 2, 'utf16le'); return b; }, info = Buffer.alloc(28 + 17 + target.length + 2);
  h.writeUInt32LE(76, 0); Buffer.from('0114020000000000c000000000000046', 'hex').copy(h, 4); h.writeUInt32LE(2 | 0x80 | (about ? 4 : 0) | (dir ? 16 : 0) | (args ? 32 : 0) | (icon ? 64 : 0), 20); h.writeInt32LE(index, 56); h.writeUInt32LE(1, 60);
  info.writeUInt32LE(info.length, 0); info.writeUInt32LE(28, 4); info.writeUInt32LE(1, 8); info.writeUInt32LE(28, 12); info.writeUInt32LE(45, 16); info.writeUInt32LE(info.length - 1, 24); info.writeUInt32LE(17, 28); info.writeUInt32LE(3, 32); info.writeUInt32LE(16, 40); info.write(target, 45, 'latin1');
  return Buffer.concat([h, info, ...[about, dir, args, icon].filter(Boolean).map(wide), Buffer.alloc(4)]);
};

// a window that shows its name, or a line of text; `lib` adds a library that it cannot do without, `icon` a colour
exports.build = (dir, name, { bits = 64, console = false, lib, icon, title = name, code, more = [] } = {}) => {
  const cc = (bits === 64 ? 'x86_64' : 'i686') + '-w64-mingw32-', out = path.join(dir, name), t = out + '.tmp', o = []; fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(t + '.c', code || (console ? '#include <stdio.h>\nint main(int c, char **v) { printf("hello from %s\\n", c > 1 ? v[1] : "a console program"); return 3; }\n' : `#include <windows.h>
static LRESULT CALLBACK f(HWND w, UINT m, WPARAM a, LPARAM b) { if (m == WM_DESTROY) PostQuitMessage(0); return DefWindowProcA(w, m, a, b); }
int WINAPI WinMain(HINSTANCE i, HINSTANCE p, LPSTR c, int s) {
	WNDCLASSA k = { .lpfnWndProc = f, .hInstance = i, .lpszClassName = "test", .hbrBackground = (HBRUSH)(COLOR_WINDOW + 1), .hIcon = LoadIconA(i, MAKEINTRESOURCEA(1)) }; MSG m;
	RegisterClassA(&k); CreateWindowA("test", ${JSON.stringify(title)}, WS_OVERLAPPEDWINDOW | WS_VISIBLE, 60, 60, 300, 200, 0, 0, i, 0);
	while (GetMessageA(&m, 0, 0, 0)) DispatchMessageA(&m); return 0; }\n`));
  if (lib) { const f = 'from_' + lib.replace(/\W/g, '_'); fs.writeFileSync(t + '.def', `LIBRARY ${lib}\nEXPORTS\n${f}\n`); run(cc + 'dlltool', '-d', t + '.def', '-l', path.join(dir, 'libtmp.a')); fs.appendFileSync(t + '.c', `\n__declspec(dllimport) int ${f}(void); int (*keep)(void) = ${f};\n`); o.push('-L' + dir, '-ltmp'); }
  if (icon) {
    fs.writeFileSync(t + '.ico', exports.ico([[16, bmp(16, [0, 0, 0])], [48, bmp(48, icon)], [256, png(256, icon)]]));
    fs.writeFileSync(t + '.rc', `1 ICON "${t}.ico"\n1 VERSIONINFO\nFILEVERSION 1,2,3,4\nBEGIN\nBLOCK "StringFileInfo"\nBEGIN\nBLOCK "040904b0"\nBEGIN\nVALUE "CompanyName", "Test company"\nVALUE "FileDescription", "A test"\nVALUE "ProductName", ${JSON.stringify(title)}\nVALUE "ProductVersion", "1.2"\nEND\nEND\nBLOCK "VarFileInfo"\nBEGIN\nVALUE "Translation", 0x409, 1200\nEND\nEND\n`);
    run(cc + 'windres', t + '.rc', t + '.o'); o.push(t + '.o');
  }
  run(cc + 'gcc', '-Os', '-s', ...(console ? [] : ['-mwindows']), ...(/\.dll$/i.test(name) ? ['-shared'] : []), '-o', out, t + '.c', ...o, ...more); for (const f of fs.readdirSync(path.dirname(out))) if (f.includes('.tmp')) fs.unlinkSync(path.join(path.dirname(out), f)); return out;
};
// the same program with something changed in its header
exports.patch = (from, to, f) => { const b = Buffer.from(fs.readFileSync(from)), pe = b.readUInt32LE(60); fs.writeFileSync(to, f(b, pe, pe + 24 + (b.readUInt16LE(pe + 24) === 0x20b ? 112 : 96)) || b); return to; };
