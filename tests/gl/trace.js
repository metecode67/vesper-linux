// What a program asks the graphics card for, kept in a file, so that it can be done again without the machine: see bench.js.
// A file of records: u32 kind, u32 length, bytes.  Kinds: 1 the gathered bytes of a command, 2 what mem() found in the machine's memory for it,
// 3 picture(): id, opaque
const fs = require('fs'), zlib = require('zlib');
exports.record = (g, file) => {
  const out = [], put = (kind, b) => { const h = new Uint32Array([kind, b.byteLength]); out.push(Buffer.from(h.buffer), Buffer.from(b.buffer, b.byteOffset, b.byteLength).subarray()); out[out.length - 1] = Buffer.from(out[out.length - 1]); };
  const { command, mem, picture } = g; let depth = 0;
  g.command = function (rd, wr) { const l = []; for (let i = 0; i < rd.length; i += 2) l.push(this.u8.slice(rd[i], rd[i] + rd[i + 1])); put(1, Buffer.concat(l)); depth++; try { return command.call(this, rd, wr); } finally { depth--; } };
  g.mem = function (...a) { const b = mem.apply(this, a), [, , , , to, at = 0] = a; if (depth) put(2, to ? to.subarray(at, at + b) : b); return b; };
  g.picture = function (id, opaque) { put(3, new Uint32Array([id, +!!opaque])); return picture.call(this, id, opaque); };
  process.on('exit', () => { const z = zlib.gzipSync(Buffer.concat(out)); fs.writeFileSync(file, z); console.error(`[trace: ${out.length / 2} records, ${z.length} bytes]`); });
};
// -> [{ kind, b }...]
exports.read = buf => { const b = buf[0] === 0x1f ? zlib.gunzipSync(buf) : buf, l = []; for (let p = 0; p < b.length;) { const kind = b.readUInt32LE(p), n = b.readUInt32LE(p + 4); l.push({ kind, b: new Uint8Array(b.buffer.slice(b.byteOffset + p + 8, b.byteOffset + p + 8 + n)) }); p += 8 + n; } return l; };
