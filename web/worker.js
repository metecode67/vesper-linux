// Everything that is not user interface lives in this worker: the machine,
// its network, its disks and the drawing of its screen.
'use strict';
let m, net, screen = null, ctx = null, dirtyTimer = 0, visible = false;
const send = (msg, tr) => postMessage(msg, tr || []);

// ---- consoles: gather output until the guest pauses
const outq = new Map(); let outSize = 0;
function consoleOut(port, b) {
  const q = outq.get(port);
  if (q) q.push(b); else outq.set(port, [b]);
  outSize += b.length;
  if (outSize > 32768) flushOut();
}
function flushOut() {
  for (const [port, q] of outq) { const b = q.length === 1 ? q[0] : cat(...q); send({ t: 'out', port, b }, [b.buffer]); }
  outq.clear(); outSize = 0;
}

// ---- disks
const BLOCK = 65536;
class RomDisk {
  constructor(data) { this.parts = Array.isArray(data) ? data : [data]; this.each = this.parts[0].length; this.size = this.parts.reduce((n, p) => n + p.length, 0) & ~511; this.readonly = true; }
  rw(wr, off, b) {
    if (wr) return false;
    for (let p = 0; p < b.length;) { const i = Math.floor((off + p) / this.each), o = off + p - i * this.each, s = this.parts[i].subarray(o, o + b.length - p); b.set(s, p); p += s.length; }
    return true;
  }
}
const isZero = (b, i, e) => { while (i < e && !b[i]) i++; return i >= e; };
class SparseDisk {                     // kept by the page in IndexedDB, or not at all
  constructor(size, blocks, keep) { this.size = size; this.map = blocks; this.keep = keep; this.dirty = new Set(); this.sent = []; this.ticket = this.stored = 0; }
  flush() {                            // -> 0, or the number that `stored` has to reach
    if (!this.keep || this.bad || this.hold || !this.dirty.size && !this.sent.length) return 0;
    this.ticket++; saveDisk(); return this.ticket;
  }
  rw(wr, off, b) {
    for (let p = 0; p < b.length;) {
      const i = Math.floor((off + p) / BLOCK), o = (off + p) % BLOCK, n = Math.min(BLOCK - o, b.length - p);
      let d = this.map.get(i);
      if (wr) {
        if (!d && isZero(b, p, p + n)) { p += n; continue; }
        if (!d) this.map.set(i, d = new Uint8Array(BLOCK));
        d.set(b.subarray(p, p + n), o);
        if (this.keep) this.dirty.add(i);
      } else if (d) b.set(d.subarray(o, o + n), p); else b.fill(0, p, p + n);
      p += n;
    }
    if (wr && this.keep && !dirtyTimer) dirtyTimer = setTimeout(saveDisk, 1200);
    return true;
  }
  discard(off, len) {                  // zeroes, and whole blocks are given back
    for (const end = off + len; off < end;) {
      const i = Math.floor(off / BLOCK), o = off % BLOCK, n = Math.min(BLOCK - o, end - off), d = this.map.get(i);
      if (d) {
        d.fill(0, o, o + n);
        if (n === BLOCK || !d.some(x => x)) this.map.delete(i);
        if (this.keep) this.dirty.add(i);
      }
      off += n;
    }
    if (this.keep && this.dirty.size && !dirtyTimer) dirtyTimer = setTimeout(saveDisk, 1200);
  }
}
let disk = null;
// All blocks changed so far go into one transaction: what is stored is always
// a state the disk really was in, and the journal can deal with that.
function saveDisk(now) {
  clearTimeout(dirtyTimer); dirtyTimer = 0;
  if (!disk || !disk.keep) return;
  if (disk.hold) { if (now) send({ t: 'saved' }); return; }     // a disk that gets another size is stored when it has it, all at once
  if (disk.sent.length && !now) return;                       // stored() goes on
  if (!disk.dirty.size) { if (now) send({ t: 'saved' }); return; }
  const blocks = [];
  for (const i of disk.dirty) { const d = disk.map.get(i); blocks.push([i, d ? d.slice() : null]); }
  disk.sent.push({ ticket: disk.ticket, blocks: disk.dirty }); disk.dirty = new Set();
  send({ t: 'disk', blocks }, blocks.filter(b => b[1]).map(b => b[1].buffer));
}

// ---- messages to and from the daemon in the guest
// Channel 0 is the daemon, 1 the compositor, 2 the file service.
const ctlq = [[], [], []]; let ctlTimer = 0;
function ctl(msg, ch = 0) {
  const q = ctlq[ch], last = q[q.length - 1];
  if (ch === 1 && msg[0] === 109 && last && last[0] === 109) q[q.length - 1] = msg; else q.push(msg);       // of the ways of the pointer, only the last counts
  pumpCtl();
}
function pumpCtl() {
  clearTimeout(ctlTimer);
  let rest = 0;
  for (let ch = 0; ch < 3; ch++) {
    const q = ctlq[ch];
    while (q.length && m && !(q[0][0] === 109 && ch === 1 && q.length === 1 && m.ctlUnread(1)) && m.ctlInput(q[0], ch)) q.shift();
    rest += q.length;
  }
  if (rest && !(m && m.halted)) ctlTimer = setTimeout(pumpCtl, ctlq[1].length ? 4 : 15);
  if (ctlq[0].length < 8 && wantMore) { wantMore = false; send({ t: 'more' }); }
}
let wantMore = false;

// ---- pictures of windows: every surface has a canvas in the page, which arrives a little later than the first picture
const pics = new Map();
const win = {
  size(id, w, h) {
    let p = pics.get(id);
    if (!w || !h) { pics.delete(id); send({ t: 'picgone', id }); return; }
    if (!p) pics.set(id, p = {});
    if (!p.c) { p.c = new OffscreenCanvas(w, h); p.x = p.c.getContext('2d', { willReadFrequently: true }); p.own = true; } else { p.c.width = w; p.c.height = h; }
  },
  put(id, x, y, w, h, b) { const p = pics.get(id); if (p) p.x.putImageData(new ImageData(b, w, h), x, y); },
};

// ---- the screen
let fb = null, img = null, prev = null, still = 0, drawing = false;
function setupFb(base, w, h, stride) {
  fb = { base, w, h, stride }; prev = null;
  if (screen) { screen.width = w; screen.height = h; }
  img = new ImageData(w, h);
  send({ t: 'fb', w, h });
}
const raf = typeof requestAnimationFrame === 'function' ? f => requestAnimationFrame(f) : f => setTimeout(f, 16);
function draw() {
  if (!visible || !fb || !ctx) { drawing = false; return; }
  const n = fb.w * fb.h, src = new Uint32Array(m.memory.buffer, fb.base, n), dst = new Uint32Array(img.data.buffer);
  if (!prev) { prev = new Uint32Array(n); prev.fill(1); }
  let y0 = -1, y1 = 0;
  for (let y = 0, i = 0; y < fb.h; y++) {
    let ch = false;
    for (const e = i + fb.w; i < e; i++) {
      const v = src[i];
      if (v !== prev[i]) { prev[i] = v; dst[i] = 0xff000000 | (v & 0xff) << 16 | v & 0xff00 | v >> 16 & 0xff; ch = true; }
    }
    if (ch) { if (y0 < 0) y0 = y; y1 = y + 1; }
  }
  if (y0 >= 0) { ctx.putImageData(img, 0, 0, 0, y0, fb.w, y1 - y0); still = 0; } else still++;
  // looking at all of it takes a while: less often when nothing moves (input() starts over)
  if (still > 2) setTimeout(() => raf(draw), still > 90 ? 60 : 25); else raf(draw);
}
function kick() { still = 0; if (!drawing && visible && fb && ctx) { drawing = true; raf(draw); } }

// ---- sound: the page plays it, here is only the clock
let sndRate = 0, sndCh = 2, sndEnd = 0;
const sound = {
  ctl(on, rate, ch) { if (on) { sndRate = rate; sndCh = ch; sndEnd = 0; } send({ t: 'snd', on, rate, ch }); },
  write(b) {
    const now = performance.now();
    sndEnd = Math.max(sndEnd, now) + b.length / 2 / sndCh / sndRate * 1000;
    send({ t: 'pcm', b }, [b.buffer]);
    return sndEnd - now;
  },
};

// ---- boot
async function gunzip(b) { return new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()); }
const handlers = {
  async boot(d) {
    const disks = [new RomDisk(d.root)];
    disk = new SparseDisk(d.diskSize, new Map(d.disk), d.keep); disk.hold = d.hold;
    disks.push(disk);
    for (const x of d.extra || []) disks.push(new RomDisk(x));
    try {
      m = new Machine({
        memoryMB: d.memory, disks, console: consoleOut, sound, fb: setupFb, pause: () => { if (outSize) flushOut(); },
        halt: why => { flushOut(); saveDisk(true); send({ t: 'halt', why }); },
        panic: s => { flushOut(); send({ t: 'panic', s }); },
        crash: e => { flushOut(); send({ t: 'crash', s: String(e && e.stack || e) }); },
        log: s => send({ t: 'log', s }),
        ctl: (b, ch) => send({ t: 'ctl', ch, b }, [b.buffer]), win,
      });
    } catch (e) { send({ t: 'crash', s: `${d.memory} MB of memory could not be allocated: ${e.message}` }); return; }
    d.sizes.forEach((s, i) => { if (s) m.sizes[i] = s; });
    net = m.o.net = new Network({ toGuest: (f, raw) => m.netInput(f, raw), relay: d.relay, corsProxy: d.corsProxy, nonet: d.nonet, log: s => send({ t: 'netlog', s }) });
    const mod = await WebAssembly.compile(await gunzip(d.kernel));
    send({ t: 'compiled' });
    await m.boot(mod, d.cmdline, d.initrd && await gunzip(d.initrd));
    const pem = await net.caPem();
    if (pem) ctl(enc8('C' + pem));
    let last = { t: performance.now(), idle: 0, tx: 0, rx: 0 };
    setInterval(() => {
      const t = performance.now(), idle = m.stats.idleMs + (m.wake ? t - m.idleSince : 0), span = t - last.t, load = 1 - (idle - last.idle) / span;
      send({ t: 'stats', load: Math.max(0, Math.min(1, load)), rx: net.rx - last.rx, tx: net.tx - last.tx, ms: span, jit: m.stats.jit });
      last = { t, idle, tx: net.tx, rx: net.rx };
    }, 1000);
  },
  in(d) { m && m.consoleInput(d.port, d.b); },
  size(d) { if (m) m.resize(d.port, d.cols, d.rows); },
  input(d) { m && m.input(d.dev, d.ev); kick(); },
  canvas(d) { screen = d.canvas; if (fb) { screen.width = fb.w; screen.height = fb.h; } ctx = screen.getContext('2d', { alpha: false, desynchronized: true }); prev = null; kick(); },
  show(d) { visible = d.on; prev = null; kick(); },
  pic(d) {
    const old = pics.get(d.id), p = { c: d.canvas, x: d.canvas.getContext('2d', { willReadFrequently: true }) };
    if (!old) return;
    p.c.width = old.c.width; p.c.height = old.c.height; p.x.drawImage(old.c, 0, 0); pics.set(d.id, p);
  },
  ctl(d) { ctl(d.b, d.ch); if (d.ask) { if (ctlq[0].length < 8) send({ t: 'more' }); else wantMore = true; } },
  saved(d) {
    const x = disk && disk.sent.shift();
    if (!x) return;
    if (d.failed) for (const i of x.blocks) disk.dirty.add(i);  // or later saves would lack them.  The machine goes on; the page has said so.
    disk.bad = d.failed; disk.stored = !d.failed && (disk.dirty.size || disk.sent.length) ? x.ticket : disk.ticket;
    m && m.diskStored();
    if (disk.dirty.size && !disk.sent.length) { if (disk.ticket > disk.stored) saveDisk(); else if (!dirtyTimer) dirtyTimer = setTimeout(saveDisk, d.failed ? 10000 : 300); }
  },
  save() { saveDisk(true); }, settled() { if (disk && disk.hold) { disk.hold = false; saveDisk(); } },
  export() { const b = []; for (const [i, d] of disk.map) if (d.some(x => x)) b.push([i, d.slice()]); send({ t: 'export', blocks: b, size: disk.size }, b.map(x => x[1].buffer)); },
  async get(d) { try { const r = await net.get(d.port, d.path); send({ t: 'got', id: d.id, r }, [r.body.buffer]); } catch (e) { send({ t: 'got', id: d.id, err: e.message }); } },
};
onmessage = e => { const f = handlers[e.data.t]; if (f) f(e.data); };
