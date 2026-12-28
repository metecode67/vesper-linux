// node tests/gl/bench.js FILE.trace...: does what a program asked the graphics card for (TRACE= in local.js) again without the machine, and says
// what our side of it costs: microseconds for every draw, and which calls of WebGL.  Drawing itself is left out: calls that only pass something on do nothing.
//   WEB=DIR,DIR  web/ of other versions, one after the other      REAL=1  with the drawing      CALLS=n  how many calls to list      TIMES=n  the best of so many
const fs = require('fs'), { create, gpu } = require('./webgl.js'), { read } = require('./trace.js'), E = process.env, { performance: P } = require('perf_hooks');
const QUIET = /^(draw|multiDraw|uniform|bind(?!Attrib)|vertex|enable|disable|blend|depth|stencil|scissor|viewport|buffer|texSub|compressedTexSub|texStorage|texParameter|clear|blit|sampler|cull|front|polygon|colorMask|active|useProgram|pixelStore|framebuffer|renderbuffer|flush|readBuffer|readPixels|begin|end|copy|provoking|invalidate)/;
const real = create({ pictures: false });
const quiet = (gl, count) => { const r = Object.create(null), wrap = o => { const x = {}; for (const k in o) x[k] = typeof o[k] !== 'function' || !QUIET.test(k) ? o[k] : count ? (...a) => { count[k] = (count[k] || 0) + 1; } : () => {}; return x; }; Object.assign(r, wrap(gl)); r.checkFramebufferStatus = () => gl.FRAMEBUFFER_COMPLETE; r.getExtension = n => { const e = gl.getExtension(n); return e && wrap(e); }; r.getQueryParameter = () => true; r.canvas = gl.canvas; return r; };
const cards = {};                      // one of each for all the times, so that it is the compiled code that is measured
function play(web, records, gl, half) {
  const { Gpu } = cards[web] ||= gpu(web), memory = { buffer: new SharedArrayBuffer(1 << 26) }, g = new Gpu(memory, real.canvas, gl, { irq() {}, log: s => console.log('  ' + s.slice(0, 300)) }), IN = 65536, OUT = 4096; let next = [], t = 0, at = 0; const u8 = g.u8;
  g.mem = (r, off, n, align, to, at) => { const b = next.shift() || new Uint8Array(0); if (!to) return b; to.set(b.length > n ? b.subarray(0, n) : b, at); return Math.min(b.length, n); }; g.pace = () => {}; const n = records.length; let i = 0;
  const run = to => { while (i < to) { const { kind, b } = records[i++]; if (kind === 3) { g.picture(b[0] | b[1] << 8 | b[2] << 16 | b[3] << 24, b[4]); continue; } if (kind !== 1) continue; next = []; while (i < n && records[i].kind === 2) next.push(records[i++].b); u8.set(b, IN); g.command([IN, b.length], [OUT, 8192]); } };
  run(half); const d0 = g.draws || 0, c0 = g.compiled || 0; if (gl.count) for (const k in gl.count) gl.count[k] = 0; t = P.now(); run(n); t = P.now() - t; return { t, draws: g.draws - d0, all: g.draws, compiled: g.compiled - c0, g };
}
// The time begins with the second half of the batches: by then the shaders are compiled
function middle(records) {
  const per = records.map(({ kind, b }) => { if (kind !== 1 || b.length < 32) return 0; const w = new Uint32Array(b.buffer, b.byteOffset, b.length >> 2); let n = 0; if (w[0] === 0x207) for (let p = 8; p < w.length; p += (w[p] >>> 16) + 1) if ((w[p] & 255) === 8) n++; return n; }), all = per.reduce((a, b) => a + b, 0);
  let n = 0, i = 0; while (i < per.length && n < all / 2) n += per[i++]; while (i < records.length && records[i].kind === 2) i++; return i;
}
for (const file of process.argv.slice(2)) {
  const records = read(fs.readFileSync(file)), half = middle(records); console.log(file.replace(/.*\//, ''));
  for (const web of (E.WEB || require('path').join(__dirname, '../../web')).split(',')) {
    if (E.REAL) { const r = play(web, records, real, half); console.log(`  ${web}: with drawing ${(r.t / r.draws * 1000).toFixed(1)} us per draw`); real.finish(); continue; }
    const count = {}, c = Object.assign(quiet(real, count), { count }), r0 = play(web, records, c, half); let best = 1e9; for (let k = 0; k < (+E.TIMES || 8); k++) best = Math.min(best, play(web, records, quiet(real), half).t);
    const l = Object.entries(count).sort((a, b) => b[1] - a[1]), sum = l.reduce((s, x) => s + x[1], 0); console.log(`  ${web.replace(/.*\/(?=.*\/)/, '')}: ${(best / r0.draws * 1000).toFixed(2)} us per draw (${r0.draws} draws, ${best.toFixed(1)} ms, ${r0.compiled} programs), ${(sum / r0.draws).toFixed(1)} calls per draw: ${l.slice(0, +E.CALLS || 14).map(([k, n]) => `${k} ${(n / r0.draws).toFixed(2)}`).join(', ')}`);
  }
}
process.exit(0);
