// The command stream of the graphics card (see gpu.js): what Mesa's virgl driver sends for every OpenGL context.  All state is
// plain numbers and handles, as they come, so that a saved machine can take it along.
Object.assign(Gpu.prototype, {
  newSub() { return { objs: new Map(), st: { blend: 0, rs: 0, dsa: 0, ve: 0, sh: [0, 0, 0, 0, 0, 0], fb: { c: [], z: 0 }, vb: [], ib: null, cb: [[], []], views: [[], []], samp: [[], []], vp: [0, 0, 1, 0, 0, 0], sc: [0, 0, 65535, 65535], ref: 0, bcol: [0, 0, 0, 0], clip: new Array(32).fill(0) } }; },
  submit(id, w) {
    const ctx = this.ctxs.get(id); if (!ctx || this.lost) return; const f = new Float32Array(w.buffer, w.byteOffset, w.length); let sub = ctx.subs.get(ctx.sub); this.w = w; this.f = f;
    for (let p = 0; p < w.length;) {
      const h = w[p], cmd = h & 255, obj = h >> 8 & 255, n = h >>> 16, a = p + 1; p += n + 1;
      if (cmd >= 28 && cmd <= 30) { if (cmd === 29) ctx.subs.set(w[a], this.newSub()); if (cmd === 30) { ctx.subs.delete(w[a]); if (ctx.sub === w[a]) ctx.sub = 0; } if (cmd === 28) ctx.sub = w[a]; if (!ctx.subs.has(ctx.sub)) ctx.subs.set(ctx.sub, this.newSub()); sub = ctx.subs.get(ctx.sub); continue; }
      const s = sub.st;
      switch (cmd) {
        case 0: break;
        case 1: this.make(sub, obj, w[a], a + 1, n - 1); break;
        case 2: { const o = w[a]; if (obj === 1) s.blend = o; else if (obj === 2) s.rs = o; else if (obj === 3) s.dsa = o; else if (obj === 5) s.ve = o; break; }
        case 3: { const o = sub.objs.get(w[a]); if (o) { o.dead = true; sub.objs.delete(w[a]); } break; }
        case 4: if (!w[a]) s.vp = Array.from(f.subarray(a + 1, a + 7)); break;
        case 5: s.fb = { z: w[a + 1], c: Array.from(w.subarray(a + 2, a + 2 + w[a])) }; sub.fbd = null; break;
        case 6: { const l = []; for (let i = 0; i < n; i += 3) l.push({ stride: w[a + i], off: w[a + i + 1], r: w[a + i + 2] }); s.vb = l; break; }
        case 7: this.clear(sub, w[a], a + 1); break;
        case 8: p = this.draw(sub, a, n, p) || p; break;
        case 9: { const r = this.res.get(w[a]), box = { x: w[a + 5], y: w[a + 6], z: w[a + 7], w: w[a + 8], h: w[a + 9], d: w[a + 10] }; if (r) this.upload(r, w[a + 1], box, w[a + 3], w[a + 4], null, 0, new Uint8Array(w.buffer, w.byteOffset + (a + 11) * 4, (n - 11) * 4)); break; }
        case 10: { const v = s.views[w[a]]; if (v) for (let i = 0; i < n - 2; i++) v[w[a + 1] + i] = w[a + 2 + i]; break; }
        case 11: s.ib = w[a] ? { r: w[a], size: w[a + 1], off: w[a + 2] } : null; break;
        case 12: { const c = s.cb[w[a]]; if (c) c[w[a + 1]] = n > 2 ? { d: f.slice(a + 2, a + n) } : null; break; }
        case 27: { const c = s.cb[w[a]]; if (c) c[w[a + 1]] = w[a + 4] ? { off: w[a + 2], n: w[a + 3], r: w[a + 4] } : null; break; }
        case 13: s.ref = w[a]; break; case 14: s.bcol = Array.from(f.subarray(a, a + 4)); break;
        case 15: if (!w[a]) s.sc = [w[a + 1] & 65535, w[a + 1] >>> 16, w[a + 2] & 65535, w[a + 2] >>> 16]; break;
        case 16: this.blit(a); break; case 17: this.copy(a); break;
        case 18: { const v = s.samp[w[a]]; if (v) for (let i = 0; i < n - 2; i++) v[w[a + 1] + i] = w[a + 2 + i]; break; }
        case 19: case 20: { const q = sub.objs.get(w[a]); if (q) { if (cmd === 19) this.begin(sub, q); else this.end(sub, q); } break; }
        case 21: { const q = sub.objs.get(w[a]); if (q) this.answer(q); break; }
        case 23: s.clip = Array.from(f.subarray(a, a + 32)); break;
        case 31: s.sh[w[a + 1]] = w[a]; break;
        case 43: case 45: {            // transfers: from the resource's own memory, or from that of another
          const r = this.res.get(w[a]), box = { x: w[a + 5], y: w[a + 6], z: w[a + 7], w: w[a + 8], h: w[a + 9], d: w[a + 10] }, src = cmd === 43 ? r : this.res.get(w[a + 11]), off = cmd === 43 ? w[a + 11] : w[a + 12], back = cmd === 43 ? w[a + 12] === 2 : w[a + 13] & 2;
          if (r && src) (back ? this.download : this.upload).call(this, r, w[a + 1], box, w[a + 3], w[a + 4], src, off); break;
        }
        case 60: { const o = sub.objs.get(w[a + 1]); if (o && this.res.get(o.res)) this.clearRect(o, w[a] >> 1 & 7, a + 2, w[a + 6], w[a + 7], w[a + 8], w[a + 9]); break; }
        case 22: case 24: case 25: case 26: case 32: case 33: case 34: case 35: case 36: case 38: case 39: case 40: case 41: case 44: case 46: case 51: case 52: break;
        default: this.warn('stream command ' + cmd);
      }
    }
  },
  make(sub, type, id, p, n) {
    const { w, f } = this; let o;
    switch (type) {
      case 1: { const rt = []; for (let i = 0; i < 8; i++) { const x = w[p + 2 + i]; rt.push({ on: x & 1, f: x >> 1 & 7, s: x >> 4 & 31, d: x >> 9 & 31, fa: x >> 14 & 7, sa: x >> 17 & 31, da: x >> 22 & 31, m: x >>> 27 & 15 }); } o = { ind: w[p] & 1, logic: w[p] >> 1 & 1, a2c: w[p] >> 3 & 1, op: w[p + 1] & 15, rt }; break; }
      case 2: { const x = w[p], b = i => x >>> i & 1; o = { flat: b(0), zclip: b(1), halfz: b(2), discard: b(3), first: b(4), two: b(5), upper: !b(6), cull: x >> 8 & 3, fill: x >> 10 & 3, sc: b(14), ccw: b(15), offt: b(20), psv: b(24), psize: f[p + 1], sprites: w[p + 2], clip: w[p + 3] >>> 24, lw: f[p + 4], ou: f[p + 5], os: f[p + 6], oc: f[p + 7] }; break; }
      case 3: { const x = w[p], st = y => ({ on: y & 1, f: y >> 1 & 7, sf: y >> 4 & 7, zp: y >> 7 & 7, zf: y >> 10 & 7, vm: y >> 13 & 255, wm: y >>> 21 & 255 }); o = { z: x & 1, zw: x >> 1 & 1, zf: x >> 2 & 7, a: x >> 8 & 1, af: x >> 9 & 7, st: [st(w[p + 1]), st(w[p + 2])], ref: f[p + 3] }; break; }
      case 4: {
        const stage = w[p], off = w[p + 1], so = w[p + 3], at = p + 4 + (so ? so * 2 + 4 : 0), b = new Uint8Array(w.buffer, w.byteOffset + at * 4, (p + n - at) * 4); let x = sub.objs.get(id);
        if (!(off & 0x80000000)) { const len = off; sub.objs.set(id, x = { type, id, stage, len, buf: new Uint8Array(len), got: 0 }); x.buf.set(b.subarray(0, len)); x.got = Math.min(len, b.length); if (so) this.warn('transform feedback'); }
        else if (x) { const o2 = off & 0x7fffffff; x.buf.set(b.subarray(0, x.len - o2), o2); x.got = Math.min(x.len, o2 + b.length); } else return;
        if (x.got >= x.len) { x.text = new TextDecoder().decode(x.buf).replace(/\0.*$/s, ''); x.buf = null; } return;
      }
      case 5: { o = { e: [] }; for (let i = 0; i < n; i += 4) o.e.push({ off: w[p + i], div: w[p + i + 1], vb: w[p + i + 2], f: w[p + i + 3] }); break; }
      case 6: o = { res: w[p], fmt: w[p + 1] & 0xffffff, a: w[p + 2], b: w[p + 3], sw: w[p + 4] }; break;
      case 7: { const x = w[p]; o = { ws: x & 7, wt: x >> 3 & 7, wr: x >> 6 & 7, min: x >> 9 & 3, mip: x >> 11 & 3, mag: x >> 13 & 3, cmp: x >> 15 & 1, cf: x >> 16 & 7, an: x >> 20 & 31, bias: f[p + 1], lo: f[p + 2], hi: f[p + 3] }; break; }
      case 8: case 11: o = { res: w[p], fmt: w[p + 1], level: w[p + 2], z: w[p + 3] & 65535 }; break;
      case 9: o = { q: w[p] & 65535, off: w[p + 1], res: w[p + 2] }; break;
      case 10: o = { res: w[p], off: w[p + 1], n: w[p + 2] }; break;
      default: this.warn('object ' + type); return;
    }
    o.type = type; o.id = id; sub.objs.set(id, o);
  },
  // Questions: whether anything was seen (WebGL does not count), what time it is.  WebGL knows one question at a time, and our own
  // drawing in between must not count: so the answer may come in parts.
  begin(sub, q) { q.t0 = performance.now(); q.parts = []; if (q.q <= 2) { this.uncount(); (sub.qs ||= []).push(q); } },
  end(sub, q) { if (sub.qs && sub.qs.includes(q)) { this.uncount(); sub.qs = sub.qs.filter(x => x !== q); } q.t1 = performance.now(); },
  uncount() { if (this.now.q) { this.gl.endQuery(this.gl.ANY_SAMPLES_PASSED); this.now.q = null; } },
  count(sub) { if (this.now.q === sub) return; this.uncount(); const gl = this.gl, g = gl.createQuery(); gl.beginQuery(gl.ANY_SAMPLES_PASSED, g); for (const q of sub.qs) q.parts.push(g); this.now.q = sub; },
  answer(q) {
    const gl = this.gl; if (q.q > 2) { this.result(q, q.q === 3 ? q.t1 * 1e6 : q.q === 5 ? (q.t1 - q.t0) * 1e6 : 0); return; } const l = q.parts || []; if (!l.length) { this.result(q, 0); return; } gl.flush();
    this.later(late => { if (!late && !l.every(g => gl.getQueryParameter(g, gl.QUERY_RESULT_AVAILABLE))) return false; this.result(q, late || l.some(g => gl.getQueryParameter(g, gl.QUERY_RESULT)) ? q.q ? 1 : 1000 : 0); for (const g of l) gl.deleteQuery(g); return true; });
  },
  result(q, x) {                       // struct virgl_host_query_state: done, size, result
    const r = this.res.get(q.res), b = new Uint8Array(16), v = new DataView(b.buffer); if (!r) return;
    v.setUint32(0, 1, true); v.setUint32(4, 8, true); v.setBigUint64(8, BigInt(Math.floor(x)), true); if (!r.target) { r.data.set(b, q.off); this.touch(r, q.off, q.off + 16); } this.put(r, q.off, b);
  },
  // ------------------------------------------------------------ frame buffer
  frame(sub, d = this.look(sub)) {
    const s = d.small; if (!this.smooth) return d;
    for (const r of d.rs) { if (r.part && !(s && s.x === r.part.x)) this.whole(r); if (r.rb) { if (d.at.ms) this.spread(r); else this.average(r); r.at = d.at.ms ? 1 : 2; } }
    if (s) { if (!s.big.part && s.x.like !== s.big.ver) this.depthCopy({ r: s.big, level: s.level, z: s.z }, { r: s.x, level: 0, z: 0 }, s.w, s.h); s.big.part = s; s.x.like = ++s.big.ver; } return d;
  },
  look(sub) {                          // -> { at, w, h, c: [{ r, f (of the surface) }] }
    if (sub.fbd && !sub.fbd.on.some(o => o.dead) && sub.fbd.rs.every(r => this.res.get(r.id) === r)) return sub.fbd; const { c, z } = sub.st.fb, d = { at: { c: [], z: null }, c: [], w: 16384, h: 16384, on: [], rs: [] };
    c.forEach((h, i) => { const o = sub.objs.get(h), r = o && this.res.get(o.res); if (!r || !r.tex) { d.at.c[i] = null; d.c[i] = null; return; } d.on.push(o); d.rs.push(r); d.at.c[i] = { r, level: o.level, z: o.z }; const f = this.fmts.tex.get(o.fmt) || r.f; d.c[i] = { r, f, enc: !!f.srgb === !!r.f.srgb ? 0 : f.srgb ? 1 : 2 }; const [w, h2] = Gpu.dims(r, o.level); d.w = Math.min(d.w, w); d.h = Math.min(d.h, h2); });
    const o = sub.objs.get(z), r = o && this.res.get(o.res); if (r && r.tex) {
      d.on.push(o); d.rs.push(r); const [w, h] = Gpu.dims(r, o.level);
      if (d.w === 16384 || w === d.w && h === d.h) { d.at.z = { r, level: o.level, z: o.z }; d.w = w; d.h = h; } else { const k = d.w + 'x' + d.h, m = r.other ||= new Map(); let x = m.get(k); if (!x) { this.create(-++this.extra, { target: 2, format: r.format, bind: 1, w: d.w, h: d.h, d: 1, layers: 1, levels: 1 }); m.set(k, x = this.res.get(-this.extra)); } d.at.z = { r: x, level: 0, z: 0 }; d.small = { x, big: r, level: o.level, z: o.z, w: Math.min(w, d.w), h: Math.min(h, d.h) }; this.smooth = true; }       // WebGL wants depth of the same size: another one for that
    } if (d.w === 16384) { d.w = d.h = 1; d.none = true; } d.at.ms = d.rs.length > 0 && d.rs.every(r => r.rb);
    return sub.fbd = d;
  },
  clear(sub, bits, p) {
    const gl = this.gl, d = this.frame(sub), { w, f } = this; if (d.none) return; const fb = this.target(d.at); if (!fb.ok) return; let mask = 0; d.c.forEach((c, i) => { if (c) mask |= 1 << i; }); this.drawBuffers(fb, mask, d.c.length);
    this.now.raster = null;
    this.cap(gl.SCISSOR_TEST, false); this.cap(gl.RASTERIZER_DISCARD, false); const dv = new DataView(w.buffer, w.byteOffset + (p + 4) * 4, 12), z = dv.getFloat64(0, true), st = dv.getUint32(8, true);
    d.c.forEach((c, i) => { if (!c || !(bits >> 2 + i & 1)) return; if (this.now.mask !== 15) { gl.colorMask(true, true, true, true); this.now.mask = 15; this.now.blend = null; } this.clearColor(c, i, p); });
    if (d.at.z && bits & 3) { if (!d.small) d.at.z.r.ver++; gl.depthMask(true); gl.stencilMask(255); this.now.dsa = null; const has = d.at.z.r.f.st; if ((bits & 3) === 3 && has) gl.clearBufferfi(gl.DEPTH_STENCIL, 0, z, st); else { if (bits & 1) gl.clearBufferfv(gl.DEPTH, 0, [z]); if (bits & 2 && has) gl.clearBufferiv(gl.STENCIL, 0, [st]); } }
  },
  clearColor(c, i, p) {
    const gl = this.gl, { w, f } = this, o = c.r.f.o || 'xyzw', k = c.r.f.k, src = k === 'f' ? f : w; let v = [0, 1, 2, 3].map(j => src[p + 'xyzw'.indexOf(o[j])]); if (c.enc && k === 'f') { const e = x => c.enc === 1 ? x <= .0031308 ? x * 12.92 : 1.055 * Math.pow(Math.min(x, 1), 1 / 2.4) - .055 : x <= .04045 ? x / 12.92 : Math.pow((x + .055) / 1.055, 2.4); const l = [f[p], f[p + 1], f[p + 2]].map(e).concat(f[p + 3]); v = [0, 1, 2, 3].map(j => l['xyzw'.indexOf(o[j])]); }
    if (k === 'f') gl.clearBufferfv(gl.COLOR, i, v); else if (k === 'u') gl.clearBufferuiv(gl.COLOR, i, v); else gl.clearBufferiv(gl.COLOR, i, v.map(x => x | 0));
  },
  clearRect(o, bits, p, x, y, w, h) {
    const gl = this.gl, r = this.res.get(o.res); this.plain(r, true); const z = r.f.k === 'd', at = { r, level: o.level, z: o.z }, fb = this.target(z ? { c: [], z: at } : { c: [at], z: null }); this.cap(gl.SCISSOR_TEST, true); gl.scissor(x, y, w, h); this.now.sc = '';
    if (z) { const v = new DataView(this.w.buffer, this.w.byteOffset + p * 4, 12); gl.depthMask(true); gl.stencilMask(255); this.now.dsa = null; if (bits & 1) gl.clearBufferfv(gl.DEPTH, 0, [v.getFloat64(0, true)]); if (bits & 2 && r.f.st) gl.clearBufferiv(gl.STENCIL, 0, [v.getUint32(8, true)]); return; }
    this.drawBuffers(fb, 1, 1); if (this.now.mask !== 15) { gl.colorMask(true, true, true, true); this.now.mask = 15; this.now.blend = null; } const f = this.fmts.tex.get(o.fmt) || r.f; this.clearColor({ r, enc: !!f.srgb === !!r.f.srgb ? 0 : f.srgb ? 1 : 2 }, 0, p);
  },
  // ------------------------------------------------------------ copies
  copy(a) {
    const w = this.w, d = this.res.get(w[a]), s = this.res.get(w[a + 5]); if (!d || !s) return; const dl = w[a + 1], dx = w[a + 2], dy = w[a + 3], dz = w[a + 4], sl = w[a + 6], b = { x: w[a + 7], y: w[a + 8], z: w[a + 9], w: w[a + 10], h: w[a + 11], d: w[a + 12] };
    if (!d.target && !s.target) { d.data.copyWithin === undefined || (d === s ? d.data.copyWithin(dx, b.x, b.x + b.w) : d.data.set(s.data.subarray(b.x, b.x + b.w), dx)); this.touch(d, dx, dx + b.w); return; } if (!d.tex || !s.tex) return;
    const gl = this.gl, same = d !== s && !d.f.z && !s.f.z && d.f.k === s.f.k && (d.f.i === s.f.i || d.f.k === 'f' && d.f.b === s.f.b && d.f.t === s.f.t && !d.f.srgb === !s.f.srgb); d.ver++;
    for (let i = 0; i < b.d; i++) {
      if (same && !d.f.c === !s.f.c) this.blitPlain(s, sl, b.z + i, [b.x, b.y, b.x + b.w, b.y + b.h], d, dl, dz + i, [dx, dy, dx + b.w, dy + b.h], d.f.k === 'd' ? 3 : 4, gl.NEAREST);
      else { const box = { ...b, z: b.z + i, d: 1 }, x = this.read(s, sl, box), to = { x: dx, y: dy, z: dz + i, w: b.w / s.f.bw * d.f.bw, h: b.h / s.f.bh * d.f.bh, d: 1 }; if (d.f.b === s.f.b) this.write(d, dl, to, this.layout(d, dl, to, Math.ceil(to.w / d.f.bw) * d.f.b, 0), x); }
    }
  },
  // bits: 1 depth, 2 stencil, 4 colour
  blitPlain(s, sl, sz, a, d, dl, dz, b, bits, filter, sc) {
    this.plain(s); this.plain(d, true);
    const gl = this.gl, z = s.f.k === 'd', on = (r, level, z2) => z ? { c: [], z: { r, level, z: z2 } } : { c: [{ r, level, z: z2 }], z: null }, D = this.target(on(d, dl, dz)); if (!z) this.drawBuffers(D, 1, 1); const S = this.target(on(s, sl, sz)); if (!z) gl.readBuffer(gl.COLOR_ATTACHMENT0); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, D.o);
    if (sc) { this.cap(gl.SCISSOR_TEST, true); gl.scissor(...sc); this.now.sc = ''; } else this.cap(gl.SCISSOR_TEST, false); gl.blitFramebuffer(...a, ...b, z ? (bits & 1 ? gl.DEPTH_BUFFER_BIT : 0) | (bits & 2 && s.f.st ? gl.STENCIL_BUFFER_BIT : 0) : gl.COLOR_BUFFER_BIT, z || s.f.k !== 'f' ? gl.NEAREST : filter); this.now.fbo = undefined;
  },
  blit(a) {
    const w = this.w, i32 = new Int32Array(w.buffer, w.byteOffset, w.length), gl = this.gl, m = w[a] & 255, lin = (w[a] >> 8 & 3) === 1, sc = w[a] >> 10 & 1 ? [w[a + 1] & 65535, w[a + 1] >>> 16, (w[a + 2] & 65535) - (w[a + 1] & 65535), (w[a + 2] >>> 16) - (w[a + 1] >>> 16)] : null, blend = w[a] >> 12 & 1;
    const d = this.res.get(w[a + 3]), s = this.res.get(w[a + 12]); if (!d || !s || !d.tex || !s.tex) return; const dl = w[a + 4], df = this.fmts.tex.get(w[a + 5]) || d.f, D = i32.subarray(a + 6, a + 12), sl = w[a + 13], sf = this.fmts.tex.get(w[a + 14]) || s.f, S = i32.subarray(a + 15, a + 21); d.ver++;
    const n = Math.max(1, Math.abs(D[5])), A = [S[0], S[1], S[0] + S[3], S[1] + S[4]], B = [D[0], D[1], D[0] + D[3], D[1] + D[4]], swap = (f, r) => f.s, filter = lin ? gl.LINEAR : gl.NEAREST;
    for (let i = 0; i < n; i++) {
      const sz = S[2] + (n > 1 ? Math.floor((i + .5) * S[5] / D[5]) : 0), dz = D[2] + i;
      if (s.f.k === 'd') { if (m & 0x30 && d.f.k === 'd') this.blitPlain(s, sl, sz, A, d, dl, dz, B, (m & 16 ? 1 : 0) | (m & 32 ? 2 : 0), gl.NEAREST, sc); continue; } if (d.f.k === 'd') continue;
      const alike = sf.s === s.f.s && df.s.replace(/[01]/g, '') === d.f.s.replace(/[01]/g, '') && s.f.o === d.f.o && s.f.s.slice(0, 3) === d.f.s.slice(0, 3) && !(sf.x || s.f.x) === !(df.x || d.f.x) && !!sf.srgb === !!s.f.srgb && !!df.srgb === !!d.f.srgb && !s.f.z && s.f.k === d.f.k && (m & 15) === 15 && !blend && s !== d && s.f.f === d.f.f;
      if (alike || s.f.k !== 'f') { this.blitPlain(s, sl, sz, A, d, dl, dz, B, 4, filter, sc); continue; }
      this.plain(d, true); // with a shader: other orders of colours, other formats
      let tex = this.flat(s, sl, sz), lv = this.flatLevel; const [lw, lh] = Gpu.dims(s, sl); if (s === d) { const t = this.scratch('self', s.f.i, lw, lh); this.target({ c: [{ r: s, level: sl, z: sz }], z: null }); gl.readBuffer(gl.COLOR_ATTACHMENT0); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, t.fbo); this.cap(gl.SCISSOR_TEST, false); gl.blitFramebuffer(0, 0, lw, lh, 0, 0, lw, lh, gl.COLOR_BUFFER_BIT, gl.NEAREST); this.now.fbo = undefined; tex = t.tex; lv = 0; }
      const own = tex === s.tex, tw = own ? lw : this.ownSize(tex)[0], th = own ? lh : this.ownSize(tex)[1], x0 = Math.min(B[0], B[2]), x1 = Math.max(B[0], B[2]), y0 = Math.min(B[1], B[3]), y1 = Math.max(B[1], B[3]); if (x1 <= x0 || y1 <= y0) continue; const F = this.target({ c: [{ r: d, level: dl, z: dz }], z: null }); this.drawBuffers(F, 1, 1);
      const kx = (A[2] - A[0]) / (B[2] - B[0]), ky = (A[3] - A[1]) / (B[3] - B[1]), sw = [...sf.s].map(c => 'xyzw01'.indexOf(c)), eS = !!sf.srgb !== !!s.f.srgb ? sf.srgb ? 'dec' : 'enc' : '', o = df.o || 'xyzw', eD = !!df.srgb !== !!d.f.srgb ? df.srgb ? 'enc' : 'dec' : '';
      // where a pixel of the target comes from: (p - B) * k + A
      this.quad(`${eD}(pick(${eS}(textureLod(s, (vec2(gl_FragCoord.xy) * u.xy + u.zw), ${lv}.)), ivec4(${sw}))).${o}`, tex, { fbo: F.o, x: x0, y: y0, w: x1 - x0, h: y1 - y0, u: [kx / tw, ky / th, (A[0] - B[0] * kx) / tw, (A[1] - B[1] * ky) / th], nearest: !lin, scissor: sc, blend }); if (own) { s.lim = null; }
    }
  },
  ownSize(tex) { for (const o of this.own.values()) if (o.tex === tex) return [o.w, o.h]; return [1, 1]; },
  // ------------------------------------------------------------ drawing
  // what the logic operations are for zeroes and ones: factors for blending; 2: the source is all ones, 1: it is inverted
  logic(op) { const g = this.gl, Z = g.ZERO, O = g.ONE, S = g.ONE_MINUS_SRC_COLOR, D = g.ONE_MINUS_DST_COLOR, C = g.DST_COLOR; return [[Z, Z], [D, Z, 1], [Z, S], [O, Z, 1], [D, Z], [D, Z, 2], [D, S], [D, O, 1], [C, Z], [D, S, 1], [Z, O], [O, S, 1], [O, Z], [D, O], [O, S], [O, Z, 2]][op]; },
  // Material changes commonly select a different texture with the same
  // channel order. Cache that shader input independently of the texture ID.
  viewKey(v, r) {
    if (!r?.target) return 'xyzw';
    const keys = this.viewKeys ||= new WeakMap();
    const hit = keys.get(v);
    if (hit && hit.serial === r.serial) return hit.key;
    const f = this.fmts.tex.get(v.fmt) || r.f;
    let key = f.srgb && !r.f.srgb ? 's' : !f.srgb && r.f.srgb ? 'l' : '';
    for (let shift = 0; shift < 12; shift += 3) {
      const channel = v.sw >> shift & 7;
      key += channel < 4 ? f.s[channel] : channel === 5 ? '1' : '0';
    }
    keys.set(v, { serial: r.serial, key });
    return key;
  },
  program(sub, d, rs, dsa, points, bl) {
    const { st } = sub, vo = sub.objs.get(st.sh[0]), fo = sub.objs.get(st.sh[1]); if (!vo || !fo || !vo.text || !fo.text) return null;
    // Shader and fixed-function objects are immutable. Texture data can change
    // without a shader change, but a replaced view or resource can change its swizzle.
    const ve = sub.objs.get(st.ve), last = sub.pipeline;
    if (last && last.vo === vo && last.fo === fo && last.ve === ve && last.d === d &&
        last.rs === rs && last.dsa === dsa && last.points === points && last.bl === bl) {
      let same = true;
      for (const input of last.inputs) {
        const v = sub.objs.get(st.views[input.g][input.i]), r = v && this.res.get(v.res);
        if (v === input.v && r?.serial === input.serial) continue;
        if (this.viewKey(v, r) !== input.key) { same = false; break; }
        input.v = v; input.serial = r?.serial;
      }
      if (same) return last.program;
    }
    const inputs = [];
    const vs = vo.tgsi ||= TGSI.parse(vo.text), fs = fo.tgsi ||= TGSI.parse(fo.text); vo.no ||= this.shNo = (this.shNo || 0) + 1; fo.no ||= this.shNo = (this.shNo || 0) + 1;
    // what the state changes about the shaders
    let k = vo.no + ',' + fo.no; const swz = {}, attr = [];
    for (let g = 0; g < 2; g++) {
      const sh = g ? fs : vs;
      for (const i in sh.samps) {
        if (!sh.samps[i].used) continue;
        const v = sub.objs.get(st.views[g][i]), r = v && this.res.get(v.res);
        const key = this.viewKey(v, r);
        inputs.push({ g, i, v, serial: r?.serial, key });
        swz[(g ? 'f' : 'v') + i] = key; k += ';' + key;
      }
    }
    vs.ins.forEach((v, i) => { const e = v && ve && ve.e[i], f = e && this.fmts.vertex.get(e.f); attr[i] = f ? f.int || (f.sw ? 'b' : 'f') : 'f'; k += attr[i]; });
    const outs = d.c.map(c => c && { t: c.r.f.k, w: c.r.f.o, srgb: c.enc }); for (const o of outs) k += o ? '/' + o.t + o.w + o.srgb : '/-';
    const alpha = dsa.a ? dsa.af : 7, flat = !!rs.flat, two = !!rs.two, sprites = points ? rs.sprites : 0, clip = rs.clip, src1 = bl.logic && this.logic(bl.op)[2] || 0; k += src1 ? '!' + src1 : ''; k += `|${alpha}${+flat}${+two}${points ? 'p' + sprites + rs.upper : ''}|${clip}`;
    let p = this.programs.get(k);
    const pipeline = { vo, fo, ve, d, rs, dsa, points, bl, inputs, program: p };
    if (p) { sub.pipeline = pipeline; return p; }
    const consts = Math.min(this.lim.uvec - 40, 480), t0 = performance.now(), src = TGSI.link(vs, fs, { swz, attr, outs, alpha, flat, two, points, sprites, upper: rs.upper, clip, consts, src: src1 }); if (src.missing.length) this.warn('instructions', src.missing.join()); p = this.build(src.vs, src.fs); this.programs.set(k, p); pipeline.program = p; sub.pipeline = pipeline; this.compiled = (this.compiled || 0) + 1; if (p.bad) return p;
    const gl = this.gl, u = n => gl.getUniformLocation(p.o, n); gl.useProgram(p.o); this.now.prog = p; Object.assign(p, { vs, fs, flat: src.flat, writes: src.writes, u: { vp: u('u_vp'), z: u('u_z'), base: u('u_base'), clip: u('u_clip'), fs: u('u_fs') }, last: {}, c: [[], []], blocks: [], texs: [], vid: vs.text.includes('VERTEXID') || vs.text.includes('BASEVERTEX') });
    let unit = 0; for (let g = 1; g >= 0; g--) { const sh = g ? fs : vs, l = g ? 'f' : 'v'; for (const i in sh.samps) if (sh.samps[i].used) { const loc = u(`${l}s${i}`); if (loc) { gl.uniform1i(loc, unit); p.texs.push({ g, i: +i, unit: unit++, s: sh.samps[i], size: u(`${l}s${i}n`) }); } } for (const b in sh.consts) if (!src.ubo[l].includes(b)) p.c[g][b] = { loc: u(`${l}c${b}[0]`), n: sh.consts[b] * 4, input: null }; for (const b of src.ubo[l]) { const x = gl.getUniformBlockIndex(p.o, `${l.toUpperCase()}C${b}`); if (x !== gl.INVALID_INDEX) { gl.uniformBlockBinding(p.o, x, p.blocks.length); p.blocks.push({ g, b: +b, n: sh.consts[b] * 16 }); } } }
    p.ms = performance.now() - t0; return p;
  },
  textures(sub, p, rs) {
    const gl = this.gl, { st } = sub;
    for (const t of p.texs) {
      const v = sub.objs.get(st.views[t.g][t.i]), so = sub.objs.get(st.samp[t.g][t.i]); let r = v && this.res.get(v.res); if (r && r.mirror && rs.includes(r)) r = r.mirror;
      if (!r || !r.target && t.s.target !== 'BUFFER') { this.dummy(t); continue; }
      if (!r.target) { this.tbo(r, v, t); continue; }
      this.bind(t.unit, r.t, r.tex); const lo = Math.min(v.b & 255, r.levels - 1), hi = Math.min(v.b >> 8 & 255, r.levels - 1); if (r.base !== lo || r.max !== hi) { this.active(t.unit); gl.texParameteri(r.t, gl.TEXTURE_BASE_LEVEL, lo); gl.texParameteri(r.t, gl.TEXTURE_MAX_LEVEL, hi); r.base = lo; r.max = hi; }
      const shadow = t.s.target.startsWith('SHADOW'), near = r.f.k === 'i' || r.f.k === 'u' || r.f.k === 'd' && !shadow, s = so ? this.samplerOf(so, near, shadow, r) : this.sampler({ nearest: true }); if (this.now.samp[t.unit] !== s) { gl.bindSampler(t.unit, s); this.now.samp[t.unit] = s; }
    }
  },
  samplerOf(o, near, shadow, r) {
    const k = (near ? 1 : 0) | (shadow ? 2 : 0); if (o['s' + k]) return o['s' + k]; const gl = this.gl, key = [o.ws, o.wt, o.wr, o.min, o.mip, o.mag, o.cf, o.an, o.lo, o.hi, k].join(); let s = this.samplers.get(key);
    if (!s) {
      s = gl.createSampler(); this.samplers.set(key, s); const P = (n, v) => gl.samplerParameteri(s, n, v), W = x => x === 0 ? gl.REPEAT : x === 4 ? gl.MIRRORED_REPEAT : gl.CLAMP_TO_EDGE, min = near ? 0 : o.min, mag = near ? 0 : o.mag;
      P(gl.TEXTURE_WRAP_S, W(o.ws)); P(gl.TEXTURE_WRAP_T, W(o.wt)); P(gl.TEXTURE_WRAP_R, W(o.wr)); P(gl.TEXTURE_MAG_FILTER, mag ? gl.LINEAR : gl.NEAREST);
      P(gl.TEXTURE_MIN_FILTER, o.mip === 2 ? min ? gl.LINEAR : gl.NEAREST : o.mip === 1 && !near ? min ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST_MIPMAP_LINEAR : min ? gl.LINEAR_MIPMAP_NEAREST : gl.NEAREST_MIPMAP_NEAREST);
      gl.samplerParameterf(s, gl.TEXTURE_MIN_LOD, o.lo); gl.samplerParameterf(s, gl.TEXTURE_MAX_LOD, o.hi); if (shadow) { P(gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); P(gl.TEXTURE_COMPARE_FUNC, gl.NEVER + o.cf); } if (o.an > 1 && this.anisoP && !near) gl.samplerParameterf(s, this.anisoP, Math.min(o.an, this.aniso));
    } return o['s' + k] = s;
  },
  dummy(t) {
    const gl = this.gl, T = t.s.target, kind = /CUBE/.test(T) && !/ARRAY/.test(T) ? 'c' : /ARRAY/.test(T) ? 'a' : T === '3D' ? '3' : '2', ty = /SHADOW/.test(T) ? 'd' : t.s.type === 'UINT' ? 'u' : t.s.type === 'SINT' ? 'i' : 'f', k = kind + ty, m = this.dummies ||= new Map(), tt = { c: gl.TEXTURE_CUBE_MAP, a: gl.TEXTURE_2D_ARRAY, 3: gl.TEXTURE_3D, 2: gl.TEXTURE_2D }[kind];
    let x = m.get(k); if (!x) { m.set(k, x = gl.createTexture()); this.bind(t.unit, tt, x); const f = { d: gl.DEPTH_COMPONENT16, u: gl.RGBA8UI, i: gl.RGBA8I, f: gl.RGBA8 }[ty]; if (kind === 'a' || kind === '3') gl.texStorage3D(tt, 1, f, 1, 1, 1); else gl.texStorage2D(tt, 1, f, 1, 1); } this.bind(t.unit, tt, x); const s = this.sampler({ nearest: true }); if (this.now.samp[t.unit] !== s) { gl.bindSampler(t.unit, s); this.now.samp[t.unit] = s; }
  },
  tbo(r, v, t) {                       // a buffer read as a texture: rows of 4096
    const gl = this.gl, f = this.fmts.tex.get(v.fmt);
    if (!f || f.z) return this.dummy(t);
    const n = Math.max(0, Math.min(v.b - v.a + 1, Math.floor(r.w / f.b) - v.a));
    if (t.size && t.was !== n) gl.uniform1i(t.size, t.was = n);
    let x = r.tbo;
    if (!x || x.f !== f || x.start !== v.a || x.n !== n) {
      if (x) gl.deleteTexture(x.tex);
      x = r.tbo = { f, start: v.a, n, tex: gl.createTexture(), lo: 0, hi: r.w };
      this.bind(t.unit, gl.TEXTURE_2D, x.tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, f.i, 4096, Math.max(1, Math.ceil(n / 4096)));
    } else this.bind(t.unit, gl.TEXTURE_2D, x.tex);
    if (x.lo < x.hi) {
      // Clip byte writes to this view and round outwards to whole texels.
      let first = Math.max(0, Math.floor(x.lo / f.b) - v.a);
      const end = Math.min(n, Math.ceil(x.hi / f.b) - v.a);
      if (first < end) {
        this.active(t.unit);
        const upload = (width, rows) => {
          const o = (v.a + first) * f.b, data = r.data.subarray(o, o + width * rows * f.b);
          gl.texSubImage2D(gl.TEXTURE_2D, 0, first % 4096, Math.floor(first / 4096), width, rows,
            f.f, f.t, this.typed(f.t, f.c ? f.c[0](data) : data));
          first += width * rows;
        };
        if (first % 4096) upload(Math.min(4096 - first % 4096, end - first), 1);
        const rows = Math.floor((end - first) / 4096);
        if (rows) upload(4096, rows);
        if (first < end) upload(end - first, 1);
      }
      x.lo = Infinity; x.hi = 0;
    }
    const s = this.sampler({ nearest: true }); if (this.now.samp[t.unit] !== s) { gl.bindSampler(t.unit, s); this.now.samp[t.unit] = s; }
  },
  constants(sub, p) {
    const gl = this.gl, { st } = sub;
    for (let g = 0; g < 2; g++) {
      const cb = st.cb[g];
      for (const b in p.c[g]) {
        const x = p.c[g][b], c = cb[b];
        if (!x.loc || !c) continue;
        const r = c.r && this.res.get(c.r);
        if (c.r && (!r || !r.data)) continue;
        if (x.input === c && (!r || x.serial === r.serial && x.dataVer === r.ver)) continue;
        let d = c.d;
        if (r) d = new Float32Array(r.data.buffer, c.off, Math.min(c.n, r.w - c.off) >> 2);
        if (d.length < x.n) { const e = new Float32Array(x.n); e.set(d); d = e; }
        gl.uniform4fv(x.loc, d, 0, x.n);
        x.input = c; x.serial = r?.serial; x.dataVer = r?.ver;
      }
    }
    if (!p.blocks.length) return;
    // Keep each indexed binding across draws, including inline and empty blocks.
    // Only a change of buffer, range or binding kind requires another driver call.
    const ring = this.ring ||= [];
    const epoch = ring.epoch = (ring.epoch || 0) + 1;
    for (let i = 0; i < p.blocks.length; i++) {
      const x = p.blocks[i], c = st.cb[x.g][x.b], bound = this.now.ub[i] ||= {};
      let b;
      if (!c) {
        if (!this.zero) {
          this.zero = gl.createBuffer();
          gl.bindBuffer(gl.UNIFORM_BUFFER, this.zero);
          gl.bufferData(gl.UNIFORM_BUFFER, 65536, gl.STATIC_DRAW);
        }
        b = this.zero;
      } else {
        if (c.r) {
          const r = this.res.get(c.r);
          if (!r || !r.data) continue;
          if (!(c.off & this.lim.uoff - 1) && c.off + x.n <= Gpu.padded(r.w)) {
            b = this.buffer(r, 'u');
            if (bound.b !== b || bound.off !== c.off || bound.n !== x.n) {
              gl.bindBufferRange(gl.UNIFORM_BUFFER, i, b, c.off, x.n);
              bound.b = b; bound.off = c.off; bound.n = x.n;
            }
            continue;
          }
          if (c.like !== r.ver || c.source !== r.serial) {
            c.source = r.serial; c.like = r.ver; c.gl = null;
            c.d = new Float32Array(Math.max(x.n, c.n) >> 2);
            new Uint8Array(c.d.buffer).set(r.data.subarray(c.off, Math.min(r.w, c.off + c.n)));
          }
        }
        const o = c.gl ||= {};
        if (!o.b || o.n < x.n) {
          let data = c.d;
          if (data.byteLength < x.n) { data = new Float32Array(x.n >> 2); data.set(c.d); }
          if (!o.b) {
            if (ring.length < Math.max(256, p.blocks.length)) { o.b = gl.createBuffer(); ring.push(o); }
            else {
              // Never recycle a block already selected by another slot of this draw.
              let at = ring.next || 0;
              while (ring[at].epoch === epoch) at = (at + 1) % ring.length;
              o.b = ring[at].b; ring[at].b = null;
              ring[at] = o; ring.next = (at + 1) % ring.length;
            }
          }
          gl.bindBuffer(gl.UNIFORM_BUFFER, o.b);
          gl.bufferData(gl.UNIFORM_BUFFER, data, gl.STREAM_DRAW);
          o.n = data.byteLength;
        }
        o.epoch = epoch; b = o.b;
      }
      if (bound.b !== b || bound.n) {
        gl.bindBufferBase(gl.UNIFORM_BUFFER, i, b);
        bound.b = b; bound.n = 0;
      }
    }
  },
  indices(r, off, size, count) {
    const A = size === 1 ? Uint8Array : size === 2 ? Uint16Array : Uint32Array;
    if (off % size) return new A(r.data.slice(off, off + count * size).buffer);
    return new A(r.data.buffer, off, count);
  },
  // One reusable staging area for triangle reordering and primitive restart conversion.
  indexSpace(n) {
    if (n > 1 << 20) return new Uint32Array(n);       // do not keep exceptional allocations after the draw
    if (!this.indexData || this.indexData.length < n) this.indexData = new Uint32Array(n);
    return this.indexData;
  },
  // What is flat comes from the last corner of a triangle in WebGL, and from the first one in Direct3D: so the triangles are turned
  turned(sub, p, M, start, count, n, bias, inst, indexed, indirect, restart, ri) {
    const gl = this.gl, ib = sub.st.ib, r = indexed ? ib && this.res.get(ib.r) : null; if (indexed && (!r || !r.data)) return; const off = indexed ? ib.off + (indirect ? start * ib.size : 0) : 0, m = indexed ? r.turns ||= new Map() : this.turns ||= new Map(), key = [M, count, indexed ? off : start, indexed ? ib.size : 0, restart ? ri : -1].join(); let t = m.get(key);
    if (!t || t.ver !== (r ? r.ver : 0)) {
      if (indexed && off + count * ib.size > r.w) return;
      const s = indexed ? this.indices(r, off, ib.size, count) : null;
      const at = i => s ? s[i] : start + i;
      const o = this.indexSpace(count * (M === 1 || M === 4 ? 1 : M < 4 ? 2 : 3));
      let used = 0;
      const run = (a, e) => {
        if (M === 4 || M === 5) {
          for (let i = a; i + 2 < e; i += M === 4 ? 3 : 1) {
            const odd = M === 5 && (i - a) % 2;
            o[used++] = at(i + (odd ? 2 : 1)); o[used++] = at(i + (odd ? 1 : 2)); o[used++] = at(i);
          }
        } else if (M === 6) {
          for (let i = a + 1; i + 1 < e; i++) { o[used++] = at(i + 1); o[used++] = at(a); o[used++] = at(i); }
        } else {
          for (let i = a; i + 1 < e; i += M === 1 ? 2 : 1) { o[used++] = at(i + 1); o[used++] = at(i); }
          if (M === 2 && e - a > 2) { o[used++] = at(a); o[used++] = at(e - 1); }
        }
      };
      let a = 0;
      if (indexed && restart) for (let i = 0; i < count; i++) if (s[i] === ri) { run(a, i); a = i + 1; }
      run(a, count);
      if (m.size > 200) { for (const x of m.values()) gl.deleteBuffer(x.b); m.clear(); t = null; } if (!t) m.set(key, t = { b: gl.createBuffer() }); t.ver = r ? r.ver : 0; t.n = used; this.element(t.b); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, o.subarray(0, used), gl.DYNAMIC_DRAW);
    }
    this.vertices(sub, p, indexed ? bias : 0, 0, inst); this.element(t.b); const T = M > 3 ? gl.TRIANGLES : gl.LINES; if (t.n) if (n > 1 || inst) gl.drawElementsInstanced(T, t.n, gl.UNSIGNED_INT, 0, n); else gl.drawElements(T, t.n, gl.UNSIGNED_INT, 0);
  },
  vertices(sub, p, bias, first, inst) {
    const gl = this.gl, { st } = sub, ve = sub.objs.get(st.ve), now = this.now; let used = 0;
    p.vs.ins.forEach((v, i) => {
      const e = v && ve && ve.e[i], f = e && this.fmts.vertex.get(e.f), b = e && st.vb[e.vb], r = b && this.res.get(b.r); if (!f || !r || !r.data) { gl.vertexAttrib4f(i, 0, 0, 0, 1); return; }
      if (!b.stride) { this.constant(i, f, r, b.off + e.off); return; }
      let off = b.off + e.off + (e.div ? inst * b.stride / 1 : bias * b.stride), stride = b.stride, buf; used |= 1 << i;
      if (stride > 255 || stride % f.a || off % f.a || off < 0) { const t = this.repack(r, b.off + e.off, stride, f); buf = t.b; stride = t.stride; off = (e.div ? inst : bias) * stride; if (off < 0) { this.warn('negative base vertex'); off = 0; } } else buf = this.buffer(r, 'v');
      const a = now.attr[i];
      if (a && a.b === buf && a.off === off && a.stride === stride && a.f === f && a.div === e.div) return;
      now.attr[i] = { b: buf, off, stride, f, div: e.div }; gl.bindBuffer(gl.ARRAY_BUFFER, buf); if (f.int) gl.vertexAttribIPointer(i, f.c, f.t, stride, off); else gl.vertexAttribPointer(i, f.c, f.t, f.norm, stride, off); gl.vertexAttribDivisor(i, e.div);
    });
    const ch = used ^ (this.attrs || 0); if (ch) for (let i = 0; i < 16; i++) if (ch >> i & 1) { if (used >> i & 1) gl.enableVertexAttribArray(i); else { gl.disableVertexAttribArray(i); now.attr[i] = null; } } this.attrs = used;
  },
  constant(i, f, r, off) {             // the same for all vertices
    if (off < 0 || off + f.b > r.w) return;
    const gl = this.gl, d = new DataView(r.data.buffer, r.data.byteOffset + off, f.b), v = [0, 0, 0, 1], t = f.t;
    // Zero-stride attributes bypass vertexAttribPointer, so supply its format conversion here.
    if (t === gl.UNSIGNED_INT_2_10_10_10_REV || t === gl.INT_2_10_10_10_REV) {
      const packed = d.getUint32(0, true), signed = t === gl.INT_2_10_10_10_REV;
      for (let c = 0; c < 4; c++) {
        const n = c === 3 ? 2 : 10, bits = packed >>> (c * 10) & ((1 << n) - 1);
        const value = signed ? bits << (32 - n) >> (32 - n) : bits;
        v[c] = f.norm ? Math.max(-1, value / ((1 << (signed ? n - 1 : n)) - 1)) : value;
      }
    } else for (let c = 0; c < f.c; c++) {
      if (t === gl.FLOAT) v[c] = d.getFloat32(c * 4, true);
      else if (t === gl.HALF_FLOAT) {
        const h = d.getUint16(c * 2, true), e = h >> 10 & 31, m = h & 1023;
        v[c] = (h & 32768 ? -1 : 1) * (e === 31 ? m ? NaN : Infinity : e ? (1024 + m) * 2 ** (e - 25) : m * 2 ** -24);
      } else if (t === gl.UNSIGNED_BYTE) v[c] = d.getUint8(c) / (f.norm ? 255 : 1);
      else if (t === gl.BYTE) v[c] = f.norm ? Math.max(-1, d.getInt8(c) / 127) : d.getInt8(c);
      else if (t === gl.UNSIGNED_SHORT) v[c] = d.getUint16(c * 2, true) / (f.norm ? 65535 : 1);
      else if (t === gl.SHORT) v[c] = f.norm ? Math.max(-1, d.getInt16(c * 2, true) / 32767) : d.getInt16(c * 2, true);
      else if (t === gl.INT) v[c] = d.getInt32(c * 4, true);
      else if (t === gl.UNSIGNED_INT) v[c] = d.getUint32(c * 4, true);
    }
    if (f.int === 'i') gl.vertexAttribI4i(i, ...v); else if (f.int) gl.vertexAttribI4ui(i, ...v); else gl.vertexAttrib4f(i, ...v);
  },
  repack(r, off, stride, f) {          // WebGL wants aligned vertices of at most 255 bytes
    const k = `${off}.${stride}.${f.b}`, m = r.packs ||= new Map();
    let t = m.get(k);
    if (t && t.lo >= t.hi) return t;
    const gl = this.gl, n = Math.max(0, Math.floor((r.w - off - f.b) / stride) + 1), s = f.b + 3 & ~3;
    // An attribute overlaps [lo, hi) when its last byte reaches lo and its first precedes hi.
    const first = t ? Math.max(0, Math.floor((t.lo - off - f.b) / stride) + 1) : 0;
    const end = t ? Math.min(n, Math.ceil((t.hi - off) / stride)) : n;
    if (t) {
      t.lo = Infinity; t.hi = 0;
      if (first >= end) return t;
    } else m.set(k, t = { b: gl.createBuffer(), stride: s, lo: Infinity, hi: 0 });
    const d = new Uint8Array((end - first) * s);
    for (let i = first, a = off + first * stride, b = 0; i < end; i++, a += stride, b += s) {
      for (let j = 0; j < f.b; j++) d[b + j] = r.data[a + j];
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, t.b);
    if (first === 0 && end === n) gl.bufferData(gl.ARRAY_BUFFER, d, gl.DYNAMIC_DRAW);
    else gl.bufferSubData(gl.ARRAY_BUFFER, first * s, d);
    return t;
  },
  fixedState(st, d, rs, dsa, bl) {
    const gl = this.gl, now = this.now;
    now.raster = rs; now.rasterTarget = d;
    this.cap(gl.CULL_FACE, rs.cull > 0); if (rs.cull && now.cull !== rs.cull) { now.cull = rs.cull; gl.cullFace(rs.cull === 1 ? gl.FRONT : rs.cull === 2 ? gl.BACK : gl.FRONT_AND_BACK); } if (now.ccw !== rs.ccw) { gl.frontFace(rs.ccw ? gl.CW : gl.CCW); now.ccw = rs.ccw; }
    this.cap(gl.POLYGON_OFFSET_FILL, !!rs.offt); if (rs.offt && now.offset !== rs) { now.offset = rs; if (rs.oc && this.poc) this.poc.polygonOffsetClampEXT(rs.os, rs.ou, rs.oc); else gl.polygonOffset(rs.os, rs.ou); } this.cap(gl.RASTERIZER_DISCARD, !!rs.discard); if (this.pmode) { const m = rs.fill === 1 ? this.pmode.LINE_WEBGL : this.pmode.FILL_WEBGL; if (now.pm !== m) { this.pmode.polygonModeWEBGL(gl.FRONT_AND_BACK, m); now.pm = m; } } if (this.clampZ) this.cap(this.clampZ.DEPTH_CLAMP_EXT, !rs.zclip);
    if (this.pv && now.first !== rs.first) { this.pv.provokingVertexWEBGL(rs.first ? this.pv.FIRST_VERTEX_CONVENTION_WEBGL : this.pv.LAST_VERTEX_CONVENTION_WEBGL); now.first = rs.first; } this.cap(gl.SAMPLE_ALPHA_TO_COVERAGE, !!(bl.a2c && d.at.ms));
    // depth and stencil
    const has = !!d.at.z; if (now.dsa !== dsa || now.ref !== st.ref || now.has !== has) {
      now.dsa = dsa; now.ref = st.ref; now.has = has; this.cap(gl.DEPTH_TEST, has && !!dsa.z); gl.depthMask(!!dsa.zw && has); if (dsa.z) gl.depthFunc(gl.NEVER + dsa.zf); const s = has && dsa.st[0].on; this.cap(gl.STENCIL_TEST, !!s);
      if (s) { const op = o => [gl.KEEP, gl.ZERO, gl.REPLACE, gl.INCR, gl.DECR, gl.INCR_WRAP, gl.DECR_WRAP, gl.INVERT][o], b = dsa.st[1].on ? dsa.st[1] : dsa.st[0], rf = [st.ref & 255, dsa.st[1].on ? st.ref >> 8 & 255 : st.ref & 255]; [dsa.st[0], b].forEach((x, i) => { const F = i ? gl.BACK : gl.FRONT; gl.stencilFuncSeparate(F, gl.NEVER + x.f, rf[i], b.vm); gl.stencilOpSeparate(F, op(x.sf), op(x.zf), op(x.zp)); gl.stencilMaskSeparate(F, b.wm); }); if (dsa.st[1].on && (dsa.st[0].vm !== dsa.st[1].vm || dsa.st[0].wm !== dsa.st[1].wm || rf[0] !== rf[1])) this.warn('two different stencil masks'); }
    } else { this.cap(gl.DEPTH_TEST, has && !!dsa.z); this.cap(gl.STENCIL_TEST, !!(has && dsa.st[0].on)); }
    // blending
    const c0 = d.c.find(Boolean), rf = c0 ? c0.r.f : null;
    if (now.blend !== bl || now.bcol !== st.bcol || now.rf !== rf || bl.ind && now.blendTarget !== d) {
      now.blend = bl; now.bcol = st.bcol; now.rf = rf; now.blendTarget = bl.ind ? d : null;
      const F = (x, al) => { x = rf && rf.x ? x === 4 ? 1 : x === 20 ? 17 : x === 6 ? 17 : x : x; if (rf && rf.a) x = x === 4 ? 5 : x === 20 ? 21 : x === 3 && !al ? 3 : x; return [gl.ZERO, gl.ONE, gl.SRC_COLOR, gl.SRC_ALPHA, gl.DST_ALPHA, gl.DST_COLOR, gl.SRC_ALPHA_SATURATE, gl.CONSTANT_COLOR, gl.CONSTANT_ALPHA, gl.ONE, gl.SRC_ALPHA, 0, 0, 0, 0, 0, 0, gl.ZERO, gl.ONE_MINUS_SRC_COLOR, gl.ONE_MINUS_SRC_ALPHA, gl.ONE_MINUS_DST_ALPHA, gl.ONE_MINUS_DST_COLOR, 0, gl.ONE_MINUS_CONSTANT_COLOR, gl.ONE_MINUS_CONSTANT_ALPHA, gl.ZERO, gl.ZERO][x] ?? gl.ONE; }, E = e => [gl.FUNC_ADD, gl.FUNC_SUBTRACT, gl.FUNC_REVERSE_SUBTRACT, gl.MIN, gl.MAX][e], o = rf && rf.o || 'xyzw';
      const set = (r, i) => { const on = r.on || bl.logic && bl.op !== 12; if (i === null) { this.cap(gl.BLEND, !!on && (!rf || rf.k === 'f')); } else if (on) this.idb.enableiOES(gl.BLEND, i); else this.idb.disableiOES(gl.BLEND, i); if (!on) return; let a = [E(r.f), E(r.fa)], b = [F(r.s), F(r.d), F(r.sa, 1), F(r.da, 1)]; if (rf && rf.a) { a = [E(r.fa), E(r.fa)]; const x = [F(r.sa), F(r.da)]; b = [...x, ...x]; } if (bl.logic) { const [x, y] = this.logic(bl.op); a = [gl.FUNC_ADD, gl.FUNC_ADD]; b = [x, y, x, y]; }
        if (i === null) { gl.blendEquationSeparate(...a); gl.blendFuncSeparate(...b); } else { this.idb.blendEquationSeparateiOES(i, ...a); this.idb.blendFuncSeparateiOES(i, ...b); } };
      if (bl.ind && this.idb && d.c.length > 1) { now.cap.delete(gl.BLEND); d.c.forEach((c, i) => c && set(bl.rt[i], i)); } else set(bl.rt[0], null); gl.blendColor(...[0, 1, 2, 3].map(i => st.bcol['xyzw'.indexOf(o[i])]));
      const m = r => [0, 1, 2, 3].map(i => !!(r.m >> 'xyzw'.indexOf(o[i]) & 1)); if (rf && rf.a) gl.colorMask(!!(bl.rt[0].m & 8), true, true, true); else if (bl.ind && this.idb && d.c.length > 1) d.c.forEach((c, i) => c && this.idb.colorMaskiOES(i, ...m(bl.rt[i]))); else gl.colorMask(...m(bl.rt[0])); now.mask = null;
    }
  },
  raster(sub, d, rs, dsa, bl) {
    const gl = this.gl, now = this.now, { st } = sub;
    // Blits can change the scissor independently. Clears and quads invalidate the
    // state they override. The guest replaces these descriptors on each change.
    if (now.raster !== rs || now.rasterTarget !== d || now.dsa !== dsa || now.ref !== st.ref ||
        now.blend !== bl || now.bcol !== st.bcol) this.fixedState(st, d, rs, dsa, bl);
    // viewport and scissors: what is cut off is given to WebGL, the rest does the shader
    this.cap(gl.SCISSOR_TEST, !!rs.sc);
    if (rs.sc && now.sc !== st.sc) {
      const [a, b, c, e] = st.sc; gl.scissor(a, b, Math.max(0, c - a), Math.max(0, e - b)); now.sc = st.sc;
    }
    // SET_VIEWPORT_STATE and SET_SCISSOR_STATE replace the arrays rather than mutating them.
    const prev = now.vp;
    if (prev && prev.input === st.vp && prev.w === d.w && prev.h === d.h && prev.halfz === rs.halfz) return prev;
    const [sx, sy, sz, tx, ty, tz] = st.vp, x0 = Math.max(0, Math.floor(tx - Math.abs(sx) + 1e-3)), y0 = Math.max(0, Math.floor(ty - Math.abs(sy) + 1e-3)), x1 = Math.min(d.w, Math.ceil(tx + Math.abs(sx) - 1e-3)), y1 = Math.min(d.h, Math.ceil(ty + Math.abs(sy) - 1e-3)), vw = x1 - x0, vh = y1 - y0; if (vw <= 0 || vh <= 0) return null;
    let n = rs.halfz ? tz : tz - sz, f = tz + sz, zs = rs.halfz ? 2 : 1, zt = rs.halfz ? -1 : 0; if (n > f) { [n, f] = [f, n]; zs = -zs; zt = -zt; }
    gl.viewport(x0, y0, vw, vh); gl.depthRange(Math.max(0, Math.min(1, n)), Math.max(0, Math.min(1, f)));
    return now.vp = { input: st.vp, w: d.w, h: d.h, halfz: rs.halfz, vp: [2 * sx / vw, 2 * sy / vh, (tx - x0) * 2 / vw - 1, (ty - y0) * 2 / vh - 1], z: [zs, zt] };
  },
  // WebGL always treats the largest index as a primitive restart. A restart
  // inside a list can leave an incomplete triangle at a draw boundary. Check
  // the actual indices before removing that boundary, even with restart off.
  canJoinIndices(r, size, offset, count) {
    if (size !== 1 && size !== 2 && size !== 4 || count > 65536) return false;
    const end = offset + count*size;
    let scan = r.scan;
    if (!scan || scan.size !== size) {
      const A = size === 1 ? Uint8Array : size === 2 ? Uint16Array : Uint32Array;
      const data = new A(r.data.buffer, r.data.byteOffset, Math.floor(r.data.byteLength/size));
      scan = r.scan = { size, data, marker: 2**(8*size)-1 };
    }
    if (scan.ver === r.ver && offset >= scan.lo && end <= scan.hi) return true;
    if (scan.data.subarray(offset/size, end/size).includes(scan.marker)) return false;
    if (scan.ver === r.ver && offset <= scan.hi && end >= scan.lo) {
      scan.lo = Math.min(scan.lo, offset); scan.hi = Math.max(scan.hi, end);
    } else {
      scan.ver = r.ver; scan.lo = offset; scan.hi = end;
    }
    return true;
  },
  // Direct draws with unchanged state share setup. Only consume a new
  // buffer offset when its following draw is also part of the run.
  drawRun(st, a, len, mode, ib, indexType, indices) {
    const { w, gl } = this, header = w[a - 1];
    const batch = this.batch ||= { first: new Int32Array(256), count: new Int32Array(256) };
    const { first, count } = batch;
    const group = mode === 4 ? 3 : mode === 1 ? 2 : mode === 0 ? 1 : 0;
    const step = ib ? ib.size : 1;
    let pos = a - 1, offset = ib ? ib.off : 0, used = 0, total = 0, join = !!group;
    while (used < first.length) {
      let draw = pos, begin = offset;
      if (ib && w[draw] === (3 << 16 | 11)) {
        if (w[draw + 1] !== ib.r || w[draw + 2] !== step) break;
        begin = w[draw + 3]; draw += 4;
      }
      if (w[draw] !== header || draw + 1 + len > w.length) break;
      const q = draw + 1, n = w[q + 1];
      if (!n || n > 0x7fffffff || w[q + 2] !== mode || w[q + 3] !== w[a + 3] ||
          w[q + 4] !== 1 || w[q + 5] !== w[a + 5] || w[q + 6] || w[q + 7]) break;
      if (ib) {
        if (begin % step || begin > 0x7fffffff || begin + n * step > indices.w) break;
        offset = begin;
      } else {
        begin = w[q];
        if (begin + n > 0x7fffffff) break;
      }
      if (join && (n % group || used && begin !== first[0] + total * step)) join = false;
      first[used] = begin; count[used++] = n;
      total += n; pos = q + len;
    }
    if (used < 2) return null;
    if (join && ib && this.canJoinIndices(indices, step, first[0], total))
      gl.drawElements(mode, total, indexType, first[0]);
    else if (join && !ib) gl.drawArrays(mode, first[0], total);
    else if (this.multi && ib) this.multi.multiDrawElementsWEBGL(mode, count, 0, indexType, first, 0, used);
    else if (this.multi) this.multi.multiDrawArraysWEBGL(mode, first, 0, count, 0, used);
    else if (ib) for (let i = 0; i < used; i++) gl.drawElements(mode, count[i], indexType, first[i]);
    else for (let i = 0; i < used; i++) gl.drawArrays(mode, first[i], count[i]);
    if (ib && ib.off !== offset) st.ib = { r: ib.r, size: ib.size, off: offset };
    batch.next = pos; batch.used = used;
    return batch;
  },
  // A row of independently positioned objects often changes just one inline
  // uniform between draws. Use the command stream directly until the last one,
  // whose value must survive the guest reusing its command buffer.
  objectRun(st, p, a, len, mode, pos, ib, indexType, indexBytes) {
    const { w, gl } = this, update = w[pos], words = update >>> 16;
    const stage = w[pos+1], slot = w[pos+2], x = p.c[stage]?.[slot];
    if (!x?.loc || words < x.n + 2) return null; // block, absent or needs padding
    const header = w[a-1];
    let used = 1, last, offset = ib?.off;
    while (used < 256 && w[pos] === update && w[pos+1] === stage && w[pos+2] === slot) {
      let draw = pos + 1 + words, begin = offset;
      if (ib && w[draw] === (3 << 16 | 11)) {
        if (w[draw+1] !== ib.r || w[draw+2] !== ib.size) break;
        begin = w[draw+3]; draw += 4;
      }
      const q = draw+1, count = w[q+1], after = q+len;
      if (w[draw] !== header || after > w.length || !count || count > 0x7fffffff ||
          w[q+2] !== mode || w[q+3] !== w[a+3] || w[q+4] !== 1 || w[q+5] !== w[a+5] ||
          w[q+6] || w[q+7]) break;
      // Leave the start of a potential multi-draw run to drawRun.
      if (w[after] === header || ib && w[after] === (3 << 16 | 11)) break;
      if (ib && (begin % ib.size || begin + count * ib.size > indexBytes)) break;
      last = pos+3;
      gl.uniform4fv(x.loc, this.f, last, x.n);
      if (ib) { gl.drawElements(mode, count, indexType, begin); offset = begin; }
      else gl.drawArrays(mode, w[q], count);
      pos = after; used++;
    }
    if (used === 1) return null;
    x.input = st.cb[stage][slot] = { d: this.f.slice(last, last+words-2) };
    if (ib && ib.off !== offset) st.ib = { r: ib.r, size: ib.size, off: offset };
    return { used, next: pos };
  },
  draw(sub, a, len, next) {
    const { w, gl } = this, { st } = sub; let start = w[a], count = w[a + 1], n = w[a + 4], bias = w[a + 5] | 0, inst = w[a + 6]; const mode = w[a + 2], indexed = w[a + 3], restart = w[a + 7], ri = w[a + 8], indirect = len > 14 && !!w[a + 14];
    if (indirect) {        // the numbers are in a buffer
      const r = this.res.get(w[a + 14]); if (!r || !r.data) return; const o = w[a + 15]; if (o + (indexed ? 20 : 16) > r.w) return; const d = new DataView(r.data.buffer, o); count = d.getUint32(0, true); n = d.getUint32(4, true); start = d.getUint32(8, true); if (indexed) { bias = d.getInt32(12, true); inst = d.getUint32(16, true); } else inst = d.getUint32(12, true);
    }
    if (!count || !n || mode > 6 && mode !== 9) { if (mode > 6) this.warn('primitives ' + mode); return; }
    const frame = this.look(sub);
    let batch = null, canBatch = next < w.length && (len === 12 || len === 14) && mode <= 6 &&
      n === 1 && !inst && !restart && !frame.small && !this.debug;
    const objects = canBatch && (w[next] & 255) === 12;
    canBatch &&= objects || w[next] === w[a - 1] || indexed && w[next] === (3 << 16 | 11);
    { const { rs } = frame; for (const l of st.views) for (const h of l) { const v = h && sub.objs.get(h), r = v && this.res.get(v.res); if (!r || !r.tex) continue; if (r.rb || r.part) this.plain(r); if (rs.includes(r)) { canBatch = false; this.reflect(r); } } }
    const d = this.frame(sub, frame), rs = sub.objs.get(st.rs), dsa = sub.objs.get(st.dsa), bl = sub.objs.get(st.blend);
    if (!rs || !dsa || !bl || d.none) return; const fb = this.target(d.at); if (!fb.ok) return;
    const p = this.program(sub, d, rs, dsa, mode === 0, bl); if (!p || p.bad) return; if (st.sh[2]) this.warn('geometry shader');
    this.drawBuffers(fb, p.writes, d.c.length); const v = this.raster(sub, d, rs, dsa, bl); if (!v) return; if (this.now.prog !== p) { gl.useProgram(p.o); this.now.prog = p; }
    const L = p.last, u = p.u;
    if (u.vp && L.vp !== v.vp) { gl.uniform4f(u.vp, ...v.vp); L.vp = v.vp; }
    const size = Math.max(1, rs.psize);
    if (u.z && (L.z !== v.z || L.size !== size || L.psv !== rs.psv)) {
      gl.uniform4f(u.z, v.z[0], v.z[1], size, rs.psv);
      L.z = v.z; L.size = size; L.psv = rs.psv;
    }
    if (u.fs && (L.ref !== dsa.ref || L.height !== d.h)) {
      gl.uniform4f(u.fs, dsa.ref, d.h, 0, 0); L.ref = dsa.ref; L.height = d.h;
    }
    if (u.clip && L.clip !== st.clip) { gl.uniform4fv(u.clip, st.clip); L.clip = st.clip; }
    const base = indexed ? bias : 0;
    if (p.vid && p.u.base && L.base !== base) { gl.uniform1i(p.u.base, base); L.base = base; }
    this.constants(sub, p); this.textures(sub, p, d.rs); if (sub.qs && sub.qs.length) this.count(sub); else if (this.now.q) this.uncount(); const M = mode === 9 ? gl.TRIANGLE_FAN : mode;
    if (p.flat && rs.first && !this.pv && M !== 0) { this.turned(sub, p, M, start, count, n, bias, inst, indexed, indirect, restart, ri); }
    else if (!indexed) {
      this.vertices(sub, p, 0, start, inst);
      if (canBatch && !objects) batch = this.drawRun(st, a, len, M);
      if (n > 1 || inst) gl.drawArraysInstanced(M, start, count, n);
      else if (!batch) {
        gl.drawArrays(M, start, count);
        if (canBatch && objects) batch = this.objectRun(st, p, a, len, M, next);
      }
    }
    else {
      const ib = st.ib, r = ib && this.res.get(ib.r); if (!r || !r.data) return; let off = ib.off + (indirect ? start * ib.size : 0), buf;     // else Mesa has put the start into the offset
      const T = ib.size === 1 ? gl.UNSIGNED_BYTE : ib.size === 2 ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT, all = ib.size === 1 ? 255 : ib.size === 2 ? 65535 : 0xffffffff; this.vertices(sub, p, bias, 0, inst);
      if (restart && ri !== all || off % ib.size || !restart && ib.size < 4 && M !== 4 && M !== 0 && M !== 1) {
        if (off + count * ib.size > r.w) return;
        const last = this.expanded, marker = restart ? ri : -1;
        this.element(this.ibo ||= gl.createBuffer());
        if (!last || last.serial !== r.serial || last.ver !== r.ver || last.off !== off ||
            last.size !== ib.size || last.count !== count || last.marker !== marker) {
          const s = this.indices(r, off, ib.size, count), t = this.indexSpace(count);
          if (restart) for (let i = 0; i < count; i++) t[i] = s[i] === ri ? 0xffffffff : s[i];
          else t.set(s);
          gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, t.subarray(0, count), gl.STREAM_DRAW);
          this.expanded = { serial: r.serial, ver: r.ver, off, size: ib.size, count, marker };
        }
        if (n > 1 || inst) gl.drawElementsInstanced(M, count, gl.UNSIGNED_INT, 0, n);
        else gl.drawElements(M, count, gl.UNSIGNED_INT, 0);
      }
      else {
        buf = this.buffer(r, 'i'); this.element(buf);
        if (canBatch && !objects) batch = this.drawRun(st, a, len, M, ib, T, r);
        if (n > 1 || inst) gl.drawElementsInstanced(M, count, T, off, n);
        else if (!batch) {
          gl.drawElements(M, count, T, off);
          if (canBatch && objects) batch = this.objectRun(st, p, a, len, M, next, ib, T, r.w);
        }
      }
    }
    const draws = batch ? batch.used : 1;
    for (const c of d.c) if (c) c.r.ver += draws;
    if (d.at.z && !d.small && (dsa.z && dsa.zw || dsa.st[0].on)) d.at.z.r.ver += draws;
    this.draws = (this.draws || 0) + draws;
    if (this.debug) { const e = gl.getError(); if (e) this.warn(`GL error ${e.toString(16)} in a draw`, JSON.stringify({ mode, count, indexed, vs: p.vs.text, fs: p.fs.text }).slice(0, 3000)); }
    return batch?.next;
  },
});
