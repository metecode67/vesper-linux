// node tests/runtime.js: byte-level checks for the single HTML file, ROM and gateway, without a build.
'use strict';
const assert = require('node:assert/strict');
const { pack, unpack } = require('../web/text7.js');
const { RomDisk, KeptDisk } = require('../web/disk.js');
const { Network } = require('../web/net.js');
const { test } = require('node:test');
globalThis.BLOCK = 65536;

test('text7 handles HTML escapes, partial groups and worker boundaries', () => {
  const dec = new TextDecoder('utf-8', { fatal: true });
  // Independent bit-string reference for the file format, including trailing padding.
  for (let n = 0; n < 128; n++) {
    const data = Uint8Array.from({ length: n }, (_, i) => i * 37 + n);
    const bits = [...data].map(v => v.toString(2).padStart(8, '0')).join('');
    let expected = '';
    for (let i = 0; i < bits.length; i += 7) {
      const v = parseInt(bits.slice(i, i + 7).padEnd(7, '0'), 2);
      expected += String.fromCharCode(({ 0: 128, 13: 129, 60: 130 })[v] ?? v);
    }
    assert.equal(dec.decode(pack(data)), expected);
    assert.deepEqual(unpack(expected, n), data);
  }
  const zeros = new Uint8Array(RomDisk.STEP), tail = Uint8Array.of(1, 2, 3, 4);
  const text = dec.decode(pack(zeros)) + dec.decode(pack(tail));
  assert.deepEqual(unpack(text, zeros.length + tail.length), new Uint8Array([...zeros, ...tail]));
});

test('overlapping ROM requests share reads and copy across piece boundaries', async () => {
  const S = RomDisk.STEP, requests = [];
  const disk = new RomDisk({ size: S * 2, read: i => { requests.push(i); return new Uint8Array(S).fill(1 + i); } });
  const a = new Uint8Array(1024), b = new Uint8Array(512);
  await Promise.all([disk.rw(false, S - 512, a), disk.rw(false, 0, b)]);
  assert.deepEqual(requests, [0, 1]);
  assert.deepEqual(a.subarray(0, 512), b);
  assert.equal(disk.rw(false, S, b), true);
  assert.ok(b.every(x => x === 2));
  assert.deepEqual(a.subarray(512), b);
  assert.equal(disk.rw(true, S, b), false);
});

test('unaligned sparse writes preserve a single nonzero byte, including at either end', () => {
  const disk = new KeptDisk({ size: BLOCK }), b = new Uint8Array(520).subarray(1, 514);
  for (const i of [0, 1, 3, 4, 87, 509, 512]) {
    b.fill(0); b[i] = 1;
    disk.rw(true, 0, b);
    assert.deepEqual(disk.cache.get(0).subarray(0, b.length), b);
    disk.discard(0, b.length);
    assert.equal(disk.cache.size, 0);
  }
});

test('TCP options and UDP data stay intact when the guest ring fills', () => {
  const frames = []; let ready = false;
  const net = new Network({ toGuest: f => { if (ready) frames.push(Buffer.from(f)); return ready; } });
  net.tcpOut({ lip: 1, lport: 1234, rport: 80, rcv: 42 }, 0x12, Uint8Array.of(7), 9, [2, 4, 5, 180]);
  net.udp(1, 53, 2, 4321, Uint8Array.of(8, 9));
  assert.equal(frames.length, 0);
  ready = true; net.flush();
  assert.deepEqual(frames.map(f => [f[23], f.readUInt16BE(16)]), [[6, 45], [17, 30]]);
  assert.equal(frames[0].subarray(34).toString('hex'), '04d20050000000090000002a6012ffff00000000020405b407');
  assert.equal(frames[1].subarray(34).toString('hex'), '003510e1000a00000809');
});

test('fixed-length, chunked and pipelined uploads survive fragmented input', async () => {
  const net = new Network({ toGuest: () => true }), calls = [];
  const c = { reset: () => assert.fail('HTTP reset'), end: () => {}, hold: () => {}, took: () => {} };
  net.serve = async (_, r) => { calls.push([r.target, Buffer.concat(r.parts).toString()]); return true; };
  net.http(c, 'test', false, 80);
  const body = 'abc'.repeat(10000);
  const b = Buffer.from('POST /one HTTP/1.1\r\nContent-Length: 30000\r\n\r\n' + body +
    'POST /two HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n2\r\nde\r\n0\r\n\r\nGET /three HTTP/1.1\r\n\r\n');
  for (let i = 0; i < b.length; i += 71) c.ondata(b.subarray(i, i + 71));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [['/one', body], ['/two', 'abcde'], ['/three', '']]);
});

test('TCP backlog follows partial sends, coalescing and connection teardown', () => {
  const frames = [], net = new Network({ toGuest: f => { frames.push(f); return true; } });
  const syn = new Uint8Array(20); syn[3] = 80; syn[12] = 80; syn[13] = 2;
  net.tcpIn(1, 2, syn);
  const [c] = net.conns.values();
  c.write(Uint8Array.of(1)); c.write(Uint8Array.of(2, 3)); c.write(Uint8Array.of(4, 5, 6));
  assert.equal(net.queued, 6);
  c.segment(c.rcv, c.snd, 16, 4, new Uint8Array());
  assert.equal(net.queued, 2);
  assert.deepEqual(frames.at(-1).subarray(54), Uint8Array.of(1, 2, 3, 4));
  c.drop();
  assert.equal(net.queued, 0);
});

test('custom Ethernet bypasses Wisp and switching off Wisp closes pending connections', () => {
  const original = globalThis.WebSocket, sockets = [];
  globalThis.WebSocket = class {
    constructor(url) { this.url = url; sockets.push(this); }
    close() { this.closed = true; this.onclose(); }
  };
  try {
    const wisp = 'wss://wisp.mercurywork.shop/', relay = 'ws://ethernet.test/';
    const ethernet = new Network({ relay, wisp });
    ethernet.setWisp(wisp);
    assert.deepEqual(sockets.map(s => s.url), [relay]);
    const net = new Network({ wisp });
    assert.equal(sockets[1].url, wisp);
    let reason;
    net.wisp.open(1, 'test', 80, () => {}, r => { reason = r; });
    net.setWisp('');
    assert.equal(reason, 3);
    assert.ok(sockets[1].closed);
    assert.equal(net.wisp, null);
  } finally { globalThis.WebSocket = original; }
});

<<<<<<< HEAD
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
=======
require('./site.js');       // the website form: what it loads, keeps and gives up

require('./text.js');      // what the editor does with texts
>>>>>>> claude/v31-next
