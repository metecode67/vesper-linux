'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), { Network } = require('../web/net.js');

// ---- a machine's end of TCP, just enough for these tests: it takes what comes in order, and loses the frames that lose(frame) says
class Peer {
  constructor(net, lose = () => false) { Object.assign(this, { net, lose, seq: 1000, ack: 0, got: [], port: 30000, sent: [], win: 4096, gone: false, fin: false, quiet: false }); net.o.toGuest = f => { this.sent.push(f); if (!lose(f)) queueMicrotask(() => this.take(f)); return true; }; }
  seg(flags, data = []) { const p = new Uint8Array(20 + data.length), v = new DataView(p.buffer); v.setUint16(0, this.port); v.setUint16(2, this.to); v.setUint32(4, this.seq); v.setUint32(8, this.ack); p[12] = 80; p[13] = flags; v.setUint16(14, this.win); p.set(data, 20); this.seq += data.length + (flags & 3 ? 1 : 0); this.net.tcpIn(0x0a00020f, this.ip, p); }
  open(name, to) { this.ip = /^\d/.test(name) ? name.split('.').reduce((a, b) => (a * 256 + +b) >>> 0, 0) : this.net.lookup(name); this.to = to; this.port++; this.seg(2); return this; }
  take(f) {
    const b = Buffer.from(f), t = b.subarray(34), flags = t[13], seq = t.readUInt32BE(4), d = t.subarray((t[12] >> 4) * 4); if (t.readUInt16BE(2) !== this.port) return;
    if (flags & 4) { this.gone = true; return; } if (flags & 2) { this.ack = (seq + 1) >>> 0; this.up = true; this.seg(16); if (this.then) this.say(this.then); return; }
    if (seq === this.ack && !this.fin) { this.got.push(d); this.ack = (seq + d.length) >>> 0; if (flags & 1) { this.ack = (this.ack + 1) >>> 0; this.fin = true; } }
    if ((d.length || flags & 1 || seq !== this.ack) && !this.quiet) this.seg(16);
  }
  say(s) { if (this.up) this.seg(24, Buffer.from(s)); else this.then = s; return this; }
  get text() { return Buffer.concat(this.got).toString(); }
}
const until = async (f, ms = 8000) => { for (const end = performance.now() + ms; !f(); await new Promise(r => setTimeout(r, 5))) if (performance.now() > end) assert.fail('it never came: ' + f); };
// a relay in place of the browser's WebSocket.  does(kind, id, data, tell) gets its packets; without it nobody answers
function relays(does, { greet = true, code } = {}) {
  const old = globalThis.WebSocket, all = [];
  globalThis.WebSocket = class {
    constructor(url) { this.url = url; this.readyState = 0; this.sent = []; this.bufferedAmount = 0; all.push(this); queueMicrotask(() => { if (!does) this.close(code); else { this.readyState = 1; if (greet) this.tell(3, 0, [128, 0, 0, 0]); } }); }
    tell(kind, id, b = []) { const m = Buffer.concat([Buffer.from([kind, id, id >> 8, id >> 16, id >>> 24]), Buffer.from(b)]); if (this.readyState < 2) this.onmessage({ data: new Uint8Array(m).buffer }); }
    send(b) { b = Buffer.from(b); this.sent.push(b); queueMicrotask(() => does(b[0], b.readUInt32LE(1), b.subarray(5), (...a) => this.tell(...a))); }
    close(c) { if (this.readyState < 2 || !does && this.readyState !== 3) { this.readyState = 3; queueMicrotask(() => this.onclose({ code: c || 1006 })); } }
  };
  return { all, end() { globalThis.WebSocket = old; } };
}
const page = (text, asked = []) => Object.assign(async (u, o) => { asked.push(`${o.method} ${u}`); return new Response(o.method === 'HEAD' ? null : text); }, { asked });
const plain = (net, name = 'site.test') => new Peer(net).open(name, 80);
const GET = 'GET /x HTTP/1.1\r\nHost: site.test\r\nConnection: close\r\n\r\n';

test('lost segments are sent again, at once when others arrive and after a while when none does', async () => {
  let n = 0; const net = new Network({}), p = new Peer(net, f => f.length > 60 && [3, 9, 14].includes(++n)), data = Buffer.from(Array.from({ length: 40000 }, (_, i) => i * 7)); net.accept = () => true; p.win = 65535; p.open('10.1.2.3', 80);
  const [c] = net.conns.values(); await until(() => c.state === 'open'); c.write(data.subarray(0, 30000)); const t = performance.now();
  await until(() => p.text.length && Buffer.concat(p.got).length === 30000); assert.ok(performance.now() - t < 300, 'without waiting for the timer');
  n = 13; c.write(data.subarray(30000, 31000)); await until(() => Buffer.concat(p.got).length === 31000); c.write(data.subarray(31000)); c.end(); await until(() => p.fin); assert.deepEqual(Buffer.concat(p.got), data);
  p.seg(17); assert.equal(net.conns.size, 0); assert.equal(net.queued, 0);
});

test('a closed window is asked about, and a machine that never answers is given up', async () => {
  const net = new Network({}), p = new Peer(net); net.accept = () => true; p.open('10.1.2.3', 80); const [c] = net.conns.values(); await until(() => c.state === 'open');
  p.win = 0; p.seg(16); c.write(Buffer.from('later')); await new Promise(r => setTimeout(r, 100)); assert.equal(p.text, ''); const before = p.sent.length;
  await until(() => p.sent.length > before); p.win = 1000; await until(() => p.text === 'later');
  p.quiet = true; c.write(Buffer.from('nobody')); let lost = false; c.onclose = () => { lost = true; }; c.tries = 12; await until(() => lost); assert.equal(net.conns.size, 0);
});

test('addresses for names: none for a number, and they start again when all are used', () => {
  const net = new Network({ toGuest: () => true }); for (const n of ['10.0.0.1', '192.168.1', '1.2', 'a.7']) assert.equal(net.lookup(n), 0, n);
  const a = net.lookup('a.test'); assert.equal(a, 0xc6120001); assert.equal(net.lookup('a.test'), a); net.nextIp = 0xc613ffff; const b = net.lookup('b.test'); assert.equal(b, a); assert.equal(net.names.get(a), 'b.test'); assert.notEqual(net.lookup('a.test'), a);
});
test('without a relay, or when it is down, full or refuses, the browser fetches web sites', async () => {
  for (const [does, o, why] of [[null, {}, /no answer/], [null, { code: 1013 }, /nobody more/], [(k, id, d, tell) => { if (k === 1) tell(4, id, [0x48]); }, {}, null]]) {
    const r = relays(does, o), said = [], f = page('from the browser'), net = new Network({ wisp: 'wss://relay.test/', fetch: f, online: (on, w) => said.push([on, w]) });
    try {
      const t = performance.now(), p = plain(net); p.say(GET); await until(() => p.fin); assert.match(p.text, /200 OK[^]*from the browser$/); assert.deepEqual(f.asked, ['GET https://site.test/x']); assert.ok(performance.now() - t < 1000, 'at once');
      if (why) { assert.equal(said[0][0], false); assert.match(said[0][1], why); } const q = plain(net); q.say(GET); await until(() => q.fin); assert.match(q.text, /from the browser$/);
    } finally { net.setWisp(''); r.end(); }
  }
});

test('a relay that drops the connection: a question is asked again on the next one, what must not happen twice is not', async () => {
  let first = true; const r = relays((k, id, d, tell) => {
    if (k === 2 && d.length && first) { first = false; r.all.at(-1).close(); } else if (k === 2 && d.length) { tell(2, id, Buffer.from('HTTP/1.1 200 OK\r\nConnection: close\r\n\r\nby the relay')); tell(4, id, [2]); }
  }), f = page('no'), net = new Network({ wisp: 'wss://relay.test/', fetch: f });
  try {
    await until(() => net.wisp.up); net.wisp.links[0].born -= 6000; let p = plain(net); p.say(GET); await until(() => p.fin); assert.match(p.text, /by the relay$/); assert.equal(r.all.length, 2); assert.deepEqual(f.asked, []);
    first = true; p = plain(net); p.say('POST /pay HTTP/1.1\r\nContent-Length: 0\r\n\r\n'); await until(() => p.gone || p.fin); assert.equal(p.text, ''); await until(() => net.wisp.up); assert.deepEqual(f.asked, []);
  } finally { net.setWisp(''); r.end(); }
});

test('a relay that has gone silent is noticed, also by one that waits for its greeting', async () => {
  let dead = false; const r = relays((k, id, d, tell) => { if (dead) return; if (k === 1 && d.subarray(3).toString() === 'ping.invalid') tell(4, id, [0x42]); }), net = new Network({ wisp: 'wss://relay.test/', fetch: page('x') });
  try {
    await until(() => net.wisp.up); const [l] = net.wisp.links, s = net.wisp.open(1, 'slow.test', 22, () => {}, () => { s.lost = true; }); l.asked -= 5000; net.wisp.look(); await until(() => !l.doubt && !l.asked); assert.ok(net.wisp.up, 'a slow server is not a dead relay');
    dead = true; s.write(Buffer.from('a')); l.asked -= 5000; net.wisp.look(); assert.ok(l.doubt); l.doubt -= 20000; net.wisp.look(); assert.ok(s.lost); await until(() => net.wisp.up); assert.equal(r.all.length, 2);
  } finally { net.setWisp(''); r.end(); }
});

test('half-closed: the relay hears that all has been said, and the answer still arrives', async () => {
  const seen = [], r = relays((k, id, d, tell) => { if (k === 2) seen.push(d.toString()); if (k === 2 && !d.length) setTimeout(() => { tell(2, id, Buffer.from('answer')); tell(4, id, [2]); }, 50); }), net = new Network({ wisp: 'wss://relay.test/' });
  try { await until(() => net.wisp.up); const p = new Peer(net).open('10.1.2.3', 4000); await until(() => p.up); p.say('question'); p.seg(17); await until(() => p.fin); assert.deepEqual(seen, ['question', '']); assert.equal(p.text, 'answer'); await until(() => !net.conns.size); assert.equal(net.wisp.streams.size, 0); } finally { net.setWisp(''); r.end(); }
});

test('a program that reads slowly holds its own data back, and the count of what waits comes out even', async () => {
  const r = relays((k, id, d, tell) => { if (k === 1) for (let i = 0; i < 40; i++) tell(2, id, Buffer.alloc(50000, i)); }), net = new Network({ wisp: 'wss://relay.test/' });
  try { await until(() => net.wisp.up); const p = new Peer(net); p.win = 0; p.open('10.1.2.3', 4000); await until(() => p.up); const [l] = net.wisp.links; await until(() => l.queued > 1e6); p.win = 65535; p.seg(16); await until(() => Buffer.concat(p.got).length === 2e6); assert.equal(l.queued, 0); assert.ok(Buffer.concat(p.got).every((x, i) => x === Math.floor(i / 50000))); } finally { net.setWisp(''); r.end(); }
});
