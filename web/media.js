// Pictures, music and films, documents: shown and played by the browser around us, at its full speed.
Object.assign(G, { pause: '<path d="M8 5v14M16 5v14" stroke-width="3.500"/>', prev: '<path d="M18 6v12l-9-6zM6 6v12"/>', next: '<path d="M6 6v12l9-6zM18 6v12"/>', subs: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 15h5M15 15h2M7 11.500h2M12 11.500h5"/>', turnl: '<path d="M7 5L3.500 8.500 7 12M4 8.500h9a6 6 0 1 1-6 6"/>', turnr: '<path d="M17 5l3.500 3.500L17 12M20 8.500h-9a6 6 0 1 0 6 6"/>', flip: '<path d="M12 3v18M9 7L3 17h6zM15 7l6 10h-6z"/>' });
const PART = 4 << 20;
// A file as a Blob, in pieces, so that filesd can answer others in between and the memory of the page does not hold it all.  gone(): stop
async function fileBlob(path, { type = MIME[extOf(path)] || '', progress = () => {}, gone = () => false } = {}) {
  const f = typeof hostFile === 'function' ? await hostFile(path) : null; if (f) return f.slice(0, f.size, type);
  const [st] = await fs.stat(path); if (!st) throw new Error(`${baseOf(path)} is not there`); if (st.type !== '-') throw new Error(`${baseOf(path)} is not a file`);
  const done = [], read = async at => { const l = []; let n = 0; await fs.call('read', path, at, PART, { onpart: d => { l.push(d.slice()); n += d.length; } }); return [new Blob(l), n]; };
  for (let at = 0, next = null, now = read(0); ; at += PART, now = next) { next = at + PART < st.size ? read(at + PART) : null; if (next) next.catch(() => {}); const [b, n] = await now; if (gone()) throw new Error('Stopped'); done.push(b); progress(at + n, st.size); if (!next) break; }
  return new Blob(done, { type });
}
// the files of these kinds in the same folder, in the order of the window they were opened from
async function besides(path, view, kinds) {
  const dir = dirOf(path), of = l => l.filter(e => e.type === '-' && kinds.includes(kindOf(e))); if (view && view.shown && view.path === dir) return of(view.shown).map(e => view.pathOf(e.name));
  try { return of((await fs.list(dir)).entries).filter(e => e.name[0] !== '.').sort((a, b) => collate(a.name, b.name)).map(e => join(dir, e.name)); } catch { return [path]; }
}
const tool = (label, ic, f) => el('button', { class: 'fb', title: label, 'aria-label': label, onclick: f, html: icon(ic) });
const waysOut = (path, q) => [...appsFor(path).slice(0, 2).map(a => el('button', { class: 'btn', onclick: () => runApp(a, [path]) }, `Open with ${a.n}`)), el('button', { class: 'btn', onclick: () => openSoftware(q[1]) }, q[0]), el('button', { class: 'btn', onclick: () => openWith(path) }, 'Open with…'), el('button', { class: 'btn', onclick: () => download([path]) }, 'Save to your computer')];
function openViewer(path, view) { const k = byExt[extOf(path)]; return k === 'audio' || k === 'video' ? openPlayer([path], 0, view) : k === 'image' ? openPicture(path, view) : openDocument(path); }

// ------------------------------------------------------------- pictures
// How a JPEG is to be turned is a number in it, so turning one changes nothing else.  -> new bytes, or null: it has to be made anew
const TURNS = [1, 6, 3, 8, 2, 7, 4, 5];  // [turned to the right by so many quarters, + 4 if mirrored before that] -> Exif's number
function turnJpeg(b, turn, flip) {
  const v = new DataView(b.buffer, b.byteOffset, b.length); if (v.getUint16(0) !== 0xffd8) return null; let at = 0, le;
  for (let p = 2; p + 4 < b.length && b[p] === 0xff && b[p + 1] !== 0xda; p += 2 + v.getUint16(p + 2)) if (b[p + 1] === 0xe1 && v.getUint32(p + 4) === 0x45786966) {
    const t = p + 10; le = v.getUint16(t) === 0x4949; const d = t + v.getUint32(t + 4, le), n = v.getUint16(d, le); for (let i = 0; i < n; i++) if (v.getUint16(d + 2 + i * 12, le) === 0x112) at = d + 10 + i * 12; if (!at) return null; break;
  }
  const old = Math.max(0, TURNS.indexOf(at ? v.getUint16(at, le) : 1)), r = old & 3, now = TURNS[(turn + (flip ? 4 - r : r)) % 4 + ((old > 3) !== flip ? 4 : 0)];
  if (at) { const c = b.slice(); new DataView(c.buffer).setUint16(at, now, le); return c; }
  return cat(b.subarray(0, 2), Uint8Array.of(0xff, 0xe1, 0, 34, 69, 120, 105, 102, 0, 0, 77, 77, 0, 42, 0, 0, 0, 8, 0, 1, 1, 18, 0, 3, 0, 0, 0, 1, 0, now, 0, 0, 0, 0, 0, 0), b.subarray(2));
}
function openPicture(path, view) {
  let u = null, img = null, z = 0, turn = 0, flip = false, scale = 1, list = [path], asked = 0, slides = 0, blob = null; const ready = new Map();
  const frame = el('div', { class: 'vframe' }), stage = el('div', { class: 'vstage' }, frame), name = el('span', {}), keep = tool('Save (Ctrl+S)', 'save', () => write()), box = el('div', { class: 'viewer', tabIndex: -1, autofocus: true });
  const size = () => { const W = img.naturalWidth || 256, H = img.naturalHeight || 256; return turn % 2 ? [H, W, W] : [W, H, W]; };
  const fit = () => { if (!img) return; const [W, H, w] = size(); scale = z || Math.min(1, (stage.clientWidth - 2) / W, (stage.clientHeight - 2) / H); frame.style.width = W * scale + 'px'; frame.style.height = H * scale + 'px'; img.style.width = w * scale + 'px'; img.style.transform = `translate(-50%, -50%) rotate(${turn * 90}deg)${flip ? ' scaleX(-1)' : ''}`; img.classList.toggle('sharp', scale > 3); name.textContent = `${W} × ${H}, ${Math.round(scale * 100)}%${list.length > 1 ? `, ${list.indexOf(path) + 1} of ${list.length}` : ''}`; keep.disabled = !turn && !flip; };
  const zoom = (d, e) => { if (!img) return; const r = frame.getBoundingClientRect(), s = stage.getBoundingClientRect(), X = e ? e.clientX : s.left + s.width / 2, Y = e ? e.clientY : s.top + s.height / 2, fx = (X - r.left) / r.width, fy = (Y - r.top) / r.height; z = d ? clamp(scale * d, .02, 40) : z ? 0 : 1; fit(); const q = frame.getBoundingClientRect(); stage.scrollLeft += q.left + fx * q.width - X; stage.scrollTop += q.top + fy * q.height - Y; };
  const step = d => { if (list.length > 1) show(list[(list.indexOf(path) + d + list.length) % list.length]); }, get = p => { if (!ready.has(p)) { ready.set(p, fileBlob(p, { gone: () => w.gone })); if (ready.size > 4) ready.delete(ready.keys().next().value); } return ready.get(p); };
  const show = async p => {
    const me = ++asked; path = p; w.setTitle(baseOf(p)); name.textContent = 'Loading…';
    try {
      const b = await get(p); if (w.gone || me !== asked) return; const at = URL.createObjectURL(blob = b), i = el('img', { alt: baseOf(p), draggable: false }); await new Promise((ok, no) => { i.onload = ok; i.onerror = () => no(new Error('The browser cannot show this picture.')); i.src = at; }); if (w.gone || me !== asked) return URL.revokeObjectURL(at);
      if (u) URL.revokeObjectURL(u); u = at; img = i; z = turn = 0; flip = false; frame.replaceChildren(i); fit(); if (list.length > 1) for (const d of [1, -1]) get(list[(list.indexOf(p) + d + list.length) % list.length]).catch(() => {});
    } catch (e) { ready.delete(p); if (me === asked && !w.gone) { img = null; frame.replaceChildren(); frame.style.width = frame.style.height = ''; name.textContent = e.message; } }
  };
  const write = async as => {
    if (!img || !as && !turn && !flip) return; const x = extOf(path), type = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[x]; let to = path; if (as || !type) { to = await pickPath({ title: 'Save as', save: true, path: type ? path : path.replace(/\.[^.]*$/, '') + '.png', parent: w }); if (!to) return; }
    const kind = MIME[extOf(to)] || 'image/png', b = kind === 'image/jpeg' && type === kind ? new Uint8Array(await blob.arrayBuffer()) : null; let out = null; try { out = b && turnJpeg(b, turn, flip); } catch {}      // its list of settings is damaged
    if (!out) { const [W, H] = size(), c = el('canvas', { width: W, height: H }), g = c.getContext('2d'); g.translate(W / 2, H / 2); g.rotate(turn * Math.PI / 2); if (flip) g.scale(-1, 1); g.drawImage(img, -(turn % 2 ? H : W) / 2, -(turn % 2 ? W : H) / 2, turn % 2 ? H : W, turn % 2 ? W : H); out = await new Promise(r => c.toBlob(r, kind, .95)); if (!out || out.type !== kind) return toast(`The browser cannot write ${extOf(to)} files. Choose a name that ends in .png.`, true); }
    try { await writeFile(to, out); ready.delete(to); if (to !== path) list = await besides(to, null, ['image']); await show(to); toast(`Saved ${baseOf(to)}`); } catch (e) { toast(e.message, true); }
  };
  const more = () => [{ label: 'Save as…', icon: 'save', off: !img, run: () => write(true) }, { label: 'Copy the picture', icon: 'copy', off: !img, run: () => { const [W, H] = size(), c = el('canvas', { width: W, height: H }); c.getContext('2d').drawImage(img, 0, 0, W, H); navigator.clipboard.write([new ClipboardItem({ 'image/png': new Promise(r => c.toBlob(r)) })]).then(() => toast('Copied to the clipboard'), () => toast('The browser did not allow that.', true)); } }, { label: 'Use as wallpaper', icon: 'image', off: !img, run: () => setWall(path) },
    { label: slides ? 'Stop the slides' : 'Show all, one after the other', icon: 'play', off: list.length < 2, run: () => { if (slides) { clearInterval(slides); slides = 0; } else { slides = setInterval(() => w.gone ? clearInterval(slides) : step(1), 4000); w.fullscreen(true); } } }, '-', { label: 'Open with…', run: () => openWith(path) }, { label: 'Save to your computer', icon: 'download', run: () => download([path]) }, { label: 'Properties…', icon: 'info', run: () => properties([path]) }, '-', { label: 'Move to the trash', icon: 'trash', key: 'Del', run: drop }];
  const drop = async () => { const p = path, i = list.indexOf(p); await toTrash([p]); const [st] = await fs.stat(p); if (st) return; list.splice(i, 1); ready.delete(p); if (list.length) show(list[i % list.length]); else w.close(); }, turned = n => { turn = (turn + n + 4) % 4; fit(); };
  const w = new Win({ title: baseOf(path), icon: tile('image', 'plum'), w: 760, h: 540, min: [280, 180], content: box, ondestroy: () => { if (u) URL.revokeObjectURL(u); } });
  box.append(el('div', { class: 'ftools' }, tool('Previous (←)', 'left', () => step(-1)), tool('Next (→)', 'right', () => step(1)), tool('Larger (+)', 'plus', () => zoom(1.25)), tool('Smaller (-)', 'min', () => zoom(.8)), tool('Fit, or real size (0)', 'full', () => zoom(0)), tool('Turn to the left (L)', 'turnl', () => turned(3)), tool('Turn to the right (R)', 'turnr', () => turned(1)), tool('Mirror (M)', 'flip', () => { flip = !flip; if (turn % 2) turn = (turn + 2) % 4; fit(); }), keep, name, el('i', { class: 'gap' }), tool('More', 'list', e => { const r = e.currentTarget.getBoundingClientRect(); popup(more(), r.right, r.bottom + 2, 0, { flip: true }); })), stage); keep.disabled = true;
  stage.addEventListener('wheel', e => { e.preventDefault(); zoom(e.deltaY < 0 ? 1.12 : .89, e); }, { passive: false }); stage.addEventListener('dblclick', e => zoom(0, e)); stage.addEventListener('contextmenu', e => { e.preventDefault(); popup(more(), e.clientX, e.clientY); });
  stage.addEventListener('pointerdown', e => { if (!img || e.button || e.pointerType === 'touch' && z) return; const l = stage.scrollLeft, t = stage.scrollTop, x = e.clientX; track(e, ev => { stage.scrollLeft = l - ev.clientX + x; stage.scrollTop = t - ev.clientY + e.clientY; }, ev => { box.focus({ preventScroll: true }); if (e.pointerType === 'touch' && Math.abs(ev.clientX - x) > 60) step(ev.clientX < x ? 1 : -1); }, 'grabbing'); });
  box.addEventListener('keydown', e => { const c = e.ctrlKey || e.metaKey, f = c ? { s: () => write(e.shiftKey) }[e.key.toLowerCase()] : { ArrowLeft: () => step(-1), ArrowRight: () => step(1), PageUp: () => step(-1), PageDown: () => step(1), ' ': () => step(1), '+': () => zoom(1.25), '-': () => zoom(.8), 0: () => zoom(0), l: () => turned(3), r: () => turned(1), m: () => $('[aria-label^=Mirror]', box).click(), f: () => w.fullscreen(w.state !== 'full'), F11: () => w.fullscreen(w.state !== 'full'), Delete: drop, Escape: () => w.state === 'full' ? w.fullscreen(false) : w.close() }[e.key.length === 1 ? e.key.toLowerCase() : e.key]; if (f && (e.target.tagName !== 'BUTTON' || e.key !== ' ')) { e.preventDefault(); f(); } });
  new ResizeObserver(() => fit()).observe(stage); show(path); besides(path, view, ['image']).then(l => { if (l.includes(path)) { list = l; fit(); } }); return w;
}

// ------------------------------------------------------------- documents: PDF, web pages
async function openDocument(path) {
  const pdf = extOf(path) === 'pdf', name = el('span', {}, 'Loading…'), stage = el('div', { class: 'vstage' }), box = el('div', { class: 'viewer', tabIndex: -1, autofocus: true }, el('div', { class: 'ftools' }, name, el('i', { class: 'gap' }), pdf ? tool('Show it in a tab of the browser', 'window', () => { if (u) visit(u); }) : tool('Change it in the text editor', 'pen', () => openEditor(path)), tool('Read it again', 'reload', () => show()), tool('Save to your computer', 'download', () => download([path]))), stage);
  let u = null; const w = new Win({ title: baseOf(path), icon: pdf ? tile('page', 'rose') : tile('globe', 'sea'), w: 780, h: 600, min: [280, 180], content: box, ondestroy: () => { if (u) URL.revokeObjectURL(u); } });
  const show = async () => {
    try {
      const b = await fileBlob(path, { gone: () => w.gone, progress: (n, all) => { if (all > 5e6) name.textContent = `Loading, ${Math.round(n / all * 100)}%`; } }); if (w.gone) return; name.textContent = mb(b.size); if (!pdf) { stage.replaceChildren(el('iframe', { sandbox: 'allow-scripts', srcdoc: decodeText(new Uint8Array(await b.arrayBuffer())).text, title: baseOf(path) })); return; }
      if (u) URL.revokeObjectURL(u); u = URL.createObjectURL(b); if (navigator.pdfViewerEnabled === false) return void stage.replaceChildren(el('div', { class: 'vsay' }, el('b', {}, 'This browser does not show PDF documents in a page'), el('p', {}, 'Save it to your computer and open it there, or get a reader for Vesper.'), el('div', { class: 'btns' }, waysOut(path, ['Readers in Software', 'mupdf']))));
      stage.replaceChildren(el('iframe', { src: u, title: baseOf(path) }));
    } catch (e) { if (!w.gone) name.textContent = e.message; }
  }; show(); return w;
}

// ------------------------------------------------------------- music and films
const clock = s => { s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0'); };
// .srt, .vtt and .ass -> [from, to, text]
function readSubs(text, ext) {
  const time = s => s.trim().split(':').reduce((a, x) => a * 60 + +x.replace(',', '.'), 0), out = []; text = text.replace(/\r\n?/g, '\n');
  if (ext === 'ass' || ext === 'ssa') { for (const m of text.matchAll(/^Dialogue:[^,]*,([^,]*),([^,]*),(?:[^,]*,){6}(.*)$/gm)) out.push([time(m[1]), time(m[2]), m[3].replace(/\{[^}]*\}/g, '').replace(/\\[Nn]/g, '\n').replace(/\\h/g, ' ')]); return out.sort((a, b) => a[0] - b[0]); }
  for (const p of text.split(/\n{2,}/)) { const m = /^(?:.*\n)?\s*((?:\d+:)?\d+:\d+[.,]\d+)\s*-->\s*((?:\d+:)?\d+:\d+[.,]\d+).*\n([^]*)$/.exec(p.replace(/^\n+/, '')); if (m) out.push([time(m[1]), time(m[2]), m[3].replace(/<\/?font[^>]*>|\{\\[^}]*\}/gi, '').trimEnd()]); } return out;
}
// what a piece of music says about itself: ID3 of an .mp3, the comments of .flac, .ogg and .opus -> { title, artist, album, pic }
async function readTags(blob) {
  const b = new Uint8Array(await blob.slice(0, 1 << 20).arrayBuffer()), v = new DataView(b.buffer), r = {}, str = (o, n) => dec.decode(b.subarray(o, o + n)), four = o => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  const notes = o => { o += 4 + v.getUint32(o, true); for (let n = v.getUint32(o, true), i = 0, p = o + 4; i < n && i < 200; i++) { const l = v.getUint32(p, true), m = /^(title|artist|album)=([^]*)$/i.exec(str(p + 4, Math.min(l, 1000))); if (m) r[m[1].toLowerCase()] ??= m[2]; p += 4 + l; } }, pic = (o, n, type) => { r.pic = blob.slice(o, o + n, /^image\/(jpeg|png|gif|webp|bmp|avif)$/.test(type) ? type : ''); };      // never one that could be a page
  try {
    if (four(0).startsWith('ID3')) {
      const safe = o => b[o] << 21 | b[o + 1] << 14 | b[o + 2] << 7 | b[o + 3], end = 10 + safe(6), new4 = b[3] === 4, text = (o, n, e) => { const s = b.subarray(o, o + n); return (e === 1 || e === 2 ? new TextDecoder(e === 2 || s[0] === 0xfe ? 'utf-16be' : 'utf-16le').decode(s) : e === 3 ? dec.decode(s) : decodeText(s).text).replace(/\0[^]*$/, '').trim(); };
      if (b[3] > 2) for (let p = 10; p + 10 < end && b[p]; ) { const id = four(p), n = new4 ? safe(p + 4) : v.getUint32(p + 4), k = { TIT2: 'title', TPE1: 'artist', TALB: 'album' }[id]; p += 10; if (k) r[k] = text(p + 1, n - 1, b[p]); else if (id === 'APIC' && !r.pic) { let q = p + 1; while (b[q]) q++; const type = str(p + 1, q - p - 1); q += 2; if (b[p] === 1 || b[p] === 2) { while (b[q] || b[q + 1]) q += 2; q += 2; } else { while (b[q]) q++; q++; } pic(q, p + n - q, type); } p += n; }
    } else if (four(0) === 'fLaC') { for (let p = 4, last = 0; !last; ) { last = b[p] & 128; const t = b[p] & 127, n = v.getUint32(p) & 0xffffff; p += 4; if (t === 4) notes(p); else if (t === 6 && !r.pic) { const a = v.getUint32(p + 4), d = v.getUint32(p + 8 + a), q = p + 12 + a + d + 16; pic(q + 4, v.getUint32(q), str(p + 8, a)); } p += n; } }
    else if (four(0) === 'OggS') { const s = new TextDecoder('latin1').decode(b.subarray(0, 65536)), i = s.indexOf('OpusTags'), j = s.indexOf('\x03vorbis'); if (i > 0) notes(i + 8); else if (j > 0) notes(j + 7); }
  } catch {} return r;
}
const CODECS = { avc1: 'H.264', hvc1: 'H.265', hev1: 'H.265', mp4v: 'MPEG-4', 'V_MPEGH/ISO/HEVC': 'H.265', 'V_MPEG4/ISO/AVC': 'H.264', XVID: 'Xvid', DIVX: 'DivX', DX50: 'DivX', WMV3: 'Windows Media', mp4a: 'AAC', alac: 'Apple Lossless', 'ac-3': 'Dolby Digital', 'ec-3': 'Dolby Digital Plus', A_AC3: 'Dolby Digital', A_DTS: 'DTS' };
async function madeWith(path) { const l = new Set(); let s = ''; try { const [st] = await fs.stat(path); for (const [a, n] of [[0, 1 << 18], [Math.max(0, st.size - (1 << 20)), 1 << 20]]) s += new TextDecoder('latin1').decode((await fs.call('read', path, a, n)).data); } catch {} for (const [k, n] of Object.entries(CODECS)) if (s.includes(k)) l.add(n); return [...l]; }
const loud = () => typeof loudness === 'function' ? loudness() : (cfg.volume / 100) ** 2;

let player = null;
class Player {
  constructor() {
    this.list = []; this.at = 0; this.asked = 0; this.m = null; this.urls = []; const b = tool, menu = (label, ic, f) => tool(label, ic, e => { const r = e.currentTarget.getBoundingClientRect(); popup(f(), r.left, r.top, 0, { up: r.top - 4 }); });
    this.seek = el('input', { type: 'range', class: 'pseek', min: 0, max: 1, step: 'any', value: 0, 'aria-label': 'Where to play', oninput: () => { if (this.m && this.m.duration) { this.m.currentTime = +this.seek.value; this.tick(); } } }); this.time = el('span', { class: 'ptime' }, '0:00');
    this.vol = el('input', { type: 'range', class: 'pvol', min: 0, max: 100, value: cfg.pvol ?? 100, 'aria-label': 'Volume', oninput: () => { cfg.pvol = +this.vol.value; this.mute = false; saveCfg(); this.sound(); } }); this.muted = b('Sound off, or on (M)', 'sound', () => { this.mute = !this.mute; this.sound(); });
    this.go = b('Play (space)', 'play', () => this.toggle()); this.cc = menu('Subtitles (C)', 'subs', () => this.subMenu()); this.lister = b('List (L)', 'list', () => { this.side.hidden = !this.side.hidden; });
    this.art = el('div', { class: 'part' }); this.stage = el('div', { class: 'pstage', onclick: e => { if (e.target === this.m && !matchMedia('(pointer: coarse)').matches) this.toggle(); else this.stir(); }, ondblclick: e => { if (e.target === this.m) this.full(); } }, this.art); this.side = el('div', { class: 'plist', hidden: true, role: 'listbox', 'aria-label': 'Files to play' });
    this.bar = el('div', { class: 'pbar' }, el('div', { class: 'prow' }, this.seek, this.time), el('div', { class: 'prow' }, b('Previous (P)', 'prev', () => this.step(-1)), this.go, b('Next (N)', 'next', () => this.step(1)), this.muted, this.vol, el('i', { class: 'gap' }), this.cc, menu('More', 'sliders', () => this.menu()), this.lister, b('Full screen (F)', 'full', () => this.full())));
    this.box = el('div', { class: 'player', tabIndex: -1, autofocus: true }, el('div', { class: 'pmid' }, this.stage, this.side), this.bar);
    const hear = () => this.sound(), left = () => { if (!document.fullscreenElement && this.whole) { this.whole = false; if (w.state === 'full') w.fullscreen(false); } }; addEventListener('vesper-volume', hear); document.addEventListener('fullscreenchange', left);
    const w = this.win = new Win({ title: 'Media Player', icon: tile('film', 'rose'), w: 760, h: 500, min: [300, 170], content: this.box, class: 'playwin', ondestroy: () => { this.remember(); this.asked++; this.stop(); if (player === this) player = null; removeEventListener('vesper-volume', hear); document.removeEventListener('fullscreenchange', left); if (this.whole && document.fullscreenElement) document.exitFullscreen(); if (navigator.mediaSession) navigator.mediaSession.metadata = null; } });
    this.box.addEventListener('keydown', e => this.key(e)); this.box.addEventListener('pointermove', () => this.stir()); this.stage.addEventListener('contextmenu', e => { e.preventDefault(); popup(this.menu(), e.clientX, e.clientY); }); this.stage.addEventListener('wheel', e => this.louder(e.deltaY < 0 ? 5 : -5), { passive: true });
    if (navigator.mediaSession) for (const [k, f] of [['play', () => this.toggle()], ['pause', () => this.toggle()], ['previoustrack', () => this.step(-1)], ['nexttrack', () => this.step(1)]]) try { navigator.mediaSession.setActionHandler(k, f); } catch {}
    this.sound();
  }
  stop() { if (this.m) { this.m.pause(); this.m.removeAttribute('src'); this.m.load(); this.m.remove(); this.m = null; } for (const u of this.urls.splice(0)) URL.revokeObjectURL(u); }
  url(b) { const u = URL.createObjectURL(b); this.urls.push(u); return u; }
  say(title, text, ...more) { this.art.replaceChildren(el('div', { class: 'vsay' }, el('b', {}, title), text ? el('p', {}, text) : null, more)); this.art.hidden = false; }
  empty() { this.say('Nothing to play yet', 'Open a piece of music or a film here, or from Files.', el('div', { class: 'btns' }, el('button', { class: 'btn main', onclick: () => this.pick() }, 'Open…'))); }
  async pick() { const p = await pickPath({ title: 'Open', parent: this.win }); if (p) openPlayer([p]); }
  get path() { return this.list[this.at]; }

  async play(i) {
    this.remember(); this.stop(); this.at = i; const me = ++this.asked, path = this.path, name = baseOf(path), film = byExt[extOf(path)] === 'video', here = () => me === this.asked && !this.win.gone; this.win.setTitle(name); this.film = film; this.box.classList.toggle('music', !film); this.drawList(); this.seek.value = 0; this.time.textContent = '0:00'; this.cc.hidden = true;
    if (film) this.say('Loading…'); else this.cover({}, name);
    try {
      let trying = false; const m = this.m = el('video', { playsInline: true, preload: 'auto', hidden: !film }), on = (k, f) => m.addEventListener(k, () => { if (here()) f(); }); this.stage.append(m); this.sound(); m.playbackRate = m.defaultPlaybackRate = this.rate || 1;
      on('timeupdate', () => this.tick()); on('durationchange', () => this.tick()); on('play', () => this.tick()); on('pause', () => { this.tick(); this.stir(); }); on('ended', () => this.ended()); on('error', () => { if (!trying) this.failed(); }); on('waiting', () => this.box.classList.add('busy')); on('playing', () => this.box.classList.remove('busy'));
      const begun = () => { if (film) { this.art.hidden = !!m.videoWidth; if (!m.videoWidth) this.failed(true); } const t = this.places()[path]; if (t && m.duration > 600 && t[0] < m.duration - 60) { m.currentTime = t[0]; toast([`Goes on at ${clock(t[0])}. `, el('button', { class: 'btn', onclick: e => { m.currentTime = 0; e.target.closest('.toast').remove(); } }, 'From the start')]); } };
      on('loadedmetadata', () => { if (!trying) begun(); });
      // a long film comes in pieces while it plays, so it starts at once and does not fill the memory
      const [st] = film && typeof feedMedia === 'function' && !(typeof hostFile === 'function' && await hostFile(path)) ? await fs.stat(path) : [], go = () => m.play().catch(e => { if (here() && e.name === 'NotAllowedError') this.tick(); }); if (!here()) return;
      if (st && st.size > PART) { trying = true; try { await feedMedia(m, { size: st.size, read: async (a, b) => { if (!here()) throw new Error('Stopped'); return (await fs.call('read', path, a, b - a)).data; } }); if (here()) { trying = false; begun(); go(); this.subtitles(path, here); } return; } catch { if (!here()) return; trying = false; m.removeAttribute('src'); } }
      const blob = await fileBlob(path, { gone: () => !here(), progress: (n, all) => { if (here() && all > 8e6 && n < all) { if (film) this.say(`Loading, ${Math.round(n / all * 100)}%`, `${mb(all)}`); this.time.textContent = `${Math.round(n / all * 100)}%`; } } }); if (!here()) return;
      m.src = this.url(blob); go(); if (film) this.subtitles(path, here); else readTags(blob).then(t => { if (here()) this.cover(t, name); });
    } catch (e) { if (here()) this.say('This file could not be read', e.message); }
  }
  cover(t, name) {
    const title = t.title || name.replace(/\.[^.]*$/, ''), by = [t.artist, t.album].filter(Boolean).join(' · '), u = t.pic && t.pic.size ? this.url(t.pic) : null; this.art.hidden = false; this.art.replaceChildren(el('div', { class: 'psong' }, u ? el('img', { alt: '', src: u, onerror: e => e.target.remove() }) : el('span', { html: tile('note', 'amber') }), el('b', {}, title), by ? el('span', {}, by) : null)); this.win.setTitle(t.artist ? `${title}, ${t.artist}` : title);
    if (navigator.mediaSession && typeof MediaMetadata === 'function') try { navigator.mediaSession.metadata = new MediaMetadata({ title, artist: t.artist || '', album: t.album || '', artwork: u ? [{ src: u }] : [] }); } catch {}
  }
  async failed(half) {                 // half: the sound plays, but there are no pictures
    const me = this.asked, l = await madeWith(this.path); if (me !== this.asked || this.win.gone) return; this.box.classList.remove('busy');
    this.say(half ? 'The browser plays only the sound of this film' : 'The browser cannot play this file', `${l.length ? `It is made with ${l.join(' and ')}. ` : ''}A player from Software knows more kinds, but its work is done by the emulated processor: music is fine, films are slow.`, el('div', { class: 'btns' }, waysOut(this.path, ['Players in Software', 'mpv'])));
  }
  ended() { if (this.loop === 'one') { this.m.currentTime = 0; this.m.play(); } else if (this.at + 1 < this.list.length && (!this.film || this.loop) || this.loop) this.step(1); else this.tick(); }
  step(d) { const n = this.list.length; if (!n) return; if (d < 0 && this.m && this.m.currentTime > 4 || n === 1) { if (this.m) { this.m.currentTime = 0; this.m.play().catch(() => {}); } return; } let i = (this.at + d + n) % n; if (this.mix) do i = Math.random() * n | 0; while (i === this.at); this.play(i); }
  toggle() { const m = this.m; if (!m) return this.list.length ? undefined : this.pick(); if (m.paused) m.play().catch(() => {}); else m.pause(); this.stir(); }
  jump(s) { const m = this.m; if (m && m.duration) { m.currentTime = clamp(m.currentTime + s, 0, m.duration); this.tick(); this.stir(); } }
  sound() { const v = +this.vol.value; if (this.m) this.m.volume = this.mute ? 0 : clamp((v / 100) ** 2 * loud(), 0, 1); this.muted.innerHTML = icon(this.mute || !v ? 'mute' : 'sound'); this.vol.style.setProperty('--at', v + '%'); }
  louder(d) { this.vol.value = clamp(+this.vol.value + d, 0, 100); this.vol.dispatchEvent(new Event('input')); this.stir(); }
  tick() { const m = this.m, d = m && isFinite(m.duration) ? m.duration : 0, t = m ? m.currentTime : 0, p = !m || m.paused; this.seek.max = d || 1; this.seek.value = t; this.seek.style.setProperty('--at', `${d ? t / d * 100 : 0}%`); this.seek.setAttribute('aria-valuetext', clock(t)); if (d) this.time.textContent = `${clock(t)} / ${clock(d)}`; if (this.still !== p) { this.still = p; this.go.innerHTML = icon(p ? 'play' : 'pause'); this.go.title = p ? 'Play (space)' : 'Pause (space)'; this.go.setAttribute('aria-label', this.go.title); } }
  stir() { this.box.classList.remove('idle'); clearTimeout(this.sleepy); this.sleepy = setTimeout(() => { if (this.film && this.m && !this.m.paused && !openMenus.length) this.box.classList.add('idle'); }, 2500); }
  full(on = this.win.state !== 'full') { this.win.fullscreen(on); if (on && !document.fullscreenElement) document.documentElement.requestFullscreen().then(() => { this.whole = true; }, () => {}); else if (!on && this.whole && document.fullscreenElement) document.exitFullscreen(); this.stir(); }

  // where long films were left
  places() { try { return JSON.parse(localStorage.getItem('vesper-films') || '{}'); } catch { return {}; } }
  remember() { const m = this.m, p = this.path; if (!m || !(m.duration > 600)) return; const l = this.places(); delete l[p]; if (m.currentTime > 30 && m.currentTime < m.duration - 60) l[p] = [Math.floor(m.currentTime)]; for (const k of Object.keys(l).slice(0, -60)) delete l[k]; try { localStorage.setItem('vesper-films', JSON.stringify(l)); } catch {} }

  // files next to the film with its name: film.srt, film.en.srt.  A <track> would need an address that a page from a file may not read
  async subtitles(path, here) {
    const stem = baseOf(path).replace(/\.[^.]*$/, '') + '.', dir = dirOf(path); let l = []; try { l = (await fs.list(dir)).entries.filter(e => e.type === '-' && e.name.startsWith(stem) && /\.(srt|vtt|ass|ssa)$/i.test(e.name)); } catch {} if (!here()) return; this.cc.hidden = false;
    for (const e of l.slice(0, 12)) await this.addSubs(join(dir, e.name), e.name.slice(stem.length).replace(/\.?[^.]*$/, ''), here); if (!here()) return; const t = [...this.m.textTracks], mine = t.find(x => x.language === navigator.language.slice(0, 2)) || t[0]; if (mine && cfg.subs !== false) mine.mode = 'showing';
  }
  async addSubs(path, tag, here = () => true) {
    try { const cues = readSubs(decodeText(await fs.read(path, 1 << 24)).text, extOf(path)); if (!here() || !this.m) return null; let label = tag; if (/^[a-z]{2,3}(-\w+)?$/i.test(tag)) try { label = new Intl.DisplayNames(undefined, { type: 'language' }).of(tag); } catch {} const t = this.m.addTextTrack('subtitles', label || baseOf(path), /^[a-z]{2}\b/i.test(tag) ? tag.slice(0, 2).toLowerCase() : ''); t.mode = 'hidden'; for (const [a, b, s] of cues) if (b > a) t.addCue(new VTTCue(a, b, s)); t.mode = 'disabled'; return t; } catch (e) { toast(e.message, true); return null; }
  }
  choose(t) { cfg.subs = !!t; saveCfg(); for (const x of this.m.textTracks) x.mode = x === t ? 'showing' : 'disabled'; }
  subMenu() { const l = this.m ? [...this.m.textTracks] : []; return [{ label: 'No subtitles', check: l.every(t => t.mode !== 'showing'), run: () => this.choose(null) }, ...l.map(t => ({ label: t.label, check: t.mode === 'showing', run: () => this.choose(t) })), '-', { label: 'From a file…', icon: 'folder', off: !this.m, run: async () => { const p = await pickPath({ title: 'Subtitles', parent: this.win, dir: dirOf(this.path) }), t = p && await this.addSubs(p, ''); if (t) this.choose(t); } }]; }
  menu() {
    const m = this.m, set = (k, v) => () => { this[k] = v; };
    return [{ label: 'Open…', icon: 'folder', key: 'O', run: () => this.pick() }, '-', { label: 'Speed', sub: () => [.5, .75, 1, 1.25, 1.5, 2].map(r => ({ label: r === 1 ? 'Normal' : r + ' ×', check: (this.rate || 1) === r, run: () => { this.rate = r; if (this.m) this.m.playbackRate = r; } })) }, { label: 'Repeat', sub: () => [['', 'Off'], ['all', 'The whole list'], ['one', 'This file']].map(([k, n]) => ({ label: n, check: (this.loop || '') === k, run: set('loop', k) })) }, { label: 'Shuffle', check: !!this.mix, run: set('mix', !this.mix) },
      '-', this.film && document.pictureInPictureEnabled && { label: 'In a small window of the browser', icon: 'window', off: !m || !m.videoWidth, run: () => m.requestPictureInPicture().catch(() => toast('The browser did not allow that.', true)) }, this.film && { label: 'Save this picture', icon: 'image', off: !m || !m.videoWidth, run: async () => { const c = el('canvas', { width: m.videoWidth, height: m.videoHeight }); c.getContext('2d').drawImage(m, 0, 0); const to = `${this.path.replace(/\.[^.]*$/, '')} ${clock(m.currentTime).replace(/:/g, '.')}.png`; try { await writeFile(to, await new Promise(r => c.toBlob(r))); toast(`Saved ${baseOf(to)}`); } catch (e) { toast(e.message, true); } } },
      { label: 'Open with…', off: !this.path, run: () => openWith(this.path) }, { label: 'Save to your computer', icon: 'download', off: !this.path, run: () => download([this.path]) }];
  }
  drawList() { this.lister.hidden = this.list.length < 2; this.side.replaceChildren(...this.list.map((p, i) => el('button', { class: 'pitem', role: 'option', 'aria-selected': i === this.at, title: baseOf(p), onclick: () => this.play(i) }, baseOf(p).replace(/\.[^.]*$/, '')))); const s = $('[aria-selected=true]', this.side); if (s) s.scrollIntoView({ block: 'nearest' }); }
  key(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return; const t = e.target, k = e.key.length === 1 ? e.key.toLowerCase() : e.key; if (t.tagName === 'BUTTON' && (k === ' ' || k === 'Enter') && !this.box.classList.contains('idle') && t.matches(':focus-visible')) return; if (t === this.vol && /^Arrow/.test(k)) return;
    const f = { ' ': () => this.toggle(), k: () => this.toggle(), ArrowLeft: () => this.jump(e.shiftKey ? -60 : -5), ArrowRight: () => this.jump(e.shiftKey ? 60 : 5), ArrowUp: () => this.louder(5), ArrowDown: () => this.louder(-5), Home: () => this.jump(-1e9), n: () => this.step(1), p: () => this.step(-1), PageDown: () => this.step(1), PageUp: () => this.step(-1), m: () => this.muted.click(), f: () => this.full(), F11: () => this.full(), l: () => this.lister.click(), o: () => this.pick(), c: () => { const l = this.m ? [...this.m.textTracks] : []; if (l.length) { const i = l.findIndex(x => x.mode === 'showing'); this.choose(l[i + 1] || null); } }, Escape: () => { if (this.win.state === 'full') this.full(false); } }[k]; if (f) { e.preventDefault(); f(); this.stir(); }
  }
}
// openPlayer(): empty; with one file: that, and the others of its folder; with several: these
let playedAt = 0;
function openPlayer(paths = [], at = 0, view) {
  const p = player ||= new Player(), one = paths.length === 1, show = kind => { p.side.hidden = kind === 'video' || p.list.length < 2; p.drawList(); }; p.win.focus(); if (!paths.length) { if (!p.list.length) p.empty(); return p.win; }
  if (one && p.list.length && Date.now() - playedAt < 1200 && byExt[extOf(paths[0])] === byExt[extOf(p.path)]) {       // "open *.mp3" says them one by one
    if (p.folder) p.list = [p.path]; p.at = p.folder ? 0 : p.at; p.folder = p.wants = null; if (!p.list.includes(paths[0])) p.list.push(paths[0]); show(); playedAt = Date.now(); return p.win;
  }
  playedAt = Date.now(); p.folder = null; const kind = byExt[extOf(paths[at])], me = p.wants = {}; p.list = paths.slice(); p.play(at); show(kind);
  if (one) besides(paths[0], view, [kind]).then(l => { if (p.wants !== me || p.path !== paths[0] || !l.includes(paths[0])) return; p.folder = true; p.list = l; p.at = l.indexOf(paths[0]); show(kind); }); return p.win;
}
