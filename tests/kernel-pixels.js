// node tests/kernel-pixels.js [vmlinux.wasm] [--bench]
// Call the real Linux window driver from both variants on the same rows.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path'), fs = require('node:fs');
const { test } = require('node:test');
const { Machine } = require('../web/machine');
const { pixelVariant, findFunction, sections, leb } = require('../kernel/arch/wasm/drivers/pixels-simd');
const kernel = fs.readFileSync(process.argv.slice(2).find(x => x !== '--bench') || path.join(__dirname,'../build/vmlinux.wasm'));
const worker = fs.readFileSync(path.join(__dirname,'../web/worker.js'),'utf8');
const pixelStream = Function(worker.slice(worker.indexOf('function pixelStream'),worker.indexOf('async function compileKernel')) + '\nreturn pixelStream;')();

test('reject a mismatched kernel layout before using a SIMD variant', async () => {
  const stream = new Blob([Uint8Array.of(0,1,2,3)]).stream();
  const result = pixelStream(stream, [[1,3,[5],[1,9]]]);
  await assert.rejects(new Response(result).arrayBuffer(), /layout changed/);
});

async function variant(bin) {
  const edits = pixelVariant(bin);
  assert.ok(edits, 'kernel must have a named win_convert function');
  // Split both length fields across stream chunks.
  const stream = new ReadableStream({ start(c) {
    let p = 0;
    for (const [start,stop] of edits) {
      c.enqueue(bin.subarray(p,start));
      for (let i=start;i<stop;i++) c.enqueue(bin.subarray(i,i+1));
      p = stop;
    }
    c.enqueue(bin.subarray(p)); c.close();
  } });
  return Buffer.from(await new Response(pixelStream(stream,edits)).arrayBuffer());
}
async function link(t, bin) {
  const index = findFunction(new WebAssembly.Module(bin),'win_convert');
  const s = sections(bin)[7], entry = [1,120,0,...leb(index)]; // test-only export named x
  assert.ok(bin[s.at] < 127);
  const data = Buffer.concat([bin.subarray(0,s.sizeAt),Buffer.from([...leb(s.size+entry.length),bin[s.at]+1]),
    bin.subarray(s.at+1,s.at+s.size),Buffer.from(entry),bin.subarray(s.at+s.size)]);
  const m = new Machine({ memoryMB: 64 });
  t.after(() => { m.chan.port1.close(); m.chan.port2.close(); });
  await m.link(new WebAssembly.Module(data));
  return m;
}
test('kernel SIMD conversion matches scalar for opaque and translucent rows in four pixel formats', async t => {
  const [a,b] = await Promise.all([link(t,kernel),link(t,await variant(kernel))]);
  const src = (16<<20)+4, dst = (20<<20)+12, len = 1300;
  const input = Uint32Array.from({length:len}, (_,i) => i*12818977 | 0xff000000);
  const row = m => m.u32.subarray(dst/4-1,dst/4+len+1);
  const p = BigInt(src), q = BigInt(dst);
  for (let f=0;f<4;f++) {
    for (let n=0;n<=len;n++) {
      const off = n % 3 ? n >> 1 : n;
      const old = input[off];
      if (off < n) input[off] = n % 2 ? n*12818977 : 0;
      for (const m of [a,b]) {
        m.u32.set(input,src/4); row(m).fill(27); m.x.x(q,p,n,f);
      }
      assert.deepEqual(row(b), row(a), 'format ' + f + ', width ' + n);
      if (off < n) input[off] = old;
    }
    if (!process.argv.includes('--bench')) continue;
    for (const pattern of f & 1 ? ['Opaque','Mixed','Translucent'] : ['Opaque']) {
      const pixels = input.map((v,i) => pattern === 'Opaque' || pattern === 'Mixed' && i%100 ? v : i*212518977);
      const samples = [[],[]];
      for (let i=0;i<10;i++) for (const slot of [i&1,1-(i&1)]) {
        const m = [a,b][slot], convert = m.x.x;
        m.u32.set(pixels,src/4);
        const begin = performance.now();
        for (let j=0;j<20000;j++) convert(q,p,1280,f);
        if (i) samples[slot].push(performance.now()-begin);
      }
      console.log(pattern, 'format', f, '25.6M pixels, median ms (scalar, SIMD)', samples.map(s=>s.sort((x,y)=>x-y)[4].toFixed(2)));
    }
  }
});

test('all alpha and color pairs match Linux, including zeros and saturation', async t => {
  const a = await link(t, kernel), b = await link(t, await variant(kernel));
  const src = 16<<20, dst = 20<<20, n = 256*256;
  const compare = (format, input) => {
    for (const m of [a,b]) {
      m.u32.set(input, src/4);
      m.x.x(BigInt(dst), BigInt(src), n, format);
    }
    const x = a.u32.subarray(dst/4,dst/4+n), y = b.u32.subarray(dst/4,dst/4+n);
    for (let i=0; i<n; i++) assert.equal(y[i], x[i], 'input ' + input[i].toString(16));
  };
  for (const format of [1,3]) {
    const input = Uint32Array.from({length:n}, (_,i) => {
      const c = i & 255;
      return (i >>> 8) << 24 | c << 16 | (255-c) << 8 | (c*37 & 255);
    });
    compare(format, input);
    // Each vector now mixes different alphas. Cover transitions to and from opaque.
    for (let i=0; i<n; i++) input[i] = input[i] & 0xffffff | (i%8 < 4 ? 255 : i) << 24;
    compare(format, input);
  }
});
