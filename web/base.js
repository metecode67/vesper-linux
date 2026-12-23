// Small helpers, the settings, and where the disk is kept.
const $ = (s, r = document) => r.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) if (v === undefined) continue; else if (k === 'class') e.className = v; else if (k === 'html') e.innerHTML = v; else if (k === 'style') e.style.cssText = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k in e && k !== 'list') e[k] = v; else e.setAttribute(k, v);
  e.append(...kids.flat().filter(k => k != null && k !== false));
  return e;
};
const enc = new TextEncoder(), dec = new TextDecoder();
const mb = n => n >= 1e9 ? (n / 1e9).toFixed(2) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : n >= 1e3 ? Math.round(n / 1e3) + ' kB' : Math.round(n) + ' B';
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const wait = ms => new Promise(f => setTimeout(f, ms));
const html = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const sh = s => /^[\w./:@%+=-]+$/.test(s) ? s : "'" + s.replace(/'/g, `'\\''`) + "'";
const base64 = b => { let s = ''; for (let i = 0; i < b.length; i += 32766) s += btoa(String.fromCharCode(...b.subarray(i, i + 32766))); return s; };
const HOME = '/root', DESKTOP = HOME + '/Desktop', TRASH = HOME + '/.local/share/Trash/files';
const pristineHead = document.head.innerHTML;

// ------------------------------------------------------------- settings
const defaults = { memory: 0, keep: true, relay: '', corsProxy: '', font: 14, fb: '1024x768', cmdline: '', crisp: false, wall: 'dusk', theme: 'dark', keys: 'auto', sharp: false, volume: 100, view: 'icons', hidden: false, sort: 'name', down: false, zoom: 2, tree: true };
let cfg = { ...defaults };
try { cfg = { ...defaults, ...JSON.parse(localStorage.getItem('vesper') || '{}') }; } catch {}
const saveCfg = () => { try { localStorage.setItem('vesper', JSON.stringify(cfg)); } catch {} };
const memoryMB = () => cfg.memory || (navigator.deviceMemory && navigator.deviceMemory < 4 ? 512 : 1024);

// ------------------------------------------------------------- payload
// seven bits to a character, see text7() in tools/mkhtml.js
function unpack(t, n) {
  const enc = new TextEncoder(), r = new Uint8Array(n), C = 1 << 19, b = new Uint8Array(2 * C); let o = 0, acc = 0, bits = 0;
  for (let at = 0; at < t.length; at += C) {
    const l = enc.encodeInto(t.slice(at, at + C), b).written; let i = 0;
    while (i < l) {
      if (!bits && i + 8 <= l) {        // eight characters are seven bytes
        const c = b[i], d = b[i + 1], e = b[i + 2], f = b[i + 3], g = b[i + 4], h = b[i + 5], j = b[i + 6], k = b[i + 7];
        if ((c | d | e | f | g | h | j | k) < 128) {
          const x = c << 21 | d << 14 | e << 7 | f, y = g << 21 | h << 14 | j << 7 | k;
          r[o] = x >> 20; r[o + 1] = x >> 12; r[o + 2] = x >> 4; r[o + 3] = x << 4 | y >> 24; r[o + 4] = y >> 16; r[o + 5] = y >> 8; r[o + 6] = y; o += 7; i += 8; continue;
        }
      }
      let c = b[i++]; if (c === 0xc2) { c = b[i++]; c = c === 0x80 ? 0 : c === 0x81 ? 13 : 60; }
      acc = (acc & 127) << 7 | c; bits += 7;
      if (bits >= 8) { bits -= 8; r[o++] = acc >> bits; }
    }
  }
  return r;
}
// the big one, in several pieces at the same time -> [Uint8Array...], all but the last equally long
async function payloadParts(id) {
  const s = document.getElementById(id); if (!s.dataset.n) return [payload(id)];
  const t = s.textContent, n = +s.dataset.n, k = clamp((navigator.hardwareConcurrency || 2), 1, 4), chars = Math.ceil(t.length / k / 8) * 8, bytes = chars / 8 * 7;
  const src = URL.createObjectURL(new Blob([unpack.toString(), ';onmessage=e=>{const r=unpack(e.data.t,e.data.n);postMessage(r,[r.buffer])}'], { type: 'text/javascript' }));
  const part = i => [t.slice(i * chars, (i + 1) * chars), Math.min(bytes, n - i * bytes)];
  const jobs = Array.from({ length: k - 1 }, (_, i) => new Promise((ok, no) => { const w = new Worker(src), [a, l] = part(i + 1); w.onmessage = e => { ok(e.data); w.terminate(); }; w.onerror = no; w.postMessage({ t: a, n: l }); }));
  await wait(0); const r = [unpack(...part(0)), ...await Promise.all(jobs)]; URL.revokeObjectURL(src); return r;
}
const payload = id => {
  const s = document.getElementById(id);
  if (!s) return null;
  if (s.dataset.n) return unpack(s.textContent, +s.dataset.n);
  const t = s.textContent.trim();
  if (!t) return null;
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(t);
  const b = atob(t), r = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) r[i] = b.charCodeAt(i);
  return r;
};
const inflate = async b => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
const deflate = async b => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
const save = (name, parts, type = 'application/octet-stream') => { const a = el('a', { href: URL.createObjectURL(new Blob(parts, { type })), download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); };

// ------------------------------------------------------------- the stored disk
const BLOCK = 65536;
// All pages opened from files share one storage area: a page that was saved with a machine inside has a disk of its own there.
const diskName = 'vesper' + ($('#p-disk').dataset.id ? '-' + $('#p-disk').dataset.id : '');
const store = {
  db: null,
  async open() {
    if (this.db) return this.db;
    return this.db = await new Promise((ok, no) => {
      const r = indexedDB.open(diskName, 1);
      r.onupgradeneeded = () => r.result.createObjectStore('disk');
      r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); r.onblocked = () => no(new Error('blocked'));
    });
  },
  async load() {
    const db = await this.open();
    return new Promise((ok, no) => {
      const out = new Map(), t = db.transaction('disk'), c = t.objectStore('disk').openCursor();
      c.onsuccess = () => { const x = c.result; if (x) { out.set(x.key, new Uint8Array(x.value)); x.continue(); } else ok(out); };
      c.onerror = () => no(c.error);
    });
  },
  async put(blocks) {
    const db = await this.open();
    return new Promise((ok, no) => {
      const t = db.transaction('disk', 'readwrite', { durability: 'relaxed' }), s = t.objectStore('disk');
      for (const [i, b] of blocks) if (b) s.put(b.buffer, i); else s.delete(i);
      t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error || new Error('aborted'));
    });
  },
  async clear() { const db = await this.open(); return new Promise((ok, no) => { const t = db.transaction('disk', 'readwrite'); t.objectStore('disk').clear(); t.oncomplete = ok; t.onerror = () => no(t.error); }); },
};
// Block list <-> bytes: u32 "VSPR", u32 disk size in MiB, then { u32 index, 64 KiB }...
function packDisk(blocks, size) {
  const r = new Uint8Array(8 + blocks.length * (4 + BLOCK)), v = new DataView(r.buffer);
  v.setUint32(0, 0x56535052); v.setUint32(4, size / 1048576);
  blocks.forEach(([i, b], k) => { v.setUint32(8 + k * (4 + BLOCK), i); r.set(b, 12 + k * (4 + BLOCK)); });
  return r;
}
function unpackDisk(r) {
  const v = new DataView(r.buffer, r.byteOffset, r.length), out = new Map();
  if (v.getUint32(0) !== 0x56535052) throw new Error('not a Vesper disk');
  for (let p = 8; p + 4 + BLOCK <= r.length; p += 4 + BLOCK) out.set(v.getUint32(p), r.slice(p + 4, p + 4 + BLOCK));
  return { size: v.getUint32(4) * 1048576, blocks: out };
}
