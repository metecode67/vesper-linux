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
const fromBase64 = t => {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(t);
  const b = atob(t), r = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) r[i] = b.charCodeAt(i);
  return r;
};
const HOME = '/root', DESKTOP = HOME + '/Desktop', TRASH = HOME + '/.local/share/Trash/files';
const pristineHead = document.head.innerHTML, pristineApp = document.getElementById('app').outerHTML;

// ------------------------------------------------------------- settings
const defaults = { memory: 0, disk: 0, auto: null, keep: true, relay: '', wisp: 'wss://wisp.mercurywork.shop/', webjs: true, corsProxy: '', font: 14, scheme: 'vesper', fb: '1024x768', cmdline: '', crisp: false, wall: 'blue', theme: 'light', look: 0, keys: 'auto', sharp: false, gpu: true, volume: 100, mute: false, view: 'icons', hidden: false, sort: 'name', down: false, zoom: 2, tree: true };
let cfg = { ...defaults };
try { cfg = { ...defaults, ...JSON.parse(localStorage.getItem('vesper') || '{}') }; } catch {}
if (cfg.look < 4) { cfg.look = 4; cfg.theme = 'light'; if (cfg.wall === 'dusk') cfg.wall = 'blue'; }        // the desktop of version 4: once, then it is up to the settings
const saveCfg = () => { try { localStorage.setItem('vesper', JSON.stringify(cfg)); } catch {} };
// Automatic: the machine may have up to AUTOMB, but takes them bit by bit (kernel/arch/wasm/mm/grow.c), and its disk grows when it fills up
// A phone ends a page that takes much, and has one or two GB for it at the most.  More can be chosen.
const PHONE = /Android|iPhone|iPad|Mobile/.test(navigator.userAgent), AUTOMB = !PHONE ? 4096 : navigator.deviceMemory >= 8 ? 2048 : 1024;
const MOSTMB = 4096, STARTMB = PHONE ? 384 : 512, automatic = () => cfg.auto ?? !cfg.memory;
const memoryMB = () => cfg.memory || AUTOMB;
const GIB = 2 ** 30, DEFAULT_DISK_GB = 10, MAXDISK = 64;        // the device always has that many GB; the file system on it has the size that was asked for
const gb = m => m < 1024 ? m + ' MB' : (m / 1024).toFixed(m % 1024 ? 2 : 0).replace(/0$/, '') + ' GB';

const save = (name, parts, type = 'application/octet-stream') => { const a = el('a', { href: URL.createObjectURL(new Blob(parts, { type })), download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); return true; };
// a page in a frame may not open windows, but links work
const visit = u => el('a', { href: u, target: '_blank', rel: 'noopener' }).click();

// ------------------------------------------------------------- the stored disk
// All pages opened from files share one storage area: a page that was saved with a machine inside has a disk of its own there.
const diskName = 'vesper' + ($('#p-root').dataset.disk ? '-' + $('#p-root').dataset.disk : ''), store = new BlockStore(diskName);
// how much this site may store: a tenth of the disk in Firefox, or half of it once the user has agreed to that
async function browserRoom() {
  const s = navigator.storage; if (!s || !s.estimate) return { quota: Infinity, usage: 0, left: Infinity, more: false };
  const { quota = Infinity, usage = 0 } = await s.estimate(); return { quota, usage, left: quota - usage, more: !!s.persist && !await s.persisted() };
}
const askRoom = async () => { try { return !!navigator.storage && !!navigator.storage.persist && await navigator.storage.persist(); } catch { return false; } };
// A disk as a file: gzip of u32 "VSPR", u32 its size in MiB, then { u32 index, 64 KiB }...  It may be larger than what fits into memory.
function packDisk(size, batches) {     // batches: async iterator of [[index, bytes]...] -> Blob
  const it = batches[Symbol.asyncIterator](), head = new DataView(new ArrayBuffer(8)); head.setUint32(0, 0x56535052); head.setUint32(4, size / 1048576);
  const s = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(head.buffer)); }, async pull(c) {
    for (;;) {
      const { done, value } = await it.next(); if (done) return c.close();
      const l = value.filter(([, b]) => {
        const words = new Uint32Array(b.buffer, b.byteOffset, BLOCK / 4);
        for (let i = 0; i < words.length; i++) if (words[i]) return true;
        return false;
      });
      if (!l.length) continue;
      const r = new Uint8Array(l.length * (4 + BLOCK)), v = new DataView(r.buffer); l.forEach(([i, b], k) => { v.setUint32(k * (4 + BLOCK), i); r.set(b, k * (4 + BLOCK) + 4); });
      return c.enqueue(r);
    }
  } });
  return new Response(s.pipeThrough(new CompressionStream('gzip'))).blob();
}
// each([[index, bytes]...]) for up to 256 blocks at a time -> { size, count, first: block 0 }
async function unpackDisk(blob, each = () => {}) {
  const from = blob.stream().pipeThrough(new DecompressionStream('gzip')).getReader(), head = new Uint8Array(8), num = new Uint8Array(4);
  let to = head, at = 0, size = 0, count = 0, first = null, l = [];
  for (;;) {
    const { done, value } = await from.read(); if (done) break;
    for (let p = 0; p < value.length;) {
      const n = Math.min(value.length - p, to.length - at); to.set(value.subarray(p, p + n), at); p += n; at += n; if (at < to.length) continue;
      at = 0;
      if (to === head) { const v = new DataView(head.buffer); if (v.getUint32(0) !== 0x56535052) throw new Error('it is not a disk of Vesper'); size = v.getUint32(4) * 1048576; to = num; }
      else if (to === num) to = new Uint8Array(BLOCK);
      else { const i = new DataView(num.buffer).getUint32(0); if (!i) first = to; l.push([i, to]); count++; to = num; if (l.length === 256) { await each(l); l = []; } }
    }
  }
  if (!size || at || to !== num) throw new Error('the file is cut off');
  if (l.length) await each(l);
  return { size, count, first };
}
// GB of the ext4 file system that starts in this block
const fsGB = b => { if (!b) return 0; const v = new DataView(b.buffer, b.byteOffset + 1024), hi = v.getUint32(0x60, true) & 0x80 ? v.getUint32(0x150, true) : 0; return v.getUint16(0x38, true) === 0xef53 ? Math.ceil((v.getUint32(4, true) + hi * 2 ** 32) * (1024 << v.getUint32(24, true)) / GIB) : 0; };
