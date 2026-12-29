// The other side of the machine's graphics card (kernel/arch/wasm/drivers/gpu.c): virtio-gpu with the "virgl" command stream of
// Mesa, carried out with WebGL2.  Pictures go to the page's canvases without passing through the machine's memory.
//
// Colours are stored in the order in which the machine has them in memory.  Where that is not red, green, blue, alpha, the
// shaders swap (fmt.s: how to read what is stored, fmt.o: how to write it), so nothing has to be converted on the way.
const GpuFormats = gl => {
  const F = new Map(), A = {}, ext = n => gl.getExtension(n);
  // number, internal format, format, type, bytes, { s, o, k: f i u d, r: can be drawn to, x: alpha is always 1, c: [from, to] }
  const add = (n, i, f, t, b, m = {}) => { if (i) F.set(n, { n, i, f, t, b, bw: 1, bh: 1, s: 'xyzw', o: '', k: 'f', r: true, ...m }); };
  const { RGBA, RED, RG, RGB, RGBA_INTEGER, RED_INTEGER, RG_INTEGER, UNSIGNED_BYTE: UB, BYTE, UNSIGNED_SHORT: US, SHORT, UNSIGNED_INT: UI, INT, FLOAT, HALF_FLOAT: HF, DEPTH_COMPONENT: DC, DEPTH_STENCIL: DS } = gl;
  const cbf = ext('EXT_color_buffer_float'), n16 = ext('EXT_texture_norm16'); ext('OES_texture_float_linear'); ext('EXT_float_blend');
  add(1, gl.RGBA8, RGBA, UB, 4, { s: 'zyxw', o: 'zyxw' }); add(2, gl.RGBA8, RGBA, UB, 4, { s: 'zyx1', o: 'zyxw', x: 1 }); add(67, gl.RGBA8, RGBA, UB, 4); add(134, gl.RGBA8, RGBA, UB, 4, { s: 'xyz1', x: 1 });
  add(3, gl.RGBA8, RGBA, UB, 4, { s: 'yzwx', r: false }); add(4, gl.RGBA8, RGBA, UB, 4, { s: 'yzw1', r: false }); add(121, gl.RGBA8, RGBA, UB, 4, { s: 'wzyx', r: false }); add(68, gl.RGBA8, RGBA, UB, 4, { s: 'wzy1', r: false });
  for (const [n, s, o, x] of [[104, 'xyzw', ''], [230, 'xyz1', '', 1], [100, 'zyxw', 'zyxw'], [101, 'zyx1', 'zyxw', 1]]) add(n, gl.SRGB8_ALPHA8, RGBA, UB, 4, { s, o, x, srgb: 1 });
  add(64, gl.R8, RED, UB, 1, { s: 'x001' }); add(65, gl.RG8, RG, UB, 2, { s: 'xy01' }); add(9, gl.R8, RED, UB, 1, { s: 'xxx1', o: 'xxxx' }); add(10, gl.R8, RED, UB, 1, { s: '000x', o: 'wwww', a: 1 }); add(12, gl.RG8, RG, UB, 2, { s: 'xxxy', o: 'xwww', r: false }); add(170, gl.RG8, RG, UB, 2, { s: 'x00y', o: 'xwww', r: false });
  add(74, gl.R8_SNORM, RED, BYTE, 1, { s: 'x001', r: false }); add(75, gl.RG8_SNORM, RG, BYTE, 2, { s: 'xy01', r: false }); add(77, gl.RGBA8_SNORM, RGBA, BYTE, 4, { r: false }); add(229, gl.RGBA8_SNORM, RGBA, BYTE, 4, { s: 'xyz1', r: false });
  if (n16) { add(48, n16.R16_EXT, RED, US, 2, { s: 'x001' }); add(49, n16.RG16_EXT, RG, US, 4, { s: 'xy01' }); add(51, n16.RGBA16_EXT, RGBA, US, 8); add(13, n16.R16_EXT, RED, US, 2, { s: 'xxx1', r: false }); add(141, n16.R16_EXT, RED, US, 2, { s: '000x', r: false }); }
  const r = !!cbf; add(91, gl.R16F, RED, HF, 2, { s: 'x001', r }); add(92, gl.RG16F, RG, HF, 4, { s: 'xy01', r }); add(94, gl.RGBA16F, RGBA, HF, 8, { r }); add(236, gl.RGBA16F, RGBA, HF, 8, { s: 'xyz1', x: 1, r }); add(28, gl.R32F, RED, FLOAT, 4, { s: 'x001', r }); add(29, gl.RG32F, RG, FLOAT, 8, { s: 'xy01', r }); add(31, gl.RGBA32F, RGBA, FLOAT, 16, { r }); add(239, gl.RGBA32F, RGBA, FLOAT, 16, { s: 'xyz1', x: 1, r });
  add(155, gl.R16F, RED, HF, 2, { s: '000x', r: false }); add(156, gl.R16F, RED, HF, 2, { s: 'xxx1', r: false }); add(157, gl.RG16F, RG, HF, 4, { s: 'xxxy', r: false }); add(159, gl.R32F, RED, FLOAT, 4, { s: '000x', r: false }); add(160, gl.R32F, RED, FLOAT, 4, { s: 'xxx1', r: false }); add(161, gl.RG32F, RG, FLOAT, 8, { s: 'xxxy', r: false });
  const each16 = f => b => { const a = new Uint16Array(b.buffer, b.byteOffset, b.byteLength >> 1), r = new Uint16Array(a.length); for (let i = 0; i < a.length; i++) r[i] = f(a[i]); return new Uint8Array(r.buffer); };
  const c1555 = [each16(v => (v << 1 | v >> 15) & 65535), each16(v => (v >> 1 | v << 15) & 65535)], c4444 = [each16(v => (v << 4 | v >> 12) & 65535), each16(v => (v >> 4 | v << 12) & 65535)];
  add(7, gl.RGB565, RGB, gl.UNSIGNED_SHORT_5_6_5, 2, { s: 'xyz1' }); add(5, gl.RGB5_A1, RGBA, gl.UNSIGNED_SHORT_5_5_5_1, 2, { c: c1555 }); add(122, gl.RGB5_A1, RGBA, gl.UNSIGNED_SHORT_5_5_5_1, 2, { s: 'xyz1', x: 1, c: c1555 }); add(6, gl.RGBA4, RGBA, gl.UNSIGNED_SHORT_4_4_4_4, 2, { c: c4444 }); add(135, gl.RGBA4, RGBA, gl.UNSIGNED_SHORT_4_4_4_4, 2, { s: 'xyz1', x: 1, c: c4444 });
  const U2 = gl.UNSIGNED_INT_2_10_10_10_REV; add(8, gl.RGB10_A2, RGBA, U2, 4); add(131, gl.RGB10_A2, RGBA, U2, 4, { s: 'zyxw', o: 'zyxw' }); add(233, gl.RGB10_A2, RGBA, U2, 4, { s: 'zyx1', o: 'zyxw', x: 1 }); add(308, gl.RGB10_A2, RGBA, U2, 4, { s: 'xyz1', x: 1 }); add(253, gl.RGB10_A2UI, RGBA_INTEGER, U2, 4, { k: 'u' }); add(225, gl.RGB10_A2UI, RGBA_INTEGER, U2, 4, { k: 'u', s: 'zyxw', o: 'zyxw' });
  add(124, gl.R11F_G11F_B10F, RGB, gl.UNSIGNED_INT_10F_11F_11F_REV, 4, { s: 'xyz1', r }); add(125, gl.RGB9_E5, RGB, gl.UNSIGNED_INT_5_9_9_9_REV, 4, { s: 'xyz1', r: false });
  const int = (n, bits, k, t) => { const S = k === 'u' ? 'UI' : 'I'; add(n, gl['R' + bits + S], RED_INTEGER, t, bits / 8, { k, s: 'x001' }); add(n + 1, gl['RG' + bits + S], RG_INTEGER, t, bits / 4, { k, s: 'xy01' }); add(n + 3, gl['RGBA' + bits + S], RGBA_INTEGER, t, bits / 2, { k }); };
  int(177, 8, 'u', UB); int(181, 8, 'i', BYTE); int(185, 16, 'u', US); int(189, 16, 'i', SHORT); int(193, 32, 'u', UI); int(197, 32, 'i', INT);
  const rot = [b => { const a = new Uint32Array(b.buffer, b.byteOffset, b.byteLength >> 2), r = new Uint32Array(a.length); for (let i = 0; i < a.length; i++) r[i] = a[i] << 8 | a[i] >>> 24; return new Uint8Array(r.buffer); }];
  add(16, gl.DEPTH_COMPONENT16, DC, US, 2, { k: 'd', s: 'xxxx' }); add(18, gl.DEPTH_COMPONENT32F, DC, FLOAT, 4, { k: 'd', s: 'xxxx' }); add(21, gl.DEPTH24_STENCIL8, DS, gl.UNSIGNED_INT_24_8, 4, { k: 'd', s: 'xxxx', st: 1, c: rot }); add(19, gl.DEPTH24_STENCIL8, DS, gl.UNSIGNED_INT_24_8, 4, { k: 'd', s: 'xxxx', st: 1, c: rot }); add(126, gl.DEPTH32F_STENCIL8, DS, gl.FLOAT_32_UNSIGNED_INT_24_8_REV, 8, { k: 'd', s: 'xxxx', st: 1 });
  const cmp = (n, i, b, m = {}) => add(n, i, 0, 0, b, { bw: 4, bh: 4, z: 1, r: false, ...m }), s3 = ext('WEBGL_compressed_texture_s3tc'), s3s = ext('WEBGL_compressed_texture_s3tc_srgb'), rg = ext('EXT_texture_compression_rgtc'), bp = ext('EXT_texture_compression_bptc'), et = ext('WEBGL_compressed_texture_etc');
  if (s3) { cmp(105, s3.COMPRESSED_RGB_S3TC_DXT1_EXT, 8, { s: 'xyz1' }); cmp(106, s3.COMPRESSED_RGBA_S3TC_DXT1_EXT, 8); cmp(107, s3.COMPRESSED_RGBA_S3TC_DXT3_EXT, 16); cmp(108, s3.COMPRESSED_RGBA_S3TC_DXT5_EXT, 16); }
  if (s3s) { cmp(109, s3s.COMPRESSED_SRGB_S3TC_DXT1_EXT, 8, { s: 'xyz1', srgb: 1 }); cmp(110, s3s.COMPRESSED_SRGB_ALPHA_S3TC_DXT1_EXT, 8, { srgb: 1 }); cmp(111, s3s.COMPRESSED_SRGB_ALPHA_S3TC_DXT3_EXT, 16, { srgb: 1 }); cmp(112, s3s.COMPRESSED_SRGB_ALPHA_S3TC_DXT5_EXT, 16, { srgb: 1 }); }
  if (rg) { cmp(113, rg.COMPRESSED_RED_RGTC1_EXT, 8, { s: 'x001' }); cmp(114, rg.COMPRESSED_SIGNED_RED_RGTC1_EXT, 8, { s: 'x001' }); cmp(115, rg.COMPRESSED_RED_GREEN_RGTC2_EXT, 16, { s: 'xy01' }); cmp(116, rg.COMPRESSED_SIGNED_RED_GREEN_RGTC2_EXT, 16, { s: 'xy01' }); }
  if (bp) { cmp(255, bp.COMPRESSED_RGBA_BPTC_UNORM_EXT, 16); cmp(256, bp.COMPRESSED_SRGB_ALPHA_BPTC_UNORM_EXT, 16, { srgb: 1 }); cmp(257, bp.COMPRESSED_RGB_BPTC_SIGNED_FLOAT_EXT, 16, { s: 'xyz1' }); cmp(258, bp.COMPRESSED_RGB_BPTC_UNSIGNED_FLOAT_EXT, 16, { s: 'xyz1' }); }
  if (et) { cmp(226, et.COMPRESSED_RGB8_ETC2, 8, { s: 'xyz1' }); cmp(269, et.COMPRESSED_RGB8_ETC2, 8, { s: 'xyz1' }); cmp(270, et.COMPRESSED_SRGB8_ETC2, 8, { s: 'xyz1', srgb: 1 }); cmp(273, et.COMPRESSED_RGBA8_ETC2_EAC, 16); cmp(274, et.COMPRESSED_SRGB8_ALPHA8_ETC2_EAC, 16, { srgb: 1 }); }
  // vertices: number -> [components, type, normalized, integer, bytes, red and blue swapped]
  const V = A.vertex = new Map(), v = (n, c, t, z, norm, int, sw) => V.set(n, { c, t, norm: !!norm, int: int || '', b: c * z, a: z, sw: !!sw });
  for (let c = 1; c <= 4; c++) { v(27 + c, c, FLOAT, 4); v(90 + c, c, HF, 2); v(47 + c, c, US, 2, 1); v(51 + c, c, US, 2); v(55 + c, c, SHORT, 2, 1); v(59 + c, c, SHORT, 2); v(63 + c, c, UB, 1, 1); v(68 + c, c, UB, 1); v(73 + c, c, BYTE, 1, 1); v(81 + c, c, BYTE, 1); v(35 + c, c, UI, 4); v(43 + c, c, INT, 4);
    v(176 + c, c, UB, 1, 0, 'u'); v(180 + c, c, BYTE, 1, 0, 'i'); v(184 + c, c, US, 2, 0, 'u'); v(188 + c, c, SHORT, 2, 0, 'i'); v(192 + c, c, UI, 4, 0, 'u'); v(196 + c, c, INT, 4, 0, 'i'); }
  v(1, 4, UB, 1, 1, '', 1); const P = (n, t, norm, sw) => V.set(n, { c: 4, t, norm, int: '', b: 4, a: 4, sw }); P(8, U2, true, false); P(123, U2, false, false); P(131, U2, true, true); P(173, gl.INT_2_10_10_10_REV, true, false); P(172, gl.INT_2_10_10_10_REV, false, false); P(176, gl.INT_2_10_10_10_REV, true, true);
  A.tex = F; return A;
};

class Gpu {
  static create(memory, o) {
    // First the fast card, if there are two.  Gpu.why: what the settings say if there is none
    for (const powerPreference of ['high-performance', 'default']) try {
      const c = new OffscreenCanvas(1, 1), gl = c.getContext('webgl2', { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference }); if (gl) return new Gpu(memory, c, gl, o);
    } catch (e) { Gpu.why = `${e.name}: ${e.message}`; o.log(`gpu: ${e.stack}`); }
    return null;
  }
  constructor(memory, canvas, gl, { irq, log }) {
    Object.assign(this, { canvas, gl, irq, log }); this.u8 = new Uint8Array(memory.buffer); this.u16 = new Uint16Array(memory.buffer); this.u32 = new Uint32Array(memory.buffer); this.dv = new DataView(memory.buffer);
    this.q = []; this.res = new Map(); this.ctxs = new Map(); this.stage = new Uint8Array(1 << 20); this.warned = new Set(); this.extra = 0; this.waits = []; this.held = []; this.frames = []; this.gone = 0; this.setup();
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.lost = true; }); canvas.addEventListener('webglcontextrestored', () => { this.lost = false; this.vao = null; this.setup(); this.rebuild(); this.onreset && this.onreset(); });
  }
  setup() {
    const gl = this.gl; this.fmts = GpuFormats(gl);
    const info = gl.getExtension('WEBGL_debug_renderer_info'), g = p => gl.getParameter(p); this.name = String(g(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)).replace(/^ANGLE \((.*)\)$/, '$1');
    this.lim = { tex: g(gl.MAX_TEXTURE_SIZE), t3: g(gl.MAX_3D_TEXTURE_SIZE), cube: g(gl.MAX_CUBE_MAP_TEXTURE_SIZE), layers: g(gl.MAX_ARRAY_TEXTURE_LAYERS), draw: Math.min(8, g(gl.MAX_DRAW_BUFFERS), g(gl.MAX_COLOR_ATTACHMENTS)), attr: Math.min(16, g(gl.MAX_VERTEX_ATTRIBS)), vtex: g(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS), ftex: Math.min(16, g(gl.MAX_TEXTURE_IMAGE_UNITS)), units: g(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS), ubo: g(gl.MAX_UNIFORM_BLOCK_SIZE), uoff: Math.max(256, g(gl.UNIFORM_BUFFER_OFFSET_ALIGNMENT)), uvec: Math.min(g(gl.MAX_VERTEX_UNIFORM_VECTORS), g(gl.MAX_FRAGMENT_UNIFORM_VECTORS)), point: g(gl.ALIASED_POINT_SIZE_RANGE)[1], line: g(gl.ALIASED_LINE_WIDTH_RANGE)[1], vary: g(gl.MAX_VARYING_VECTORS) };
    this.multi = gl.getExtension('WEBGL_multi_draw');
    const an = gl.getExtension('EXT_texture_filter_anisotropic'); this.aniso = an ? g(an.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : 1; this.anisoP = an && an.TEXTURE_MAX_ANISOTROPY_EXT; this.idb = gl.getExtension('OES_draw_buffers_indexed'); this.pmode = gl.getExtension('WEBGL_polygon_mode'); this.clampZ = gl.getExtension('EXT_depth_clamp'); this.poc = gl.getExtension('EXT_polygon_offset_clamp'); this.pv = gl.getExtension('WEBGL_provoking_vertex'); this.bfe = gl.getExtension('WEBGL_blend_func_extended');
    this.shaders = new Map(); this.programs = new Map(); this.fbos = new Map(); this.samplers = new Map(); this.reset();
  }
  warn(k, ...a) { if (!this.warned.has(k)) { this.warned.add(k); this.log(`gpu: ${k} ${a.join(' ')}`); } }
  reset() {                            // what WebGL has at the moment, as far as we know
    const gl = this.gl; this.now = { prog: null, fbo: undefined, units: [], samp: [], cap: new Map(), attr: [], same: [], vp: null, sc: null, ub: [], ab: null, ib: null }; gl.bindVertexArray(this.vao ||= gl.createVertexArray()); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.pixelStorei(gl.PACK_ALIGNMENT, 1); gl.disable(gl.DITHER); gl.enable(gl.SCISSOR_TEST);
  }
  // Everything anew in WebGL: after a reset of the real card, or in a machine that was loaded.  Textures are empty then.
  rebuild() {
    for (const m of [this.shaders, this.programs, this.fbos, this.samplers]) m.clear(); this.own = this.quads = this.dummies = this.vao = this.ibo = this.expanded = this.zero = this.turns = this.feeds = this.spell = null; this.ring = []; this.frames = []; this.attrs = 0; this.reset();
    for (const r of [...this.res.values()]) if (r.id < 0) this.res.delete(r.id); else { r.other = r.packs = r.tbo = r.turns = r.part = r.mirror = r.far = null; if (r.target) this.texture(r); else r.gl = {}; }
    for (const c of this.ctxs.values()) for (const s of c.subs.values()) { s.fbd = s.prog = s.view = null; s.qs = []; for (const o of s.objs.values()) o.x = null; for (const l of s.st.cb) for (const x of l) if (x) x.gl = null; }
  }
  // ------------------------------------------------------------ in a saved machine
  async idle() { while (this.waits.length || this.held.length) await new Promise(r => setTimeout(r, 2)); }
  static levels(r, f) { for (let l = 0; l < r.levels; l++) { const [w, h] = Gpu.dims(r, l), n = r.target === 3 ? Math.max(1, r.d >> l) : r.deep; for (let z = 0; z < n; z++) f(l, { x: 0, y: 0, z, w, h, d: 1 }); } }
  save() {                             // everything as numbers and bytes, see flat.js
    const but = (o, ...no) => Object.fromEntries(Object.entries(o).filter(([k]) => !no.includes(k))), res = [], lost = this.lost;
    for (const r of this.res.values()) if (r.id >= 0) {
      const x = { id: r.id, target: r.target, format: r.format, bind: r.bind, w: r.w, h: r.h, d: r.d, layers: r.layers, levels: r.levels, samples: r.samples, pages: r.pages, room: r.room };
      if (!r.target) { if (!lost) this.near(r); x.data = r.data; } else if (r.f.n !== 126 && !lost) { x.tex = []; Gpu.levels(r, (l, box) => x.tex.push(this.read(r, l, box))); } res.push(x);
    }
    const ctxs = [...this.ctxs].map(([id, c]) => ({ id, sub: c.sub, subs: [...c.subs].map(([k, s]) => ({ k, st: { ...s.st, cb: s.st.cb.map(l => l.map(x => x && but(x, 'gl', 'i', 'source'))) }, objs: [...s.objs.values()].map(o => but(o, 'tgsi', 'x', 'vf', 'parts')) })) }));
    return { q: this.q, res, ctxs };
  }
  load(x) {
    this.q = x.q.map(q => q || undefined);
    for (const { pages, room, data, tex, ...o } of x.res) { this.create(o.id, o); const r = this.res.get(o.id); r.pages = pages; r.room = room; if (data) r.data.set(data); if (tex) { let i = 0; Gpu.levels(r, (l, box) => { if (tex[i]) this.write(r, l, box, this.layout(r, l, box, 0, 0), tex[i]); i++; }); } }
    for (const c of x.ctxs) this.ctxs.set(c.id, { sub: c.sub, subs: new Map(c.subs.map(s => { const n = this.newSub(); Object.assign(n.st, s.st); for (const l of n.st.cb) for (const x of l) if (x) x.ver = ++n.cver; for (const o of s.objs) n.objs.set(o.id, o); return [s.k, n]; })) });
  }
  // ------------------------------------------------------------ what the machine has to wait for
  // The card does its work later than we ask for it.  Where that matters -- answers to questions, too many pictures on their way --
  // the machine does not hear that its commands are done until test() is true.
  later(test) { this.waits.push({ test, until: performance.now() + 300 }); this.timer ||= setTimeout(() => this.poll(), 0); }
  poll() {
    this.timer = 0; const now = performance.now(); this.waits = this.waits.filter(w => !w.test(this.lost || now > w.until)); if (this.waits.length) { this.timer = setTimeout(() => this.poll(), 1); return; }
    const h = this.held; this.held = []; for (const x of h) this.done(...x); if (h.length) this.irq();
  }
  pace() {                             // a picture was made: go on only when the one of 40 ms ago is finished
    const { gl, frames } = this, now = performance.now(), ok = f => gl.getSyncParameter(f.s, gl.SYNC_STATUS) === gl.SIGNALED; while (frames.length && ok(frames[0])) gl.deleteSync(frames.shift().s);
    frames.push({ s: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), t: now }); gl.flush(); const f = frames[0]; if (now - f.t > 40) this.later(late => late || !frames.includes(f) || ok(f));
  }
  // ------------------------------------------------------------ rings
  capsets() { return 2; }
  queue(i, size, desc, avail, used) { if (i > 1) { this.q = []; this.held = []; return; } this.q[i] = { size, desc, avail, used, last: 0 }; }
  notify(i) {
    const q = this.q[i], { u16, u32 } = this; if (!q) return; let any = false;
    // Command completion retains the descriptor head and byte count only.
    // Reuse the scatter lists, without including them in saved queues.
    const rd = this.readList ||= [], wr = this.writeList ||= [];
    while (q.last !== u16[q.avail + 2 >>> 1]) {
      const head = u16[q.avail + 4 + (q.last & q.size - 1) * 2 >>> 1];
      rd.length = wr.length = 0;
      let table = q.desc, d = head;
      for (let n = 0; n < 4096; n++) {
        const p = table + d * 16, addr = u32[p >>> 2], len = u32[p + 8 >>> 2], fl = u16[p + 12 >>> 1];
        if (fl & 4) { table = addr; d = 0; continue; }
        (fl & 2 ? wr : rd).push(addr, len); if (!(fl & 1)) break; d = u16[p + 14 >>> 1];
      }
      let n = 0; try { n = i ? 0 : this.command(rd, wr); } catch (e) { this.warn('error ' + e.message, (e.stack || '').split('\n').slice(1, 4).join(' < ')); n = this.reply(wr, rd, 0x1100); }
      q.last = q.last + 1 & 65535; if (this.waits.length && !i) this.held.push([i, head, n]); else { this.done(i, head, n); any = true; }
    }
    if (any) this.irq();
  }
  done(i, head, n) { const q = this.q[i], { u16, u32 } = this; if (!q) return; const at = q.used + 4 + (u16[q.used + 2 >>> 1] & q.size - 1) * 8; u32[at >>> 2] = head; u32[at + 4 >>> 2] = n; u16[q.used + 2 >>> 1]++; }
  reply(wr, rd, type) { const w = wr[0] >>> 2, r = rd[0] >>> 2; if (!wr.length) return 0; this.u32[w] = type; const f = this.u32[r + 1]; this.u32[w + 1] = f & 3; this.u32[w + 2] = this.u32[r + 2]; this.u32[w + 3] = this.u32[r + 3]; this.u32[w + 4] = this.u32[r + 4]; this.u32[w + 5] = this.u32[r + 5]; return 24; }
  gather(rd, skip) {                   // consumed synchronously by command() and submit()
    let i = 0;
    while (i < rd.length && skip >= rd[i + 1]) { skip -= rd[i + 1]; i += 2; }
    if (i >= rd.length) return new Uint8Array(0);
    const start = rd[i] + skip;
    let size = rd[i + 1] - skip, contiguous = true;
    if (start + size > this.u8.length) throw new Error('invalid GPU descriptor');
    for (let k = i + 2; k < rd.length; k += 2) {
      if (rd[k] + rd[k + 1] > this.u8.length) throw new Error('invalid GPU descriptor');
      if (rd[k] !== start + size) contiguous = false;
      size += rd[k + 1];
    }
    if (contiguous && !(start & 3)) return this.u8.subarray(start, start + size);
    // Keep command bytes separate from the scratch area used by texture transfers inside a draw.
    let buf = this.commands;
    if (size > 1048576) buf = new Uint8Array(size);
    else if (!buf || buf.length < size) buf = this.commands = new Uint8Array(Math.min(1048576, Math.max(4096, size * 2)));
    let at = 0;
    // A fragmented submission often still includes long runs of adjoining
    // pages. Make one typed view and one copy per run.
    let base = start, end = rd[i] + rd[i + 1];
    for (let k = i + 2; k < rd.length; k += 2) {
      if (rd[k] !== end) {
        buf.set(this.u8.subarray(base, end), at);
        at += end - base; base = rd[k];
      }
      end = rd[k] + rd[k + 1];
    }
    buf.set(this.u8.subarray(base, end), at);
    return buf.subarray(0, size);
  }
  command(rd, wr) {
    let h = rd[0] >>> 2, u = this.u32;
    if (rd[0] & 3 || rd[1] < 64 && rd.length > 2 && (rd[1] < 32 || u[h] !== 0x207)) {
      const a = this.gather(rd, 0);
      u = new Uint32Array(a.buffer, a.byteOffset, a.length >> 2); h = 0;
    }
    const type = u[h], ctx = u[h + 4], p = h + 6;
    switch (type) {
      case 0x207: {
        const n = u[p], bytes = this.gather(rd, 32);
        if (n == null || n > bytes.length || n % 4) throw new Error('invalid 3D command size');
        this.submit(ctx, new Uint32Array(bytes.buffer, bytes.byteOffset, n / 4));
        break;
      }
      case 0x204: this.create(u[p], { target: u[p + 1], format: u[p + 2], bind: u[p + 3], w: u[p + 4], h: u[p + 5], d: u[p + 6], layers: u[p + 7], levels: u[p + 8] + 1, samples: u[p + 9] }); break;
      case 0x101: this.create(u[p], { target: 2, format: u[p + 1], bind: 2, w: u[p + 2], h: u[p + 3], d: 1, layers: 1, levels: 1 }); break;
      case 0x102: this.destroy(u[p]); break;
      case 0x106: { const r = this.res.get(u[p]), n = u[p + 1], e = this.gather(rd, 32), v = new DataView(e.buffer, e.byteOffset, e.length); if (r) { r.pages = []; let o = 0; for (let i = 0; i < n; i++) { const a = v.getUint32(i * 16, true), l = v.getUint32(i * 16 + 8, true), last = r.pages[r.pages.length - 1]; if (last && last.a + last.n === a) last.n += l; else r.pages.push({ o, a, n: l }); o += l; } r.room = o; } break; }
      case 0x107: { const r = this.res.get(u[p]); if (r) { r.pages = []; r.room = 0; } break; }
      case 0x205: case 0x206: { const r = this.res.get(u[p + 8]), box = { x: u[p], y: u[p + 1], z: u[p + 2], w: u[p + 3], h: u[p + 4], d: u[p + 5] }; if (r) (type === 0x205 ? this.upload : this.download).call(this, r, u[p + 9], box, u[p + 10], u[p + 11], r, u[p + 6]); break; }
      case 0x200: this.ctxs.set(ctx, { subs: new Map([[0, this.newSub()]]), sub: 0 }); break;
      case 0x201: this.ctxs.delete(ctx); this.cur = null; break;
      case 0x108: { const n = this.reply(wr, rd, 0x1102), w = (wr[0] >>> 2) + 6, i = u[p]; this.u32[w] = i + 1; this.u32[w + 1] = i + 1; this.u32[w + 2] = i ? this.caps().length : 308; return n + 16; }
      case 0x109: { this.reply(wr, rd, 0x1103); const c = this.caps(), n = Math.min(c.length, wr[1] - 24); this.u8.set(c.subarray(0, n), wr[0] + 24); return 24 + n; }
      case 0x100: { this.reply(wr, rd, 0x1101); this.u8.fill(0, wr[0] + 24, wr[0] + wr[1]); return wr[1]; }
      case 0x202: case 0x203: case 0x103: case 0x104: case 0x105: break;
      default: this.warn('command ' + type.toString(16)); this.reply(wr, rd, 0x1200); return 24;
    }
    return this.reply(wr, rd, 0x1100);
  }
  caps() {
    if (this.capsData) return this.capsData; const u = [], { lim } = this, f = new Float32Array(1), fu = new Uint32Array(f.buffer), F = (...a) => a.forEach(x => { f[0] = x; u.push(fu[0]); }), I = (...a) => u.push(...a.map(x => x >>> 0)), mask = l => { const m = new Uint32Array(16); for (const n of l) if (n < 512) m[n >> 5] |= 1 << (n & 31); u.push(...m); };
    const T = [...this.fmts.tex.values()], sampler = T.map(x => x.n), render = T.filter(x => x.r && x.k !== 'd').map(x => x.n);
    I(2); mask(sampler); mask(render); mask(T.filter(x => x.k === 'd').map(x => x.n)); mask([...this.fmts.vertex.keys()]);
    const B = 'indep_blend_enable indep_blend_func cube_map_array shader_stencil_export conditional_render start_instance primitive_restart blend_eq_sep instanceid vertex_element_instance_divisor seamless_cube_map occlusion_query timer_query streamout_pause_resume texture_multisample fragment_coord_conventions depth_clip_disable seamless_cube_map_per_texture ubo color_clamping poly_stipple mirror_clamp texture_query_lod has_fp64 has_tessellation_shaders has_indirect_draw has_sample_shading has_cull conditional_render_inverted derivative_control polygon_offset_clamp transform_feedback_overflow_query'.split(' ');
    const yes = new Set('conditional_render start_instance primitive_restart blend_eq_sep instanceid vertex_element_instance_divisor seamless_cube_map occlusion_query timer_query texture_multisample fragment_coord_conventions depth_clip_disable ubo color_clamping indep_blend_enable indep_blend_func streamout_pause_resume cube_map_array has_indirect_draw derivative_control polygon_offset_clamp'.split(' ')); I(B.reduce((m, n, i) => yes.has(n) ? m | 1 << i : m, 0));
    I(330, Math.min(2048, lim.layers), 4, 1, lim.draw, 4, 0x7f, 65536, 14, 1, 4);
    F(1, lim.point, 1, lim.point, 1, lim.line, 1, lim.line, 15); I(256, 1024, 31, lim.attr, 0, -8, 7, -8, 7, 16, lim.uoff, 256);
    const CAP = 1 << 3 /* copies between images */ | 1 << 9 /* robust */ | 1 << 13 | 1 << 15 /* sRGB per surface */ | 1 << 17 /* transfers in the stream */ | 1 << 18 | 1 << 26 /* from staging */ | 1 << 27 /* half z */; I(CAP); for (let i = 0; i < 8; i++) I(0); I(2048);
    I(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, lim.tex, lim.t3, lim.cube, 0); for (let i = 0; i < 12; i++) I(0); I(0, 0, 22); mask(sampler); mask([1, 2, 67, 134]); I(0, 1024);
    const nm = new Uint8Array(64); new TextEncoder().encodeInto(('WebGL, ' + this.name).slice(0, 60), nm); u.push(...new Uint32Array(nm.buffer)); F(this.aniso); I(16); mask(T.filter(x => this.samplesOf(x) >= 4).map(x => x.n)); for (let i = 0; i < 6; i++) I(65536); I(0); for (let i = 0; i < 128; i++) I(0); I(Math.min(65536, lim.ubo), 32, 32); for (let i = 0; i < 6; i++) I(0);
    return this.capsData = new Uint8Array(new Uint32Array(u).buffer);
  }
  // ------------------------------------------------------------ resources
  create(id, r) {
    if (this.res.has(id)) this.destroy(id);
    r.id = id; r.serial = this.serial = (this.serial || 0) + 1; r.pages = []; r.room = 0; r.ver = 0; this.res.set(id, r);
    if (!r.target) { r.data = new Uint8Array(r.w); r.gl = {}; return; }
    this.texture(r);
  }
  texture(r) {
    r.f = this.fmts.tex.get(r.format); if (!r.f) { this.warn('format ' + r.format); r.f = this.fmts.tex.get(67); } if (r.target === 1) r.h = 1; if (r.target === 6) r.h = 1;
    const gl = this.gl; r.t = r.target === 3 ? gl.TEXTURE_3D : r.target === 4 ? gl.TEXTURE_CUBE_MAP : r.target >= 6 ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D; r.tex = gl.createTexture(); this.bind(0, r.t, r.tex); r.deep = r.target === 3 ? r.d : r.target === 4 ? 6 : Math.max(1, r.layers);
    const lv = Math.min(r.levels, 1 + Math.floor(Math.log2(Math.max(r.w, r.h, r.target === 3 ? r.d : 1)))); r.levels = lv;
    if (r.t === gl.TEXTURE_3D || r.t === gl.TEXTURE_2D_ARRAY) gl.texStorage3D(r.t, lv, r.f.i, r.w, r.h, r.deep); else gl.texStorage2D(r.t, lv, r.f.i, r.w, r.h);
    r.rb = null; r.at = 0; if (r.samples > 1 && r.t === gl.TEXTURE_2D && this.samplesOf(r.f) >= 4) { r.rb = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, r.rb); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, 4, r.f.i, r.w, r.h); this.smooth = true; }
    r.base = 0; r.max = lv - 1; gl.texParameteri(r.t, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(r.t, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  }
  samplesOf(f) { const gl = this.gl; if (f.ms === undefined) { const s = (f.r || f.k === 'd') && !f.z && f.k !== 'i' && f.k !== 'u' ? gl.getInternalformatParameter(gl.RENDERBUFFER, f.i, gl.SAMPLES) : null; f.ms = s && s.length ? s[0] : 1; } return f.ms; }
  // Antialiasing: programs draw into r.rb, which has four samples, and everything else uses r.tex, their average.  r.at: 1 or 2 if only r.rb or r.tex is up to date
  average(r) {
    if (r.at !== 1) return; r.at = 0; const gl = this.gl, d = r.f.k === 'd', a = { c: d ? [] : [{ r, level: 0, z: 0 }], z: d ? { r, level: 0, z: 0 } : null }, D = this.target(a); if (!d) this.drawBuffers(D, 1, 1); const S = this.target({ c: a.c, z: a.z, ms: true }); if (!d) gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, D.o); this.cap(gl.SCISSOR_TEST, false); gl.blitFramebuffer(0, 0, r.w, r.h, 0, 0, r.w, r.h, d ? gl.DEPTH_BUFFER_BIT | (r.f.st ? gl.STENCIL_BUFFER_BIT : 0) : gl.COLOR_BUFFER_BIT, gl.NEAREST); this.now.fbo = undefined;
  }
  spread(r) {
    if (r.at !== 2) return; r.at = 0; if (r.f.k !== 'f') return; const S = this.target({ c: [{ r, level: 0, z: 0 }], z: null, ms: true }); this.drawBuffers(S, 1, 1); this.quad('texelFetch(s, ivec2(gl_FragCoord.xy), 0)', r.tex, { fbo: S.o, w: r.w, h: r.h, nearest: true });
  }
  // WebGL wants pictures and their depth to have the same size.  Otherwise a depth buffer of the right size takes the place of the big one:
  // it begins with what is in that, and until whole() what was drawn is only in there.  r.part: which one that is at the moment
  depthCopy(a, b, w, h) {
    const gl = this.gl, D = this.target({ c: [], z: b }); this.target({ c: [], z: a }); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, D.o); this.cap(gl.SCISSOR_TEST, false); gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.DEPTH_BUFFER_BIT | (a.r.f.st ? gl.STENCIL_BUFFER_BIT : 0), gl.NEAREST); this.now.fbo = undefined;
  }
  whole(r) { const s = r.part; r.part = null; if (s) this.depthCopy({ r: s.x, level: 0, z: 0 }, { r, level: s.level, z: s.z }, s.w, s.h); }
  // A program may read a picture that it draws to, or its depth.  WebGL does not let it: it gets a copy to read from
  reflect(r) {
    let t = r.mirror; if (!t) { this.create(-++this.extra, { target: r.target, format: r.format, bind: 0, w: r.w, h: r.h, d: r.d, layers: r.layers, levels: r.levels }); t = r.mirror = this.res.get(-this.extra); } if (t.like === r.ver) return; t.like = r.ver;
    if (!r.f.z) Gpu.levels(r, (l, b) => { if (r.f.k === 'd') this.depthCopy({ r, level: l, z: b.z }, { r: t, level: l, z: b.z }, b.w, b.h); else this.blitPlain(r, l, b.z, [0, 0, b.w, b.h], t, l, b.z, [0, 0, b.w, b.h], 4, this.gl.NEAREST); });
  }
  plain(r, written) { if (r.part) this.whole(r); if (r.rb) { this.average(r); if (written) r.at = 2; } }
  destroy(id) {
    const r = this.res.get(id); if (!r) return; this.res.delete(id); this.gone++; const gl = this.gl; if (r.other) for (const x of r.other.values()) this.destroy(x.id); if (r.mirror) this.destroy(r.mirror.id);
    if (r.rb) gl.deleteRenderbuffer(r.rb); if (r.tex) { gl.deleteTexture(r.tex); this.now.units.forEach((x, i) => { if (x === r.tex) this.now.units[i] = null; }); for (const [k, f] of this.fbos) if (f.on.includes(r)) { gl.deleteFramebuffer(f.o); f.dead = true; this.fbos.delete(k); this.now.fbo = undefined; } }
    if (r.gl) for (const k in r.gl) if (r.gl[k].b) { gl.deleteBuffer(r.gl[k].b); this.now.attr = []; this.now.ub = []; this.now.ab = this.now.ib = null; } if (r.packs) for (const t of r.packs.values()) { gl.deleteBuffer(t.b); this.now.attr = []; this.now.ab = null; }
    if (r.tbo) gl.deleteTexture(r.tbo.tex); if (r.turns) for (const t of r.turns.values()) { gl.deleteBuffer(t.b); this.now.ib = null; }
  }
  active(unit) { if (this.now.unit !== unit) { this.gl.activeTexture(this.gl.TEXTURE0 + unit); this.now.unit = unit; } }
  bind(unit, target, tex) { const n = this.now; if (n.units[unit] === tex) return; this.active(unit); this.gl.bindTexture(target, tex); n.units[unit] = tex; n.tx = null; }
  samp(unit, s) { const n = this.now; if (n.samp[unit] === s) return; this.gl.bindSampler(unit, s); n.samp[unit] = s; n.tx = null; }
  // Bytes [off, off + n) of what the machine attached to r: a view if they are in one piece there and `align` fits.  Or they go straight to `dest`,
  // at `start`, and the answer is how many there were
  mem(r, off, n, align = 1, dest = null, start = 0) {
    const pages = r.pages;
    n = Math.min(n, r.room - off);
    if (!pages.length || n <= 0) return dest ? 0 : new Uint8Array(0);
    let lo = 0, hi = pages.length - 1;
    while (lo < hi) {
      const mid = lo + hi + 1 >> 1;
      if (pages[mid].o <= off) lo = mid; else hi = mid - 1;
    }
    let q = pages[lo], a = q.a + off - q.o;
    if (!dest && off + n <= q.o + q.n && !(a % align)) return this.u8.subarray(a, a + n);
    if (!dest && this.stage.length < n) this.stage = new Uint8Array(Math.max(n, this.stage.length * 2));
    const out = dest || this.stage;
    for (let pos = 0; pos < n;) {
      const k = Math.min(n - pos, q.o + q.n - off - pos);
      out.set(this.u8.subarray(a, a + k), start + pos);
      pos += k;
      if (pos < n) { q = pages[++lo]; a = q.a; }
    }
    return dest ? n : out.subarray(0, n);
  }
  put(r, off, b) { const p = r.pages; let lo = 0, hi = p.length - 1, o = 0; if (hi < 0) return; const n = Math.min(b.length, r.room - off); while (lo < hi) { const m = lo + hi + 1 >> 1; if (p[m].o <= off) lo = m; else hi = m - 1; } while (o < n) { const q = p[lo++], a = q.a + off + o - q.o, k = Math.min(n - o, q.o + q.n - off - o); this.u8.set(b.subarray(o, o + k), a); o += k; } }
  static dims(r, level) { return [Math.max(1, r.w >> level), Math.max(1, r.h >> level)]; }
  layout(r, level, box, stride, ls) { const f = r.f, bx = Math.ceil(box.w / f.bw), by = Math.ceil(box.h / f.bh); if (!stride) stride = Math.ceil(Gpu.dims(r, level)[0] / f.bw) * f.b; if (!ls) ls = stride * Math.ceil(Gpu.dims(r, level)[1] / f.bh); return { bx, by, row: bx * f.b, stride, ls, all: ls * (box.d - 1) + stride * (by - 1) + bx * f.b }; }
  // from the memory that `src` has, at off; box in r
  upload(r, level, box, stride, ls, src, off, bytes) {
    if (!r.target) {
      const room = Math.min(box.w, r.w - box.x);
      if (room <= 0) return;
      const n = bytes ? Math.min(bytes.length, room) : this.mem(src, off, room, 1, r.data, box.x);
      if (bytes) r.data.set(bytes.length === n ? bytes : bytes.subarray(0, n), box.x);
      if (n) this.touch(r, box.x, box.x + n);
      return;
    }
    if (r.target === 1 || r.target === 6) { if (r.target === 6 && box.d === 1 && box.h > 1) { box = { ...box, z: box.y, d: box.h, y: 0, h: 1 }; ls = stride; } }
    if (!box.w || !box.h || !box.d || level >= r.levels) return; const l = this.layout(r, level, box, stride, ls), b = bytes || this.mem(src, off, l.all, 4); if (b.length < l.all) { if (!b.length) return; this.warn('short transfer'); return; } this.write(r, level, box, l, b);
  }
  write(r, level, box, l, b) {
    this.plain(r, true); const gl = this.gl, f = r.f; r.ver++;
    // A texture can still be bound to unit zero while a different unit is active.
    this.active(0); this.bind(0, r.t, r.tex);
    const three = r.t === gl.TEXTURE_3D || r.t === gl.TEXTURE_2D_ARRAY, cube = r.t === gl.TEXTURE_CUBE_MAP; r.gpu = false;
    if (f.z) {
      for (let z = 0; z < box.d; z++) { const t = l.stride === l.row ? b.subarray(z * l.ls, z * l.ls + l.row * l.by) : this.tight(b, z * l.ls, l), [lw, lh] = Gpu.dims(r, level), w = Math.min(box.w, lw - box.x), h = Math.min(box.h, lh - box.y); this.keep(r, level, box.z + z, box, l, t); if (three) gl.compressedTexSubImage3D(r.t, level, box.x, box.y, box.z + z, w, h, 1, f.i, t); else gl.compressedTexSubImage2D(cube ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + box.z + z : r.t, level, box.x, box.y, w, h, f.i, t); } return;
    }
    if (f.n === 126) { this.warn('depth and stencil cannot be loaded'); return; }
    let stride = l.stride, ls = l.ls;
    // A row pitch is measured in pixels and a layer pitch in whole rows in WebGL.
    // Repack only layouts we cannot express, or non-contiguous input for a format conversion.
    if (stride % f.b || box.d > 1 && ls % (three ? stride : f.b) ||
        f.c && (stride !== l.row || box.d > 1 && ls !== l.row * l.by || b.byteOffset % f.b)) {
      const layer = l.row * l.by, t = new Uint8Array(layer * box.d);
      for (let z = 0; z < box.d; z++) this.tight(b, z * ls, l, t, z * layer);
      b = t; stride = l.row; ls = layer;
    }
    if (f.c) b = f.c[0](b.subarray(0, l.row * l.by * box.d));
    const v = this.typed(f.t, b), padded = stride !== l.row, spaced = three && box.d > 1 && ls !== stride * l.by;
    if (padded) gl.pixelStorei(gl.UNPACK_ROW_LENGTH, stride / f.b);
    if (spaced) gl.pixelStorei(gl.UNPACK_IMAGE_HEIGHT, ls / stride);
    try {
      if (three) gl.texSubImage3D(r.t, level, box.x, box.y, box.z, box.w, box.h, box.d, f.f, f.t, v);
      else for (let z = 0; z < box.d; z++) gl.texSubImage2D(cube ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + box.z + z : r.t, level, box.x, box.y, box.w, box.h, f.f, f.t, z ? v.subarray(z * ls / v.BYTES_PER_ELEMENT) : v);
    } finally {
      if (spaced) gl.pixelStorei(gl.UNPACK_IMAGE_HEIGHT, 0);
      if (padded) gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    }
  }
  tight(b, at, l, t = new Uint8Array(l.row * l.by), dst = 0) {
    if (l.stride === l.row) t.set(b.subarray(at, at + l.row * l.by), dst);
    else for (let y = 0; y < l.by; y++) t.set(b.subarray(at + y * l.stride, at + y * l.stride + l.row), dst + y * l.row);
    return t;
  }
  typed(t, b) { const gl = this.gl; if (t === gl.UNSIGNED_BYTE && b instanceof Uint8Array) return b; const A = t === gl.UNSIGNED_BYTE ? Uint8Array : t === gl.BYTE ? Int8Array : t === gl.FLOAT ? Float32Array : t === gl.SHORT ? Int16Array : t === gl.INT ? Int32Array : t === gl.UNSIGNED_SHORT || t === gl.HALF_FLOAT || t === gl.UNSIGNED_SHORT_5_6_5 || t === gl.UNSIGNED_SHORT_4_4_4_4 || t === gl.UNSIGNED_SHORT_5_5_5_1 ? Uint16Array : Uint32Array; if (b.byteOffset % A.BYTES_PER_ELEMENT) b = b.slice(); return new A(b.buffer, b.byteOffset, b.byteLength / A.BYTES_PER_ELEMENT | 0); }
  keep(r, level, z, box, l, t) { const k = level + ':' + z, [w, h] = Gpu.dims(r, level), row = Math.ceil(w / r.f.bw) * r.f.b, m = (r.copy ||= new Map()).get(k) || new Uint8Array(row * Math.ceil(h / r.f.bh)); r.copy.set(k, m); if (!box.x && l.row === row) { m.set(t, box.y / r.f.bh * row); return; } for (let y = 0; y < l.by; y++) m.set(t.subarray(y * l.row, (y + 1) * l.row), (box.y / r.f.bh + y) * row + box.x / r.f.bw * r.f.b); }       // WebGL cannot read compressed textures back
  // -> the bytes of box, rows without gaps
  read(r, level, box) {
    this.plain(r);
    const gl = this.gl, f = r.f, { bx, by, row } = this.layout(r, level, box, 0, 0), out = new Uint8Array(row * by * box.d), { x, y, w, h } = box;
    for (let z = 0; z < box.d; z++) {
      const at = z * row * by; if (f.z) { const m = r.copy && r.copy.get(level + ':' + (box.z + z)), full = Math.ceil(Gpu.dims(r, level)[0] / f.bw) * f.b; if (m) for (let k = 0; k < by; k++) out.set(m.subarray((y / f.bh + k) * full + x / f.bw * f.b).subarray(0, row), at + k * row); continue; }
      if (f.k === 'd') { out.set(this.readDepth(r, level, box.z + z, x, y, w, h), at); continue; }
      this.target({ c: [{ r, level, z: box.z + z }], z: null }); gl.readBuffer(gl.COLOR_ATTACHMENT0); const o = out.subarray(at, at + row * by);
      if (f.f === gl.RGBA && (f.t === gl.UNSIGNED_BYTE || f.t === gl.UNSIGNED_INT_2_10_10_10_REV) || f.t === gl.FLOAT && f.b === 16) { gl.readPixels(x, y, w, h, f.f, f.t, this.typed(f.t, o)); continue; }
      const n = f.f === gl.RED || f.f === gl.RED_INTEGER ? 1 : f.f === gl.RG || f.f === gl.RG_INTEGER ? 2 : f.f === gl.RGB ? 3 : 4;
      if (f.k !== 'f') {
        const type = f.k === 'u' ? gl.UNSIGNED_INT : gl.INT, d = this.typed(f.t, o);
        if (n === 4 && f.t === type) { gl.readPixels(x, y, w, h, gl.RGBA_INTEGER, type, d); continue; }
        const t = f.k === 'u' ? new Uint32Array(w * h * 4) : new Int32Array(w * h * 4);
        gl.readPixels(x, y, w, h, gl.RGBA_INTEGER, type, t);
        // RGBA_INTEGER returns four components even when the guest stores a single packed word.
        if (f.t === gl.UNSIGNED_INT_2_10_10_10_REV) {
          for (let i = 0, j = 0; i < d.length; i++, j += 4) d[i] = t[j] | t[j + 1] << 10 | t[j + 2] << 20 | t[j + 3] << 30;
        } else for (let i = 0; i < w * h; i++) for (let c = 0; c < n; c++) d[i * n + c] = t[i * 4 + c];
        continue;
      }
      if (f.t === gl.UNSIGNED_BYTE) { const t = new Uint8Array(w * h * 4); gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, t); for (let i = 0; i < w * h; i++) for (let c = 0; c < n; c++) o[i * n + c] = t[i * 4 + c]; continue; }
      const t = new Float32Array(w * h * 4); gl.readPixels(x, y, w, h, gl.RGBA, f.t === gl.UNSIGNED_SHORT_5_6_5 || f.c ? gl.UNSIGNED_BYTE : gl.FLOAT, f.t === gl.UNSIGNED_SHORT_5_6_5 || f.c ? new Uint8Array(t.buffer, 0, w * h * 4) : t); const b = new Uint8Array(t.buffer), d = new Uint16Array(o.buffer, o.byteOffset, o.length >> 1);
      if (f.n === 7) for (let i = 0; i < w * h; i++) d[i] = (b[i * 4] >> 3) << 11 | (b[i * 4 + 1] >> 2) << 5 | b[i * 4 + 2] >> 3; else if (f.t === gl.UNSIGNED_SHORT_5_5_5_1) for (let i = 0; i < w * h; i++) d[i] = (b[i * 4 + 3] >> 7) << 15 | (b[i * 4] >> 3) << 10 | (b[i * 4 + 1] >> 3) << 5 | b[i * 4 + 2] >> 3; else if (f.t === gl.UNSIGNED_SHORT_4_4_4_4) for (let i = 0; i < w * h; i++) d[i] = (b[i * 4 + 3] >> 4) << 12 | (b[i * 4] >> 4) << 8 | (b[i * 4 + 1] >> 4) << 4 | b[i * 4 + 2] >> 4;
      else if (f.t === gl.FLOAT) { const e = new Float32Array(o.buffer, o.byteOffset, o.length >> 2); for (let i = 0; i < w * h; i++) for (let c = 0; c < n; c++) e[i * n + c] = t[i * 4 + c]; } else if (f.t === gl.HALF_FLOAT) for (let i = 0; i < w * h; i++) for (let c = 0; c < n; c++) d[i * n + c] = Gpu.half(t[i * 4 + c]); else if (f.t === gl.UNSIGNED_SHORT) for (let i = 0; i < w * h; i++) for (let c = 0; c < n; c++) d[i * n + c] = Math.round(t[i * 4 + c] * 65535); else this.warn('read back ' + f.n);
    }
    return out;
  }
  static half(v) { const f = Gpu.f1 ||= new Float32Array(1), u = Gpu.u1 ||= new Uint32Array(f.buffer); f[0] = v; const x = u[0], s = x >>> 16 & 0x8000, e = (x >>> 23 & 255) - 112, m = x & 0x7fffff; return e <= 0 ? e < -10 ? s : s | (m | 0x800000) >> 14 - e : e >= 31 ? s | 0x7c00 | ((x & 0x7fffffff) > 0x7f800000 ? 512 : 0) : s | e << 10 | m >> 13; }
  static float(h) { const e = h >> 10 & 31, m = h & 1023; return (h & 32768 ? -1 : 1) * (e === 31 ? m ? NaN : Infinity : e ? (1024 + m) * 2 ** (e - 25) : m * 2 ** -24); }
  download(r, level, box, stride, ls, dst, off) {
    if (!r.target) { this.near(r); this.put(dst, off, r.data.subarray(box.x, box.x + box.w)); return; } if (level >= r.levels || !box.w || !box.h || !box.d) return;
    const l = this.layout(r, level, box, stride, ls), b = this.read(r, level, box); if (l.stride === l.row && (box.d === 1 || l.ls === l.row * l.by)) { this.put(dst, off, b); return; }
    for (let z = 0; z < box.d; z++) for (let y = 0; y < l.by; y++) { const o = (z * l.by + y) * l.row; this.put(dst, off + z * l.ls + y * l.stride, b.subarray(o, o + l.row)); }
  }
  readDepth(r, level, z, x, y, w, h) {
    const gl = this.gl, t = this.scratch('depth', gl.RGBA32F, w, h); this.quad('texelFetch(s, ivec2(gl_FragCoord.xy) + ivec2(u.xy), int(u.z)).rrrr', this.flat(r, level, z, 'd'), { fbo: t.fbo, w, h, u: [x, y, this.flatLevel, 0], nearest: true });
    const d = new Float32Array(w * h * 4), f = r.f, out = new Uint8Array(w * h * f.b); gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, d); const o32 = f.b === 4 && new Uint32Array(out.buffer), of = f.b >= 4 && new Float32Array(out.buffer), o16 = new Uint16Array(out.buffer);
    for (let i = 0; i < w * h; i++) { const v = d[i * 4]; if (f.b === 2) o16[i] = Math.round(v * 65535); else if (f.n === 18) of[i] = v; else if (f.n === 126) of[i * 2] = v; else o32[i] = Math.round(v * 16777215); } return out;
  }
  // ------------------------------------------------------------ buffers: a copy here, and one in WebGL for every kind of use, which it does not let us mix
  static padded(n) { return n + 255 & ~255; }       // a block of constants in a shader has a multiple of 16 bytes, the buffer for it need not
  // l: what has changed since it went to WebGL, as up to eight ranges, in the order in which they came
  static dirty(l, a, b) {
    const n = l.length; if (n && a <= l[n - 1] && b >= l[n - 2]) { if (a < l[n - 2]) l[n - 2] = a; if (b > l[n - 1]) l[n - 1] = b; return; } if (n < 16) { l.push(a, b); return; }
    let at = 0, best = Infinity; for (let i = 0; i < n; i += 2) { const more = Math.max(b, l[i + 1]) - Math.min(a, l[i]) - (l[i + 1] - l[i]); if (more < best) { best = more; at = i; } } l[at] = Math.min(l[at], a); l[at + 1] = Math.max(l[at + 1], b);
  }
  touch(r, a, b) {
    r.ver++; if (b > r.w) b = r.w; if (a >= b) return; if (r.free && a < r.free.b && b > r.free.a) r.free = null;
    if (r.far && r.gl.v && r.gl.v.l.length > 14) this.buffer(r, 'v');    // ranges that are joined would carry old bytes over what is only in WebGL
    const { v, i, u } = r.gl; if (v) Gpu.dirty(v.l, a, b); if (i) Gpu.dirty(i.l, a, b); if (u) Gpu.dirty(u.l, a, b); if (r.tbo) Gpu.dirty(r.tbo.l, a, b); if (r.packs) for (const t of r.packs.values()) Gpu.dirty(t.l, a, b);
  }
  index(b) { if (this.now.ib !== b) { this.gl.bindBuffer(this.gl.ELEMENT_ARRAY_BUFFER, b); this.now.ib = b; } }
  buffer(r, kind) {
    if (r.far && kind !== 'v') this.near(r); let g = r.gl[kind]; if (g && !g.l.length) return g.b; const gl = this.gl, t = kind === 'i' ? gl.ELEMENT_ARRAY_BUFFER : gl.COPY_WRITE_BUFFER, first = !g; if (first) g = r.gl[kind] = { b: gl.createBuffer(), l: [] };
    const l = g.l; if (kind === 'i') this.index(g.b); else gl.bindBuffer(t, g.b);
    if (first || l[0] === 0 && l[1] === r.w) { if (kind === 'u') { gl.bufferData(t, Gpu.padded(r.w), gl.DYNAMIC_DRAW); gl.bufferSubData(t, 0, r.data); } else gl.bufferData(t, r.data, gl.DYNAMIC_DRAW); }
    else for (let i = 0; i < l.length; i += 2) gl.bufferSubData(t, l[i], r.data, l[i], l[i + 1] - l[i]); l.length = 0; return g.b;
  }
  // ------------------------------------------------------------ targets
  // at: { c: [{ r, level, z }...], z: { r, level, z } }
  target(at) {
    const gl = this.gl; if (at.fb && !at.fb.dead) { if (this.now.fbo !== at.fb) { gl.bindFramebuffer(gl.FRAMEBUFFER, at.fb.o); this.now.fbo = at.fb; } return at.fb; }
    const k = at.c.map(c => c ? `${c.r.id}.${c.level}.${c.z}` : '-').join() + '/' + (at.z ? `${at.z.r.id}.${at.z.level}.${at.z.z}` : '') + (at.ms ? 'm' : ''); let f = this.fbos.get(k);
    if (!f) {
      f = { o: gl.createFramebuffer(), on: [...at.c, at.z].filter(Boolean).map(c => c.r), db: '' }; this.fbos.set(k, f); gl.bindFramebuffer(gl.FRAMEBUFFER, f.o); this.now.fbo = f;
      const att = (p, c) => { const { r } = c; if (at.ms) gl.framebufferRenderbuffer(gl.FRAMEBUFFER, p, gl.RENDERBUFFER, r.rb); else if (r.t === gl.TEXTURE_2D) gl.framebufferTexture2D(gl.FRAMEBUFFER, p, r.t, r.tex, c.level); else if (r.t === gl.TEXTURE_CUBE_MAP) gl.framebufferTexture2D(gl.FRAMEBUFFER, p, gl.TEXTURE_CUBE_MAP_POSITIVE_X + c.z, r.tex, c.level); else gl.framebufferTextureLayer(gl.FRAMEBUFFER, p, r.tex, c.level, c.z); };
      at.c.forEach((c, i) => c && att(gl.COLOR_ATTACHMENT0 + i, c)); if (at.z) att(at.z.r.f.st ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT, at.z);
      const s = gl.checkFramebufferStatus(gl.FRAMEBUFFER); f.ok = s === gl.FRAMEBUFFER_COMPLETE; if (!f.ok) this.warn('framebuffer ' + s.toString(16), f.on.map(r => r.format)); if (this.fbos.size > 400) { const [o, v] = this.fbos.entries().next().value; if (v !== f) { gl.deleteFramebuffer(v.o); v.dead = true; this.fbos.delete(o); } }
    }
    if (this.now.fbo !== f) { gl.bindFramebuffer(gl.FRAMEBUFFER, f.o); this.now.fbo = f; } return at.fb = f;
  }
  drawBuffers(f, bits, n) { if (f.db === bits && f.count === n) return; f.db = bits; f.count = n; const gl = this.gl, l = []; for (let i = 0; i < Math.max(1, n); i++) l.push(bits >> i & 1 ? gl.COLOR_ATTACHMENT0 + i : gl.NONE); gl.drawBuffers(l); }
  scratch(name, ifmt, w, h) {          // a picture for our own use, at least this large
    const gl = this.gl, k = name + ifmt, o = (this.own ||= new Map()).get(k); if (o && o.w >= w && o.h >= h) return o; if (o) { gl.deleteTexture(o.tex); gl.deleteFramebuffer(o.fbo); }
    const n = { w: Math.max(w, o ? o.w : 256), h: Math.max(h, o ? o.h : 256), tex: gl.createTexture(), fbo: gl.createFramebuffer() }; this.bind(0, gl.TEXTURE_2D, n.tex); gl.texStorage2D(gl.TEXTURE_2D, 1, ifmt, n.w, n.h); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); const d = ifmt === gl.DEPTH24_STENCIL8 || ifmt === gl.DEPTH_COMPONENT16 || ifmt === gl.DEPTH_COMPONENT32F || ifmt === gl.DEPTH32F_STENCIL8;
    gl.bindFramebuffer(gl.FRAMEBUFFER, n.fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, d ? ifmt === gl.DEPTH24_STENCIL8 || ifmt === gl.DEPTH32F_STENCIL8 ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT : gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, n.tex, 0); this.now.fbo = undefined; this.own.set(k, n); return n;
  }
  // one level and layer of r as a plain texture: itself if it is one, or a copy
  flat(r, level, z, kind, x = 0, y = 0, w, h) {
    this.plain(r);
    const gl = this.gl; this.flatLevel = level; if (r.t === gl.TEXTURE_2D) return r.tex; const [lw, lh] = Gpu.dims(r, level), t = this.scratch('flat', r.f.i, lw, lh); this.target({ c: kind === 'd' ? [] : [{ r, level, z }], z: kind === 'd' ? { r, level, z } : null });
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, t.fbo); this.cap(gl.SCISSOR_TEST, false); gl.blitFramebuffer(0, 0, lw, lh, 0, 0, lw, lh, kind === 'd' ? gl.DEPTH_BUFFER_BIT : gl.COLOR_BUFFER_BIT, gl.NEAREST); this.now.fbo = undefined; this.flatLevel = 0; return t.tex;
  }
  // a rectangle over the whole of fbo's viewport.  expr: GLSL with s (the texture), v (0..1), u (a vec4)
  quad(expr, tex, { fbo, x = 0, y = 0, w, h, u = [0, 0, 0, 0], nearest, out = 'vec4', kind = '', scissor, blend }) {
    if (this.now.q) this.uncount(); const gl = this.gl, k = kind + out + expr; let p = (this.quads ||= new Map()).get(k);
    if (!p) { p = this.build('#version 300 es\nout vec2 v; void main() { v = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.; gl_Position = vec4(v * 2. - 1., 0., 1.); }', `#version 300 es\nprecision highp float; precision highp int; uniform highp ${kind}sampler2D s; uniform vec4 u, r; in vec2 v; ${TGSI_HELP}\n${out === 'depth' ? '' : `out ${out} o;`} void main() { ${out === 'depth' ? 'gl_FragDepth' : 'o'} = ${expr}; }`); p.u = gl.getUniformLocation(p.o, 'u'); p.r = gl.getUniformLocation(p.o, 'r'); this.quads.set(k, p); }
    if (fbo !== undefined) { gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); this.now.fbo = undefined; } gl.useProgram(p.o); this.now.prog = null; gl.uniform4fv(p.u, u); gl.uniform4f(p.r, x, y, w, h); this.bind(0, gl.TEXTURE_2D, tex); this.samp(0, this.sampler({ nearest }));
    gl.viewport(x, y, w, h); this.now.vp = null; if (scissor) { this.cap(gl.SCISSOR_TEST, true); gl.scissor(...scissor); this.now.sc = null; } else this.cap(gl.SCISSOR_TEST, false); for (const c of [gl.DEPTH_TEST, gl.STENCIL_TEST, gl.CULL_FACE, gl.RASTERIZER_DISCARD]) this.cap(c, false); this.cap(gl.BLEND, !!blend); if (blend) { gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.blendEquation(gl.FUNC_ADD); } this.now.blend = null; gl.colorMask(true, true, true, true); this.now.mask = null; if (out === 'depth') { this.cap(gl.DEPTH_TEST, true); gl.depthFunc(gl.ALWAYS); gl.depthMask(true); this.now.dsa = null; }
    // what a program has set for its triangles must not change ours, and what it has bound for its vertices stays
    if (this.pmode && this.now.pm !== this.pmode.FILL_WEBGL) { this.pmode.polygonModeWEBGL(gl.FRONT_AND_BACK, this.pmode.FILL_WEBGL); this.now.pm = this.pmode.FILL_WEBGL; this.now.rs = null; } this.cap(gl.SAMPLE_ALPHA_TO_COVERAGE, false); this.cap(gl.POLYGON_OFFSET_FILL, false);
    if (this.attrs) gl.bindVertexArray(null); gl.drawArrays(gl.TRIANGLES, 0, 3); if (this.attrs) gl.bindVertexArray(this.vao);
  }
  sampler(o) { const gl = this.gl, k = o.nearest ? 'n' : 'l'; let s = this.samplers.get(k); if (!s) { s = gl.createSampler(); this.samplers.set(k, s); const m = o.nearest ? gl.NEAREST : gl.LINEAR; gl.samplerParameteri(s, gl.TEXTURE_MIN_FILTER, o.nearest ? gl.NEAREST_MIPMAP_NEAREST : gl.LINEAR_MIPMAP_NEAREST); gl.samplerParameteri(s, gl.TEXTURE_MAG_FILTER, m); for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.samplerParameteri(s, w, gl.CLAMP_TO_EDGE); } return s; }
  cap(c, on) { const m = this.now.cap; if (m.get(c) === on) return; m.set(c, on); if (c !== this.gl.BLEND) this.now.rs = null; if (on) this.gl.enable(c); else this.gl.disable(c); }
  // How transform feedback is told to WebGL.  apart: every output has a buffer of its own; plain: all go to one, without gaps, as WebGL writes them
  static feed({ o, st }) { let at = 0, plain = o.length > 0; for (const x of o) { plain &&= x.b === o[0].b && x.at === at; at += x.n; } plain &&= st[o[0].b] === at; return { all: at, plain, apart: !plain && o.length <= 4 && new Set(o.map(x => x.b)).size === o.length && o.every(x => x.at === 0 && st[x.b] === x.n) }; }
  build(v, f, so) {
    const gl = this.gl, o = gl.createProgram(), sh = (t, s) => { let x = this.shaders.get(s); if (!x) { x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); this.shaders.set(s, x); } return x; }, a = sh(gl.VERTEX_SHADER, v), b = sh(gl.FRAGMENT_SHADER, f); gl.attachShader(o, a); gl.attachShader(o, b); if (so) gl.transformFeedbackVaryings(o, so.o.map((_, i) => 'tf' + i), Gpu.feed(so).apart ? gl.SEPARATE_ATTRIBS : gl.INTERLEAVED_ATTRIBS); gl.linkProgram(o);
    if (!gl.getProgramParameter(o, gl.LINK_STATUS) && !gl.isContextLost()) { const la = gl.getShaderInfoLog(a), lb = gl.getShaderInfoLog(b); this.warn('shader', gl.getProgramInfoLog(o), la, lb, '\n' + (la ? v : f)); return { o, bad: true }; } return { o };
  }
  // ------------------------------------------------------------ pictures for the page
  picture(id, opaque) {                // -> ImageBitmap of level 0
    const r = this.res.get(id), gl = this.gl; if (!r || !r.tex) return null; this.plain(r); if (this.canvas.width !== r.w || this.canvas.height !== r.h) { this.canvas.width = r.w; this.canvas.height = r.h; }
    const s = opaque ? r.f.s.slice(0, 3) + '1' : r.f.s; this.quad(`pick(texelFetch(s, ivec2(gl_FragCoord.x, u.y - gl_FragCoord.y), 0), ivec4(${[...s].map(c => 'xyzw01'.indexOf(c))}))`, this.flat(r, 0, 0), { fbo: null, w: r.w, h: r.h, u: [0, r.h, 0, 0], nearest: true });
    const b = this.canvas.transferToImageBitmap(); this.pace(); return b;
  }
}
const TGSI_HELP = 'float ch(vec4 t, int i) { return i == 0 ? t.x : i == 1 ? t.y : i == 2 ? t.z : i == 3 ? t.w : i == 4 ? 0. : 1.; } vec4 pick(vec4 t, ivec4 i) { return vec4(ch(t, i.x), ch(t, i.y), ch(t, i.z), ch(t, i.w)); } vec4 enc(vec4 c) { vec3 a = clamp(c.rgb, 0., 1.); return vec4(mix(1.055 * pow(a, vec3(1. / 2.4)) - .055, a * 12.92, lessThanEqual(a, vec3(.0031308))), c.a); } vec4 dec(vec4 c) { return vec4(mix(pow((c.rgb + .055) / 1.055, vec3(2.4)), c.rgb / 12.92, lessThanEqual(c.rgb, vec3(.04045))), c.a); }';
