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

const web = (f, what) => { const t = require('node:fs').readFileSync(`${__dirname}/../web/${f}.js`, 'utf8'); return new Function(`${t};return ${what}`)(); };
test('films: a WebM file gets its blocks in the order of their times, whatever is read at once', () => {
  const M = web('webmedia', 'mediaParts()'), film = new Uint8Array(require('node:fs').readFileSync(`${__dirname}/media/film.webm`)), w = M.webm(film.subarray(0, 4096)); assert.deepEqual([w.codecs.join(), w.end], ['vp9,opus', 20.008]);
  const late = x => { let bad = 0, n = 0; for (let p = 0; p < x.length;) { const e = M.elem(x, p); let last = -1; for (let i = e.at; i < e.at + e.size;) { const y = M.elem(x, i), k = y.id === 0xa3 ? y.at : y.id === 0xa0 ? M.elem(x, y.at).at : 0; if (k) { const t = x[k + 1] << 8 | x[k + 2]; bad += t < last; last = t; n++; } i = y.at + y.size; } p = e.at + e.size; } return [n, bad]; };
  const all = M.clusters(film.subarray(w.init), true); assert.ok(late(film.subarray(w.init, 62381))[1] > 0); assert.deepEqual(late(all.data), [1101, 0]); assert.equal(all.used, film.length - w.init);
  const parts = []; for (let p = w.init, n = 4000; p < film.length;) { const x = M.clusters(film.subarray(p, p + n), p + n >= film.length); if (!x.used) { n *= 2; continue; } p += x.used; parts.push(x.data); } assert.deepEqual(M.cat(parts), all.data);
  const live = []; for (let p = w.init; p < 62381;) { const e = M.elem(film, p); live.push(Uint8Array.of(0x1f, 0x43, 0xb6, 0x75, 1, 255, 255, 255, 255, 255, 255, 255), film.subarray(e.at, e.at + e.size)); p = e.at + e.size; } assert.deepEqual(M.clusters(M.cat(live), true).data, all.data);      // sizes that nobody knew yet
});
test('the text of a page: what is taken out and added, in a time in proportion to its length', async () => {
  const t = require('node:fs').readFileSync(`${__dirname}/../web/webscript.js`, 'utf8') + require('node:fs').readFileSync(`${__dirname}/../web/browser.js`, 'utf8').replace(/^addEventListener.*$/m, '');
  const { webPage, webRefresh, webCss, near } = new Function('HOME', 'enc', 'dec', 'html', 'mediaParts', 'feedMedia', 'localStorage', 'base64', `${t};return { webPage, webRefresh, webCss, near }`)('/root', new TextEncoder(), new TextDecoder(), s => String(s).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`), () => {}, () => {}, { getItem: () => null }, b => Buffer.from(b).toString('base64'));
  const D = () => ({ url: 'https://a.test/x/', key: 'k' }), page = s => webPage(s, D(), true).split('</script>').slice(1).join('</script>'), base = s => /<base href="([^"]*)"/.exec(webPage(s, D(), true))[1];
  assert.equal(page(`<!doctype html><meta http-equiv="Content-Security-Policy" content="x"><META http-equiv=refresh content="1"><meta name=a><img crossorigin src=a><script crossorigin="anonymous" src=b></script><script crossorigin integrity="i" src=c></script><link rel="modulepreload" href=d>`),
    '<!doctype html><meta name=a><img src=a><script src=b></script><script crossorigin integrity="i" src=c></script><link rel="vesper-preload" href=d>');
  assert.equal(page('<script>a = location</script><SCRIPT type="module">import "a"</SCRIPT><script type="text/x">location</script><script>location'), '<script>a = __place</script><SCRIPT type="vesper-module">import "a"</SCRIPT><script type="text/x">location</script><script>location');
  assert.equal(base('<base target=x><base href="/y/">'), 'https://a.test/y/'); assert.equal(base('<p>'), 'https://a.test/x/'); assert.deepEqual(webRefresh('<meta name=x><meta http-equiv="refresh" content="3; url=\'/z?a&amp;b\'">'), [3, '/z?a&b']); assert.equal(webRefresh('<p>'), null);
  const css = t => webCss(t, 'http://a.test/c/', async u => ({ type: 'text/plain', body: new Uint8Array(1), url: u }));
  assert.equal(await css(`a{background:url( "p(1).png" )}b{background:url(data:x)}c{background:url('https://b.test/q')}@import "https://b.test/r";`), `a{background:url("data:text/plain;base64,AA==")}b{background:url(data:x)}c{background:url("https://b.test/q")}@import url("https://b.test/r");`);
  for (const u of ['198.18.0.3', '100.64.0.1', '10.0.0.1.', '0.1.2.3', 'nas', 'a.lan.', '[::1]']) assert.ok(near(new URL(`http://${u}/`)) > 0, u); for (const u of ['198.20.0.3', '100.63.0.1', 'example.com', 'plan']) assert.equal(near(new URL(`http://${u}.example/`)), 0, u);
  const n = 150000, start = Date.now(); for (const x of ['<meta ', '<base ', '<script ', '<script>', '<img crossorigin', '<script>location', '<script>function f(){location}']) { const t = x.repeat(n); webRefresh(t); webPage(t, D(), true); webPage(t + '>', D(), true); webPage(t + '></script>', D(), true); }
  for (const x of ['url(', 'url("', "url('x", '@import ', 'url( ', ' ']) { await css(x.repeat(n)); await css(`url(${x.repeat(n)}`); } assert.ok(Date.now() - start < 20000, `${Date.now() - start} ms`);
});
test('scripts of a page: "location" and "import" are found, and nothing else', () => {
  const { placed } = web('webscript', 'scriptParts()');
  for (const [a, b] of [['location.href = "/x"', '__place.href = "/x"'], ['window.location = u', '__place.href = u'], ['document.location.hash', '__place.hash'], ['if (location == u) go(self.location)', 'if (__place == u) go(__place)'], ['const { host } = location', 'const { host } = __place'], ['f({ location })', 'f({ location:__place })'], ['import("./a.js")', '__vesper.import(at,"./a.js")']]) assert.equal(placed(a, 'at'), b);
  for (const a of ['a.location = 1', '"location"', '/location/.test(x)', '// location', '`location`', 'var location = 1; location++', 'function f(location) { return location.x }', '({ location: 1 })', 'x = { a: 1, location: y }', 'location => location.pathname', 'allocation.x']) assert.equal(placed(a, 'at'), a);
});
require('./site.js');       // the website form: what it loads, keeps and gives up

require('./text.js');      // what the editor does with texts

require('./net.js');       // the network behind eth0, with a machine and a relay played by the test
