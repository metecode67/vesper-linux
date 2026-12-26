// node tests/perf.js [path/to/web]: local microbenchmarks, with no build or network.
// Pass a second checkout's web directory to run exactly the same work there.
'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const web = path.resolve(process.argv[2] || path.join(__dirname, '../web'));
const source = name => fs.readFileSync(path.join(web, name + '.js'), 'utf8');
const { RomDisk, KeptDisk } = require(path.join(web, 'disk.js'));
const { Network } = require(path.join(web, 'net.js'));
globalThis.BLOCK = 65536;

function measure(label, run) {
  run();
  const times = [];
  if (global.gc) global.gc();
  for (let i = 0; i < 7; i++) {
    const start = performance.now();
    run();
    times.push(performance.now() - start);
  }
  console.log(label.padEnd(44), times.sort((a, b) => a - b)[3].toFixed(2), 'ms');
}

async function main() {
  // Load the same scripts together as the page. No actual elements are needed here.
  const { pack, unpack } = Function('$', 'document', 'MutationObserver',
    source('text7') + '\n' + source('system') + '\nreturn { pack, unpack };')(
    () => ({ dataset: { n: 0, first: 0, tail: 0 } }), { addEventListener() {} }, class { observe() {} });
  const bytes = new Uint8Array(7 << 19);
  let seed = 1234;
  for (let i = 0; i < bytes.length; i++) { seed = Math.imul(seed, 1664525) + 1013904223 | 0; bytes[i] = seed >>> 24; }
  const text = new TextDecoder().decode(pack(bytes));
  let decoded;
  measure('Decode 8 system pieces (3.5 MiB)', () => { decoded = unpack(text, bytes.length); });
  assert.deepEqual(decoded, bytes);

  const rom = new RomDisk({ size: bytes.length, read: i => bytes.subarray(i * RomDisk.STEP, (i + 1) * RomDisk.STEP) });
  const page = new Uint8Array(4096);
  await rom.rw(false, 0, page);
  measure('100,000 cached 4 KiB reads', () => {
    for (let i = 0; i < 100000; i++) rom.rw(false, i % 112 * page.length, page);
  });
  assert.deepEqual(page, bytes.subarray(99999 % 112 * 4096, (99999 % 112 + 1) * 4096));
  const disk = new KeptDisk({ size: 1 << 28 }), zero = new Uint8Array(BLOCK);
  measure('Write 64 MiB of sparse blocks', () => {
    for (let i = 0; i < 1024; i++) disk.rw(true, i * BLOCK, zero);
  });
  assert.equal(disk.cache.size, 0);

  const dates = Array.from({ length: 1000 }, (_, i) => Date.now() - (i + 1) * 3600000);
  const format = Function('HOME', 'DESKTOP', 'TRASH', source('files') +
    '\nreturn typeof fileDates === "function" ? fileDates : () => when;')('/root', '/root/Desktop', '/trash');
  measure('Format 1,000 file modification times', () => dates.map(format()));

  const index = Array.from({ length: 20000 }, (_, i) => 'pkg' + i + '\t1\t-\tbin\t' +
    (i % 4 ? 'Command line tool' : 'Desktop editor')).join('\n');
  const software = Function('HOME', 'has', 'fs', 'dec', source('software') + '\nreturn { softIndex, softFind };')(
    '/root', {}, { read: () => Buffer.from(index) }, new TextDecoder());
  await software.softIndex();
  let matches;
  measure('Search 20,000 packages for "editor"', () => { matches = software.softFind('editor'); });
  assert.equal(matches.length, 5000);

  const net = new Network({ toGuest: () => true });
  const payload = bytes.subarray(0, 1 << 20), header = Buffer.from('POST / HTTP/1.1\r\nContent-Length: ' + payload.length + '\r\n\r\n');
  let body;
  net.serve = async (c, r) => { body = r.parts[0]; return true; };
  measure('Assemble 1 MiB POST in 1,460-byte segments', () => {
    const c = { reset: () => assert.fail('HTTP reset') };
    net.http(c, 'test', false, 80);
    c.ondata(header);
    for (let i = 0; i < payload.length; i += 1460) c.ondata(payload.subarray(i, i + 1460));
  });
  assert.deepEqual(body, payload);
}
main().catch(e => { console.error(e); process.exitCode = 1; });
