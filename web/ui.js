// The page around the machine.
'use strict';
(() => {
const $ = (s, r = document) => r.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) if (k === 'class') e.className = v; else if (k === 'html') e.innerHTML = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k in e && k !== 'list') e[k] = v; else e.setAttribute(k, v);
  e.append(...kids.filter(k => k != null));
  return e;
};
const icon = d => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const enc = new TextEncoder(), dec = new TextDecoder();
const mb = n => n >= 1e9 ? (n / 1e9).toFixed(2) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : n >= 1e3 ? Math.round(n / 1e3) + ' kB' : Math.round(n) + ' B';
const pristineHead = document.head.innerHTML;

// ------------------------------------------------------------- settings
const defaults = { memory: 0, keep: true, relay: '', corsProxy: '', font: 14, fb: '1024x768', cmdline: '', crisp: false };
let cfg = { ...defaults };
try { cfg = { ...defaults, ...JSON.parse(localStorage.getItem('vesper') || '{}') }; } catch {}
const saveCfg = () => { try { localStorage.setItem('vesper', JSON.stringify(cfg)); } catch {} };
const memoryMB = () => cfg.memory || (navigator.deviceMemory && navigator.deviceMemory < 4 ? 384 : 768);

// ------------------------------------------------------------- payload
const payload = id => {
  const s = document.getElementById(id);
  if (!s) return null;
  const t = s.textContent.trim();
  if (!t) return null;
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(t);
  const b = atob(t), r = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) r[i] = b.charCodeAt(i);
  return r;
};
const inflate = async b => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
const deflate = async b => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());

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

// ------------------------------------------------------------- layout
const app = $('#app');
const toast = (msg, bad) => {
  const t = el('div', { class: 'toast' + (bad ? ' bad' : ''), role: 'status' });
  t.append(...[].concat(msg)); $('#toasts').append(t);
  setTimeout(() => t.remove(), bad ? 9000 : 5000);
};
const tool = (name, label, d, fn) => el('button', { class: 'tool', id: 't-' + name, title: label, 'aria-label': label, onclick: fn, html: icon(d) + `<span>${label}</span>` });
app.replaceChildren(
  el('nav', { id: 'bar' },
    el('button', { id: 'brand', title: 'Programs', 'aria-expanded': 'false', 'aria-controls': 'menu', onclick: () => menu(), html: `<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M16 3l2.3 8.7L27 14l-8.7 2.3L16 25l-2.3-8.7L5 14l8.7-2.3z" fill="#f4b266"/><path d="M4 28.5h24" stroke="#c8696b" stroke-width="2" stroke-linecap="round"/></svg><span>Vesper</span>` }),
    el('div', { id: 'tabs', role: 'tablist' }),
    el('button', { class: 'tool', title: 'New terminal', 'aria-label': 'New terminal', onclick: () => newShell(), html: icon('<path d="M12 5v14M5 12h14"/>') }),
    el('div', { class: 'grow' }),
    el('div', { id: 'meters', html: 'cpu <b id="m-cpu">–</b> ram <b id="m-ram">–</b> net <b id="m-net">–</b>' }),
    tool('files', 'Files', '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>', () => side('files')),
    tool('web', 'Preview', '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>', () => side('web')),
    tool('settings', 'Machine', '<rect x="5" y="5" width="14" height="14" rx="2"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>', () => side('settings'))),
  el('div', { id: 'stage' }, el('div', { id: 'views' }), el('aside', { id: 'side', hidden: true })),
  el('div', { id: 'menu', hidden: true }), el('div', { id: 'toasts' }), el('div', { id: 'cover', hidden: true }), el('div', { id: 'drop', hidden: true }, 'Drop files to put them into the machine'));
const cover = (title, text, actions, pre) => {
  const c = $('#cover');
  c.hidden = !title;
  if (title) c.replaceChildren(el('div', { class: 'card' }, el('h1', {}, title), el('p', {}, text), pre ? el('pre', {}, pre) : null, el('div', { class: 'btns' }, ...actions.map(([n, f, main]) => el('button', { class: 'btn' + (main ? ' main' : ''), onclick: f }, n)))));
};

// ------------------------------------------------------------- terminals
const theme = { background: '#0c0f14', foreground: '#d9dde3', cursor: '#f4b266', cursorAccent: '#0c0f14', selectionBackground: '#3b4a5e', black: '#1b212a', red: '#e07a78', green: '#8fc38b', yellow: '#f4b266', blue: '#7aa5dc', magenta: '#c792c4', cyan: '#6cb5a5', white: '#cfd5dd', brightBlack: '#657081', brightRed: '#f09c98', brightGreen: '#aadba4', brightYellow: '#fbd08f', brightBlue: '#a0c3f0', brightMagenta: '#dfb1dc', brightCyan: '#93d4c5', brightWhite: '#f4f6f9' };
const terms = new Map();             // port -> { term, fit, view, tab, name }
let worker = null, current = null, running = false, guestReady = false;
const post = (m, tr) => worker && worker.postMessage(m, tr || []);
const ctl = (op, ...parts) => {
  const b = parts.map(p => typeof p === 'string' ? enc.encode(p) : typeof p === 'number' ? Uint8Array.of(p) : p), r = new Uint8Array(1 + b.reduce((n, x) => n + x.length, 0));
  r[0] = op.charCodeAt(0); let o = 1; for (const x of b) { r.set(x, o); o += x.length; }
  post({ t: 'ctl', b: r }, [r.buffer]);
};
function select(id) {
  current = id;
  for (const v of document.querySelectorAll('.view')) v.classList.toggle('on', v.dataset.id === String(id));
  for (const t of document.querySelectorAll('.tab')) { const on = t.dataset.id === String(id); t.setAttribute('aria-selected', on); t.tabIndex = on ? 0 : -1; if (on) { t.classList.remove('news'); t.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } }
  post({ t: 'show', on: id === 'screen' });
  const t = terms.get(id);
  if (t) { t.fit.fit(); t.term.focus(); } else if (id === 'screen') { const c = $('#screen canvas'); c.focus(); requestAnimationFrame(() => current === id && !panel && c.focus()); }
}
function addTab(id, name, close) {
  const t = el('div', { class: 'tab', role: 'tab', 'data-id': id, tabIndex: -1, onclick: () => select(id), onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') select(id); const s = { ArrowRight: 'nextElementSibling', ArrowLeft: 'previousElementSibling' }[e.key]; if (s && t[s]) { select(+t[s].dataset.id >= 0 ? +t[s].dataset.id : t[s].dataset.id); t[s].focus(); } } }, el('span', {}, name));
  if (close) t.append(el('button', { class: 'x', title: 'Close', 'aria-label': 'Close ' + name, onclick: e => { e.stopPropagation(); close(); } }, '×'));
  $('#tabs').append(t);
  return t;
}
function makeTerm(port, name) {
  const view = el('div', { class: 'view term', 'data-id': port });
  $('#views').append(view);
  const term = new Terminal({ fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--mono'), fontSize: cfg.font, theme, cursorBlink: true, scrollback: 8000, allowProposedApi: true, macOptionIsMeta: true });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit); term.loadAddon(new WebLinksAddon.WebLinksAddon((e, u) => window.open(u, '_blank', 'noopener')));
  term.loadAddon(new Unicode11Addon.Unicode11Addon()); term.unicode.activeVersion = '11';
  term.open(view);
  try { const g = new WebglAddon.WebglAddon(); g.onContextLoss(() => g.dispose()); term.loadAddon(g); } catch {}
  term.onData(d => post({ t: 'in', port, b: enc.encode(d) }));
  term.onBinary(d => post({ t: 'in', port, b: Uint8Array.from(d, c => c.charCodeAt(0)) }));
  term.onResize(({ cols, rows }) => post({ t: 'size', port, cols, rows }));
  term.parser.registerOscHandler(52, () => true);
  term.attachCustomKeyEventHandler(e => {
    if (e.type !== 'keydown') return true;
    if (e.ctrlKey && e.shiftKey && e.code === 'KeyC') { const s = term.getSelection(); if (s) navigator.clipboard.writeText(s).catch(() => {}); e.preventDefault(); return false; }
    if (e.ctrlKey && e.shiftKey && e.code === 'KeyV') return false;
    return true;
  });
  const t = { term, fit, view, name, tab: addTab(port, name, port ? () => closeShell(port) : null) };
  term.onTitleChange(s => { if (s) $('span', t.tab).textContent = s; });
  terms.set(port, t);
  return t;
}
function newShell(cmd, name) {
  if (!guestReady) { toast('The system is still starting.'); return; }
  let p = 1;
  while (terms.has(p)) p++;
  if (p > 7) { toast('All seven terminals are in use.', true); return; }
  const t = makeTerm(p, name || 'Shell ' + p);
  select(p);
  post({ t: 'size', port: p, cols: t.term.cols, rows: t.term.rows });
  if (cmd) ctl('R', p, cmd); else ctl('L', p);
}
function closeShell(port, ended) {
  const t = terms.get(port);
  if (!t) return;
  if (!ended) ctl('H', port);
  t.term.dispose(); t.view.remove(); t.tab.remove(); terms.delete(port);
  if (current === port) select(0);
}
new ResizeObserver(() => { const t = terms.get(current); if (t) t.fit.fit(); }).observe($('#views'));

// ------------------------------------------------------------- screen
const KEYS = { Escape: 1, Digit1: 2, Digit2: 3, Digit3: 4, Digit4: 5, Digit5: 6, Digit6: 7, Digit7: 8, Digit8: 9, Digit9: 10, Digit0: 11, Minus: 12, Equal: 13, Backspace: 14, Tab: 15, KeyQ: 16, KeyW: 17, KeyE: 18, KeyR: 19, KeyT: 20, KeyY: 21, KeyU: 22, KeyI: 23, KeyO: 24, KeyP: 25, BracketLeft: 26, BracketRight: 27, Enter: 28, ControlLeft: 29, KeyA: 30, KeyS: 31, KeyD: 32, KeyF: 33, KeyG: 34, KeyH: 35, KeyJ: 36, KeyK: 37, KeyL: 38, Semicolon: 39, Quote: 40, Backquote: 41, ShiftLeft: 42, Backslash: 43, KeyZ: 44, KeyX: 45, KeyC: 46, KeyV: 47, KeyB: 48, KeyN: 49, KeyM: 50, Comma: 51, Period: 52, Slash: 53, ShiftRight: 54, NumpadMultiply: 55, AltLeft: 56, Space: 57, CapsLock: 58, F1: 59, F2: 60, F3: 61, F4: 62, F5: 63, F6: 64, F7: 65, F8: 66, F9: 67, F10: 68, NumLock: 69, ScrollLock: 70, Numpad7: 71, Numpad8: 72, Numpad9: 73, NumpadSubtract: 74, Numpad4: 75, Numpad5: 76, Numpad6: 77, NumpadAdd: 78, Numpad1: 79, Numpad2: 80, Numpad3: 81, Numpad0: 82, NumpadDecimal: 83, IntlBackslash: 86, F11: 87, F12: 88, NumpadEnter: 96, ControlRight: 97, NumpadDivide: 98, AltRight: 100, Home: 102, ArrowUp: 103, PageUp: 104, ArrowLeft: 105, ArrowRight: 106, End: 107, ArrowDown: 108, PageDown: 109, Insert: 110, Delete: 111, Pause: 119, MetaLeft: 125, MetaRight: 126, ContextMenu: 127 };
let fbSize = [1024, 768];
function makeScreen() {
  const canvas = el('canvas', { width: 1024, height: 768, tabIndex: 0, class: cfg.crisp ? 'crisp' : '', 'aria-label': 'Screen of the machine' });
  const lock = el('button', { onclick: () => canvas.requestPointerLock() }, 'Capture mouse');
  const view = el('div', { class: 'view', id: 'screen', 'data-id': 'screen' }, el('div', { class: 'box' }, canvas),
    el('div', { class: 'hint' }, el('span', {}, 'Click the screen to type into it.'), lock, el('button', { onclick: () => view.requestFullscreen() }, 'Full screen')));
  $('#views').append(view); addTab('screen', 'Screen');
  const down = new Set();
  const key = (e, v) => {
    const c = KEYS[e.code];
    if (!c || e.repeat) { if (c) e.preventDefault(); return; }
    e.preventDefault();
    if (v) down.add(c); else down.delete(c);
    post({ t: 'input', dev: 0, ev: [[1, c, v]] });
  };
  canvas.addEventListener('keydown', e => key(e, 1)); canvas.addEventListener('keyup', e => key(e, 0));
  canvas.addEventListener('blur', () => { if (down.size) post({ t: 'input', dev: 0, ev: [...down].map(c => [1, c, 0]) }); down.clear(); });
  const locked = () => document.pointerLockElement === canvas;
  canvas.addEventListener('pointermove', e => {
    if (locked()) { if (e.movementX || e.movementY) post({ t: 'input', dev: 1, ev: [[2, 0, e.movementX], [2, 1, e.movementY]] }); return; }
    const r = canvas.getBoundingClientRect();
    post({ t: 'input', dev: 2, ev: [[3, 0, Math.max(0, Math.min(32767, Math.round((e.clientX - r.left) / r.width * 32767)))], [3, 1, Math.max(0, Math.min(32767, Math.round((e.clientY - r.top) / r.height * 32767)))]] });
  });
  const button = (e, v) => { const b = [0x110, 0x112, 0x111][e.button]; if (b) post({ t: 'input', dev: locked() ? 1 : 2, ev: [[1, b, v]] }); };
  canvas.addEventListener('pointerdown', e => { canvas.focus(); if (!locked()) canvas.setPointerCapture(e.pointerId); button(e, 1); e.preventDefault(); });
  canvas.addEventListener('pointerup', e => button(e, 0));
  canvas.addEventListener('contextmenu', e => e.preventDefault());
  canvas.addEventListener('wheel', e => { e.preventDefault(); post({ t: 'input', dev: locked() ? 1 : 2, ev: [[2, 8, e.deltaY > 0 ? -1 : 1]] }); }, { passive: false });
  const off = canvas.transferControlToOffscreen();
  post({ t: 'canvas', canvas: off }, [off]);
}

// ------------------------------------------------------------- sound
let audio = null, sndAt = 0, sndRate = 44100, sndCh = 2;
const wakeAudio = () => { if (!audio) { try { audio = new AudioContext({ latencyHint: 'interactive' }); } catch { return; } } if (audio.state === 'suspended') audio.resume(); };
addEventListener('pointerdown', wakeAudio, true); addEventListener('keydown', wakeAudio, true);
function pcm(b) {
  if (!audio || audio.state !== 'running') return;
  const s = new Int16Array(b.buffer, 0, b.length >> 1), n = s.length / sndCh | 0;
  if (!n) return;
  const buf = audio.createBuffer(sndCh, n, sndRate);
  for (let c = 0; c < sndCh; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) d[i] = s[i * sndCh + c] / 32768; }
  const src = audio.createBufferSource(); src.buffer = buf; src.connect(audio.destination);
  if (sndAt < audio.currentTime + 0.005) sndAt = audio.currentTime + 0.04;
  if (sndAt > audio.currentTime + 1.5) return;
  src.start(sndAt); sndAt += buf.duration;
}

// ------------------------------------------------------------- files
let xferId = 0;
const downloads = new Map(), uploads = new Map(), feed = [];
const save = (name, parts, type = 'application/octet-stream') => { const a = el('a', { href: URL.createObjectURL(new Blob(parts, { type })), download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); };
let feeding = false, more = null;
async function pushFeed() {            // one file after the other, in pieces, waiting for room
  if (feeding) return;
  feeding = true;
  while (feed.length) {
    const { file, dir } = feed.shift(), id = xferId = (xferId + 1) % 256, path = (dir + '/' + file.name).replace(/\/+/g, '/');
    uploads.set(id, { name: file.name, path });
    ctl('U', id, path);
    for (let o = 0; o < file.size; o += 60000) {
      const b = new Uint8Array(await file.slice(o, o + 60000).arrayBuffer()), r = new Uint8Array(b.length + 2);
      r[0] = 87; r[1] = id; r.set(b, 2);
      const wait = new Promise(f => { more = f; });
      post({ t: 'ctl', b: r, ask: true }, [r.buffer]);
      await wait;
    }
    ctl('E', id);
  }
  feeding = false;
}
let cwd = '/root', listing = null;
const upload = (files, dir = cwd) => { if (!guestReady) { toast('The system is still starting.', true); return; } for (const file of files) feed.push({ file, dir }); pushFeed(); };
const fetchFile = path => { const id = xferId = (xferId + 1) % 256; downloads.set(id, { name: path.split('/').pop(), parts: [], n: 0 }); ctl('G', id, path); };
let drag = 0;
addEventListener('dragenter', e => { if (e.dataTransfer.types.includes('Files')) { drag++; $('#drop').hidden = false; e.preventDefault(); } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('dragleave', () => { if (--drag <= 0) { drag = 0; $('#drop').hidden = true; } });
addEventListener('drop', e => { e.preventDefault(); drag = 0; $('#drop').hidden = true; if (e.dataTransfer.files.length) upload(e.dataTransfer.files); });

const guest = {
  y() { synced && synced(); },
  r() { guestReady = true; const tz = Intl.DateTimeFormat().resolvedOptions().timeZone; if (tz) ctl('T', tz); if (panel === 'files') ctl('A', cwd); document.body.dataset.ready = '1'; },
  x(b) { closeShell(b[0], true); },
  f(b) { const d = downloads.get(b[0]) || { parts: [], n: 0 }, s = dec.decode(b.subarray(1)).split('\0'); d.size = +s[0]; d.name = s[1].split('/').pop(); downloads.set(b[0], d); },
  d(b) { const d = downloads.get(b[0]); if (d) { d.parts.push(b.slice(1)); d.n += b.length - 1; } },
  z(b) { const d = downloads.get(b[0]); if (d) { downloads.delete(b[0]); save(d.name, d.parts); toast(`Saved ${d.name} (${mb(d.n)})`); } },
  e(b) { downloads.delete(b[0]); toast(dec.decode(b.subarray(1)), true); },
  u(b) { const u = uploads.get(b[0]), err = dec.decode(b.subarray(1)); uploads.delete(b[0]); if (u) { toast(err ? `${u.name}: ${err}` : `${u.name} is now ${u.path}`, !!err); if (panel === 'files') ctl('A', cwd); } },
  o(b) { const u = dec.decode(b); if (/^\d+$/.test(u)) { webPort = +u; side('web', true); goPreview(); } else if (/^(https?|mailto):/i.test(u)) { const a = el('a', { href: u, target: '_blank', rel: 'noopener' }, u); toast(['A program wants to open ', a]); } },
  c(b) { const s = dec.decode(b); navigator.clipboard.writeText(s).then(() => toast('Copied to the clipboard'), () => toast('The browser did not allow access to the clipboard.', true)); },
  s(b) { const [total, free] = dec.decode(b).split(' ').map(Number); $('#m-ram').textContent = Math.round((total - free) / 1024) + 'M'; $('#m-ram').title = `of ${Math.round(total / 1024)} MB`; },
  v() { select('screen'); },
  a(b) { listing = dec.decode(b); if (panel === 'files') drawFiles(); },
};

// ------------------------------------------------------------- side panel
let panel = null, webPort = 8000;
function side(name, keep) {
  const s = $('#side');
  if (panel === name && !keep) name = null;
  panel = name; s.hidden = !name;
  for (const t of ['files', 'web', 'settings']) $('#t-' + t).setAttribute('aria-expanded', t === name);
  if (!name) { const t = terms.get(current); if (t) t.term.focus(); return; }
  const body = el('div', { class: 'body' });
  s.replaceChildren(el('header', {}, el('h2', {}, { files: 'Files', web: 'Preview a web server', settings: 'Machine' }[name]), el('button', { class: 'tool', title: 'Close', 'aria-label': 'Close panel', onclick: () => side(null), html: icon('<path d="M6 6l12 12M18 6L6 18"/>') })), body);
  ({ files: filesPanel, web: webPanel, settings: settingsPanel })[name](body);
}
function filesPanel(body) {
  const pick = el('input', { type: 'file', multiple: true, hidden: true, onchange: () => { upload(pick.files); pick.value = ''; } });
  body.append(el('p', {}, 'Drop files anywhere on the page, or use the button. Click a file to save it on your computer.'),
    el('form', { class: 'path', onsubmit: e => { e.preventDefault(); cwd = $('#cwd').value || '/'; ctl('A', cwd); } }, el('input', { type: 'text', id: 'cwd', value: cwd, spellcheck: false, 'aria-label': 'Directory' }), el('button', { class: 'btn', type: 'submit' }, 'Go'), el('button', { class: 'btn main', type: 'button', onclick: () => pick.click() }, 'Upload'), pick),
    el('ul', { class: 'files' }));
  if (guestReady) ctl('A', cwd); else body.append(el('p', {}, 'The system is still starting.'));
}
function drawFiles() {
  const [path, ...rows] = listing.split('\n'), ul = $('.files');
  if (!ul) return;
  cwd = path || '/'; $('#cwd').value = cwd;
  const go = n => () => { ctl('A', n === '..' ? cwd.replace(/\/[^/]*\/?$/, '') || '/' : (cwd + '/' + n).replace(/\/+/g, '/')); };
  const items = rows.filter(Boolean).map(r => { const [t, size, ...n] = r.split(' '); return { t, size: +size, n: n.join(' ') }; }).sort((a, b) => (b.t === 'd') - (a.t === 'd') || a.n.localeCompare(b.n));
  if (cwd !== '/') items.unshift({ t: 'd', n: '..' });
  ul.replaceChildren(...items.map(f => el('li', {}, el('button', { class: f.t === 'd' ? 'dir' : '', title: f.n, onclick: f.t === 'd' ? go(f.n) : () => fetchFile((cwd + '/' + f.n).replace(/\/+/g, '/')) }, f.n + (f.t === 'd' && f.n !== '..' ? '/' : '')), el('span', { class: 'size' }, f.t === 'd' ? '' : mb(f.size)))));
}
const pending = new Map();
let askId = 0;
const guestGet = (port, path) => new Promise((ok, no) => { const id = ++askId; pending.set(id, [ok, no]); post({ t: 'get', id, port, path }); });
function webPanel(body) {
  body.append(el('p', { html: 'See what a server inside the machine sends. Try <code>cd /usr/share/vesper/www && python3 -m http.server</code> in a terminal, then look at port 8000.' }),
    el('form', { class: 'path', onsubmit: e => { e.preventDefault(); goPreview(); } }, el('input', { type: 'text', id: 'port', value: webPort + '/', spellcheck: false, 'aria-label': 'Port and path' }), el('button', { class: 'btn main', type: 'submit' }, 'Show')),
    el('iframe', { id: 'preview', title: 'Preview', sandbox: 'allow-scripts' }), el('p', { class: 'note', id: 'pstat' }));
}
async function goPreview(at) {
  const inp = $('#port'), [, p, path] = /^:?(\d+)(.*)$/.exec(at || inp.value) || [];
  if (!p) { $('#pstat').textContent = 'Type a port number, for example 8000/index.html'; return; }
  webPort = +p; inp.value = p + (path || '/');
  $('#pstat').textContent = 'Waiting for the server…';
  try {
    let r;
    for (const end = Date.now() + 8000; !r;) try { r = await guestGet(webPort, path || '/'); } catch (e) { if (Date.now() > end || !/listens/.test(e.message)) throw e; await new Promise(ok => setTimeout(ok, 400)); }
    const type = r.headers['content-type'] || 'text/plain';
    if (/^text\/html/.test(type)) {
      // links and pictures have to come through here as well
      const doc = new DOMParser().parseFromString(dec.decode(r.body), 'text/html'), base = new URL(path || '/', 'http://x');
      const local = u => { try { const x = new URL(u, base); return x.host === 'x' ? x.pathname + x.search : null; } catch { return null; } };
      const inline = async (e, attr) => { const u = local(e.getAttribute(attr)); if (!u) return; try { const x = await guestGet(webPort, u); if (x.status < 400) { if (e.tagName === 'LINK') e.replaceWith(Object.assign(doc.createElement('style'), { textContent: dec.decode(x.body) })); else if (e.tagName === 'SCRIPT') { e.removeAttribute('src'); e.textContent = dec.decode(x.body); } else e.setAttribute(attr, `data:${x.headers['content-type'] || ''};base64,` + btoa(Array.from(x.body, c => String.fromCharCode(c)).join(''))); } } catch {} };
      await Promise.all([...[...doc.querySelectorAll('img[src]')].map(e => inline(e, 'src')), ...[...doc.querySelectorAll('script[src]')].map(e => inline(e, 'src')), ...[...doc.querySelectorAll('link[rel=stylesheet]')].map(e => inline(e, 'href'))]);
      doc.body.append(Object.assign(doc.createElement('script'), { textContent: `addEventListener('click',e=>{const a=e.target.closest('a[href]');if(a){e.preventDefault();parent.postMessage({vesperLink:a.getAttribute('href')},'*')}})` }));
      $('#preview').srcdoc = '<!DOCTYPE html>' + doc.documentElement.outerHTML; $('#preview').dataset.base = base.pathname;
    } else if (/^(text|application\/json)/.test(type)) $('#preview').srcdoc = '<pre>' + dec.decode(r.body).replace(/[&<]/g, c => ({ '&': '&amp;', '<': '&lt;' })[c]) + '</pre>';
    else if (/^image\//.test(type)) $('#preview').srcdoc = `<img style="max-width:100%" src="data:${type};base64,${btoa(Array.from(r.body, c => String.fromCharCode(c)).join(''))}">`;
    else save((path || '').split('/').pop() || 'download', [r.body], type);
    $('#pstat').textContent = `HTTP ${r.status}, ${type}, ${mb(r.body.length)}`;
  } catch (e) { $('#pstat').textContent = 'Failed: ' + e.message; }
}
addEventListener('message', e => { if (e.data && typeof e.data.vesperLink === 'string' && $('#preview') && e.source === $('#preview').contentWindow) { const u = new URL(e.data.vesperLink, 'http://x' + ($('#preview').dataset.base || '/')); if (u.host === 'x') goPreview(webPort + u.pathname + u.search); else toast(['The page links to ', el('a', { href: u.href, target: '_blank', rel: 'noopener' }, u.href)]); } });

function settingsPanel(body) {
  const field = (label, input, note) => el('label', { class: 'row' }, label, input, note ? el('small', {}, note) : null);
  const set = (k, f = x => x) => e => { cfg[k] = e.target.type === 'checkbox' ? e.target.checked : f(e.target.value); saveCfg(); };
  const sel = (k, opts, f) => { const s = el('select', { onchange: set(k, f) }, ...opts.map(([v, n]) => el('option', { value: v }, n))); s.value = String(cfg[k]); return s; };
  const text = (k, ph) => el('input', { type: 'text', value: cfg[k], placeholder: ph, spellcheck: false, onchange: set(k, s => s.trim()) });
  const check = (k, label) => el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: cfg[k], onchange: set(k) }), el('span', {}, label));
  body.append(
    el('div', { class: 'btns' }, el('button', { class: 'btn main', onclick: () => ctl('B') }, 'Restart'), el('button', { class: 'btn', onclick: () => ctl('Q') }, 'Shut down'), el('button', { class: 'btn warn', onclick: () => hardReset() }, 'Reset')),
    el('p', { class: 'note' }, 'Changes marked with * take effect at the next start.'),
    field('Memory *', sel('memory', [[0, `Automatic (${memoryMB()} MB)`], [256, '256 MB'], [512, '512 MB'], [1024, '1 GB'], [2048, '2 GB'], [3072, '3 GB']], Number)),
    field('Screen *', sel('fb', [['640x480', '640 × 480'], ['800x600', '800 × 600'], ['1024x768', '1024 × 768'], ['1280x720', '1280 × 720'], ['1280x800', '1280 × 800'], ['1600x900', '1600 × 900'], ['1920x1080', '1920 × 1080']])),
    field('Text size', el('input', { type: 'number', min: 8, max: 32, value: cfg.font, onchange: e => { cfg.font = Math.max(8, Math.min(32, +e.target.value || 14)); saveCfg(); for (const t of terms.values()) { t.term.options.fontSize = cfg.font; t.fit.fit(); } } })),
    el('h3', {}, 'Disk'),
    check('keep', 'Keep changes in this browser *'),
    el('p', { class: 'note', id: 'dstat' }),
    el('div', { class: 'btns' }, el('button', { class: 'btn', onclick: () => snapshot('html') }, 'Save as HTML'), el('button', { class: 'btn', onclick: () => snapshot('disk') }, 'Save disk'), el('button', { class: 'btn', onclick: () => loadDisk() }, 'Load disk'), el('button', { class: 'btn warn', onclick: () => eraseDisk() }, 'Erase disk')),
    el('p', { class: 'note' }, '“Save as HTML” makes a copy of this page that contains the machine the way it is now.'),
    el('h3', {}, 'Network'),
    el('p', {}, 'A page can only fetch from sites that allow it, so HTTP and HTTPS work with PyPI, npm, GitHub raw files and others, but not everywhere. A relay lifts that: it is a server that carries Ethernet frames over a WebSocket, such as /usr/src/vesper/tools/relay.py. Whoever runs it can see your traffic.'),
    field('Relay *', text('relay', 'wss://relay.example')), field('CORS proxy *', text('corsProxy', 'https://proxy.example/?url={url}'), 'Used when a site refuses the direct request. The proxy sees those requests.'),
    el('h3', {}, 'Kernel'), field('Extra command line *', text('cmdline', 'quiet')),
    el('p', { class: 'note', html: `Vesper Linux ${VERSION} · Linux ${KERNEL}<br>Built from Linux, musl, glibc, BusyBox and many more free programs; licences are in <code>/usr/share/licenses</code>.` }));
  if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then(e => { const d = $('#dstat'); if (d) d.textContent = keeping ? `This browser stores ${mb(e.usage || 0)} for Vesper.` : 'Changes are not being kept at the moment.'; });
}
let exporting = null, synced = null;
function snapshot(kind) {              // the guest writes everything out first
  if (exporting) return;
  exporting = kind;
  const go = synced = () => { if (synced === go) { synced = null; post({ t: 'export' }); } };
  if (guestReady && running) { ctl('S'); setTimeout(go, 5000); } else go();
}
async function exported(d) {
  const data = await deflate(packDisk(d.blocks, d.size)), what = exporting; exporting = null;
  if (what === 'disk') return save('vesper-disk.vdisk', [data]);
  let s = ''; for (let i = 0; i < data.length; i += 32766) s += btoa(String.fromCharCode(...data.subarray(i, i + 32766)));
  const parts = ['<!DOCTYPE html>\n<html lang="en">\n<head>', pristineHead, '</head>\n<body>\n<div id="app"><p class="wait">Vesper Linux is unpacking itself&hellip;</p></div>\n'];
  for (const x of document.querySelectorAll('script')) {
    if (x.id === 'p-disk') parts.push(`<script type="text/plain" id="p-disk" data-id="${Date.now()}">`, s, '</scr' + 'ipt>\n'); else if (x.id || !x.src) parts.push(x.outerHTML, '\n');
  }
  parts.push('</body>\n</html>\n');
  save('vesper.html', parts, 'text/html');
}
function loadDisk() {
  const i = el('input', { type: 'file', accept: '.vdisk', onchange: async () => {
    try { const d = unpackDisk(await inflate(new Uint8Array(await i.files[0].arrayBuffer()))); stop(); await store.clear(); await store.put([...d.blocks]); cfg.keep = true; saveCfg(); start(); } catch (e) { toast('That file could not be loaded: ' + e.message, true); }
  } });
  i.click();
}
const eraseDisk = () => cover('Erase the disk?', 'Everything you changed or installed is deleted from this browser. The system itself stays.', [['Cancel', () => cover()], ['Erase and restart', async () => { cover(); stop(); try { await store.clear(); } catch {} start(); }, true]]);
const hardReset = () => { stop(); start(); };

// ------------------------------------------------------------- program menu
const APPS = /*@apps*/[];
function menu(show = $('#menu').hidden) {
  const m = $('#menu');
  m.hidden = !show; $('#brand').setAttribute('aria-expanded', show);
  if (show && !m.childElementCount) for (const [group, list] of APPS) m.append(el('h3', {}, group), el('div', { class: 'apps' }, ...list.map(([name, desc, cmd, screen]) => el('button', { class: 'app', onclick: () => { menu(false); if (!guestReady) return toast('The system is still starting.'); if (screen) { select('screen'); ctl('D', cmd); } else newShell(cmd, name); } }, name, el('small', {}, desc)))));
}
addEventListener('pointerdown', e => { if (!$('#menu').hidden && !e.target.closest('#menu, #brand')) menu(false); }, true);
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#menu').hidden) { menu(false); $('#brand').focus(); } });

// ------------------------------------------------------------- the machine
let keeping = false, release = null;
let storeBad = false;
const onworker = {
  out(d) { const t = terms.get(d.port); if (t) { t.term.write(d.b); if (current !== d.port) t.tab.classList.add('news'); } },
  compiled() {}, log(d) { console.log('machine:', d.s); }, netlog(d) { console.info('net:', d.s); },
  fb(d) { fbSize = [d.w, d.h]; },
  snd(d) { if (d.on) { sndRate = d.rate; sndCh = d.ch; sndAt = 0; } }, pcm(d) { pcm(d.b); },
  ctl(d) { const f = guest[String.fromCharCode(d.b[0])]; if (f) f(d.b.subarray(1)); },
  more() { const f = more; more = null; f && f(); },
  stats(d) { $('#m-cpu').textContent = Math.round(d.load * 100) + '%'; $('#m-net').textContent = d.rx + d.tx ? mb((d.rx + d.tx) * 1000 / d.ms) + '/s' : '0'; },
  async disk(d) {
    let failed = false;
    try { await store.put(d.blocks); if (storeBad) toast('The browser stores the disk again.'); }
    catch (e) { failed = true; if (!storeBad) toast(`The browser could not store the disk (${e.message}). Changes stay in this tab only until there is room: free some, or use Save.`, true); }
    storeBad = failed; post({ t: 'saved', failed }); if (finish) finish();
  },
  saved() { if (finish) finish(); },
  halt(d) { running = false; finish = () => { finish = null; if (d.why === 1) { stop(); start(); } else cover('Vesper is off', keeping ? 'Your files are safe in this browser.' : 'Nothing was kept, the next start is a fresh one.', [['Start again', () => { cover(); stop(); start(); }, true]]); }; setTimeout(() => finish && finish(), 3000); },
  panic(d) { cover('The kernel panicked', 'The machine has stopped. Starting again usually helps; if it does not, erase the disk under Machine.', [['Start again', () => { cover(); stop(); start(); }, true], ['Look at the console', () => { cover(); select(0); }]], d.s); },
  crash(d) { cover('The machine crashed', 'Something in the emulated hardware went wrong. This is a bug in Vesper, not in your program.', [['Start again', () => { cover(); stop(); start(); }, true]], d.s); },
  export(d) { exported(d); },
  got(d) { const p = pending.get(d.id); pending.delete(d.id); if (p) d.err ? p[1](new Error(d.err)) : p[0](d.r); },
};
let finish = null;
function stop() {
  if (worker) worker.terminate();
  worker = exporting = synced = null; running = guestReady = false; delete document.body.dataset.ready;
  if (release) { release(); release = null; }
  for (const t of terms.values()) t.term.dispose();
  terms.clear(); $('#views').replaceChildren(); $('#tabs').replaceChildren();
}
// two machines must not write the same disk
const lockDisk = () => new Promise(ok => {
  if (!navigator.locks) return ok(true);
  navigator.locks.request(diskName, { ifAvailable: true }, l => { ok(!!l); return l && new Promise(r => { release = r; }); }).catch(() => ok(true));
});
async function start() {
  if (typeof WebAssembly !== 'object' || !WebAssembly.Suspending) {
    cover('This browser is missing a piece', 'Vesper runs every Linux process on its own WebAssembly stack, which needs JavaScript Promise Integration (JSPI). Chrome, Edge and other Chromium browsers have it from version 137 on; other browsers may have it, or a setting for it, by now.', [['Try again', () => location.reload(), true]]);
    return;
  }
  const blob = URL.createObjectURL(new Blob([$('#p-worker').textContent], { type: 'text/javascript' }));
  worker = new Worker(blob);
  worker.onmessage = e => { const f = onworker[e.data.t]; if (f) f(e.data); };
  worker.onerror = e => { onworker.crash({ s: `${e.message} (${e.lineno}:${e.colno})` }); };
  const t0 = makeTerm(0, 'Console');
  t0.term.write('\x1b[38;5;242m');     // the kernel's log, until the first prompt
  makeScreen(); select(0); t0.fit.fit();
  keeping = cfg.keep;
  let disk = null;
  const shipped = unpackDisk(await inflate(payload('p-disk')));
  if (keeping) {
    if (!await lockDisk()) { keeping = false; toast('Vesper is open in another tab, which owns the disk. Changes made here are not kept.', true); }
    try {
      disk = await store.load();
    } catch (e) { keeping = false; toast('This browser does not let the page store anything, so changes are not kept. ' + (e.message || ''), true); }
  }
  if (!disk || !disk.size) { disk = shipped.blocks; if (keeping) await store.put([...disk].map(([i, b]) => [i, b.slice()])).catch(() => { keeping = false; }); }
  const m = { t: 'boot', kernel: payload('p-kernel'), root: payload('p-root'), initrd: payload('p-initrd'), disk: [...disk], diskSize: shipped.size, keep: keeping, memory: memoryMB(), relay: cfg.relay, corsProxy: cfg.corsProxy,
    cmdline: `fb=${cfg.fb} ${/*@cmdline*/''} ${keeping ? '' : 'vesper.volatile '}${cfg.cmdline}`, sizes: [[t0.term.cols, t0.term.rows]] };
  running = true;
  post(m, [m.kernel.buffer, m.root.buffer, ...(m.initrd ? [m.initrd.buffer] : []), ...m.disk.map(d => d[1].buffer)]);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) { if (guestReady) ctl('S'); post({ t: 'save' }); } });
addEventListener('beforeunload', e => { post({ t: 'save' }); if (feeding) e.preventDefault(); });
window.vesper = { cfg, terms, post, ctl, select, newShell, get ready() { return guestReady; } };
start();
})();
