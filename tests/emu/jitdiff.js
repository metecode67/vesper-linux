// node jitdiff.js seed count [int|sse|x87|all, 32... for 32-bit code] [program]
const fs = require('fs'), path = require('path');
const file = process.env.WASM || path.join(__dirname, '../../build/emutest/jitdiff.wasm');
const [seed = 1, count = 1000, what = 'all', only] = process.argv.slice(2);
let x, u8, table, imp, last;
const free = [];
const env = {
  log: (p, n) => console.log(Buffer.from(new Uint8Array(x.memory.buffer, p, n)).toString('latin1')),
  jit: (p, n) => {
    const b = new Uint8Array(x.memory.buffer, p, n).slice();
    last = b;
    try {
      const f = new WebAssembly.Instance(new WebAssembly.Module(b), imp).exports.f;
      const s = free.length ? free.pop() : table.grow(1);
      table.set(s, f);
      if (process.env.DUMP) fs.writeFileSync(process.env.DUMP + s + '.wasm', b);
      return s;
    } catch (e) {
      fs.writeFileSync(require('path').join(require('os').tmpdir(), 'bad.wasm'), b);
      console.log('INVALID MODULE', e.message);
      process.exit(2);
    }
  },
  retire: s => { table.set(s, x.x86_retired); },
  unjit: s => { table.set(s, null); free.push(s); },
};
x = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(file)), { env }).exports;
table = x.__indirect_function_table;
if (process.env.NOSIMD) x.x86_set_simd(0);      // as on older processors
imp = { e: { m: x.memory, t: table } };
for (const k in x) if (k.startsWith('x86_jh_')) imp.e[k.slice(7)] = x[k];
const t0 = Date.now();
const bad = x.test(+seed, only !== undefined ? 1 << 30 : +count, ['all', 'int', 'sse', 'x87', '32all', '32int', '32sse', '32x87'].indexOf(what), only !== undefined ? parseInt(only, 16) : 0xffffffff);
console.log(`${what} seed ${seed}: ${bad} differ, ${Date.now() - t0} ms`);
process.exit(bad ? 1 : 0);
