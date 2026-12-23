// ------------------------------------------------------------- the system
// Kernel, first programs, disk and the read-only image with everything else.  In the single file they are elements behind this
// script, which arrive while it runs already; on a web server (SITE=1, tools/mkhtml.js) they are files.  The machine starts as
// soon as its first pieces are there.  The image comes in pieces of RomDisk.STEP bytes: first its end, which says where
// everything is, and then its beginning, where the files that every start needs are (distro/start.list).
const META = $('#p-root').dataset, STEP = 458752, PIECES = Math.ceil(+META.n / STEP);
const REMOTE = !!META.src;
const firstPieces = () => [...Array.from({ length: PIECES - +META.tail }, (_, i) => +META.tail + i), ...Array.from({ length: Math.min(+META.first, +META.tail) }, (_, i) => i)];
const bytesOf = async b => new Uint8Array(await b.arrayBuffer());

// ---- elements that are still to come
let expecting = [];
const complete = e => e && (e.nextSibling || document.readyState !== 'loading');
const checkArrived = () => { const l = expecting; expecting = []; for (const x of l) { const e = document.getElementById(x.id); if (complete(e)) x.ok(e); else if (document.readyState !== 'loading') x.no(new Error('the file is cut off')); else expecting.push(x); } };
const arrived = id => { const e = document.getElementById(id); return complete(e) ? Promise.resolve(e) : new Promise((ok, no) => { expecting.push({ id, ok, no }); if (document.readyState !== 'loading') checkArrived(); }); };
const pageLoaded = () => document.readyState !== 'loading' ? Promise.resolve() : new Promise(ok => document.addEventListener('readystatechange', ok, { once: true }));
new MutationObserver(checkArrived).observe(document.body, { childList: true }); document.addEventListener('readystatechange', checkArrived);

// ---- files next to the page: loaded once and kept in the browser
const systemDB = f => new Promise((ok, no) => {
  const r = indexedDB.open('vesper-system', 1); r.onupgradeneeded = () => r.result.createObjectStore('system'); r.onerror = () => no(r.error);
  r.onsuccess = () => { const t = r.result.transaction('system', 'readwrite', { durability: 'relaxed' }), q = f(t.objectStore('system')); t.oncomplete = () => { r.result.close(); ok(q.result); }; t.onerror = t.onabort = () => { r.result.close(); no(t.error); }; };
});
const remote = {
  files: {}, all: [], got: 0, size: 0, tell: () => {}, lost: false, PER: 72,      // 72 pieces are one file of the image
  init() {
    for (const k of ['kernel', 'initrd', 'disk', 'root']) this.files[k] = $('#p-' + k).dataset.src.split(' ').map(x => { const [name, size] = x.split(':'); return { name, size: +size, blob: null, buf: null, got: 0, waiting: [] }; });
    this.all = Object.values(this.files).flat(); this.size = this.all.reduce((n, f) => n + f.size, 0);
  },
  // what is here from an earlier visit -> whether anything is
  async look() {
    try { const names = new Set(this.all.map(f => f.name)), keys = await systemDB(o => o.getAllKeys()); for (const k of keys) if (!names.has(k)) await systemDB(o => o.delete(k)); for (const f of this.all) if (keys.includes(f.name)) { const b = await systemDB(o => o.get(f.name)); if (b && b.size === f.size) { f.blob = b; f.got = f.size; } } } catch {}
    this.got = this.all.reduce((n, f) => n + f.got, 0); return this.got > 0;
  },
  async ask(f, headers) {
    const r = await fetch(f.name, headers ? { headers, priority: 'high' } : {}); if (r.ok) return r;
    if (r.status === 404 || r.status === 410) { stop(); cover('There is a new version', 'Vesper was renewed on the web server while this page was open. Your files are safe.', [['Load it', () => location.reload(), true]]); return new Promise(() => {}); }
    throw new Error(`${f.name}: ${r.status}`);
  },
  // again and again, until the connection is back
  async insist(f) { for (let n = 1; ; n = Math.min(n * 2, 10)) try { const r = await f(); if (this.lost) { this.lost = false; toast('The connection is back.'); } return r; } catch { if (n > 1 && !this.lost) { this.lost = true; toast('A part of the system cannot be loaded. Programs wait for it until the connection is back.', true); } await wait(n * 1000); } },
  file(f) {
    return f.loading ||= f.blob ? Promise.resolve(f) : this.insist(async () => {
      const r = await this.ask(f), from = r.body.getReader(); this.got -= f.got; f.got = 0; f.buf = new Uint8Array(f.size);
      for (;;) { const { done, value } = await from.read(); if (done) break; if (f.got + value.length > f.size) throw new Error(`${f.name} is not the file it should be`); f.buf.set(value, f.got); f.got += value.length; this.got += value.length; for (const w of f.waiting) if (f.got >= w.end) w.ok(); f.waiting = f.waiting.filter(w => f.got < w.end); this.tell(); }
      if (f.got !== f.size) throw new Error(`${f.name} was cut off`);
      f.blob = new Blob([f.buf]); f.buf = null; try { await systemDB(o => o.put(f.blob, f.name)); f.blob = await systemDB(o => o.get(f.name)) || f.blob; } catch { this.unkept = true; }      // the stored one takes no memory
      return f;
    });
  },
  async bytes(k) { const l = await Promise.all(this.files[k].map(f => this.file(f))); return bytesOf(new Blob(l.map(f => f.blob))); },
  // bytes from..end of a file, by whatever comes first
  async part(f, from, end, patient) {
    if (f.blob) return bytesOf(f.blob.slice(from, end));
    if (f.buf && f.got >= end) return f.buf.slice(from, end);
    const stream = new Promise(ok => f.waiting.push({ end, ok })).then(() => f.blob ? bytesOf(f.blob.slice(from, end)) : f.buf.slice(from, end));
    if (patient || f.buf && end - f.got < 2 << 20) return stream;              // about to arrive anyway
    const range = this.insist(async () => { if (f.blob) return bytesOf(f.blob.slice(from, end)); const r = await this.ask(f, { Range: `bytes=${from}-${end - 1}` }); if (r.status !== 206) { r.body.cancel(); this.file(f); return stream; } const b = await bytesOf(r); if (b.length !== end - from) throw new Error('cut off'); return b; });
    return Promise.race([range, stream]);
  },
  async piece(i, patient) { const f = this.files.root[Math.floor(i / this.PER)], at = i % this.PER * STEP; return this.part(f, at, Math.min(f.size, at + STEP), patient); },
  // everything, one file after the other, so that what the machine asks for in between comes quickly
  fill() { return this.filling ||= (async () => { for (const f of this.all) await this.file(f); this.done = true; this.tell(); })(); },
};
if (REMOTE) remote.init();

// ---- the same for both: 'kernel', 'initrd' and 'disk' whole, the image in pieces (text as in text7.js, or bytes)
const payload = async k => { if (REMOTE) return remote.bytes(k); const e = await arrived('p-' + k); return unpack(e.textContent, +e.dataset.n); };
const piece = async i => REMOTE ? remote.piece(i) : (await arrived('r-' + i)).textContent;
// a large one, in several pieces at the same time -> [Uint8Array...], all but the last equally long
async function payloadParts(k) {
  const e = await arrived('p-' + k), t = e.textContent, n = +e.dataset.n, c = clamp((navigator.hardwareConcurrency || 2), 1, 4), chars = Math.ceil(t.length / c / 8) * 8, bytes = chars / 8 * 7;
  const src = URL.createObjectURL(new Blob([unpack.toString(), ';onmessage=e=>{const r=unpack(e.data.t,e.data.n);postMessage(r,[r.buffer])}'], { type: 'text/javascript' }));
  const part = i => [t.slice(i * chars, (i + 1) * chars), Math.min(bytes, n - i * bytes)];
  const jobs = Array.from({ length: c - 1 }, (_, i) => new Promise((ok, no) => { const w = new Worker(src), [a, l] = part(i + 1); w.onmessage = e => { ok(e.data); w.terminate(); }; w.onerror = no; w.postMessage({ t: a, n: l }); }));
  await wait(0); const r = [unpack(...part(0)), ...await Promise.all(jobs)]; URL.revokeObjectURL(src); return r;
}
// the reverse, for "Save as HTML"; the same as text7() in tools/mkhtml.js.  Seven bytes are eight characters, so pieces of 7n can stand in a row.
function pack(b) {
  const r = new Uint8Array(Math.ceil(b.length * 8 / 7) * 2); let o = 0, acc = 0, bits = 0;
  const put = c => { if (c === 0 || c === 13 || c === 60) { r[o++] = 0xc2; r[o++] = c === 0 ? 0x80 : c === 13 ? 0x81 : 0x82; } else r[o++] = c; };
  for (let i = 0; i < b.length; i++) { acc = acc << 8 | b[i]; bits += 8; while (bits >= 7) { bits -= 7; put(acc >> bits & 127); } acc &= 127; }
  if (bits) put(acc << 7 - bits & 127);
  return r.slice(0, o);
}
// the whole page again as one file, with this disk (a Blob) and perhaps a running machine in it -> the parts of a Blob
async function vesperHTML(disk, state) {
  await pageLoaded(); if (REMOTE) await remote.fill();
  const tag = 'script', open = (id, more = '') => `<${tag} type="text/plain" id="${id}"${more}>`, close = `</${tag}>\n`;
  const parts = ['<!DOCTYPE html>\n<html lang="en">\n<head>', pristineHead, '</head>\n<body>\n', pristineApp, '\n', open('p-root', ` data-n="${META.n}" data-tail="${META.tail}" data-first="${META.first}" data-disk="${Date.now()}"${state ? ' data-state="1"' : ''}`), close];
  for (const x of document.querySelectorAll(tag)) if (!x.id && !x.src) parts.push(x.outerHTML, '\n');
  const put = async (k, blob) => { parts.push(open('p-' + k, ` data-n="${blob.size}"`)); for (let i = 0; i < blob.size; i += 7 << 20) parts.push(pack(await bytesOf(blob.slice(i, i + (7 << 20))))); parts.push(close); };
  parts.push($('#p-worker').outerHTML, '\n'); for (const k of ['kernel', 'initrd']) if (REMOTE) await put(k, new Blob([await payload(k)])); else parts.push($('#p-' + k).outerHTML, '\n');
  await put('disk', disk); if (state) await put('state', state);
  for (const i of new Set([...firstPieces(), ...Array(PIECES).keys()])) if (REMOTE) parts.push(open('r-' + i), pack(await piece(i)), close); else parts.push($('#r-' + i).outerHTML, '\n');
  parts.push('</body>\n</html>\n'); return parts;
}
