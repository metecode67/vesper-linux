// seven bits to a character, see text7() in tools/mkhtml.js
function unpack(t, n) {
  const enc = new TextEncoder(), r = new Uint8Array(n), C = 1 << 19, b = new Uint8Array(2 * C); let o = 0, acc = 0, bits = 0;
  for (let at = 0; at < t.length; at += C) {
    const l = enc.encodeInto(t.slice(at, at + C), b).written; let i = 0;
    while (i < l) {
      if (!bits && i + 8 <= l) {        // eight characters are seven bytes
        const c = b[i], d = b[i + 1], e = b[i + 2], f = b[i + 3], g = b[i + 4], h = b[i + 5], j = b[i + 6], k = b[i + 7];
        if ((c | d | e | f | g | h | j | k) < 128) {
          const x = c << 21 | d << 14 | e << 7 | f, y = g << 21 | h << 14 | j << 7 | k;
          r[o] = x >> 20; r[o + 1] = x >> 12; r[o + 2] = x >> 4; r[o + 3] = x << 4 | y >> 24; r[o + 4] = y >> 16; r[o + 5] = y >> 8; r[o + 6] = y; o += 7; i += 8; continue;
        }
      }
      let c = b[i++]; if (c === 0xc2) { c = b[i++]; c = c === 0x80 ? 0 : c === 0x81 ? 13 : 60; }
      acc = (acc & 127) << 7 | c; bits += 7;
      if (bits >= 8) { bits -= 8; r[o++] = acc >> bits; }
    }
  }
  return r;
}
