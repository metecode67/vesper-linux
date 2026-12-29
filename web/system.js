// ------------------------------------------------------------- the system
// Kernel, first programs, disk and the read-only image with everything else.  In the single file they are elements behind this
// script, which arrive while it runs already; on a web server (SITE=1, tools/mkhtml.js) they are files.  The machine starts as
// soon as its first pieces are there.  The image comes in pieces of RomDisk.STEP bytes: first its end, which says where
// everything is, and then its beginning, where the files that every start needs are (distro/start.list).
const META = $('#p-root').dataset, STEP = 458752, PIECES = Math.ceil(+META.n / STEP);
const REMOTE = !!META.src;
const firstPieces = new Set([...Array.from({ length: PIECES - +META.tail }, (_, i) => +META.tail + i), ...Array.from({ length: Math.min(+META.first, +META.tail) }, (_, i) => i)]);
const bytesOf = async b => new Uint8Array(await b.arrayBuffer());

// ---- elements that are still to come
let expecting = [];
const complete = e => e && (e.nextSibling || document.readyState !== 'loading');
const checkArrived = () => { const l = expecting; expecting = []; for (const x of l) { const e = document.getElementById(x.id); if (complete(e)) x.ok(e); else if (document.readyState !== 'loading') x.no(new Error('the file is cut off')); else expecting.push(x); } };
const arrived = id => { const e = document.getElementById(id); return complete(e) ? Promise.resolve(e) : new Promise((ok, no) => { expecting.push({ id, ok, no }); if (document.readyState !== 'loading') checkArrived(); }); };
const pageLoaded = () => document.readyState !== 'loading' ? Promise.resolve() : new Promise(ok => document.addEventListener('readystatechange', ok, { once: true }));
new MutationObserver(checkArrived).observe(document.body, { childList: true }); document.addEventListener('readystatechange', checkArrived);

// ---- files next to the page: loaded once and kept in the browser (web/site.js)
const PER = 72;                        // pieces of the image in one file
const remote = REMOTE && (() => {
  const files = [], at = {}; for (const k of ['kernel', 'initrd', 'disk', 'root']) { at[k] = files.length; for (const x of $('#p-' + k).dataset.src.split(' ')) { const [name, size] = x.split(':'); files.push({ name, size: +size }); } }
  const first = [...['initrd', 'disk', 'kernel'].flatMap(k => Array.from({ length: Math.ceil(files[at[k]].size / STEP) }, (_, i) => [at[k], i])), ...[...firstPieces].map(i => [at.root + Math.floor(i / PER), i % PER])];
  const room = 'vesper-room', memory = { get() { try { return JSON.parse(localStorage.getItem(room)); } catch { return null; } }, set(v) { try { localStorage.setItem(room, JSON.stringify(v)); } catch {} }, forget() { try { localStorage.removeItem(room); } catch {} } };
  // the page that starts without a connection (offline() below) goes together with its pieces, or it would start without them, and delete the new ones
  const old = () => { if (self.caches) caches.open('vesper-page').then(c => c.delete(new URL('./', location.href).href)).catch(() => {}); };
  const r = new SiteFiles({ files, first, step: STEP, store: typeof indexedDB === 'object' && indexedDB ? new PieceStore() : null, fetch: (...a) => fetch(...a), locks: navigator.locks, memory, estimate: navigator.storage && navigator.storage.estimate && (() => navigator.storage.estimate()), hooks: {
    old, lost(on) { toast(on ? 'A part of the system cannot be loaded. Programs wait for it until the connection is back.' : 'The connection is back.', on); },
    renewed(waits) {
      if (waits) { stop(); cover('There is a new version', 'Vesper was renewed on the web server while this page was open. Your files are safe.', [['Load it', () => location.reload(), true]]); }
      else if (!r.told) { r.told = true; toast('There is a new version of Vesper on the web server. This one goes on, but parts of it are missing: save your work, and reload the page.', true); }
    },
  } });
  r.lazy = !!(navigator.connection && navigator.connection.saveData);
  r.payload = k => r.file(at[k]); r.image = (i, patient) => r.piece(r.files[at.root + Math.floor(i / PER)].at + i % PER, patient);
  // Once Vesper has started and the system is stored, a start needs no connection any more but for the page.  It is kept for web/sw.js then: only the one that
  // runs here, as the server sent it (a later one may be there by now, or half of one), and only where it is the page of its folder.
  const sw = navigator.serviceWorker, home = new URL('./', location.href).href, code = document.currentScript, same = t => /<\/html>\s*$/.test(t) && [code.textContent, $('#p-worker').textContent, ` data-src="${META.src}"`].every(x => t.includes(x));
  r.offline = async () => {
    if (!sw || !self.caches || !/\/(index\.html)?$/.test(location.pathname)) return; await r.fill(); await r.keep(); if (!r.stored || r.stored < r.goal || r.gone) return;
    const c = await caches.open('vesper-page'), old = await c.match(home);
    if (!old || !same(await old.text())) { const a = await fetch(home, { cache: 'force-cache' }), t = a.ok ? await a.text() : ''; if (r.gone || !same(t)) return; await c.put(home, new Response(t, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })); }
    if (!r.gone) await sw.register('sw.js');
  };
  r.wipe = async () => {
    r.keeps = false; r.gone = true; for (const s of r.streams) s.stop.abort(); r.store && r.store.close(); memory.forget();
    if (sw && self.caches) try { const g = await sw.getRegistration(); if (g && g.scope === home) await g.unregister(); await caches.delete('vesper-page'); } catch {}
  };
  addEventListener('online', () => r.retry()); return r;
})();

// ---- the same for both: 'kernel', 'initrd' and 'disk' whole, the image in pieces (text as in text7.js, or bytes)
const payload = async k => { if (REMOTE) return remote.payload(k); const e = await arrived('p-' + k); return unpack(e.textContent, +e.dataset.n); };
const piece = async i => REMOTE ? remote.image(i) : (await arrived('r-' + i)).textContent;
// a large one, in several pieces at the same time -> [Uint8Array...], all but the last equally long
async function payloadParts(k) {
  const e = await arrived('p-' + k), t = e.textContent, n = +e.dataset.n, c = clamp((navigator.hardwareConcurrency || 2), 1, 4), chars = Math.ceil(t.length / c / 8) * 8, bytes = chars / 8 * 7;
  const src = URL.createObjectURL(new Blob([unpack.toString(), ';onmessage=e=>{const r=unpack(e.data.t,e.data.n);postMessage(r,[r.buffer])}'], { type: 'text/javascript' }));
  const part = i => [t.slice(i * chars, (i + 1) * chars), Math.min(bytes, n - i * bytes)];
  const jobs = Array.from({ length: c - 1 }, (_, i) => new Promise((ok, no) => { const w = new Worker(src), [a, l] = part(i + 1); w.onmessage = e => { ok(e.data); w.terminate(); }; w.onerror = no; w.postMessage({ t: a, n: l }); }));
  await wait(0); const r = [unpack(...part(0)), ...await Promise.all(jobs)]; URL.revokeObjectURL(src); return r;
}
// the whole page again as one file, with this disk (a Blob) and perhaps a running machine in it -> the parts of a Blob
async function vesperHTML(disk, state) {
  await pageLoaded(); if (REMOTE) await remote.fill(true);
  const tag = 'script', open = (id, more = '') => `<${tag} type="text/plain" id="${id}"${more}>`, close = `</${tag}>\n`;
  const parts = ['<!DOCTYPE html>\n<html lang="en">\n<head>', pristineHead, '</head>\n<body>\n', pristineApp, '\n', open('p-root', ` data-n="${META.n}" data-tail="${META.tail}" data-first="${META.first}" data-disk="${Date.now()}"${state ? ' data-state="1"' : ''}`), close];
  for (const x of document.querySelectorAll(tag)) if (!x.id && !x.src) parts.push(x.outerHTML, '\n');
  const put = async (k, blob) => { parts.push(open('p-' + k, ` data-n="${blob.size}"`)); for (let i = 0; i < blob.size; i += 7 << 20) parts.push(pack(await bytesOf(blob.slice(i, i + (7 << 20))))); parts.push(close); };
  parts.push($('#p-worker').outerHTML, '\n'); for (const k of ['kernel', 'initrd']) if (REMOTE) await put(k, new Blob([await payload(k)])); else parts.push($('#p-' + k).outerHTML, '\n');
  await put('disk', disk); if (state) await put('state', state);
  for (const i of new Set([...firstPieces, ...Array(PIECES).keys()])) if (REMOTE) parts.push(open('r-' + i), pack(await piece(i)), close); else parts.push($('#r-' + i).outerHTML, '\n');
  parts.push('</body>\n</html>\n'); return parts;
}
