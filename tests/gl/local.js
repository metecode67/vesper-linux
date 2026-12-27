// node tests/gl/local.js 'COMMAND' [FILE...]: runs a command in the machine, in Node, with web/gpu.js on a real OpenGL ES library instead of a
// browser (webgl.js).  FILEs are in /mnt.  Needs build/vmlinux.wasm, initrd.cpio and root.sqfs.  Used by run.js; also by hand:
//   TRACE=OUT.trace  keep everything the card was asked to do, for bench.js      GLDEBUG=1  look for errors after every draw
//   ANGLE=DIR        the library that browsers use, see webgl.js                 WITHOUT=EXT_a,EXT_b  as in a browser that has no such extensions
const fs = require('fs'), path = require('path'), os = require('os'), { execFileSync } = require('child_process'), R = path.join(__dirname, '../..'), E = process.env, [cmd, ...files] = process.argv.slice(2);
const M = require('../../web/machine.js'), { create, gpu } = require('./webgl.js'), { record } = require('./trace.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-')); process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true })); fs.mkdirSync(path.join(dir, 'd')); for (const f of files) fs.copyFileSync(f, path.join(dir, 'd', path.basename(f)));
fs.writeFileSync(path.join(dir, 'd/none'), ''); execFileSync(path.join(R, 'tools/mksq.sh'), [path.join(dir, 'd'), path.join(dir, 'x.sqfs')]);
const gl = create({ without: (E.WITHOUT || '').split(',') }), { Gpu } = gpu(E.WEB); let g;
M.Machine = class extends M.Machine { constructor(o) { super({ ...o, gpu: (memory, x) => { g = new Gpu(memory, gl.canvas, gl, x); g.debug = !!E.GLDEBUG; if (E.TRACE) record(g, E.TRACE); return g; } }); } };
process.on('exit', () => { if (g) console.error('[gpu: ' + JSON.stringify({ draws: g.draws, programs: g.compiled }) + ']'); });
process.argv = [process.argv[0], path.join(R, 'tests/boot.js'), '-t', E.T || '90', '-m', E.M || '1024', '-i', path.join(R, 'build/initrd.cpio'), '-d', path.join(R, 'build/root.sqfs'), '-d', path.join(dir, 'x.sqfs'), '-a', 'vesper.ram quiet', '--ps', '❯', '--in', `mount -t squashfs /dev/vdb /mnt; ${cmd}\npoweroff -f`];
require('../boot.js');
