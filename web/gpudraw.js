// The command stream of the graphics card (see gpu.js): what Mesa's virgl driver sends for every OpenGL context.  All state is
// plain numbers and handles, as they come, so that a saved machine can take it along.
Object.assign(Gpu.prototype, {
  along: Array.from({ length: 256 }, (_, c) => c === 6 || c === 10 || c === 12 || c === 18 || c === 27),      // what run() can take along between two batches
  newSub() { return { objs: new Map(), st: { blend: 0, rs: 0, dsa: 0, ve: 0, sh: [0, 0, 0, 0, 0, 0], fb: { c: [], z: 0 }, vb: [], ib: null, cb: [[], []], views: [[], []], samp: [[], []], vp: [0, 0, 1, 0, 0, 0], sc: [0, 0, 65535, 65535], ref: 0, bcol: [0, 0, 0, 0], clip: new Array(32).fill(0) }, cver: 1, vv: 1 }; },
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
        case 3: { const o = sub.objs.get(w[a]); if (o) { o.dead = true; sub.objs.delete(w[a]); if (o.type > 5) this.gone++; } break; }
        case 4: if (!w[a]) s.vp = Array.from(f.subarray(a + 1, a + 7)); break;
        case 5: s.fb = { z: w[a + 1], c: Array.from(w.subarray(a + 2, a + 2 + w[a])) }; sub.fbd = null; break;
        case 7: this.clear(sub, w[a], a + 1); break;
        case 8: p = this.draw(sub, a, n, p) || p; break;
        case 9: { const r = this.res.get(w[a]), box = { x: w[a + 5], y: w[a + 6], z: w[a + 7], w: w[a + 8], h: w[a + 9], d: w[a + 10] }; if (r) this.upload(r, w[a + 1], box, w[a + 3], w[a + 4], null, 0, new Uint8Array(w.buffer, w.byteOffset + (a + 11) * 4, (n - 11) * 4)); break; }
        case 11: s.ib = w[a] ? { r: w[a], size: w[a + 1], off: w[a + 2] } : null; break;
        case 6: case 10: case 12: case 18: case 27: this.given(sub, cmd, a, n); break;
        case 13: s.ref = w[a]; break; case 14: s.bcol = Array.from(f.subarray(a, a + 4)); break;
        case 15: if (!w[a]) s.sc = [w[a + 1] & 65535, w[a + 1] >>> 16, w[a + 2] & 65535, w[a + 2] >>> 16]; break;
        case 16: this.blit(a); break; case 17: this.copy(a); break;
        case 19: case 20: { const q = sub.objs.get(w[a]); if (q) { if (cmd === 19) this.begin(sub, q); else this.end(sub, q); } break; }
        case 21: { const q = sub.objs.get(w[a]); if (q) this.answer(q); break; }
        case 23: s.clip = Array.from(f.subarray(a, a + 32)); break;
        case 25: {                     // the same again after a pause go on, others begin
          s.so = Array.from(w.subarray(a + 1, a + n)); if (!s.so.some(Boolean)) { s.so = null; break; } const k = s.so.join(); if (k !== s.sol) { s.sol = k; for (const h of s.so) { const t = sub.objs.get(h); if (t) t.at = t.count = 0; } } break;
        }
        case 31: s.sh[w[a + 1]] = w[a]; break;
        case 43: case 45: {            // transfers: from the resource's own memory, or from that of another
          const r = this.res.get(w[a]), box = { x: w[a + 5], y: w[a + 6], z: w[a + 7], w: w[a + 8], h: w[a + 9], d: w[a + 10] }, src = cmd === 43 ? r : this.res.get(w[a + 11]), off = cmd === 43 ? w[a + 11] : w[a + 12], back = cmd === 43 ? w[a + 12] === 2 : w[a + 13] & 2;
          if (r && src) (back ? this.download : this.upload).call(this, r, w[a + 1], box, w[a + 3], w[a + 4], src, off); break;
        }
        case 60: { const o = sub.objs.get(w[a + 1]); if (o && this.res.get(o.res)) this.clearRect(o, w[a] >> 1 & 7, a + 2, w[a + 6], w[a + 7], w[a + 8], w[a + 9]); break; }
        case 22: case 24: case 26: case 32: case 33: case 34: case 35: case 36: case 38: case 39: case 40: case 41: case 44: case 46: case 51: case 52: break;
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
        if (!(off & 0x80000000)) { const len = off; sub.objs.set(id, x = { type, id, stage, len, buf: new Uint8Array(len), got: 0 }); x.buf.set(b.subarray(0, len)); x.got = Math.min(len, b.length); if (so) { x.so = { st: Array.from(w.subarray(p + 4, p + 8)), o: [] }; for (let i = 0; i < so; i++) { const y = w[p + 8 + i * 2]; if (!(w[p + 9 + i * 2] & 3)) x.so.o.push({ r: y & 255, c: y >> 8 & 3, n: y >> 10 & 7, b: y >> 13 & 7, at: y >>> 16 }); } } }
        else if (x) { const o2 = off & 0x7fffffff; x.buf.set(b.subarray(0, x.len - o2), o2); x.got = Math.min(x.len, o2 + b.length); } else return;
        if (x.got >= x.len) { x.text = new TextDecoder().decode(x.buf).replace(/\0.*$/s, ''); x.buf = null; } return;
      }
      case 5: { o = { e: [] }; for (let i = 0; i < n; i += 4) o.e.push({ off: w[p + i], div: w[p + i + 1], vb: w[p + i + 2], f: w[p + i + 3] }); break; }
      case 6: o = { res: w[p], fmt: w[p + 1] & 0xffffff, a: w[p + 2], b: w[p + 3], sw: w[p + 4] }; break;
      case 7: { const x = w[p]; o = { ws: x & 7, wt: x >> 3 & 7, wr: x >> 6 & 7, min: x >> 9 & 3, mip: x >> 11 & 3, mag: x >> 13 & 3, cmp: x >> 15 & 1, cf: x >> 16 & 7, an: x >> 20 & 31, bias: f[p + 1], lo: f[p + 2], hi: f[p + 3] }; break; }
      case 8: case 11: o = { res: w[p], fmt: w[p + 1], level: w[p + 2], z: w[p + 3] & 65535 }; break;
      case 9: o = { q: w[p] & 65535, off: w[p + 1], res: w[p + 2] }; break;
      case 10: o = { res: w[p], off: w[p + 1], n: w[p + 2], at: 0, count: 0 }; break;
      default: this.warn('object ' + type); return;
    }
    o.type = type; o.id = id; const was = sub.objs.get(id); if (was) { was.dead = true; this.gone++; } sub.objs.set(id, o);
  },
  // 6: where the vertices are.  10, 18: pictures for a shader, and how it reads them.  Constants for a shader, 27: from a buffer, 12: with the command.  c.d keeps those, because the program uses the memory of its commands again;
  // c.lo to c.hi: what is different from the ones before, c.was
  given(sub, cmd, a, n) {
    const { w } = this; if (cmd === 6) { const l = []; for (let i = 0; i < n; i += 3) l.push({ stride: w[a + i], off: w[a + i + 1], r: w[a + i + 2] }); sub.st.vb = l; return; }
    if (cmd === 10 || cmd === 18) { const v = (cmd === 10 ? sub.st.views : sub.st.samp)[w[a]]; if (v) for (let i = 0; i < n - 2; i++) { const k = w[a + 1] + i; if (v[k] !== w[a + 2 + i]) { v[k] = w[a + 2 + i]; sub.vv++; } } return; }
    const l = sub.st.cb[w[a]], b = w[a + 1]; if (!l) return; if (cmd === 27) { l[b] = w[a + 4] ? { off: w[a + 2], n: w[a + 3], r: w[a + 4], ver: ++sub.cver } : null; return; } if (n <= 2) l[b] = null; else this.inline(sub, l, b, a + 2, n - 2);
  },
  inline(sub, l, b, at, n) {
    const { w, f } = this, c = l[b]; if (!c || c.r || c.d.length !== n) { l[b] = { d: f.slice(at, at + n), ver: ++sub.cver }; return; }
    const i = c.i ||= new Uint32Array(c.d.buffer, c.d.byteOffset, c.d.length); let k = 0, e = n - 1; while (k < n && i[k] === w[at + k]) k++; if (k === n) return; for (let x = at + e; i[e] === w[x]; x--) e--; e++;
    c.was = c.ver; c.lo = k; c.hi = e; for (; k < e; k++) i[k] = w[at + k]; c.ver = ++sub.cver; c.gl = null;
  },
  // Questions: whether anything was seen (WebGL does not count), what time it is.  WebGL knows one question at a time, and our own
  // drawing in between must not count: so the answer may come in parts.
  // q.q: 0, 1, 11: seen or not, 2: the time, 4: how long, 5: triangles and the like, 6: those that transform feedback has written
  begin(sub, q) { q.t0 = performance.now(); q.parts = []; if (q.q <= 1 || q.q === 11) { this.uncount(); (sub.qs ||= []).push(q); } else if (q.q === 5 || q.q === 6) { q.sum = 0; (sub.ps ||= []).push(q); } },
  end(sub, q) { if (sub.qs && sub.qs.includes(q)) { this.uncount(); sub.qs = sub.qs.filter(x => x !== q); } if (sub.ps) sub.ps = sub.ps.filter(x => x !== q); q.t1 = performance.now(); },
  uncount() { if (this.now.q) { this.gl.endQuery(this.gl.ANY_SAMPLES_PASSED); this.now.q = null; } },
  count(sub) { if (this.now.q === sub) return; this.uncount(); const gl = this.gl, g = gl.createQuery(); gl.beginQuery(gl.ANY_SAMPLES_PASSED, g); for (const q of sub.qs) q.parts.push(g); this.now.q = sub; },
  answer(q) {
    const gl = this.gl; if (q.q > 1 && q.q !== 11) { this.result(q, q.q === 2 ? q.t1 * 1e6 : q.q === 4 ? (q.t1 - q.t0) * 1e6 : q.sum || 0); return; } const l = q.parts || []; if (!l.length) { this.result(q, 0); return; } gl.flush();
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
    if (sub.fbd && (sub.fbd.gone === this.gone || !sub.fbd.on.some(o => o.dead) && sub.fbd.rs.every(r => this.res.get(r.id) === r))) { sub.fbd.gone = this.gone; return sub.fbd; } const { c, z } = sub.st.fb, d = { at: { c: [], z: null }, c: [], w: 16384, h: 16384, on: [], rs: [], gone: this.gone };
    c.forEach((h, i) => { const o = sub.objs.get(h), r = o && this.res.get(o.res); if (!r || !r.tex) { d.at.c[i] = null; d.c[i] = null; return; } d.on.push(o); d.rs.push(r); d.at.c[i] = { r, level: o.level, z: o.z }; const f = this.fmts.tex.get(o.fmt) || r.f; d.c[i] = { r, f, enc: !!f.srgb === !!r.f.srgb ? 0 : f.srgb ? 1 : 2 }; const [w, h2] = Gpu.dims(r, o.level); d.w = Math.min(d.w, w); d.h = Math.min(d.h, h2); });
    const o = sub.objs.get(z), r = o && this.res.get(o.res); if (r && r.tex) {
      d.on.push(o); d.rs.push(r); const [w, h] = Gpu.dims(r, o.level);
      if (d.w === 16384 || w === d.w && h === d.h) { d.at.z = { r, level: o.level, z: o.z }; d.w = w; d.h = h; } else { const k = d.w + 'x' + d.h, m = r.other ||= new Map(); let x = m.get(k); if (!x) { this.create(-++this.extra, { target: 2, format: r.format, bind: 1, w: d.w, h: d.h, d: 1, layers: 1, levels: 1 }); m.set(k, x = this.res.get(-this.extra)); } d.at.z = { r: x, level: 0, z: 0 }; d.small = { x, big: r, level: o.level, z: o.z, w: Math.min(w, d.w), h: Math.min(h, d.h) }; this.smooth = true; }       // WebGL wants depth of the same size: another one for that
    } if (d.w === 16384) { d.w = d.h = 1; d.none = true; } d.at.ms = d.rs.length > 0 && d.rs.every(r => r.rb);
    return sub.fbd = d;
  },
  clear(sub, bits, p) {
    const gl = this.gl, d = this.frame(sub), { w, f } = this; if (d.none) return; const fb = this.target(d.at); if (!fb.ok) return; let mask = 0; d.c.forEach((c, i) => { if (c) mask |= 1 << i; }); this.drawBuffers(fb, mask, d.c.length);
    this.cap(gl.SCISSOR_TEST, false); this.cap(gl.RASTERIZER_DISCARD, false); const dv = new DataView(w.buffer, w.byteOffset + (p + 4) * 4, 12), z = dv.getFloat64(0, true), st = dv.getUint32(8, true);
    d.c.forEach((c, i) => { if (!c || !(bits >> 2 + i & 1)) return; if (this.now.mask !== 15) { gl.colorMask(true, true, true, true); this.now.mask = 15; this.now.blend = null; } this.clearColor(c, i, p); });
    if (d.at.z && bits & 3) { if (!d.small) d.at.z.r.ver++; gl.depthMask(true); gl.stencilMask(255); this.now.dsa = null; const has = d.at.z.r.f.st; if ((bits & 3) === 3 && has) gl.clearBufferfi(gl.DEPTH_STENCIL, 0, z, st); else { if (bits & 1) gl.clearBufferfv(gl.DEPTH, 0, [z]); if (bits & 2 && has) gl.clearBufferiv(gl.STENCIL, 0, [st]); } }
  },
  clearColor(c, i, p) {
    const gl = this.gl, { w, f } = this, o = c.r.f.o || 'xyzw', k = c.r.f.k, src = k === 'f' ? f : w; let v = [0, 1, 2, 3].map(j => src[p + 'xyzw'.indexOf(o[j])]); if (c.enc && k === 'f') { const e = x => c.enc === 1 ? x <= .0031308 ? x * 12.92 : 1.055 * Math.pow(Math.min(x, 1), 1 / 2.4) - .055 : x <= .04045 ? x / 12.92 : Math.pow((x + .055) / 1.055, 2.4); const l = [f[p], f[p + 1], f[p + 2]].map(e).concat(f[p + 3]); v = [0, 1, 2, 3].map(j => l['xyzw'.indexOf(o[j])]); }
    if (k === 'f') gl.clearBufferfv(gl.COLOR, i, v); else if (k === 'u') gl.clearBufferuiv(gl.COLOR, i, v); else gl.clearBufferiv(gl.COLOR, i, v.map(x => x | 0));
  },
  clearRect(o, bits, p, x, y, w, h) {
    const gl = this.gl, r = this.res.get(o.res); this.plain(r, true); const z = r.f.k === 'd', at = { r, level: o.level, z: o.z }, fb = this.target(z ? { c: [], z: at } : { c: [at], z: null }); this.cap(gl.SCISSOR_TEST, true); gl.scissor(x, y, w, h); this.now.sc = null;
    if (z) { const v = new DataView(this.w.buffer, this.w.byteOffset + p * 4, 12); gl.depthMask(true); gl.stencilMask(255); this.now.dsa = null; if (bits & 1) gl.clearBufferfv(gl.DEPTH, 0, [v.getFloat64(0, true)]); if (bits & 2 && r.f.st) gl.clearBufferiv(gl.STENCIL, 0, [v.getUint32(8, true)]); return; }
    this.drawBuffers(fb, 1, 1); if (this.now.mask !== 15) { gl.colorMask(true, true, true, true); this.now.mask = 15; this.now.blend = null; } const f = this.fmts.tex.get(o.fmt) || r.f; this.clearColor({ r, enc: !!f.srgb === !!r.f.srgb ? 0 : f.srgb ? 1 : 2 }, 0, p);
  },
  // ------------------------------------------------------------ copies
  copy(a) {
    const w = this.w, d = this.res.get(w[a]), s = this.res.get(w[a + 5]); if (!d || !s) return; const dl = w[a + 1], dx = w[a + 2], dy = w[a + 3], dz = w[a + 4], sl = w[a + 6], b = { x: w[a + 7], y: w[a + 8], z: w[a + 9], w: w[a + 10], h: w[a + 11], d: w[a + 12] };
    if (!d.target && !s.target) { this.near(s); d.data.copyWithin === undefined || (d === s ? d.data.copyWithin(dx, b.x, b.x + b.w) : d.data.set(s.data.subarray(b.x, b.x + b.w), dx)); this.touch(d, dx, dx + b.w); return; } if (!d.tex || !s.tex) return;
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
    if (sc) { this.cap(gl.SCISSOR_TEST, true); gl.scissor(...sc); this.now.sc = null; } else this.cap(gl.SCISSOR_TEST, false); gl.blitFramebuffer(...a, ...b, z ? (bits & 1 ? gl.DEPTH_BUFFER_BIT : 0) | (bits & 2 && s.f.st ? gl.STENCIL_BUFFER_BIT : 0) : gl.COLOR_BUFFER_BIT, z || s.f.k !== 'f' ? gl.NEAREST : filter); this.now.fbo = undefined;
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
  // Games draw thousands of small batches for every picture.  So what a batch needs is worked out only where something has changed since
  // the last one: this.now is what WebGL has, sub.vv and the other counters say what the program has changed, and `x` of an object is what
  // we have worked out about it.
  // what the logic operations are for zeroes and ones: factors for blending; 2: the source is all ones, 1: it is inverted
  logic(op) { const g = this.gl, Z = g.ZERO, O = g.ONE, S = g.ONE_MINUS_SRC_COLOR, D = g.ONE_MINUS_DST_COLOR, C = g.DST_COLOR; return [[Z, Z], [D, Z, 1], [Z, S], [O, Z, 1], [D, Z], [D, Z, 2], [D, S], [D, O, 1], [C, Z], [D, S, 1], [Z, O], [O, S, 1], [O, Z], [D, O], [O, S], [O, Z, 2]][op]; },
  // the same text is the same shader, also in another program
  tgsi(o) { const m = this.texts ||= new Map(), k = o.so ? o.text + JSON.stringify(o.so) : o.text; let t = m.get(k); if (!t) { m.set(k, t = TGSI.parse(o.text)); t.no = m.size; t.so = o.so; t.used = Object.keys(t.samps).filter(i => t.samps[i].used).map(Number); } return o.tgsi = t; },
  // how a shader has to swizzle what it reads from a texture
  swizzle(sub, h) {
    const v = sub.objs.get(h), r = v && this.res.get(v.res); if (!r || !r.target) return 'xyzw'; const k = v.x; if (k && k.serial === r.serial) return k.s;
    const vf = this.fmts.tex.get(v.fmt) || r.f, x = vf.srgb && !r.f.srgb ? 's' : !vf.srgb && r.f.srgb ? 'l' : ''; const s = x + [0, 3, 6, 9].map(b => { const c = v.sw >> b & 7; return c < 4 ? vf.s[c] : c === 5 ? '1' : '0'; }).join(''); v.x = { serial: r.serial, s }; return s;
  },
  // whether the pictures that are bound now are read by p as it is: most materials differ only in the picture, not in its format
  fits(sub, p) { const { sw, vs, fs } = p, [a, b] = sub.st.views; let n = 0; for (const i of vs.used) if (this.swizzle(sub, a[i]) !== sw[n++]) return false; for (const i of fs.used) if (this.swizzle(sub, b[i]) !== sw[n++]) return false; return true; },
  attributes(ve, vs) { const m = ve.x ||= new Map(); let s = m.get(vs); if (s === undefined) { s = ''; vs.ins.forEach((v, i) => { const e = v && ve.e[i], f = e && this.fmts.vertex.get(e.f); s += f ? f.int || (f.sw ? 'b' : 'f') : 'f'; }); m.set(vs, s); } return s; },
  // whether blending wants a second colour from the shader.  2: it does, and WebGL cannot
  two(bl) { if (bl.two === undefined) { const r = bl.rt[0], is = x => x === 9 || x === 10 || x === 25 || x === 26; bl.two = r.on && (is(r.s) || is(r.d) || is(r.sa) || is(r.da)) ? this.bfe ? 1 : 2 : 0; } return bl.two; },
  program(sub, d, rs, dsa, points, bl) {
    const { st, objs } = sub, vo = objs.get(st.sh[0]), fo = objs.get(st.sh[1]); if (!vo || !fo || !vo.text || !fo.text) return null;
    const vs = vo.tgsi || this.tgsi(vo), fs = fo.tgsi || this.tgsi(fo), ve = objs.get(st.ve), L = sub.prog;
    if (L && L.vs === vs && L.fs === fs && L.ve === ve && L.d === d && L.rs === rs && L.dsa === dsa && L.bl === bl && L.points === points) { if (L.vv === sub.vv && L.gone === this.gone) return L.p; if (!L.p.bad && this.fits(sub, L.p)) { L.vv = sub.vv; L.gone = this.gone; return L.p; } }
    // what the state changes about the shaders
    const sw = []; for (const i of vs.used) sw.push(this.swizzle(sub, st.views[0][i])); for (const i of fs.used) sw.push(this.swizzle(sub, st.views[1][i]));
    const attr = ve ? this.attributes(ve, vs) : '', outs = d.outs ||= d.c.map(c => c && { t: c.r.f.k, w: c.r.f.o, srgb: c.enc }), oc = d.oc ??= outs.map(o => o ? '/' + o.t + o.w + o.srgb : '/-').join('');
    const alpha = dsa.a ? dsa.af : 7, sprites = points ? rs.sprites : 0, src1 = bl.logic && this.logic(bl.op)[2] || 0, dual = this.two(bl), near = !rs.zclip && !this.clampZ, k = alpha | (rs.flat ? 8 : 0) | (rs.two ? 16 : 0) | (points ? rs.upper ? 96 : 32 : 0) | src1 << 7 | rs.clip << 9 | dual << 17 | (dual === 2 ? bl.rt[0].s << 19 | bl.rt[0].d << 24 : 0) | (near ? 1 << 29 : 0);
    const no = vs.no * 65536 + fs.no; let l = this.programs.get(no), p = null; if (!l) this.programs.set(no, l = []);
    for (let i = 0; i < l.length && !p; i++) { const q = l[i]; if (q.k === k && q.sprites === sprites && q.attr === attr && q.oc === oc) { let j = 0; while (j < sw.length && sw[j] === q.sw[j]) j++; if (j === sw.length) { p = q; if (i) { l[i] = l[0]; l[0] = p; } } } }
    if (!p) { p = this.link(vs, fs, sw, attr, outs, { alpha, flat: !!rs.flat, two: !!rs.two, points, sprites, upper: rs.upper, clip: rs.clip, src: src1, dual, fs: bl.rt[0].s, fd: bl.rt[0].d, near }); Object.assign(p, { k, sprites, attr, oc, sw }); l.unshift(p); }
    sub.prog = { vs, fs, ve, d, rs, dsa, bl, points, vv: sub.vv, gone: this.gone, p }; return p;
  },
  link(vs, fs, sw, attr, outs, key) {
    const swz = {}, t0 = performance.now(); let n = 0; for (const i of vs.used) swz['v' + i] = sw[n++]; for (const i of fs.used) swz['f' + i] = sw[n++];
    const consts = Math.min(this.lim.uvec - 40, 480), src = TGSI.link(vs, fs, { swz, attr: [...attr], outs, consts, ...key }); if (src.missing.length) this.warn('instructions', src.missing.join()); const p = this.build(src.vs, src.fs, vs.so); this.compiled = (this.compiled || 0) + 1; if (p.bad) return p;
    const gl = this.gl, u = n => gl.getUniformLocation(p.o, n); gl.useProgram(p.o); this.now.prog = p;
    Object.assign(p, { vs, fs, flat: src.flat, writes: src.writes, u: { vp: u('u_vp'), z: u('u_z'), base: u('u_base'), clip: u('u_clip'), fs: u('u_fs') }, z: [NaN, 0, 0, 0], fsv: [NaN, 0], consts: [], blocks: [], slots: [], texs: [], vid: vs.text.includes('VERTEXID') || vs.text.includes('BASEVERTEX'), ins: vs.ins.map((v, i) => v ? i : -1).filter(i => i >= 0) });
    let unit = 0; for (let g = 1; g >= 0; g--) {
      const sh = g ? fs : vs, l = g ? 'f' : 'v';
      for (const i of sh.used) { const loc = u(`${l}s${i}`), s = sh.samps[i]; if (loc) { gl.uniform1i(loc, unit); p.texs.push({ g, i, unit: unit++, s, shadow: s.target.startsWith('SHADOW'), size: u(`${l}s${i}n`) }); } }
      for (const b in sh.consts) if (!src.ubo[l].includes(b)) { const name = `${l}c${b}`, loc = u(name + '[0]'), n = sh.consts[b] * 4, d = new Float32Array(n); if (loc) p.consts.push(p.slots[g << 5 | b] = { g, b: +b, name, locs: [loc], n, m: 0, d, i: new Uint32Array(d.buffer), c: null, ver: -1 }); }
      for (const b of src.ubo[l]) { const x = gl.getUniformBlockIndex(p.o, `${l.toUpperCase()}C${b}`); if (x !== gl.INVALID_INDEX) { gl.uniformBlockBinding(p.o, x, p.blocks.length); p.blocks.push({ g, b: +b, n: sh.consts[b] * 16 }); } }
    }
    if (vs.so) p.feed = Gpu.feed(vs.so);
    p.ms = performance.now() - t0; return p;
  },
  textures(sub, p, d) {
    const { gl, now } = this, { st, objs } = sub; if (now.tx === p && now.txs === sub && now.txv === sub.vv && now.txd === d && now.txg === this.gone) return; let same = true;
    for (const t of p.texs) {
      const v = objs.get(st.views[t.g][t.i]), so = objs.get(st.samp[t.g][t.i]); let r = v && this.res.get(v.res); if (r && r.mirror && d.rs.includes(r)) r = r.mirror;
      if (!r || !r.target && t.s.target !== 'BUFFER') { this.dummy(t); continue; }
      if (!r.target) { this.tbo(r, v, t); same = false; continue; }
      this.bind(t.unit, r.t, r.tex); const lo = Math.min(v.b & 255, r.levels - 1), hi = Math.min(v.b >> 8 & 255, r.levels - 1); if (r.base !== lo || r.max !== hi) { this.active(t.unit); gl.texParameteri(r.t, gl.TEXTURE_BASE_LEVEL, lo); gl.texParameteri(r.t, gl.TEXTURE_MAX_LEVEL, hi); r.base = lo; r.max = hi; }
      this.samp(t.unit, so ? this.samplerOf(so, r.f.k === 'i' || r.f.k === 'u' || r.f.k === 'd' && !t.shadow, t.shadow) : this.sampler({ nearest: true }));
    }
    now.tx = same ? p : null; now.txs = sub; now.txv = sub.vv; now.txd = d; now.txg = this.gone;
  },
  samplerOf(o, near, shadow) {
    const k = (near ? 1 : 0) | (shadow ? 2 : 0), l = o.x ||= []; if (l[k]) return l[k]; const gl = this.gl, key = [o.ws, o.wt, o.wr, o.min, o.mip, o.mag, o.cf, o.an, o.lo, o.hi, k].join(); let s = this.samplers.get(key);
    if (!s) {
      s = gl.createSampler(); this.samplers.set(key, s); const P = (n, v) => gl.samplerParameteri(s, n, v), W = x => x === 0 ? gl.REPEAT : x === 4 ? gl.MIRRORED_REPEAT : gl.CLAMP_TO_EDGE, min = near ? 0 : o.min, mag = near ? 0 : o.mag;
      P(gl.TEXTURE_WRAP_S, W(o.ws)); P(gl.TEXTURE_WRAP_T, W(o.wt)); P(gl.TEXTURE_WRAP_R, W(o.wr)); P(gl.TEXTURE_MAG_FILTER, mag ? gl.LINEAR : gl.NEAREST);
      P(gl.TEXTURE_MIN_FILTER, o.mip === 2 ? min ? gl.LINEAR : gl.NEAREST : o.mip === 1 && !near ? min ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST_MIPMAP_LINEAR : min ? gl.LINEAR_MIPMAP_NEAREST : gl.NEAREST_MIPMAP_NEAREST);
      gl.samplerParameterf(s, gl.TEXTURE_MIN_LOD, o.lo); gl.samplerParameterf(s, gl.TEXTURE_MAX_LOD, o.hi); if (shadow) { P(gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); P(gl.TEXTURE_COMPARE_FUNC, gl.NEVER + o.cf); } if (o.an > 1 && this.anisoP && !near) gl.samplerParameterf(s, this.anisoP, Math.min(o.an, this.aniso));
    } return l[k] = s;
  },
  dummy(t) {
    const gl = this.gl, T = t.s.target, kind = /CUBE/.test(T) && !/ARRAY/.test(T) ? 'c' : /ARRAY/.test(T) ? 'a' : T === '3D' ? '3' : '2', ty = /SHADOW/.test(T) ? 'd' : t.s.type === 'UINT' ? 'u' : t.s.type === 'SINT' ? 'i' : 'f', k = kind + ty, m = this.dummies ||= new Map(), tt = { c: gl.TEXTURE_CUBE_MAP, a: gl.TEXTURE_2D_ARRAY, 3: gl.TEXTURE_3D, 2: gl.TEXTURE_2D }[kind];
    let x = m.get(k); if (!x) { m.set(k, x = gl.createTexture()); this.bind(t.unit, tt, x); const f = { d: gl.DEPTH_COMPONENT16, u: gl.RGBA8UI, i: gl.RGBA8I, f: gl.RGBA8 }[ty]; if (kind === 'a' || kind === '3') gl.texStorage3D(tt, 1, f, 1, 1, 1); else gl.texStorage2D(tt, 1, f, 1, 1); } this.bind(t.unit, tt, x); this.samp(t.unit, this.sampler({ nearest: true }));
  },
  tbo(r, v, t) {                       // a buffer read as a texture: rows of 4096.  Only what has changed goes there again
    const gl = this.gl, f = this.fmts.tex.get(v.fmt); if (!f || f.z) return this.dummy(t); this.near(r); const n = Math.max(0, Math.min(v.b - v.a + 1, Math.floor(r.w / f.b) - v.a)); if (t.size && t.was !== n) gl.uniform1i(t.size, t.was = n); let x = r.tbo;
    if (!x || x.f !== f || x.a !== v.a || x.n !== n) { if (x) gl.deleteTexture(x.tex); x = r.tbo = { f, a: v.a, n, tex: gl.createTexture(), l: [0, r.w] }; this.bind(t.unit, gl.TEXTURE_2D, x.tex); gl.texStorage2D(gl.TEXTURE_2D, 1, f.i, 4096, Math.max(1, Math.ceil(n / 4096))); } this.bind(t.unit, gl.TEXTURE_2D, x.tex);
    for (let i = 0; i < x.l.length; i += 2) {
      let k = Math.max(0, Math.floor(x.l[i] / f.b) - v.a); const e = Math.min(n, Math.ceil(x.l[i + 1] / f.b) - v.a); if (k >= e) continue; this.active(t.unit);
      const put = (w, h) => { const o = (v.a + k) * f.b, b = r.data.subarray(o, o + w * h * f.b); gl.texSubImage2D(gl.TEXTURE_2D, 0, k % 4096, Math.floor(k / 4096), w, h, f.f, f.t, this.typed(f.t, f.c ? f.c[0](b) : b)); k += w * h; };
      if (k % 4096) put(Math.min(4096 - k % 4096, e - k), 1); const rows = Math.floor((e - k) / 4096); if (rows) put(4096, rows); if (k < e) put(e - k, 1);
    }
    x.l.length = 0; this.samp(t.unit, this.sampler({ nearest: true }));
  },
  constants(sub, p) {
    const gl = this.gl, cbs = sub.st.cb; for (const x of p.consts) { const c = cbs[x.g][x.b]; if (c && (c.r || x.c !== c || x.ver !== c.ver)) this.pass(p, x, c); }
    // Blocks of constants: what is bound where stays, also from one batch to the next
    const now = this.now, B = p.blocks; if (!B.length) return; const l = this.ring ||= [], epoch = l.epoch = (l.epoch || 0) + 1;
    for (let i = 0; i < B.length; i++) {
      const x = B[i], c = cbs[x.g][x.b], u = now.ub[i] ||= { b: null, off: 0, n: 0 }; if (!c) { const z = this.zero ||= (() => { const b = gl.createBuffer(); gl.bindBuffer(gl.UNIFORM_BUFFER, b); gl.bufferData(gl.UNIFORM_BUFFER, 65536, gl.STATIC_DRAW); return b; })(); if (u.b !== z || u.n) { gl.bindBufferBase(gl.UNIFORM_BUFFER, i, z); u.b = z; u.n = 0; } continue; }
      if (c.r) {
        const r = this.res.get(c.r); if (!r || !r.data) continue; if (!(c.off & this.lim.uoff - 1) && c.off + x.n <= Gpu.padded(r.w)) { const b = this.buffer(r, 'u'); if (u.b !== b || u.off !== c.off || u.n !== x.n) { gl.bindBufferRange(gl.UNIFORM_BUFFER, i, b, c.off, x.n); u.b = b; u.off = c.off; u.n = x.n; } continue; }
        if (c.like !== r.ver || c.source !== r.serial) { this.near(r); c.like = r.ver; c.source = r.serial; c.gl = null; c.d = new Float32Array(Math.max(x.n, c.n) >> 2); new Uint8Array(c.d.buffer).set(r.data.subarray(c.off, Math.min(r.w, c.off + c.n))); }
      }
      // Constants that came with the command: a buffer of their own for every version, 256 of them in turn, but never one that this batch uses already
      const o = c.gl ||= {}; if (!o.b || o.n < x.n) {
        let d = c.d; if (d.byteLength < x.n) { d = new Float32Array(x.n >> 2); d.set(c.d); }
        if (!o.b) { if (l.length < Math.max(256, B.length)) { o.b = gl.createBuffer(); l.push(o); } else { let k = l.next || 0; while (l[k].epoch === epoch) k = (k + 1) % l.length; o.b = l[k].b; l[k].b = null; l[k] = o; l.next = (k + 1) % l.length; } } gl.bindBuffer(gl.UNIFORM_BUFFER, o.b); gl.bufferData(gl.UNIFORM_BUFFER, d, gl.STREAM_DRAW); o.n = d.byteLength;
      }
      o.epoch = epoch; if (u.b !== o.b || u.n) { gl.bindBufferBase(gl.UNIFORM_BUFFER, i, o.b); u.b = o.b; u.n = 0; }
    }
  },
  // Constants of the shader x from c: only the numbers that are different from the last batch with this program.  x.m: how many c had then; what is not given is zero
  pass(p, x, c) {
    let s; if (c.r) { const r = this.res.get(c.r); if (!r || !r.data || x.c === c && x.ver === c.ver && x.rver === r.ver && x.serial === r.serial) return; this.near(r); x.rver = r.ver; x.serial = r.serial; s = new Uint32Array(r.data.buffer, c.off, Math.max(0, Math.min(c.n, r.w - c.off)) >> 2); } else s = c.i ||= new Uint32Array(c.d.buffer, c.d.byteOffset, c.d.length);
    const l = x.i, next = !c.r && x.c === c && x.ver === c.was, m = Math.min(x.n, s.length); x.c = c; x.ver = c.ver; let i = 0, e = m; if (next) { i = c.lo; e = Math.min(m, c.hi); if (i >= e) return; } else if (x.m > m) { l.fill(0, m, x.m); e = x.m; } x.m = m;
    if (e <= m) { while (i < e && s[i] === l[i]) i++; if (i === e) return; while (s[e - 1] === l[e - 1]) e--; } i &= ~3; for (let j = Math.min(e, m) - 1; j >= i; j--) l[j] = s[j]; e = Math.min(x.n, e + 3 & ~3);
    const k = i >> 2, loc = k in x.locs ? x.locs[k] : x.locs[k] = this.gl.getUniformLocation(p.o, `${x.name}[${k}]`); if (loc) this.gl.uniform4fv(loc, x.d, i, e - i);
  },
  // Transform feedback: what the vertex shader puts out goes to buffers.  WebGL does that only for plain lists, and only to buffers that nothing
  // else uses at the time: so strips and indices are written out, and it goes to a buffer of ours first and from there to where the program wants it.
  // o.at of a target: how far it is filled.  r.far: the bytes that are newer in WebGL (in the buffer for vertices) than here, see near()
  capture(sub, p, so, M, start, count, n, bias, inst, ib, off, restart, ri) {
    const gl = this.gl, per = M === 0 ? 1 : M < 4 ? 2 : 3, T = [gl.POINTS, gl.LINES, 0, gl.TRIANGLES][M < 4 ? +(M > 0) : 3], { o: outs, st } = p.vs.so, L = p.feed; let V = count - count % per, l = null;
    if (ib || M !== 0 && M !== 1 && M !== 4) {
      let s; if (ib) { const r = this.res.get(ib.r); this.near(r); s = this.indices(r, off, ib.size, count); } else s = Uint32Array.from({ length: count }, (_, i) => start + i);
      const run = (a, e) => { if (M === 0) for (let i = a; i < e; i++) l.push(s[i]); else if (M === 1) for (let i = a; i + 1 < e; i += 2) l.push(s[i], s[i + 1]); else if (M < 4) { for (let i = a; i + 1 < e; i++) l.push(s[i], s[i + 1]); if (M === 2 && e - a > 2) l.push(s[e - 1], s[a]); } else if (M === 4) for (let i = a; i + 2 < e; i += 3) l.push(s[i], s[i + 1], s[i + 2]); else if (M === 5) for (let i = a; i + 2 < e; i++) l.push(s[i + (i - a & 1)], s[i + 1 - (i - a & 1)], s[i + 2]); else for (let i = a + 1; i + 1 < e; i++) l.push(s[a], s[i], s[i + 1]); };
      l = []; let a = 0; if (restart) for (let i = 0; i < s.length; i++) if (s[i] === ri) { run(a, i); a = i + 1; } run(a, s.length); V = l.length; start = 0; if (p.vid) this.warn('transform feedback with indices and gl_VertexID');
    }
    if (!V) return; const to = i => so[outs[i].b], res = o => o && this.res.get(o.res); let room = Infinity; for (let b = 0; b < 4; b++) if (st[b] && outs.some(x => x.b === b)) room = Math.min(room, so[b] ? Math.floor((so[b].n - so[b].at) / (st[b] * 4)) : 0);
    const done = Math.min(V * n, room - room % per), sizes = L.apart ? outs.map(x => x.n * 4) : [L.all * 4], B = this.feeds ||= []; sizes.forEach((s, i) => { gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, B[i] ||= gl.createBuffer()); gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, s * V * n, gl.STREAM_COPY); });
    this.vertices(sub, p, l ? bias : 0, inst, l); sizes.forEach((_, i) => gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, i, B[i])); gl.beginTransformFeedback(T); gl.drawArraysInstanced(T, start, V, n); gl.endTransformFeedback(); sizes.forEach((_, i) => gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, i, null)); gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, null);
    if (done > 0) sizes.forEach((s, i) => {
      gl.bindBuffer(gl.COPY_READ_BUFFER, B[i]); if (L.apart || L.plain) { const o = to(i), r = res(o); if (r && r.data) { const g = this.buffer(r, 'v'), a = o.off + o.at, e = Math.min(r.w, a + done * s); gl.bindBuffer(gl.COPY_WRITE_BUFFER, g); if (e > a) { gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER, 0, a, e - a); r.ver++; r.far = r.far ? [Math.min(r.far[0], a), Math.max(r.far[1], e)] : [a, e]; } } }
      else { const d = new Uint32Array(done * L.all); gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, d); let k = 0; for (const x of outs) { const o = so[x.b], r = res(o); if (r && r.data) { this.near(r); const D = new DataView(r.data.buffer, o.off + o.at), step = st[x.b] * 4, end = r.w - o.off - o.at; for (let v = 0; v < done; v++) for (let c = 0; c < x.n; c++) { const at = v * step + (x.at + c) * 4; if (at + 4 <= end) D.setUint32(at, d[v * L.all + k + c], true); } this.touch(r, o.off + o.at, o.off + o.at + done * step); } k += x.n; } } gl.bindBuffer(gl.COPY_READ_BUFFER, null);
    });
    const F = sub.fed ||= []; for (let b = 0; b < 4; b++) if (so[b] && st[b] && done > 0) { so[b].at += done * st[b] * 4; so[b].count += done; const i = F.indexOf(so[b]); if (i >= 0) F.splice(i, 1); F.push(so[b]); if (F.length > 16) F.shift(); } return Math.max(0, done / per);
  },
  near(r) {
    if (!r.far) return; const gl = this.gl, [a, b] = r.far; r.far = null; const g = this.buffer(r, 'v'); gl.bindBuffer(gl.COPY_READ_BUFFER, g); gl.getBufferSubData(gl.COPY_READ_BUFFER, a, r.data, a, b - a); gl.bindBuffer(gl.COPY_READ_BUFFER, null); this.touch(r, a, b); r.gl.v.l.length = 0;
  },
  spelled(i, r, off, stride, f, l, bias) {   // the vertices that the indices l name, one after the other
    this.near(r); const gl = this.gl, s = f.b + 3 & ~3, d = new Uint8Array(l.length * s), D = r.data; for (let k = 0; k < l.length; k++) { const a = off + (l[k] + bias) * stride, b = k * s; if (a >= 0 && a + f.b <= r.w) for (let j = 0; j < f.b; j++) d[b + j] = D[a + j]; }
    const b = (this.spell ||= [])[i] ||= gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.now.ab = b); gl.bufferData(gl.ARRAY_BUFFER, d, gl.STREAM_DRAW); return { b, stride: s };
  },
  // count indices in r, as many as there are; without a copy if they are aligned
  indices(r, off, size, count) { const A = size === 1 ? Uint8Array : size === 2 ? Uint16Array : Uint32Array; count = Math.max(0, Math.min(count, Math.floor((r.w - off) / size))); return off % size ? new A(r.data.slice(off, off + count * size).buffer) : new A(r.data.buffer, off, count); },
  // room for indices that are written anew, used again and again; what is exceptionally large is not kept
  room(n) { if (n > 1 << 20) return new Uint32Array(n); if (!this.spare || this.spare.length < n) this.spare = new Uint32Array(n); return this.spare; },
  // What is flat comes from the last corner of a triangle in WebGL, and from the first one in Direct3D: so the triangles are turned
  turned(sub, p, M, start, count, n, bias, inst, indexed, indirect, restart, ri) {
    const gl = this.gl, ib = sub.st.ib, r = indexed ? ib && this.res.get(ib.r) : null; if (indexed && (!r || !r.data)) return; if (r) this.near(r); const off = indexed ? ib.off + (indirect ? start * ib.size : 0) : 0, m = indexed ? r.turns ||= new Map() : this.turns ||= new Map(), key = [M, count, indexed ? off : start, indexed ? ib.size : 0, restart ? ri : -1].join(); let t = m.get(key);
    if (!t || t.ver !== (r ? r.ver : 0)) {
      const s = indexed ? this.indices(r, off, ib.size, count) : null, all = s ? s.length : count, at = i => s ? s[i] : start + i, o = this.room(all * (M === 1 || M === 4 ? 1 : M < 4 ? 2 : 3)); let k = 0;
      const run = (a, e) => {
        if (M === 4 || M === 5) for (let i = a; i + 2 < e; i += M === 4 ? 3 : 1) { const odd = M === 5 && i - a & 1; o[k++] = at(i + (odd ? 2 : 1)); o[k++] = at(i + (odd ? 1 : 2)); o[k++] = at(i); } else if (M === 6) for (let i = a + 1; i + 1 < e; i++) { o[k++] = at(i + 1); o[k++] = at(a); o[k++] = at(i); }
        else { for (let i = a; i + 1 < e; i += M === 1 ? 2 : 1) { o[k++] = at(i + 1); o[k++] = at(i); } if (M === 2 && e - a > 2) { o[k++] = at(a); o[k++] = at(e - 1); } } };
      let a = 0; if (s && restart) for (let i = 0; i < all; i++) if (s[i] === ri) { run(a, i); a = i + 1; } run(a, all);
      if (m.size > 200) { for (const x of m.values()) gl.deleteBuffer(x.b); this.now.ib = null; m.clear(); t = null; } if (!t) m.set(key, t = { b: gl.createBuffer() }); t.ver = r ? r.ver : 0; t.n = k; this.index(t.b); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, o.subarray(0, k), gl.DYNAMIC_DRAW);
    }
    this.vertices(sub, p, indexed ? bias : 0, inst); this.index(t.b); const T = M > 3 ? gl.TRIANGLES : gl.LINES; if (t.n) if (n > 1 || inst) gl.drawElementsInstanced(T, t.n, gl.UNSIGNED_INT, 0, n); else gl.drawElements(T, t.n, gl.UNSIGNED_INT, 0);
  },
  vertices(sub, p, bias, inst, l) {
    const gl = this.gl, now = this.now, { st } = sub, ve = sub.objs.get(st.ve), F = ve ? (ve.vf ||= ve.e.map(e => this.fmts.vertex.get(e.f) || null)) : []; let used = 0;
    for (const i of p.ins) {
      const f = F[i], e = f && ve.e[i], b = e && st.vb[e.vb], r = b && this.res.get(b.r); if (!f || !r || !r.data) { this.constant(i, null); continue; }
      if (!b.stride) { this.constant(i, f, r, b.off + e.off); continue; }
      let off = b.off + e.off + (e.div ? inst : bias) * b.stride, stride = b.stride, buf; used |= 1 << i;
      if (l && !e.div) { const t = this.spelled(i, r, b.off + e.off, stride, f, l, bias); buf = t.b; stride = t.stride; off = 0; } else if (stride > 255 || stride % f.a || off % f.a || off < 0) { const t = this.repack(r, b.off + e.off, stride, f); buf = t.b; stride = t.stride; off = (e.div ? inst : bias) * stride; if (off < 0) { this.warn('negative base vertex'); off = 0; } } else buf = this.buffer(r, 'v');
      let a = now.attr[i]; if (a && a.b === buf && a.off === off && a.stride === stride && a.f === f && a.div === e.div) continue; if (now.ab !== buf) { gl.bindBuffer(gl.ARRAY_BUFFER, buf); now.ab = buf; }
      if (f.int) gl.vertexAttribIPointer(i, f.c, f.t, stride, off); else gl.vertexAttribPointer(i, f.c, f.t, f.norm, stride, off); if (!a || a.div !== e.div) gl.vertexAttribDivisor(i, e.div); if (!a) a = now.attr[i] = {}; a.b = buf; a.off = off; a.stride = stride; a.f = f; a.div = e.div;
    }
    const was = this.attrs || 0, ch = used ^ was; if (ch) { for (let i = 0; i < 16; i++) if (ch >> i & 1) { if (used >> i & 1) gl.enableVertexAttribArray(i); else gl.disableVertexAttribArray(i); } this.attrs = used; }
  },
  constant(i, f, r, off) {             // the same for all vertices
    const c = this.now.same[i] ||= {}, ver = r ? r.ver : 0; if (c.f === f && c.r === r && c.off === off && c.ver === ver) return; c.f = f; c.r = r; c.off = off; c.ver = ver; const gl = this.gl; if (r) this.near(r); if (!f) { gl.vertexAttrib4f(i, 0, 0, 0, 1); return; }
    if (off < 0 || off + f.b > r.w) return; const d = new DataView(r.data.buffer, off, f.b), v = [0, 0, 0, 1], t = f.t, norm = (x, m) => f.norm ? Math.max(-1, x / m) : x;
    if (t === gl.UNSIGNED_INT_2_10_10_10_REV || t === gl.INT_2_10_10_10_REV) { const x = d.getUint32(0, true), signed = t === gl.INT_2_10_10_10_REV; for (let c = 0; c < 4; c++) { const n = c === 3 ? 2 : 10, b = x >>> c * 10 & (1 << n) - 1; v[c] = norm(signed ? b << 32 - n >> 32 - n : b, (1 << (signed ? n - 1 : n)) - 1); } }
    else for (let c = 0; c < f.c; c++) v[c] = t === gl.FLOAT ? d.getFloat32(c * 4, true) : t === gl.HALF_FLOAT ? Gpu.float(d.getUint16(c * 2, true)) : t === gl.UNSIGNED_BYTE ? norm(d.getUint8(c), 255) : t === gl.BYTE ? norm(d.getInt8(c), 127) : t === gl.UNSIGNED_SHORT ? norm(d.getUint16(c * 2, true), 65535) : t === gl.SHORT ? norm(d.getInt16(c * 2, true), 32767) : t === gl.INT ? d.getInt32(c * 4, true) : t === gl.UNSIGNED_INT ? d.getUint32(c * 4, true) : 0;
    if (f.int === 'i') gl.vertexAttribI4i(i, ...v); else if (f.int) gl.vertexAttribI4ui(i, ...v); else gl.vertexAttrib4f(i, ...v);
  },
  repack(r, off, stride, f) {          // WebGL wants aligned vertices of at most 255 bytes.  Only those that have changed are written again
    const k = `${off}.${stride}.${f.b}`, m = r.packs ||= new Map(); this.near(r); let t = m.get(k); if (t && !t.l.length) return t; const gl = this.gl, n = Math.max(0, Math.floor((r.w - off - f.b) / stride) + 1), s = f.b + 3 & ~3, fresh = !t; if (fresh) m.set(k, t = { b: gl.createBuffer(), stride: s, l: [0, r.w] });
    for (let i = 0; i < t.l.length; i += 2) {
      const a = fresh ? 0 : Math.max(0, Math.floor((t.l[i] - off - f.b) / stride) + 1), e = fresh ? n : Math.min(n, Math.ceil((t.l[i + 1] - off) / stride)); if (a >= e && !fresh) continue;
      const d = new Uint8Array((e - a) * s); for (let i = a, b = 0; i < e; i++, b += s) for (let j = 0, at = off + i * stride; j < f.b; j++) d[b + j] = r.data[at + j]; if (this.now.ab !== t.b) gl.bindBuffer(gl.ARRAY_BUFFER, this.now.ab = t.b);
      if (a === 0 && e === n) gl.bufferData(gl.ARRAY_BUFFER, d, gl.DYNAMIC_DRAW); else gl.bufferSubData(gl.ARRAY_BUFFER, a * s, d);
    } t.l.length = 0; return t;
  },
  // how triangles are cut, drawn and compared, depth, stencil.  cap() forgets now.rs if it changes something, therefore now.rs comes last
  fixed(st, rs, dsa, a2c, has) {
    const gl = this.gl, now = this.now;
    this.cap(gl.CULL_FACE, rs.cull > 0); if (rs.cull && now.cull !== rs.cull) { gl.cullFace(rs.cull === 1 ? gl.FRONT : rs.cull === 2 ? gl.BACK : gl.FRONT_AND_BACK); now.cull = rs.cull; } if (now.ccw !== rs.ccw) { gl.frontFace(rs.ccw ? gl.CW : gl.CCW); now.ccw = rs.ccw; }
    this.cap(gl.POLYGON_OFFSET_FILL, !!rs.offt); if (rs.offt && now.offt !== rs) { now.offt = rs; if (rs.oc && this.poc) this.poc.polygonOffsetClampEXT(rs.os, rs.ou, rs.oc); else gl.polygonOffset(rs.os, rs.ou); } this.cap(gl.RASTERIZER_DISCARD, !!rs.discard); if (this.pmode) { const m = rs.fill === 1 ? this.pmode.LINE_WEBGL : this.pmode.FILL_WEBGL; if (now.pm !== m) { this.pmode.polygonModeWEBGL(gl.FRONT_AND_BACK, m); now.pm = m; } } if (this.clampZ) this.cap(this.clampZ.DEPTH_CLAMP_EXT, !rs.zclip);
    if (this.pv && now.first !== rs.first) { this.pv.provokingVertexWEBGL(rs.first ? this.pv.FIRST_VERTEX_CONVENTION_WEBGL : this.pv.LAST_VERTEX_CONVENTION_WEBGL); now.first = rs.first; } this.cap(gl.SAMPLE_ALPHA_TO_COVERAGE, a2c); this.cap(gl.SCISSOR_TEST, !!rs.sc);
    this.cap(gl.DEPTH_TEST, has && !!dsa.z); const s = has && !!dsa.st[0].on; this.cap(gl.STENCIL_TEST, s);
    if (now.dsa !== dsa || now.ref !== st.ref || now.has !== has) {
      now.dsa = dsa; now.ref = st.ref; now.has = has; gl.depthMask(!!dsa.zw && has); if (dsa.z) gl.depthFunc(gl.NEVER + dsa.zf);
      if (s) { const op = o => [gl.KEEP, gl.ZERO, gl.REPLACE, gl.INCR, gl.DECR, gl.INCR_WRAP, gl.DECR_WRAP, gl.INVERT][o], b = dsa.st[1].on ? dsa.st[1] : dsa.st[0], rf = [st.ref & 255, dsa.st[1].on ? st.ref >> 8 & 255 : st.ref & 255]; [dsa.st[0], b].forEach((x, i) => { const F = i ? gl.BACK : gl.FRONT; gl.stencilFuncSeparate(F, gl.NEVER + x.f, rf[i], b.vm); gl.stencilOpSeparate(F, op(x.sf), op(x.zf), op(x.zp)); gl.stencilMaskSeparate(F, b.wm); }); if (dsa.st[1].on && (dsa.st[0].vm !== dsa.st[1].vm || dsa.st[0].wm !== dsa.st[1].wm || rf[0] !== rf[1])) this.warn('two different stencil masks'); }
    } now.rs = rs; now.a2c = a2c;
  },
  blending(st, d, bl, rf) {
    const gl = this.gl, now = this.now;
    now.blend = bl; now.bd = d; now.bcol = st.bcol; now.rf = rf; const b1 = this.bfe; const F = (x, al) => { x = rf && rf.x ? x === 4 ? 1 : x === 20 ? 17 : x === 6 ? 17 : x : x; if (rf && rf.a) x = x === 4 ? 5 : x === 20 ? 21 : x === 3 && !al ? 3 : x; return [gl.ZERO, gl.ONE, gl.SRC_COLOR, gl.SRC_ALPHA, gl.DST_ALPHA, gl.DST_COLOR, gl.SRC_ALPHA_SATURATE, gl.CONSTANT_COLOR, gl.CONSTANT_ALPHA, b1 ? b1.SRC1_COLOR_WEBGL : gl.ONE, b1 ? b1.SRC1_ALPHA_WEBGL : gl.SRC_ALPHA, 0, 0, 0, 0, 0, 0, gl.ZERO, gl.ONE_MINUS_SRC_COLOR, gl.ONE_MINUS_SRC_ALPHA, gl.ONE_MINUS_DST_ALPHA, gl.ONE_MINUS_DST_COLOR, 0, gl.ONE_MINUS_CONSTANT_COLOR, gl.ONE_MINUS_CONSTANT_ALPHA, b1 ? b1.ONE_MINUS_SRC1_COLOR_WEBGL : gl.ZERO, b1 ? b1.ONE_MINUS_SRC1_ALPHA_WEBGL : gl.ZERO][x] ?? gl.ONE; }, E = e => [gl.FUNC_ADD, gl.FUNC_SUBTRACT, gl.FUNC_REVERSE_SUBTRACT, gl.MIN, gl.MAX][e], o = rf && rf.o || 'xyzw';
    const set = (r, i) => { const on = r.on || bl.logic && bl.op !== 12; if (i === null) { this.cap(gl.BLEND, !!on && (!rf || rf.k === 'f')); } else if (on) this.idb.enableiOES(gl.BLEND, i); else this.idb.disableiOES(gl.BLEND, i); if (!on) return; let a = [E(r.f), E(r.fa)], b = [F(r.s), F(r.d), F(r.sa, 1), F(r.da, 1)]; if (rf && rf.a) { a = [E(r.fa), E(r.fa)]; const x = [F(r.sa), F(r.da)]; b = [...x, ...x]; } if (bl.logic) { const [x, y] = this.logic(bl.op); a = [gl.FUNC_ADD, gl.FUNC_ADD]; b = [x, y, x, y]; } else if (this.two(bl) === 2) { a = [gl.FUNC_ADD, gl.FUNC_ADD]; b = [gl.ONE, gl.SRC_ALPHA, gl.ZERO, gl.ONE]; }
      if (i === null) { gl.blendEquationSeparate(...a); gl.blendFuncSeparate(...b); } else { this.idb.blendEquationSeparateiOES(i, ...a); this.idb.blendFuncSeparateiOES(i, ...b); } };
    if (bl.ind && this.idb && d.c.length > 1) { now.cap.delete(gl.BLEND); d.c.forEach((c, i) => c && set(bl.rt[i], i)); } else set(bl.rt[0], null); gl.blendColor(...[0, 1, 2, 3].map(i => st.bcol['xyzw'.indexOf(o[i])]));
    const m = r => [0, 1, 2, 3].map(i => !!(r.m >> 'xyzw'.indexOf(o[i]) & 1)); now.mask = null; if (rf && rf.a) gl.colorMask(!!(bl.rt[0].m & 8), true, true, true); else if (bl.ind && this.idb && d.c.length > 1) d.c.forEach((c, i) => c && this.idb.colorMaskiOES(i, ...m(bl.rt[i]))); else { const x = m(bl.rt[0]); gl.colorMask(...x); now.mask = x.every(Boolean) ? 15 : null; }
  },
  raster(sub, d, rs, dsa, bl) {
    const gl = this.gl, now = this.now, { st } = sub, a2c = !!(bl.a2c && d.at.ms), has = !!d.at.z, c = d.first ??= d.c.find(Boolean) || null, rf = c && c.r.f;
    if (now.rs !== rs || now.a2c !== a2c || now.dsa !== dsa || now.ref !== st.ref || now.has !== has) this.fixed(st, rs, dsa, a2c, has);
    if (now.blend !== bl || now.bcol !== st.bcol || now.rf !== rf || bl.ind && now.bd !== d) this.blending(st, d, bl, rf);
    // viewport and scissors: what is cut off is given to WebGL, the rest does the shader
    if (rs.sc && now.sc !== st.sc) { const [a, b, c, e] = now.sc = st.sc; gl.scissor(a, b, Math.max(0, c - a), Math.max(0, e - b)); }
    let v = sub.view; if (!v || v.a !== st.vp || v.dw !== d.w || v.dh !== d.h || v.hz !== rs.halfz) {
      const [sx, sy, sz, tx, ty, tz] = st.vp, x0 = Math.max(0, Math.floor(tx - Math.abs(sx) + 1e-3)), y0 = Math.max(0, Math.floor(ty - Math.abs(sy) + 1e-3)), x1 = Math.min(d.w, Math.ceil(tx + Math.abs(sx) - 1e-3)), y1 = Math.min(d.h, Math.ceil(ty + Math.abs(sy) - 1e-3)), w = x1 - x0, h = y1 - y0;
      let n = rs.halfz ? tz : tz - sz, f = tz + sz, zs = rs.halfz ? 2 : 1, zt = rs.halfz ? -1 : 0; if (n > f) { [n, f] = [f, n]; zs = -zs; zt = -zt; }
      v = sub.view = { a: st.vp, dw: d.w, dh: d.h, hz: rs.halfz, none: w <= 0 || h <= 0, x0, y0, w, h, n: Math.max(0, Math.min(1, n)), f: Math.max(0, Math.min(1, f)), vp: [2 * sx / w, 2 * sy / h, (tx - x0) * 2 / w - 1, (ty - y0) * 2 / h - 1], zs, zt };
    }
    const o = now.vp; if (o !== v && !v.none) { if (!o || o.x0 !== v.x0 || o.y0 !== v.y0 || o.w !== v.w || o.h !== v.h || o.n !== v.n || o.f !== v.f) { gl.viewport(v.x0, v.y0, v.w, v.h); gl.depthRange(v.n, v.f); } now.vp = v; } return v;
  },
  // a program may read from a picture that it draws to
  loops(sub, d) {
    if (!this.smooth && sub.lv === sub.vv && sub.ld === d && sub.lg === this.gone && !sub.lr) return; const { st, objs } = sub; let any = false;
    for (const l of st.views) for (const h of l) { const v = h && objs.get(h), r = v && this.res.get(v.res); if (!r || !r.tex) continue; if (r.rb || r.part) this.plain(r); if (d.rs.includes(r)) { this.reflect(r); any = true; } } sub.lv = sub.vv; sub.ld = d; sub.lg = this.gone; sub.lr = any;
  },
  // WebGL starts a strip or a list anew at the highest number.  -> whether that is not in these indices.  r.free: what is known, until touch() finds a change there
  free(r, size, off, count) {
    const k = r.free, e = off + count * size, on = k && k.size === size; if (on && off >= k.a && e <= k.b) return true; const s = this.indices(r, off, size, count); if (s.length < count || s.includes(2 ** (8 * size) - 1)) return false;
    if (on && off <= k.b && e >= k.a) { k.a = Math.min(k.a, off); k.b = Math.max(k.b, e); } else r.free = { size, a: off, b: e }; return true;
  },
  // how many points, lines or triangles these are
  figures(M, count) { return Math.max(0, M === 0 || M === 2 ? count : M === 1 ? count >> 1 : M === 3 ? count - 1 : M === 4 ? Math.floor(count / 3) : count - 2); },
  // whether the batch at b needs nothing but what is set for the one at a.  off: where its indices are, in r
  follows(a, b, len, M, r, size, off) {
    const { w } = this; if (b + len > w.length || w[b - 1] !== w[a - 1]) return false; const n = w[b + 1], restart = w[a + 7]; if (!n || !w[b + 4] || w[b + 2] !== w[a + 2] || w[b + 3] !== w[a + 3] || w[b + 6] !== w[a + 6] || w[b + 7] !== restart || restart && w[b + 8] !== w[a + 8] || w[b + 11]) return false;
    return r ? !(off % size) && off + n * size <= Math.min(r.w, 0x7fffffff) && (restart || size === 4 || M === 4 || M < 2 || this.free(r, size, off, n)) : w[b] + n <= 0x7fffffff;
  },
  // Things with a place or a colour each: the same short list of constants before every batch.  It goes to WebGL straight from the stream, which costs less than to
  // compare it, and only the last one is kept.  Where several batches follow each other without a change this ends, because run() can join them
  row(sub, p, x, a, len, M, r, T, k, off, bias, sum) {
    const { w, f, gl } = this, { ib, cb } = sub.st, R = this.batch, IB = 3 << 16 | 11, size = r ? ib.size : 1, end = w.length, h = w[k], g = w[k + 1], b = w[k + 2], n = x.n, loc = x.locs[0]; let last = 0;
    while (k < end && w[k] === h && w[k + 1] === g && w[k + 2] === b) {
      let j = k + 3 + n, o = off; if (r && w[j] === IB && w[j + 1] === ib.r && w[j + 2] === size) { o = w[j + 3]; j += 4; } const q = j + 1, next = q + len; if (!this.follows(a, q, len, M, r, size, o) || w[q + 4] > 1 || r && w[q + 5] !== bias || next < end && (w[next] === w[a - 1] || r && w[next] === IB)) break;
      last = k + 3; gl.uniform4fv(loc, f, last, n); off = o; const c = w[q + 1]; if (r) gl.drawElements(M, c, T, off); else gl.drawArrays(M, w[q], c); R.draws++; if (sum) R.figures += this.figures(M, c); k = next;
    }
    R.next = k; R.off = off; if (!last) return; let c = cb[g][b]; if (!c || c.r || c.d.length !== n) c = cb[g][b] = { d: new Float32Array(n) };
    const i = c.i ||= new Uint32Array(c.d.buffer, c.d.byteOffset, n), l = x.i; for (let j = 0; j < n; j++) i[j] = l[j] = w[last + j]; c.was = -1; c.gl = null; x.c = c; x.m = n; x.ver = c.ver = ++sub.cver;
  },
  // Most batches differ from the one before them only in constants, in pictures of the same format and in where their vertices and indices are.  So this draws the batch at a and goes on
  // in the stream as long as nothing else changes.  Batches with nothing between them become one: lists that lie side by side a longer list, others one call of
  // WEBGL_multi_draw.  What it has read is in st, as if it had come the usual way: that can go on at any command.
  // r: the buffer of the indices, of type T, or null.  -> draws: how many batches, figures: of how many triangles, next: where the stream goes on
  run(sub, p, d, a, len, M, r, T) {
    const { w, gl } = this, { st } = sub, R = this.batch ||= { first: new Int32Array(256), count: new Int32Array(256), draws: 0, figures: 0, next: 0, off: 0 }, { first, count } = R, IB = 3 << 16 | 11, ib = st.ib, size = r ? ib.size : 1, inst = w[a + 6], group = M === 0 ? 1 : M === 1 ? 2 : M === 4 ? 3 : 0, sum = sub.ps && sub.ps.length > 0, end = w.length;
    let at = a, off = r ? ib.off : 0, k = 0, bias = w[a + 5]; R.draws = R.figures = 0;
    for (;;) {
      const n = w[at + 4]; if (n > 1 || inst) { const c = w[at + 1]; if (r) gl.drawElementsInstanced(M, c, T, off, n); else gl.drawArraysInstanced(M, w[at], c, n); R.draws++; if (sum) R.figures += n * this.figures(M, c); k = at + len; }
      else {
        let used = 0, total = 0, join = group > 0;
        for (;;) {
          const c = w[at + 1], b = r ? off : w[at]; if (join && (c % group || used && b !== first[0] + total * size)) join = false; first[used] = b; count[used++] = c; total += c; if (sum) R.figures += this.figures(M, c); k = at + len; if (used === 256 || k >= end) break;
          let j = k, o = off; if (r && w[j] === IB && w[j + 1] === ib.r && w[j + 2] === size) { o = w[j + 3]; j += 4; } if (!this.follows(a, j + 1, len, M, r, size, o) || w[j + 5] > 1 || r && w[j + 6] !== bias) break; at = j + 1; off = o;
        }
        if (used === 1 || join && (!r || total <= 65536 && this.free(r, size, first[0], total))) { if (r) gl.drawElements(M, total, T, first[0]); else gl.drawArrays(M, first[0], total); }
        else if (this.multi) { if (r) this.multi.multiDrawElementsWEBGL(M, count, 0, T, first, 0, used); else this.multi.multiDrawArraysWEBGL(M, first, 0, count, 0, used); }
        else for (let i = 0; i < used; i++) if (r) gl.drawElements(M, count[i], T, first[i]); else gl.drawArrays(M, first[i], count[i]);
        R.draws += used;
      }
      const x = k < end && (w[k] & 255) === 12 && !inst ? p.slots[w[k + 1] << 5 | w[k + 2]] : null; if (x && x.n <= 16 && w[k] >>> 16 === x.n + 2) { this.row(sub, p, x, a, len, M, r, T, k, off, bias, sum); k = R.next; off = R.off; }
      let any = false, other = false; const seen = sub.vv; for (; k < end; k += (w[k] >>> 16) + 1) { const h = w[k], c = h & 255; if (c === 12 || c === 27) { this.given(sub, c, k + 1, h >>> 16); any = true; } else if (c === 6) { this.given(sub, c, k + 1, h >>> 16); other = true; } else if (c === 10 || c === 18) this.given(sub, c, k + 1, h >>> 16); else if (r && h === IB && w[k + 1] === ib.r && w[k + 2] === size) off = w[k + 3]; else break; }
      if (!this.follows(a, k + 1, len, M, r, size, off)) break; at = k + 1;
      if (sub.vv !== seen) { if (this.smooth) break; this.loops(sub, d); if (sub.lr || !this.fits(sub, p)) break; sub.prog.vv = sub.vv; this.textures(sub, p, d); } if (any) this.constants(sub, p);
      if (other || r && w[at + 5] !== bias) { bias = w[at + 5]; this.vertices(sub, p, r ? bias | 0 : 0, inst); this.base(p, r ? bias | 0 : 0); }
    }
    if (r && off !== ib.off) st.ib = { r: ib.r, size, off }; R.next = k; return R;
  },
  base(p, b) { if (p.vid && p.u.base && p.base !== b) { p.base = b; this.gl.uniform1i(p.u.base, b); } },      // what gl_VertexID begins with
  draw(sub, a, len, next) {           // -> where to go on in the stream, if it has done more than this batch
    const { w, gl, now } = this, { st, objs } = sub; let start = w[a], count = w[a + 1], n = w[a + 4], bias = w[a + 5] | 0, inst = w[a + 6]; const mode = w[a + 2], indexed = w[a + 3], restart = w[a + 7], ri = w[a + 8], indirect = len > 14 && !!w[a + 14];
    if (indirect) {        // the numbers are in a buffer
      const r = this.res.get(w[a + 14]); if (!r || !r.data) return; this.near(r); const o = w[a + 15]; if (o + (indexed ? 20 : 16) > r.w) return; const d = new DataView(r.data.buffer, o); count = d.getUint32(0, true); n = d.getUint32(4, true); start = d.getUint32(8, true); if (indexed) { bias = d.getInt32(12, true); inst = d.getUint32(16, true); } else inst = d.getUint32(12, true);
    }
    if (w[a + 11] && !indirect) { const t = sub.fed && sub.fed.findLast(t => t.n === w[a + 11]); count = t ? t.count : 0; }      // as many as transform feedback has written
    if (!count || !n || mode > 6 && mode !== 9) { if (mode > 6) this.warn('primitives ' + mode); return; } const d = this.look(sub); this.loops(sub, d); this.frame(sub, d);
    const rs = objs.get(st.rs), dsa = objs.get(st.dsa), bl = objs.get(st.blend); if (!rs || !dsa || !bl || d.none) return; const fb = this.target(d.at); if (!fb.ok) return;
    const p = this.program(sub, d, rs, dsa, mode === 0, bl); if (!p || p.bad) return; if (st.sh[2]) this.warn('geometry shader');
    this.drawBuffers(fb, p.writes, d.c.length); const v = this.raster(sub, d, rs, dsa, bl); if (!v || v.none && !rs.discard) return; if (now.prog !== p) { gl.useProgram(p.o); now.prog = p; }
    const u = p.u, z = p.z, size = Math.max(1, rs.psize); if (p.view !== v) { p.view = v; gl.uniform4f(u.vp, v.vp[0], v.vp[1], v.vp[2], v.vp[3]); } if (z[0] !== v.zs || z[1] !== v.zt || z[2] !== size || z[3] !== rs.psv) { z[0] = v.zs; z[1] = v.zt; z[2] = size; z[3] = rs.psv; gl.uniform4f(u.z, v.zs, v.zt, size, rs.psv); }
    if (u.fs && (p.fsv[0] !== dsa.ref || p.fsv[1] !== d.h)) { p.fsv[0] = dsa.ref; p.fsv[1] = d.h; gl.uniform4f(u.fs, dsa.ref, d.h, 0, 0); } if (u.clip && p.clip !== st.clip) { p.clip = st.clip; gl.uniform4fv(u.clip, st.clip); } this.base(p, indexed ? bias : 0);
    this.constants(sub, p); this.textures(sub, p, d); if (sub.qs && sub.qs.length) this.count(sub); else if (now.q) this.uncount(); const M = mode === 9 ? gl.TRIANGLE_FAN : mode, so = p.vs.so && st.so && st.so.length ? st.so.map(h => objs.get(h)) : null; let fed = 0, R = null;
    // What follows can go along if it can be seen from here that nothing has to be looked at again for it.  Not where a batch reads what the one before it has drawn
    const c = next < w.length ? w[next] : 0, more = (c === w[a - 1] || this.along[c & 255] || indexed && c === (3 << 16 | 11)) && (len === 12 || len === 14) && !w[a + 11] && mode !== 9 && !d.small && !sub.lr && !this.debug;
    if (so && (!indexed || st.ib && this.res.get(st.ib.r))) fed = this.capture(sub, p, so, M, start, count, n, bias, inst, indexed ? st.ib : null, indexed ? st.ib.off + (indirect ? start * st.ib.size : 0) : 0, restart, ri) || 0;
    else if (p.flat && rs.first && !this.pv && M !== 0) { this.turned(sub, p, M, start, count, n, bias, inst, indexed, indirect, restart, ri); }
    else if (!indexed) { this.vertices(sub, p, 0, inst); if (more) R = this.run(sub, p, d, a, len, M, null, 0); else if (n > 1 || inst) gl.drawArraysInstanced(M, start, count, n); else gl.drawArrays(M, start, count); }
    else {
      const ib = st.ib, r = ib && this.res.get(ib.r), size = ib && ib.size; if (!r || !r.data) return; this.near(r); const off = ib.off + (indirect ? start * size : 0);     // else Mesa has put the start into the offset
      const T = size === 1 ? gl.UNSIGNED_BYTE : size === 2 ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT, all = 2 ** (8 * size) - 1, whole = off + count * size <= r.w; if (!whole) count = Math.max(0, Math.floor((r.w - off) / size)); this.vertices(sub, p, bias, inst);
      if (restart && ri !== all || off % size || !restart && size < 4 && M !== 4 && M !== 0 && M !== 1 && !this.free(r, size, off, count)) {      // written anew for WebGL, if they are not still there
        const x = this.expanded, mark = restart ? ri : -1; this.index(this.ibo ||= gl.createBuffer()); if (!x || x.serial !== r.serial || x.ver !== r.ver || x.off !== off || x.size !== size || x.count !== count || x.mark !== mark) { const s = this.indices(r, off, size, count), t = this.room(s.length); if (restart) for (let i = 0; i < s.length; i++) t[i] = s[i] === ri ? 0xffffffff : s[i]; else t.set(s); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, t.subarray(0, s.length), gl.STREAM_DRAW); this.expanded = { serial: r.serial, ver: r.ver, off, size, count, mark }; }
        if (n > 1 || inst) gl.drawElementsInstanced(M, count, gl.UNSIGNED_INT, 0, n); else gl.drawElements(M, count, gl.UNSIGNED_INT, 0);
      } else { this.index(this.buffer(r, 'i')); if (more && whole) R = this.run(sub, p, d, a, len, M, r, T); else if (n > 1 || inst) gl.drawElementsInstanced(M, count, T, off, n); else gl.drawElements(M, count, T, off); }
    }
    const draws = R ? R.draws : 1; if (sub.ps && sub.ps.length) { const g = R ? R.figures : n * this.figures(M, count); for (const q of sub.ps) q.sum += q.q === 6 ? fed : g; }
    for (const c of d.c) if (c) c.r.ver += draws; if (d.at.z && !d.small && (dsa.z && dsa.zw || dsa.st[0].on)) d.at.z.r.ver += draws; this.draws = (this.draws || 0) + draws; if (this.debug) { const e = gl.getError(); if (e) this.warn(`GL error ${e.toString(16)} in a draw`, JSON.stringify({ mode, count, indexed, vs: p.vs.text, fs: p.fs.text }).slice(0, 3000)); }
    return R ? R.next : 0;
  },
});
