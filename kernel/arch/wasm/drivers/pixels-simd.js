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
// Process four pixels at a time. On the first group with transparency leave
// that group and the rest of the row to the original unpremultiplication code.
function prefix(tmp) {
  const code = [], emit = (...bytes) => code.push(...bytes);
  const get = i => emit(0x20, ...leb(i)), set = i => emit(0x21, ...leb(i));
  const ones = () => emit(0x41, 0x7f, 0xfd, 0x0f); // i8x16.splat(-1)
  function loop(swapped) {
    const order = swapped ? [0,1,2] : [2,1,0];
    emit(0x02,0x40, 0x03,0x40);                  // block, loop
    get(2); emit(0x41,4, 0x49, 0x0d,1);          // break if count < 4
    get(1); emit(0xa7, 0xfd,0,2,0); set(tmp);    // v128.load, 4-byte alignment
    get(3); emit(0x41,1, 0x71, 0x04,0x40);       // if the surface uses alpha
    get(tmp); ones(); emit(0xfd,0x23, 0xfd,0x64); // i8x16.eq, i8x16.bitmask
    emit(0x41,...leb(0x8888), 0x71, 0x41,...leb(0x8888), 0x47, 0x0d,2);
    emit(0x0b);
    get(0); emit(0xa7); get(tmp); ones();
    emit(0xfd,0x0d);
    for (let k = 0; k < 16; k += 4) emit(order[0]+k, order[1]+k, order[2]+k, 16);
    emit(0xfd,0x0b,2,0);                         // v128.store
    for (const i of [0,1]) { get(i); emit(0x42,16, 0x7c); set(i); }
    get(2); emit(0x41,4, 0x6b); set(2);
    emit(0x0c,0, 0x0b, 0x0b);
  }
  get(3); emit(0x41,2, 0x71, 0x04,0x40);
  loop(true); emit(0x05); loop(false); emit(0x0b);
  get(2); emit(0x45, 0x04,0x40, 0x0f, 0x0b); // no scalar tail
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
  const prologue = [...leb(groups+1), ...bin.subarray(locals,r.pos), 1,0x7b, ...prefix(tmp)];
  const newSize = size + prologue.length - (r.pos - body);
  const delta = newSize - size + leb(newSize).length - (body - sizeAt);
  const edit = (start, stop, data) => [start, stop, data, [...bin.subarray(start, stop)]];
  return [edit(code.sizeAt, code.at, leb(code.size + delta)), edit(sizeAt, r.pos, [...leb(newSize), ...prologue])];
}
module.exports = { pixelVariant, findFunction, sections, leb };
