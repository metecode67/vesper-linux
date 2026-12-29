// Packages for /dev/unpack (arch/wasm/drivers/unpack.c).  Linux has one processor, but the browser has more: so workers load and
// unpack several archives at the same time (web/unpack.c), hash what comes out, and the machine only has to write it to its disk.
// They also look up what a program consists of: HASH+HASH.closure is the descriptions of these parts and of all that they need,
// and HASH.ls the list of the files in one.  Archives that are packed in another way (.zst) arrive as they are.
const unpackWorker = () => {
  const sleep = ms => new Promise(f => setTimeout(f, ms)), over = (e, status) => Object.assign(e, { over: true, status });
  // What is at an address, piece by piece.  A connection that breaks or falls silent is made again, and goes on where it was; only two
  // minutes without anything new are the end, and the time that the machine takes to write it does not count.  Not every browser lets a page ask for the rest of a file: then what is known is skipped.
  async function* load(url, go = () => {}, part = true) {          // part: false where the server may pack the answer, because then it counts other bytes
    const parts = part, patience = part ? 120e3 : 30e3; let at = 0, wait = 250, last = Date.now(), all = 0;
    for (;;) {
      const stop = new AbortController(); let timer = 0, from = null, first = true; const soon = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), 30e3); };
      try {
        soon(); const r = await fetch(url, { signal: stop.signal, ...(at && part ? { headers: { Range: `bytes=${at}-` } } : {}) });
        if (!r.ok) { const e = new Error(`the server answers ${r.status}`); throw r.status < 500 && r.status !== 408 && r.status !== 429 && r.status !== 416 ? over(e, r.status) : e; }
        let skip = r.status === 206 ? 0 : at; if (!at) all = +r.headers.get('content-length') || 0; from = r.body.getReader();
        for (;;) {
          soon(); const { done, value } = await from.read(); clearTimeout(timer); go();
          if (done) { if (!r.headers.get('content-encoding') && at < all) throw new Error('it was cut off'); return; }
          first = false; if (skip >= value.length) { skip -= value.length; continue; } const v = value.subarray(skip); skip = 0; at += v.length; last = Date.now(); wait = 250; yield v; last = Date.now();
        }
      } catch (e) { if (e.over || Date.now() - last > patience) throw e; if (first && at) part = parts && !part; } finally { clearTimeout(timer); if (from) from.cancel().catch(() => {}); }
      await sleep(wait); wait = Math.min(wait * 2, 8000); go();
    }
  }
  const known = new Map();                               // descriptions never change
  async function closure(j, base, roots) {
    const enc = new TextEncoder(), dec = new TextDecoder(), seen = new Set(roots), todo = [...roots]; let n = 0, all = 0, bad = null;
    await new Promise(ok => {
      const next = () => {
        if (j.stopped) bad = new Error('stopped'); if ((bad || !todo.length) && !n) { ok(); return; }
        while (!bad && todo.length && n < 60) { const h = todo.shift(); n++; one(h).catch(e => { bad = e; }).then(() => { n--; next(); }); }
      };
      const one = async h => {
        let t = known.get(h);
        if (t === undefined) { const l = []; try { for await (const b of load(`${base}${h}.narinfo`, undefined, false)) l.push(b); } catch (e) { if (e.status !== 404 && e.status !== 403) throw e; } t = dec.decode(l.length === 1 ? l[0] : new Uint8Array(await new Blob(l).arrayBuffer())); if (t.startsWith(`StorePath: /nix/store/${h}-`) && /\nSig: \S+\n$/.test(t)) known.set(h, t); }
        const b = enc.encode(`${h} ${enc.encode(t).length}\n${t}\n`); all += b.length; postMessage({ id: j.id, b, packed: all }, [b.buffer]);
        for (const x of (/^References: (.*)$/m.exec(t) || ['', ''])[1].split(' ')) { const r = x.slice(0, 32); if (r.length === 32 && !seen.has(r)) { seen.add(r); todo.push(r); } }
      };
      next();
    });
    if (bad) throw bad; postMessage({ id: j.id, packed: all, sha: new Uint8Array(32) });
  }
  async function files(j, url) {         // as they are
    const zst = /\.zst$/.test(url), go = () => { if (j.stopped) throw over(new Error('stopped')); }; let packed = 0;
    try { for await (const v of load(url, go, zst)) for (let i = 0; i < v.length; i += 1 << 18) { const b = v.slice(i, i + (1 << 18)); while (j.credit < b.length) { await new Promise(f => { j.wake = f; }); go(); } j.credit -= b.length; packed += b.length; postMessage({ id: j.id, b, packed }, [b.buffer]); } } catch (e) { if (zst || e.status !== 404 && e.status !== 403) throw e; }
    postMessage({ id: j.id, packed, sha: new Uint8Array(32) });
  }
  let mod = null; const jobs = new Map(), spare = [];      // most of the time an archive waits for the network, so each worker has several
  async function job(j, url) {
    const { id } = j, c = /^(.*\/)([0-9a-z+]+)\.closure$/.exec(url); if (c || /\.(ls|zst)$/.test(url)) { try { if (c) await closure(j, c[1], c[2].split('+')); else await files(j, url); } catch (e) { postMessage({ id, err: String(e && e.message || e) }); } jobs.delete(id); return; }
    const x = spare.pop() || new WebAssembly.Instance(mod, {}).exports, bytes = (what, n) => new Uint8Array(x.memory.buffer, x.at(what), n), go = () => { if (j.stopped) throw over(new Error('stopped')); };
    try {
      if (!x.start()) throw new Error('no memory');
      let packed = 0, state = 0; const give = async () => { const n = x.made(); if (!n) return; const b = bytes(1, n).slice(); x.taken(); while (j.credit < n) { await new Promise(f => { j.wake = f; }); go(); } j.credit -= n; postMessage({ id, b, packed }, [b.buffer]); };
      for await (const value of load(url, go)) {
        for (let i = 0; i < value.length; i += 65536) {
          if (state === 2) throw new Error('something follows its end');
          const p = value.subarray(i, i + 65536); bytes(0, p.length).set(p); x.more(p.length); packed += p.length; while ((state = x.run()) === 1) await give(); if (state < 0) throw new Error('it is damaged');
        }
      }
      if (state !== 2) throw new Error('it was cut off');
      await give(); x.finish(); postMessage({ id, packed, sha: bytes(2, 32).slice() });
    } catch (e) { postMessage({ id, err: String(e && e.message || e) }); }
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
    if (!/^https?:\/\/[^/]+\/.*\.(xz|zst|closure|ls)$/.test(url)) return -1;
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
