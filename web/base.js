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
const defaults = { memory: 0, disk: 0, keep: true, relay: '', corsProxy: '', font: 14, fb: '1024x768', cmdline: '', crisp: false, wall: 'dusk', theme: 'dark', told: false, keys: 'auto', sharp: false, volume: 100, view: 'icons', hidden: false, sort: 'name', down: false, zoom: 2, tree: true };
let cfg = { ...defaults };
try { cfg = { ...defaults, ...JSON.parse(localStorage.getItem('vesper') || '{}') }; } catch {}
const saveCfg = () => { try { localStorage.setItem('vesper', JSON.stringify(cfg)); } catch {} };
const autoMB = navigator.deviceMemory && navigator.deviceMemory < 4 ? 512 : 1024, memoryMB = () => cfg.memory || autoMB;
const GIB = 2 ** 30, MAXDISK = 64;        // the device always has that many GB; the file system on it has the size that was asked for
const gb = m => m < 1024 ? m + ' MB' : (m / 1024).toFixed(m % 1024 ? 2 : 0).replace(/0$/, '') + ' GB';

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
// A Claude artifact may not hold a disk image, so the page for one (ARTIFACT=1, tools/mkhtml.js) comes without the system and takes
// it out of a vesper.html that the user picks.  The frame around it reaches no other site and saves files only in its own way.
const HOSTED = document.getElementById('p-root').dataset.src === 'pick';
// A page on a web server (SITE=1) has the system in files next to it, and loads them on the first visit.
const REMOTE = !HOSTED && !!document.getElementById('p-root').dataset.src;
const systemId = HOSTED ? VERSION : document.getElementById('p-root').dataset.build;
const remoteSize = () => ['kernel', 'root', 'initrd', 'disk'].flatMap(k => document.getElementById('p-' + k).dataset.src.split(' ')).reduce((n, x) => n + +x.split(':')[1], 0);
async function loadSystem(tell) {
  const out = { version: systemId }, jobs = []; let n = 0, all = 0;
  const part = async (src, size) => {
    const r = await fetch(src); if (!r.ok) throw new Error(`${src}: ${r.status}`);
    const b = new Uint8Array(size), from = r.body.getReader(); let at = 0;
    for (;;) { const { done, value } = await from.read(); if (done) break; if (at + value.length > size) throw new Error(`${src} is not the file it should be`); b.set(value, at); at += value.length; n += value.length; tell(n, all); }
    if (at !== size) throw new Error(`${src} was cut off`);
    return b;
  };
  for (const k of ['kernel', 'root', 'initrd', 'disk']) {
    const l = document.getElementById('p-' + k).dataset.src.split(' ').map(x => x.split(':')); for (const x of l) all += +x[1];
    jobs.push(Promise.all(l.map(([f, s]) => part(f, +s))).then(b => { out[k] = new Blob(b); }));
  }
  await Promise.all(jobs); return out;
}
const systemDB = f => new Promise((ok, no) => {
  const r = indexedDB.open('vesper-system', 1); r.onupgradeneeded = () => r.result.createObjectStore('system'); r.onerror = () => no(r.error);
  r.onsuccess = () => { const t = r.result.transaction('system', 'readwrite', { durability: 'relaxed' }), q = f(t.objectStore('system')); t.oncomplete = () => { r.result.close(); ok(q.result); }; t.onerror = t.onabort = () => { r.result.close(); no(t.error); }; };
});
// a vesper.html -> { version, kernel, root, initrd, disk }, each a Blob
async function readSystem(file, tell = () => {}) {
  const C = 1 << 23, latin = new TextDecoder('latin1'), find = async (what, from, max = file.size) => {
    for (let at = from; at < max; at += C) { const i = latin.decode(await file.slice(at, at + C + what.length).arrayBuffer()).indexOf(what); if (i >= 0) return at + i; }
    return -1;
  };
  const out = {}; let at = 0;
  for (const k of ['kernel', 'root', 'initrd', 'disk']) {
    tell(k); const from = await find(`<script type="text/plain" id="p-${k}"`, at); if (from < 0) throw new Error('this is not a vesper.html');
    const head = (await file.slice(from, from + 200).text()).split('>')[0], n = /data-n="(\d+)"/.exec(head), start = from + head.length + 1, end = await find('</script>', start); if (end < 0) throw new Error('the file is cut off');
    const text = await file.slice(start, end).text(); at = end;
    out[k] = new Blob(n ? await unpackAll(text, +n[1]) : [fromBase64(text.trim())]);
  }
  const v = await find('const VERSION="', at); out.version = v < 0 ? '?' : (await file.slice(v + 15, v + 40).text()).split('"')[0];
  if (out.version !== VERSION) throw new Error(`it is version ${out.version}, and this page needs ${VERSION}`);
  return out;
}
const bytesOf = async b => new Uint8Array(await b.arrayBuffer());
// the reverse, for "Save as HTML"; the same as text7() in tools/mkhtml.js.  Seven bytes are eight characters, so pieces of 7n can stand in a row.
function pack(b) {
  const r = new Uint8Array(Math.ceil(b.length * 8 / 7) * 2); let o = 0, acc = 0, bits = 0;
  const put = c => { if (c === 0 || c === 13 || c === 60) { r[o++] = 0xc2; r[o++] = c === 0 ? 0x80 : c === 13 ? 0x81 : 0x82; } else r[o++] = c; };
  for (let i = 0; i < b.length; i++) { acc = acc << 8 | b[i]; bits += 8; while (bits >= 7) { bits -= 7; put(acc >> bits & 127); } acc &= 127; }
  if (bits) put(acc << 7 - bits & 127);
  return r.slice(0, o);
}
// the big one, in several pieces at the same time -> [Uint8Array...], all but the last equally long
async function payloadParts(id) {
  const s = document.getElementById(id); return s.dataset.n ? unpackAll(s.textContent, +s.dataset.n) : [payload(id)];
}
async function unpackAll(t, n) {
  const k = clamp((navigator.hardwareConcurrency || 2), 1, 4), chars = Math.ceil(t.length / k / 8) * 8, bytes = chars / 8 * 7;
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
  return fromBase64(t);
};
const fromBase64 = t => {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(t);
  const b = atob(t), r = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) r[i] = b.charCodeAt(i);
  return r;
};
const inflate = async b => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
const deflate = async b => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
// -> whether it was saved, as far as one can know
const save = async (name, parts, type = 'application/octet-stream') => { if (HOSTED) return offer(name, new Blob(parts, { type })); const a = el('a', { href: URL.createObjectURL(new Blob(parts, { type })), download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); return true; };
async function offer(filename, data) {
  let code = 'unavailable';
  try { const d = window.claude && await claude.use('downloads'); if (d) { await d.save({ filename, data }); return true; } } catch (e) { code = e && e.code || code; }
  if (code !== 'declined') toast(code === 'rejected_extension' ? `This kind of file cannot be saved from here: ${filename}. Text, pictures, sound, documents and .zip can; “Compress” in the file manager makes a .zip.` : code === 'too_large' ? `${filename} is too large to be saved from here.` : code === 'rate_limited' ? 'One file at a time, please. Try again in a moment.' : 'Files cannot be saved from this view.', true);
  return false;
}
// a page in a frame may not open windows, but links work
const visit = u => el('a', { href: u, target: '_blank', rel: 'noopener' }).click();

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
