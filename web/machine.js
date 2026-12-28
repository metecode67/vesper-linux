// The "hardware" under the Vesper kernel.
//
// Runs in a dedicated worker (or in Node for tests).  vmlinux.wasm imports a
// handful of host_* functions; everything here is their implementation.
//
// Multitasking: every Linux task owns a separate WebAssembly stack.  The
// scheduler's switch_to() lands in host_switch(), which suspends the calling
// stack through JavaScript Promise Integration and resumes the next one, so
// neither threads nor SharedArrayBuffer are needed - which is what allows the
// whole system to run from a file:// page.
'use strict';

const Sound = typeof SoundCard === 'undefined' ? require('./soundcard.js').SoundCard : SoundCard;
const IRQ = { TIMER: 1, CONSOLE: 2, NET: 3, INPUT: 4, SOUND: 5, CTL: 6, DISK: 7, GPU: 8, UNPACK: 9, FOLDER: 10 };

// WebAssembly has no SIMD on processors without SSSE3 and SSE 4.1, from before 2008 or so, and in some virtual machines
const SIMD = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
// Does its "relaxed" multiply-add round only once, as FMA does? That is up to the processor and the browser: 2 if so.
let fused;
function simd() {
  if (!SIMD) return 0;
  if (fused === undefined) {
    const t = (ty, splat, madd, get) => { const l = n => [32, n, 253, splat]; return new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 8, 1, 96, 3, ty, ty, ty, 1, ty,
      3, 2, 1, 0, 7, 5, 1, 1, 102, 0, 0, 10, 22, 1, 20, 0, ...l(0), ...l(1), ...l(2), 253, madd, 2, 253, get, 0, 11]))).exports.f; };
    try {
      const a = 1 + 2 ** -27, b = 1 + 2 ** -12;
      fused = t(124, 20, 135, 33)(a, a, -1 - 2 ** -26) !== 0 && t(125, 19, 133, 31)(b, b, -1 - 2 ** -11) !== 0 ? 2 : 0;
    } catch (e) { fused = 0; }
  }
  return 1 | fused;
}
class Machine {
  constructor(opts) {
    this.o = opts;
    this.bytes = Math.max(64, opts.memoryMB || 512) * 1048576;
    this.memory = new WebAssembly.Memory({ initial: this.bytes / 65536, maximum: this.bytes / 65536 });
    this.u8 = new Uint8Array(this.memory.buffer);
    this.u32 = new Uint32Array(this.memory.buffer);
    this.gpu = opts.gpu ? opts.gpu(this.memory, { irq: () => this.irq(IRQ.GPU), log: s => opts.log && opts.log(s) }) : null;
    if (opts.folders) opts.folders.attach(this.u8, () => { if (this.x && !this.halted) this.irq(IRQ.FOLDER); });
    this.sound = opts.sound || new Sound(); // soundcard.js: a clock, even where nothing is heard
    this.past = 0;                     // what the clock showed when a loaded machine was saved, less what it showed at the start here
    this.waiting = new Map();          // task -> resume function
    this.wake = null;                  // resumes the idle loop
    this.disks = opts.disks || []; this.diskAnswers = [];
    this.jitFree = []; this.jitNext = this.jitEnd = 0;
    this.ctlRings = []; this.consoleRings = [];
    this.conq = []; this.sizes = []; this.feeding = new Set(); this.full = new Set();
    this.stats = { switches: 0, idles: 0, idleMs: 0, jit: 0, jitBytes: 0, jitLive: 0 };
    this.dec = new TextDecoder(); this.enc = new TextEncoder();
    const ch = this.chan = new MessageChannel();
    this.yields = []; this.nested = 0;
    ch.port1.onmessage = () => { const y = this.yields; this.yields = []; for (const f of y) f(); };
    if (ch.port1.unref) ch.port1.unref();
  }

  dv16(p) { return this.u8[p] | this.u8[p + 1] << 8; }
  str(p, n) { p >>>= 0; return this.dec.decode(this.u8.subarray(p, p + n)); }

  // ---- interrupts ---------------------------------------------------------
  irq(n) {
    this.u32[this.pendingPtr >>> 2] |= 1 << n;
    const w = this.wake;
    if (w) { this.wake = null; clearTimeout(this.timer); w(); }
  }

  // ---- rings in guest memory ----------------------------------------------
  // The kernel owns the tail, we own the head.  Data that does not fit waits
  // here and is retried shortly after.
  diskStored() { if (this.x && !this.halted) this.irq(IRQ.DISK); }
  // r: true, false, or a promise -> 0: done, 1: failed, 2: host_disk_done() gives the answer after an interrupt
  diskAsked(id, r) {
    if (r === true) return 0; if (!r) return 1;
    const answer = ok => { this.diskAnswers.push(id * 2 + !ok); this.diskStored(); };
    r.then(answer, e => { this.o.log && this.o.log('disk: ' + e.message); answer(false); }); return 2;
  }
  consoleInput(port, bytes) {
    const q = this.conq[port] || (this.conq[port] = []);
    if (bytes.length) q.push(bytes);
    this.pumpConsole(port);
  }
  pumpConsole(port) {
    const q = this.conq[port];
    if (!q || !q.length || !this.x || this.halted) return;
    const r = this.x.wasm_console_ring(port) >>> 2, u32 = this.u32;
    let head = u32[r], n = 0, room = 4096 - ((head - u32[r + 1]) >>> 0);
    while (q.length && room) {
      const at = (head >>> 0) % 4096, b = q[0], part = Math.min(b.length, room, 4096 - at);
      this.u8.set(b.subarray(0, part), (r + 7) * 4 + at); head += part; room -= part; n += part;
      if (part === b.length) q.shift(); else q[0] = b.subarray(part);
    }
    u32[r] = head;
    if (n) this.irq(IRQ.CONSOLE);
    // the rest when the machine has read that (host_idle), or a little later
    if (q.length) { this.feeding.add(port); setTimeout(() => this.pumpConsole(port), 4); } else this.feeding.delete(port);
  }
  // The page has drawn n bytes of the output.  A program that writes waits when it is too far ahead (drivers/console.c)
  consoleRead(port, n) {
    const r = this.x && !this.halted && this.x.wasm_console_ring(port) >>> 2;
    if (!r) return;
    const u32 = this.u32, ahead = (u32[r + 5] - u32[r + 6]) >>> 0, now = Math.max(0, ahead - n);
    u32[r + 6] = u32[r + 5] - now;
    if (n === Infinity || this.full.has(port) && now <= 65536) { this.full.delete(port); this.irq(IRQ.CONSOLE); }
  }
  consoleOutput(port, b) {
    const r = this.x && this.x.wasm_console_ring(port) >>> 2;
    if (r && ((this.u32[r + 5] - this.u32[r + 6]) >>> 0) > 250000) this.full.add(port);
    this.o.console(port, b);
    if (!this.o.flow) this.consoleRead(port, b.length);        // whoever uses this machine draws at once
  }
  resize(port, cols, rows) {
    this.sizes[port] = [cols, rows];
    if (!this.x || this.halted) return;
    const r = this.consoleRings[port] ||= this.x.wasm_console_ring(port) >>> 2;
    this.u32[r + 2] = cols; this.u32[r + 3] = rows; this.u32[r + 4] = 1;
    this.irq(IRQ.CONSOLE);
  }
  // A frame for the machine; raw: from a real network, so nobody has looked at the checksums.  false: no room now.  The layout is
  // at the top of arch/wasm/drivers/net.c.
  netInput(frame, raw) {
    const r = this.x && !this.halted && this.x.wasm_net_ring() >>> 2, u32 = this.u32, R = 1048576, n = 4 + (frame.length + 3 & ~3);
    if (!r || !u32[r + 2]) return !!r;    // the interface is down: lost, as it would be on a wire
    let head = u32[r]; const at = head % R, skip = at + n > R ? R - at : 0;
    if (((head - u32[r + 1]) >>> 0) + skip + n > R) return false;
    if (skip) { u32[r + 4 + (at >>> 2)] = 0xffffffff; head += skip; }
    const o = r + 4 + (head % R >>> 2); u32[o] = frame.length; this.u8.set(frame, o * 4 + 4); u32[r + 3] = raw ? 1 : 0; u32[r] = head + n;
    this.irq(IRQ.NET);
    return true;
  }
  input(dev, events) {                 // events: [type, code, value]...; EV_SYN is added
    if (!this.x || this.halted) return;
    const r = this.inputRing ||= this.x.wasm_input_ring() >>> 2, u32 = this.u32;
    let head = u32[r];
    // Reserve a complete packet, including SYN_REPORT, before publishing the head.
    if (((head - u32[r + 1]) >>> 0) + events.length + 1 > 512) return;
    for (let i = 0; i <= events.length; i++) {
      const ev = events[i], e = r + 2 + (head++ & 511) * 3;
      u32[e] = dev | (ev ? ev[0] << 16 : 0);
      u32[e + 1] = ev ? ev[1] : 0; u32[e + 2] = ev ? ev[2] : 0;
    }
    u32[r] = head;
    this.irq(IRQ.INPUT);
  }
  // The kernel allocates the rings once. A zero pointer means the driver is still starting.
  ctlRing(channel) { return this.x && !this.halted && (this.ctlRings[channel] ||= this.x.wasm_ctl_ring(channel) >>> 0); }
  ctlUnread(channel) { const r = this.ctlRing(channel) >>> 2; return r ? this.u32[r] !== this.u32[r + 1] : false; }
  // Message for whoever reads /dev/hostctl, hostwin or hostfiles; false: no room, try later.
  ctlInput(msg, channel = 0) {
    const r = this.ctlRing(channel);
    if (!r) return false;
    const i = r >>> 2, R = 131072, head = this.u32[i];
    if (!this.u32[i + 2]) return false;
    if (msg.length > 65536) { console.warn(`A message of ${msg.length} bytes is too long for the machine`); return true; }     // nobody there reads that much: it would block the others
    if (R - ((head - this.u32[i + 1]) >>> 0) < msg.length + 8) { this.u32[i + 3] = 1; return false; }        // it tells when there is room: a message without a byte
    const b = r + 16;
    this.u32[(b + head % R) >>> 2] = msg.length;
    const off = (head + 4) % R;
    if (off + msg.length <= R) this.u8.set(msg, b + off);
    else {
      this.u8.set(msg.subarray(0, R - off), b + off);
      this.u8.set(msg.subarray(R - off), b);
    }
    this.u32[i] = head + 4 + ((msg.length + 3) & ~3);
    this.irq(IRQ.CTL);
    return true;
  }

  // ---- imports ------------------------------------------------------------
  // Addresses arrive as signed numbers: from 2 GB on they need >>> 0.
  imports() {
    const m = this, S = WebAssembly.Suspending;
    const env = {
      memory: m.memory,
      host_switch: new S((prev, next) => {
        m.stats.switches++;
        const p = new Promise(r => m.waiting.set(prev, r));
        const r = m.waiting.get(next);
        if (r) { m.waiting.delete(next); r(); }
        else queueMicrotask(m.startTask);
        return p;
      }),
      host_idle: new S(ms => {
        if (m.halted) return new Promise(() => {});
        if (m.o.pause) m.o.pause();
        for (const port of m.feeding) m.pumpConsole(port);
        if (m.o.net) m.o.net.flush();
        if (ms <= 0) return new Promise(r => { m.yields.push(r); m.chan.port2.postMessage(0); });
        m.stats.idles++;
        if (m.u32[m.pendingPtr >>> 2]) return;
        const since = m.idleSince = performance.now();
        return new Promise(done => {
          const r = () => { m.stats.idleMs += performance.now() - since; done(); };
          m.wake = r;
          // Browsers stretch a timer that a timer has set to 4 ms: every third goes on from a message.
          m.timer = setTimeout(() => { if (m.wake !== r) return; m.wake = null; if (++m.nested % 3) r(); else { m.yields.push(r); m.chan.port2.postMessage(0); } }, Math.min(ms, 0x7fffffff));
        });
      }),
      host_task_free: t => { m.waiting.delete(t); },
      host_now_ms: () => performance.now() + m.past,
      host_wall_ms: () => Date.now(),
      host_console_write: (port, p, n) => { p >>>= 0; m.consoleOutput(port, m.u8.slice(p, p + n)); },
      host_random: (p, n) => { p >>>= 0; crypto.getRandomValues(m.u8.subarray(p, p + n)); },
      host_save: new S((map, pages, why, n) => m.o.save && m.o.save(map ? m.image(map >>> 0, pages) : null, map ? '' : m.str(why, n))),
      host_halt: why => { m.halted = true; m.o.halt && m.o.halt(why); },
      host_panic: (p, n) => { m.halted = true; m.o.panic && m.o.panic(m.str(p, n)); },
      host_backtrace: (p, n) => {
        const s = new Error().stack.split('\n').filter(l => l.includes('wasm')).map(l => l.trim().replace(/^at /, '').replace(/ \(wasm.*/, '')).slice(1, 40).join('\n');
        const b = m.enc.encode(s).subarray(0, n); m.u8.set(b, p >>> 0); return b.length;
      },
      host_disk_sectors: d => m.disks[d] ? m.disks[d].size / 512 : 0,
      host_disk_flags: d => m.disks[d] && m.disks[d].readonly ? 1 : 0,
      host_disk_rw: (d, wr, sector, p, n, id) => { p >>>= 0; return m.diskAsked(id, m.disks[d].rw(!!wr, sector * 512, m.u8.subarray(p, p + n))); },
      host_disk_done: () => m.diskAnswers.shift() || 0,
      host_disk_flush: d => m.disks[d].flush ? m.disks[d].flush() : 0,
      host_disk_flushed: d => m.disks[d].stored || 0,
      host_disk_discard: (d, sector, n, id) => m.diskAsked(id, m.disks[d].discard ? m.disks[d].discard(sector * 512, n * 512) : true),
      host_net_tx: (p, n) => { p >>>= 0; m.o.net && m.o.net.fromGuest(m.u8.slice(p, p + n)); },
      host_ctl: (channel, p, n) => { p >>>= 0; m.o.ctl && m.o.ctl(m.u8.slice(p, p + n), channel); },
      host_win_size: (id, w, h) => { m.o.win && m.o.win.size(id, w, h); },
      host_win_put: (id, x, y, w, h, p) => { m.o.win && m.o.win.put(id, x, y, w, h, new Uint8ClampedArray(m.memory.buffer, p >>> 0, w * h * 4)); },
      host_win_res: (id, res, opaque) => { m.o.win && m.o.win.res(id, res, !!opaque); },
      host_unpack_open: (p, n) => m.o.unpack ? m.o.unpack.open(m.str(p, n)) : -1,
      host_unpack_read: (id, p, n) => { p >>>= 0; return m.o.unpack ? m.o.unpack.read(id, m.u8.subarray(p, p + n)) : -2; },
      host_unpack_packed: id => m.o.unpack ? m.o.unpack.packed(id) : 0,
      host_unpack_sha256: (id, p) => { const h = m.o.unpack && m.o.unpack.sha(id); if (h) m.u8.set(h, p >>> 0); return h ? 1 : 0; },
      host_unpack_close: id => { if (m.o.unpack) m.o.unpack.close(id); },
      host_folder_open: (p, n) => m.o.folders ? m.o.folders.open(m.str(p, n)) : 0,
      host_folder_close: id => { if (m.o.folders) m.o.folders.close(id); },
      host_folder_ask: p => m.o.folders ? m.o.folders.ask(p) : -107,
      host_folder_next: p => m.o.folders ? m.o.folders.next(p) : 0,
      host_folder_take: p => m.o.folders.take(p),
      host_folder_forget: (id, node, n) => { if (m.o.folders) m.o.folders.forget(id, node, n); },
      host_simd: () => m.o.simd === false ? 0 : simd(),
      host_gpu_capsets: () => m.gpu ? m.gpu.capsets() : 0,
      host_gpu_queue: (q, size, desc, avail, used) => { m.gpu && m.gpu.queue(q >>> 0, size, desc >>> 0, avail >>> 0, used >>> 0); },
      host_gpu_notify: q => { m.gpu && m.gpu.notify(q); },
      host_fb_setup: (base, w, h, stride) => { m.o.fb && m.o.fb(base >>> 0, w, h, stride); },
      host_snd_open: (id, rate, ch, format, len) => { m.sound.open(id, rate, ch, format, len); },
      host_snd_run: (id, on) => { m.sound.run(id, !!on); },
      host_snd_stop: (id, cut) => { m.sound.stop(id, !!cut); },
      host_snd_write: (id, at, p, n) => { m.sound.write(id, at, m.u8.subarray(p >>> 0), n); },
      host_snd_pos: (id, most) => m.sound.pos(id, most),
      host_snd_delay: id => m.sound.delay(id),
      host_snd_vol: (id, l, r) => { m.sound.vol(id, l / 65536, r / 65536); },
      host_snd_master: v => m.sound.master(v === -1 ? null : v),
      host_jit_compile: (p, n) => m.jitCompile(p, n),
      host_jit_retire: s => { m.table.set(s, m.x.x86_retired); m.stats.jitLive--; },
      host_jit_free: s => { m.table.set(s, null); m.jitFree.push(s); },
    };
    return { env };
  }

  // Translated x86 code: one tiny module per region, sharing memory and table.
  jitCompile(p, n) {
    p >>>= 0;
    try {
      const mod = new WebAssembly.Module(this.u8.subarray(p, p + n));
      const inst = new WebAssembly.Instance(mod, this.jitImports);
      let slot = this.jitFree.pop();
      if (slot === undefined) {
        // Reserve consecutive slots without allocating an array of unused indexes.
        if (this.jitNext === this.jitEnd) {
          this.jitNext = this.table.grow(64);
          this.jitEnd = this.jitNext + 64;
        }
        slot = this.jitNext++;
      }
      this.table.set(slot, inst.exports.f);
      this.stats.jit++; this.stats.jitBytes += n; this.stats.jitLive++;
      return slot;
    } catch (e) {
      this.o.log && this.o.log('jit: ' + e.message);
      if (this.o.jitError) this.o.jitError(this.u8.slice(p, p + n), e);
      return 0;
    }
  }

  // ---- a machine that is saved ----------------------------------------------
  // -> { state, data }: numbers for JSON, and a generator of the bytes that make up memory.  To be used while host_save() waits.
  image(map, pages) {
    const { u8, u32 } = this, runs = []; let n = 0;
    // A set bit marks a free or held-back page. Walk the clear bits in
    // address order, skipping entire 128 KiB spans on an automatic 4 GiB boot.
    const free = new Uint32Array(u8.buffer, map, Math.ceil(pages / 32));
    let last = -2;
    for (let word = 0; word < free.length; word++) {
      for (let live = ~free[word]; live; live &= live - 1) {
        const p = word * 32 + 31 - Math.clz32(live & -live);
        if (p >= pages) break;
        let i = p * 1024;
        const end = i + 1024;
        if (!u32[i]) {
          while (i < end && !(u32[i] | u32[i+1] | u32[i+2] | u32[i+3])) i += 4;
          if (i === end) continue;
        }
        if (p === last + 1) runs[runs.length - 1]++;
        else runs.push(p, 1);
        last = p; n++;
      }
    }
    const state = { bytes: this.bytes, now: performance.now() + this.past, table: this.table.length, sizes: this.sizes, runs, used: n * 4096 };
    return { state, *data() { for (let i = 0; i < runs.length; i += 2) for (let a = runs[i] * 4096, e = a + runs[i + 1] * 4096; a < e; a += 1 << 20) yield u8.slice(a, Math.min(e, a + (1 << 20))); } };
  }
  // the other way: state as above, data an async iterable of byte arrays
  async load(module, state, data) {
    await this.link(module); const { u8 } = this, { runs } = state; u8.fill(0, 0, Math.min(this.bytes, 64 << 20)); let r = 0, a = runs[0] * 4096, e = a + runs[1] * 4096;
    for await (const b of data) for (let i = 0; i < b.length;) {
      if (a === e) { r += 2; if (r >= runs.length) throw new Error('there is more in it than there should be'); a = runs[r] * 4096; e = a + runs[r + 1] * 4096; }
      const n = Math.min(b.length - i, e - a); u8.set(b.subarray(i, i + n), a); a += n; i += n;
    }
    if (a !== e || r + 2 !== runs.length) throw new Error('it ends too early');
    if (state.table > this.table.length) this.table.grow(state.table - this.table.length); this.sizes = state.sizes;
  }
  resume(state) { this.past = state.now - performance.now(); WebAssembly.promising(this.x.wasm_resume)().catch(this.fail); }

  async boot(module, cmdline, initrd) {
    const start = this.o.startMB && this.o.startMB * 1048576 < this.bytes ? this.o.startMB * 1048576 : 0; if (start) cmdline += ` memstart=${this.o.startMB}M`;       // the kernel holds the rest back
    await this.link(module); const x = this.x, bi = x.wasm_boot_info(), u32 = this.u32;
    // The boot ABI counts bytes in a u32. Leave the last 4 KiB page out at 4 GiB so the count never wraps to zero.
    u32[bi >> 2] = Math.min(this.bytes, 0xfffff000);
    if (initrd) {
      const at = Math.floor(((start || this.bytes) - initrd.length - 4096) / 4096) * 4096;
      this.u8.set(initrd, at);
      u32[(bi >> 2) + 1] = at; u32[(bi >> 2) + 2] = initrd.length;
    }
    this.u8.set(this.enc.encode(cmdline.slice(0, 2000) + '\0'), bi + 12);
    this.sizes.forEach((s, port) => this.resize(port, s[0], s[1]));
    this.conq.forEach((q, port) => this.pumpConsole(port));
    WebAssembly.promising(x.wasm_boot)().catch(this.fail);
  }
  async link(module) {
    const inst = await WebAssembly.instantiate(module, this.imports());
    const x = this.x = inst.exports || inst.instance.exports;
    this.table = x.table;
    this.jitImports = { e: { m: this.memory, t: this.table } };
    for (const k in x) if (k.startsWith('x86_jh_')) this.jitImports.e[k.slice(7)] = x[k];
    this.pendingPtr = x.wasm_irq_pending_ptr();
    const fail = this.fail = e => { this.halted = true; (this.o.crash || console.error)(e); };
    const start = WebAssembly.promising(x.wasm_task_start);
    this.startTask = () => { start().catch(fail); };
  }
}

if (typeof module !== 'undefined') module.exports = { Machine, simd, IRQ };
