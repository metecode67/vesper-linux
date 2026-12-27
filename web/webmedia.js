// Films and sound that come in pieces.  A <video> gets a file by itself only from where it may.  For the others (sites that want a cookie or
// a referrer, servers in the machine, files on its disk) feedMedia() takes the pieces that are needed next and gives them to the browser's
// decoders (MediaSource), so a long film starts at once and can be moved.  Both functions run in the frame of a page, too, as text: they
// use nothing from outside.
//
// mediaParts(): what is in the files, without a browser (tests/webmedia.js).
const mediaParts = function () {
  const str = (b, i, n = 4) => String.fromCharCode(...b.subarray(i, i + n)), view = b => new DataView(b.buffer, b.byteOffset, b.length), hex = (n, w = 2) => n.toString(16).padStart(w, '0');
  const cat = l => { const r = new Uint8Array(l.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of l) { r.set(x, i); i += x.length; } return r; };
  // ---- MP4: boxes of u32 size, name, contents
  const head = (b, i) => { const v = view(b); let n = v.getUint32(i), h = 8; if (n === 1) { n = v.getUint32(i + 8) * 2 ** 32 + v.getUint32(i + 12); h = 16; } return { name: str(b, i + 4), size: n, h }; };
  const boxes = b => { const l = []; for (let i = 0; i + 8 <= b.length;) { const { name, size, h } = head(b, i), n = size || b.length - i; if (n < h || i + n > b.length) break; l.push({ name, all: b.subarray(i, i + n), in: b.subarray(i + h, i + n) }); i += n; } return l; };
  const find = (b, ...path) => { let x = b; for (const n of path) { const c = boxes(x).find(c => c.name === n); if (!c) return null; x = c.in; } return x; };
  const u32 = n => [n >>> 24, n >> 16 & 255, n >> 8 & 255, n & 255], u64 = n => [...u32(Math.floor(n / 2 ** 32)), ...u32(n % 2 ** 32)];
  const box = (name, ...l) => { const c = cat(l.map(x => x instanceof Uint8Array ? x : Uint8Array.from(x))), r = new Uint8Array(8 + c.length); r.set(u32(r.length)); for (let i = 0; i < 4; i++) r[4 + i] = name.charCodeAt(i); r.set(c, 8); return r; };
  function codec(stsd) {                // of the first kind of sample
    const e = boxes(stsd.subarray(8))[0]; if (!e) return null; const sound = !/^(avc|hvc|hev|vp0|av0|mp4v|encv|dv)/.test(e.name), inner = boxes(e.in.subarray(sound ? 28 : 78)), get = n => { const x = inner.find(x => x.name === n); return x && x.in; }; let c;
    if (/^avc/.test(e.name)) return (c = get('avcC')) && `${e.name}.${hex(c[1])}${hex(c[2])}${hex(c[3])}`;
    if (/^(hvc|hev)/.test(e.name)) {
      if (!(c = get('hvcC'))) return null; let f = view(c).getUint32(2), r = 0; for (let i = 0; i < 32; i++) { r = r << 1 | f & 1; f >>>= 1; } const more = [...c.subarray(6, 12)]; while (more.length && !more[more.length - 1]) more.pop();
      return [e.name, ['', 'A', 'B', 'C'][c[1] >> 6] + (c[1] & 31), (r >>> 0).toString(16), (c[1] & 32 ? 'H' : 'L') + c[12], ...more.map(x => x.toString(16))].join('.');
    }
    if (/^vp0/.test(e.name)) return (c = get('vpcC')) && `${e.name}.${[c[4], c[5], c[6] >> 4].map(x => String(x).padStart(2, '0')).join('.')}`;
    if (e.name === 'av01') return (c = get('av1C')) && av1(c);
    if (e.name === 'mp4a') {
      if (!(c = get('esds'))) return null; let i = 4; const tag = t => { if (c[i++] !== t) return false; while (c[i++] & 128); return true; };       // descriptors: 3, in it 4, in it 5
      if (!tag(3)) return null; const f = c[i + 2]; i += 3 + (f & 128 ? 2 : 0) + (f & 64 ? c[i + 3] + 1 : 0) + (f & 32 ? 2 : 0); if (!tag(4)) return null; const kind = c[i]; i += 13; if (kind !== 0x40) return 'mp4a.' + hex(kind).toUpperCase();
      if (!tag(5)) return 'mp4a.40.2'; const a = c[i] >> 3; return 'mp4a.40.' + (a === 31 ? 32 + ((c[i] & 7) << 3 | c[i + 1] >> 5) : a || 2);
    }
    return { Opus: 'opus', fLaC: 'flac', 'ac-3': 'ac-3', 'ec-3': 'ec-3', alac: 'alac', '.mp3': 'mp3' }[e.name] || null;
  }
  const av1 = c => `av01.${c[1] >> 5}.${String(c[1] & 31).padStart(2, '0')}${c[2] & 128 ? 'H' : 'M'}.${c[2] & 64 ? c[2] & 32 ? '12' : '10' : '08'}`;
  // the tracks of a moov box, each with where, how large and when its samples are
  function tracks(moov, tables = true) {
    const scale = find(moov, 'mvhd'), all = scale ? view(scale).getUint32(scale[0] ? 20 : 12) : 1000;
    return boxes(moov).filter(x => x.name === 'trak').map(({ in: k }) => {
      const mdhd = find(k, 'mdia', 'mdhd'), hdlr = find(k, 'mdia', 'hdlr'), stbl = find(k, 'mdia', 'minf', 'stbl'), stsd = stbl && find(stbl, 'stsd'); if (!mdhd || !hdlr || !stsd) return null;
      const v = view(mdhd), t = { trak: k, kind: { vide: 'video', soun: 'audio' }[str(hdlr, 8)], id: view(find(k, 'tkhd')).getUint32(find(k, 'tkhd')[0] ? 20 : 12), rate: v.getUint32(mdhd[0] ? 20 : 12), stsd, codec: codec(stsd) }; if (!t.kind) return null;
      if (!tables) return t;
      const T = n => { const b = find(stbl, n); return b && b.length >= 8 ? { b, v: view(b), n: view(b).getUint32(4) } : null; }, sz = T('stsz'), co = T('stco') || T('co64'), sc = T('stsc'), ts = T('stts'), cs = T('ctts'), ss = T('stss'), z2 = T('stz2'); if (!sz && !z2 || !co || !sc || !ts) return null;
      const n = z2 ? z2.v.getUint32(8) : sz.v.getUint32(8); t.n = n; t.size = new Uint32Array(n); t.at = new Float64Array(n); t.dts = new Float64Array(n + 1); t.cts = new Int32Array(n); t.key = new Uint8Array(n).fill(ss ? 0 : 1);
      if (z2) { const w = z2.b[7]; for (let i = 0; i < n; i++) t.size[i] = w === 16 ? z2.v.getUint16(12 + 2 * i) : w === 8 ? z2.b[12 + i] : z2.b[12 + (i >> 1)] >> (i & 1 ? 0 : 4) & 15; } else { const one = sz.v.getUint32(4); for (let i = 0; i < n; i++) t.size[i] = one || sz.v.getUint32(12 + 4 * i); }
      const wide = !find(stbl, 'stco'), where = c => wide ? co.v.getUint32(8 + 8 * c) * 2 ** 32 + co.v.getUint32(12 + 8 * c) : co.v.getUint32(8 + 4 * c);
      for (let c = 0, e = 0, i = 0, per = 0; c < co.n && i < n; c++) { if (e < sc.n && sc.v.getUint32(8 + 12 * e) === c + 1) { per = sc.v.getUint32(12 + 12 * e); e++; } let o = where(c); for (let k = 0; k < per && i < n; k++) { t.at[i] = o; o += t.size[i++]; } }
      let d = 0, i = 0; for (let e = 0; e < ts.n; e++) for (let c = ts.v.getUint32(8 + 8 * e), w = ts.v.getUint32(12 + 8 * e); c-- && i < n;) { t.dts[i++] = d; d += w; } while (i < n) t.dts[i++] = d; t.dts[n] = d;
      if (cs) { let i = 0; for (let e = 0; e < cs.n; e++) for (let c = cs.v.getUint32(8 + 8 * e), w = cs.v.getInt32(12 + 8 * e); c-- && i < n;) t.cts[i++] = w; } if (ss) for (let e = 0; e < ss.n; e++) t.key[ss.v.getUint32(8 + 4 * e) - 1] = 1;
      // an edit list says what is left out at the beginning, and how long nothing comes: into the times themselves
      const el = find(k, 'edts', 'elst'); if (el) { const w = view(el), n = w.getUint32(4), long = el[0]; let wait = 0; for (let e = 0; e < n; e++) { const o = 8 + e * (long ? 20 : 12), len = long ? w.getUint32(o) * 2 ** 32 + w.getUint32(o + 4) : w.getUint32(o), from = long ? w.getInt32(o + 8) * 2 ** 32 + w.getUint32(o + 12) : w.getInt32(o + 4); if (from < 0) { wait += len; continue; } t.skip = from; break; } t.wait = Math.round(wait / all * t.rate); }
      t.skip ||= 0; t.wait ||= 0; t.end = Math.max(0, d - t.skip + t.wait) / t.rate; t.time = i => (t.dts[i] + (t.cts[i] || 0) - t.skip + t.wait) / t.rate;
      // what is given at once: about a second, and always from a picture that needs no other one if there is one
      t.cuts = []; for (let i = 0, last = -1e9; i < n; i++) if (t.kind === 'video' && t.key[i] && t.dts[i] - last > t.rate / 4 || t.dts[i] - last >= t.rate * 1.5) { t.cuts.push(i); last = t.dts[i]; }
      return t;
    }).filter(Boolean);
  }
  // the beginning of a stream with this track alone
  const initOf = t => {
    const keep = (b, not) => boxes(b).filter(x => !not.includes(x.name)).map(x => x.all), mdia = find(t.trak, 'mdia'), minf = find(mdia, 'minf'), empty = n => box(n, new Uint8Array(n === 'stsz' ? 12 : 8));
    const stbl = box('stbl', box('stsd', t.stsd), empty('stts'), empty('stsc'), empty('stsz'), empty('stco')), trak = box('trak', ...keep(t.trak, ['edts', 'mdia', 'tref', 'udta', 'meta']), box('mdia', ...keep(mdia, ['minf']), box('minf', ...keep(minf, ['stbl', 'hdlr']), stbl)));
    return cat([box('ftyp', [105, 115, 111, 53], u32(512), [105, 115, 111, 53, 105, 115, 111, 54, 109, 112, 52, 49]), box('moov', box('mvhd', u32(0), u32(0), u32(0), u32(1000), u32(0), u32(0x10000), [1, 0, 0, 0], new Uint8Array(8), u32(0x10000), new Uint8Array(12), u32(0x10000), new Uint8Array(12), u32(0x40000000), new Uint8Array(24), u32(t.id + 1)), trak, box('mvex', box('trex', u32(0), u32(t.id), u32(1), u32(0), u32(0), u32(0))))]);
  };
  // samples a to b as one fragment.  data(at, size) -> their bytes
  const fragment = (t, a, b, seq, data) => {
    const n = b - a, run = new Uint8Array(12 + 16 * n), v = view(run); run[0] = 1; run[2] = 0x0f; run[3] = 1; v.setUint32(4, n); let size = 0;
    for (let i = a, o = 12; i < b; i++, o += 16) { v.setUint32(o, t.dts[i + 1] - t.dts[i]); v.setUint32(o + 4, t.size[i]); v.setUint32(o + 8, t.key[i] ? 0x02000000 : 0x01010000); v.setInt32(o + 12, t.cts[i] - t.skip); size += t.size[i]; }
    const make = () => box('moof', box('mfhd', u32(0), u32(seq)), box('traf', box('tfhd', [0, 2, 0, 0], u32(t.id)), box('tfdt', [1, 0, 0, 0], u64(t.dts[a] + t.wait)), box('trun', run)));
    v.setUint32(8, make().length + 8); const m = make(), r = new Uint8Array(m.length + 8 + size); r.set(m); r.set(u32(8 + size), m.length); r.set([109, 100, 97, 116], m.length + 4);
    for (let i = a, o = m.length + 8; i < b; i++) { r.set(data(t.at[i], t.size[i]), o); o += t.size[i]; } return r;
  };
  // the pieces of a file that is in fragments already: from its own list of them, or null
  const sidx = (b, end) => { const v = view(b), w = b[0], scale = v.getUint32(8), o = w ? 28 : 20, n = v.getUint16(o + 2), l = []; let t = w ? v.getUint32(12) * 2 ** 32 + v.getUint32(16) : v.getUint32(12), at = end + (w ? v.getUint32(20) * 2 ** 32 + v.getUint32(24) : v.getUint32(16)); for (let i = 0; i < n; i++) { const x = v.getUint32(o + 4 + 12 * i); l.push({ t: t / scale, at }); if (x >>> 31) return null; at += x; t += v.getUint32(o + 8 + 12 * i); } return { list: l, end: t / scale }; };
  const mfra = (b, moov) => { const t = tracks(moov, false), x = boxes(b).filter(x => x.name === 'tfra').map(x => x.in), pick = x.find(x => (t.find(t => t.id === view(x).getUint32(4)) || {}).kind === 'video') || x[0]; if (!pick) return null; const v = view(pick), rate = (t.find(t => t.id === v.getUint32(4)) || {}).rate, w = pick[0], s = v.getUint32(8), more = 3 + (s >> 4 & 3) + (s >> 2 & 3) + (s & 3), l = []; if (!rate) return null; for (let i = 0, o = 16; i < v.getUint32(12); i++, o += (w ? 16 : 8) + more) { const g = k => w ? v.getUint32(o + 8 * k) * 2 ** 32 + v.getUint32(o + 8 * k + 4) : v.getUint32(o + 4 * k), at = g(1); if (!l.length || l[l.length - 1].at !== at) l.push({ t: g(0) / rate, at }); } return { list: l }; };
  const moofTime = (b, i, rates) => { const { size, name } = head(b, i); if (name !== 'moof' || size > 5e6 || i + 24 > b.length || str(b, i + 12) !== 'mfhd') return null; const m = b.subarray(i + 8, Math.min(b.length, i + size)); for (const x of boxes(m)) if (x.name === 'traf') { const h = find(x.in, 'tfhd'), d = find(x.in, 'tfdt'), r = h && rates.get(view(h).getUint32(4)); if (d && r) return (d[0] ? view(d).getUint32(4) * 2 ** 32 + view(d).getUint32(8) : view(d).getUint32(4)) / r; } return null; };
  // ---- WebM: elements of number, size, contents
  const vint = (b, i, whole) => { let n = 1, m = 128; while (n < 9 && !(b[i] & m)) { n++; m >>= 1; } if (n > 8 || i + n > b.length) return null; let x = whole ? b[i] : b[i] & m - 1, ones = (b[i] & m - 1) === m - 1; for (let k = 1; k < n; k++) { x = x * 256 + b[i + k]; ones = ones && b[i + k] === 255; } return { n, x: ones && !whole ? -1 : x }; };
  const elem = (b, i) => { const id = vint(b, i, true), s = id && vint(b, i + id.n); return s && { id: id.x, at: i + id.n + s.n, size: s.x }; };
  const elems = b => { const l = []; for (let i = 0; i < b.length;) { const e = elem(b, i); if (!e || e.size < 0 || e.at + e.size > b.length) break; l.push({ id: e.id, in: b.subarray(e.at, e.at + e.size) }); i = e.at + e.size; } return l; }, uint = b => b.reduce((n, x) => n * 256 + x, 0), float = b => b.length === 4 ? view(b).getFloat32(0) : b.length === 8 ? view(b).getFloat64(0) : 0;
  // b: the beginning of the file -> { init: its length, codecs, end, tick, base, list, cues: where the list is if it comes later }, or null if b is too short
  function webm(b) {
    const h = elem(b, 0); if (!h || h.id !== 0x1a45dfa3) return null; const s = elem(b, h.at + h.size); if (!s || s.id !== 0x18538067) return null;
    const r = { base: s.at, tick: 1e6, codecs: [], end: 0 };
    for (let i = s.at; ;) {
      const e = elem(b, i); if (!e) return null; if (e.id === 0x1f43b675) { r.init = i; return r; } if (e.at + e.size > b.length || e.size < 0) return null; const c = b.subarray(e.at, e.at + e.size);
      if (e.id === 0x1549a966) for (const x of elems(c)) if (x.id === 0x2ad7b1) r.tick = uint(x.in); else if (x.id === 0x4489) r.long = float(x.in);
      if (e.id === 0x1654ae6b) for (const t of elems(c)) if (t.id === 0xae) { const f = elems(t.in), g = id => { const x = f.find(x => x.id === id); return x && x.in; }, n = str(g(0x86) || [], 0, 40), p = g(0x63a2), k = uint(g(0x83) || [0]); const c = { V_VP8: 'vp8', V_VP9: 'vp9', A_OPUS: 'opus', A_VORBIS: 'vorbis' }[n] || (n === 'V_AV1' && p ? av1(p) : n); if (k === 1 || k === 2) { r.codecs.push(c); if (k === 1) r.video = true; } }
      if (e.id === 0x114d9b74) for (const x of elems(c)) if (x.id === 0x4dbb) { const f = elems(x.in), id = f.find(x => x.id === 0x53ab), p = f.find(x => x.id === 0x53ac); if (id && p && uint(id.in) === 0x1c53bb6b) r.cues = s.at + uint(p.in); }
      if (e.id === 0x1c53bb6b) r.list = cues(c, r); r.end = r.long ? r.long * r.tick / 1e9 : 0; i = e.at + e.size;
    }
  }
  const cues = (c, r) => { const l = []; for (const p of elems(c)) if (p.id === 0xbb) { const f = elems(p.in), t = f.find(x => x.id === 0xb3), w = f.find(x => x.id === 0xb7), a = w && elems(w.in).find(x => x.id === 0xf1); if (t && a) { const at = r.base + uint(a.in); if (!l.length || l[l.length - 1].at !== at) l.push({ t: uint(t.in) * r.tick / 1e9, at }); } } return l; };
  const clusterTime = (b, i, tick) => { const e = elem(b, i); if (!e || e.id !== 0x1f43b675) return null; for (let k = e.at, n = 0; n < 4; n++) { const x = elem(b, k); if (!x || x.size < 0 || x.size > 100) return null; if (x.id === 0xe7) return uint(b.subarray(x.at, x.at + x.size)) * tick / 1e9; k = x.at + x.size; } return null; };
  // ---- MP3: frames, each with a head of four bytes
  const frame = (b, i) => {
    if (b[i] !== 255 || (b[i + 1] & 0xe6) !== 0xe2 || i + 4 > b.length) return null; const v = b[i + 1] >> 3 & 3, k = b[i + 2] >> 4, r = b[i + 2] >> 2 & 3; if (v === 1 || !k || k === 15 || r === 3) return null;
    const rate = [44100, 48000, 32000][r] / (v === 3 ? 1 : v === 2 ? 2 : 4), kb = (v === 3 ? [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320] : [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160])[k - 1], n = v === 3 ? 1152 : 576; return { size: Math.floor(n / 8 * kb * 1000 / rate) + (b[i + 2] >> 1 & 1), time: n / rate, kb, side: v === 3 ? b[i + 3] >> 6 === 3 ? 17 : 32 : b[i + 3] >> 6 === 3 ? 9 : 17 };
  };
  const sync = (b, i = 0) => { for (; i + 4 < b.length; i++) { const f = frame(b, i); if (f && (i + f.size + 4 > b.length || frame(b, i + f.size))) return i; } return -1; };
  function mp3(b, size) {                // -> { from, end }
    let from = 0; if (str(b, 0, 3) === 'ID3') from = 10 + (b[6] << 21 | b[7] << 14 | b[8] << 7 | b[9]) + (b[5] & 16 ? 10 : 0); if (from >= b.length) return { from }; const i = sync(b, from); if (i < 0) return null; const f = frame(b, i), x = i + 4 + f.side, v = view(b); let end = (size - i) * 8 / f.kb / 1000;
    if (/^(Xing|Info)$/.test(str(b, x)) && b[x + 7] & 1) end = v.getUint32(x + 8) * f.time; else if (str(b, i + 36) === 'VBRI') end = v.getUint32(i + 50) * f.time; return { from: i, end };
  }
  const kindOf = b => str(b, 4) === 'ftyp' || /^(moov|mdat|free|wide|skip|pnot)$/.test(str(b, 4)) ? 'mp4' : b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3 ? 'webm' : str(b, 0, 3) === 'ID3' || frame(b, 0) ? 'mp3' : str(b, 0) === 'OggS' ? 'ogg' : str(b, 0) === 'RIFF' ? 'wav' : str(b, 0) === 'fLaC' ? 'flac' : b[0] === 255 && (b[1] & 0xf6) === 0xf0 ? 'aac' : '';
  return { cat, head, boxes, find, tracks, initOf, fragment, sidx, mfra, moofTime, webm, cues, elem, clusterTime, mp3, sync, frame, kindOf };
};
