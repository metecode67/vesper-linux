// node --test tests/machine.js
'use strict';
const { Machine, IRQ } = require('../web/machine');
const { test } = require('node:test');
const assert = require('node:assert/strict');

function machine(t) {
  const m = new Machine({ memoryMB: 64 });
  m.pendingPtr = 32;
  m.x = { wasm_input_ring: () => 8192, wasm_console_ring: () => 16384, wasm_ctl_ring: () => 32768, wasm_net_ring: () => 262144 };
  t.after(() => { m.halted = true; m.chan.port1.close(); m.chan.port2.close(); });
  return m;
}
test('console wraps, blocks and preserves queued input', t => {
  const m = machine(t), r = 16384/4, base = 16384+28, waiting = () => (m.conq[0] || []).flatMap(b => [...b]);
  m.u32[r] = m.u32[r+1] = 0xfffffffe;
  m.consoleInput(0, Uint8Array.of(1,2,3,4));
  assert.equal(m.u32[r], 2);
  assert.deepEqual([...m.u8.slice(base+4094,base+4096)], [1,2]);
  assert.deepEqual([...m.u8.slice(base,base+2)], [3,4]);
  const paste = Uint8Array.from({length:4100}, (_,i) => i);
  m.consoleInput(0,paste);
  m.consoleInput(0,Uint8Array.of(9,8,7));
  assert.deepEqual(waiting(), [252,253,254,255,0,1,2,3,9,8,7]);
  assert.equal(m.u32[r],4094);
  m.u32[r+1] = m.u32[r]; m.pumpConsole(0);
  assert.equal(m.u32[r],4105);
  assert.deepEqual([...m.u8.slice(base,base+9)], [254,255,0,1,2,3,9,8,7]);
  assert.deepEqual(waiting(), []);
  assert.ok(m.u32[8] & 1 << IRQ.CONSOLE);
});
test('input packets reserve SYN_REPORT before publishing, including at u32 rollover', t => {
  const m = machine(t), r = 8192/4;
  m.u32[r] = 0xffffffff; m.u32[r+1] = 0xfffffe00;
  const events = [[2,0,-3],[2,1,7]];
  m.input(1,events);
  assert.equal(m.u32[r],0xffffffff);
  assert.equal(m.u32[8],0);
  m.u32[r+1] = m.u32[r]; m.input(1,events);
  assert.equal(m.u32[r],2);
  assert.deepEqual([...m.u32.slice(r+2+511*3,r+2+512*3)], [131073,0,0xfffffffd]);
  assert.deepEqual([...m.u32.slice(r+2,r+8)], [131073,1,7,1,0,0]);
  assert.ok(m.u32[8] & 1 << IRQ.INPUT);
});
test('control rings cache only live pointers and observe driver state', t => {
  const m = machine(t), r = 32768/4;
  let ctl = 0;
  m.x.wasm_ctl_ring = () => ctl++ ? 32768 : 0;
  const msg = Uint8Array.of(1,2,3,4,5,6,7);
  assert.ok(!m.ctlInput(msg,1));
  m.u32[r] = m.u32[r+1] = 0xfffffff8; m.u32[r+2] = 1;
  assert.ok(m.ctlInput(msg,1));
  assert.deepEqual([...m.u8.slice(32768+16,32768+19)], [5,6,7]);
  assert.equal(m.u32[r],4);
  assert.equal(m.ctlUnread(1),true);
  m.u32[r+2] = 0; assert.ok(!m.ctlInput(msg,1));
  assert.equal(ctl,2);
});
test('frames for the network: whole at the end of the ring, up to 64 KB, lost while the interface is down', t => {
  const m = machine(t), n = 262144/4, R = 1048576, msg = Uint8Array.of(1,2,3,4,5,6,7);
  assert.ok(m.netInput(msg,true)); assert.equal(m.u32[n],0);
  m.u32[n+2] = 1; m.u32[n] = m.u32[n+1] = R-8;
  assert.ok(m.netInput(msg,true));
  assert.equal(m.u32[n+4+(R-8)/4],0xffffffff);
  assert.equal(m.u32[n+4],7); assert.deepEqual([...m.u8.slice(262144+20,262144+27)],[...msg]);
  assert.equal(m.u32[n],R+12); assert.equal(m.u32[n+3],1);
  let k = 0; while (m.netInput(new Uint8Array(65536))) k++;
  assert.equal(k,15); m.u32[n+1] = m.u32[n]; assert.ok(m.netInput(new Uint8Array(65536)));
});
test('JIT allocations reuse released slots before growing another table segment', t => {
  const m = machine(t);
  const code = Uint8Array.of(0,97,115,109,1,0,0,0,1,4,1,96,0,0,3,2,1,0,7,5,1,1,102,0,0,10,4,1,2,0,11);
  m.u8.set(code,4096); m.table = new WebAssembly.Table({ element: 'anyfunc', initial: 20 });
  const compile = () => m.jitCompile(4096,code.length);
  for (let i=20;i<84;i++) assert.equal(compile(),i);
  m.imports().env.host_jit_free(24);
  assert.equal(compile(),24);
  assert.equal(m.table.length,84);
  assert.equal(compile(),84);
  assert.equal(typeof m.table.get(24),'function');
});
test('snapshot bitmap handles word boundaries, zero pages, sparse runs and a short last word', t => {
  const m = machine(t), map = 1<<20, pages = 101;
  m.table = { length: 1 };
  for (const page of [0,1,2,31,32,33,35,63,64,65,68,98,99,100,101]) m.u32[page*1024+1023] = page+1;
  for (const page of [1,33,65,98]) m.u8[map+(page>>3)] |= 1 << (page&7);
  const image = m.image(map,pages);
  assert.deepEqual(image.state.runs,[0,1,2,1,31,2,35,1,63,2,68,1,99,2]);
  assert.equal(image.state.used,10*4096);
  assert.equal([...image.data()].reduce((n,b) => n+b.length,0),image.state.used);
});
