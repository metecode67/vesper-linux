// Seven bits per character. HTML cannot carry NUL, CR or '<' literally here,
// so they are U+0080..U+0082. Read the code units directly, including escapes.
// Keep this function self-contained: payloadParts sends it to a worker.
function unpack(t, n) {
  const r = new Uint8Array(n), code = new Uint8Array(131);
  for (let i = 0; i < 128; i++) code[i] = i;
  code[129] = 13; code[130] = 60;
  let i = 0, o = 0;
  for (; i + 8 <= t.length; i += 8) {
    const x = code[t.charCodeAt(i)] << 21 | code[t.charCodeAt(i + 1)] << 14 | code[t.charCodeAt(i + 2)] << 7 | code[t.charCodeAt(i + 3)];
    const y = code[t.charCodeAt(i + 4)] << 21 | code[t.charCodeAt(i + 5)] << 14 | code[t.charCodeAt(i + 6)] << 7 | code[t.charCodeAt(i + 7)];
    r[o] = x >> 20; r[o + 1] = x >> 12; r[o + 2] = x >> 4; r[o + 3] = x << 4 | y >> 24;
    r[o + 4] = y >> 16; r[o + 5] = y >> 8; r[o + 6] = y; o += 7;
  }
  let acc = 0, bits = 0;
  for (; i < t.length; i++) {
    acc = acc << 7 | code[t.charCodeAt(i)]; bits += 7;
    if (bits >= 8) { bits -= 8; r[o++] = acc >> bits; }
  }
  return r;
}

// UTF-8 for the HTML file. In the worst case every character needs two bytes.
function pack(b) {
  const r = new Uint8Array(Math.ceil(b.length * 8 / 7) * 2);
  let i = 0, o = 0;
  const put = c => {
    if (c === 0 || c === 13 || c === 60) { r[o++] = 0xc2; r[o++] = c === 0 ? 128 : c === 13 ? 129 : 130; }
    else r[o++] = c;
  };
  for (; i + 7 <= b.length; i += 7) {
    const x = b[i] << 20 | b[i + 1] << 12 | b[i + 2] << 4 | b[i + 3] >> 4;
    const y = (b[i + 3] & 15) << 24 | b[i + 4] << 16 | b[i + 5] << 8 | b[i + 6];
    put(x >> 21); put(x >> 14 & 127); put(x >> 7 & 127); put(x & 127);
    put(y >> 21); put(y >> 14 & 127); put(y >> 7 & 127); put(y & 127);
  }
  let acc = 0, bits = 0;
  for (; i < b.length; i++) {
    acc = acc << 8 | b[i]; bits += 8;
    while (bits >= 7) { bits -= 7; put(acc >> bits & 127); }
  }
  if (bits) put(acc << 7 - bits & 127);
  return r.slice(0, o);
}
if (typeof module !== 'undefined') module.exports = { pack, unpack };
