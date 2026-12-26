// The network behind eth0: a small TCP/IP endpoint in JavaScript.
//
// A page cannot open sockets, but it can fetch().  So this side answers ARP,
// DHCP, DNS and ping itself, accepts every TCP connection the guest makes to
// port 80 or 443, reads the HTTP request out of it (ending TLS with a
// certificate made up on the spot) and lets the browser fetch the URL.
// Servers have to allow that (CORS): PyPI, npm, GitHub raw and jsDelivr do.
// With a relay that speaks Wisp (TCP and UDP streams over a WebSocket) every other
// connection goes through that, untouched: TLS then reaches from the program to the site.
// With a relay for Ethernet frames all of this is bypassed.
'use strict';

const GW = 0x0a000202, DNSIP = 0x0a000203, GUEST = 0x0a00020f, MASK = 0xffffff00;
const GWMAC = [0x02, 0x76, 0x65, 0x73, 0x70, 0xfe];
const enc8 = s => new TextEncoder().encode(s), dec8 = b => new TextDecoder().decode(b);
const cat = (...a) => { let n = 0; for (const x of a) n += x.length; const r = new Uint8Array(n); n = 0; for (const x of a) { r.set(x, n); n += x.length; } return r; };
const ipStr = ip => [ip >>> 24, ip >> 16 & 255, ip >> 8 & 255, ip & 255].join('.');

class Conn {                           // our end of a TCP connection
  constructor(st, key, lip, lport, rport) {
    Object.assign(this, { st, key, lip, lport, rport, state: 'new', snd: (Math.random() * 2 ** 31) >>> 0, una: 0, rcv: 0, win: 65535, scale: 0, mss: 1460, q: [], qlen: 0, inflight: [], fin: false, finSent: false, ondata: null, onend: null, onopen: null, ondrain: null });
    this.una = this.snd;
  }
  send(flags, data, seq = this.snd, opts) { this.st.tcpOut(this, flags, data || new Uint8Array(0), seq, opts); }
  write(b) { if (this.state === 'closed' || !b.length) return; this.q.push(b); this.qlen += b.length; this.st.queued += b.length; this.pump(); }
  // resolves once little enough is waiting, so that big downloads do not pile up
  drained() { return this.qlen < 262144 || this.state === 'closed' ? Promise.resolve() : new Promise(r => { this.ondrain = r; }); }
  end() { if (!this.fin) { this.fin = true; this.pump(); } }
  reset() { if (this.state !== 'closed') { this.send(0x14); this.drop(); } }
  drop() { this.state = 'closed'; this.st.conns.delete(this.key); clearTimeout(this.rto); this.st.queued -= this.qlen; this.qlen = 0; this.q = []; if (this.ondrain) { this.ondrain(); this.ondrain = null; } }
  pump() {
    if (this.state !== 'open' && this.state !== 'closing') return;
    while (this.qlen) {
      const room = Math.min(this.mss, this.win - ((this.snd - this.una) >>> 0));
      if (room <= 0 || this.st.congested()) break;
      let b = this.q[0];
      if (b.length > room) { this.q[0] = b.subarray(room); b = b.subarray(0, room); } else {
        this.q.shift();
        if (b.length < room && this.q.length) {        // coalesce small writes once per segment
          const segment = new Uint8Array(Math.min(room, this.qlen));
          segment.set(b);
          for (let at = b.length; at < segment.length;) {
            const c = this.q[0], k = Math.min(segment.length - at, c.length);
            if (k === c.length) segment.set(this.q.shift(), at);
            else { segment.set(c.subarray(0, k), at); this.q[0] = c.subarray(k); }
            at += k;
          }
          b = segment;
        }
      }
      this.qlen -= b.length; this.st.queued -= b.length;
      this.inflight.push([this.snd, b]);
      this.send(0x18, b);
      this.snd = (this.snd + b.length) >>> 0;
    }
    if (this.fin && !this.qlen && !this.finSent) { this.finSent = true; this.send(0x11); this.snd = (this.snd + 1) >>> 0; }
    if (this.ondrain && this.qlen < 131072) { const f = this.ondrain; this.ondrain = null; f(); }
    this.arm();
  }
  arm() {                              // the guest may have dropped something
    clearTimeout(this.rto);
    if (!this.inflight.length && !this.qlen) return;
    this.rto = setTimeout(() => {
      const f = this.inflight[0];
      if (f) this.send(0x18, f[1], f[0]);
      this.pump();
    }, 400);
  }
  segment(seq, ack, flags, win, data) {
    if (flags & 4) { const f = this.onend; this.drop(); f && f(true); return; }
    if (flags & 2) return;
    this.win = win << this.scale;
    if (flags & 16) {
      const n = (ack - this.una) >>> 0;
      if (n && n <= ((this.snd - this.una) >>> 0)) {
        this.una = ack;
        while (this.inflight.length && ((ack - this.inflight[0][0]) | 0) >= this.inflight[0][1].length) this.inflight.shift();
      }
      if (this.state === 'syn') { this.state = 'open'; this.onopen && this.onopen(this); }
    }
    const off = (this.rcv - seq) | 0;
    let got = false;
    if (off >= 0 && off < data.length) { data = data.subarray(off); this.rcv = (this.rcv + data.length) >>> 0; got = true; } else if (data.length) this.send(16);
    if (flags & 1 && ((seq + data.length + (got ? off : 0)) >>> 0) === this.rcv) {
      this.rcv = (this.rcv + 1) >>> 0;
      this.send(16);
      if (got && this.ondata) this.ondata(data);
      if (this.state === 'open') this.state = 'closing';
      const f = this.onend; this.onend = null; f && f(false);
      this.gotFin = true;
    } else if (got) {
      this.send(16);
      this.ondata && this.ondata(data);
    }
    if (this.state !== 'closed') this.pump();
    if (this.gotFin && this.finSent && this.una === this.snd) this.drop();
  }
}

// Sites that let every page read them, and from which much is loaded: the browser gets it itself, a relay is spared
const DIRECT = /^(pypi\.org|files\.pythonhosted\.org|registry\.npmjs\.org|cache\.nixos\.org|raw\.githubusercontent\.com|cdn\.jsdelivr\.net|unpkg\.com|(piston-(meta|data)|launcher(meta)?)\.mojang\.com)$/;

class Wisp {                           // https://github.com/MercuryWorkshop/wisp-protocol, version 1
  constructor(url, { log, backlog, state }) { Object.assign(this, { url: url.replace(/\/*$/, '/'), log, backlog, state, streams: new Map(), next: 1, room: 0, pause: 1000 }); this.connect(); }
  stop() {
    this.stopped = true;
    if (this.shut) this.shut();
    clearTimeout(this.reconnect); this.send = null;
    for (const s of this.streams.values()) s.over(3);
  }
  async connect() {
    if (this.stopped) return; let send; const open = s => { send = s; }, got = b => { if (!this.stopped) this.got(b, d => send(d)); };
    try {
      if (typeof WebSocketStream !== 'undefined') {     // this kind can wait when the machine is slower than the network
        const ws = new WebSocketStream(this.url), { readable, writable } = await ws.opened, w = writable.getWriter(), r = readable.getReader();
        if (this.stopped) { ws.close(); return; }
        this.shut = () => ws.close(); open(b => { w.write(b).catch(() => {}); });
        for (;;) { const { value, done } = await r.read(); if (done) break; if (typeof value !== 'string') got(new Uint8Array(value)); while (this.backlog() > 16777216) await new Promise(r => setTimeout(r, 4)); }
      } else await new Promise((ok, no) => {
        const ws = new WebSocket(this.url); this.shut = () => ws.close(); ws.binaryType = 'arraybuffer'; open(b => { if (ws.readyState === 1) ws.send(b); });
        ws.onmessage = e => { if (typeof e.data !== 'string') got(new Uint8Array(e.data)); }; ws.onclose = ok; ws.onerror = () => no(new Error('no connection'));
      });
    } catch (e) { this.log('relay: ' + e.message); }
    if (this.stopped) return;
    if (this.send) this.log('relay: connection lost'); this.send = null; this.state(false);
    for (const s of this.streams.values()) if (!s.deadline) s.over(3);
    this.reconnect = setTimeout(() => this.connect(), this.pause); this.pause = Math.min(this.pause * 2, 30000);
  }
  packet(type, id, ...b) { this.send(cat([type, id & 255, id >> 8 & 255, id >> 16 & 255, id >>> 24], ...b)); }
  got(m, send) {
    if (m.length < 5) return; const v = new DataView(m.buffer, m.byteOffset, m.length), id = v.getUint32(1, true), s = this.streams.get(id), b = m.subarray(5);
    if (m[0] === 3 && !id) {                                    // the greeting
      this.room = v.getUint32(5, true); this.send = send; this.pause = 1000; this.log('relay: connected'); this.state(true);
      for (const s of this.streams.values()) if (s.deadline) s.begin();
    } else if (!s) return;
    else if (m[0] === 2) s.ondata(b); else if (m[0] === 3) { s.room = v.getUint32(5, true); s.pump(); } else if (m[0] === 4) s.over(b[0]);
  }
  // kind: 1 for TCP, 2 for UDP.  onclose gets the reason: 2 is an ordinary end.
  open(kind, host, port, ondata, onclose) {
    const w = this, id = w.next++, q = [];
    const s = { id, room: 0, ondata, get waiting() { return q.length; },
      begin() { clearTimeout(s.deadline); s.deadline = null; s.room = kind === 1 ? w.room : Infinity; w.packet(1, id, [kind, port & 255, port >> 8], enc8(host)); s.pump(); },
      pump() { while (q.length && s.room > 0 && w.send) { const l = [q.shift()]; if (kind === 1) for (let n = l[0].length; q.length && n + q[0].length <= 32768;) { n += q[0].length; l.push(q.shift()); } s.room--; w.packet(2, id, ...l); } },
      write(b) { q.push(b); if (w.send) s.pump(); },
      over(why) { clearTimeout(s.deadline); if (w.streams.delete(id)) onclose(why); },
      close() { clearTimeout(s.deadline); if (w.streams.delete(id) && w.send) w.packet(4, id, [2]); } };
    // Only streams still waiting for the greeting have an active deadline.
    w.streams.set(id, s);
    if (w.send) s.begin(); else s.deadline = setTimeout(() => s.over(0x43), 15000);
    return s;
  }
}

class Network {
  // opts: toGuest(frame, raw) -> bool, relay, wisp, corsProxy, log, fetch, online(bool), blocked(host, port): it would take a relay
  constructor(opts) {
    this.o = opts; this.conns = new Map(); this.names = new Map(); this.byName = new Map(); this.nextIp = 0xc6120001;
    this.out = []; this.guestMac = [255, 255, 255, 255, 255, 255]; this.id = 1; this.sport = 40000; this.tx = 0; this.rx = 0;
    this.certs = new Map(); if (opts.saved) { const { names, byName, nextIp, guestMac } = opts.saved; Object.assign(this, { names, byName, nextIp, guestMac }); }
    this.queued = 0;                    // sum of TCP send queues for Wisp backpressure
    this.calls = new Map(); this.shy = new Set(); this.setWisp(opts.wisp);
    if (opts.relay) this.openRelay(opts.relay);
    else this.tls = typeof crypto !== 'undefined' && crypto.subtle ? (opts.saved && opts.saved.ca ? loadCA(opts.saved.ca) : makeCA()).catch(e => { this.log('tls: ' + e.message); return null; }) : Promise.resolve(null);
  }
  log(s) { this.o.log && this.o.log(s); }
  setWisp(url) {
    if (this.o.relay) return;           // Ethernet already handles every frame
    if (this.wisp) { this.wisp.stop(); this.wisp = null; }
    if (url) this.wisp = new Wisp(url, { log: s => this.log(s), backlog: () => this.queued, state: on => this.o.online && this.o.online(on) });
  }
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

  // ---- frames
  congested() { return this.out.length > 512; }
  toGuest(f) {
    this.rx += f.length;
    if (!this.out.length && this.o.toGuest(f, !!this.ws)) return;
    this.out.push(f);
    if (this.out.length > 1) this.flush();
    else this.retry();
  }
  flush() {
    let n = 0;
    while (n < this.out.length && this.o.toGuest(this.out[n], !!this.ws)) n++;
    if (n) this.out.splice(0, n);
    this.retry();
  }
  retry() {
    if (this.out.length && !this.timer) this.timer = setTimeout(() => { this.timer = 0; this.flush(); if (!this.out.length) for (const c of this.conns.values()) c.pump(); }, 2);
  }
  fromGuest(f) {
    this.tx += f.length;
    if (this.ws) { if (this.pend) this.pend.push(f); else if (this.ws.readyState === 1) this.ws.send(f); return; }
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
    if (!/^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/.test(name)) return 0;
    let ip = this.byName.get(name);
    if (!ip) { ip = this.nextIp++; this.byName.set(name, ip); this.names.set(ip, name); }
    return ip;
  }

  // ---- TCP
  tcpOut(c, flags, data, seq, opts) {
    const n = opts ? opts.length : 0, f = this.ipFrame(6, c.lip, GUEST, 20 + n + data.length), v = new DataView(f.buffer, 34);
    v.setUint16(0, c.lport); v.setUint16(2, c.rport); v.setUint32(4, seq); v.setUint32(8, flags & 16 ? c.rcv : 0);
    v.setUint8(12, (5 + n / 4) << 4); v.setUint8(13, flags); v.setUint16(14, flags & 2 ? 65535 : 32768);      // scale 5: 1 MiB
    if (opts) f.set(opts, 54);
    f.set(data, 54 + n);
    this.toGuest(f);
  }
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
      if (c) { if (c.state !== 'syn') c.drop(); else return; }
      c = new Conn(this, key, dst, lport, rport);
      const o = Network.options(p);
      c.rcv = (seq + 1) >>> 0; c.win = win; c.mss = Math.min(o.mss, 1460); c.scale = Math.max(o.scale, 0);
      if (!this.accept(c)) { c.send(0x14); return; }
      this.conns.set(key, c); c.state = 'syn';
      c.send(0x12, null, c.snd, o.scale < 0 ? [2, 4, 5, 0xb4] : [2, 4, 5, 0xb4, 1, 3, 3, 5]);
      c.snd = (c.snd + 1) >>> 0;
    } else if (!c) {
      if (!(flags & 4)) { const t = new Conn(this, key, dst, lport, rport); t.rcv = (seq + data.length + (flags & 1)) >>> 0; t.send(0x14, null, ack); }
    } else if (c.state === 'connect') {                        // SYN-ACK to connect()
      if (flags & 4) { c.drop(); c.onend && c.onend(true); return; }
      if (!(flags & 2)) return;
      const o = Network.options(p);
      c.rcv = (seq + 1) >>> 0; c.una = ack; c.win = win; c.mss = Math.min(o.mss, 1460); c.scale = Math.max(o.scale, 0); c.state = 'open';
      c.send(16); c.onopen && c.onopen(c); c.pump();
    } else c.segment(seq, ack, flags, win, data);
  }
  connect(port) {                      // to a server in the guest
    const rport = port, lport = this.sport = this.sport >= 60000 ? 40000 : this.sport + 1, key = GW + ':' + lport + ':' + rport;
    const c = new Conn(this, key, GW, lport, rport);
    return new Promise((ok, fail) => {
      c.state = 'connect'; this.conns.set(key, c);
      const t = setTimeout(() => { c.drop(); fail(new Error('no answer')); }, 5000);
      c.onopen = () => { clearTimeout(t); c.onend = null; ok(c); };
      c.onend = () => { clearTimeout(t); fail(new Error('nothing listens on port ' + port)); };
      c.send(2, null, c.snd, [2, 4, 5, 0xb4, 1, 3, 3, 5]); c.snd = (c.snd + 1) >>> 0;
    });
  }
  accept(c) {
    const host = c.lip === GW ? 'gateway.vesper' : this.names.get(c.lip) || ipStr(c.lip);
    if (this.wisp && c.lip !== GW && !(c.lport === 443 && DIRECT.test(host) && !this.shy.has(host))) { this.through(c, host); return true; }
    if (c.lport === 80 || c.lport === 8080 && c.lip !== GW) { this.http(c, host, false, c.lport); return true; }
    if (c.lport === 443 && c.lip !== GW) { this.https(c, host); return true; }
    this.log(`tcp ${host}:${c.lport} refused: only HTTP(S) gets out without a relay`); if (c.lip !== GW && this.o.blocked) this.o.blocked(host, c.lport);
    return false;
  }
  through(c, host) {                   // the bytes as they are, by the relay
    let timer; const s = this.wisp.open(1, host, c.lport, b => c.write(b), why => { clearTimeout(timer); if (why === 2) c.end(); else { this.log(`relay: ${host}:${c.lport}: ${{ 0x42: 'no such host, or it cannot be reached', 0x43: 'no answer', 0x44: 'refused', 0x48: 'the relay does not allow it', 0x49: 'the relay limits it' }[why] || 'connection lost'}`); c.qlen ? c.end() : c.reset(); } });
    c.ondata = d => s.write(d.slice());
    // Wisp cannot say that one side is done; so the other gets time for its answer
    c.onend = hard => { if (hard) s.close(); else timer = setTimeout(() => { s.close(); c.end(); }, 30000); };
  }

  // ---- HTTP(S) gateway
  async https(c, host) {
    const early = [];
    c.ondata = d => early.push(d.slice());
    const ca = await this.tls;
    if (!ca) return c.reset();
    const s = new TlsServer(ca, host, this.certs, b => c.write(b));
    s.drained = () => s.flushed().then(() => c.drained()); s.end = () => { s.close(); s.flushed().then(() => c.end()); }; s.reset = () => c.reset();
    c.ondata = d => s.feed(d.slice()); c.onend = () => s.onend && s.onend();
    s.onfail = e => { this.log(`tls ${host}: ${e.message}`); c.reset(); };
    this.http(s, host, true, 443);
    for (const d of early) s.feed(d);
  }
  http(c, host, tls, port) {
    let buf = new Uint8Array(0), busy = false, want = null, gone = false;
    const step = async () => {
      if (busy) return;
      busy = true;
      try {
        for (;;) {
          if (!want) {
            let e = -1;
            for (let i = 0; i + 3 < buf.length; i++) if (buf[i] === 13 && buf[i + 1] === 10 && buf[i + 2] === 13 && buf[i + 3] === 10) { e = i; break; }
            if (e < 0) break;
            const [line, ...hs] = dec8(buf.subarray(0, e)).split('\r\n'), h = {};
            for (const l of hs) { const k = l.indexOf(':'); if (k > 0) h[l.slice(0, k).toLowerCase()] = l.slice(k + 1).trim(); }
            const [method, target, version] = line.split(' ');
            buf = buf.slice(e + 4);
            want = { method, target, version, h, len: +(h['content-length'] || 0), chunked: /chunked/i.test(h['transfer-encoding'] || ''), parts: [] };
            if (/100-continue/i.test(h.expect || '')) c.write(enc8('HTTP/1.1 100 Continue\r\n\r\n'));
          }
          if (want.chunked) {
            let done = false;
            for (;;) {
              const i = buf.findIndex((b, k) => b === 13 && buf[k + 1] === 10);
              if (i < 0) break;
              const n = parseInt(dec8(buf.subarray(0, i)), 16);
              if (buf.length < i + 4 + n) break;
              if (n) want.parts.push(buf.slice(i + 2, i + 2 + n)); else done = true;
              buf = buf.slice(i + 4 + n);
              if (done) break;
            }
            if (!done) break;
          } else {
            if (buf.length < want.len) break;
            want.parts.push(buf.slice(0, want.len)); buf = buf.slice(want.len);
          }
          const r = want; want = null;
          const keep = await this.serve(c, r, host, tls, port, () => gone);
          if (!keep) { c.end(); return; }
        }
      } catch (e) { this.log(`http ${host}: ${e.message}`); c.reset(); } finally { busy = false; }
    };
    c.ondata = d => {
      // A POST may come in thousands of segments. Grow geometrically, copying
      // only bytes already received, regardless of the advertised length.
      const at = buf.length, n = at + d.length;
      if (n > buf.buffer.byteLength) {
        const next = new Uint8Array(Math.max(n, at * 2));
        next.set(buf); buf = next;
      }
      buf = new Uint8Array(buf.buffer, 0, n);
      buf.set(d, at); step();
    };
    c.onend = () => { gone = true; if (!busy) c.end(); };
  }
  async serve(c, r, host, tls, port, gone) {
    const keep = r.version === 'HTTP/1.1' && !/close/i.test(r.h.connection || '');
    const head = (status, text, h) => c.write(enc8(`HTTP/1.1 ${status} ${text || 'OK'}\r\n${h.map(x => x.join(': ')).join('\r\n')}\r\n\r\n`));
    const say = (status, text, body, type = 'text/plain') => { const b = enc8(body); head(status, text, [['Via', 'Vesper'], ['Content-Type', type + '; charset=utf-8'], ['Content-Length', b.length], ['Connection', keep ? 'keep-alive' : 'close']]); if (r.method !== 'HEAD') c.write(b); return keep; };
    let url = r.target;
    if (/^https?:/i.test(url)) { const u = new URL(url); host = u.host; url = u.pathname + u.search; } else {
      const hh = (r.h.host || '').replace(/:(80|443)$/, '');
      if (hh && hh !== ipStr(GW)) host = hh; else if (port === 8080) host += ':8080';
    }
    if (host === 'gateway.vesper' || host === ipStr(GW)) return say(200, 'OK', `Vesper gateway\nto guest ${this.rx} bytes, from guest ${this.tx} bytes, ${this.conns.size} connections\nnames looked up:\n${[...this.names].map(([a, n]) => `  ${ipStr(a)}  ${n}`).join('\n')}\n`);
    const headers = {}, body = r.parts.length && r.method !== 'GET' && r.method !== 'HEAD' ? (r.parts.length === 1 ? r.parts[0] : cat(...r.parts)) : undefined;
    for (const k of ['accept', 'accept-language', 'range', 'content-type', 'authorization']) if (r.h[k]) headers[k] = r.h[k];
    const urls = [`https://${host}${url}`];
    if (!tls) urls.push(`http://${host}${url}`);
    if (this.o.corsProxy) urls.push(this.o.corsProxy.includes('{url}') ? this.o.corsProxy.replace('{url}', encodeURIComponent(urls[0])) : this.o.corsProxy + urls[0]);
    let res, err;
    const abort = new AbortController(), f = this.o.fetch || fetch;
    for (const u of urls) {
      try { res = await f(u, { method: r.method, headers, body, signal: abort.signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' }); break; } catch (e) { err = e; }
    }
    if (!res) {
      this.log(`${r.method} ${urls[0]}: ${err && err.message}`); this.shy.add(host); if (this.o.blocked) this.o.blocked(host, port);
      return say(502, 'Bad Gateway', `Vesper: the browser could not fetch ${urls[0]}\n(${err && err.message})\n\nEither the site is down or it does not let web pages read it (no CORS header).\nA relay or a CORS proxy, see Settings > Network in the page, gets around that.\n`);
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
      head(res.status, res.statusText, hs); abort.abort();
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
      if (gone()) { abort.abort(); return false; }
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
  // GET from a server in the guest, for the preview panel
  async get(port, path = '/') {
    const c = await this.connect(port);
    return new Promise((ok, fail) => {
      const parts = [];
      const t = setTimeout(() => { c.reset(); fail(new Error('timed out')); }, 20000);
      c.ondata = d => parts.push(d.slice());
      c.onend = () => {
        clearTimeout(t); c.end();
        const b = cat(...parts);
        let e = 0;
        while (e + 3 < b.length && !(b[e] === 13 && b[e + 1] === 10 && b[e + 2] === 13)) e++;
        const [line, ...hs] = dec8(b.subarray(0, e)).split('\r\n'), h = {};
        for (const l of hs) { const k = l.indexOf(':'); h[l.slice(0, k).toLowerCase()] = l.slice(k + 1).trim(); }
        ok({ status: +line.split(' ')[1] || 0, headers: h, body: b.slice(e + 4) });
      };
      c.write(enc8(`GET ${path} HTTP/1.0\r\nHost: vesper:${port}\r\nUser-Agent: Vesper-Preview\r\nConnection: close\r\n\r\n`));
    });
  }
}

if (typeof module !== 'undefined') {
  const t = require('./tls.js');
  t.useChaCha(...['chacha', 'chacha0'].map(f => () => require('fs').readFileSync(`${__dirname}/../build/${f}.wasm`)));
  Object.assign(globalThis, t);
  module.exports = { Network, Wisp };
}
