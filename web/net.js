// The network behind eth0: a small TCP/IP endpoint in JavaScript.
//
// A page cannot open sockets, but it can fetch().  So this side answers ARP,
// DHCP, DNS and ping itself, accepts every TCP connection the guest makes to
// port 80 or 443, reads the HTTP request out of it (ending TLS with a
// certificate made up on the spot) and lets the browser fetch the URL.
// Servers have to allow that (CORS): PyPI, npm, GitHub raw and jsDelivr do.
// With a relay that speaks Wisp (TCP and UDP streams over a WebSocket) every other
// connection goes through that, untouched: TLS then reaches from the program to the site.
// While that relay cannot be reached, or refuses a site, web sites are fetched by the browser as if there were none.
// With a relay for Ethernet frames all of this is bypassed.
'use strict';

const GW = 0x0a000202, DNSIP = 0x0a000203, GUEST = 0x0a00020f, MASK = 0xffffff00;
const GWMAC = [0x02, 0x76, 0x65, 0x73, 0x70, 0xfe];
const enc8 = s => new TextEncoder().encode(s), dec8 = b => new TextDecoder().decode(b);
const cat = (...a) => { let n = 0; for (const x of a) n += x.length; const r = new Uint8Array(n); n = 0; for (const x of a) { r.set(x, n); n += x.length; } return r; };
const ipStr = ip => [ip >>> 24, ip >> 16 & 255, ip >> 8 & 255, ip & 255].join('.');
const NONE = new Uint8Array(0), MOST = 65535 - 40, WINDOW = 1 << 20, RTO = 400, clock = () => performance.now(), soon = ms => new Promise(r => setTimeout(r, ms));

// Our end of a TCP connection.  Whoever has it sets
//   ondata(bytes)   what the program sends; hold(n) and took(n) say that it is not worked off yet, and the program has to wait
//   onend()         the program has nothing more to say.  It may still listen
//   onclose()       the connection has gone, and it was not our doing
class Conn {
  constructor(st, key, lip, lport, rport) {
    const seq = (Math.random() * 2 ** 32) >>> 0;
    Object.assign(this, { st, key, lip, lport, rport, state: 'new', snd: seq, una: seq, rcv: 0, edge: 0, held: 0, win: 65535, scale: 0, mss: 1460, q: [], qlen: 0, tank: st, inflight: [], dup: 0, lost: -1, fin: false, finSent: false, gotFin: false, timer: 0, heard: 0, wait: RTO, tries: 0, ondata: null, onend: null, onclose: null, onopen: null, ondrain: null });
  }
  send(flags, data = NONE, seq = this.snd, opts) { this.st.tcpOut(this, flags, data, seq, opts); }
  write(b) { if (this.state === 'closed' || !b.length) return; this.q.push(b); this.qlen += b.length; this.tank.queued += b.length; this.pump(); }
  // resolves once little enough is waiting, so that big downloads do not pile up
  drained() { return this.qlen < 524288 || this.state === 'closed' ? Promise.resolve() : new Promise(r => { this.ondrain = r; }); }
  end() { if (!this.fin) { this.fin = true; this.pump(); } }
  reset() { if (this.state !== 'closed') { this.send(0x14); this.drop(); } }
  drop() { this.state = 'closed'; this.st.conns.delete(this.key); clearTimeout(this.timer); clearTimeout(this.alive); this.tank.queued -= this.qlen; this.qlen = 0; this.q = []; this.inflight = []; if (this.ondrain) { this.ondrain(); this.ondrain = null; } }
  gone() { const f = this.onclose; this.drop(); this.onclose = this.onend = null; f && f(); }
  // what waits is counted by the relay's connection that brings it, see Wisp
  into(tank) { this.tank.queued -= this.qlen; this.tank = tank; tank.queued += this.qlen; }
  hold(n) { this.held += n; }
  took(n) { this.held -= n; if (this.state !== 'closed' && !this.gotFin && ((this.rcv + WINDOW - this.held - this.edge) | 0) >= WINDOW / 4) this.send(16); }
  pump() {
    if (this.state !== 'open') return;
    while (this.qlen && !this.st.congested()) {
      const n = Math.min(this.st.o.big ? MOST : this.mss, this.qlen, this.win - ((this.snd - this.una) >>> 0));
      if (n <= 0) break;
      const f = this.st.tcpFrame(this, 0x18, n, this.snd);
      for (let at = 54; at < f.length;) {                     // small writes go together, large ones in parts
        const b = this.q[0], k = Math.min(f.length - at, b.length);
        if (k === b.length) f.set(this.q.shift(), at); else { f.set(b.subarray(0, k), at); this.q[0] = b.subarray(k); }
        at += k;
      }
      this.qlen -= n; this.tank.queued -= n; this.inflight.push([this.snd, n, f]); this.snd = (this.snd + n) >>> 0;
      this.st.toGuest(f);
    }
    if (this.fin && !this.qlen && !this.finSent) { this.finSent = true; this.send(0x11); this.snd = (this.snd + 1) >>> 0; if (this.gotFin) clearTimeout(this.alive); }
    if (this.ondrain && this.qlen < 262144) { const f = this.ondrain; this.ondrain = null; f(); }
    this.arm();
  }
  // The machine may have dropped something, for lack of memory: what it does not confirm is sent again.  One timer looks after it now and then.
  arm() { if (!this.timer && this.state !== 'closed' && (this.una !== this.snd || this.qlen)) { this.heard ||= clock(); this.timer = setTimeout(() => this.late(), this.wait); } }
  late() {
    this.timer = 0; if (this.una === this.snd && !this.qlen) { this.heard = 0; return; }
    const left = this.heard + this.wait - clock();
    if (left > 5) { this.timer = setTimeout(() => this.late(), left); return; }
    if (!this.st.out.length) {                                 // otherwise the machine is what is slow, and has not even got it
      if (++this.tries > 12) { this.reset(); this.gone(); return; }
      this.again(); this.wait = Math.min(this.wait * 2, 8000);
    }
    this.heard = clock(); this.arm();
  }
  again() {
    const f = this.inflight[0];
    if (this.state === 'syn' || this.state === 'connect') this.send(this.state === 'syn' ? 0x12 : 2, NONE, this.una, SYNOPT);
    else if (f) this.st.toGuest(this.st.renew(this, f[2]));
    else if (this.una !== this.snd) this.send(0x11, NONE, this.una);
    else this.send(16, NONE, (this.snd - 1) >>> 0);            // its window is closed: ask whether that is still so
  }
  segment(seq, ack, flags, win, data) {
    if (flags & 4) { this.gone(); return; }
    if (flags & 2) { if (this.state === 'open') this.send(16); return; }
    const same = win << this.scale === this.win; this.win = win << this.scale;
    if (flags & 16) {
      const n = (ack - this.una) >>> 0;
      if (n && n <= ((this.snd - this.una) >>> 0)) {
        this.una = ack; this.dup = 0; this.heard = clock(); this.tries = 0; this.wait = RTO;
        while (this.inflight.length && ((ack - this.inflight[0][0]) | 0) >= this.inflight[0][1]) this.inflight.shift();
        if (this.lost >= 0) { if (((ack - this.lost) | 0) >= 0) this.lost = -1; else if (this.inflight.length) this.again(); }      // the next one that is missing
      } else if (!n && same && !data.length && !(flags & 1) && this.inflight.length && this.lost < 0 && ++this.dup === 3) { this.dup = 0; this.lost = this.snd; this.again(); }
      if (this.state === 'syn') { this.state = 'open'; this.onopen && this.onopen(this); }
    }
    const off = (this.rcv - seq) | 0, len = data.length, fin = flags & 1 && !this.gotFin;
    if (len || fin) {
      if (off >= 0 && off < len) { data = data.subarray(off); this.rcv = (this.rcv + data.length) >>> 0; } else data = NONE;
      const end = fin && ((seq + len) >>> 0) === this.rcv; if (end) { this.rcv = (this.rcv + 1) >>> 0; this.gotFin = true; }
      if (data.length && this.ondata) this.ondata(data);
      if (this.state !== 'closed') this.send(16);              // after ondata: it says how much room there is now
      if (end) { if (this.state !== 'closed' && !this.finSent) this.listens(2600); if (this.onend) this.onend(); }
    } else if (((seq - this.rcv) | 0) < 0) this.send(16);      // a probe
    if (this.state !== 'closed') this.pump();
    if (this.gotFin && this.finSent && this.una === this.snd) this.drop();
  }
  // Has the program only finished its question, or has it left?  The kernel forgets a connection two seconds after the program
  // has closed it (etc/vesper/boot), and then answers anything about it with a reset.
  listens(ms) { this.alive = setTimeout(() => { this.send(16, NONE, (this.snd - 1) >>> 0); this.listens(6000); }, ms); }
}
const SYNOPT = [2, 4, 5, 0xb4, 1, 3, 3, 5];                    // segments of 1460, a window in units of 32

// Sites that let every page read them, and from which much is loaded: the browser gets it itself, a relay is spared
const DIRECT = /^(pypi\.org|files\.pythonhosted\.org|registry\.npmjs\.org|cache\.nixos\.org|raw\.githubusercontent\.com|cdn\.jsdelivr\.net|unpkg\.com|(piston-(meta|data)|launcher(meta)?)\.mojang\.com)$/;

// One WebSocket, of whichever kind the browser has.  on: got(bytes), lost(why) once, ready(): what was sent has left; full() says when to stop reading
function dial(url, on) {
  let waiting = 0, over = false, poll = 0;
  const lost = why => { if (!over) { over = true; clearInterval(poll); on.lost(why); } }, said = (code, reason) => reason ? `it said: ${String(reason).slice(0, 200)}` : code === 1013 || code === 1008 ? 'the relay takes nobody more at the moment' : '';
  if (typeof WebSocketStream !== 'undefined') {                // this kind can wait when the machine is slower than the network
    const ws = new WebSocketStream(url); let w;
    ws.closed.then(i => lost(said(i.closeCode, i.reason)), () => lost(''));
    ws.opened.then(async ({ readable, writable }) => {
      w = writable.getWriter(); const r = readable.getReader(); if (over) { ws.close(); return; }
      for (;;) { const { value, done } = await r.read(); if (done) break; if (typeof value !== 'string') on.got(new Uint8Array(value)); while (!over && on.full()) await soon(4); }
    }).catch(() => lost(''));
    return { waiting: () => waiting, close() { over = true; try { ws.close(); } catch { /* it is not open yet */ } }, send(b) { waiting += b.length; w.write(b).then(() => { waiting -= b.length; on.ready(); }, () => {}); } };
  }
  const ws = new WebSocket(url); ws.binaryType = 'arraybuffer';
  ws.onmessage = e => { if (!over && typeof e.data !== 'string') on.got(new Uint8Array(e.data)); }; ws.onclose = e => lost(said(e && e.code, e && e.reason)); ws.onerror = () => {};
  return { waiting: () => ws.bufferedAmount || 0, close() { over = true; clearInterval(poll); ws.close(); }, send(b) {
    if (ws.readyState !== 1) return; ws.send(b);
    if (!poll && ws.bufferedAmount > FULL) poll = setInterval(() => { if (ws.bufferedAmount < FULL / 2) { clearInterval(poll); poll = 0; on.ready(); } }, 10);
  } };
}
const FULL = 1 << 20, HEAP = 8 << 20;

// https://github.com/MercuryWorkshop/wisp-protocol, version 1.
// It is one connection as a rule.  Wisp cannot hold back a single stream, so when a program takes its data more slowly than the
// network brings it, that connection has to stop, with everything else on it; then others are opened for what comes next.
class Wisp {
  constructor(url, { log = () => {}, state = () => {} }) { Object.assign(this, { url: url.replace(/\/*$/, '/'), log, state, streams: new Map(), next: 1, links: [], waiters: new Set(), fails: 0, why: '', delay: 0, due: 0, tick: setInterval(() => this.look(), 2000) }); if (this.tick.unref) this.tick.unref(); this.connect(); }
  stop() {
    this.stopped = true; clearTimeout(this.timer); clearInterval(this.tick);
    for (const l of this.links) { clearTimeout(l.slow); l.ws && l.ws.close(); } this.links = [];
    for (const s of [...this.streams.values()]) s.over(3); this.told(false);
  }
  get up() { return this.links.some(l => l.up); }
  told(up) { for (const w of [...this.waiters]) w(up); }
  // true once there is a connection; false when none comes in time, or, for the impatient, when an attempt fails
  ready(ms, patient) {
    if (this.up) return Promise.resolve(true); this.hurry(); if (this.stopped || !patient && this.fails) return Promise.resolve(false);
    return new Promise(ok => { const w = up => { if (!up && patient && !this.stopped && clock() < end) return; clearTimeout(t); this.waiters.delete(w); ok(up); }, end = clock() + ms - 5, t = setTimeout(() => w(false), ms); this.waiters.add(w); });
  }
  hurry(now) {                         // somebody wants it: do not wait so long for the next attempt
    const at = now ? 0 : this.tried + 3000; if (!this.timer || at >= this.due) return;
    clearTimeout(this.timer); this.due = at; this.timer = setTimeout(() => this.connect(), Math.max(0, at - clock()));
  }
  // the network of this computer has changed, or is back: what there was may be dead without anybody having said so
  shaken() { this.hurry(true); for (const l of this.links) if (l.up) this.ping(l); }

  connect(extra) {
    clearTimeout(this.timer); this.timer = 0; this.tried = clock(); if (this.stopped || !extra && this.links.length) return;
    const l = { up: false, room: 0, queued: 0, streams: 0, heard: 0, asked: 0, doubt: 0, jam: 0, idle: 0, born: clock() }; this.links.push(l);
    l.lost = why => {
      const at = this.links.indexOf(l); if (at < 0) return; this.links.splice(at, 1); clearTimeout(l.slow); l.ws && l.ws.close();
      for (const s of [...this.streams.values()]) if (s.link === l) s.over(3);
      if (this.stopped || this.links.length) return;
      this.why = globalThis.navigator && navigator.onLine === false ? 'this computer is offline' : why || (l.up ? 'the connection was lost' : 'there is no answer, or it was refused');
      if (l.up && clock() - l.born > 5000) this.fails = 0; else this.fails++;
      this.delay = this.fails ? Math.min(30000, 1000 * 2 ** (this.fails - 1)) * (0.8 + Math.random() * 0.4) : 50; this.log(`relay: ${this.why}`);
      this.due = clock() + this.delay; this.timer = setTimeout(() => this.connect(), this.delay); this.state(false, this.why, this.delay); if (this.fails) this.told(false);
    };
    l.slow = setTimeout(() => l.lost('it did not answer within ten seconds'), 10000);
    try {
      l.ws = dial(this.url, { got: b => { if (!this.stopped) this.got(l, b); }, lost: l.lost, ready: () => { for (const s of this.streams.values()) if (s.link === l) s.pump(); },
        full: () => { if (l.queued <= HEAP * 2) { l.full = 0; return false; } l.full ||= clock(); l.jam = clock(); if (l.jam - l.full > 250) this.spare(); return true; } });
    } catch (e) { queueMicrotask(() => l.lost(/insecure|mixed/i.test(e.message) ? 'a page from https:// can only use relays with wss://' : e.message)); }
  }
  spare() { if (this.links.length < 4 && !this.links.some(l => !l.up || !this.jammed(l))) this.connect(true); }
  jammed(l) { return l.queued > HEAP || l.jam && clock() - l.jam < 3000; }
  // Every two seconds: a connection on which something was asked and nothing came may be slow, or dead, which nobody says when a
  // computer changes its network.  A name that does not exist is something that every relay answers.
  look() {
    const now = clock();
    for (const l of [...this.links]) {
      if (!l.up) continue; if (l.streams) l.idle = 0; else l.idle ||= now;
      if (l.doubt) { if (now - l.doubt > 5000) l.lost('it did not answer any more'); } else if (l.asked && now - l.asked > 4000 && !l.full) this.ping(l);
      else if (l.idle && now - l.idle > 20000 && this.links.some(x => x !== l && x.up)) { this.links.splice(this.links.indexOf(l), 1); l.ws.close(); }
    }
  }
  ping(l) { l.doubt = clock(); const id = this.id(); this.packet(l, 1, id, [1, 9, 0], enc8('ping.invalid')); }
  id() { const id = this.next; this.next = id % 0xffffffff + 1; return id; }
  packet(l, type, id, ...b) { l.ws.send(cat([type, id & 255, id >> 8 & 255, id >> 16 & 255, id >>> 24], ...b)); }
  got(l, m) {
    if (m.length < 5) return; const v = new DataView(m.buffer, m.byteOffset, m.length), id = v.getUint32(1, true), b = m.subarray(5);
    l.heard = clock(); l.asked = l.doubt = 0;
    if (m[0] === 3 && !id && !l.up) {                          // the greeting
      clearTimeout(l.slow); l.up = true; l.room = b.length >= 4 ? v.getUint32(5, true) : 1; this.delay = 0;
      if (this.links.filter(x => x.up).length === 1) { this.log('relay: connected'); this.state(true, '', 0); this.told(true); }
      for (const s of [...this.streams.values()]) if (!s.link) s.begin();
      return;
    }
    const s = this.streams.get(id); if (!s || s.link !== l) return;
    if (m[0] === 2) s.ondata(b); else if (m[0] === 3 && b.length >= 4) { s.room = v.getUint32(5, true); s.pump(); } else if (m[0] === 4) s.over(b[0]);
  }
  // kind: 1 for TCP, 2 for UDP.  onclose gets the reason: 2 is an ordinary end.  conn is what the data goes to.
  open(kind, host, port, ondata, onclose, conn) {
    const w = this, id = w.id(), q = []; let done = false, half = 0, deadline = 0;
    const leave = () => { clearTimeout(deadline); if (!w.streams.delete(id)) return false; if (s.link) s.link.streams--; return true; };
    const s = { id, link: null, room: 0, ondata, size: 0, get waiting() { return q.length; },
      begin() {
        const l = w.links.filter(l => l.up).sort((a, b) => w.jammed(a) - w.jammed(b) || a.streams - b.streams)[0]; if (!l) return;
        clearTimeout(deadline); s.link = l; l.streams++; if (conn) conn.into(l); s.room = kind === 1 ? l.room : Infinity; w.packet(l, 1, id, [kind, port & 255, port >> 8], enc8(host)); s.asks(); s.pump();
      },
      asks() { s.link.asked ||= clock(); },
      pump() {
        while (q.length && s.room > 0 && s.link && s.link.ws.waiting() < FULL) {
          const l = []; let n = 0; do { let b = q[0]; if (kind === 1 && b.length > 32768) { q[0] = b.subarray(32768); b = b.subarray(0, 32768); } else q.shift(); l.push(b); n += b.length; } while (kind === 1 && q.length && n + q[0].length <= 32768);
          s.room--; s.size -= n; w.packet(s.link, 2, id, ...l); s.asks(); if (conn && n) conn.took(n);
        }
        if (half === 1 && !q.length && s.link && s.room > 0) { half = 2; s.room--; w.packet(s.link, 2, id); }
        if (done && !q.length) s.close();
      },
      write(b) { if (!w.streams.has(id)) return; q.push(b); s.size += b.length; if (conn) conn.hold(b.length); s.pump(); },
      half() { half ||= 1; s.pump(); },                       // the program has said all.  Version 1 has no word for that: tools/wisp.py takes an empty packet for it, others ignore that
      finish() { done = true; s.pump(); },                    // close it once everything has been sent
      over(why) { if (leave()) onclose(why); },
      close() { const l = s.link; if (leave() && l && w.links.includes(l)) w.packet(l, 4, id, [2]); } };
    w.streams.set(id, s);
    // Streams still waiting for a greeting have a deadline.  One that is about to come is better than a connection that has stopped.
    if (!w.up) { w.hurry(); deadline = setTimeout(() => s.over(0x43), 15000); } else if (w.links.every(l => !l.up || w.jammed(l)) && w.links.some(l => !l.up)) deadline = setTimeout(() => s.begin(), 3000); else s.begin();
    return s;
  }
}

// What comes from the other end, by lines and lengths
class Input {
  constructor(c, early = []) {
    Object.assign(this, { c, q: [], n: 0, over: false, wake: null });
    c.ondata = d => { this.q.push(d); this.n += d.length; c.hold(d.length); this.stir(); }; c.onend = () => { this.over = true; this.stir(); };
    for (const d of early) c.ondata(d);
  }
  stir() { const f = this.wake; if (f) { this.wake = null; f(); } }
  async more() { if (this.over) return false; await new Promise(ok => { this.wake = ok; }); return true; }
  eat(n) { const b = this.q[0]; if (b.length > n) this.q[0] = b.subarray(n); else this.q.shift(); const r = b.length > n ? b.subarray(0, n) : b; this.n -= r.length; this.c.took(r.length); return r; }
  async some(most = Infinity) { while (!this.n) if (!await this.more()) return null; return this.eat(most); }
  async exactly(n) { const l = []; while (n) { const b = await this.some(n); if (!b) throw new Error('it was cut off'); n -= b.length; l.push(b); } return l.length === 1 ? l[0] : cat(...l); }
  async upTo(end, most) {              // end(bytes, from) -> where it ends, or 0
    for (let from = 0; ;) {
      if (this.q.length > 1) this.q = [cat(...this.q)]; const b = this.q[0];
      if (b) { const e = end(b, from); if (e) return dec8(this.eat(e)); from = Math.max(0, b.length - 3); if (b.length > most) throw new Error('its headers are too long'); }
      if (!await this.more()) return null;
    }
  }
  async line() { const l = await this.upTo((b, from) => b.indexOf(10, from) + 1, 65536); if (l === null) throw new Error('it was cut off'); return l.replace(/\r?\n$/, ''); }
  async head() {                       // the first line and the headers of a request or an answer; null: there is none
    while (this.n || await this.more()) { const b = this.q[0]; if (!b || b[0] !== 13 && b[0] !== 10) break; this.eat(1); }
    const t = await this.upTo((b, from) => { for (let i = b.indexOf(10, from); i >= 0; i = b.indexOf(10, i + 1)) { if (b[i + 1] === 10) return i + 2; if (b[i + 1] === 13 && b[i + 2] === 10) return i + 3; } return 0; }, 262144);
    if (t === null) { if (this.n) throw new Error('it was cut off'); return null; }
    const [line, ...hs] = t.trimEnd().split(/\r?\n/), h = {};
    for (const l of hs) { const k = l.indexOf(':'), n = l.slice(0, k).toLowerCase().trim(), v = l.slice(k + 1).trim(); if (k > 0) h[n] = n in h ? h[n] + (n === 'cookie' ? '; ' : ', ') + v : v; }
    return { line, h };
  }
  async body(h, each) {                // each(bytes) gets it in pieces.  false: neither a length nor chunks
    const part = async n => { while (n > 0) { const b = await this.some(n); if (!b) throw new Error('it was cut off'); n -= b.length; await each(b); } };
    if (/chunked/i.test(h['transfer-encoding'] || '')) for (;;) {
      const l = await this.line(), n = parseInt(l, 16); if (!(n >= 0)) throw new Error('a wrong chunk');
      if (!n) { while (await this.line()); return true; }       // what may come behind the last one is read and forgotten
      await part(n); await this.line();
    }
    if (h['content-length'] === undefined) return false; const n = +h['content-length']; if (!(n >= 0)) throw new Error('a wrong length'); await part(n); return true;
  }
}

// WebSocket messages in a TCP connection
function wsFrame(op, b, mask) {
  const n = b.length, k = n < 126 ? 2 : n < 65536 ? 4 : 10, r = new Uint8Array(k + (mask ? 4 : 0) + n), v = new DataView(r.buffer); r[0] = 0x80 | op; r[1] = (mask ? 128 : 0) | (k === 2 ? n : k === 4 ? 126 : 127);
  if (k === 4) v.setUint16(2, n); else if (k === 10) v.setBigUint64(2, BigInt(n));
  if (!mask) { r.set(b, k); return r; }
  const m = crypto.getRandomValues(new Uint8Array(4)); r.set(m, k); for (let i = 0; i < n; i++) r[k + 4 + i] = b[i] ^ m[i & 3]; return r;
}
async function* wsRead(input) {        // [kind, bytes], put together; of the control messages each by itself
  let kind = 0, parts = [], size = 0;
  for (;;) {
    const [a, b] = await input.exactly(2), op = a & 15; let n = b & 127; if (n === 126) { const x = await input.exactly(2); n = x[0] << 8 | x[1]; } else if (n === 127) { const x = await input.exactly(8); n = Number(new DataView(x.buffer, x.byteOffset, 8).getBigUint64(0)); }
    if ((size += op & 8 ? 0 : n) > 1 << 28) throw new Error('a message is too long');
    const m = b & 128 ? (await input.exactly(4)).slice() : null; let d = n ? await input.exactly(n) : NONE; if (m) { d = d.slice(); for (let i = 0; i < n; i++) d[i] ^= m[i & 3]; }
    if (op & 8) { yield [op, d]; if (op === 8) return; continue; }
    if (op) kind = op; parts.push(d); if (a & 128) { yield [kind, parts.length === 1 ? d : cat(...parts)]; parts = []; size = 0; }
  }
}
const wsAccept = async key => { const h = new Uint8Array(await crypto.subtle.digest('SHA-1', enc8(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'))); return btoa(String.fromCharCode(...h)); };

const WHY = { 0x41: 'the relay did not understand it', 0x42: 'no such host, or it cannot be reached', 0x43: 'no answer', 0x44: 'refused', 0x47: 'it stopped answering', 0x48: 'the relay does not allow it', 0x49: 'the relay limits it' };
const STATUS = { 200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 206: 'Partial Content', 304: 'Not Modified', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 409: 'Conflict', 410: 'Gone', 416: 'Range Not Satisfiable', 422: 'Unprocessable Content', 429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout' };
// Headers that every site has to accept from a page, and those that mean something to a server, but that it may refuse
const PLAIN = /^(accept|accept-language|range|content-type|authorization)$/, EXTRA = /^(content-(encoding|language|md5)|if-(match|unmodified-since)|git-protocol|prefer|depth|x-.+|.*(token|api-?key|api-version))$/;

class Memo extends Map {               // what is true for a while
  constructor(ms) { super(); this.ms = ms; }
  set(k, v) { return super.set(k, [clock() + this.ms, v]); }
  get(k) { const x = super.get(k); return x && x[0] > clock() ? x[1] : undefined; }
  has(k) { return this.get(k) !== undefined; }
}
class Network {
  // opts: toGuest(frame, raw) -> bool, big: the machine takes long frames, relay, wisp, corsProxy, log, fetch, online(bool, why, ms), blocked(host, port, why): it would take a relay
  constructor(opts) {
    this.o = opts; this.conns = new Map(); this.names = new Map(); this.byName = new Map(); this.nextIp = 0xc6120001;
    this.out = []; this.waits = 0; this.guestMac = [255, 255, 255, 255, 255, 255]; this.id = 1; this.sport = 40000; this.tx = 0; this.rx = 0;
    this.certs = new Map(); if (opts.saved) { const { names, byName, nextIp, guestMac } = opts.saved; Object.assign(this, { names, byName, nextIp, guestMac }); }
    this.queued = 0;                    // sum of TCP send queues that no relay fills
    this.calls = new Map(); this.shy = new Memo(300000); this.simple = new Set(); this.known = new Memo(300000); this.avoid = new Memo(600000); this.dead = new Memo(30000); this.setWisp(opts.wisp);
    if (opts.relay) this.openRelay(opts.relay);
    else this.tls = typeof crypto !== 'undefined' && crypto.subtle ? (opts.saved && opts.saved.ca ? loadCA(opts.saved.ca) : makeCA()).catch(e => { this.log('tls: ' + e.message); return null; }) : Promise.resolve(null);
  }
  log(s) { this.o.log && this.o.log(s); }
  setWisp(url) {
    if (this.o.relay) return;           // Ethernet already handles every frame
    if (this.wisp) { this.wisp.stop(); this.wisp = null; }
    this.avoid.clear(); this.dead.clear();
    if (url) this.wisp = new Wisp(url, { log: s => this.log(s), state: (on, why, ms) => this.o.online && this.o.online(on, why, ms) });
  }
  shaken() { if (this.wisp) this.wisp.shaken(); }                // the computer is online again
  // for a saved machine: its connections end, but the addresses that its programs know stay good
  async save() { const ca = this.tls && await this.tls; return { ca: ca ? await saveCA(ca) : null, names: this.names, byName: this.byName, nextIp: this.nextIp, guestMac: this.guestMac }; }
  caPem() { return this.tls ? this.tls.then(ca => ca && ca.pem) : Promise.resolve(null); }

  openRelay(url) {
    const ws = this.ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.pend = [];
    ws.onopen = () => { for (const f of this.pend) ws.send(f); this.pend = null; this.log('relay connected'); };
    ws.onmessage = e => { if (typeof e.data !== 'string') this.toGuest(new Uint8Array(e.data)); };
    ws.onclose = () => { this.log('relay closed; trying again'); this.pend = []; setTimeout(() => this.openRelay(url), 5000); };
  }

  // ---- frames.  What does not fit into the ring of the machine waits here, until the machine has worked something off: it then
  // sends something, or has nothing to do (see host_idle).  The timer is for the rest.
  congested() { return this.waits > 1 << 20; }
  toGuest(f) {
    this.rx += f.length;
    if (!this.out.length && this.o.toGuest(f, !!this.ws)) return;
    this.out.push(f); this.waits += f.length; this.retry();
  }
  flush() {
    let n = 0; if (!this.out.length) return;
    while (n < this.out.length && this.o.toGuest(this.out[n], !!this.ws)) this.waits -= this.out[n++].length;
    if (n) this.out.splice(0, n);
    if (n && !this.congested()) for (const c of [...this.conns.values()]) if (c.qlen) c.pump();
    this.retry();
  }
  retry() { if (this.out.length && !this.timer) this.timer = setTimeout(() => { this.timer = 0; this.flush(); }, 2); }
  fromGuest(f) {
    this.tx += f.length;
    if (this.ws) { if (this.pend) { if (this.pend.length < 1000) this.pend.push(f); } else if (this.ws.readyState === 1 && this.ws.bufferedAmount < 4 << 20) this.ws.send(f); return; }
    if (f.length < 34) return;
    const v = new DataView(f.buffer, f.byteOffset, f.length), type = v.getUint16(12);
    for (let i = 0; i < 6; i++) this.guestMac[i] = f[6 + i];
    if (type === 0x806 && v.getUint16(20) === 1) {
      const ip = v.getUint32(38);
      if (ip === v.getUint32(28) || ip === GUEST) return;      // probes for its own address
      this.toGuest(cat(f.subarray(6, 12), GWMAC, f.subarray(12, 20), [0, 2], GWMAC, f.subarray(38, 42), f.subarray(22, 32)));
    } else if (type === 0x800 && f[14] >> 4 === 4) {
      const h = (f[14] & 15) * 4, len = v.getUint16(16), src = v.getUint32(26), dst = v.getUint32(30), p = f.subarray(14 + h, 14 + len);
      if (v.getUint16(20) & 0x3fff) return;                    // no fragments
      if (f[23] === 6) this.tcpIn(src, dst, p);
      else if (f[23] === 17) this.udpIn(src, dst, p);
      else if (f[23] === 1 && p[0] === 8) {
        const r = p.slice(); r[0] = 0;
        const c = (r[2] << 8 | r[3]) + 0x800; r[2] = (c >> 8) + (c >> 16) & 255; r[3] = c + (c >> 16);
        const frame = this.ipFrame(1, dst, src, r.length); frame.set(r, 34); this.toGuest(frame);
      }
    }
    this.flush();
  }
  // Reserve the transport payload in the Ethernet frame, so TCP and UDP only copy the data once.
  ipFrame(proto, src, dst, n) {
    const f = new Uint8Array(34 + n), v = new DataView(f.buffer);
    f.set(this.guestMac); f.set(GWMAC, 6); f[12] = 8;
    f[14] = 0x45; v.setUint16(16, 20 + n); v.setUint16(18, this.id++ & 0xffff); f[20] = 0x40; f[22] = 64; f[23] = proto;
    v.setUint32(26, src); v.setUint32(30, dst);
    let s = 0;
    for (let i = 14; i < 34; i += 2) s += v.getUint16(i);
    s = (s & 0xffff) + (s >> 16); v.setUint16(24, ~(s + (s >> 16)) & 0xffff);
    return f;
  }
  udp(src, sport, dst, dport, data) {
    if (data.length > 65507) return;
    const f = this.ipFrame(17, src, dst, 8 + data.length), v = new DataView(f.buffer, 34);
    v.setUint16(0, sport); v.setUint16(2, dport); v.setUint16(4, 8 + data.length); f.set(data, 42);
    this.toGuest(f);
  }

  // ---- DHCP, DNS
  udpIn(src, dst, p) {
    const v = new DataView(p.buffer, p.byteOffset, p.length), sport = v.getUint16(0), dport = v.getUint16(2), d = p.subarray(8, v.getUint16(4));
    if (dport === 67) this.dhcp(d);
    else if (dport === 53) { if (this.wisp && ![1, 12, 28, 65].includes(Network.asks(d))) this.call(src, sport, dst, 53, d.slice(), '1.1.1.1'); else this.dns(d, a => this.udp(dst, 53, src, sport, a)); }
    else if (dport === 123 && d.length >= 48) {
      const r = new Uint8Array(48), w = new DataView(r.buffer), t = Date.now() / 1000 + 2208988800;
      r[0] = 0x24; r[1] = 1; r[2] = 3; r[3] = 0xec; r.set(d.subarray(40, 48), 24);
      for (const o of [16, 32, 40]) { w.setUint32(o, t); w.setUint32(o + 4, (t % 1) * 2 ** 32); }
      this.udp(dst, 123, src, sport, r);
    } else if (this.wisp && dst >>> 28 !== 14 && dst !== 0xffffffff) this.call(src, sport, dst, dport, d.slice());
  }
  call(src, sport, dst, dport, d, to = this.names.get(dst) || ipStr(dst)) {        // UDP through the relay: a stream until nobody has said anything for a minute
    const key = `${sport} ${dst} ${dport}`; let s = this.calls.get(key);
    const end = () => { clearTimeout(s.timer); if (this.calls.get(key) === s) this.calls.delete(key); }, stay = () => { clearTimeout(s.timer); s.timer = setTimeout(() => { end(); s.close(); }, 60000); };
    if (!s) { s = this.wisp.open(2, to, dport, b => { stay(); this.udp(dst, dport, src, sport, b); }, () => end()); this.calls.set(key, s); }
    stay(); s.write(d);
  }
  dhcp(d) {
    let type = 0;
    for (let i = 240; i < d.length && d[i] !== 255; i += d[i] ? d[i + 1] + 2 : 1) if (d[i] === 53) type = d[i + 2];
    if (type !== 1 && type !== 3) return;
    const r = new Uint8Array(300), v = new DataView(r.buffer), ip4 = a => [a >>> 24, a >> 16 & 255, a >> 8 & 255, a & 255];
    r.set(d.subarray(0, 44)); r[0] = 2; v.setUint32(16, GUEST); v.setUint32(20, GW);
    v.setUint32(236, 0x63825363);
    r.set([53, 1, type === 1 ? 2 : 5, 54, 4, ...ip4(GW), 51, 4, 0, 1, 0x51, 0x80, 1, 4, ...ip4(MASK), 3, 4, ...ip4(GW), 6, 4, ...ip4(DNSIP), 12, 6, ...enc8('vesper'), 255], 240);
    this.udp(GW, 67, 0xffffffff, 68, r);
  }
  static asks(d) { let i = 12; while (d[i]) i += d[i] + 1; return d[i + 1] << 8 | d[i + 2]; }
  dns(d, reply) {
    const v = new DataView(d.buffer, d.byteOffset, d.length), labels = [];
    let i = 12;
    while (d[i]) { labels.push(dec8(d.subarray(i + 1, i + 1 + d[i]))); i += d[i] + 1; }
    const type = v.getUint16(i + 1), q = d.slice(12, i + 5), name = labels.join('.').toLowerCase();
    let ans = [], code = 0;
    const rr = (t, data) => cat([0xc0, 12, t >> 8, t, 0, 1, 0, 0, 0x0e, 0x10, data.length >> 8, data.length], data);
    if (type === 1) {
      const ip = this.lookup(name);
      if (ip) ans = [rr(1, [ip >>> 24, ip >> 16 & 255, ip >> 8 & 255, ip & 255])]; else code = 3;
    } else if (type === 12) {
      const a = labels.slice(0, 4).reverse().reduce((x, y) => (x * 256 + +y) >>> 0, 0), n = a === GW ? 'gateway.vesper' : a === GUEST ? 'vesper' : this.names.get(a);
      if (n) ans = [rr(12, cat(...n.split('.').map(l => cat([l.length], enc8(l))), [0]))]; else code = 3;
    } else if (!this.lookup(name)) code = 3;
    reply(cat([d[0], d[1], 0x81, 0x80 | code, 0, 1, 0, ans.length, 0, 0, 0, 0], q, ...ans));
  }
  lookup(name) {
    if (name === 'gateway.vesper' || name === 'host.vesper' || name === 'gateway' || name === 'host') return GW;
    if (name === 'vesper') return GUEST;
    if (!/^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/.test(name) || this.dead.has(name)) return 0;      // dead: the relay has just found no such host
    let ip = this.byName.get(name);
    if (!ip) { ip = this.nextIp++; this.byName.set(name, ip); this.names.set(ip, name); }
    return ip;
  }

  // ---- TCP
  tcpFrame(c, flags, n, seq, opts = NONE) {                    // with room for n bytes of data
    const f = this.ipFrame(6, c.lip, GUEST, 20 + opts.length + n), v = new DataView(f.buffer, 34);
    v.setUint16(0, c.lport); v.setUint16(2, c.rport); v.setUint32(4, seq); v.setUint8(12, (5 + opts.length / 4) << 4); v.setUint8(13, flags); f.set(opts, 54);
    return this.renew(c, f);
  }
  renew(c, f) {                        // what we have got and how much more we would take.  The window never moves back
    const v = new DataView(f.buffer, 34), flags = f[47], to = (c.rcv + (flags & 2 ? 65535 : WINDOW - (c.held || 0))) >>> 0; if (((to - c.edge) | 0) > 0 || !c.edge) c.edge = to;
    v.setUint32(8, flags & 16 ? c.rcv : 0); v.setUint16(14, flags & 2 ? 65535 : ((c.edge - c.rcv) >>> 0) >> 5);
    return f;
  }
  tcpOut(c, flags, data, seq, opts) { const f = this.tcpFrame(c, flags, data.length, seq, opts); f.set(data, f.length - data.length); this.toGuest(f); }
  static options(p) {
    const o = { mss: 536, scale: -1 };
    for (let i = 20, e = (p[12] >> 4) * 4; i < e && p[i]; i += p[i] === 1 ? 1 : p[i + 1] || 1) { if (p[i] === 2) o.mss = p[i + 2] << 8 | p[i + 3]; if (p[i] === 3) o.scale = p[i + 2]; }
    return o;
  }
  tcpIn(src, dst, p) {
    const v = new DataView(p.buffer, p.byteOffset, p.length), rport = v.getUint16(0), lport = v.getUint16(2), seq = v.getUint32(4), ack = v.getUint32(8), flags = p[13], win = v.getUint16(14);
    const data = p.subarray((p[12] >> 4) * 4), key = dst + ':' + lport + ':' + rport;
    let c = this.conns.get(key);
    if (flags & 2 && !(flags & 16)) {                          // SYN
      if (c) { if (c.state !== 'syn' && c.state !== 'held') c.gone(); else { if (c.state === 'syn' && c.una !== c.snd) c.again(); return; } }
      c = new Conn(this, key, dst, lport, rport);
      const o = Network.options(p);
      c.rcv = (seq + 1) >>> 0; c.win = win; c.mss = Math.min(o.mss, 1460); c.scale = Math.max(o.scale, 0); c.opt = o.scale < 0 ? SYNOPT.slice(0, 4) : SYNOPT;
      c.state = 'held'; this.conns.set(key, c);
      const now = this.accept(c); if (now !== null) this.answer(c, now);
    } else if (!c) {
      if (!(flags & 4)) { const t = new Conn(this, key, dst, lport, rport); t.rcv = (seq + data.length + (flags & 1)) >>> 0; t.send(0x14, NONE, ack); }
    } else if (c.state === 'connect') {                        // SYN-ACK to connect()
      if (flags & 4) { c.gone(); return; }
      if (!(flags & 2)) return;
      const o = Network.options(p);
      c.rcv = (seq + 1) >>> 0; c.una = ack; c.win = win; c.mss = Math.min(o.mss, 1460); c.scale = Math.max(o.scale, 0); c.state = 'open';
      c.send(16); c.onopen && c.onopen(c); c.pump();
    } else if (c.state === 'held') { if (flags & 4) c.gone(); } else c.segment(seq, ack, flags, win, data);
  }
  answer(c, yes) {                     // to the SYN of a program
    if (c.state !== 'held') return;
    if (!yes) { c.send(0x14); c.drop(); return; }
    c.state = 'syn'; c.send(0x12, NONE, c.snd, c.opt); c.snd = (c.snd + 1) >>> 0; c.arm();
  }
  connect(port) {                      // to a server in the guest
    const rport = port, lport = this.sport = this.sport >= 60000 ? 40000 : this.sport + 1, key = GW + ':' + lport + ':' + rport;
    const c = new Conn(this, key, GW, lport, rport); c.opt = SYNOPT;
    return new Promise((ok, fail) => {
      c.state = 'connect'; this.conns.set(key, c);
      const t = setTimeout(() => { c.drop(); fail(new Error('no answer')); }, 5000);
      c.onopen = () => { clearTimeout(t); c.onclose = null; ok(c); };
      c.onclose = () => { clearTimeout(t); fail(new Error('nothing listens on port ' + port)); };
      c.send(2, NONE, c.snd, SYNOPT); c.snd = (c.snd + 1) >>> 0; c.arm();
    });
  }
  // -> true: go on, false: refused, null: answer() follows, because a relay is on its way
  accept(c) {
    const port = c.lport, host = c.lip === GW ? 'gateway.vesper' : this.names.get(c.lip) || ipStr(c.lip), web = port === 443 || port === 80 || port === 8080, w = this.wisp;
    if (c.lip === GW && port === 80) { this.http(c, host, false, 80); return true; }
    if (c.lip === GW || c.lip === DNSIP || !w || port === 443 && DIRECT.test(host) && !this.shy.has(host) || web && this.avoid.has(`${host}:${port}`)) return this.direct(c, host);
    if (w.up) { this.through(c, host); return true; }
    // A relay that did not answer the last time is no reason to let a web site wait.  Everything else depends on it.
    w.ready(web ? 2500 : 12000, !web).then(up => { if (c.state === 'held') { if (up) this.through(c, host); this.answer(c, up || this.direct(c, host)); } });
    return null;
  }
  direct(c, host, early) {             // by the browser
    const port = c.lport, own = c.lip === GW || c.lip === DNSIP;
    if (!own && (port === 80 || port === 8080)) { this.http(c, host, false, port, early); return true; }
    if (!own && port === 443) { this.https(c, host, early); return true; }
    this.log(`tcp ${host}:${port} refused: only HTTP(S) gets out without a relay`); if (!own) this.tell(host, port);
    return false;
  }
  tell(host, port, why) { if (this.o.blocked) this.o.blocked(host, port, why || (this.wisp && !this.wisp.up ? 'down' : '')); }
  // Does the site let web pages read it?  That is known only after asking.
  reads(host) {
    let p = this.known.get(host); if (p) return p; if (!/[a-z]/i.test(host) || !host.includes('.')) return Promise.resolve(false);
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), 5000), f = this.o.fetch || fetch;
    p = f(`https://${host}/`, { method: 'HEAD', signal: stop.signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' }).then(() => true, () => false).finally(() => clearTimeout(t));
    this.known.set(host, p); return p;
  }
  // The bytes as they are, by the relay.  What the program has said first is kept until the site answers: if the relay does not get there, the
  // browser may, or the relay the second time.  That is safe for a question that never arrived, and for one that changes nothing.
  through(c, host) {
    const port = c.lport, name = `${host}:${port}`, web = port === 80 || port === 443; let early = [], n = 0, tries = 0, s, timer, last = clock();
    const start = () => { const w = this.wisp; s = w.open(1, host, port, b => { last = clock(); if (early) { early = null; clearTimeout(timer); } c.write(b); }, why => over(why, w), c); for (const d of early || []) s.write(d); if (c.gotFin) s.half(); if (port === 443) timer = setTimeout(slow, 5000); };
    const left = () => { clearTimeout(timer); if (s.size) { c.took(s.size); s.size = 0; } }, open = () => c.state === 'open' || c.state === 'syn';
    const browser = why => { const l = early; early = null; this.log(`${name}: ${why}, so the browser fetches it`); c.into(this); c.ondata = c.onend = c.onclose = null; this.direct(c, host, l); if (c.gotFin && c.onend) c.onend(); };
    const slow = async () => { if (early && n && await this.reads(host) && early && open()) { s.close(); left(); browser('the relay is slow'); } };
    const over = async (why, w) => {
      left(); if (!open()) return; if (why === 2 && !(early && n)) { c.end(); return; }
      const never = why > 0x40 && why < 0x50 && why !== 0x47, safe = early && (never || port === 443 || !n || /^(GET|HEAD) /.test(dec8(early[0].subarray(0, 5)))), text = WHY[why] || (why === 2 ? 'closed without an answer' : 'connection lost');
      if (!(why === 2 && !safe)) this.log(`relay: ${name}: ${text}`);
      if (safe && why === 0x49 && tries < 3 && !(web && await this.reads(host))) { await soon([400, 1200, 3000][tries++]); if (open() && early && this.wisp && this.wisp.up) { start(); return; } }
      if (safe && web && open() && early) {
        if (why === 0x48) { this.avoid.set(name, 1); browser(text); return; }      // if it cannot either, its answer says so
        if (this.wisp !== w || !w.up || !w.links.includes(s.link)) { if (this.wisp && tries++ < 2 && await this.wisp.ready(2500)) { if (open() && early) start(); return; } if (open() && early) browser('the relay has gone'); return; }
        if (await this.reads(host)) { if (open() && early) { this.avoid.set(name, 1); browser(text); } return; }
      }
      if (why === 0x42) this.dead.set(host, 1); if (why === 0x48) this.tell(host, port, 'refused');
      if (!open()) return; if (c.qlen || why === 2) c.end(); else c.reset();
    };
    c.ondata = d => { if (early) { early.push(d); if ((n += d.length) > 262144) early = null; } s.write(d); };
    // Wisp cannot say that one side is done.  A program that has left is noticed (see Conn), and one that listens gets its answer, unless that stays away for long.
    c.onend = () => { s.half(); last = clock(); const look = () => { if (!open() || c.finSent) return; if (clock() - last > 60000) { s.close(); left(); c.end(); } else setTimeout(look, 10000); }; setTimeout(look, 10000); };
    c.onclose = () => { clearTimeout(timer); if (c.gotFin) s.finish(); else s.close(); };
    start();
  }

  // ---- HTTP(S) gateway
  async https(c, host, early = []) {
    c.ondata = d => { early.push(d); };
    const ca = await this.tls;
    if (!ca) return c.reset();
    const s = new TlsServer(ca, host, this.certs, b => c.write(b));
    s.drained = () => s.flushed().then(() => c.drained()); s.end = () => { s.close(); s.flushed().then(() => c.end()); }; s.reset = () => c.reset(); s.hold = n => c.hold(n); s.took = n => c.took(n);
    c.ondata = d => s.feed(d); c.onend = () => s.onend && s.onend(); c.onclose = () => s.onclose && s.onclose();
    s.onfail = e => { this.log(`tls ${host}: ${e.message}`); c.reset(); };
    this.http(s, host, true, 443);
    for (const d of early) s.feed(d); if (c.gotFin) c.onend();
  }
  async http(c, host, tls, port, early) {
    const input = new Input(c, early); let stop = null, lost = false; c.onclose = () => { lost = input.over = true; if (stop) stop.abort(); input.stir(); };
    try {
      for (;;) {
        const q = await input.head(); if (!q) { c.end(); return; }
        const { h } = q, [method, target = '/', version = 'HTTP/1.0'] = q.line.split(' '), r = { method, target, version, h, parts: [], blobs: [], stop: stop = new AbortController() }; let part = 0;
        if (!/^[A-Z]+$/i.test(method)) { c.write(enc8('HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')); c.end(); return; }
        if (/^websocket$/i.test(h.upgrade || '') && h['sec-websocket-key']) { await this.socket(c, r, host, tls, input); return; }
        if (/100-continue/i.test(h.expect || '')) c.write(enc8('HTTP/1.1 100 Continue\r\n\r\n'));
        // The browser wants all of it before it sends any.  Large uploads go into its own storage, which may be on the disk.
        await input.body(h, b => { r.parts.push(b); if ((part += b.length) > 16777216) { r.blobs.push(new Blob(r.parts)); r.parts = []; part = 0; } });
        if (!await this.serve(c, r, host, tls, port) || lost) { if (!lost) c.end(); return; }
      }
    } catch (e) { if (!lost) { this.log(`http ${host}: ${e.message}`); c.reset(); } }
  }
  site(r, host, port) {                // -> [host, path] of a request
    if (/^https?:/i.test(r.target)) { const u = new URL(r.target); return [u.host, u.pathname + u.search]; }
    const hh = (r.h.host || '').replace(/:(80|443)$/, ''); return [hh && hh !== ipStr(GW) ? hh : port === 8080 ? host + ':8080' : host, r.target];
  }
  async serve(c, r, at, tls, port) {
    const keep = r.version === 'HTTP/1.1' && !/close/i.test(r.h.connection || ''), stop = r.stop || new AbortController();
    const head = (status, text, h) => c.write(enc8(`HTTP/1.1 ${status} ${text || STATUS[status] || 'OK'}\r\n${h.map(x => x.join(': ')).join('\r\n')}\r\n\r\n`));
    const say = (status, text, body, type = 'text/plain') => { const b = enc8(body); head(status, text, [['Via', 'Vesper'], ['Content-Type', type + '; charset=utf-8'], ['Content-Length', b.length], ['Connection', keep ? 'keep-alive' : 'close']]); if (r.method !== 'HEAD') c.write(b); return keep; };
    const [host, url] = this.site(r, at, port), relay = this.wisp;
    if (host === 'gateway.vesper' || host === ipStr(GW)) return say(200, 'OK', this.report());
    const headers = {}, more = {}, get = r.method === 'GET' || r.method === 'HEAD';
    const body = get ? undefined : r.blobs && r.blobs.length ? new Blob([...r.blobs, ...r.parts]) : r.parts.length ? r.parts.length === 1 ? r.parts[0] : cat(...r.parts) : undefined;
    for (const k in r.h) if (PLAIN.test(k)) headers[k] = r.h[k]; else if (EXTRA.test(k)) more[k] = r.h[k];
    const urls = [`https://${host}${url}`];
    if (!tls) urls.push(`http://${host}${url}`);
    if (this.o.corsProxy) urls.push(this.o.corsProxy.includes('{url}') ? this.o.corsProxy.replace('{url}', encodeURIComponent(urls[0])) : this.o.corsProxy + urls[0]);
    let res, err;
    const f = this.o.fetch || fetch, extra = Object.keys(more).length && !this.simple.has(host), ask = (u, headers) => f(u, { method: r.method, headers, body, signal: stop.signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
    for (const u of urls) {
      // A header that a site does not expect from a page makes the browser refuse everything, before it asks: then without
      if (extra) try { res = await ask(u, { ...headers, ...more }); break; } catch (e) { err = e; }
      if (stop.signal.aborted) return false;
      try { res = await ask(u, headers); if (extra) this.simple.add(host); break; } catch (e) { err = e; }
      if (stop.signal.aborted) return false;
    }
    if (!res) {
      this.log(`${r.method} ${urls[0]}: ${err && err.message}`); this.shy.set(host, 1); if (!this.avoid.has(`${at}:${port}`)) this.tell(host, port); else this.tell(host, port, 'refused');
      return say(502, 'Bad Gateway', `Vesper: the browser could not fetch ${urls[0]}\n(${err && err.message})\n\nEither the site is down or it does not let web pages read it (no CORS header).\n${!relay ? 'A relay or a CORS proxy, see Settings > Network in the page, gets around that.' : relay.up ? 'The relay in Settings > Network does not get there, either.' : `The relay in Settings > Network would get around that, but it cannot be reached: ${relay.why}.`}\n`);
    }
    // The body arrives unpacked, but Content-Length counts the packed bytes, and
    // for other origins Content-Encoding, which would tell, is hidden.  So that
    // length is only good where the browser asks for no packing: with a Range.
    const hs = [], len = +res.headers.get('content-length') || 0, coded = res.headers.get('content-encoding'), type = res.headers.get('content-type') || '';
    const none = r.method === 'HEAD' || res.status === 204 || res.status === 304, ranged = res.status === 206 && r.h.range && !coded && len;
    res.headers.forEach((v, k) => { if (!/^(content-(length|encoding)|transfer-encoding|connection|keep-alive|alt-svc|strict-transport-security)$/.test(k)) hs.push([k, v]); });
    hs.push(['Connection', keep ? 'keep-alive' : 'close']);
    const from = ranged && !res.headers.get('content-range') && /^bytes=(\d+)-/.exec(r.h.range);
    if (from) hs.push(['Content-Range', `bytes ${from[1]}-${+from[1] + len - 1}/*`]);
    if (none) {
      if (r.method === 'HEAD' && len && !coded && !/text|json|javascript|xml|wasm/.test(type)) hs.push(['Content-Length', len]);
      head(res.status, res.statusText, hs); stop.abort();
      return keep;
    }
    const rd = res.body && res.body.getReader(), first = [];
    let size = !rd ? 0 : ranged ? len : -1, n = 0;
    if (size < 0 && len && len < 262144) {                       // short: read it, then the length is known
      while (n < 4194304) { const { done, value } = await rd.read(); if (done) { size = n; break; } first.push(value); n += value.length; }
      n = 0;
    }
    const chunk = size < 0 && keep;
    if (size >= 0) hs.push(['Content-Length', size]); else if (chunk) hs.push(['Transfer-Encoding', 'chunked']);
    head(res.status, res.statusText, hs);
    for (;;) {
      const { done, value } = first.length ? { value: first.shift() } : rd ? await rd.read() : { done: true };
      if (done) break;
      if (stop.signal.aborted) return false;
      n += value.length;
      for (let i = 0; i < value.length; i += 65536) {
        const v = value.subarray(i, i + 65536);
        if (chunk) c.write(enc8(v.length.toString(16) + '\r\n'));
        c.write(v);
        if (chunk) c.write(enc8('\r\n'));
        await c.drained();
      }
    }
    if (size >= 0 && n !== size) throw new Error(`${n} bytes instead of ${size}`);
    if (chunk) c.write(enc8('0\r\n\r\n'));
    return keep && (chunk || size >= 0);
  }
  // A WebSocket of a program: the browser opens one for it, which sites allow from everywhere unless they look at the origin
  async socket(c, r, at, tls, input) {
    const [host, url] = this.site(r, at, c.lport), protocols = (r.h['sec-websocket-protocol'] || '').split(',').map(s => s.trim()).filter(Boolean); let ws = null;
    for (const u of tls ? ['wss://'] : ['ws://', 'wss://']) if (!ws) ws = await new Promise(ok => { try { const w = new WebSocket(u + host + url, protocols); w.binaryType = 'arraybuffer'; w.onopen = () => ok(w); w.onclose = w.onerror = () => ok(null); r.stop.signal.addEventListener('abort', () => w.close()); } catch { ok(null); } });
    if (!ws || input.over) { if (ws) ws.close(); this.log(`WebSocket ${host}: refused`); c.write(enc8('HTTP/1.1 502 Bad Gateway\r\nVia: Vesper\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')); c.end(); return; }
    c.write(enc8(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${await wsAccept(r.h['sec-websocket-key'])}\r\n${ws.protocol ? `Sec-WebSocket-Protocol: ${ws.protocol}\r\n` : ''}\r\n`));
    let over = false; const bye = (code, reason) => { if (over) return; over = true; c.write(wsFrame(8, code >= 1000 && code !== 1005 && code !== 1006 ? cat([code >> 8, code & 255], enc8(reason)) : NONE)); c.end(); };
    ws.onmessage = e => c.write(typeof e.data === 'string' ? wsFrame(1, enc8(e.data)) : wsFrame(2, new Uint8Array(e.data))); ws.onclose = e => bye(e.code, e.reason || ''); ws.onerror = () => {};
    try { for await (const [kind, b] of wsRead(input)) if (kind === 9) c.write(wsFrame(10, b)); else if (kind === 8) break; else if (kind < 3) { ws.send(kind === 1 ? dec8(b) : b); while (ws.bufferedAmount > FULL) await soon(10); } } finally { ws.close(); bye(1000, ''); }
  }
  report() {                           // http://gateway.vesper
    const w = this.wisp, l = w ? w.links.filter(l => l.up) : [];
    return `Vesper gateway\nto guest ${this.rx} bytes, from guest ${this.tx} bytes, ${this.conns.size} connections\nrelay: ${!w ? 'none' : l.length ? `connected to ${new URL(w.url).host}, ${w.streams.size} streams${l.length > 1 ? ` on ${l.length} connections` : ''}` : `not connected to ${new URL(w.url).host}: ${w.why || 'no answer yet'}`}\nnames looked up:\n${[...this.names].map(([a, n]) => `  ${ipStr(a)}  ${n}`).join('\n')}\n`;
  }

  // ---- the page asks a server in the machine
  // -> { status, text, headers, body }; with onbody(bytes) the body comes in pieces, after onhead({ status, text, headers })
  async request(port, { method = 'GET', path = '/', headers = {}, body, onhead, onbody, signal } = {}) {
    const c = await this.connect(port), input = new Input(c); let lost = false; c.onclose = () => { lost = input.over = true; input.stir(); };
    const stop = () => { input.over = lost = true; input.stir(); c.reset(); }; if (signal) { if (signal.aborted) stop(); signal.addEventListener('abort', stop); }
    const h = { host: `vesper:${port}`, 'user-agent': 'Vesper-Preview', accept: '*/*' }; for (const k in headers) h[k.toLowerCase()] = headers[k]; if (typeof body === 'string') body = enc8(body); if (body || !/^(GET|HEAD)$/.test(method)) h['content-length'] = body ? body.length : 0; h.connection = 'close';
    c.write(enc8(`${method} ${path} HTTP/1.1\r\n${Object.entries(h).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`)); if (body) c.write(body);
    let q; do { q = await input.head(); if (!q) throw new Error('it closed the connection without an answer'); } while (/^HTTP\/\S+ 1\d\d/.test(q.line));
    const [, status = 0, text = ''] = /^HTTP\/\S+ (\d+) ?(.*)/.exec(q.line) || [], r = { status: +status, text, headers: q.h }, parts = [], each = onbody || (b => { parts.push(b); });
    if (onhead) onhead(r);
    if (method !== 'HEAD' && status !== '204' && status !== '304' && !await input.body(q.h, each)) for (let b; b = await input.some();) await each(b);
    if (lost && !/chunked/i.test(q.h['transfer-encoding'] || '') && q.h['content-length'] === undefined) throw new Error('it was cut off');
    c.end(); return onbody ? r : { ...r, body: cat(...parts) };
  }
  get(port, path = '/') { const s = new AbortController(), t = setTimeout(() => s.abort(), 20000); return this.request(port, { path, signal: s.signal }).finally(() => clearTimeout(t)); }
  // a WebSocket to a server in the machine -> { protocol, send(string or bytes), close(code) }
  async talk(port, path = '/', { protocols = [], onmessage, onclose = () => {} } = {}) {
    const c = await this.connect(port), input = new Input(c), key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))); c.onclose = () => { input.over = true; input.stir(); };
    c.write(enc8(`GET ${path} HTTP/1.1\r\nHost: vesper:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${key}\r\n${protocols.length ? `Sec-WebSocket-Protocol: ${protocols.join(', ')}\r\n` : ''}\r\n`));
    const q = await input.head(); if (!q || !/^HTTP\/1\.1 101/.test(q.line) || q.h['sec-websocket-accept'] !== await wsAccept(key)) { c.reset(); throw new Error(q ? `no WebSocket there: ${q.line}` : 'it closed the connection without an answer'); }
    (async () => { let code = 1006; try { for await (const [kind, b] of wsRead(input)) if (kind === 9) c.write(wsFrame(10, b, true)); else if (kind === 8) { code = b.length > 1 ? b[0] << 8 | b[1] : 1005; c.write(wsFrame(8, b, true)); break; } else if (kind < 3) onmessage(kind === 1 ? dec8(b) : b); } catch { /* it is gone */ } c.end(); onclose(code); })();
    return { protocol: q.h['sec-websocket-protocol'] || '', send: d => c.write(typeof d === 'string' ? wsFrame(1, enc8(d), true) : wsFrame(2, d, true)), close: (code = 1000) => c.write(wsFrame(8, Uint8Array.of(code >> 8, code & 255), true)) };
  }
}

if (typeof module !== 'undefined') {
  const t = require('./tls.js');
  t.useChaCha(...['chacha', 'chacha0'].map(f => () => require('fs').readFileSync(`${__dirname}/../build/${f}.wasm`)));
  Object.assign(globalThis, t);
  module.exports = { Network, Wisp };
}
