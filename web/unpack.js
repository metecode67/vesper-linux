// Packages for /dev/unpack (arch/wasm/drivers/unpack.c).  Linux has one processor, but the browser has more: so workers load and
// unpack several archives at the same time (web/unpack.c), hash what comes out, and the machine only has to write it to its disk.
const unpackWorker = () => {
  let mod = null; const jobs = new Map(), spare = [];      // most of the time an archive waits for the network, so each worker has several
  async function job(j, url) {
    const { id } = j, x = spare.pop() || new WebAssembly.Instance(mod, {}).exports, bytes = (what, n) => new Uint8Array(x.memory.buffer, x.at(what), n), go = () => { if (j.stopped) throw new Error('stopped'); }; let from = null;
    try {
      const r = await fetch(url); if (!r.ok) throw new Error(`the server answers ${r.status}`); from = r.body.getReader(); if (!x.start()) throw new Error('no memory');
      let packed = 0, state = 0; const give = async () => { const n = x.made(); if (!n) return; const b = bytes(1, n).slice(); x.taken(); while (j.credit < n) { await new Promise(f => { j.wake = f; }); go(); } j.credit -= n; postMessage({ id, b, packed }, [b.buffer]); };
      for (;;) {
        const { done, value } = await from.read(); if (done) break; go();
        for (let i = 0; i < value.length; i += 65536) {
          if (state === 2) throw new Error('something follows its end');
          const p = value.subarray(i, i + 65536); bytes(0, p.length).set(p); x.more(p.length); packed += p.length; while ((state = x.run()) === 1) await give(); if (state < 0) throw new Error('it is damaged');
        }
      }
      if (state !== 2) throw new Error('it was cut off');
      await give(); x.finish(); postMessage({ id, packed, sha: bytes(2, 32).slice() });
    } catch (e) { if (from) from.cancel().catch(() => {}); postMessage({ id, err: String(e && e.message || e) }); }
    jobs.delete(id); if (x.memory.buffer.byteLength < 32 << 20) spare.push(x);
  }
  onmessage = ({ data: d }) => {
    if (d.wasm) { mod = new WebAssembly.Module(d.wasm); return; }
    if (d.url) { const j = { id: d.id, credit: d.credit, wake: null, stopped: false }; jobs.set(d.id, j); job(j, d.url); return; }
    const j = jobs.get(d.id); if (!j) return; if (d.credit) j.credit += d.credit; else j.stopped = true; const f = j.wake; j.wake = null; if (f) f();
  };
};
class Unpacker {
  static AHEAD = 8 << 20; static EACH = 6;       // so much of each archive may wait here unpacked; so many has a worker at the same time
  constructor({ wasm, irq, log }) { Object.assign(this, { wasm, irq, log, jobs: new Map(), next: 1, workers: [], queue: [], most: Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)) }); }
  open(url) {
    if (!/^https?:\/\/[^/]+\/.*\.xz$/.test(url)) return -1;
    const j = { id: this.next++, url: url.replace(/^http:/, 'https:'), parts: [], at: 0, packed: 0, sha: null, err: null, taken: 0, w: null }; this.jobs.set(j.id, j); this.queue.push(j); this.pump(); return j.id;
  }
  pump() {
    while (this.queue.length) {
      let w = this.workers.reduce((a, b) => !a || b.jobs.size < a.jobs.size ? b : a, null);
      if ((!w || w.jobs.size) && this.workers.length < this.most) {
        this.src ||= URL.createObjectURL(new Blob([`(${unpackWorker})()`], { type: 'text/javascript' })); w = new Worker(this.src); w.jobs = new Set(); this.workers.push(w); w.onmessage = e => this.got(w, e.data); w.postMessage({ wasm: this.wasm });
        w.onerror = e => { this.log(`unpack: ${e.message}`); this.workers = this.workers.filter(x => x !== w); w.terminate(); for (const id of [...w.jobs]) this.got(w, { id, err: 'its worker failed' }); };
      }
      if (w.jobs.size >= Unpacker.EACH) return;
      const j = this.queue.shift(); j.w = w; w.jobs.add(j.id); w.postMessage({ id: j.id, url: j.url, credit: Unpacker.AHEAD });
    }
  }
  got(w, d) {
    const j = this.jobs.get(d.id); if (d.packed && j) j.packed = d.packed;
    if (d.b) { if (j) j.parts.push(d.b); } else { w.jobs.delete(d.id); if (j) { j.w = null; j.sha = d.sha || null; j.err = d.err || null; if (d.err) this.log(`unpack: ${j.url}: ${d.err}`); } this.pump(); }
    if (j) this.irq();
  }
  // -> bytes, 0: that was all, -1: not yet, -2: it failed
  read(id, to) {
    const j = this.jobs.get(id); if (!j) return -2; let n = 0;
    while (n < to.length && j.parts.length) { const p = j.parts[0], k = Math.min(p.length - j.at, to.length - n); to.set(p.subarray(j.at, j.at + k), n); n += k; j.at += k; if (j.at === p.length) { j.parts.shift(); j.at = 0; } }
    if (n) { j.taken += n; if (j.taken >= 1 << 20 && j.w) { j.w.postMessage({ id, credit: j.taken }); j.taken = 0; } return n; }
    return j.sha ? 0 : j.err ? -2 : -1;
  }
  packed(id) { const j = this.jobs.get(id); return j ? j.packed : 0; }
  sha(id) { const j = this.jobs.get(id); return j && j.sha; }
  close(id) { const j = this.jobs.get(id); if (!j) return; this.jobs.delete(id); const i = this.queue.indexOf(j); if (i >= 0) this.queue.splice(i, 1); if (j.w) j.w.postMessage({ id }); }
}
