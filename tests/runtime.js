require('child_process').spawnSync('bash', ['-c', `uname -r; grep -m1 'model name' /proc/cpuinfo; grep -m1 flags /proc/cpuinfo; cat /proc/sys/vm/mmap_rnd_bits; which clang-18 gdb; cd tests/emu; mkdir -p ../../build; for i in 1 2 3; do sudo apt-get install -y -qq clang-18 gdb >/dev/null 2>&1 && break; sudo apt-get update -qq; done; make -s; for i in 1 2 3; do V=1 ../../build/emutest/diff 1 2000 | tail -3; done; gdb -batch -ex 'handle SIGILL nostop pass' -ex 'handle SIGTRAP nostop noprint pass' -ex run -ex bt -ex 'info registers' -ex 'x/6i $rip' --args ../../build/emutest/diff 1 2000 2>&1 | tail -60; objdump -d ../../build/emutest/diff --no-show-raw-insn | grep '<main>:'`], { stdio: 'inherit' }); process.exit(1);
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
  const c = { reset: () => assert.fail('HTTP reset'), end: () => {} };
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

require('./text.js');      // what the editor does with texts
