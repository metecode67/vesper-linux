// Everything that is not user interface lives in this worker: the machine,
// its network, its disks and the drawing of its screen.
'use strict';
/*@chacha*/
const UNPACK = /*@unpack*/null;
let m, net, screen = null, ctx = null, visible = false;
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

const roms = new Map(), early = new Map();      // pieces of the system: who waits for one, and those that came before they were asked for
const romPiece = i => { const v = early.get(i); if (v !== undefined) { early.delete(i); return Promise.resolve(v); } return new Promise(r => { roms.set(i, r); send({ t: 'rom', i }); }); };
let disk = null;                       // the one that is kept, see disk.js

// ---- messages to and from the daemon in the guest
// Channel 0 is the daemon, 1 the compositor, 2 the file service.
const ctlq = [[], [], []]; let ctlTimer = 0;
function ctl(msg, ch = 0) {
  const q = ctlq[ch], last = q[q.length - 1];
  if (ch === 1 && msg[0] === 109 && last && last[0] === 109) q[q.length - 1] = msg; else q.push(msg);       // of the ways of the pointer, only the last counts
  pumpCtl();
}
function pumpCtl() {
  if (ctlTimer) { clearTimeout(ctlTimer); ctlTimer = 0; }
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
let shown = 0;		// pictures that the graphics card has given to windows
// Count completed WebGL presentations per surface, not per draw or damage rectangle.
// A second window must not double the frame rate reported for a game.
function frameRate(ms) {
  let most = 0;
  for (const p of pics.values()) if (p.frames) {
    most = Math.max(most, p.frames);
    p.frames = 0;
  }
  return ms > 0 ? most * 1000 / ms : 0;
}
const win = {
  size(id, w, h) {
    let p = pics.get(id);
    if (!w || !h) { pics.delete(id); send({ t: 'picgone', id }); return; }
    if (!p) pics.set(id, p = {});
    p.w = w; p.h = h; if (p.x) { p.c.width = w; p.c.height = h; }
  },
  // A canvas shows either pixels from memory or pictures from the graphics card.  To change that, the page has to give a new one.
  soft(p, id) { if (p.b) { p.b = p.c = p.res = null; send({ t: 'picnew', id }); } if (!p.x) { p.c ||= new OffscreenCanvas(p.w, p.h); p.x = p.c.getContext('2d', { willReadFrequently: true }); p.c.width = p.w; p.c.height = p.h; } return p.x; },
  put(id, x, y, w, h, b) { const p = pics.get(id); if (p) this.soft(p, id).putImageData(new ImageData(b, w, h), x, y); },
  res(id, res, opaque) {
    const p = pics.get(id); if (!p || !m.gpu) return; if (p.x) { p.x = p.c = null; send({ t: 'picnew', id }); }
    p.res = { res, opaque }; if (!p.c) return; const b = m.gpu.picture(res, opaque); if (b) {
      p.b ||= p.c.getContext('bitmaprenderer');
      p.b.transferFromImageBitmap(b);
      p.frames = (p.frames || 0) + 1; shown++;
    }
  },
};

// ---- the screen
let fb = null, img = null, prev = null, still = 0, drawing = false;
function setupFb(base, w, h, stride) {
  fb = { base, w, h, stride, pitch: stride / 4 }; prev = null;
  if (screen) { screen.width = w; screen.height = h; }
  img = new ImageData(w, h);
  send({ t: 'fb', w, h });
}
const raf = typeof requestAnimationFrame === 'function' ? f => requestAnimationFrame(f) : f => setTimeout(f, 16);
function draw() {
  if (!visible || !fb || !ctx) { drawing = false; return; }
  const { w, h, pitch } = fb, first = !prev;
  if (first) {
    fb.src = new Uint32Array(m.memory.buffer, fb.base, (h - 1) * pitch + w);
    fb.dst = new Uint32Array(img.data.buffer);
    prev = new Uint32Array(w * h);
  }
  const { src, dst } = fb, shadow = prev;
  let x0 = w, x1 = 0, y0 = h, y1 = 0;
  for (let y = 0; y < h; y++) {
    const a = y * pitch, b = y * w;
    let left = 0, right = w;
    if (!first) {
      // Skip four unchanged pixels at a time. Handle odd widths and the final group individually.
      while (left + 4 <= w) {
        const i = a + left, j = b + left;
        if ((src[i] ^ shadow[j]) | (src[i + 1] ^ shadow[j + 1]) |
            (src[i + 2] ^ shadow[j + 2]) | (src[i + 3] ^ shadow[j + 3])) break;
        left += 4;
      }
      while (left < w && src[a + left] === shadow[b + left]) left++;
      if (left === w) continue;
      while (right > left + 1 && src[a + right - 1] === shadow[b + right - 1]) right--;
    }
    x0 = Math.min(x0, left); x1 = Math.max(x1, right); y0 = Math.min(y0, y); y1 = y + 1;
    for (let x = left; x < right; x++) {
      const v = src[a + x]; shadow[b + x] = v;
      dst[b + x] = 0xff000000 | (v & 0xff) << 16 | v & 0xff00 | v >> 16 & 0xff;
    }
  }
  if (y1) { ctx.putImageData(img, 0, 0, x0, y0, x1 - x0, y1 - y0); still = 0; } else still++;
  // looking at all of it takes a while: less often when nothing moves (input() starts over)
  if (still > 2) setTimeout(() => raf(draw), still > 90 ? 60 : 25); else raf(draw);
}
function kick() { still = 0; if (!drawing && visible && fb && ctx) { drawing = true; raf(draw); } }

// ---- sound
const card = new SoundCard({ tell: send });

// ---- the running machine, saved
let asked = {}, goOn = null;
const squeeze = (s, on) => on ? s.pipeThrough(new CompressionStream('gzip')) : s, unsqueeze = (b, on) => on ? b.stream().pipeThrough(new DecompressionStream('gzip')) : b.stream();
// unstored() already took independent copies. Give those buffers to the page.
function sendCopy(message) {
  const blocks = disk.unstored(), buffers = [];
  for (const [, b] of blocks) if (b) buffers.push(b.buffer);
  send({ ...message, blocks }, buffers);
}
async function saveState(img, why) {   // the machine waits for this
  flushOut(); if (!img) return send({ t: 'state', why });
  try {
    if (m.gpu) await m.gpu.idle(); await folders.settle();
    const pictures = [...pics].map(([id, p]) => ({ id, w: p.w, h: p.h, res: p.res || null, rgba: p.x ? p.x.getImageData(0, 0, p.w, p.h).data : null }));
    const { json, bytes } = flat({ mem: img.state, fb: fb && [fb.base, fb.w, fb.h, fb.stride], snd: card.save(), gpu: m.gpu && m.gpu.save(), net: await net.save(), pics: pictures, conq: m.conq }), it = img.data();
    const mem = await new Response(squeeze(new ReadableStream({ pull(c) { const { done, value } = it.next(); if (done) c.close(); else c.enqueue(value); } }), asked.gz)).blob(), aux = await new Response(squeeze(new Blob(bytes).stream(), asked.gz)).blob();
    await disk.freeze(); const go = new Promise(r => { goOn = r; }); sendCopy({ t: 'state', json, mem, aux }); await go;
  } catch (e) { send({ t: 'state', why: e.message || String(e) }); }
}
async function loadState(st, mod) {    // up to the moment when it goes on
  const dev = st.dev; await m.load(mod, dev.mem, unsqueeze(st.mem, st.gz));
  if (dev.fb) setupFb(...dev.fb); if (dev.gpu && m.gpu) m.gpu.load(dev.gpu);
  for (const p of dev.pics) { const x = { w: p.w, h: p.h, res: p.res }; pics.set(p.id, x); if (p.rgba) win.soft(x, p.id).putImageData(new ImageData(p.rgba, p.w, p.h), 0, 0); }
  const go = new Promise(r => { goOn = r; }); send({ t: 'loaded', nogpu: !!dev.gpu && !m.gpu }); await go; card.load(dev.snd); m.resume(dev.mem); for (const k in dev.conq) if (dev.conq[k]) m.conq[k] = dev.conq[k]; for (let i = 0; i < 32; i++) { m.consoleRead(i, Infinity); m.pumpConsole(i); } ctl(enc8('Y'));
}

// ---- boot
const gunzip = b => new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'));
// The packer emits two small edits for this exact kernel, for SIMD hosts only.
// Pass the rest of the decompressed stream through without collecting a second kernel.
function pixelStream(stream, edits) {
  let pos = 0, next = 0;
  return stream.pipeThrough(new TransformStream({
    transform(b, out) {
      const end = pos + b.length;
      let from = pos;
      while (next < edits.length && edits[next][0] < end) {
        const [start, stop, data, expected] = edits[next];
        for (let i = Math.max(start, pos); i < Math.min(stop, end); i++)
          if (b[i - pos] !== expected[i - start]) throw Error('Kernel layout changed');
        if (from < start) out.enqueue(b.subarray(from - pos, start - pos));
        if (start >= pos) out.enqueue(Uint8Array.from(data));
        from = stop;
        if (stop > end) break;
        next++;
      }
      if (from < end) out.enqueue(from === pos ? b : b.subarray(from - pos));
      pos = end;
    },
    flush() { if (next !== edits.length) throw Error('Incomplete kernel'); },
  }));
}
async function compileKernel(b) {
  const edits = /*@pixels*/null;
  async function compile(stream) {
    const response = new Response(stream, { headers: { 'Content-Type': 'application/wasm' } });
    return WebAssembly.compileStreaming ? WebAssembly.compileStreaming(response) : WebAssembly.compile(await response.arrayBuffer());
  }
  if (SIMD && edits && typeof TransformStream !== 'undefined') {
    try { return await compile(pixelStream(gunzip(b), edits)); }
    catch (e) { send({ t: 'log', s: 'Using scalar kernel pixels. ' + e.message }); }
  }
  return compile(gunzip(b));
}
let compiling;
const folders = new Folders({ tell: (name, what, more) => send({ t: 'folder', name, what, more }), log: s => send({ t: 'log', s }) });       // of this computer, see folder.js
const handlers = {
  compile({ kernel }) {
    compiling = compileKernel(kernel);
    compiling.catch(() => {}); // boot awaits the result even if compilation finished first
  },
  async boot(d) {
    send({ t: 'folder', what: 'start' });
    const st = d.state; if (st) try { st.dev = unflat(st.json, new Uint8Array(await new Response(unsqueeze(st.aux, st.gz)).arrayBuffer())); d.memory = st.dev.mem.bytes / 1048576; } catch (e) { send({ t: 'unloadable', why: e.message }); return; }
    const disks = [new RomDisk({ size: d.root, read: async i => { const v = await romPiece(i); return typeof v === 'string' ? unpack(v, Math.min(RomDisk.STEP, d.root - i * RomDisk.STEP)) : v; } })];
    const store = d.store && new BlockStore(d.store);
    disk = new KeptDisk({ size: d.diskSize, store: d.keep ? store : null, blocks: d.blocks && new Map(d.blocks), hold: d.hold ? 'size' : null, tell: send, stored: () => { m && m.diskStored(); } });
    if (store && !d.keep) { for await (const l of store.all()) for (const [i, b] of l) disk.cache.set(i, b); disk.have = new Set(disk.cache.keys()); store.close(); }      // a copy of the disk that another tab has
    disks.push(disk);
    for (;;) try {
      m = new Machine({
        unpack: UNPACK && !d.relay ? new Unpacker({ wasm: UNPACK, irq: () => { if (m && m.x && !m.halted) m.irq(IRQ.UNPACK); }, log: s => send({ t: 'log', s }) }) : null,
        memoryMB: d.memory, startMB: d.start, disks, folders, console: consoleOut, flow: true, sound: card, fb: setupFb, 
        pause: () => { if (outSize) flushOut(); if (ctlTimer) pumpCtl(); },       // the machine may have read all there was just before it had nothing more to do
        halt: async why => { flushOut(); folders.stopped = true; await folders.settle(); await disk.finish(); send({ t: 'halt', why }); },
        panic: s => { flushOut(); send({ t: 'panic', s }); },
        crash: e => { flushOut(); send({ t: 'crash', s: String(e && e.stack || e) }); },
        log: s => send({ t: 'log', s }),
        ctl: (b, ch) => { if (b.length) send({ t: 'ctl', ch, b }, [b.buffer]); else pumpCtl(); }, win, gpu: d.gpu ? Gpu.create : null, save: saveState,
      });
      break;
    } catch (e) { if (!st && d.start && d.memory > 512) { d.memory -= 512; continue; } send({ t: 'crash', s: `${d.memory} MB of memory could not be allocated: ${e.message}` }); return; }
    send({ t: 'gpu', name: m.gpu ? m.gpu.name : '', why: Gpu.why }); if (m.gpu) m.gpu.onreset = () => send({ t: 'gpureset' });
    d.sizes.forEach((s, i) => { if (s) m.sizes[i] = s; });
    net = m.o.net = new Network({ toGuest: (f, raw) => m.netInput(f, raw), big: true, relay: d.relay, wisp: d.wisp, corsProxy: d.corsProxy, online: (on, why, wait) => send({ t: 'relay', on, why, wait }), blocked: (host, port, why) => send({ t: 'blocked', host, port, why }), saved: st && st.dev.net, log: s => send({ t: 'netlog', s }) });
    // Compile as the kernel inflates, while opening the disk and unpacking initramfs.
    const [mod, initrd] = await Promise.all([
      compiling || compileKernel(d.kernel),
      !st && d.initrd ? new Response(gunzip(d.initrd)).arrayBuffer() : null,
      disk.open(),
    ]);
    compiling = null;
    send({ t: 'compiled' });
    if (st) try { await loadState(st, mod); } catch (e) { send({ t: 'unloadable', why: e.message }); return; } else await m.boot(mod, d.cmdline, initrd && new Uint8Array(initrd));
    const pem = await net.caPem();
    if (pem) ctl(enc8('C' + pem));
    frameRate(0);
    let last = { t: performance.now(), idle: 0, tx: 0, rx: 0 };
    setInterval(() => {
      const t = performance.now(), idle = m.stats.idleMs + (m.wake ? t - m.idleSince : 0), span = t - last.t, load = 1 - (idle - last.idle) / span;
      send({ t: 'stats', fps: m.gpu ? frameRate(span) : null, load: Math.max(0, Math.min(1, load)), rx: net.rx - last.rx, tx: net.tx - last.tx, ms: span, jit: m.stats.jit });
      last = { t, idle, tx: net.tx, rx: net.rx };
    }, 1000);
  },
  rom(d) { const f = roms.get(d.i); if (f) { roms.delete(d.i); f(d.v); } else early.set(d.i, d.v); },
  in(d) { m && m.consoleInput(d.port, d.b); }, seen(d) { if (m) { m.consoleRead(d.port, d.n); if (d.gone) m.conq[d.port] = []; } },
  size(d) { if (m) m.resize(d.port, d.cols, d.rows); },
  input(d) { m && m.input(d.dev, d.ev); kick(); },
  canvas(d) { screen = d.canvas; if (fb) { screen.width = fb.w; screen.height = fb.h; } ctx = screen.getContext('2d', { alpha: false, desynchronized: true }); prev = null; kick(); },
  show(d) { visible = d.on; prev = null; kick(); },
  speaker(d) { card.connect(d.port); }, latency(d) { card.latency = d.s; },
  volume(d) { card.volume = [d.v, d.on ? 1 : 0]; if (m && m.x && !m.halted) m.irq(IRQ.SOUND); },
  relay(d) { if (net && d.again) net.shaken(); else if (net) net.setWisp(d.url); },
  pic(d) {
    const p = pics.get(d.id), old = p && p.x && p.c; if (!p) return;
    p.c = d.canvas; p.x = p.b = null; if (p.res) win.res(d.id, p.res.res, p.res.opaque); else if (old) win.soft(p, d.id).drawImage(old, 0, 0);
  },
  ctl(d) { ctl(d.b, d.ch); if (d.ask) { if (ctlq[0].length < 8) send({ t: 'more' }); else wantMore = true; } },
  // for looking into a machine that hangs: vesper.post({ t: 'diag' }) writes to the console what it waits for
  diag() { const g = m && m.gpu; send({ t: 'log', s: 'diag ' + JSON.stringify({ doing: m && m.doing, wake: !!(m && m.wake), stats: m && m.stats, pending: m && m.x && m.u32[m.pendingPtr >>> 2], yields: m && m.yields.length, shown, disk: disk && { ...disk.count, busy: !!disk.busy, dirty: disk.dirty.size, sending: disk.sending.size, waiting: disk.waiting.length, hold: disk.hold, bad: !!disk.bad, gone: !!disk.gone, ticket: disk.ticket, stored: disk.stored, cache: disk.cache.size, have: disk.have.size }, roms: [...roms.keys()], gpu: g && { waits: g.waits.length, held: g.held.length, timer: !!g.timer, lost: !!g.lost, q: g.q.map(q => q && [q.last, m.dv16(q.avail + 2), m.dv16(q.used + 2)]) } }) }); },
  save() { if (disk) disk.save(); }, settled() { if (disk) disk.settle(); },
  async freeze() { await disk.freeze(); sendCopy({ t: 'frozen' }); },
  savestate(d) { asked = d; ctl(enc8('Z')); }, goon() { if (goOn) goOn(); goOn = null; },
  gpudebug(d) { if (!m || !m.gpu) return; Object.assign(m.gpu, d.set); if (d.lose) { const x = m.gpu.gl.getExtension('WEBGL_lose_context'); x.loseContext(); setTimeout(() => x.restoreContext(), 300); } },
  async get(d) { try { const r = await net.get(d.port, d.path); send({ t: 'got', id: d.id, r }, [r.body.buffer]); } catch (e) { send({ t: 'got', id: d.id, err: e.message }); } },
};
handlers.folder = async d => {
  if (d.op === 'add') { folders.connect(d.name, d.handle || new FolderList(d.name, d.files, d.paths), d.write); return; } if (d.op === 'drop') return folders.disconnect(d.name); if (d.op === 'write') return folders.allow(d.name, d.on);
  try { send({ t: 'folder', id: d.id, r: await (d.op === 'file' ? folders.file(d.name, d.path) : folders.unsaved(d.name)) }); } catch (e) { send({ t: 'folder', id: d.id, err: typeof e === 'number' ? 'It is not there any more.' : e.message || String(e) }); }
};
onmessageerror = () => { send({ t: 'folder', what: 'refused' }); };
onmessage = e => { const f = handlers[e.data.t]; if (f) f(e.data); };
addEventListener('online', () => { if (net) net.shaken(); });
