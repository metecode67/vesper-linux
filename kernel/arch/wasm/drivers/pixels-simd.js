// SPDX-License-Identifier: GPL-2.0
// Optional WebAssembly SIMD prologue for pixels.c. Build both paths from the
// same kernel so a saved desktop can move between machines with different CPUs.
// The scalar compiler never sees v128. Only the code section changes.
'use strict';

function leb(n) {
  const out = [];
  do { out.push((n & 127) | (n > 127 ? 128 : 0)); } while (n >>>= 7);
  return out;
}

// Parameters after memory64 lowering: dst i64, src i64, pixels i32, format i32.
// The caller has separate row and output buffers. Leave 0..3 pixels for pixels.c.
function prefix(v) {
  const code = [], emit = (...bytes) => code.push(...bytes);
  const get = i => emit(0x20, ...leb(i)), set = i => emit(0x21, ...leb(i));
  const simd = (op,...args) => emit(0xfd,...leb(op),...args);
  const splat = n => { emit(0x41,...leb(n)); simd(0x11); }; // i32x4.splat (positive 255 or zero)
  const shift = (op,bits) => { if (bits) { emit(0x41,bits); simd(op); } };
  const shl = bits => shift(0xab,bits), shr = bits => shift(0xad,bits);
  const alpha = v+1;
  function colors(swapped) {
    // One pixel per i32 lane. Use the same integer numerator and truncate
    // after division. For results below 255, any nonzero remainder is at
    // least 1/255 away from the next integer, well above float32 rounding.
    get(alpha); shl(24);
    for (let i = 0; i < 3; i++) {
      get(v); shr((swapped ? i : 2-i)*8); splat(255); simd(0x4e); // isolate channel
      splat(255); simd(0xb5); simd(0xfa);     // i32x4.mul, f32x4.convert_i32x4_s
      get(alpha); simd(0xfa); simd(0xe7);     // f32x4.div
      simd(0xf8); splat(255); simd(0xb6);     // trunc_sat, min_s
      shl(i*8); simd(0x50);                   // pack with v128.or
    }
    // Clear lanes with zero alpha, including malformed RGB at alpha zero.
    get(alpha); splat(0); simd(0x37); simd(0x4f);
  }
  function opaque(swapped, hasAlpha, src = v) {
    get(src);
    if (!swapped) {
      get(src);
      simd(0x0d, 2,1,0,3, 6,5,4,7, 10,9,8,11, 14,13,12,15);
    }
    if (!hasAlpha) { splat(255); shl(24); simd(0x50); }
  }
  function loop(swapped, hasAlpha, groups) {
    const pixels = groups*4;
    emit(0x02,0x40, 0x03,0x40);                 // block, loop
    get(2); emit(0x41,pixels, 0x49, 0x0d,1);   // break if fewer than pixels
    // Common case for ARGB windows with no transparency. Test sixteen
    // alpha bytes together before switching to the four-pixel loop.
    const check = hasAlpha && groups === 4;
    if (check) {
      for (let i=0; i<groups; i++) {
        get(1); emit(0xa7); simd(0,2,i*16); emit(0x22,...leb(v+i));
        if (i) simd(0x4e);
      }
      shr(24); splat(255); simd(0x37); simd(0xa3);
      emit(0x45,0x0d,1);                        // break on any non-opaque pixel
    }
    for (let i=0; i<groups; i++) {
      get(0); emit(0xa7);
      if (!check) { get(1); emit(0xa7); simd(0,2,i*16); set(v); }
      if (hasAlpha && !check) {
        get(v); shr(24); set(alpha);
        get(alpha); splat(255); simd(0x37); simd(0xa3); // i32x4.eq, all_true
        emit(0x04,0x7b);                        // if (result v128)
        opaque(swapped,true);
        emit(0x05);
        get(alpha); simd(0x53); emit(0x04,0x7b); // any nonzero alpha?
        colors(swapped);
        emit(0x05); get(alpha); emit(0x0b, 0x0b);
      } else opaque(swapped,hasAlpha,check ? v+i : v);
      simd(0x0b,2,i*16);                        // v128.store
    }
    for (const i of [0,1]) {
      get(i); emit(0x42,...(pixels === 16 ? [0xc0,0] : [16]), 0x7c); set(i);
    }
    get(2); emit(0x41,pixels, 0x6b); set(2);
    emit(0x0c,0, 0x0b, 0x0b);
  }
  function format(swapped) {
    get(3); emit(0x41,1, 0x71, 0x04,0x40);
    loop(swapped,true,4);
    loop(swapped,true,1);
    emit(0x05);
    loop(swapped,false,4);
    loop(swapped,false,1);
    emit(0x0b);
  }
  get(3); emit(0x41,2, 0x71, 0x04,0x40);
  format(true); emit(0x05); format(false); emit(0x0b);
  get(2); emit(0x45, 0x04,0x40, 0x0f, 0x0b);
  return code;
}

function reader(bytes, start = 0) {
  return {
    pos: start,
    u() {
      let v = 0;
      for (let k = 0; k <= 28 && this.pos < bytes.length; k += 7) {
        const b = bytes[this.pos++];
        v |= (b & 127) << k;
        if (b < 128) return v >>> 0;
      }
      throw Error('Invalid unsigned LEB128 in kernel');
    },
    take(n) { const start = this.pos; this.pos += n; return bytes.subarray(start, this.pos); },
  };
}
function sections(bytes) {
  const r = reader(bytes, 8), list = {};
  while (r.pos < bytes.length) {
    const id = r.u(), sizeAt = r.pos, size = r.u();
    list[id] = { sizeAt, size, at: r.pos };
    r.pos += size;
  }
  return list;
}
function findFunction(mod, name) {
  for (const bytes of WebAssembly.Module.customSections(mod, 'name')) {
    const r = reader(Buffer.from(bytes));
    while (r.pos < bytes.byteLength) {
      const id = r.u(), n = r.u();
      if (id !== 1) { r.pos += n; continue; }
      for (let i = r.u(); i; i--) {
        const index = r.u();
        if (r.take(r.u()).toString() === name) return index;
      }
    }
  }
  return -1;
}
function pixelVariant(bin) {
  const mod = new WebAssembly.Module(bin);
  const index = findFunction(mod, 'win_convert');
  if (index < 0) return null; // inlined or stripped
  const s = sections(bin), fn = reader(bin, s[3].at), types = reader(bin, s[1].at);
  const at = index - WebAssembly.Module.imports(mod).filter(i => i.kind === 'function').length;
  if (at < 0 || at >= fn.u()) return null;
  for (let i = 0; i < at; i++) fn.u();
  const type = fn.u();
  if (type >= types.u()) return null;
  for (let i = 0; i <= type; i++) {
    if (types.u() !== 0x60) return null;
    const args = types.take(types.u()), ret = types.take(types.u());
    if (i === type && (args.toString('hex') !== '7e7e7f7f' || ret.length)) return null;
  }
  const code = s[10], r = reader(bin, code.at);
  if (at >= r.u()) return null;
  for (let i = 0; i < at; i++) r.take(r.u());
  const sizeAt = r.pos, size = r.u(), body = r.pos, groups = r.u(), locals = r.pos;
  let tmp = 4;
  for (let i = 0; i < groups; i++) { tmp += r.u(); r.u(); }
  const prologue = [...leb(groups+1), ...bin.subarray(locals,r.pos), 4,0x7b, ...prefix(tmp)];
  const newSize = size + prologue.length - (r.pos - body);
  const delta = newSize - size + leb(newSize).length - (body - sizeAt);
  const edit = (start, stop, data) => [start, stop, data, [...bin.subarray(start, stop)]];
  return [edit(code.sizeAt, code.at, leb(code.size + delta)), edit(sizeAt, r.pos, [...leb(newSize), ...prologue])];
}
module.exports = { pixelVariant, findFunction, sections, leb };
