// node tests/graphics.js              check the command stream without a browser
// node tests/graphics.js --bench [web directory]   time the CPU side with WebGL calls stubbed out
'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const web = path.resolve(process.argv[3] || path.join(__dirname, '../web'));
const source = name => fs.readFileSync(path.join(web, name + '.js'), 'utf8');
const Gpu = Function('module', ['tgsi', 'gpu', 'gpudraw'].map(source).join('\n') + '\nreturn Gpu;')();
const vert = 'VERT\nDCL IN[0]\nDCL OUT[0], POSITION\n0: MOV OUT[0], IN[0]\n1: END';
const frag = 'FRAG\nDCL OUT[0], COLOR\nDCL CONST[0]\n0: MOV OUT[0], CONST[0]\n1: END';
function scene(record = true) {
  const calls = [];
  let token = 100;
  // Each GL name gets a distinct token. Keep a trace of the commands sent to the driver.
  const gl = new Proxy({
    getParameter: () => 256, getExtension: () => null, checkFramebufferStatus: () => gl.FRAMEBUFFER_COMPLETE,
    getProgramParameter: () => true, getUniformLocation: (_, n) => n === 'u_clip' ? null : n,
  }, { get(o, k) {
    if (k in o) return o[k];
    if (/^[A-Z_0-9]+$/.test(k)) return o[k] = token++;
    return o[k] = (...args) => { if (record) calls.push([k, ...args]); if (k.startsWith('create')) return {}; };
  } });
  const g = new Gpu({ buffer: new ArrayBuffer(64) }, { addEventListener() {} }, gl, { log: assert.fail });
  const sub = g.newSub(), s = sub.st;
  g.ctxs.set(1, { sub: 0, subs: new Map([[0, sub]]) });
  g.create(1, { target: 2, format: 67, w: 128, h: 128, levels: 1 });
  g.create(2, { target: 0, w: 48 });
  g.create(3, { target: 0, w: 16 });
  new Float32Array(g.res.get(2).data.buffer).set([-1,-1,0,1, 3,-1,0,1, -1,3,0,1]);
  new Float32Array(g.res.get(3).data.buffer).set([1,0,0,1]);
  const objects = [{ res: 1, level: 0, z: 0, fmt: 67 }, { text: vert }, { text: frag },
    { cull: 0, ccw: 1, halfz: 0, sc: 1, psize: 1, psv: 0, clip: 0 }, { st: [{ on: 0 }], ref: 0 },
    { rt: [{ m: 5, on: 0 }] }, { e: [{ off: 0, div: 0, vb: 0, f: 31 }] }];
  objects.forEach((o, i) => sub.objs.set(o.id = i + 1, o));
  Object.assign(s, { fb: { c: [1], z: 0 }, sh: [2, 3], rs: 4, dsa: 5, blend: 6, ve: 7, vb: [{ r: 2, stride: 16, off: 0 }],
    vp: [64,64,.5,64,64,.5], sc: [0,0,128,128] });
  s.cb[1][0] = { r: 3, off: 0, n: 16 };
  const w = new Uint32Array(24); w.set([0, 3, 4, 0, 1]);
  g.w = w; g.f = new Float32Array(w.buffer);
  // A command of the stream between two draws of w, as Mesa sends it.
  const command = (...words) => { const { w, f } = g; g.submit(1, Uint32Array.from(words)); g.w = w; g.f = f; };
  return { g, gl, sub, s, calls, w, draw: () => g.draw(sub, 0, 12), command,
    // Make a texture view: a handle, the resource, a swizzle. Bind it to a slot of the fragment shader.
    view: (id, res, swizzle = 0x688) => command(6 << 16 | 6 << 8 | 1, id, res, 0, 0, 0, swizzle),
    bind: (id, slot = 0) => command(3 << 16 | 10, 1, slot, id),
    trace: key => calls.filter(c => c[0] === key).map(c => c.slice(1)) };
}
function screen(w, h, pitch = w) {
  const code = source('worker'), part = code.slice(code.indexOf('let fb ='), code.indexOf('// ---- sound'));
  const data = new Uint32Array(pitch * h), paints = [];
  const draw = Function('m', 'ctx', 'ImageData', 'send', 'requestAnimationFrame', 'setTimeout',
    'const visible = true, screen = null;\n' + part + '\nsetupFb(0,' + [w,h,pitch * 4] + '); return draw;')(
    { memory: data }, { putImageData: (...a) => paints.push(a) },
    class { constructor() { this.data = new Uint8ClampedArray(w * h * 4); } }, () => {}, () => {}, () => {});
  return { data, paints, draw };
}
function bench() {
  function time(name, run) {
    run(); const samples = [];
    for (let i = 0; i < 9; i++) { const t = performance.now(); run(); samples.push(performance.now() - t); }
    console.log(name, samples.sort((a, b) => a - b)[4].toFixed(2), 'ms');
  }
  const { g, sub, draw } = scene(false);
  time('20,000 repeated draws', () => { for (let i = 0; i < 20000; i++) draw(); });
  // A program without uniforms, for either structure of the cache (web directory of another version).
  const none = { vs: { ins: [] }, ins: [], c: [[],[]], consts: [] };
  const blocks = { ...none, blocks: [{ g: 0, b: 0, n: 16 }, { g: 1, b: 0, n: 16 }] };
  sub.st.cb[0][0] = { d: new Float32Array(4) };
  time('20,000 repeated uniform block bindings', () => { for (let i = 0; i < 20000; i++) g.constants(sub, blocks); });
  const r = g.res.get(2);
  time('10,000 changing vertex buffers', () => { for (let i = 0; i < 10000; i++) { g.touch(r, 0, 16); draw(); } });
  g.create(4, { target: 0, w: 65536 }); sub.st.ib = { r: 4, off: 0, size: 2 };
  time('50 triangle strips of 32,768 indices', () => {
    for (let i = 0; i < 50; i++) {
      g.touch(g.res.get(4), 0, 64);
      g.turned(sub, none, 5, 0, 32768, 1, 0, 0, true, false, false, 0);
    }
  });
  g.create(5, { target: 0, w: 65536 * 17 });
  const buf = g.res.get(5), fmt = g.fmts.vertex.get(31);
  g.repack(buf, 1, 17, fmt);
  time('20 single-vertex edits in a 65,536-vertex unaligned buffer', () => {
    for (let i = 0; i < 20; i++) {
      const at = i * 17 + 1;
      buf.data[at] ^= 1; g.touch(buf, at, at + 1); g.repack(buf, 1, 17, fmt);
    }
  });
  const a = screen(1280, 720); a.draw();
  time('30 small 720p updates', () => { for (let i = 0; i < 30; i++) { a.data[400000] ^= 255; a.draw(); } });
  time('15 full 720p updates', () => { for (let i = 0; i < 15; i++) { a.data.fill(a.data[0] ^ 255); a.draw(); } });
}
if (process.argv[2] === '--bench') bench();
else {
  const { test } = require('node:test');
  const direct = (first, count, mode = 4, indexed = 0, instances = 1, bias = 0, base = 0, restart = 0) =>
    [12 << 16 | 8, first,count,mode,indexed,instances,bias,base,restart,0,0,0,0];
  function stream() {
    const s = scene();
    s.g.create(2, { target: 0, w: 16 * 1024 });
    s.send = (...cmds) => s.g.submit(1, Uint32Array.from(cmds.flat()));
    return s;
  }
  test('consecutive complete primitives join until a state change or the batch limit', () => {
    const { g, trace, send } = stream(), target = g.res.get(1), ver = target.ver;
    send(direct(0,3), direct(3,6), [3 << 16 | 15, 0,0, 40 << 16 | 64], direct(9,3), direct(12,3));
    assert.deepEqual(trace('drawArrays'), [[4,0,9],[4,9,6]]);
    assert.deepEqual(trace('scissor').at(-1), [0,0,64,40]);
    assert.equal(target.ver, ver + 4);
    send(...Array.from({ length: 257 }, (_, i) => direct(i*3,3)));
    assert.deepEqual(trace('drawArrays').slice(-2), [[4,0,768],[4,768,3]]);
    assert.equal(g.draws, 261);
  });
  test('strips, partial primitives and instancing keep their draw boundaries without multi-draw', () => {
    const { g, trace, send } = stream();
    send(direct(0,4,5), direct(4,4,5), direct(8,4), direct(12,5), direct(17,3,4,0,2),
      direct(20,3,4,0,1,0,1), direct(23,3), direct(26,3,4,0,1,0,0,1));
    assert.deepEqual(trace('drawArrays'), [[5,0,4],[5,4,4],[4,8,4],[4,12,5],[4,23,3],[4,26,3]]);
    assert.deepEqual(trace('drawArraysInstanced'), [[4,17,3,2],[4,20,3,1]]);
    assert.equal(g.draws, 8);
  });
  test('multi-draw preserves separate starts and consumes only compatible index offsets', () => {
    const { g, gl, s, send, trace } = stream(), batches = [];
    g.multi = {
      multiDrawArraysWEBGL(mode, first, a, count, b, n) {
        batches.push([mode, [...first.slice(a,a+n)], [...count.slice(b,b+n)]]);
      },
      multiDrawElementsWEBGL(mode, count, a, type, off, b, n) {
        batches.push([mode, [...count.slice(a,a+n)], type, [...off.slice(b,b+n)]]);
      },
    };
    g.create(4, { target: 0, w: 64 });
    s.ib = { r: 4, size: 2, off: 0 };
    const indices = off => [3 << 16 | 11,4,2,off];
    send(direct(8,3), direct(0,6), direct(0,3,4,1), indices(8), direct(0,6,4,1));
    assert.equal(s.ib.off, 8);
    send(direct(0,3,4,1), indices(18), direct(0,3,4,1), indices(24), direct(0,3,4,1,1,1));
    assert.deepEqual(batches, [[4,[8,0],[3,6]], [4,[3,6],gl.UNSIGNED_SHORT,[0,8]], [4,[3,3],gl.UNSIGNED_SHORT,[8,18]]]);
    assert.deepEqual(trace('drawElements'), [[4,3,gl.UNSIGNED_SHORT,24]]);
    assert.equal(s.ib.off, 24);
    assert.equal(g.draws, 7);
  });
  test('join adjacent whole indexed primitives and keep the last offset, even with multi-draw', () => {
    for (const size of [1,2,4]) {
      const { g, s, gl, trace, send } = stream();
      g.create(4, { target: 0, w: 96 });
      g.multi = { multiDrawElementsWEBGL: assert.fail };
      const at = n => [3 << 16 | 11,4,size,n*size];
      const type = size === 1 ? gl.UNSIGNED_BYTE : size === 2 ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT;
      send(at(2),direct(0,3,4,1),at(5),direct(0,6,4,1),at(11),direct(0,3,4,1));
      assert.deepEqual(trace('drawElements'), [[4,12,type,2*size]]);
      assert.equal(s.ib.off,11*size);
      assert.equal(g.draws,3);
      const r = g.res.get(4);
      r.data.fill(255, 2*size, 3*size);
      g.touch(r,2*size,3*size);
      g.multi = null;
      send(at(2),direct(0,3,4,1),at(5),direct(0,6,4,1));
      assert.deepEqual(trace('drawElements').slice(1), [[4,3,type,2*size],[4,6,type,5*size]]);
      r.data.fill(0); g.touch(r,0,r.w);
      send(at(2),direct(0,3,4,1),at(5),direct(0,6,4,1));
      assert.deepEqual(trace('drawElements').at(-1), [4,9,type,2*size]);
    }
  });
  test('indexed strips, partial triangles, gaps and repeated ranges preserve boundaries', () => {
    const { g, trace, send } = stream();
    g.create(4, { target: 0, w: 96 });
    const at = n => [3 << 16 | 11,4,4,n*4];
    send(at(0),direct(0,4,5,1),at(4),direct(0,4,5,1),
      at(0),direct(0,4,4,1),at(4),direct(0,5,4,1),at(9),direct(0,3,4,1),
      at(14),direct(0,3,4,1),direct(0,3,4,1));
    assert.deepEqual(trace('drawElements').map(a=>[a[0],a[1],a[3]]),
      [[5,4,0],[5,4,16],[4,4,0],[4,5,16],[4,3,36],[4,3,56],[4,3,56]]);
  });
  test('changing a single inline uniform reuses setup and retains the final value after submission', () => {
    for (const indexed of [0,1]) {
      const { g, gl, trace, s, sub } = stream(), colors = [];
      const color = v => [6<<16 | 12,1,0, v,0,0,0];
      const at = off => indexed ? [3<<16 | 11,4,2,off] : [];
      const draw = n => direct(3*n,3,4,indexed);
      const commands = Uint32Array.from([color(1),at(0),draw(0),color(2),at(6),draw(1),
        color(3),at(12),draw(2), [3<<16 | 15,0,0,64<<16|64],draw(3)].flat());
      g.create(4, { target: 0, w: 48 });
      let setups = 0;
      const vertices = g.vertices;
      g.vertices = function(...a) { setups++; vertices.apply(this,a); };
      gl.uniform4fv = (_,data,start,n) => colors.push(new Uint32Array(data.buffer,data.byteOffset+4*start,n)[0]);
      g.submit(1,commands);
      commands.fill(0);
      assert.equal(setups,2);
      assert.deepEqual(colors,[1,2,3]);
      assert.equal(new Uint32Array(s.cb[1][0].d.buffer)[0],3);
      assert.equal(g.draws,4);
      if (indexed) {
        assert.equal(s.ib.off,12);
        assert.deepEqual(trace('drawElements').map(v=>v[3]),[0,6,12,12]);
      } else assert.deepEqual(trace('drawArrays').map(v=>v[1]),[0,3,6,9]);
      const x = sub.prog.p.consts[0];       // forget what WebGL has: the card must still know the value
      x.c = null; x.i.fill(0);
      g.submit(1,Uint32Array.from(draw(0)));
      assert.deepEqual(colors,[1,2,3,3]);
    }
  });
  test('short constants, changed bias, instancing and feedback leave the inline uniform path', () => {
    const { g, gl, view, bind, s, send, trace } = stream(), colors = [];
    const change = v => [6<<16|12,1,0,v,0,0,0];
    gl.uniform4fv = (_,d,start,n) => colors.push([...new Uint32Array(d.buffer,d.byteOffset+start*4,n)]);
    send(change(7),direct(0,3),[3<<16|12,1,0,8],direct(3,3),change(9),direct(3,3,4,0,2));
    assert.deepEqual(colors,[[7,0,0,0],[8,0,0,0],[9,0,0,0]]);
    assert.equal(trace('drawArraysInstanced').length,1);
    g.create(4,{target:0,w:48}); s.ib = {r:4,off:0,size:2};
    send(direct(0,3,4,1),change(12),direct(0,3,4,1,1,2));
    assert.equal(trace('vertexAttribPointer').at(-1).at(-1),32);
    view(13,1); bind(13);
    let reflected=0; g.reflect=()=>reflected++;
    send(direct(0,3),change(14),direct(3,3));
    assert.equal(reflected,2);
  });
  test('same-format material switches reuse pipeline, bind new texture, and honor a recreated view', () => {
    const { g, sub, draw, trace, view, bind } = scene();
    sub.objs.set(3, { text: 'FRAG\nDCL OUT[0], COLOR\nDCL CONST[0]\nDCL SAMP[0]\n0: TEX OUT[0], CONST[0], SAMP[0], 2D\n1: END' });
    for (const id of [20,21]) {
      g.create(id, { target:2, w:4,h:4,levels:1,format:67 });
      view(id, id);
    }
    bind(20); draw();
    const pipeline=sub.prog;
    bind(21); draw();
    assert.equal(sub.prog,pipeline);
    assert.equal(trace('bindTexture').at(-1)[1],g.res.get(21).tex);
    view(21, 21, 0x600); draw();
    assert.notEqual(sub.prog,pipeline);
    assert.equal(trace('linkProgram').length,2);
  });
  test('fragmented buffer transfers bypass scratch, clip borders and track only copied bytes', () => {
    const { g, trace } = scene(), dst = g.res.get(2), box = {x:4,w:12};
    const src = { room:16, pages:[{a:24,n:8,o:0},{a:8,n:4,o:8},{a:40,n:4,o:12}] };
    g.u8.set(Uint8Array.from({length:64},(_,i)=>i));
    dst.data.fill(0); g.buffer(dst,'v'); g.stage.fill(33);
    g.upload(dst,0,box,0,0,src,6);
    assert.deepEqual([...dst.data.slice(4,14)],[30,31,8,9,10,11,40,41,42,43]);
    assert.equal(g.stage[0],33);
    g.buffer(dst,'v');
    assert.deepEqual(trace('bufferSubData').at(-1).slice(-2),[4,10]);
    assert.deepEqual([...g.mem(src,6,12)],[...dst.data.slice(4,14)]);
    g.upload(dst,0,{x:46,w:20},0,0,src,1);
    assert.deepEqual([...dst.data.slice(-2)],[25,26]);
    g.upload(dst,0,{x:0,w:1},0,0,null,0,Uint8Array.of(1,2,3,4));
    assert.deepEqual([...dst.data.slice(0,4)],[1,0,0,0]);
    assert.deepEqual([...g.gather([24,8,32,2,8,4,12,1,42,2],6)],[30,31,32,33,8,9,10,11,12,42,43]);
  });
  test('batches count the primitives of every draw for queries and end where a query does', () => {
    const { g, sub, send, trace } = stream(), result = [];
    g.result = (q, n) => result.push(n);
    const query = (id, type) => [4 << 16 | 9 << 8 | 1, id, type, 0, 0];
    const begin = id => [1 << 16 | 19, id], end = id => [1 << 16 | 20, id], get = id => [2 << 16 | 21, id, 1];
    send(query(20, 5), query(21, 6), query(22, 0));
    send(begin(20), begin(21), begin(22), direct(0,3), direct(3,6), direct(0,5,5), direct(5,4,5),
      direct(0,3,4,0,4), end(22), direct(9,3), end(20), direct(12,3), end(21), get(20), get(21));
    // 1 + 2 + 3 + 2 + 4 + 1 triangles, none of them written by transform feedback.
    assert.deepEqual(result, [13,0]);
    assert.deepEqual(trace('drawArrays'), [[4,0,9],[5,0,5],[5,5,4],[4,9,3],[4,12,3]]);
    assert.equal(trace('beginQuery').length, 1);
    assert.equal(trace('endQuery').length, 1);
    assert.equal(g.draws, 7);
  });
  test('transform feedback captures each draw on its own and draws what it has written', () => {
    const { g, gl, sub, s, send, trace } = stream();
    g.create(5, { target: 0, w: 1024 });
    // Mesa's shader command with one output of four numbers for buffer 0, then the target.
    const text = new Uint32Array(Uint8Array.from(Buffer.from(vert.padEnd(vert.length + 4 - vert.length % 4, '\0'))).buffer);
    send([5 + 6 + text.length << 16 | 4 << 8 | 1, 30, 0, text.length * 4, 0, 1, 4,0,0,0, 4 << 10, 0, ...text],
      [4 << 16 | 10 << 8 | 1, 31, 5, 0, 1024], [2 << 16 | 31, 30, 0], [2 << 16 | 25, 0, 31]);
    send(direct(0,3), direct(3,3), direct(6,3));
    assert.deepEqual(trace('drawArraysInstanced'), [[gl.TRIANGLES,0,3,1],[gl.TRIANGLES,3,3,1],[gl.TRIANGLES,6,3,1]]);
    assert.equal(trace('beginTransformFeedback').length, 3);
    assert.deepEqual(trace('copyBufferSubData').map(a => a.slice(2)), [[0,0,48],[0,48,48],[0,96,48]]);
    assert.equal(trace('drawArrays').length, 0);
    // The second draw takes its number of vertices from the target of that size: it must not join.
    send([2 << 16 | 31, 2, 0], [2 << 16 | 25, 0, 0]);
    const counted = direct(0,1); counted[12] = 1024;
    send(direct(0,3), counted, direct(3,3));
    assert.deepEqual(trace('drawArrays'), [[4,0,3],[4,0,9],[4,3,3]]);
  });
  test('material, vertex and index changes stay in one run until the state itself changes', () => {
    const { g, s, sub, gl, send, trace, view, bind } = stream();
    sub.objs.set(3, { text: 'FRAG\nDCL OUT[0], COLOR\nDCL CONST[0]\nDCL SAMP[0]\n0: TEX OUT[0], CONST[0], SAMP[0], 2D\n1: END' });
    for (const id of [20,21,22]) { g.create(id, { target: 2, w: 4, h: 4, levels: 1, format: id === 22 ? 1 : 67 }); view(id, id); }
    g.create(4, { target: 0, w: 96 }); g.create(6, { target: 0, w: 16 * 64 });
    bind(20); s.ib = { r: 4, size: 2, off: 0 };
    const set = id => [3 << 16 | 10, 1, 0, id], vertices = (r, off) => [3 << 16 | 6, 16, off, r];
    let setups = 0; const { raster } = g; g.raster = function (...a) { setups++; return raster.apply(this, a); };
    send(direct(0,3,4,1), set(21), direct(0,3,4,1), vertices(6, 32), direct(0,3,4,1), direct(0,3,4,1,1,2), set(20), direct(0,3,4,1,1,2));
    assert.equal(setups, 1);
    assert.equal(trace('drawElements').length, 5);
    assert.deepEqual(trace('bindTexture').slice(-3).map(a => a[1]), [20,21,20].map(id => g.res.get(id).tex));
    assert.deepEqual(trace('vertexAttribPointer').map(a => a.at(-1)), [0,32,64]);
    assert.deepEqual(s.vb, [{ stride: 16, off: 32, r: 6 }]);
    // Another channel order needs another shader; a picture of the target a copy before every draw.
    send(direct(0,3,4,1), set(22), direct(0,3,4,1));
    assert.equal(setups, 3);
    assert.equal(trace('linkProgram').length, 2);
    let copies = 0; g.reflect = () => copies++;
    view(23, 1);
    send(direct(0,3,4,1), set(23), direct(0,3,4,1), direct(0,3,4,1));
    assert.ok(copies >= 2);
    assert.equal(setups, 6);
    assert.equal(g.draws, 10);
  });
  test('texture feedback takes a snapshot before each draw and debug mode checks each draw', () => {
    const { g, gl, view, bind, send, trace } = stream();
    let snapshots = 0, checks = 0;
    view(8, 1); bind(8);
    g.reflect = () => snapshots++;
    send(direct(0,3), direct(3,3));
    assert.equal(snapshots, 2);
    bind(0); g.debug = true; gl.getError = () => { checks++; return 0; };
    send(direct(0,3), direct(3,3));
    assert.equal(checks, 2);
    assert.equal(trace('drawArrays').length, 4);
  });
  test('contiguous command pages share guest memory and fragmented submissions reuse aligned storage', () => {
    const { g } = scene();
    g.u8.set(Uint8Array.from({ length: 64 }, (_,i) => i));
    const view = g.gather([0,12,12,8], 4);
    assert.equal(view.buffer, g.u8.buffer);
    assert.equal(view.byteOffset, 4);
    assert.equal(view.length, 16);
    const split = g.gather([0,8,16,4], 4);
    assert.deepEqual([...split], [4,5,6,7,16,17,18,19]);
    assert.notEqual(split.buffer, view.buffer);
    const unaligned = g.gather([5,4], 0);
    assert.equal(unaligned.buffer, split.buffer);
    assert.deepEqual([...unaligned], [5,6,7,8]);
    assert.throws(() => g.gather([0,4,62,4], 0), /descriptor/);
    g.u32.set([0x207,0,0,0,1,0,8,0]);
    assert.throws(() => g.command([0,32,48,4], []), /command size/);
    g.u32[6] = 4;
    g.submit = (id, words) => assert.deepEqual([id,...words], [1,g.u32[12]]);
    g.command([0,32,48,4], []);
  });
  test('FPS counts transfers to the busiest WebGL window over the actual sample interval', () => {
    const code = source('worker'), part = code.slice(code.indexOf('const pics ='), code.indexOf('// ---- the screen'));
    const { pics, win, frameRate } = Function('m', part + '\nreturn {pics,win,frameRate};')({ gpu: { picture: id => id } });
    const canvas = { getContext: () => ({ transferFromImageBitmap() {} }) };
    pics.set(1, { c: canvas }); pics.set(2, { c: canvas }); pics.set(3, {});
    for (let i = 0; i < 30; i++) win.res(1, 1);
    for (let i = 0; i < 50; i++) win.res(2, 2);
    win.res(2, null); win.res(3, 3);
    assert.equal(frameRate(500), 100);
    assert.equal(frameRate(1000), 0);
    win.res(1, 1); frameRate(0);
    assert.equal(frameRate(1000), 0);
  });
  test('changing one constant slot leaves other shader uniforms in place', () => {
    const { send, trace } = stream();
    send(direct(0,3), [6 << 16 | 12, 1,1, 0,0,0,0], direct(3,3));
    assert.equal(trace('uniform4fv').length, 1);
    send([6 << 16 | 12, 1,0, 0,0,0,0], direct(6,3));
    assert.equal(trace('uniform4fv').length, 2);
  });
  test('uniform blocks cache empty, inline and ranged bindings and rebind on replacement', () => {
    const { g, sub, s, trace } = scene(), cb = s.cb[0];
    const x = { g: 0, b: 0, n: 16 }, p = { consts: [], blocks: [x] };
    const bind = () => { g.constants(sub, p); g.constants(sub, p); };
    bind();
    cb[0] = { d: new Float32Array(4) }; bind();
    x.n = 32; bind();
    assert.equal(trace('bindBufferBase').length, 2);
    assert.equal(g.ring.length, 1);
    g.create(4, { target: 0, w: 512 });
    cb[0] = { r: 4, off: 0, n: 32 }; bind();
    cb[0] = { r: 4, off: 256, n: 32 }; bind();
    x.n = 16; bind();
    g.touch(g.res.get(4), 256, 272); bind();
    g.create(4, { target: 0, w: 512 }); bind();
    assert.deepEqual(trace('bindBufferRange').map(a => a.slice(3)), [[0,32],[256,32],[256,16],[256,16]]);
    cb[0] = { r: 4, off: 4, n: 16 }; bind();
    g.touch(g.res.get(4), 4, 20); bind();
    assert.equal(trace('bindBufferBase').length, 4);
    g.rebuild(); bind();
    assert.equal(trace('bindBufferBase').length, 5);
  });
  test('recycling streaming uniforms keeps every active slot intact', () => {
    const { g, sub, s } = scene(), cb = s.cb[0];
    const p = { consts: [], blocks: [0,1].map(b => ({ g: 0, b, n: 16 })) };
    cb[0] = { d: new Float32Array(4) };
    for (let i = 0; i < 1024; i++) {
      cb[1] = { d: Float32Array.of(i,0,0,0) };
      g.constants(sub, p);
      assert.ok(cb[0].gl.b);
      assert.notEqual(cb[0].gl.b, cb[1].gl.b);
      assert.deepEqual(g.now.ub.map(x => x.b), [cb[0].gl.b,cb[1].gl.b]);
    }
    assert.equal(g.ring.length, 256);
  });
  test('repeated draws reuse uniforms and vertex bindings, changes and clears restore them', () => {
    const { g, s, sub, draw, trace } = scene();
    draw(); draw();
    assert.equal(trace('drawArrays').length, 2);
    for (const k of ['linkProgram', 'viewport', 'scissor', 'vertexAttribPointer', 'uniform4fv']) assert.equal(trace(k).length, 1, k);
    // A write that leaves the numbers as they are passes nothing on.
    g.touch(g.res.get(3), 0, 4); draw();
    assert.equal(trace('uniform4fv').length, 1);
    new Float32Array(g.res.get(3).data.buffer)[1] = .5;
    g.touch(g.res.get(3), 4, 8); draw();
    g.create(3, { target: 0, w: 16 }); draw();
    assert.equal(trace('uniform4fv').length, 3);
    g.clear(sub, 4, 12); draw();
    assert.deepEqual(trace('colorMask').slice(-2), [[true,true,true,true], [true,false,true,false]]);
    s.vp = [10,10,1,30,30,0]; s.sc = [1,2,7,9]; draw();
    assert.deepEqual(trace('viewport').at(-1), [20,20,20,20]);
    assert.deepEqual(trace('scissor').at(-1), [1,2,6,7]);
    g.rebuild(); draw();
    assert.equal(trace('linkProgram').length, 2);
  });
  test('instanced strips convert custom restart indices once and refresh on write', () => {
    const { g, s, w, trace, draw } = scene();
    g.create(4, { target: 0, w: 20 }); const r = g.res.get(4);
    r.data.set([1,0, 2,0, 7,0, 3,0], 1);
    s.ib = { r: 4, size: 2, off: 1 }; w.set([0,4,5,1,1,0,2,1,7]);
    draw(); draw();
    const uploads = () => trace('bufferData').filter(a => a[0] === g.gl.ELEMENT_ARRAY_BUFFER);
    assert.equal(uploads().length, 1);
    assert.deepEqual([...uploads()[0][1]], [1,2,0xffffffff,3]);
    r.data[1] = 9; g.touch(r, 1, 2); draw();
    assert.equal(uploads().length, 2);
    assert.deepEqual([...uploads()[1][1]], [9,2,0xffffffff,3]);
    assert.equal(trace('drawElementsInstanced').length, 3);
  });
  test('flat shading preserves strip winding and primitive boundaries', () => {
    const { g, s, sub, trace } = scene();
    g.create(4, { target: 0, w: 8 }); s.ib = { r: 4, size: 1, off: 0 };
    g.res.get(4).data.set([0,1,2,3,255,4,5,6]);
    g.turned(sub, { ins: [] }, 5, 0, 8, 1, 0, 0, true, false, true, 255);
    assert.deepEqual([...trace('bufferData').at(-1)[1]], [1,2,0,3,2,1,5,6,4]);
  });
  test('texture buffers batch full rows and keep the partial tail', () => {
    const { g, trace } = scene(), t = { unit: 0 };
    g.create(8, { target: 0, w: 4 * 8197 });
    const r = g.res.get(8), v = { fmt: 67, a: 1, b: 8196 };
    g.tbo(r, v, t); g.tbo(r, v, t);
    assert.deepEqual(trace('texSubImage2D').map(a => [a[3],a[4],a[5],a[8].byteOffset,a[8].byteLength]), [[0,4096,2,4,32768],[2,4,1,32772,16]]);
  });
  test('indexed draws reuse bindings across presentation and switch after resource replacement', () => {
    const { g, gl, s, draw, w, trace } = scene();
    const make = () => g.create(4, { target: 0, w: 6 });
    make(); s.ib = { r: 4, size: 2, off: 0 }; w[3] = 1;
    const binds = () => trace('bindBuffer').filter(x => x[0] === gl.ELEMENT_ARRAY_BUFFER);
    draw(); draw(); g.touch(g.res.get(4), 0, 2); draw();
    g.quad('vec4(1.)', {}, { fbo: null, w: 128, h: 128 }); draw();
    assert.equal(binds().length, 1);
    make(); draw();
    assert.equal(binds().length, 2);
    assert.notEqual(binds()[0][1], binds()[1][1]);
    assert.equal(trace('drawElements').length, 5);
  });
  test('raster state refreshes after a clear and on changes to guest state', () => {
    const { g, gl, sub, s, draw, trace } = scene();
    // The state has two parts, triangles with depth and blending. Count the draws that set either.
    let changes = 0, last = 0, draws = 0;
    for (const part of ['fixed', 'blending']) {
      const set = g[part];
      g[part] = function (...args) { if (last !== draws) { last = draws; changes++; } return set.apply(this, args); };
    }
    const again = () => { draws++; draw(); };
    sub.objs.get(4).discard = 1;
    again(); again();
    assert.equal(changes, 1);
    g.clear(sub, 0, 12); again();
    assert.equal(trace('enable').filter(([v]) => v === gl.RASTERIZER_DISCARD).length, 2);
    s.ref++; again();
    s.bcol = [1, 0, 0, 1]; again();
    sub.objs.set(4, { ...sub.objs.get(4), cull: 1 }); again();
    assert.equal(changes, 5);
    assert.deepEqual(trace('cullFace').at(-1), [gl.FRONT]);
  });
  test('buffer textures clip partial byte writes to a view and split only at row boundaries', () => {
    const { g, trace } = scene(), v = { fmt: 67, a: 2, b: 12292 }, t = { unit: 0 };
    g.create(12, { target: 0, w: 4 * 12300 });
    const r = g.res.get(12), upload = () => g.tbo(r, v, t);
    const rects = () => trace('texSubImage2D').map(a => [...a.slice(2, 6), a[8].byteOffset, a[8].byteLength]);
    upload(); const initial = rects();
    g.touch(r, 0, 8); upload();
    g.touch(r, (v.b + 1) * 4, r.w); upload();
    assert.deepEqual(rects(), initial);
    g.touch(r, 11, 12); upload();
    assert.deepEqual(rects().at(-1), [0,0,1,1,8,4]);
    g.touch(r, 8 + 4095 * 4 + 1, 8 + 8192 * 4 + 5);
    upload();
    assert.deepEqual(rects().slice(-3), [[4095,0,1,1,16388,4], [0,1,4096,1,16392,16384], [0,2,2,1,32776,8]]);
    // Of separate writes only what they changed, not the row between them.
    const before = rects().length;
    g.touch(r, 8 + 4095 * 4 + 1, 8 + 4096 * 4);
    g.touch(r, 8 + 8192 * 4, 8 + 8192 * 4 + 5);
    upload();
    assert.deepEqual(rects().slice(before), [[4095,0,1,1,16388,4], [0,2,2,1,32776,8]]);
    g.rebuild(); upload();
    assert.deepEqual(rects().slice(-initial.length), initial);
  });
  test('unaligned attributes update only overlapping vertices and skip stride padding', () => {
    const { g, gl, trace } = scene(), r = g.res.get(2);
    const pack = () => g.repack(r, 1, 9, g.fmts.vertex.get(28));
    const t = pack(); pack();
    assert.equal(trace('bufferData').length, 1);
    g.touch(r, 5, 10); pack();
    assert.equal(trace('bufferSubData').length, 0);
    r.data[12] = 99; g.touch(r, 12, 13);
    assert.equal(pack(), t);
    assert.deepEqual(trace('bufferSubData').at(-1), [gl.ARRAY_BUFFER, 4, r.data.slice(10, 14)]);
    g.touch(r, 13, 20); pack();
    assert.deepEqual(trace('bufferSubData').at(-1), [gl.ARRAY_BUFFER, 4, Uint8Array.of(...r.data.slice(10,14), ...r.data.slice(19,23))]);
  });
  test('texture writes restore unit zero after sampling another unit', () => {
    const { g, gl, trace } = scene(), r = g.res.get(1);
    g.bind(1, r.t, {});
    const box = { x: 0, y: 0, z: 0, w: 1, h: 1, d: 1 };
    g.write(r, 0, box, g.layout(r, 0, box, 4, 0), new Uint8Array(4));
    assert.deepEqual(trace('activeTexture').slice(-2), [[gl.TEXTURE0 + 1], [gl.TEXTURE0]]);
    assert.equal(trace('bindTexture').length, 2);
  });
  test('integer texture readback preserves packed and full-width color channels', () => {
    const { g, gl } = scene(), box = { x: 0, y: 0, z: 0, w: 2, h: 1, d: 1 };
    const pixels = [1023, 2, 512, 3, 0, 77, 42, 1];
    let dest;
    gl.readPixels = (x, y, w, h, fmt, type, out) => { assert.equal(fmt, gl.RGBA_INTEGER); dest = out; out.set(pixels); };
    function read(format) {
      g.create(7, { target: 2, w: 2, h: 1, levels: 1, format });
      return g.read(g.res.get(7), 0, box);
    }
    for (const fmt of [225, 253]) assert.deepEqual([...new Uint32Array(read(fmt).buffer)], [0xe0000bff, 0x42a13400]);
    const raw = read(196);
    assert.equal(dest.buffer, raw.buffer);
    assert.deepEqual([...new Uint32Array(raw.buffer)], pixels);
  });
  test('padded texture layers and packed formats preserve pixels', () => {
    const { g, gl, trace } = scene(), box = { x: 0, y: 0, z: 0, w: 2, h: 2, d: 2 };
    g.create(4, { target: 3, w: 2, h: 2, d: 2, levels: 1, format: 64 });
    const r = g.res.get(4), data = Uint8Array.of(1,2,0,3,4,0,0,5,6,0,7,8);
    g.write(r, 0, box, g.layout(r, 0, box, 3, 7), data);
    assert.deepEqual([...trace('texSubImage3D').at(-1).at(-1)], [1,2,3,4,5,6,7,8]);
    const b = { ...box, d: 1 }; g.create(5, { target: 2, w: 2, h: 2, levels: 1, format: 5 });
    const c = g.res.get(5), pixels = new Uint16Array([0x8000,0xffff,1,2]);
    g.write(c, 0, b, g.layout(c, 0, b, 0, 0), new Uint8Array(pixels.buffer));
    assert.deepEqual([...trace('texSubImage2D').at(-1).at(-1)], [1,65535,2,4]);
    assert.equal(pixels[0], 0x8000);
    assert.ok(!trace('pixelStorei').some(a => a[0] === gl.UNPACK_ROW_LENGTH));
  });
  test('software framebuffer initializes every pixel and updates only the changed rectangle', () => {
    const { data, draw, paints } = screen(5, 3, 7);
    data.fill(1); draw(); draw();
    assert.equal(paints.length, 1);
    assert.deepEqual([...paints[0][0].data.slice(0,4)], [0,0,1,255]);
    data[5] = 123; draw(); assert.equal(paints.length, 1);
    data[9] = 0x123456; draw();
    assert.deepEqual(paints.at(-1).slice(3), [2,1,1,1]);
    assert.deepEqual([...paints[1][0].data.slice(28,32)], [18,52,86,255]);
    data[0] = 0; data[18] = 0; draw();
    assert.deepEqual(paints.at(-1).slice(3), [0,0,5,3]);
  });
  test('constant attributes decode packed, signed and half-float channels', () => {
    const { g, trace } = scene(), r = g.res.get(2), view = new DataView(r.data.buffer);
    const get = n => { g.touch(r, 0, 16); g.constant(0, g.fmts.vertex.get(n), r, 0); return trace('vertexAttrib4f').at(-1).slice(1); };
    view.setUint32(0, (3 << 30) | (512 << 10) | 1023, true);
    assert.deepEqual(get(8), [1,512/1023,0,1]);
    assert.deepEqual(get(123), [1023,512,0,3]);
    view.setUint32(0, (2 << 30) | (511 << 20) | 512, true);
    assert.deepEqual(get(173), [-1,0,1,-1]);
    r.data.set([128,127,0,255]);
    assert.deepEqual(get(77), [-1,1,0,-1/127]);
    new Uint16Array(r.data.buffer).set([0x3c00,0xc000,1,0x8000]);
    assert.deepEqual(get(94), [1,-2,2 ** -24,-0]);
  });
  test('texture view changes select a new shader, including reused resource IDs', () => {
    const { g, sub, trace, draw, view: make, bind } = scene();
    sub.objs.set(3, { id: 3, text: 'FRAG\nDCL OUT[0], COLOR\nDCL CONST[0]\nDCL SAMP[0]\n0: TEX OUT[0], CONST[0], SAMP[0], 2D\n1: END' });
    const texture = format => g.create(12, { target: 2, w: 4, h: 4, levels: 1, format });
    const view = sw => make(8, 12, sw);
    texture(67); view(0x688); bind(8);
    draw(); draw(); assert.equal(trace('linkProgram').length, 1);
    texture(1); draw(); assert.equal(trace('linkProgram').length, 2);
    view(0x600); draw(); assert.equal(trace('linkProgram').length, 3);
    texture(67); view(0x688); draw(); assert.equal(trace('linkProgram').length, 3);
  });
  test('presentation uses a filled quad and leaves vertex bindings intact', () => {
    const { g, sub, draw, trace } = scene(), modes = [];
    g.pmode = { FILL_WEBGL: 1, LINE_WEBGL: 2, polygonModeWEBGL: (_, mode) => modes.push(mode) };
    sub.objs.get(4).fill = 1;
    draw();
    g.quad('vec4(1.)', {}, { fbo: null, w: 128, h: 128 });
    draw();
    assert.deepEqual(modes, [2,1,2]);
    assert.equal(trace('vertexAttribPointer').length, 1);
    assert.deepEqual(trace('bindVertexArray').slice(-2), [[null],[g.vao]]);
    assert.equal(trace('viewport').length, 3);
  });
}
