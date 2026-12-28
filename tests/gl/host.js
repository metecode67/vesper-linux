// node tests/gl/host.js COMMAND [ARGUMENT...]: runs a program of this computer that uses OpenGL, with web/gpu.js as its graphics card.  Mesa has the
// same driver here as in Vesper, virgl, and speaks with a socket instead of the kernel ("vtest"): no machine is needed, and nothing is slow.
// Needs Mesa (apt-get install libegl1 libgl1 libgles2 libegl-dev libgl-dev libgles-dev).  Without COMMAND, or - and
// a name: gltest, compared with what this computer's Mesa draws by itself.
//   GLDEBUG=1  look for errors after every draw      TRACE=, WITHOUT=, ANGLE=, WEB=  as for local.js
const fs = require('fs'), os = require('os'), path = require('path'), { spawn, execFileSync } = require('child_process'), E = process.env;
const { create, gpu } = require('./webgl.js'), { record } = require('./trace.js'), gl = create({ without: (E.WITHOUT || '').split(',') }), N = gl.native, { Gpu } = gpu(E.WEB);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-')), name = path.join(dir, 's'), listen = N.serve(name); process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
let cmd = process.argv.slice(2), out = 'inherit'; if (!cmd.length || cmd[0] === '-') { const bin = path.join(dir, 'gltest'); execFileSync('cc', ['-O1', '-w', '-o', bin, path.join(__dirname, 'gltest.c'), '-lEGL', '-lGL', '-lm'], { stdio: 'inherit' }); cmd = [bin, ...cmd.slice(1)]; out = fs.openSync(path.join(dir, 'out'), 'w'); fs.writeFileSync(path.join(dir, 'native'), execFileSync(bin, cmd.slice(1), { env: { ...E, LIBGL_ALWAYS_SOFTWARE: '1' }, stdio: ['ignore', 'pipe', 'ignore'] })); }
const child = spawn(cmd[0], cmd.slice(1), { stdio: ['ignore', out, 'inherit'], env: { ...E, LIBGL_ALWAYS_SOFTWARE: '1', GALLIUM_DRIVER: 'virpipe', VTEST_SOCKET_NAME: name, MESA_SHADER_CACHE_DISABLE: '1' } });
child.on('exit', code => {
  if (out === 'inherit') process.exit(code ?? 1); const f = path.join(dir, 'out'); if (E.OUT) fs.copyFileSync(f, E.OUT); let r = { code: 0 };
  try { console.log(execFileSync('python3', [path.join(__dirname, 'compare.py'), path.join(dir, 'native'), f]).toString()); } catch (e) { console.log(String(e.stdout)); r.code = 1; } console.log(`gpu: ${JSON.stringify({ draws: card.draws, programs: card.compiled })}, the program ended with ${code}`); process.exit(r.code || (code ? 1 : 0));
});
let card; const memory = new Map(), u32 = n => new Uint32Array(n);
function answer(fd, id, w) { const h = u32(2 + w.length); h[0] = w.length; h[1] = id; h.set(w, 2); N.put(fd, h, h.byteLength); }
function serve(fd) {
  // the card: a context for every connection, and what the program has attached to a resource is a file that both have in their memory
  const g = card = new Gpu({ buffer: new SharedArrayBuffer(1 << 16) }, gl.canvas, gl, { irq() {}, log: s => console.log(s.slice(0, +E.LONG || 1500)) }); g.debug = !!E.GLDEBUG;
  g.mem = (r, off, n, align, to, at) => { const m = memory.get(r.id), b = m ? new Uint8Array(m, off, Math.max(0, Math.min(n, m.byteLength - off))) : new Uint8Array(0); if (!to) return b; to.set(b, at); return b.length; }; g.put = (r, off, b) => { const m = memory.get(r.id); if (m && off < m.byteLength) new Uint8Array(m).set(b.subarray(0, m.byteLength - off), off); };
  if (E.TRACE) record(g, E.TRACE); g.ctxs.set(1, { subs: new Map([[0, g.newSub()]]), sub: 0 }); const h = u32(2), ready = () => { while (g.waits.length) g.poll(); };
  while (N.get(fd, h, 8) === 8) {
    const [n, id] = h, w = u32(id === 8 ? n + 3 >> 2 : n); if (n) N.get(fd, w, id === 8 ? n : n * 4);
    if (id === 1 || id === 9) { const c = g.caps(), b = new Uint8Array(id === 1 ? 308 : c.length); b.set(c.subarray(0, b.length)); if (id === 9) { const x = u32(2); x[0] = b.length + 1; x[1] = 2; N.put(fd, x, 8); } else { const x = u32(2); x[0] = b.length + 1; x[1] = 1; N.put(fd, x, 8); } N.put(fd, b, b.length); }
    else if (id === 10) answer(fd, 10, []); else if (id === 11) answer(fd, 11, [2]); else if (id === 7) { ready(); answer(fd, 7, [0]); }
    else if (id === 12) { const [r, target, format, bind, W, H, d, layers, level, samples, size] = w; g.create(r, { target, format, bind, w: W, h: H, d, layers, levels: level + 1, samples }); const x = g.res.get(r); if (size) { memory.set(r, N.share(fd, size)); x.pages = [{ o: 0, a: 0, n: size }]; x.room = size; } }
    else if (id === 3) { g.destroy(w[0]); memory.delete(w[0]); }
    else if (id === 13 || id === 14) { const r = g.res.get(w[0]), box = { x: w[2], y: w[3], z: w[4], w: w[5], h: w[6], d: w[7] }; if (r) (id === 14 ? g.upload : g.download).call(g, r, w[1], box, 0, 0, r, w[9]); }
    else if (id === 6) { try { g.submit(1, w); } catch (e) { console.log('error', e.stack.slice(0, 600)); } }
    else if (id !== 8) console.log('vtest command ' + id);
  } ready(); N.close(fd);
}
setTimeout(() => { const next = () => { serve(N.accept(listen)); setTimeout(next, 5); }; next(); }, 0);
