// The sound card, as the kernel's driver sees it (kernel/arch/wasm/drivers/sound.c).  The sound itself goes on to the page's Mixer (web/sound.js).
//
// What a program writes is handed on at once, so that it is heard even while the machine is busy.  The clock of a stream says which frame
// the program should think is being played: it runs with the clock of this computer, is kept in step with the loudspeakers, which send
// where they are, and stays a little ahead of them ("ahead", in seconds).  That is the time by which a program may be late without a gap.
'use strict';

const SND_BYTES = { 1: 1, 2: 2, 6: 4, 10: 4, 14: 4, 32: 3 };      // by ALSA's numbers of the formats: U8, S16, S24, S32, FLOAT, S24_3, all little-endian
class SoundCard {
  constructor({ tell = () => {}, now = () => performance.now(), wall = () => Date.now() } = {}) {
    this.tell = tell; this.now = now; this.wall = wall; this.s = new Map(); this.out = null; this.gen = Math.floor(Math.random() * 1e9);
    this.extra = 0; this.quiet = 0; this.latency = 0; this.volume = [100, 1]; this.running = 0; this.late = 0;
  }
  // the way to the Mixer, null: there is none any more
  connect(port) {
    if (this.out) this.out.onmessage = null; this.out = port; if (!port) return; port.onmessage = e => this.heard(e.data);
    this.post({ t: 'clear' }); for (const s of this.s.values()) if (!s.closed) { this.begin(s); if (s.on) this.post({ t: 'run', id: s.id, gen: s.gen, on: true }); }
  }
  post(m, l) { if (this.out) this.out.postMessage(m, l || []); }
  heard(m) {
    if (m.t === 'at') for (const a of m.l) { const s = this.s.get(a.id); if (s && s.gen === a.gen) this.steer(s, a); }
  }
  // ---- playing.  A stream: rate, channels, format, len: frames in the program's buffer; the clock showed d at the time t and runs f times as fast as this computer's
  begin(s) {
    s.gen = ++this.gen; const c = s.on ? this.clock(s) : 0, at = Math.max(0, Math.floor(c - (s.on ? this.ahead(s) * s.rate : 0))); s.f = 1; s.d = c; s.t = this.now(); s.behind = null;
    this.post({ t: 'open', id: s.id, gen: s.gen, rate: s.rate, at, vol: s.vol });
  }
  // little for a program that writes well ahead itself; more after it was not enough, for the next ten minutes
  least(s) { return Math.min(0.06, Math.max(0.012, 0.08 - s.len / s.rate)); }
  ahead(s) { return Math.min(0.25, this.least(s) + this.extra * Math.max(0, 1 - (this.now() - this.quiet) / 600000)); }
  open(id, rate, ch, format, len) {
    const old = this.s.get(id), s = { id, rate, ch, format, len, on: false, d: 0, t: this.now(), f: 1, sent: 0, vol: old ? old.vol : [1, 1], parts: [], n: 0, dry: false, late: 0, behind: null };
    if (old && !old.closed) this.stop(id, true); this.s.set(id, s); this.begin(s);
  }
  clock(s) { return s.on ? s.d + (this.now() - s.t) / 1000 * s.rate * s.f : s.d; }
  // where the program should think that the stream is; limit: it has written no more than that
  pos(id, limit) {
    const s = this.s.get(id); if (!s) return 0; this.flush(s); const c = this.clock(s); if (c <= limit) return Math.floor(c);
    if (c - limit > s.rate * 0.3) { s.dry = true; s.late = 0; } return limit;
  }
  // frames from there to the ear
  delay(id) { const s = this.s.get(id); return !s ? 0 : Math.max(0, Math.round(this.latency * s.rate + (s.behind ?? this.ahead(s) * s.rate))); }
  run(id, on) {
    const s = this.s.get(id); if (!s || s.on === !!on) return; this.flush(s); s.d = this.clock(s); s.t = this.now(); s.on = !!on;
    this.post({ t: 'run', id, gen: s.gen, on: s.on, wait: s.d ? 0 : Math.round(this.ahead(s) * s.rate) }); this.count();
  }
  stop(id, cut) { const s = this.s.get(id); if (!s || s.closed) return; this.flush(s); s.d = this.clock(s); s.on = false; s.closed = true; this.post({ t: 'stop', id, gen: s.gen, cut }); this.count(); }
  vol(id, l, r) { const s = this.s.get(id), vol = [l, r]; if (s) { s.vol = vol; this.post({ t: 'vol', id, gen: s.gen, vol }); } else this.s.set(id, { id, vol, closed: true, on: false, rate: 48000, len: 1, parts: [], n: 0 }); }
  // n frames from the frame `at` on
  write(id, at, b, n) {
    const s = this.s.get(id); if (!s || s.closed) return; let wait = 0;
    if (s.dry) { s.dry = false; s.d = at; s.t = this.now(); s.behind = null; wait = Math.round(this.ahead(s) * s.rate); }
    if (!this.out) return; if (s.n && s.at + s.n !== at || wait) this.flush(s); if (!s.n) { s.at = at; s.wait = wait; }
    s.parts.push(this.floats(b, s.ch, s.format, n)); s.n += n; if (s.n >= s.rate / 100) this.flush(s);
  }
  flush(s) {
    if (!s.n) return; let [l, r] = s.parts[0]; if (s.parts.length > 1) { l = new Float32Array(s.n); r = new Float32Array(s.n); let o = 0; for (const [a, b] of s.parts) { l.set(a, o); r.set(b, o); o += a.length; } }
    this.post({ t: 'data', id: s.id, gen: s.gen, at: s.at, l, r, wait: s.wait }, [l.buffer, r.buffer]); s.parts = []; s.n = 0;
  }
  // -> two channels.  More of them come in ALSA's order: front left and right, rear left and right, centre, bass, sides
  floats(b, ch, format, n) {
    const l = new Float32Array(n), r = new Float32Array(n), size = SND_BYTES[format], v = new DataView(b.buffer, b.byteOffset, b.byteLength); let get;
    if (format === 2 && !(b.byteOffset & 1)) { const a = new Int16Array(b.buffer, b.byteOffset, n * ch); get = i => a[i] / 32768; }
    else if (format === 14 && !(b.byteOffset & 3)) { const a = new Float32Array(b.buffer, b.byteOffset, n * ch); get = i => { const x = a[i]; return x > 4 ? 4 : x < -4 ? -4 : x === x ? x : 0; }; }
    else get = { 1: i => (b[i] - 128) / 128, 2: i => v.getInt16(i * 2, true) / 32768, 6: i => (v.getInt32(i * 4, true) << 8) / 2147483648, 10: i => v.getInt32(i * 4, true) / 2147483648, 14: i => v.getFloat32(i * 4, true) || 0, 32: i => (b[i * 3] << 8 | b[i * 3 + 1] << 16 | b[i * 3 + 2] << 24) / 2147483648 }[format];
    if (!get) return [l, r]; if (ch === 1) { for (let i = 0; i < n; i++) l[i] = r[i] = get(i); return [l, r]; }
    if (ch === 2) { for (let i = 0; i < n; i++) { l[i] = get(i * 2); r[i] = get(i * 2 + 1); } return [l, r]; }
    const L = [1, 0, .6, 0, .7, .4, .6, 0], R = [0, 1, 0, .6, .7, .4, 0, .6]; if (ch === 3) { L[2] = R[2] = .4; } if (ch === 7) L[6] = R[6] = .5;
    for (let c = 0; c < ch; c++) { const x = L[c] * .75, y = R[c] * .75; if (c === 1 || x || y) for (let i = 0, j = c; i < n; i++, j += ch) { const a = get(j); l[i] += a * x; r[i] += a * y; } }
    return [l, r];
  }
  // the Mixer was at frame p at the (wall clock) time t, and `late` frames had not come in time
  steer(s, { p, t, late, waits }) {
    if (!s.on) return; const now = this.now(); if (!s.dry) s.late += late;
    if (!waits && s.late > s.rate * 0.001) { this.late += s.late / s.rate; this.extra = Math.min(0.2, this.ahead(s) - this.least(s) + s.late / s.rate + 0.005); this.quiet = now; s.late = 0; }
    if (p === null || p === undefined) return; const at = s.d + (now - (this.wall() - t) - s.t) / 1000 * s.rate * s.f, behind = at - p, wish = this.ahead(s) * s.rate, off = behind - wish; s.behind = behind;
    if (off > s.rate * 0.2) { this.post({ t: 'skip', id: s.id, gen: s.gen, n: Math.round(off) }); s.behind = wish; }
    s.d = this.clock(s); s.t = now; s.f = 1 - Math.max(-0.005, Math.min(0.005, off / s.rate / 6));
  }
  // the loudness in the panel, 0 to 100, and 256: not mute
  master(v) { if (v !== null) { this.volume = [v & 255, v >> 8 & 1]; this.tell({ t: 'volume', v: v & 255, on: !!(v & 256) }); } return this.volume[0] | this.volume[1] << 8; }
  count() { let n = 0; for (const s of this.s.values()) if (s.on) n++; if (n !== this.running) { this.running = n; this.tell({ t: 'snd', n }); } }
  // ---- a machine that is saved: what was written but not yet heard is lost
  save() { return [...this.s.values()].map(s => ({ ...s, d: this.clock(s), t: 0, parts: [], n: 0, behind: null })); }
  load(l) { for (const o of l || []) { const s = { ...o, t: this.now(), f: 1 }; this.s.set(s.id, s); if (!s.closed) { this.begin(s); if (s.on) this.post({ t: 'run', id: s.id, gen: s.gen, on: true }); } } this.count(); }
}
if (typeof module !== 'undefined') module.exports = { SoundCard };
