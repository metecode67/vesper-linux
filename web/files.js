// The file manager, and the icons on the desktop.  The other half is distro/src/filesd.c.
const GONE = 'The machine was restarted';
const fs = {
  n: 0, calls: new Map(), up: false, queue: [], watchers: new Map(),
  // -> { data, text }; more: { onpart(bytes), onprogress(done, all, name, files), onquestion(kind, strings, bytes) -> a letter, or a promise of it, id(its number) }
  call(op, ...a) {
    const more = typeof a[a.length - 1] === 'object' && !Array.isArray(a[a.length - 1]) ? a.pop() : {}, id = String(++this.n), args = a.flat();
    if (more.id) more.id(id);
    return new Promise((ok, no) => { this.calls.set(id, { ok, no, parts: [], more }); this.send(id, op, ...args); });
  },
  // a request that is too long for one message goes in pieces
  send(...a) {
    const one = a => {
      const b = enc.encode(a.join('\0') + '\0'), c = this.calls.get(a[0]); if (b.length > 65536) { this.calls.delete(a[0]); if (c) c.no(new Error('That is too long')); return; }      // the machine takes no more at once
      if (this.up) post({ t: 'ctl', ch: 2, b }, [b.buffer]); else this.queue.push(b);
    };
    if (a.length < 100 || a.reduce((n, s) => n + s.length + 1, 0) < 16000) return one(a);
    const id = a[0]; let l = [], n = 0; for (const s of a.slice(1)) { l.push(s); n += s.length + 1; if (n > 15000) { one([id, '+', ...l]); l = []; n = 0; } } one([id, '.', ...l]);
  },
  feed(id, kind, data) { const h = enc.encode(`${id}\0data\0${kind}`), d = typeof data === 'string' ? enc.encode(data) : data, b = new Uint8Array(h.length + d.length); b.set(h); b.set(d, h.length); post({ t: 'ctl', ch: 2, b }, [b.buffer]); },
  message(b) {
    const z = b.indexOf(0, 1), id = dec.decode(b.subarray(1, z)), d = b.subarray(z + 1), kind = String.fromCharCode(b[0]);
    if (kind === 'e' && id === '0') { this.up = true; for (const q of this.queue.splice(0)) post({ t: 'ctl', ch: 2, b: q }, [q.buffer]); for (const w of this.watchers.values()) this.send(w.id, 'watch', w.path); return; }
    if (kind === 'w') { const w = this.watchers.get(id); if (w && !w.t) w.t = setTimeout(() => { w.t = 0; if (this.watchers.has(id)) w.f(); }, 160); return; }
    const c = this.calls.get(id); if (!c) return;
    if (kind === 'd') { if (c.more.onpart) c.more.onpart(d); else c.parts.push(d); }
    else if (kind === 'p') { if (c.more.onprogress) { const [, a, t, n, k] = /^(-?\d+) (-?\d+) ([^\0]*)\0?(\d*)$/.exec(dec.decode(d)); c.more.onprogress(+a, +t, n, +k); } }
    else if (kind === 'q') { const [what, ...l] = dec.decode(d).split('\0'); Promise.resolve(c.more.onquestion ? c.more.onquestion(what, l) : 'x').catch(() => 'x').then(x => this.send('0', 'answer', id, x)); }
    else { this.calls.delete(id); if (kind === 'e') c.ok({ data: cat(...c.parts), text: dec.decode(d) }); else c.no(new Error(dec.decode(d))); }
  },
  cancel(id) { this.send('0', 'cancel', id); },
  watch(path, f) { const id = String(++this.n); this.watchers.set(id, { id, path, f }); this.send(id, 'watch', path); return () => { this.watchers.delete(id); this.send('0', 'unwatch', id); }; },
  reset() { this.up = false; this.queue = []; for (const c of this.calls.values()) c.no(new Error(GONE)); this.calls.clear(); },
  parse(d, i = 0, by = 3) {           // by: how many strings each has
    const f = dec.decode(d).split('\0'), out = [];
    for (; i + by <= f.length; i += by) { const [type, link, mode, size, mtime, user, group] = f[i].split(' '); out.push({ name: f[i + 1], type, link: link === '1' ? f[i + 2] : null, mode: parseInt(mode, 8), size: +size, mtime: +mtime * 1000, user, group, ...(by > 3 ? { more: f[i + 3] } : {}) }); }
    return out;
  },
  async list(path) { const { data } = await this.call('list', path), z = data.indexOf(0); return { path: dec.decode(data.subarray(0, z)), entries: this.parse(data.subarray(z + 1)) }; },
  async stat(...p) { return this.parse((await this.call('stat', ...p)).data); },
  async read(path, max = 64 << 20) { return (await this.call('read', path, 0, max)).data; },
  async sh(cmd, cwd = '/') { const r = await this.call('exec', cwd, cmd), out = dec.decode(r.data); if (+r.text) throw new Error(out.trim().split('\n').slice(-4).join('\n') || 'status ' + r.text); return out; },
};
const join = (d, n) => (d === '/' ? '' : d) + '/' + n, dirOf = p => p.replace(/\/[^/]*\/?$/, '') || '/', baseOf = p => p.split('/').filter(Boolean).pop() || '/';
const extOf = n => { const m = /\.([^.]+)$/.exec(n); return m && m.index ? m[1].toLowerCase() : ''; };

// ------------------------------------------------------------- what a file is
const TYPES = {                        // kind: [name, sheet, hue, how it opens, extensions]
  text: ['text', 'page', 'ash', 'edit', 'txt md log nfo rst tex srt vtt ass'], code: ['source code', '</>', 'blue', 'edit', 'c h cc cpp hpp rs go java kt js mjs ts jsx tsx css lua rb pl php swift asm s nasm sql vim el lisp hs ml zig nix diff patch cmake gradle'], py: ['Python program', 'py', 'blue', 'edit', 'py pyw'], script: ['shell script', '>_', 'moss', 'edit', 'sh bash zsh'],
  conf: ['settings', 'sliders', 'ash', 'edit', 'json yaml yml toml ini conf cfg xml rc properties desktop service lock'], sheet: ['table', 'grid', 'moss', 'edit', 'csv tsv'], html: ['web page', 'globe', 'sea', 'view', 'html htm xhtml'],
  image: ['picture', 'image', 'plum', 'view', 'png jpg jpeg gif webp svg bmp ico avif'], audio: ['sound', 'note', 'amber', 'view', 'mp3 ogg oga opus wav flac m4a aac weba wma'], video: ['video', 'film', 'rose', 'view', 'mp4 webm ogv mov mkv m4v avi 3gp wmv mpg mpeg'], pdf: ['PDF document', 'PDF', 'rose', 'view', 'pdf'],
  zip: ['archive', 'zip', 'amber', 'extract', 'zip tar gz tgz xz txz bz2 tbz zst tzst apk whl war ear 7z rar cab deb rpm'], jar: ['Java program', 'cup', 'rose', 'run', 'jar'], cls: ['Java class', 'cup', 'ash', 'none', 'class'], exe: ['Windows program', 'EXE', 'wine', 'run', 'exe msi bat lnk cmd'], appimage: ['AppImage', 'cube', 'sea', 'run', 'appimage'], dll: ['Windows library', 'DLL', 'ash', 'none', 'dll'],
  lib: ['library', 'box', 'ash', 'none', 'so a o ko'], font: ['font', 'Aa', 'plum', 'none', 'ttf otf woff woff2 pcf bdf ttc'], db: ['database', 'db', 'sea', 'sqlite', 'db sqlite sqlite3'], disk: ['disk image', 'db', 'ash', 'none', 'iso img qcow2 vdisk sqfs'], doc: ['document', 'page', 'blue', 'none', 'doc docx odt rtf xls xlsx ods ppt pptx epub'],
};
const byExt = {}; for (const [k, t] of Object.entries(TYPES)) for (const e of t[4].split(' ')) byExt[e] = k;
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif', mp3: 'audio/mpeg', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac', weba: 'audio/webm', wma: 'audio/x-ms-wma', m4v: 'video/mp4', avi: 'video/x-msvideo', '3gp': 'video/3gpp', wmv: 'video/x-ms-wmv', mpg: 'video/mpeg', mpeg: 'video/mpeg', mp4: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime', mkv: 'video/x-matroska', pdf: 'application/pdf', html: 'text/html', htm: 'text/html', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', xml: 'application/xml', py: 'text/x-python', c: 'text/x-csrc', java: 'text/x-java', sh: 'application/x-shellscript', jar: 'application/java-archive', zip: 'application/zip', exe: 'application/x-ms-dos-executable' };
const SPECIAL = { [HOME]: 'home', [DESKTOP]: 'screen', [TRASH]: 'trash', '/': 'chip' };
const url = svg => 'data:image/svg+xml,' + encodeURIComponent(svg.includes('xmlns=') ? svg : svg.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" '));
const picCache = {}, pic = (k, f) => picCache[k] || (picCache[k] = url(f()));
const kindOf = e => e.type === 'd' ? 'dir' : e.type !== '-' ? 'odd' : /\.so(\.[\d.]+)?$/.test(e.name) ? 'lib' : byExt[extOf(e.name)] || (e.mode & 0o111 ? 'bin' : /^(README|LICENSE|COPYING|Makefile|Dockerfile|CHANGELOG|AUTHORS|NEWS|TODO)/i.test(e.name) || !extOf(e.name) ? 'text' : 'data');
const picOf = (e, path) => { const k = kindOf(e); return k === 'dir' ? pic('d' + (SPECIAL[path] || ''), () => folderIcon(SPECIAL[path])) : k === 'odd' ? pic('odd', () => sheetIcon(e.type === 'l' ? 'x' : 'chip')) : k === 'bin' ? pic('bin', () => sheetIcon('terminal', 'moss')) : k === 'data' ? pic('data', () => sheetIcon('', 'ash')) : pic(k, () => sheetIcon(TYPES[k][1], TYPES[k][2])); };
const typeName = e => { const k = kindOf(e); return (e.link !== null ? (e.type === 'l' ? 'broken link' : 'link to ') : '') + (e.type === 'l' ? '' : k === 'dir' ? 'folder' : k === 'odd' ? ({ c: 'character device', b: 'block device', p: 'pipe', s: 'socket' })[e.type] : k === 'bin' ? 'program' : k === 'data' ? 'file' : TYPES[k][0]); };
const rwx = m => [6, 3, 0].map(s => (m >> s & 4 ? 'r' : '-') + (m >> s & 2 ? 'w' : '-') + (m >> s & 1 ? 'x' : '-')).join('');
// One pair of formatters per list, with the same 'today' for every row.
function fileDates() {
  const now = new Date(), today = now.toDateString();
  const date = new Intl.DateTimeFormat([], { year: 'numeric', month: 'short', day: 'numeric' });
  const time = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' });
  return t => {
    const d = new Date(t);
    if (isNaN(d)) return d.toString();
    return d.toDateString() === today ? 'Today ' + time.format(d) : date.format(d) + (now - d < 3e10 ? ' ' + time.format(d) : '');
  };
}

// small pictures of pictures
const thumbs = new Map(), thumbQueue = []; let thumbing = 0;
function thumb(img, path, e) {
  const key = path + e.mtime, t = thumbs.get(key);
  if (t) { img.src = t; img.classList.add('thumb'); return; }
  if (e.size > 16 << 20 && kindOf(e) === 'image' || !e.size) return;
  thumbQueue.push(async () => {
    if (!img.isConnected) return;
    let b;
    try {
      const own = kindOf(e) === 'exe'; b = await createImageBitmap(await loadImage(own ? (await fs.call('icon', path)).data : await fs.read(path), own ? 'ico' : extOf(path)));
      const s = Math.min(1, 192 / Math.max(b.width, b.height)), c = el('canvas', { width: Math.max(1, b.width * s | 0), height: Math.max(1, b.height * s | 0) });
      const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(b, 0, 0, c.width, c.height);
      const u = c.toDataURL('image/webp', .85); thumbs.set(key, u); if (thumbs.size > 400) thumbs.delete(thumbs.keys().next().value); img.src = u; img.classList.add('thumb');
    } catch {} finally { if (b) b.close(); }
  });
  const next = async () => { if (thumbing >= 2) return; thumbing++; while (thumbQueue.length) await thumbQueue.shift()(); thumbing--; }; next();
}
const loadImage = (data, ext) => new Promise((ok, no) => { const i = new Image(), u = URL.createObjectURL(new Blob([data], { type: MIME[ext] || '' })); i.onload = () => { if (!i.naturalWidth) { i.width = i.height = 256; } ok(i); setTimeout(() => URL.revokeObjectURL(u), 1000); }; i.onerror = () => { URL.revokeObjectURL(u); no(new Error('not a picture')); }; i.src = u; });

// ------------------------------------------------------------- opening
function openPath(path, e, view) {
  if (e.type === 'd') { if (view && view.go) view.go(path); else openFiles(path); return; }
  const k = kindOf(e), how = k === 'bin' ? 'bin' : k === 'data' ? 'ask' : (TYPES[k] || [])[3], n = baseOf(path);
  if (extOf(n) === 'desktop') return guard(fs.read(path, 65536).then(d => { const t = dec.decode(d), g = x => (new RegExp(`^${x}=(.*)$`, 'm').exec(t) || [])[1] || ''; const a = { n: g('Name') || n, exec: g('Exec'), term: g('Terminal') === 'true', path: g('Path') }; if (a.exec) runApp(a); else openEditor(path); }));
  if (how === 'edit') return e.mode & 0o111 && (k === 'script' || k === 'py') ? runOrEdit(path) : openEditor(path);
  if (how === 'view') return openViewer(path, view);
  if (how === 'extract') return extract(path);
  if (k === 'exe' && typeof runWindows === 'function') return runWindows(path);
  if (how === 'run') return launch(k === 'jar' ? `java -jar ${sh(path)}` : k === 'appimage' ? `appimage ${sh(path)}` : `wine ${sh(path)}`, n.replace(/\.appimage$/i, ''), dirOf(path));
  if (how === 'sqlite') return newShell(`sqlite3 ${sh(path)}`, n);
  if (how === 'bin') return fs.read(path, 4).then(d => d[0] === 127 ? inTerminal(`${sh(path)}; exec bash`, n, dirOf(path)) : d[0] === 35 && d[1] === 33 ? runOrEdit(path) : openEditor(path));
  const a = appsFor(path)[0]; if (a) return runApp(a, [path]);
  return fs.read(path, 4096).then(d => { if (d.includes(0)) openWith(path); else openEditor(path); });
}
async function runOrEdit(path) {
  const r = await ask({ title: baseOf(path), text: `“${baseOf(path)}” is a program. Run it, or look at what it says?`, buttons: ['Cancel', 'Edit', 'Run in a terminal'] });
  if (!r) return; if (r.button === 'Edit') openEditor(path); else inTerminal(`${sh(path)}; exec bash`, baseOf(path), dirOf(path));
}
const appsFor = path => { const m = MIME[extOf(path)]; return m ? extra.filter(a => a.mime.includes(m)) : []; };
async function openWith(path) {
  const r = await ask({ title: 'Open with', text: `Which program should open “${baseOf(path)}”?`, fields: [{ name: 'c', label: 'Command', value: '' }, { name: 't', type: 'checkbox', label: 'It runs in a terminal' }], buttons: ['Cancel', 'Open'] });
  if (r && r.values.c) { const c = `${r.values.c} ${sh(path)}`; if (r.values.t) inTerminal(c + '; exec bash', r.values.c, dirOf(path)); else launch(c, r.values.c, dirOf(path)); }
}

// ------------------------------------------------------------- one folder, as icons or as a list
const DND = 'application/x-vesper-files';
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }), collate = (a, b) => collator.compare(a, b);
const cols = { name: ['Name', (a, b) => collate(a.name, b.name)], size: ['Size', (a, b) => a.size - b.size], type: ['Type', (a, b) => collate(typeName(a), typeName(b))], mtime: ['Changed', (a, b) => a.mtime - b.mtime], mode: ['Permissions', (a, b) => a.mode - b.mode], user: ['Owner', (a, b) => collate(a.user, b.user)] };
let views = 0;
const MANY = 300;                      // a folder with more than that has elements only for what can be seen, and rows of one height
class FileView {
  constructor(o) {                     // { el, go, changed, desktop }
    Object.assign(this, { path: null, entries: [], byName: new Map(), sel: new Set(), shown: [], drawn: new Map(), rows: new Map(), geo: null, find: '', asked: 0, going: 0, got: 0 }, o);
    const b = this.el; b.classList.add('fileview'); b.tabIndex = 0; b.setAttribute('role', 'listbox'); b.setAttribute('aria-multiselectable', 'true'); this.id = 'files' + ++views;
    b.addEventListener('pointerdown', e => this.down(e));
    // A finger opens with one tap; with "Select more" of the menu taps choose instead, until nothing is chosen any more.
    // A mouse clicks twice on the same name.  The browser's own dblclick wants the same element, and the list may be drawn anew in between, or be another folder
    let last = null; b.addEventListener('click', e => {
      const i = this.itemOf(document.elementFromPoint(e.clientX, e.clientY) || e.target), n = i && i.dataset.n;
      if (this.finger) { if (this.held || e.target.closest('.head') || e.timeStamp - this.finger > 500) return; if (!n) this.select([]); else if (this.picking && this.sel.size) { if (!this.sel.delete(n)) this.sel.add(n); this.at = n; this.mark(); } else { this.select([n]); this.open(n); } return; }
      const twice = last && n && last.n === n && last.at === this.path && (e.detail > 1 || e.timeStamp - last.t < 500) && !e.ctrlKey && !e.shiftKey && !e.metaKey;
      last = twice || !n || e.ctrlKey || e.shiftKey || e.metaKey ? null : { n, t: e.timeStamp, at: this.path }; if (twice) this.open(n);
    });
    b.addEventListener('contextmenu', e => { e.preventDefault(); if (this.held) return; this.held = !!this.finger; this.menuAt(e.clientX, e.clientY, this.itemOf(e.target)); });
    b.addEventListener('keydown', e => this.key(e));
    b.addEventListener('dragstart', e => {
      const i = this.itemOf(e.target); if (!i) return e.preventDefault();
      if (!this.sel.has(i.dataset.n)) this.select([i.dataset.n]);
      e.dataTransfer.setData(DND, JSON.stringify(this.paths())); e.dataTransfer.setData('text/plain', this.paths().map(sh).join(' ')); e.dataTransfer.effectAllowed = 'all';
      const n = this.sel.size, g = el('div', { class: 'dragpic', html: `<img alt="" src="${$('img', i).src}">` }, n > 1 ? el('b', {}, n) : null); document.body.append(g); e.dataTransfer.setDragImage(g, 24, 24); setTimeout(() => g.remove());
    });
    dropTarget(b, ev => { const i = this.itemOf(ev.target), e = i && this.get(i.dataset.n); if (e && e.type === 'd' && !this.sel.has(e.name)) return [this.pathOf(e.name), i]; return this.path ? [this.path, b] : null; });
    if (this.desktop) return;
    b.addEventListener('scroll', () => this.window());
    b.addEventListener('wheel', e => { if (e.ctrlKey) { e.preventDefault(); zoomFiles(e.deltaY < 0 ? 1 : -1); } else if (b.dataset.view === 'compact' && !e.deltaX) b.scrollLeft += e.deltaY; }, { passive: false });
    this.ro = new ResizeObserver(() => { const g = this.geo; if (!g || !b.clientWidth || g.w === b.clientWidth && g.h === b.clientHeight) return; const i = Math.floor((g.sideways ? b.scrollLeft : b.scrollTop) / g.step) * g.per; this.measure(); this.window(true, Math.floor(i / this.geo.per) * this.geo.step); }); this.ro.observe(b);
  }
  get(n) { return this.byName.get(n); }
  pathOf(n) { return this.special && this.special[n] || join(this.path, n); }
  paths() { return [...this.sel].map(n => this.pathOf(n)); }
  itemOf(t) { return t.closest && t.closest('.item'); }
  async load(path, keep) {               // keep: only look again.  -> false if the answer came too late to matter
    const top = keep ? this.el.scrollTop : 0, left = keep ? this.el.scrollLeft : 0, me = ++this.asked; if (!keep) this.going = me;
    const r = await fs.list(path); if (keep ? path !== this.path || me < this.got : me !== this.going) return false;
    this.got = me;
    if (this.path !== r.path) { if (this.unwatch) this.unwatch(); this.unwatch = null; this.path = r.path; this.sel.clear(); this.was = null; if (!this.dead) this.unwatch = fs.watch(r.path, () => this.look()); }
    if (path === TRASH) fs.call('trashed').then(t => { const l = dec.decode(t.data).split('\0'); this.was = new Map(); for (let i = 0; i + 2 < l.length; i += 3) this.was.set(l[i], l[i + 1]); }, () => {});
    this.entries = r.entries; this.byName.clear(); this.freeOf = null;
    for (const e of r.entries) this.byName.set(e.name, e);
    for (const n of this.sel) if (!this.get(n)) this.sel.delete(n);
    this.draw(top, left); return true;
  }
  // something changed in here.  A large folder is not read again all the time while a program fills it
  async look() {
    if (this.looking) { this.looking = 2; return; } this.looking = 1; const path = this.path, t = performance.now();
    try { await this.load(path, true); } catch { if (this.go && this.path === path && path !== '/') this.go(dirOf(path)); }
    const took = performance.now() - t; if (took > 60) await wait(Math.min(3000, took * 4)); const more = this.looking === 2; this.looking = 0; if (more && !this.dead) this.look();
  }
  close() { this.dead = true; if (this.io) this.io.disconnect(); if (this.ro) this.ro.disconnect(); if (this.unwatch) this.unwatch(); }
  draw(top = this.el.scrollTop, left = this.el.scrollLeft) {
    const v = this.desktop ? 'icons' : cfg.view, f = cols[cfg.sort][1], s = cfg.down && !this.desktop ? -1 : 1, find = this.find.toLowerCase(), b = this.el;
    let l = this.entries.filter(e => (cfg.hidden && !this.desktop || e.name[0] !== '.') && (!find || e.name.toLowerCase().includes(find)));
    l.sort((a, b) => (b.type === 'd') - (a.type === 'd') || s * f(a, b) || collate(a.name, b.name));
    if (this.pinned) l = [...this.pinned, ...l];
    this.shown = l; b.dataset.view = v === 'thumbs' ? 'icons' : v; this.ic = (v === 'thumbs' ? [80, 96, 128, 160, 192] : v === 'compact' ? [16, 18, 20, 24, 32] : [32, 40, 48, 64, 96])[cfg.zoom]; b.style.setProperty('--ic', this.ic + 'px');
    if (this.io) this.io.disconnect();
    this.cut = clip.mode === 'move' ? new Set(clip.paths) : null; this.when = v === 'list' && fileDates(); this.drawn.clear(); this.rows.clear();
    for (let i = 0; i < l.length; i++) this.rows.set(l[i].name, i);
    if (this.at && !this.rows.has(this.at) && l.length) this.at = l[Math.min(this.atRow || 0, l.length - 1)].name; this.atRow = this.rows.get(this.at);        // the keyboard goes on where something was
    b.replaceChildren(...(v === 'list' ? [el('div', { class: 'row head', role: 'row' }, Object.entries(cols).map(([k, [n]]) => el('button', { class: 'c-' + k, onclick: () => { cfg.down = cfg.sort === k ? !cfg.down : false; cfg.sort = k; saveCfg(); redrawFiles(); } }, n, cfg.sort === k ? (cfg.down ? ' ▾' : ' ▴') : '')))] : []), this.above = el('div', { class: 'room', hidden: true }), this.below = el('div', { class: 'room', hidden: true }));
    const old = this.geo, row = old && Math.floor((old.sideways ? left : top) / old.step) * old.per; this.geo = null; for (const k of ['gridAutoRows', 'gridTemplateRows', 'gridAutoColumns', 'gridTemplateColumns']) b.style[k] = '';
    const many = !this.desktop && l.length > MANY; b.classList.toggle('many', many); if (many) { this.measure(); const g = this.geo; if (old && ['per', 'step', 'sideways'].some(k => old[k] !== g[k])) { top = left = Math.floor(row / g.per) * g.step; b.scrollLeft = 0; } }        // another view, or larger icons: the same names stay in sight
    this.window(true, v === 'compact' ? left : top); if (!many) { b.scrollTop = top; b.scrollLeft = left; }
    if (!l.length && !this.desktop) b.append(el('p', { class: 'empty' }, find ? 'Nothing with this name here.' : this.path === TRASH ? 'The trash is empty.' : 'This folder is empty.'));
    this.mark();
  }
  item(e) {
    const p = this.pathOf(e.name), i = el('img', { alt: '', draggable: false, src: picOf(e, p) }), ico = el('span', { class: 'ico' + (e.link !== null ? ' link' : '') + (this.cut && this.cut.has(p) ? ' cut' : '') }, i); if (kindOf(e) === 'image' || kindOf(e) === 'exe' && typeof runWindows === 'function') this.seen(i, p, e);
    if (this.when) return el('div', { class: 'item row', draggable: true, 'data-n': e.name }, el('span', { class: 'c-name' }, ico, el('span', { class: 'n' }, e.name)), el('span', { class: 'c-size' }, e.type === 'd' ? '' : mb(e.size)), el('span', { class: 'c-type' }, typeName(e)), el('span', { class: 'c-mtime' }, this.when(e.mtime)), el('span', { class: 'c-mode' }, rwx(e.mode)), el('span', { class: 'c-user' }, e.user));
    return el('div', { class: 'item', draggable: true, 'data-n': e.name, title: e.name.length > 24 ? e.name : '' }, ico, el('span', { class: 'n' }, this.desktop && e.name.endsWith('.desktop') ? e.name.slice(0, -8) : e.name));
  }
  // Where everything is in a large folder.  per: how many side by side (compact: one below the other); step: from one row (column) to the next; at: where the first one begins
  measure() {
    const b = this.el, v = b.dataset.view, long = this.shown.reduce((n, e) => Math.max(n, e.name.length), 1), s = b.style, w = b.clientWidth, h = b.clientHeight, ic = this.ic;
    if (v === 'list') this.geo = { per: 1, step: 28, at: 28, size: w, across: 0, list: true };
    else if (v === 'compact') { const per = Math.max(1, Math.floor((h - 11) / 27)), size = Math.ceil(Math.max(150, Math.min(260, long * 7.2) + ic + 20)); s.gridAutoColumns = size + 'px'; s.gridTemplateRows = `repeat(${per}, 26px)`; this.geo = { per, step: size + 10, at: 6, size: 26, across: 27, sideways: true }; }
    else { const per = Math.max(1, Math.floor((w - 16) / (ic + 54))), size = (w - 20 + 4) / per - 4, high = Math.ceil(ic + 18 + clamp(Math.ceil(long * 7.2 / (size - 10)), 1, 3) * 15.7); s.gridAutoRows = high + 'px'; s.gridTemplateColumns = `repeat(${per}, minmax(0, 1fr))`; this.geo = { per, step: high + 4, at: 10, size, across: size + 4 }; }
    Object.assign(this.geo, { w, h, first: 0, last: 0 });
  }
  box(i) {                             // where the item is in the list: { l, t, r, b }
    const g = this.geo; if (!g) { const n = this.drawn.get(i); return { l: n.offsetLeft, t: n.offsetTop, r: n.offsetLeft + n.offsetWidth, b: n.offsetTop + n.offsetHeight }; }
    const along = g.at + Math.floor(i / g.per) * g.step, across = (g.list ? 0 : g.sideways ? 6 : 10) + i % g.per * g.across;
    return g.sideways ? { l: along, t: across, r: along + g.step - 10, b: across + g.size } : { l: across, t: along, r: across + g.size, b: along + g.step - (g.list ? 0 : 4) };
  }
  // makes the elements for what can be seen, and for some more around it
  window(anew, to) {
    const l = this.shown, b = this.el, g = this.geo; let first = 0, last = l.length;
    if (g) {
      const room = g.sideways ? b.clientWidth : b.clientHeight, at = to ?? (g.sideways ? b.scrollLeft : b.scrollTop), a = Math.floor(at / g.step), z = Math.ceil((at + room) / g.step), spare = Math.ceil(room / g.step) + 2, all = Math.ceil(l.length / g.per);
      if (!anew && (a >= g.first / g.per + 2 || !g.first) && (z <= g.last / g.per - 2 || g.last >= l.length)) return;
      const f = clamp(a - spare, 0, all), t = clamp(z + spare, 0, all); first = f * g.per; last = Math.min(l.length, t * g.per); g.first = first; g.last = last;
      // Two empty elements take the room of what is not there.  Not padding: that would make the list itself so large, and then everything can be seen
      const gap = g.list ? 0 : g.sideways ? 10 : 4, side = g.sideways ? 'width' : 'height'; for (const [e, n] of [[this.above, f], [this.below, all - t]]) { e.hidden = !n; e.style[side] = n * g.step - gap + 'px'; }
      if (!g.list) b.style[g.sideways ? 'gridTemplateColumns' : 'gridTemplateRows'] = f ? f * g.step - gap + 'px' : '';
    } else if (!anew) return;
    for (const [i, n] of this.drawn) if (i < first || i >= last || l[i].name !== n.dataset.n) { n.remove(); this.drawn.delete(i); }
    let next = this.above.nextSibling;
    for (let i = first; i < last; i++) { let n = this.drawn.get(i); if (n) next = n.nextSibling; else { n = this.item(l[i]); if (this.sel.has(l[i].name)) n.classList.add('sel'); n.id = `${this.id}-${i}`; n.setAttribute('role', 'option'); n.setAttribute('aria-setsize', l.length); n.setAttribute('aria-posinset', i + 1); this.drawn.set(i, n); b.insertBefore(n, next); } }
    if (g && to !== undefined) if (g.sideways) b.scrollLeft = to; else b.scrollTop = to;
  }
  scrollTo(i) {
    if (!(i >= 0)) return; if (!this.geo) { this.drawn.get(i)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); return; }
    const b = this.el, x = this.box(i), top = this.geo.list ? 28 : 4;
    if (this.geo.sideways) b.scrollLeft = x.l < b.scrollLeft ? x.l - 6 : x.r > b.scrollLeft + b.clientWidth ? x.r + 6 - b.clientWidth : b.scrollLeft; else b.scrollTop = x.t - top < b.scrollTop ? x.t - top : x.b > b.scrollTop + b.clientHeight ? x.b + 4 - b.clientHeight : b.scrollTop;
    this.window();
  }
  seen(img, p, e) { if (!this.io) this.io = new IntersectionObserver(l => { for (const x of l) if (x.isIntersecting) { this.io.unobserve(x.target); thumb(x.target, x.target.path, x.target.entry); } }, { root: this.el, rootMargin: '100px' }); img.path = p; img.entry = e; this.io.observe(img); }
  mark() {
    for (const n of this.drawn.values()) { const s = this.sel.has(n.dataset.n); n.classList.toggle('sel', s); n.setAttribute('aria-selected', s); }
    const i = this.sel.size ? this.rows.get(this.at) : undefined; if (this.drawn.has(i)) this.el.setAttribute('aria-activedescendant', `${this.id}-${i}`); else this.el.removeAttribute('aria-activedescendant');
    if (this.changed) this.changed(this); }
  select(names, scroll) {
    this.sel = new Set(names); this.mark(); if (names.length === 1) this.at = names[0];
    if (scroll) { let first = Infinity; for (const n of this.sel) first = Math.min(first, this.rows.get(n) ?? Infinity); if (first < Infinity) this.scrollTo(first); }
  }
  open(n) { const e = this.get(n) || (this.pinned || []).find(x => x.name === n); if (e) openPath(this.pathOf(n), e, this); }
  down(e) {
    if (e.target.closest('.head')) return;
    const i = this.itemOf(e.target); if (!this.desktop || !i) this.el.focus({ preventScroll: true });
    this.finger = e.pointerType === 'touch' && e.timeStamp; this.held = false; if (i) i.draggable = !this.finger;      // else a long press would drag instead of opening the menu
    if (this.finger && e.isPrimary) this.press(e, i);
    if (e.button === 1 && i) { const x = this.get(i.dataset.n); if (x && x.type === 'd') { e.preventDefault(); if (this.newTab) this.newTab(this.pathOf(x.name)); } return; }
    if (e.button || this.finger) return;
    const n = i && i.dataset.n;
    if (i) {
      if (e.shiftKey && this.at) { const l = this.shown.map(x => x.name), a = l.indexOf(this.at), b = l.indexOf(n), r = l.slice(Math.min(a, b), Math.max(a, b) + 1), keep = this.at; this.select(e.ctrlKey ? [...this.sel, ...r] : r); this.at = keep; }
      else if (e.ctrlKey || e.metaKey) { if (this.sel.has(n)) this.sel.delete(n); else this.sel.add(n); this.at = n; this.mark(); }
      else if (!this.sel.has(n)) this.select([n]);
      else if (this.sel.size > 1) { const up = () => { removeEventListener('pointerup', up); if (!i.matches(':active') || Date.now() - t0 < 300) this.select([n]); }, t0 = Date.now(); addEventListener('pointerup', up); }
      this.at = n; return;
    }
    // a rubber band
    const old = e.ctrlKey ? new Set(this.sel) : new Set(), r0 = this.el.getBoundingClientRect(), x0 = e.clientX - r0.left, y0 = e.clientY - r0.top + this.el.scrollTop, left = this.el.scrollLeft, bars = [r0.left + this.el.clientWidth, r0.top + this.el.clientHeight]; this.select([...old]);
    if (e.clientX > bars[0] || e.clientY > bars[1]) return;
    const band = el('div', { class: 'band' }), list = this.shown.map((x, i) => ({ n: x.name, ...this.box(i) }));
    this.el.append(band);
    track(e, ev => {
      const r = this.el.getBoundingClientRect(), wide = this.el.dataset.view === 'compact'; if (!this.desktop) if (wide) { if (ev.clientX > r.right - 20) this.el.scrollLeft += 14; else if (ev.clientX < r.left + 20) this.el.scrollLeft -= 14; } else if (ev.clientY > r.bottom - 20) this.el.scrollTop += 14; else if (ev.clientY < r.top + 20) this.el.scrollTop -= 14;
      const x = ev.clientX - r.left + this.el.scrollLeft, y = ev.clientY - r.top + this.el.scrollTop, b = { l: Math.max(0, Math.min(x, x0 + left)), t: Math.max(0, Math.min(y, y0)), r: Math.max(x, x0 + left), b: Math.max(y, y0) };
      band.style.cssText = `left:${b.l}px;top:${b.t}px;width:${b.r - b.l}px;height:${b.b - b.t}px`;
      this.sel = new Set([...old, ...list.filter(i => i.l < b.r && i.r > b.l && i.t < b.b && i.b > b.t).map(i => i.n)]); this.mark();
    }, () => { band.remove(); this.el.focus({ preventScroll: true }); });
    e.preventDefault();
  }
  // A finger that stays where it is opens the menu.  Not every browser says so (contextmenu), and one that does may say it before or after this
  press(e, i) {
    const all = ['pointermove', 'pointerup', 'pointercancel', 'pointerdown', 'contextmenu'], stop = ev => {
      if (ev && ev.type === 'pointermove' && ev.pointerId === e.pointerId && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) <= 10) return;
      clearTimeout(t); for (const k of all) removeEventListener(k, stop, true);
    }, t = setTimeout(() => { stop(); if (this.dead) return; this.held = true; if (navigator.vibrate) navigator.vibrate(15); this.menuAt(e.clientX, e.clientY, i); }, 500);
    for (const k of all) addEventListener(k, stop, true);
  }
  menuAt(x, y, i) { this.picking = false; const n = i && i.dataset.n; if (i && !this.rows.has(n)) return; if (!i) this.select([]); else if (!this.sel.has(n)) { this.select([n]); this.at = n; } this.menu(x, y, !!i); }
  key(e) {
    if (e.target !== this.el) return;
    const c = e.ctrlKey || e.metaKey, l = this.shown, k = e.key, one = this.sel.size === 1 ? [...this.sel][0] : null;
    const move = d => { const i = this.rows.get(this.at) ?? -1, j = clamp(i < 0 ? 0 : i + d, 0, l.length - 1); if (!l[j]) return; if (e.shiftKey) { this.sel.add(l[j].name); this.at = l[j].name; this.mark(); } else this.select([l[j].name], true); };
    // how many are side by side; where they go on from top to bottom, one below the other
    const down = this.desktop || this.el.dataset.view === 'compact', side = () => { if (this.geo) return this.geo.per; if (cfg.view === 'list' && !this.desktop || !l.length) return 1; const k = down ? 'offsetLeft' : 'offsetTop', a = this.drawn.get(0)[k]; for (let i = 1; i < l.length; i++) if (this.drawn.get(i)[k] !== a) return i; return l.length; };
    const page = () => Math.max(1, Math.floor(this.el.clientHeight / (this.geo && !down ? this.geo.step : this.when ? 28 : this.ic + 40)) - 1) * (down ? 5 : side());
    const acts = { ArrowDown: () => move(down ? 1 : side()), ArrowUp: () => e.altKey ? this.up() : move(down ? -1 : -side()), ArrowRight: () => e.altKey ? this.forward && this.forward() : move(down ? side() : 1), ArrowLeft: () => e.altKey ? this.back && this.back() : move(down ? -side() : -1), Home: () => move(-1e9), End: () => move(1e9), PageDown: () => move(page()), PageUp: () => move(-page()),
      Enter: () => { if (e.altKey) this.act('props'); else this.openAll(8); }, Backspace: () => this.up(), F2: () => this.act('rename'), Delete: () => this.act(e.shiftKey ? 'delete' : 'trash'), F5: () => this.load(this.path, true), F4: () => termAt(this.path), Escape: () => { clip.mode = null; this.select([]); this.draw(); }, ContextMenu: () => { if (one) this.scrollTo(this.rows.get(one)); const i = one && this.drawn.get(this.rows.get(one)), r = (i || this.el).getBoundingClientRect(); this.menu(r.left + 40, r.top + 40, !!i); } };
    if (c && !e.altKey) { const f = { a: () => this.select(l.map(x => x.name)), c: () => this.act('copy'), x: () => this.act('cut'), v: () => this.act('paste'), h: () => { cfg.hidden = !cfg.hidden; saveCfg(); redrawFiles(); }, l: () => this.editPath && this.editPath(), f: () => e.shiftKey ? this.search && this.search() : this.filter && this.filter(), i: () => this.act('invert'), z: () => guard(e.shiftKey ? past.redo() : past.undo()), y: () => guard(past.redo()), '+': () => zoomFiles(1), '=': () => zoomFiles(1), '-': () => zoomFiles(-1), 0: () => zoomFiles(0) }[k.toLowerCase()]; if (f) { e.preventDefault(); f(); } return; }
    if (acts[k]) { e.preventDefault(); acts[k](); return; }
    if (k.length === 1 && !c && !e.altKey) {       // typing goes to the first name that starts like this
      e.preventDefault(); const t = Date.now(); this.typed = t - (this.typedAt || 0) < 900 ? this.typed + k : k; this.typedAt = t;
      const prefix = this.typed.toLowerCase(), x = l.find(x => x.name.toLowerCase().startsWith(prefix)); if (x) this.select([x.name], true);
    }
  }
  openAll(most) {
    const l = [...this.sel]; if (l.length > 1 && typeof openPlayer === 'function' && l.every(n => ['audio', 'video'].includes(kindOf(this.get(n) || { type: 'd' })))) openPlayer(this.paths(), 0); else for (const n of l.slice(0, most)) this.open(n);
  }
  up() { if (this.go && this.path !== '/') { const from = baseOf(this.path); Promise.resolve(this.go(dirOf(this.path))).then(() => this.select([from], true)); } }
  act(what) {
    const p = this.paths(), dir = this.path, one = p.length === 1 && this.get([...this.sel][0]);
    const f = {
      copy: () => { if (p.length) { Object.assign(clip, { mode: 'copy', paths: p }); navigator.clipboard.writeText(p.join('\n')).catch(() => {}); redrawFiles(); } }, cut: () => { if (p.length) { Object.assign(clip, { mode: 'move', paths: p }); redrawFiles(); } },
      paste: () => paste(dir), link: () => { if (clip.paths.length) guard(transfer('link', clip.paths, dir)); }, trash: () => { if (p.length) toTrash(p); }, delete: () => { if (p.length) guard(remove(p)); }, duplicate: () => { if (p.length) duplicate(p); },
      invert: () => this.select(this.shown.filter(x => !this.sel.has(x.name)).map(x => x.name)), props: () => properties(p.length ? p : [dir]), rename: () => p.length > 1 ? renameMany(p) : one && this.rename(one), dir: () => this.create('mkdir', 'New folder', 'New Folder'), file: () => this.create('new', 'New document', 'New Document.txt'),
    }[what]; if (f) f();
  }
  async rename(e) {
    const dot = e.type === 'd' ? 0 : e.name.replace(/\.tar\.\w+$/, '').lastIndexOf('.'), n = e.name.replace(/\.tar\.\w+$/, '').length;
    const r = await ask({ title: 'Rename', fields: [{ name: 'n', label: `A new name for “${e.name}”`, value: e.name }], buttons: ['Cancel', 'Rename'], select: dot > 0 ? dot : n });
    const to = r && r.values.n; if (!to || to === e.name) return; if (to.includes('/')) return toast('A name cannot contain “/”.', true);
    await guard(act(`Renaming “${e.name}”`, 'renames', this.path, e.name, to).then(() => this.load(this.path, true)).then(() => this.select([to], true)));
  }
  async create(op, title, name, text = '') {
    const taken = new Set(this.entries.map(e => e.name)); let n = name, k = 2; const [, stem, ext] = /^(.*?)(\.\w+)?$/.exec(name); while (taken.has(n)) n = `${stem} (${k++})${ext || ''}`;
    const r = await ask({ title, fields: [{ name: 'n', label: 'Name', value: n }], buttons: ['Cancel', 'Create'], select: op === 'new' ? n.lastIndexOf('.') : undefined }); if (!r || !r.values.n) return;
    if (r.values.n.includes('/')) return toast('A name cannot contain “/”.', true);
    const p = join(this.path, r.values.n);
    await guard(fs.call(op, p, ...(text ? [text] : [])).then(() => { past.add({ label: `Creating “${r.values.n}”`, back: () => fs.call('trash', p), again: () => fs.call(op, p, ...(text ? [text] : [])) }); return this.load(this.path, true); }).then(() => this.select([r.values.n], true)));
  }
  fileMenu() {
    const names = [...this.sel], p = this.paths(), e = names.length === 1 && (this.get(names[0]) || (this.pinned || []).find(x => x.name === names[0])), dir = e && e.type === 'd', path = p[0], inTrash = this.path === TRASH, k = e && kindOf(e), pinned = this.special && this.special[names[0]];
    if (pinned) return [{ label: 'Open', run: () => this.open(names[0]) }, path === TRASH ? { label: 'Empty the trash', icon: 'trash', run: emptyTrash } : { label: 'Open a terminal here', icon: 'terminal', run: () => termAt(path) }, '-', { label: 'Properties', icon: 'info', run: () => properties([path]) }];
    if (inTrash) return [{ label: 'Put back', icon: 'reload', run: () => restore(names) }, { label: 'Delete for good', icon: 'x', key: 'Del', danger: true, run: () => this.act('delete') }, '-', { label: 'Properties', icon: 'info', run: () => this.act('props') }];
    const withs = () => [{ label: 'Text Editor', icon: 'pen', run: () => openEditor(path) }, ...(['image', 'audio', 'video', 'pdf', 'html'].includes(k) ? [{ label: typeof openPlayer === 'function' && (k === 'audio' || k === 'video') ? 'Media Player' : 'Viewer', icon: k === 'audio' ? 'note' : k === 'video' ? 'film' : 'image', run: () => openViewer(path, this) }] : []), ...(k === 'exe' ? [{ label: 'Wine', icon: 'glass', run: () => launch(`wine ${sh(path)}`, e.name, this.path) }] : []), ...(k === 'jar' ? [{ label: 'Java', icon: 'cup', run: () => launch(`java -jar ${sh(path)}`, e.name, this.path) }] : []), ...(k === 'html' ? [{ label: 'Dillo', icon: 'globe', run: () => launch(`dillo ${sh(path)}`, 'Dillo') }] : []), ...appsFor(path).map(a => ({ label: a.n, icon: a.pic || 'window', run: () => runApp(a, [path]) })), '-', { label: 'Another program…', run: () => openWith(path) }];
    return [{ label: names.length > 1 ? `Open ${names.length} items` : 'Open', key: '↵', run: () => this.openAll(12) },
      dir && this.newTab && { label: 'Open in a new tab', icon: 'plus', run: () => this.newTab(path) }, dir && { label: 'Open in a new window', icon: 'window', run: () => openFiles(path) }, dir && { label: 'Open a terminal here', icon: 'terminal', run: () => termAt(path) },
      e && !dir && { label: 'Open with', sub: withs }, (k === 'bin' || k === 'script' || k === 'py') && { label: 'Run in a terminal', icon: 'terminal', run: () => inTerminal(`${k === 'py' && !(e.mode & 0o111) ? 'python3 ' : k === 'script' && !(e.mode & 0o111) ? 'bash ' : ''}${sh(path)}; exec bash`, e.name, this.path) }, e && k === 'zip' && { label: 'Extract here', icon: 'zip', run: () => extract(path) }, e && k === 'appimage' && { label: 'Add to the menu', icon: 'plus', run: () => guard(fs.sh(`appimage --add ${sh(path)} 2>&1`).then(() => { loadApps(); toast(`${e.name} is in the menu`); })) },
      '-', { label: 'Cut', icon: 'cut', key: 'Ctrl+X', run: () => this.act('cut') }, { label: 'Copy', icon: 'copy', key: 'Ctrl+C', run: () => this.act('copy') }, dir && { label: 'Paste into the folder', icon: 'paste', off: !clip.mode, run: () => paste(path) },
      '-', { label: 'Move to the trash', icon: 'trash', key: 'Del', run: () => this.act('trash') }, { label: 'Delete', key: 'Shift+Del', danger: true, run: () => this.act('delete') }, { label: 'Rename…', icon: 'pen', key: 'F2', run: () => this.act('rename') }, { label: 'Duplicate', run: () => this.act('duplicate') },
      '-', { label: 'Compress…', icon: 'zip', run: () => compress(p) }, { label: 'Send to', sub: () => [{ label: 'Your computer', icon: 'download', run: () => download(p) }, { label: 'Desktop (link)', icon: 'screen', run: () => guard(transfer('link', p, DESKTOP)) }, { label: 'Clipboard, as text', icon: 'copy', run: () => copied(p.join('\n')) }] }, k === 'image' && e && { label: 'Use as wallpaper', icon: 'image', run: () => setWall(path) }, dir && { label: 'Add to the bookmarks', icon: 'star', run: () => addPlace(path) },
      '-', { label: 'Properties…', icon: 'info', key: 'Alt+↵', run: () => this.act('props') }];
  }
  spaceMenu() {
    if (this.path === TRASH) return [{ label: 'Empty the trash', icon: 'trash', run: emptyTrash }, { label: 'Select all', key: 'Ctrl+A', run: () => this.select(this.shown.map(x => x.name)) }];
    return [{ label: 'New folder…', icon: 'folder', run: () => this.act('dir') }, { label: 'New document', icon: 'page', sub: () => [{ label: 'Empty file…', run: () => this.act('file') }, { label: 'Shell script…', run: () => this.create('new', 'New shell script', 'script.sh', '#!/bin/sh\n') }, { label: 'Python program…', run: () => this.create('new', 'New Python program', 'program.py', '#!/usr/bin/env python3\n') }, { label: 'Web page…', run: () => this.create('new', 'New web page', 'page.html', '<!DOCTYPE html>\n<meta charset="utf-8">\n<title>Page</title>\n<h1>Hello</h1>\n') }, has.java && { label: 'Java program…', run: () => this.create('new', 'New Java program', 'Main.java', 'public class Main {\n    public static void main(String[] args) {\n        System.out.println("Hello");\n    }\n}\n') }].filter(Boolean) },
      '-', { label: 'Paste', icon: 'paste', key: 'Ctrl+V', off: !clip.mode, run: () => this.act('paste') }, { label: 'Paste as links', icon: 'link', off: !clip.mode, run: () => this.act('link') }, { label: 'Upload from your computer', icon: 'upload', sub: () => uploadMenu(this.path) }, '-', { label: 'Select all', key: 'Ctrl+A', run: () => this.select(this.shown.map(x => x.name)) }, { label: 'Open a terminal here', icon: 'terminal', run: () => termAt(this.path) },
      ...(this.desktop ? ['-', { label: 'Change the wallpaper…', icon: 'image', run: () => openSettings('look') }] : ['-', { label: 'Arrange by', sub: () => sortMenu() }, { label: 'Hidden files', key: 'Ctrl+H', check: cfg.hidden, run: () => { cfg.hidden = !cfg.hidden; saveCfg(); redrawFiles(); } }, { label: 'Properties…', icon: 'info', run: () => properties([this.path]) }])];
  }
  menu(x, y, item) { popup(!item ? this.spaceMenu() : this.finger ? [...this.fileMenu(), '-', { label: 'Select more', icon: 'check', run: () => { this.picking = true; } }] : this.fileMenu(), x, y); }
}
const sortMenu = () => [...Object.entries(cols).map(([k, [n]]) => ({ label: n, check: cfg.sort === k, run: () => { cfg.sort = k; saveCfg(); redrawFiles(); } })), '-', { label: 'The other way round', check: cfg.down, run: () => { cfg.down = !cfg.down; saveCfg(); redrawFiles(); } }];
const zoomFiles = d => { cfg.zoom = d ? clamp(cfg.zoom + d, 0, 4) : 2; saveCfg(); redrawFiles(); };
const termAt = path => newShell(null, baseOf(path), { cwd: path });

// things that can be dropped on; at(e) -> [folder, element to light up]
function dropTarget(e, at) {
  let lit = null; const light = x => { if (lit !== x) { if (lit) lit.classList.remove('into'); lit = x; if (x) x.classList.add('into'); } };
  const ok = ev => ev.dataTransfer.types.includes(DND) || ev.dataTransfer.types.includes('Files');
  e.addEventListener('dragover', ev => { if (!ok(ev)) return; const t = at(ev); if (!t) return; ev.preventDefault(); ev.stopPropagation(); light(t[1]); ev.dataTransfer.dropEffect = ev.dataTransfer.types.includes('Files') || ev.ctrlKey && !ev.shiftKey ? 'copy' : ev.ctrlKey && ev.shiftKey || ev.altKey ? 'link' : 'move'; $('#drop').hidden = true; });
  e.addEventListener('dragleave', ev => { if (!e.contains(ev.relatedTarget)) light(null); });
  e.addEventListener('drop', ev => {
    light(null); if (!ok(ev)) return; const t = at(ev); if (!t) return; ev.preventDefault(); ev.stopPropagation(); dropped();
    const d = ev.dataTransfer.getData(DND);
    if (d) { const p = JSON.parse(d).filter(x => x !== t[0]), how = ev.ctrlKey && ev.shiftKey || ev.altKey ? 'link' : ev.ctrlKey ? 'copy' : 'move'; if (t[0] === TRASH && how === 'move') toTrash(p); else guard(transfer(how, p, t[0])); } else takeDrop(ev.dataTransfer, t[0]);
  });
}

// ------------------------------------------------------------- the window
const fileWins = new Set();
const redrawFiles = () => { for (const w of fileWins) { for (const t of w.tabs) t.stale = t !== w.view; if (w.view && w.view.path) { w.view.draw(); w.tools(); } } if (deskView && deskView.path) deskView.draw(); };
const places = () => { try { return JSON.parse(localStorage.getItem('vesper-places') || '[]'); } catch { return []; } };
const savePlaces = l => { try { localStorage.setItem('vesper-places', JSON.stringify(l)); } catch {} for (const w of fileWins) w.drawSide(); };
const addPlace = p => { const l = places(); if (!l.includes(p)) savePlaces([...l, p]); };
const extraPlaces = () => typeof sharePlaces === 'function' ? sharePlaces() : [];        // folders of this computer (web/share.js)
addEventListener('vesper-shares', () => { for (const w of fileWins) w.drawSide(); });
const placeName = p => p === HOME ? 'Home' : p === TRASH ? 'Trash' : p === '/' ? 'File System' : baseOf(p);
class FileWin {
  constructor(path) {
    this.tabs = []; fileWins.add(this);
    const b = (id, label, ic, f) => el('button', { class: 'fb', title: label, 'aria-label': label, 'data-id': id, onclick: f, html: icon(ic) });
    const m = (n, f) => el('button', { class: 'mb', onclick: e => { const r = e.currentTarget.getBoundingClientRect(); popup(f(), r.left, r.bottom + 2); }, onpointerenter: e => { if (openMenus.length && openMenus.bar === this) e.currentTarget.click(); } }, n);
    this.box = el('div', { class: 'files' },
      el('div', { class: 'menubar' }, m('File', () => this.menuFile()), m('Edit', () => this.menuEdit()), m('Go', () => this.menuGo()), m('Bookmarks', () => this.menuMarks()), m('View', () => this.menuView()), m('Tools', () => this.menuTools())),
      el('div', { class: 'ftools' }, b('tab', 'New tab', 'newtab', () => this.newTab(this.view.path)), b('back', 'Back', 'left', () => this.hist(-1)), b('fwd', 'Forward', 'right', () => this.hist(1)), b('up', 'Up', 'up', () => this.view.up()), b('home', 'Home', 'home', () => this.go(HOME)), this.bar = el('div', { class: 'pathbar', onclick: e => { if (e.target === this.bar) this.editPath(); } }), b('go', 'Go', 'go', () => this.goTyped())),
      this.filter = el('div', { class: 'ftools filter', hidden: true }, el('span', {}, 'Show only names with'), this.find = el('input', { type: 'search', class: 'ffind', 'aria-label': 'Show only names with', spellcheck: false, oninput: () => { this.view.find = this.find.value; this.view.draw(); }, onkeydown: e => { if (e.key === 'Enter') this.view.el.focus(); if (e.key === 'Escape') { this.showFilter(false); e.stopPropagation(); } } }), el('button', { class: 'fb', 'aria-label': 'Close', title: 'Close', html: icon('x'), onclick: () => this.showFilter(false) })),
      el('div', { class: 'fmain' }, el('div', { class: 'places' }, el('h4', {}, 'Places'), this.side = el('nav', { 'aria-label': 'Places' })), el('div', { class: 'fcol' }, this.tabbar = el('div', { class: 'ftabs', role: 'tablist', hidden: true }), this.stack = el('div', { class: 'fstack' }))), this.status = el('div', { class: 'fstatus two' }, this.stat1 = el('span', {}), this.stat2 = el('span', {})));
    this.win = new Win({ title: 'Files', icon: url2img(picOf({ type: 'd', name: '' }, '')), w: 820, h: 520, min: [320, 220], content: this.box, class: 'filewin', hidden: true, onfocus: () => { if (this.view && !this.win.root.contains(document.activeElement)) this.view.el.focus({ preventScroll: true }); }, ondestroy: () => { for (const t of this.tabs) t.close(); fileWins.delete(this); } });
    this.drawSide(); this.newTab(path); this.win.show();
  }
  newTab(path) {
    const v = new FileView({ el: el('div', { role: 'listbox', 'aria-label': 'Files' }), hist: [], h: -1, go: (p, how) => this.go(p, how, v), back: () => this.hist(-1), forward: () => this.hist(1), newTab: p => this.newTab(p), editPath: () => this.editPath(), filter: () => this.showFilter(true), search: () => this.askSearch(), changed: () => { if (this.view === v) this.count(); } });
    this.tabs.push(v); this.stack.append(v.el); this.show(v); this.go(path, null, v);
  }
  showFilter(on) { this.filter.hidden = !on; if (on) { this.find.focus(); this.find.select(); } else { this.find.value = this.view.find = ''; this.view.draw(); this.view.el.focus({ preventScroll: true }); } }
  show(v) { this.view = v; for (const t of this.tabs) t.el.hidden = t !== v; if (v.stale && v.path) v.draw(); v.stale = false; this.find.value = v.find; this.filter.hidden = !v.find; this.drawTabs(); this.tools(); if (v.path) this.count(); v.el.focus({ preventScroll: true }); }
  closeTab(v) { if (this.tabs.length === 1) return this.win.close(); const i = this.tabs.indexOf(v); v.close(); v.el.remove(); this.tabs.splice(i, 1); if (this.view === v) this.show(this.tabs[Math.max(0, i - 1)]); else this.drawTabs(); }
  drawTabs() { this.tabbar.hidden = this.tabs.length < 2; this.tabbar.replaceChildren(...this.tabs.map(t => el('div', { class: 'ftab', role: 'tab', 'aria-selected': t === this.view, tabIndex: 0, onclick: () => this.show(t), onauxclick: e => { if (e.button === 1) this.closeTab(t); } }, el('span', {}, t.path ? placeName(t.path) : '…'), el('button', { class: 'wb', 'aria-label': 'Close tab', html: icon('x'), onclick: e => { e.stopPropagation(); this.closeTab(t); } })))); }
  async go(path, how, v = this.view) {
    this.box.classList.add('busy');
    try {
      if (path === TRASH) await fs.call('mkdirs', TRASH);
      if (!await v.load(path)) return; v.find = ''; if (this.view === v) { this.find.value = ''; this.filter.hidden = true; }
      if (how !== 'hist') { v.hist = v.hist.slice(0, v.h + 1); if (v.hist[v.h] !== v.path) { v.hist.push(v.path); v.h++; } }
      this.win.setTitle(placeName(this.view.path || '/')); this.drawTabs(); this.tools(); this.drawSide();
    } catch (e) { toast(e.message, true); if (!v.path) { if (path !== '/') return this.go(HOME === path ? '/' : HOME, how, v); } this.tools(); } finally { this.box.classList.remove('busy'); }
  }
  hist(d) { const v = this.view; if (v.hist[v.h + d]) { v.h += d; this.go(v.hist[v.h], 'hist'); } }
  tools() {
    const v = this.view; if (!v) return; const set = (n, off) => { $(`[data-id=${n}]`, this.box).disabled = off; };
    set('back', v.h < 1); set('fwd', v.h >= v.hist.length - 1); set('up', !v.path || v.path === '/'); if (!v.path) return;
    if (!cfg.crumbs) { if (!this.typed || !this.typed.isConnected) this.bar.replaceChildren(this.typed = this.pathField()); if (document.activeElement !== this.typed) this.typed.value = v.path; return; }
    const parts = [], root = v.path === TRASH || v.path.startsWith(TRASH + '/') ? TRASH : v.path === HOME || v.path.startsWith(HOME + '/') ? HOME : '/';
    for (let p = v.path; ; p = dirOf(p)) { parts.unshift(p); if (p === root || p === '/') break; }
    this.bar.replaceChildren(...parts.map((p, i) => { const b = el('button', { class: 'crumb' + (p === v.path ? ' on' : ''), title: p, onclick: () => this.go(p) }); if (!i) b.innerHTML = icon(SPECIAL[p] || 'folder'); b.append(!i && p === '/' ? 'File System' : placeName(p)); dropTarget(b, () => [p, b]); return b; }));
    this.bar.scrollLeft = 1e5;
  }
  goTyped() { if (!this.typed || !this.typed.isConnected) return this.view.load(this.view.path, true); const p = this.typed.value.trim().replace(/^~/, HOME) || '/'; this.view.el.focus({ preventScroll: true }); this.go(p[0] === '/' ? p : join(this.view.path, p)); }
  pathField() {
    const i = el('input', { type: 'text', value: this.view.path, spellcheck: false, 'aria-label': 'Path', onkeydown: e => { if (e.key === 'Enter') this.goTyped(); else if (e.key === 'Escape') { e.stopPropagation(); i.value = this.view.path; this.view.el.focus(); } else if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); const d = i.value.slice(0, i.value.lastIndexOf('/') + 1), q = i.value.slice(d.length); fs.list(d || '/').then(r => { const l = r.entries.filter(x => x.type === 'd' && x.name.startsWith(q)).map(x => x.name); if (l.length) { let c = l[0]; for (const n of l) while (!n.startsWith(c)) c = c.slice(0, -1); i.value = d + c + (l.length === 1 ? '/' : ''); } }, () => {}); } }, onblur: () => this.tools() });
    dropTarget(this.bar, () => [this.view.path, this.bar]); return i;
  }
  editPath() { if (cfg.crumbs) this.bar.replaceChildren(this.typed = this.pathField()); this.typed.focus(); this.typed.select(); }
  async count() {
    const v = this.view, l = v.shown, s = v.sel.size ? [...v.sel].map(n => l[v.rows.get(n)]).filter(Boolean) : l, files = s.filter(e => e.type !== 'd'), size = files.reduce((n, e) => n + e.size, 0);
    const what = s.length === 1 && v.sel.size ? `“${s[0].name}” ${s[0].type === 'd' ? typeName(s[0]) : `(${mb(s[0].size)}) ${typeName(s[0])}`}${v.path === TRASH && v.was && v.was.has(s[0].name) ? `, was in ${dirOf(v.was.get(s[0].name))}` : ''}` : v.sel.size ? `${s.length} items selected${files.length ? ` (${mb(size)})` : ''}` : `${l.length} item${l.length === 1 ? '' : 's'}${v.entries.length > l.length && !v.find ? ` (${v.entries.length - l.length} hidden)` : ''}${files.length ? `, ${mb(size)}` : ''}`;
    this.stat1.textContent = what; this.stat2.textContent = v.free ? `Free space: ${mb(v.free)}${v.all ? ` (Total: ${mb(v.all)})` : ''}` : '';
    if (v.freeOf !== v.path) { v.freeOf = v.path; try { [v.free, v.all] = (await fs.call('space', v.path)).text.split(' ').map(Number); if (this.view === v) this.count(); } catch {} }
  }
  drawSide() {
    const here = this.view && this.view.path, row = (p, ic, name, more) => { const b = el('button', { class: 'place' + (p === here ? ' on' : ''), title: p, onclick: () => this.go(p), onauxclick: e => { if (e.button === 1) this.newTab(p); }, oncontextmenu: e => { e.preventDefault(); popup([{ label: 'Open', run: () => this.go(p) }, { label: 'Open in a new tab', run: () => this.newTab(p) }, { label: 'Open in a new window', run: () => openFiles(p) }, ...(more || [])], e.clientX, e.clientY); }, html: icon(ic) }); b.append(el('span', {}, name)); dropTarget(b, () => [p, b]); return b; };
    this.side.replaceChildren(row(HOME, 'home', 'Home'), row(DESKTOP, 'screen', 'Desktop'), row(TRASH, 'trash', 'Trash', ['-', { label: 'Empty the trash', run: emptyTrash }]), row('/', 'db', 'File System'), ...(has.wine ? [row(HOME + '/.wine/drive_c', 'glass', 'Drive C:')] : []),
      ...(places().length ? [el('hr')] : []), ...places().map(p => row(p, 'folder', baseOf(p), ['-', { label: 'Remove from the bookmarks', run: () => savePlaces(places().filter(x => x !== p)) }])), ...extraPlaces().map(p => { const b = row(p.path, p.icon, p.name, p.menu); if (p.off) { b.classList.add('off'); b.addEventListener('click', e => { e.stopImmediatePropagation(); p.run(); }, true); } return b; }));
  }
  async askSearch() { const r = await ask({ title: 'Find files', text: `Everything below “${placeName(this.view.path)}” that has all of this:`, fields: [{ name: 'q', label: 'In its name, for example photo or *.jpg', value: '' }, { name: 't', label: 'In its text', value: '' }], buttons: ['Cancel', 'Find'] }); if (r) this.search(r.values.q, r.values.t); }
  async search(q, text = '') {
    q = q.trim(); if (!q && !text) return; const v = this.view, dir = v.path, what = [q && `“${q}”`, text && `“${text}” inside`].filter(Boolean).join(' with '); let id, n = 0;
    const list = el('div', { class: 'results' }), says = el('span', {}, 'Searching…'), stop = el('button', { class: 'btn', onclick: () => fs.cancel(id) }, 'Stop'), w = new Win({ title: `Search: ${q || text}`, icon: tile('search', 'sea'), w: 560, h: 400, parent: this.win, content: el('div', { class: 'files' }, el('div', { class: 'searchhead' }, says, stop), list), ondestroy: () => fs.cancel(id) });
    const row = e => { const p = join(dir, e.name), at = e.name; e.name = baseOf(p); return el('button', { class: 'result', title: p, ondblclick: () => openPath(p, e), onclick: ev => { if (ev.detail === 1) this.go(dirOf(p), null, v).then(() => v.select([baseOf(p)], true)); } }, el('img', { alt: '', src: picOf(e, p) }), el('span', {}, e.name, el('small', {}, at.includes('/') ? dirOf(p) : dir), e.more ? el('small', { class: 'line' }, e.more) : null)); };
    try {
      const r = await fs.call('search', dir, 1000, cfg.hidden ? 1 : 0, q.toLowerCase(), q.toUpperCase(), text.toLowerCase(), text.toUpperCase(), { id: i => { id = i; }, onpart: d => { const l = fs.parse(d, 0, 4); n += l.length; list.append(...l.map(row)); }, onprogress: (d, a, at, k) => { says.textContent = `${n} found, ${k.toLocaleString()} looked at: ${at}`; } });
      says.textContent = !n ? `Nothing below ${dir} has ${what}.` : r.text.endsWith(' 1') ? `The first ${n.toLocaleString()}. There may be more.` : `${n.toLocaleString()} found below ${dir}`;
    } catch (e) { says.textContent = e.message === 'Stopped' ? `${n} found, then stopped` : e.message; } stop.remove();
  }
  menuFile() { const v = this.view; return [{ label: 'New tab', icon: 'plus', run: () => this.newTab(v.path) }, { label: 'New window', icon: 'window', run: () => openFiles(v.path) }, '-', ...(v.path === TRASH ? [] : [{ label: 'New folder…', icon: 'folder', run: () => v.act('dir') }, { label: 'New document…', icon: 'page', run: () => v.act('file') }, '-']), ...(v.sel.size ? v.fileMenu().filter(x => x && !['Cut', 'Copy', 'Rename…', 'Duplicate'].includes(x.label)) : [{ label: 'Open a terminal here', icon: 'terminal', run: () => termAt(v.path) }, { label: 'Properties…', icon: 'info', run: () => properties([v.path]) }]), '-', { label: 'Empty the trash', icon: 'trash', run: emptyTrash }, { label: 'Close the window', icon: 'x', run: () => this.win.close() }]; }
  menuEdit() { const v = this.view, n = v.sel.size, u = past.done.at(-1), r = past.undone.at(-1); return [{ label: u ? `Undo: ${u.label}` : 'Undo', icon: 'left', key: 'Ctrl+Z', off: !u, run: () => guard(past.undo()) }, { label: r ? `Again: ${r.label}` : 'Do again', icon: 'right', key: 'Ctrl+Y', off: !r, run: () => guard(past.redo()) }, '-', { label: 'Cut', icon: 'cut', key: 'Ctrl+X', off: !n, run: () => v.act('cut') }, { label: 'Copy', icon: 'copy', key: 'Ctrl+C', off: !n, run: () => v.act('copy') }, { label: 'Paste', icon: 'paste', key: 'Ctrl+V', off: !clip.mode, run: () => v.act('paste') }, { label: 'Paste as links', icon: 'link', off: !clip.mode, run: () => v.act('link') }, '-', { label: 'Select all', key: 'Ctrl+A', run: () => v.select(v.shown.map(x => x.name)) }, { label: 'Select by pattern…', run: async () => { const r = await ask({ title: 'Select by pattern', fields: [{ name: 'p', label: 'Names like', value: '*.txt' }], buttons: ['Cancel', 'Select'] }); if (r) { const x = new RegExp('^' + r.values.p.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i'); v.select(v.shown.filter(e => x.test(e.name)).map(e => e.name), true); } } }, { label: 'Invert the selection', key: 'Ctrl+I', run: () => v.act('invert') }, '-', { label: 'Rename…', icon: 'pen', key: 'F2', off: !n, run: () => v.act('rename') }, { label: 'Duplicate', off: !n, run: () => v.act('duplicate') }]; }
  menuView() {
    const view = (k, n) => ({ label: n, check: cfg.view === k, run: () => { cfg.view = k; saveCfg(); redrawFiles(); } });
    return [{ label: 'Reload', icon: 'reload', key: 'F5', run: () => this.view.load(this.view.path, true) }, '-', view('icons', 'Icon view'), view('compact', 'Compact view'), view('thumbs', 'Thumbnail view'), view('list', 'Detailed list view'), '-', { label: 'Arrange by', sub: sortMenu }, { label: 'Show hidden', key: 'Ctrl+H', check: cfg.hidden, run: () => { cfg.hidden = !cfg.hidden; saveCfg(); redrawFiles(); } }, { label: 'Filter…', key: 'Ctrl+F', run: () => this.showFilter(true) }, '-', { label: 'Larger', key: 'Ctrl++', run: () => zoomFiles(1) }, { label: 'Smaller', key: 'Ctrl+-', run: () => zoomFiles(-1) }, { label: 'Normal size', key: 'Ctrl+0', run: () => zoomFiles(0) }, '-',
      { label: 'Side pane', check: cfg.tree, run: () => { cfg.tree = !cfg.tree; saveCfg(); for (const w of fileWins) w.box.classList.toggle('noside', !cfg.tree); } }, { label: 'Path as buttons', check: !!cfg.crumbs, run: () => { cfg.crumbs = !cfg.crumbs; saveCfg(); for (const w of fileWins) { w.typed = null; w.tools(); } } }];
  }
  menuMarks() { const p = this.view.path; return [{ label: 'Add to the bookmarks', icon: 'star', off: places().includes(p), run: () => addPlace(p) }, '-', ...places().map(x => ({ label: baseOf(x), icon: 'folder', title: x, run: () => this.go(x) }))]; }
  menuTools() {
    const v = this.view; return [{ label: 'Open the folder in a terminal', icon: 'terminal', key: 'F4', run: () => termAt(v.path) }, { label: 'Find files…', icon: 'search', key: 'Ctrl+Shift+F', run: () => this.askSearch() }, '-', { label: 'Upload from your computer', icon: 'upload', sub: () => uploadMenu(v.path) }, { label: 'Download to your computer', icon: 'download', run: () => download(v.sel.size ? v.paths() : [v.path]) }];
  }
  menuGo() { const v = this.view; return [{ label: 'Back', icon: 'left', key: 'Alt+←', off: v.h < 1, run: () => this.hist(-1) }, { label: 'Forward', icon: 'right', off: v.h >= v.hist.length - 1, run: () => this.hist(1) }, { label: 'Up', icon: 'up', key: 'Alt+↑', off: v.path === '/', run: () => v.up() }, '-', { label: 'Home', icon: 'home', run: () => this.go(HOME) }, { label: 'Desktop', icon: 'screen', run: () => this.go(DESKTOP) }, { label: 'Trash', icon: 'trash', run: () => this.go(TRASH) }, { label: 'File System', icon: 'chip', run: () => this.go('/') }, '-', { label: 'Location…', key: 'Ctrl+L', run: () => this.editPath() }]; }
}
const url2img = u => `<img alt="" src="${u}">`;
const openFiles = path => { const w = new FileWin(path); w.box.classList.toggle('noside', !cfg.tree); return w; };

// ------------------------------------------------------------- properties, and renaming many
async function properties(paths) {
  const st = await fs.stat(...paths).catch(() => []); if (!st.length) return toast('It is not there any more.', true);
  const e = st[0], one = st.length === 1, path = paths[0], name = baseOf(path); if (one) e.name = name;
  const size = el('span', {}, '…'), row = (k, v) => v == null ? null : [el('dt', {}, k), el('dd', {}, v)];
  const general = el('dl', {}, row('Name', one ? (path === '/' ? '/' : name) : `${st.length} items`), row('Kind', one ? typeName(e) : [...new Set(st.map(x => typeName({ ...x, name: baseOf(x.name) })))].slice(0, 4).join(', ')), one && e.link !== null ? row('Link to', e.link) : null, row('In', dirOf(path)), row('Size', size), one ? row('Changed', new Date(e.mtime).toLocaleString()) : null, one && kindOf(e) === 'image' ? row('Picture', el('span', { class: 'dim' }, '…')) : null);
  const bits = [['Owner', 6], ['Group', 3], ['Others', 0]], who = {}, access = (m, s) => String(m >> s & 6);
  const perm = el('dl', {}, row('Owner', el('input', { type: 'text', value: e.user, spellcheck: false, 'data-k': 'user' })), row('Group', el('input', { type: 'text', value: e.group, spellcheck: false, 'data-k': 'group' })), bits.map(([n, s]) => { const x = who[s] = el('select', {}, [['6', 'Read and write'], ['4', 'Read only'], ['2', 'Write only'], ['0', 'Nothing']].map(([v, t]) => el('option', { value: v }, t))); x.value = access(e.mode, s); return row(n, x); }));
  const exec = el('input', { type: 'checkbox', checked: !!(e.mode & 0o111) }), deep = el('input', { type: 'checkbox' }), dir = st.some(x => x.type === 'd');
  const panes = [el('div', {}, el('div', { class: 'prophead' }, el('img', { alt: '', src: one ? picOf(e, path) : picOf({ type: '-', name: 'x' }) }), el('b', {}, one ? name : `${st.length} items`)), general),
    el('div', { hidden: true }, perm, el('label', { class: 'check' }, exec, el('span', {}, dir ? 'May be entered (folders) or run (files)' : 'May be run as a program')), dir ? el('label', { class: 'check' }, deep, el('span', {}, 'Everything inside as well')) : null, el('p', { class: 'note' }, `Now: ${rwx(e.mode)} (${(e.mode & 0o7777).toString(8)})`), el('div', { class: 'btns end' }, el('button', { class: 'btn main', onclick: async () => {
      const u = $('[data-k=user]', perm).value.trim(), g = $('[data-k=group]', perm).value.trim(), rw = [6, 3, 0].map(s => who[s].value === access(e.mode, s) && !deep.checked && one ? '-' : who[s].value).join('');
      try { await act(`Permissions of ${some(paths)}`, 'perm', rw, exec.checked === !!(e.mode & 0o111) ? '-' : exec.checked ? 1 : 0, u === e.user ? '' : u, g === e.group ? '' : g, deep.checked ? 1 : 0, ...paths); w.destroy(); redrawAll(); } catch (er) { if (er.message !== 'Stopped') toast(er.message, true); }
    } }, 'Apply')))];
  const tabs = ['General', 'Permissions'].map((n, i) => el('button', { class: 'ptab' + (i ? '' : ' on'), onclick: () => { panes.forEach((p, j) => { p.hidden = i !== j; }); tabs.forEach((t, j) => t.classList.toggle('on', i === j)); } }, n));
  const w = new Win({ title: 'Properties', icon: tile('info', 'sea'), w: 400, h: 390, resizable: false, parent: Win.active, content: el('div', { class: 'props' }, el('div', { class: 'ptabs' }, tabs), panes) });
  fs.call('size', ...paths).then(r => { const [b, n] = r.text.split(' ').map(Number); size.textContent = `${mb(b)} (${b.toLocaleString()} bytes)` + (dir ? `, ${(n - st.length).toLocaleString()} items` : ''); }, () => {});
  if (one && kindOf(e) === 'image' && e.size < 16 << 20) fs.read(path).then(d => loadImage(d, extOf(name))).then(i => { const x = $('.dim', general); if (x) x.textContent = `${i.naturalWidth || i.width} × ${i.naturalHeight || i.height}`; $('.prophead img', w.body).src = thumbs.get(path + e.mtime) || $('.prophead img', w.body).src; }, () => {});
}
const redrawAll = () => { for (const w of fileWins) w.view.load(w.view.path, true).catch(() => {}); };
async function renameMany(paths) {
  const names = paths.map(baseOf), find = el('input', { type: 'text', spellcheck: false }), by = el('input', { type: 'text', spellcheck: false }), mode = el('select', {}, [['r', 'Find and replace'], ['n', 'Numbered: name 01, name 02, …'], ['l', 'lowercase'], ['u', 'UPPERCASE'], ['s', 'Spaces to underscores'], ['p', 'Put in front'], ['a', 'Put behind']].map(([v, t]) => el('option', { value: v }, t))), list = el('div', { class: 'renames' });
  const make = (n, i) => { const x = extOf(n) ? '.' + n.split('.').pop() : '', s = x ? n.slice(0, -x.length) : n, w = String(names.length).length < 2 ? 2 : String(names.length).length; return ({ r: () => find.value ? n.split(find.value).join(by.value) : n, n: () => `${by.value || 'File'} ${String(i + 1).padStart(w, '0')}${x}`, l: () => n.toLowerCase(), u: () => s.toUpperCase() + x, s: () => n.replace(/ +/g, '_'), p: () => by.value + n, a: () => s + by.value + x })[mode.value](); };
  const draw = () => { find.parentNode.hidden = mode.value !== 'r'; by.parentNode.hidden = 'lus'.includes(mode.value); by.previousSibling.textContent = mode.value === 'r' ? 'Replace with' : 'Text'; const to = names.map(make); list.replaceChildren(...names.slice(0, 200).map((n, i) => el('div', { class: to.indexOf(to[i]) !== i || !to[i] || to[i].includes('/') ? 'bad' : '' }, el('span', {}, n), el('span', {}, to[i])))); ok.disabled = new Set(to).size !== to.length || to.some(x => !x || x.includes('/')); };
  const ok = el('button', { class: 'btn main', onclick: async () => { const dir = dirOf(paths[0]), to = names.map(make); w.destroy(); const m = names.flatMap((n, i) => n === to[i] ? [] : [n, to[i]]); if (m.length) await guard(act(`Renaming ${m.length / 2} items`, 'renames', dir, ...m)); redrawAll(); } }, 'Rename');
  const w = new Win({ title: `Rename ${names.length} items`, icon: tile('pen', 'sea'), w: 520, h: 420, parent: Win.active, content: el('div', { class: 'props' }, el('label', { class: 'row' }, 'How', mode), el('label', { class: 'row' }, 'Find', find), el('label', { class: 'row' }, 'Replace with', by), list, el('div', { class: 'btns end' }, el('button', { class: 'btn', onclick: () => w.destroy() }, 'Cancel'), ok)) });
  for (const i of [find, by, mode]) i.addEventListener('input', draw); draw(); find.focus();
}

// ------------------------------------------------------------- the desktop's own icons
let deskView = null;
function deskIcons() {
  const pin = (name, path) => ({ name, type: 'd', link: null, mode: 0o755, size: 0, mtime: 0, user: '', group: '', path });
  const pinned = [pin('Home', HOME), pin('File System', '/'), pin('Trash', TRASH)];
  deskView = new FileView({ el: $('#icons'), desktop: true, pinned, special: Object.fromEntries(pinned.map(p => [p.name, p.path])) });
  $('#icons').replaceChildren(); deskView.load(DESKTOP).catch(() => {});
}
async function setWall(path) {
  try { const i = await loadImage(await fs.read(path), extOf(path)), s = Math.min(1, 1920 / (i.naturalWidth || i.width)), c = el('canvas', { width: (i.naturalWidth || i.width) * s, height: (i.naturalHeight || i.height) * s }); c.getContext('2d').drawImage(i, 0, 0, c.width, c.height); localStorage.setItem('vesper-wall', c.toDataURL('image/jpeg', .85)); cfg.wall = 'own'; saveCfg(); wallpaper(); } catch (e) { toast('That picture could not be used: ' + e.message, true); }
}
