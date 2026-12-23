// Objects with bytes, maps and sets in them <-> something for JSON and one piece of bytes.  In the page and in the worker.
const flat = v => {
  const bytes = []; let at = 0;
  const f = x => {
    if (typeof x === 'number' && !Number.isFinite(x)) return { $n: String(x) };
    if (x === undefined || x === null || typeof x !== 'object') return x === undefined || typeof x === 'function' ? null : x;
    if (ArrayBuffer.isView(x)) { const r = { $b: at, n: x.byteLength, t: x.constructor.name }; bytes.push(new Uint8Array(x.buffer, x.byteOffset, x.byteLength), new Uint8Array(-x.byteLength & 7)); at += x.byteLength + 7 & ~7; return r; }
    if (x instanceof Map) return { $m: [...x].map(([k, y]) => [f(k), f(y)]) };
    if (x instanceof Set) return { $s: [...x].map(f) };
    return Array.isArray(x) ? Array.from(x, f) : Object.fromEntries(Object.entries(x).map(([k, y]) => [k, f(y)]));
  };
  return { json: f(v), bytes };
};
const unflat = (v, bytes) => {
  const A = { Uint8Array, Uint8ClampedArray, Uint16Array, Uint32Array, Float32Array };
  const f = x => {
    if (x === null || typeof x !== 'object') return x; if (Array.isArray(x)) return x.map(f); if (x.$n) return Number(x.$n); if (x.$m) return new Map(x.$m.map(([k, y]) => [f(k), f(y)])); if (x.$s) return new Set(x.$s.map(f));
    if (x.t && x.$b >= 0) { const T = A[x.t]; if (!T || x.$b + x.n > bytes.length) throw new Error('it is damaged'); return new T(bytes.slice(x.$b, x.$b + x.n).buffer); }
    return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, f(y)]));
  };
  return f(v);
};
if (typeof module !== 'undefined') module.exports = { flat, unflat };
