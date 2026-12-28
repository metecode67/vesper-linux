// Films and sound that come in pieces.  A <video> gets a file by itself only from where it may.  For the others (sites that want a cookie or
// a referrer, servers in the machine, files on its disk) feedMedia() takes the pieces that are needed next and gives them to the browser's
// decoders (MediaSource), so a long film starts at once and can be moved.  Both functions run in the frame of a page, too, as text: they
// use nothing from outside.
//
// mediaParts(): what is in the files, without a browser (tests/runtime.js).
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
  // The whole clusters at the beginning of b, each with its blocks in the order of their times: ffmpeg writes sound a millisecond before a picture that
  // comes earlier, or before the cluster's own time, and Chrome takes no such piece.  last: nothing comes after b -> { data, used: how much of b that was }
  const clusters = (b, last) => {
    const out = [], top = x => x.id >= 0x10000000, block = (x, k) => { if (x.id === 0xa0) { for (let i = k; i < x.at + x.size;) { const y = elem(b, i); if (!y || y.size < 0) return 0; if (y.id === 0xa1) return y.at + vint(b, y.at).n; i = y.at + y.size; } return 0; } return x.id === 0xa3 ? k + vint(b, k).n : 0; }; let i = 0;      // where its time is
    while (i < b.length) {
      const e = elem(b, i); if (!e) break; const known = e.size >= 0, end = known ? e.at + e.size : b.length; if (end > b.length) break; if (e.id !== 0x1f43b675) { i = end; continue; }
      const l = []; let k = e.at, x = null, early = 0; for (; k < end && (x = elem(b, k)) && x.size >= 0 && x.at + x.size <= end && (known || !top(x)); k = x.at + x.size) { const p = block(x, x.at), t = p ? (b[p] << 8 | b[p + 1]) << 16 >> 16 : -1e9; if (p) early = Math.max(early, -t); l.push({ t, p: p - k, id: x.id, at: x.at - k, all: b.subarray(k, x.at + x.size) }); }
      const next = !known && k < end && x && top(x); if (!known && !last && !next) break; l.sort((a, b) => a.t - b.t); const time = l.find(x => x.id === 0xe7), was = time ? uint(time.all.subarray(time.at)) : 0;
      if (early && time && was >= early) for (const x of l) { if (x === time) { x.all = x.all.slice(); for (let i = x.all.length - 1, n = was - early; i >= x.at; i--, n = Math.floor(n / 256)) x.all[i] = n & 255; } else if (x.t > -1e9) { x.all = x.all.slice(); x.all[x.p] = x.t + early >> 8; x.all[x.p + 1] = x.t + early & 255; } }
      const n = l.reduce((n, x) => n + x.all.length, 0); out.push(Uint8Array.from([0x1f, 0x43, 0xb6, 0x75, 1, 0, 0, 0, ...u32(n)]), ...l.map(x => x.all)); i = next ? k : end;
    }
    return { data: cat(out), used: i };
  };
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
  return { cat, head, boxes, find, tracks, initOf, fragment, sidx, mfra, moofTime, webm, cues, elem, clusterTime, clusters, mp3, sync, frame, kindOf };
};

// file: { size, read: async (from, to) => Uint8Array }.  The promise is fulfilled when it plays, and refused when the browser cannot play it in
// pieces: then the whole file in a Blob may still do.
const feedMedia = async function (el, file) {
  const M = mediaParts(), MS = globalThis.MediaSource, B = 1 << 19, AHEAD = 30, KEEP = 30, size = file.size, have = new Map(), no = why => { throw new Error(why); }; if (!MS) no('no MediaSource');
  const block = i => { let p = have.get(i); have.delete(i); if (!p) { p = (async () => { for (let n = 0; ; n++) try { return await file.read(i * B, Math.min(size, (i + 1) * B)); } catch (e) { if (n > 3 || gone()) throw e; await new Promise(r => setTimeout(r, 400 << n)); } })(); p.catch(() => have.delete(i)); } have.set(i, p); while (have.size > 48) have.delete(have.keys().next().value); return p; };
  const bytes = async (a, b) => { b = Math.min(b, size); if (a >= b) return new Uint8Array(0); const i = Math.floor(a / B), k = Math.floor((b - 1) / B), l = await Promise.all(Array.from({ length: k - i + 1 }, (_, n) => block(i + n))), all = l.length > 1 ? M.cat(l) : l[0]; return all.subarray(a - i * B, b - i * B); };
  let at = '', ended = false; const gone = () => ended || !!at && el.src !== at;
  const near = async (p, n, find) => { p = Math.floor(p); for (let k = B; ; k *= 2) { const x = find(await bytes(p, p + k), p); if (x || k >= n * B || p + k >= size) return x; } };       // looks further and further
  // ---- a lane: what goes into one SourceBuffer.  seek(t) goes to the piece with that time, more() gives the next one, or null at the end
  const listed = (type, init, list, piece, end) => { let k = 0; return { type, init, end, next: () => k < list.length ? list[k] : end, seek(t) { k = 0; while (k + 1 < list.length && list[k + 1] <= t + 0.01) k++; }, async more() { return k < list.length ? piece(k++) : null; } }; };
  const spans = (type, init, list, end) => listed(type, init, list.map(x => x.t), k => bytes(list[k].at, k + 1 < list.length ? list[k + 1].at : size), end);
  // without a list: one piece after the other, and for another time a search for the place.  look(at) -> { t, at }: the first beginning of something from there on
  const searched = (type, init, from, end, look, exact, whole) => { let p = from; return { type, init, end, async seek(t) { let a = from, b = size, hit = { t: 0, at: from }; if (t > 0.5) for (let n = 0; n < 12 && b - a > 65536; n++) { const x = await look(n || !end ? (a + b) / 2 : from + (size - from) * Math.min(0.98, Math.max(0, t - 2) / end)); if (!x || x.t > t) b = x ? Math.min(b, x.at, (a + b) / 2) : (a + b) / 2; else { a = Math.max(a + 1, x.at); hit = x; if (t - x.t < 4) break; } } p = hit.at; if (exact) this.shift = hit.t; }, async more() {
    for (let n = B; p < size && n < 128 * B; n *= 2) { const b = await bytes(p, p + n), last = p + b.length >= size, x = whole ? whole(b, last) : { data: b, used: b.length }; p = last && !x.used ? size : p + x.used; if (x.data.length) return x.data; } return null; } }; };
  const mp4 = async () => {
    let i = 0, moov = null, list = null, frag = -1; const heads = [];
    for (let n = 0; i + 8 <= size && n < 200; n++) {
      const h = M.head(await bytes(i, i + 16).then(b => { const r = new Uint8Array(16); r.set(b); return r; }), 0), to = h.size ? i + h.size : size; if (h.size && h.size < h.h) no('not an MP4 file'); if (h.name === 'moov') { if (h.size > 1e8) no('too long'); moov = (await bytes(i, to)).slice(h.h); heads.push([i, to]); } else if (h.name === 'sidx') { list = M.sidx(await bytes(i + h.h, to), to); } else if (h.name === 'moof') { frag = i; break; } else if (h.name === 'ftyp') heads.push([i, to]); if (moov && h.name !== 'sidx' && !M.find(moov, 'mvex')) break; i = to;
    }
    if (!moov) no('no table of contents'); const all = M.tracks(moov, frag < 0), one = k => all.find(t => t.kind === k && t.codec), tracks = [one('video'), one('audio')].filter(Boolean); if (!tracks.length) no('nothing to play'); const video = tracks[0].kind === 'video', ok = (k, c) => MS.isTypeSupported(`${k}/mp4; codecs="${c}"`);
    if (frag >= 0) {
      const type = `${video ? 'video' : 'audio'}/mp4; codecs="${all.map(t => t.codec).filter(Boolean).join(',')}"`, init = M.cat(await Promise.all(heads.map(([a, b]) => bytes(a, b)))), rates = new Map(all.map(t => [t.id, t.rate])); let end = list && list.end; if (!end) { const x = M.find(moov, 'mvex', 'mehd'), v = M.find(moov, 'mvhd'), n = (b, i) => new DataView(b.buffer, b.byteOffset, b.length).getUint32(i); end = (x ? n(x, x[0] ? 8 : 4) : v[0] ? n(v, 28) : n(v, 16)) / n(v, v[0] ? 20 : 12); }
      if (!list && size > 16) { const b = await bytes(size - 16, size), n = new DataView(b.buffer, b.byteOffset, 16).getUint32(12); if (String.fromCharCode(...b.subarray(4, 8)) === 'mfro' && n < 1e7 && n < size) { const x = M.mfra((await bytes(size - n, size)).subarray(8), moov); if (x && x.list.length > 1) list = x; } }
      if (list) { const l = list.list, n = l.length - 1; if (!end) end = l[n].t + (l[n].t - l[0].t) / (n || 1); return [spans(type, init, l, end)]; }
      return [searched(type, init, frag, end, p => near(p, 32, (b, p) => { for (let i = 4; i + 24 < b.length; i++) if (b[i] === 109 && b[i + 1] === 111 && b[i + 2] === 111 && b[i + 3] === 102) { const t = M.moofTime(b, i - 4, rates); if (t !== null) return { t, at: p + i - 4 }; } return null; }))];
    }
    let seq = 0; const good = tracks.filter(t => ok(t.kind, t.codec)); if (good.length < tracks.length && !good.some(t => t.kind === 'video')) no('unknown codec');
    return good.map(t => listed(`${t.kind}/mp4; codecs="${t.codec}"`, M.initOf(t), t.cuts.map(i => (t.dts[i] - t.skip + t.wait) / t.rate), async k => {
      const a = t.cuts[k], b = k + 1 < t.cuts.length ? t.cuts[k + 1] : t.n; let lo = Infinity, hi = 0; for (let i = a; i < b; i++) { lo = Math.min(lo, t.at[i]); hi = Math.max(hi, t.at[i] + t.size[i]); }
      if (hi > size) return null; if (hi - lo < 4e7) { const d = await bytes(lo, hi); return M.fragment(t, a, b, ++seq, (at, n) => d.subarray(at - lo, at - lo + n)); }
      const d = new Map(); for (let i = a; i < b; i++) d.set(t.at[i], await bytes(t.at[i], t.at[i] + t.size[i])); return M.fragment(t, a, b, ++seq, at => d.get(at));
    }, t.end));
  };
  const webm = async () => {
    let w = null; for (let n = B / 4; !w && n <= 32 * B; n *= 4) { w = M.webm(await bytes(0, n)); if (n >= size) break; } if (!w) no('not a WebM file'); const type = `${w.video ? 'video' : 'audio'}/webm; codecs="${w.codecs.join(',')}"`, init = (await bytes(0, w.init)).slice();
    if (!w.list && w.cues) { const e = M.elem(await bytes(w.cues, w.cues + 16), 0); if (e && e.id === 0x1c53bb6b && e.size > 0) w.list = M.cues((await bytes(w.cues + e.at, w.cues + e.at + e.size)).slice(), w); } if (w.list && w.list.length > 1) { if (w.list[0].at > w.init) w.list.unshift({ t: 0, at: w.init }); const l = spans(type, init, w.list, w.end), raw = l.more; l.more = async () => { const b = await raw(); return b && M.clusters(b, true).data; }; return [l]; }
    return [searched(type, init, w.init, w.end, p => near(p, 32, (b, p) => { for (let i = 0; i + 16 < b.length; i++) if (b[i] === 0x1f && b[i + 1] === 0x43 && b[i + 2] === 0xb6 && b[i + 3] === 0x75) { const t = M.clusterTime(b, i, w.tick); if (t !== null) return { t, at: p + i }; } return null; }), false, M.clusters)];
  };
  const mp3 = async () => {
    let m = M.mp3(await bytes(0, B / 4), size); if (m && !m.end) { const i = m.from; m = M.mp3(await bytes(i, i + B / 4), size - i); if (m) m.from += i; } if (!m || !m.end) no('not an MP3 file');
    return [searched('audio/mpeg', null, m.from, m.end, async p => { p = Math.floor(p); const b = await bytes(p, p + 16384), i = M.sync(b); return i < 0 ? null : { t: (p + i - m.from) / (size - m.from) * m.end, at: p + i }; }, true)];
  };
  const first = await bytes(0, Math.min(size, 4096)), kind = M.kindOf(first), lanes = kind === 'mp4' ? await mp4() : kind === 'webm' ? await webm() : kind === 'mp3' ? await mp3() : no('only as a whole'); for (const l of lanes) if (!MS.isTypeSupported(l.type)) no('unknown codec: ' + l.type);
  // ---- playing it
  const ms = new MS(), opened = new Promise(r => ms.addEventListener('sourceopen', r, { once: true })); el.src = at = URL.createObjectURL(ms); await opened; URL.revokeObjectURL(at); const end = Math.max(...lanes.map(l => l.end || 0));
  const step = (l, f) => new Promise((ok, bad) => { const s = l.sb, done = e => { s.removeEventListener('updateend', done); s.removeEventListener('error', done); e.type === 'error' ? bad(new Error('cannot be decoded')) : ok(); }; s.addEventListener('updateend', done); s.addEventListener('error', done); try { f(s); } catch (e) { s.removeEventListener('updateend', done); s.removeEventListener('error', done); bad(e); } });
  const until = (l, t) => { const b = l.sb.buffered; let e = t, in_ = false; for (let i = 0; i < b.length; i++) if (b.start(i) <= e + 0.3 && b.end(i) > e) { e = b.end(i); in_ = true; } return in_ ? e : t; };
  const drop = async (l, a, b) => { if (b > a && ms.readyState !== 'ended') await step(l, s => s.remove(a, b)); };
  const add = async (l, b) => { for (let n = 0; !gone(); n++) try { await step(l, s => s.appendBuffer(b)); return; } catch (e) { if (e.name !== 'QuotaExceededError' || n > 60) throw e; const t = el.currentTime; await drop(l, 0, t - 2 / (n + 1)); if (n) { await drop(l, t + AHEAD, 1e9); await new Promise(r => setTimeout(r, 1000)); } } };
  try { for (const l of lanes) l.sb = ms.addSourceBuffer(l.type); for (const l of lanes) if (l.init) await add(l, l.init); if (end) ms.duration = end; } catch (e) { ended = true; throw e; }
  const asleep = new Set(), wake = () => { for (const r of asleep) r(); asleep.clear(); }; let started, failed; const start = new Promise((ok, bad) => { started = ok; failed = bad; });
  const seeking = () => { const t = el.currentTime; for (const l of lanes) { const e = until(l, t); if (Math.abs(e - l.front) > 0.3) l.want = e; } wake(); }, poke = () => wake(), over = () => { ended = true; wake(); };
  // a little gap, as many films have at their beginning, is no reason to stop
  const stuck = () => { const t = el.currentTime, b = el.buffered; if (!el.seeking) for (let i = 0; i < b.length; i++) if (b.start(i) > t && b.start(i) - t < 0.5) { el.currentTime = b.start(i) + 0.001; return; } }; el.addEventListener('seeking', seeking); el.addEventListener('timeupdate', poke); el.addEventListener('waiting', stuck); el.addEventListener('emptied', over);
  const run = async l => {
    l.front = 0; l.want = null;
    while (!gone()) {
      if (l.want !== null) { const t = l.want; l.want = null; l.done = false; if (ms.readyState === 'open') l.sb.abort(); await l.seek(t); if (l.shift !== undefined) l.sb.timestampOffset = l.shift; l.front = until(l, t); continue; }
      const t = el.currentTime, e = until(l, t); if (l.done || e - t > AHEAD || l.next && l.next() - t > 2 * AHEAD) { if (l.sb.buffered.length && l.sb.buffered.start(0) < t - 2 * KEEP) await drop(l, 0, t - KEEP); if (l.want === null && !gone()) await new Promise(r => { asleep.add(r); setTimeout(r, 1000); }); continue; }
      const b = await l.more(); if (l.want !== null || gone()) continue; if (!b || !b.length) { l.done = true; if (lanes.every(l => l.done) && ms.readyState === 'open') { for (const l of lanes) while (l.sb.updating) await new Promise(r => setTimeout(r, 20)); if (ms.readyState === 'open' && lanes.every(l => l.done)) ms.endOfStream(); } continue; }
      await add(l, b); l.front = until(l, l.want === null ? el.currentTime : l.want); started();
    }
  };
  Promise.all(lanes.map(run)).then(started, e => { failed(e); if (!gone() && ms.readyState === 'open') try { ms.endOfStream('network'); } catch {} }).finally(() => { ended = true; el.removeEventListener('seeking', seeking); el.removeEventListener('timeupdate', poke); el.removeEventListener('waiting', stuck); el.removeEventListener('emptied', over); });
  return start;
};
