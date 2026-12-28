// The mixer runs in the browser's sound thread, an AudioWorklet, which gets it as text (web/sound.js): nothing from outside may be used in it.
// It changes the sampling rates of the card's streams (web/soundcard.js) and adds them up.
'use strict';

// A stream is { id, gen, rate, p: the frame that is heard next, end: behind the last that has arrived, run, stop, wait: silence before it goes on };
// each start of a stream is another generation, which begins when the one before has been heard to its end.
class Mixer {
  constructor(rate, say) {
    this.rate = rate; this.say = say; this.list = []; this.tables = new Map(); this.told = 0;
  }
  find(m) { return this.list.find(s => s.id === m.id && s.gen === m.gen); }
  message(m) {
    if (m.t === 'open') {
      if (this.list.length > 60) this.list = this.list.filter(s => !s.stop);      // the browser plays nothing at the moment
      this.list.push({ id: m.id, gen: m.gen, rate: m.rate, p: m.at, end: m.at, l: new Float32Array(16384), r: new Float32Array(16384), run: false, stop: false, wait: 0, away: 0, late: 0, lead: null, ol: 0, or: 0, vl: 0, vr: 0, up: 1, gl: m.vol[0], gr: m.vol[1], tl: m.vol[0], tr: m.vol[1], k: this.table(m.rate / this.rate) });
      return;
    }
    if (m.t === 'clear') { for (const s of this.list) this.cut(s); return; }
    const s = this.find(m); if (!s) return;
    if (m.t === 'data') this.data(s, m);
    else if (m.t === 'run') { if (s.run && !m.on) this.ring(s); s.run = m.on; if (m.on) { s.wait = this.list.some(o => o !== s && o.id === s.id) ? 0 : m.wait || 0; s.away = 0; } }
    else if (m.t === 'stop') { if (m.cut || !s.run) this.cut(s); s.stop = true; }
    else if (m.t === 'skip') { const to = Math.min(Math.round(s.p) + m.n, s.end - Math.round(s.rate / 50)); if (to > s.p) { s.p = to; s.up = 0; this.ring(s); } }
    else if (m.t === 'vol') { s.tl = m.vol[0]; s.tr = m.vol[1]; }
  }
  ring(s) { s.vl += s.ol; s.vr += s.or; s.ol = s.or = 0; }       // what was heard last runs out, see fade()
  cut(s) { if (s.run && !s.away && !s.wait) this.ring(s); s.stop = true; s.end = s.p; }
  data(s, m) {
    let n = m.l.length, from = 0, at = m.at; if (s.stop) return;
    if (at > s.end) {      // the program has left something out: silence, less what one has waited for it already
      s.p += Math.round(Math.min(at - s.end, s.away)); s.away = 0;
      this.room(s, at + n); for (let i = Math.max(s.end, Math.floor(s.p) - s.k.half - 2), M = s.l.length - 1; i < at; i++) s.l[i & M] = s.r[i & M] = 0;
    }
    else if (at < s.end) { from = s.end - at; if (from >= n) return; }
    if (m.wait && s.away) s.wait = m.wait;
    this.room(s, at + n); const M = s.l.length - 1;
    for (let i = from; i < n; i++) { s.l[at + i & M] = m.l[i]; s.r[at + i & M] = m.r[i]; }
    s.end = at + n;
    if (s.end - s.p > 3 * s.rate) { s.p = s.end - Math.round(s.rate / 5); s.up = 0; }      // nobody has listened for a while
  }
  room(s, end) {         // a ring of 2^n frames; frame i is at i mod 2^n
    if (end - s.p > 1 << 20) s.p = end - Math.round(s.rate / 5);
    const first = Math.floor(s.p) - s.k.half - 2, need = end - first + 8; let size = s.l.length; if (need <= size) return;
    while (size < need) size *= 2;
    for (const c of ['l', 'r']) { const a = s[c], b = new Float32Array(size); for (let i = Math.max(first, s.end - a.length); i < s.end; i++) b[i & size - 1] = a[i & a.length - 1]; s[c] = b; }
  }
  // the low-pass filter between two sampling rates: a sinc in a Blackman window, 16 zero crossings wide, for 128 places between two frames
  table(step) {
    const key = Math.round(step * 1e6); let t = this.tables.get(key); if (t) return t;
    if (step === 1) t = { half: 0, step, w: null }; else {
      const cut = Math.min(1, 1 / step) * 0.96, half = Math.min(64, Math.ceil(8 / cut)), n = half * 2, w = new Float32Array(129 * n);
      for (let f = 0; f <= 128; f++) {
        let sum = 0; const o = f * n;
        for (let i = 0; i < n; i++) { const x = i - half + 1 - f / 128, y = x / half, v = Math.abs(y) >= 1 ? 0 : (x ? Math.sin(Math.PI * x * cut) / (Math.PI * x * cut) : 1) * (0.42 + 0.5 * Math.cos(Math.PI * y) + 0.08 * Math.cos(2 * Math.PI * y)); w[o + i] = v; sum += v; }
        for (let i = 0; i < n; i++) w[o + i] /= sum;
      }
      t = { half, step, w };
    }
    this.tables.set(key, t); return t;
  }
  // adds n frames of all streams to L and R
  mix(L, R, n, now = Date.now()) {
    for (let j = 0; j < this.list.length; j++) {
      const s = this.list[j]; if (this.list.findIndex(o => o.id === s.id) !== j) continue;      // one before it is still to be heard
      this.play(s, L, R, n); if (s.stop && s.p >= s.end && !s.vl && !s.vr) { this.list.splice(j--, 1); continue; }
      const lead = s.p / s.rate - now / 1000; if (s.run && !s.away && !s.wait && (!s.lead || lead > s.lead[2])) s.lead = [s.p, now, lead];
    }
    if (now - this.told > 200 || now < this.told) {
      this.told = now; const l = []; for (const s of this.list) if (s.run && !s.stop) { if (s.lead || s.late) l.push({ id: s.id, gen: s.gen, p: s.lead && s.lead[0], t: s.lead && s.lead[1], late: s.late, waits: s.away > 0 }); s.lead = null; s.late = 0; }
      if (l.length) this.say({ t: 'at', l });
    }
  }
  play(s, L, R, n) {
    const { k, l, r } = s, M = l.length - 1, half = k.half, step = k.step; let i = 0; if (s.vl || s.vr) this.fade(s, L, R, n);
    if (!s.run) { s.up = 0; if (s.stop) s.p = s.end; return; }
    if (s.wait > 0) { i = Math.min(n, Math.ceil(s.wait / step)); s.wait = Math.max(0, s.wait - i * step); }
    // as many as have arrived, with the frames that the filter wants to see behind them
    const c = Math.max(0, Math.min(n - i, Math.floor((s.end - (s.stop ? 0 : half) - s.p) / step + 1e-6))), e = i + c, dl = (s.tl - s.gl) / n, dr = (s.tr - s.gr) / n; let { p, gl, gr, up } = s, a = 0, b = 0;
    if (c) {
      s.away = 0;
      if (!half) for (; i < e; i++, p++) { gl += dl; gr += dr; if (up < 1) up = Math.min(1, up + 0.01); L[i] += a = l[p & M] * gl * up; R[i] += b = r[p & M] * gr * up; }
      else for (const w = k.w, N = half * 2; i < e; i++, p += step) {
        const q = Math.floor(p), f = (p - q) * 128, o = Math.floor(f) * N, g = f - Math.floor(f); a = b = 0;
        for (let t = 0, x = q - half + 1; t < N; t++, x++) if (x < s.end && x >= 0) { const v = w[o + t] * (1 - g) + w[o + N + t] * g; a += l[x & M] * v; b += r[x & M] * v; }
        gl += dl; gr += dr; if (up < 1) up = Math.min(1, up + 0.01); L[i] += a *= gl * up; R[i] += b *= gr * up;
      }
      s.p = p; s.gl = s.tl; s.gr = s.tr; s.up = up; s.ol = a; s.or = b;
    }
    if (i < n) {
      if (!s.away) { this.ring(s); this.fade(s, L.subarray(i), R.subarray(i), n - i); }
      if (s.stop) s.p = s.end; else { s.up = 0; s.away += (n - i) * step; s.late += (n - i) * step; }
    }
  }
  // where a stream breaks off, the last value runs out in a few milliseconds: no click
  fade(s, L, R, n) { for (let i = 0; i < n && (s.vl || s.vr); i++) { L[i] += s.vl *= 0.96; R[i] += s.vr *= 0.96; if (Math.abs(s.vl) + Math.abs(s.vr) < 1e-5) s.vl = s.vr = 0; } }
}
if (typeof module !== 'undefined') module.exports = { Mixer };
