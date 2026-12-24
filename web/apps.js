// Programs that are part of the page: terminals, the screen, editor, viewer, web preview, settings.
let worker = null, running = false, guestReady = false;
const post = (m, tr) => worker && worker.postMessage(m, tr || []);
const ctl = (op, ...parts) => {
  const b = parts.map(p => typeof p === 'string' ? enc.encode(p) : typeof p === 'number' ? Uint8Array.of(p) : p), r = new Uint8Array(1 + b.reduce((n, x) => n + x.length, 0));
  r[0] = op.charCodeAt(0); let o = 1; for (const x of b) { r.set(x, o); o += x.length; }
  post({ t: 'ctl', b: r }, [r.buffer]);
};

// ------------------------------------------------------------- terminals
const theme = { background: '#0c0f14', foreground: '#d9dde3', cursor: '#f4b266', cursorAccent: '#0c0f14', selectionBackground: '#3b4a5e', black: '#1b212a', red: '#e07a78', green: '#8fc38b', yellow: '#f4b266', blue: '#7aa5dc', magenta: '#c792c4', cyan: '#6cb5a5', white: '#cfd5dd', brightBlack: '#657081', brightRed: '#f09c98', brightGreen: '#aadba4', brightYellow: '#fbd08f', brightBlue: '#a0c3f0', brightMagenta: '#dfb1dc', brightCyan: '#93d4c5', brightWhite: '#f4f6f9' };
const terms = new Map();             // port -> { term, fit, win }
function makeTerm(port, name, opts = {}) {
  const view = el('div', { class: 'term' }), a = area();
  const t = { port, name, o: opts.icon ? opts.of : undefined };
  const win = t.win = new Win({ title: name, icon: opts.icon || tile('terminal', 'ink'), w: Math.min(760, a.w - 24), h: Math.min(470, a.h - 60), min: [260, 120], content: view, class: 'termwin', hidden: true,
    onfocus: () => t.term.focus(), onclose: () => { if (port) closeShell(port); else { win.root.remove(); win.task.remove(); win.away = true; Win.next(win); } return false; } });
  document.body.append(win.root); win.apply(true);
  const term = t.term = new Terminal({ fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--mono'), fontSize: cfg.font, theme, cursorBlink: true, scrollback: 8000, allowProposedApi: true, macOptionIsMeta: true });
  const fit = t.fit = new FitAddon.FitAddon();
  term.loadAddon(fit); term.loadAddon(new WebLinksAddon.WebLinksAddon((e, u) => visit(u)));
  term.loadAddon(new Unicode11Addon.Unicode11Addon()); term.unicode.activeVersion = '11';
  term.loadAddon(t.keep = new SerializeAddon.SerializeAddon()); term.open(view);
  try { const g = new WebglAddon.WebglAddon(); g.onContextLoss(() => g.dispose()); term.loadAddon(g); } catch {}
  term.onData(d => post({ t: 'in', port, b: enc.encode(d) }));
  term.onBinary(d => post({ t: 'in', port, b: Uint8Array.from(d, c => c.charCodeAt(0)) }));
  term.onResize(({ cols, rows }) => post({ t: 'size', port, cols, rows }));
  term.parser.registerOscHandler(52, () => true);
  term.onTitleChange(s => { if (s) win.setTitle(s.length < 3 && name ? name : s); });
  const copy = () => { const s = term.getSelection(); if (s) copied(s, true); }, paste = () => navigator.clipboard.readText().then(s => term.paste(s), () => toast('Press Ctrl+Shift+V to paste here.'));
  term.attachCustomKeyEventHandler(e => {
    if (e.type !== 'keydown') return true;
    if (e.ctrlKey && e.shiftKey && e.code === 'KeyC') { copy(); e.preventDefault(); return false; }
    if (e.ctrlKey && e.shiftKey && e.code === 'KeyV') return false;
    if (e.ctrlKey && !e.altKey && (e.key === '+' || e.key === '=' || e.key === '-')) { setFont(cfg.font + (e.key === '-' ? -1 : 1)); e.preventDefault(); return false; }
    return true;
  });
  view.addEventListener('contextmenu', e => { e.preventDefault(); popup([{ label: 'Copy', icon: 'copy', key: 'Ctrl+Shift+C', off: !term.hasSelection(), run: copy }, { label: 'Paste', icon: 'paste', key: 'Ctrl+Shift+V', run: paste }, '-', { label: 'Select all', run: () => term.selectAll() }, { label: 'Clear', run: () => term.clear() }, '-', { label: 'Larger text', key: 'Ctrl++', run: () => setFont(cfg.font + 1) }, { label: 'Smaller text', key: 'Ctrl+-', run: () => setFont(cfg.font - 1) }, '-', { label: 'New terminal', icon: 'terminal', run: () => newShell() }], e.clientX, e.clientY); });
  view.addEventListener('dragover', e => { if (e.dataTransfer.types.includes(DND)) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; } });
  view.addEventListener('drop', e => { const d = e.dataTransfer.getData(DND); if (d) { e.preventDefault(); e.stopPropagation(); term.paste(JSON.parse(d).map(sh).join(' ') + ' '); term.focus(); } });
  new ResizeObserver(() => { if (view.clientWidth) fit.fit(); }).observe(view);
  if (opts.saved) { term.resize(opts.saved.cols, opts.saved.rows); term.write(opts.saved.text); }
  win.root.remove(); win.show(); fit.fit(); terms.set(port, t);
  return t;
}
const setFont = n => { cfg.font = clamp(n || 14, 8, 32); saveCfg(); for (const t of terms.values()) { t.term.options.fontSize = cfg.font; t.fit.fit(); } };
// newShell(): a login shell; with a command, that, in a terminal of its own
function newShell(cmd, name, o = {}) {
  const c = terms.get(0);
  if (!cmd && !o.cwd && c && c.win.away) { c.win.away = false; $('#tasks').append(c.win.task); $('#windows').append(c.win.root); c.win.focus(); c.fit.fit(); return c; }
  if (!guestReady) { toast('The system is still starting.'); return null; }
  let p = 1; while (terms.has(p)) p++;
  if (p > 7) { toast('All eight terminals are in use. Foot and XTerm, in the menu, have no such limit.', true); return null; }
  const t = makeTerm(p, name || 'Terminal', { icon: o.i ? iconFor(o) : undefined, of: o.i ? { n: o.n, i: o.i } : undefined });
  post({ t: 'size', port: p, cols: t.term.cols, rows: t.term.rows });
  if (o.cwd) cmd = `cd ${sh(o.cwd)}; exec bash`;
  if (cmd) ctl('R', p, cmd); else ctl('L', p);
  return t;
}
function closeShell(port, ended) {
  const t = terms.get(port); if (!t) return;
  if (!ended) ctl('H', port);
  terms.delete(port); t.win.destroy(); t.term.dispose();
}

// ------------------------------------------------------------- the framebuffer
let screenWin = null, fbSize = [1024, 768];
function openScreen(byGuest) {
  if (screenWin) { screenWin.focus(); return screenWin; }
  const canvas = el('canvas', { width: 1024, height: 768, tabIndex: 0, class: cfg.crisp ? 'crisp' : '', 'aria-label': 'Screen of the machine' });
  const box = el('div', { class: 'screen' }, el('div', { class: 'box' }, canvas), el('div', { class: 'hint' }, el('button', { onclick: () => canvas.requestPointerLock() }, 'Capture the mouse'), el('button', { onclick: () => screenWin.fullscreen(true) }, 'Fill the desktop'), el('span', {}, 'Ctrl+Alt+↓ leaves it')));
  const a = area(), s = Math.min(1, (a.w - 60) / fbSize[0], (a.h - 110) / fbSize[1]);
  const w = screenWin = new Win({ title: 'Screen', icon: tile('screen', 'ink'), w: fbSize[0] * s | 0, h: (fbSize[1] * s | 0) + 30, min: [320, 240], content: box, class: 'screenwin', onfocus: () => canvas.focus({ preventScroll: true }), onshow: on => post({ t: 'show', on }),
    ondestroy: () => { screenWin = null; post({ t: 'show', on: false }); if (byGuest || w.used) fs.call('exec', '/', 'read p < /run/vesper/screen.pid && kill $p').catch(() => {}); } });
  w.used = byGuest;
  const down = new Set(), key = (e, v) => { const c = KEYS[e.code]; if (!c) return; e.preventDefault(); if (e.repeat) return; if (v) down.add(c); else down.delete(c); post({ t: 'input', dev: 0, ev: [[1, c, v]] }); };
  canvas.addEventListener('keydown', e => key(e, 1)); canvas.addEventListener('keyup', e => key(e, 0));
  canvas.addEventListener('blur', () => { if (down.size) post({ t: 'input', dev: 0, ev: [...down].map(c => [1, c, 0]) }); down.clear(); });
  const locked = () => document.pointerLockElement === canvas;
  canvas.addEventListener('pointermove', e => {
    if (locked()) { if (e.movementX || e.movementY) post({ t: 'input', dev: 1, ev: [[2, 0, e.movementX], [2, 1, e.movementY]] }); return; }
    const r = canvas.getBoundingClientRect(), f = (v, a, n) => clamp(Math.round((v - a) / n * 32767), 0, 32767);
    post({ t: 'input', dev: 2, ev: [[3, 0, f(e.clientX, r.left, r.width)], [3, 1, f(e.clientY, r.top, r.height)]] });
  });
  const button = (e, v) => { const b = [0x110, 0x112, 0x111][e.button]; if (b) post({ t: 'input', dev: locked() ? 1 : 2, ev: [[1, b, v]] }); };
  canvas.addEventListener('pointerdown', e => { canvas.focus(); if (!locked()) canvas.setPointerCapture(e.pointerId); button(e, 1); e.preventDefault(); });
  canvas.addEventListener('pointerup', e => button(e, 0)); canvas.addEventListener('contextmenu', e => e.preventDefault());
  canvas.addEventListener('wheel', e => { e.preventDefault(); post({ t: 'input', dev: locked() ? 1 : 2, ev: [[2, 8, e.deltaY > 0 ? -1 : 1]] }); }, { passive: false });
  const off = canvas.transferControlToOffscreen(); post({ t: 'canvas', canvas: off }, [off]); post({ t: 'show', on: true });
  return w;
}

// ------------------------------------------------------------- sound
let audio = null, gain = null, sndAt = 0, sndRate = 44100, sndCh = 2;
const setVolume = () => { if (gain) gain.gain.value = (cfg.volume / 100) ** 2; const b = $('#t-snd'); if (b) b.innerHTML = icon(cfg.volume ? 'sound' : 'mute'); };
const wakeAudio = () => { if (!audio) { try { audio = new AudioContext({ latencyHint: 'interactive' }); gain = audio.createGain(); gain.connect(audio.destination); setVolume(); } catch { return; } } if (audio.state === 'suspended') audio.resume(); };
addEventListener('pointerdown', wakeAudio, true); addEventListener('keydown', wakeAudio, true); setVolume();
function pcm(b) {
  if (!audio || audio.state !== 'running') return;
  const s = new Int16Array(b.buffer, 0, b.length >> 1), n = s.length / sndCh | 0; if (!n) return;
  const buf = audio.createBuffer(sndCh, n, sndRate);
  for (let c = 0; c < sndCh; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) d[i] = s[i * sndCh + c] / 32768; }
  const src = audio.createBufferSource(); src.buffer = buf; src.connect(gain);
  if (sndAt < audio.currentTime + 0.005) sndAt = audio.currentTime + 0.04;
  if (sndAt > audio.currentTime + 1.5) return;
  src.start(sndAt); sndAt += buf.duration;
}

// ------------------------------------------------------------- files from and to this computer
let xferId = 0, feeding = false, more = null;
const downloads = new Map(), uploads = new Map(), feed = [];
async function pushFeed() {            // one file after the other, in pieces, waiting for room
  if (feeding) return;
  feeding = true; let done = 0, all = feed.reduce((n, f) => n + (f.file ? f.file.size : 0), 0), t = null, count = 0; const start = Date.now();
  while (feed.length) {
    const f = feed.shift();
    if (f.dir) { await fs.call('mkdirs', f.dir).catch(() => {}); continue; }
    const id = xferId = (xferId + 1) % 128, ok = new Promise(r => uploads.set(id, r)); count++;
    ctl('U', id, f.path);
    for (let o = 0; o < f.file.size; o += 60000) {
      const b = new Uint8Array(await f.file.slice(o, o + 60000).arrayBuffer()), r = new Uint8Array(b.length + 2);
      r[0] = 87; r[1] = id; r.set(b, 2);
      const room = new Promise(x => { more = x; }); post({ t: 'ctl', b: r, ask: true }, [r.buffer]); await room;
      done += b.length; if (!t && Date.now() - start > 700) { t = toast(''); t.classList.add('stay'); } if (t) t.textContent = `Uploading ${f.path.split('/').pop()}: ${mb(done)} of ${mb(all = Math.max(all, done))}`;
    }
    ctl('E', id); const err = await ok; uploads.delete(id); if (f.done) f.done(err); if (err) toast(`${f.path}: ${err}`, true);
    f.last = f.path;
    if (!feed.length && !f.quiet) toast(count === 1 ? `${f.path.split('/').pop()} is in ${dirOf(f.path)}` : `${count} files are in the machine`);
  }
  if (t) t.remove(); feeding = false;
}
const upload = async list => {
  if (!guestReady) return toast('The system is still starting.', true);
  const n = list.reduce((n, f) => n + (f.file ? f.file.size : 0), 0);
  if (n > 5e7 && keeping) {            // rather now than in the middle of it
    let q = await browserRoom().catch(() => null);
    if (q && q.left < n * 1.02 && q.more && await ask({ title: 'More room is needed', text: `This is ${mb(n)}, but the browser lets this page store only ${mb(Math.max(0, q.left))} more. Allow more? The browser may ask you, too.`, buttons: ['Cancel', 'Allow more'], parent: null })) { await askRoom(); q = await browserRoom(); }
    if (q && q.left < n * 1.02) { toast(`Not enough room: this is ${mb(n)}, and the browser lets this page store only ${mb(Math.max(0, q.left))} more.`, true); for (const f of list) if (f.done) f.done('no room'); return; }
  }
  feed.push(...list); pushFeed();
};
const writeFile = (path, data) => new Promise((ok, no) => upload([{ file: new Blob([data]), path, quiet: true, done: e => e ? no(new Error(e)) : ok() }]));
let dragDepth = 0; const dropped = () => { dragDepth = 0; $('#drop').hidden = true; };
addEventListener('dragenter', e => { if (e.dataTransfer.types.includes('Files')) { dragDepth++; if (!(e.target.closest && e.target.closest('.fileview, .places, .pathbar'))) $('#drop').hidden = false; e.preventDefault(); } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('dragleave', () => { if (--dragDepth <= 0) dropped(); });
addEventListener('drop', e => { e.preventDefault(); dropped(); if (e.dataTransfer.files.length) takeDrop(e.dataTransfer, DESKTOP); });

// ------------------------------------------------------------- text editor
function openEditor(path, draft) {   // draft: text that is not saved yet
  for (const w of Win.all) if (w.editing && w.editing() === path && path) return w.focus();
  const text = el('textarea', { spellcheck: false, 'aria-label': 'Text', wrap: 'off', autofocus: true }), nums = el('div', { class: 'nums', 'aria-hidden': 'true' }), stat = el('div', { class: 'fstatus' }), q = el('input', { type: 'text', placeholder: 'Find', spellcheck: false }), by = el('input', { type: 'text', placeholder: 'Replace with', spellcheck: false }), bar = el('div', { class: 'findbar', hidden: true }, q, el('button', { class: 'btn', onclick: () => find(1) }, 'Next'), el('button', { class: 'btn', onclick: () => find(-1) }, 'Before'), by, el('button', { class: 'btn', onclick: () => replace(false) }, 'Replace'), el('button', { class: 'btn', onclick: () => replace(true) }, 'All'), el('button', { class: 'fb', 'aria-label': 'Close', onclick: () => { bar.hidden = true; text.focus(); }, html: icon('x') }));
  let saved = '', crlf = false;
  const b = (label, ic, f) => el('button', { class: 'fb', title: label, 'aria-label': label, onclick: f, html: icon(ic) });
  const run = b('Run', 'play', () => runIt()), box = el('div', { class: 'editor' }, el('div', { class: 'ftools' }, b('New', 'plus', () => openEditor()), b('Save (Ctrl+S)', 'save', () => write()), b('Save as…', 'download', () => write(true)), b('Find (Ctrl+F)', 'search', () => { bar.hidden = false; const s = text.value.slice(text.selectionStart, text.selectionEnd); if (s && !s.includes('\n')) q.value = s; q.focus(); q.select(); }), b('Wrap lines', 'list', () => { const on = text.wrap === 'off'; text.wrap = on ? 'soft' : 'off'; box.classList.toggle('wrap', on); }), run), bar, el('div', { class: 'edit' }, nums, text), stat);
  const dirty = () => text.value !== saved, title = () => { w.setTitle((dirty() ? '• ' : '') + (path ? baseOf(path) : 'New document') + (path ? ` (${dirOf(path)})` : '')); run.hidden = !/\.(py|sh|js|lua|java|c)$/.test(path || ''); };
  const lines = () => { const n = text.value.split('\n').length; if (nums.count !== n) { nums.count = n; nums.textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n'); } nums.scrollTop = text.scrollTop; const s = text.value.slice(0, text.selectionStart), l = s.split('\n'); stat.textContent = `Line ${l.length}, column ${l[l.length - 1].length + 1}  ·  ${text.value.length.toLocaleString()} characters${crlf ? '  ·  Windows line ends' : ''}`; };
  const write = async as => {
    if (as || !path) { const r = await ask({ title: 'Save as', fields: [{ name: 'p', label: 'Where', value: path || HOME + '/New Document.txt' }], buttons: ['Cancel', 'Save'], parent: w }); if (!r || !r.values.p) return false; const p = r.values.p[0] === '/' ? r.values.p : HOME + '/' + r.values.p; if (p !== path && (await fs.stat(p)).length) { const o = await ask({ title: 'Already there', text: `Replace ${p}?`, buttons: ['Cancel', 'Replace'], parent: w }); if (!o) return false; } path = p; }
    const t = text.value; try { await writeFile(path, enc.encode(crlf ? t.replace(/\n/g, '\r\n') : t)); saved = t; title(); return true; } catch (e) { toast(e.message, true); return false; }
  };
  const runIt = async () => { if (dirty() && !await write()) return; const f = sh(path), x = extOf(path), c = { py: `python3 ${f}`, sh: `bash ${f}`, js: `qjs ${f}`, lua: `lua5.4 ${f}`, java: `d=$(mktemp -d) && javac -d $d ${f} && java -cp $d ${sh(baseOf(path).slice(0, -5))}`, c: `tcc -run ${f}` }[x]; inTerminal(`${c}; echo; read -n1 -rsp 'It ended. Press a key.'`, baseOf(path), dirOf(path)); };
  const find = d => { const t = text.value.toLowerCase(), s = q.value.toLowerCase(); if (!s) return false; let i = d > 0 ? t.indexOf(s, text.selectionEnd) : t.lastIndexOf(s, text.selectionStart - 1); if (i < 0 || (d < 0 && text.selectionStart === 0)) i = d > 0 ? t.indexOf(s) : t.lastIndexOf(s); if (i < 0) { q.classList.add('bad'); return false; } q.classList.remove('bad'); text.setSelectionRange(i, i + s.length); const l = t.slice(0, i).split('\n').length; text.scrollTop = Math.max(0, l * 19.5 - text.clientHeight / 2); lines(); return true; };
  const put = s => { text.focus(); document.execCommand('insertText', false, s); }, replace = all => { if (!q.value) return; if (all) { const s = text.value.split(q.value); if (s.length > 1) { text.select(); put(s.join(by.value)); } toast(`${s.length - 1} replaced`); } else { if (text.value.slice(text.selectionStart, text.selectionEnd).toLowerCase() === q.value.toLowerCase()) put(by.value); find(1); } };
  text.addEventListener('input', () => { lines(); title(); }); text.addEventListener('scroll', () => { nums.scrollTop = text.scrollTop; }); for (const e of ['keyup', 'click']) text.addEventListener(e, lines);
  text.addEventListener('keydown', e => {
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey) { e.preventDefault(); const a = text.selectionStart, z = text.selectionEnd; if (a !== z && text.value.slice(a, z).includes('\n')) { const st = text.value.lastIndexOf('\n', a - 1) + 1, old = text.value.slice(st, z), n = e.shiftKey ? old.replace(/^( {1,4}|\t)/gm, '') : old.replace(/^(?=.)/gm, '    '); text.setSelectionRange(st, z); put(n); text.setSelectionRange(st, st + n.length); } else if (!e.shiftKey) put(/\n\t/.test(text.value) || /^Makefile/.test(path ? baseOf(path) : '') ? '\t' : '    '); }
    else if (e.key === 'Enter' && !e.ctrlKey && !e.isComposing) { const l = text.value.slice(text.value.lastIndexOf('\n', text.selectionStart - 1) + 1, text.selectionStart), ind = /^[ \t]*/.exec(l)[0] + (/[{(:[]\s*$/.test(l) && path && !/\.(txt|md)$/.test(path) ? '    ' : ''); if (ind) { e.preventDefault(); put('\n' + ind); } }
  });
  box.addEventListener('keydown', e => { if (!(e.ctrlKey || e.metaKey)) { if (e.key === 'Escape' && !bar.hidden) { bar.hidden = true; text.focus(); } if (e.key === 'Enter' && e.target === q) find(e.shiftKey ? -1 : 1); if (e.key === 'F3') { find(e.shiftKey ? -1 : 1); e.preventDefault(); } return; } const f = { s: () => write(e.shiftKey), f: () => $('[title^=Find]', box).click(), h: () => { $('[title^=Find]', box).click(); by.focus(); } }[e.key.toLowerCase()]; if (f) { e.preventDefault(); f(); } });
  const w = new Win({ title: 'Text Editor', icon: tile('pen', 'blue'), w: 720, h: 500, min: [300, 200], content: box, onclose: () => {
    if (!dirty()) return true;
    ask({ title: 'Not saved yet', text: `Save the changes to ${path ? `“${baseOf(path)}”` : 'the new document'}?`, buttons: ['Cancel', 'Discard', 'Save'], parent: w }).then(async r => { if (r && (r.button === 'Discard' || await write())) w.destroy(); }); return false;
  } });
  w.editing = () => path; w.draft = () => dirty() ? { text: text.value, saved, crlf } : null; if (draft) { text.value = draft.text; saved = draft.saved; crlf = draft.crlf; } title(); lines();
  if (path && !draft) fs.read(path, 8 << 20).then(d => { let t = dec.decode(d); if (d.includes(0)) { t = t.replace(/\0/g, '␀'); toast('This is not a text file: saving it from here would damage it.', true); } crlf = t.includes('\r\n'); text.value = saved = t.replace(/\r\n/g, '\n'); saved = text.value; text.setSelectionRange(0, 0); text.scrollTop = 0; lines(); title(); }, e => { if (!/No such file/.test(e.message)) { toast(e.message, true); w.destroy(); } });
  return w;
}

// ------------------------------------------------------------- pictures, sound, video, documents
async function openViewer(path, view) {
  const box = el('div', { class: 'viewer' }), stage = el('div', { class: 'vstage' }), name = el('span', {}), tools = el('div', { class: 'ftools' });
  const w = new Win({ title: baseOf(path), icon: tile('image', 'plum'), w: 680, h: 500, min: [260, 160], content: box, ondestroy: () => { if (u) URL.revokeObjectURL(u); }, onfocus: () => box.focus({ preventScroll: true }) }); box.tabIndex = -1;
  let u = null, z = 0, img = null, turn = 0; const list = view && view.shown ? view.shown.filter(e => ['image', 'audio', 'video'].includes(kindOf(e)) || kindOf(e) === kindOf({ type: '-', name: baseOf(path), mode: 0 })).map(e => view.pathOf(e.name)) : [];
  const b = (label, ic, f) => el('button', { class: 'fb', title: label, 'aria-label': label, onclick: f, html: icon(ic) });
  const fit = () => { if (!img) return; const W = img.naturalWidth || img.width || 256, H = img.naturalHeight || img.height || 256, side = turn % 2, f = Math.min(1, stage.clientWidth / (side ? H : W), stage.clientHeight / (side ? W : H)), s = z || f; img.style.width = W * s + 'px'; img.style.rotate = turn * 90 + 'deg'; name.textContent = `${W} × ${H}, ${Math.round(s * 100)}%`; img.scale_ = s; };
  const zoom = d => { z = d ? clamp((img ? img.scale_ : 1) * d, .02, 32) : z ? 0 : 1; fit(); }, step = d => { const i = list.indexOf(path); if (list.length > 1) show(list[(i + d + list.length) % list.length]); };
  const show = async p => {
    path = p; w.setTitle(baseOf(p)); name.textContent = 'Loading…'; const x = extOf(p), k = byExt[x]; z = turn = 0; img = null;
    try {
      const parts = []; await fs.call('read', p, 0, 1e15, { onpart: d => parts.push(d.slice()) }); if (w.gone) return; if (u) URL.revokeObjectURL(u); u = URL.createObjectURL(new Blob(parts, { type: MIME[x] || 'application/octet-stream' })); name.textContent = '';
      if (k === 'image') { img = el('img', { alt: baseOf(p), src: u, draggable: false }); img.onload = fit; img.onerror = () => { name.textContent = 'The browser cannot show this picture.'; }; stage.replaceChildren(img); }
      else if (k === 'audio' || k === 'video') { const m = el(k, { controls: true, src: u, autoplay: true }); m.onerror = () => { name.textContent = 'The browser cannot play this.'; }; stage.replaceChildren(k === 'audio' ? el('div', { class: 'player', html: tile('note', 'amber') }, m) : m); }
      else if (k === 'html') { stage.replaceChildren(el('iframe', { sandbox: 'allow-scripts', srcdoc: dec.decode(cat(...parts)), title: baseOf(p) })); } else stage.replaceChildren(el('iframe', { src: u, title: baseOf(p) }));
    } catch (e) { name.textContent = e.message; }
  };
  tools.append(b('Before', 'left', () => step(-1)), b('Next', 'right', () => step(1)), b('Larger', 'plus', () => zoom(1.25)), b('Smaller', 'min', () => zoom(.8)), b('Fit, or real size', 'full', () => zoom(0)), b('Turn', 'reload', () => { turn = (turn + 1) % 4; fit(); }), name); box.append(tools, stage);
  stage.addEventListener('wheel', e => { if (img) { e.preventDefault(); zoom(e.deltaY < 0 ? 1.12 : .89); } }, { passive: false });
  stage.addEventListener('pointerdown', e => { if (!img || e.button) return; const l = stage.scrollLeft, t = stage.scrollTop; track(e, ev => { stage.scrollLeft = l - ev.clientX + e.clientX; stage.scrollTop = t - ev.clientY + e.clientY; }, () => {}, 'grabbing'); });
  box.addEventListener('keydown', e => { const f = { ArrowLeft: () => step(-1), ArrowRight: () => step(1), '+': () => zoom(1.25), '-': () => zoom(.8), 0: () => zoom(0), f: () => w.fullscreen(w.state !== 'full'), Escape: () => w.state === 'full' ? w.fullscreen(false) : w.close() }[e.key]; if (f && e.target.tagName !== 'INPUT' && !/^(AUDIO|VIDEO)$/.test(e.target.tagName)) { e.preventDefault(); f(); } });
  new ResizeObserver(fit).observe(stage); show(path); return w;
}

// ------------------------------------------------------------- a look at web servers inside the machine
const pendingGets = new Map(); let askId = 0;
const guestGet = (port, path) => new Promise((ok, no) => { const id = ++askId; pendingGets.set(id, [ok, no]); post({ t: 'get', id, port, path }); });
let preview = null;
function openPreview(at) {
  if (preview) { preview.focus(); if (at) preview.go(at); return preview; }
  const url = el('input', { type: 'text', value: at || '8000/', spellcheck: false, 'aria-label': 'Port and path', autofocus: true }), frame = el('iframe', { title: 'Preview', sandbox: 'allow-scripts' }), stat = el('div', { class: 'fstatus' }, 'Type a port, for example 8000/index.html'), hist = []; let h = -1, port = 8000;
  const b = (label, ic, f) => el('button', { class: 'fb', type: 'button', title: label, 'aria-label': label, onclick: f, html: icon(ic) });
  const box = el('div', { class: 'web' }, el('form', { class: 'ftools', onsubmit: e => { e.preventDefault(); go(url.value); } }, b('Back', 'left', () => { if (h > 0) go(hist[--h], true); }), b('Forward', 'right', () => { if (h < hist.length - 1) go(hist[++h], true); }), b('Reload', 'reload', () => go(url.value, true)), url, el('button', { class: 'btn main', type: 'submit' }, 'Show')), frame, stat);
  async function go(where, old) {
    const [, p, path] = /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1)?:?(\d+)(.*)$/.exec(where.trim()) || [];
    if (!p) { stat.textContent = 'Type a port number, for example 8000/index.html'; return; }
    port = +p; url.value = p + (path || '/'); if (!old) { hist.splice(++h); hist.push(url.value); } stat.textContent = 'Waiting for the server…';
    try {
      let r; for (const end = Date.now() + 8000; !r;) try { r = await guestGet(port, path || '/'); } catch (e) { if (Date.now() > end || !/listens/.test(e.message)) throw e; await wait(400); }
      const type = r.headers['content-type'] || 'text/plain';
      if (/^text\/html/.test(type)) {
        // links and pictures have to come through here as well
        const doc = new DOMParser().parseFromString(dec.decode(r.body), 'text/html'), root = new URL(path || '/', 'http://x'), local = u => { try { const x = new URL(u, root); return x.host === 'x' ? x.pathname + x.search : null; } catch { return null; } };
        const inline = async (e, attr) => { const u = local(e.getAttribute(attr)); if (!u) return; try { const x = await guestGet(port, u); if (x.status < 400) { if (e.tagName === 'LINK') e.replaceWith(Object.assign(doc.createElement('style'), { textContent: dec.decode(x.body) })); else if (e.tagName === 'SCRIPT') { e.removeAttribute('src'); e.textContent = dec.decode(x.body); } else e.setAttribute(attr, `data:${x.headers['content-type'] || ''};base64,` + base64(x.body)); } } catch {} };
        await Promise.all([...[...doc.querySelectorAll('img[src]')].map(e => inline(e, 'src')), ...[...doc.querySelectorAll('script[src]')].map(e => inline(e, 'src')), ...[...doc.querySelectorAll('link[rel=stylesheet]')].map(e => inline(e, 'href'))]);
        doc.body.append(Object.assign(doc.createElement('script'), { textContent: `addEventListener('click',e=>{const a=e.target.closest('a[href]');if(a){e.preventDefault();parent.postMessage({vesperLink:a.getAttribute('href')},'*')}})` }));
        frame.srcdoc = '<!DOCTYPE html>' + doc.documentElement.outerHTML; frame.dataset.base = root.pathname; w.setTitle(doc.title || 'Web Preview');
      } else if (/^(text|application\/json)/.test(type)) frame.srcdoc = '<pre>' + html(dec.decode(r.body)) + '</pre>';
      else if (/^image\//.test(type)) frame.srcdoc = `<img style="max-width:100%" src="data:${type};base64,${base64(r.body)}">`; else save((path || '').split('/').pop() || 'download', [r.body], type);
      stat.textContent = `HTTP ${r.status}, ${type}, ${mb(r.body.length)}`;
    } catch (e) { stat.textContent = 'Failed: ' + e.message; }
  }
  const link = e => { if (e.data && typeof e.data.vesperLink === 'string' && e.source === frame.contentWindow) { const u = new URL(e.data.vesperLink, 'http://x' + (frame.dataset.base || '/')); if (u.host === 'x') go(port + u.pathname + u.search); else toast(['The page links to ', el('a', { href: u.href, target: '_blank', rel: 'noopener' }, u.href)]); } };
  addEventListener('message', link);
  frame.srcdoc = '<body style="font:15px system-ui;color:#444;padding:2em;line-height:1.5">See what a web server inside the machine sends. In a terminal, try<pre style="background:#eee;padding:.8em">cd /usr/share/vesper/www\npython3 -m http.server</pre>and then look at port 8000.';
  const w = preview = new Win({ title: 'Web Preview', icon: tile('globe', 'sea'), w: 760, h: 540, min: [320, 220], content: box, ondestroy: () => { preview = null; removeEventListener('message', link); } });
  w.go = go; if (at) go(at); return w;
}

// ------------------------------------------------------------- settings
let settingsWin = null, gpuName = '', gpuWhy = '';
function openSettings(page = 'look') {
  if (settingsWin) { settingsWin.focus(); settingsWin.page(page); return; }
  const field = (label, input, note) => el('label', { class: 'row' }, label, input, note ? el('small', {}, note) : null);
  const set = (k, f = x => x, then) => e => { cfg[k] = e.target.type === 'checkbox' ? e.target.checked : f(e.target.value); saveCfg(); if (then) then(); };
  const sel = (k, opts, f, then) => { const s = el('select', { onchange: set(k, f, then) }, opts.map(([v, n]) => el('option', { value: v }, n))); s.value = String(cfg[k]); return s; };
  const text = (k, ph) => el('input', { type: 'text', value: cfg[k], placeholder: ph, spellcheck: false, onchange: set(k, s => s.trim()) });
  const check = (k, label, then) => el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: cfg[k], onchange: set(k, undefined, then) }), el('span', {}, label));
  const note = (...t) => el('p', { class: 'note' }, ...t);
  const changed = el('div', { class: 'btns', hidden: true }, el('button', { class: 'btn main', onclick: () => restart() }, 'Restart with these sizes'));
  const memorySlider = () => slider('Memory', 256, 3072, 128, memoryMB(), gb, v => { cfg.memory = v === autoMB ? 0 : v; saveCfg(); changed.hidden = false; }, `What all programs together can use. ${gb(autoMB)} is right for most.`);
  const diskSlider = () => {
    const box = el('div', {}), full = 'As much as this machine may store in the browser. Only what is really used takes up space.';
    fs.call('space', '/').then(async r => {
      const [free, all] = r.text.split(' ').map(Number), used = Math.max(1, Math.ceil((all - free) * 1.1 / GIB)), now = Math.ceil(all / GIB), q = navigator.storage && navigator.storage.estimate ? (await navigator.storage.estimate()).quota : 0;
      box.replaceChildren(slider('Storage', Math.min(used, now), MAXDISK, 1, cfg.disk || now, v => v + ' GB', v => { cfg.disk = v === now ? 0 : v; saveCfg(); changed.hidden = false; }, `${full} ${mb(all - free)} is in use${q ? `; the browser itself allows about ${mb(q)}` : ''}.`));
    }).catch(() => {});
    return box;
  };
  const PAGES = {
    look: ['Desktop', 'image', () => [
      el('h3', {}, 'Wallpaper'), el('div', { class: 'walls' }, Object.entries(WALLS).map(([k, [n, f]]) => { const s = f(), b = el('button', { class: 'wallpic' + (cfg.wall === k ? ' on' : ''), title: n, onclick: () => { cfg.wall = k; saveCfg(); wallpaper(); settingsWin.page('look'); } }, el('i', { html: '' }), n); if (s) b.firstChild.style.backgroundImage = `url("${url(s)}")`; return b; })), note('Any picture in the file manager can be used as well: right-click it.'),
      field('Colours', sel('theme', [['dark', 'Dark'], ['light', 'Light']], undefined, () => { document.documentElement.dataset.look = cfg.theme; })),
      field('Text size in terminals', el('input', { type: 'number', min: 8, max: 32, value: cfg.font, onchange: e => setFont(+e.target.value) })),
      check('sharp', 'Sharp windows on high-density screens', () => dusk.screen()), note('Wayland programs then draw four times as many pixels, which takes them longer. X11 programs stay as they are.')]],
    keys: ['Keyboard', 'keyboard', () => [field('Layout, for programs with windows', sel('keys', [['auto', 'Automatic'], ...LAYOUTS], undefined, () => dusk.screen()), 'Terminals and the rest of the desktop follow your browser.'), el('h3', {}, 'Shortcuts'), el('table', { class: 'keys', html: [['Ctrl+Alt+T', 'Terminal'], ['Ctrl+Alt+F', 'Files'], ['Ctrl+Alt+Esc', 'Programs'], ['Ctrl+Alt+Tab', 'Next window'], ['Ctrl+Alt+← →', 'Left half, right half'], ['Ctrl+Alt+↑ ↓', 'Maximize, smaller again'], ['Ctrl+Shift+C, V', 'Copy and paste in terminals']].map(([k, t]) => `<tr><td><kbd>${k}</kbd></td><td>${t}</td></tr>`).join('') }), note('In full screen (Programs, below) more keys reach the machine, such as Esc and Alt+Tab.')]],
    machine: ['Machine', 'chip', () => [el('div', { class: 'btns' }, el('button', { class: 'btn main', onclick: () => ctl('B') }, 'Restart'), el('button', { class: 'btn', onclick: () => ctl('Q') }, 'Shut down'), el('button', { class: 'btn warn', onclick: () => hardReset() }, 'Reset')),
      memorySlider(), diskSlider(), changed, el('h3', {}, 'More'), note('What is changed here counts from the next start on.'), field('Screen, for programs without windows', sel('fb', [['640x480', '640 × 480'], ['800x600', '800 × 600'], ['1024x768', '1024 × 768'], ['1280x720', '1280 × 720'], ['1280x800', '1280 × 800'], ['1600x900', '1600 × 900'], ['1920x1080', '1920 × 1080']])), field('Extra kernel command line', text('cmdline', 'quiet')), el('h3', {}, '3D graphics'), check('gpu', 'Let programs use the graphics card of this computer'), note(gpuName ? `Now in use: ${gpuName}${/swiftshader|llvmpipe|software|basic render/i.test(gpuName) ? '. This is a program that draws without a graphics card, so 3D is slow. Hardware acceleration may be off in the browser.' : '.'}` : cfg.gpu ? `Not in use: this browser does not offer WebGL 2 at the moment${gpuWhy ? ` (${gpuWhy})` : ''}. The emulated processor draws 3D instead, which is very slow. Mostly it helps to turn on “Use graphics acceleration when available” in the settings of the browser and to start it again.` : 'Off: the emulated processor draws 3D, which is very slow.')]],
    disk: ['Save and load', 'db', () => { const s = note(''); if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then(e => { s.textContent = keeping ? `This browser stores ${mb(e.usage || 0)} for Vesper.` : 'Changes are not being kept at the moment.'; });
      const b = (n, f, c = '') => el('button', { class: 'btn ' + c, onclick: f }, n), files = [
        note('The state is everything: your files, and the programs that are open, which go on exactly where they were. It can be loaded in any browser with the same version of Vesper.'), el('div', { class: 'btns' }, b('Save the state', () => saveState(), 'main'), b('Load a state', () => loadState())),
        el('h3', {}, 'Disk'), note('Only your files and what you installed. A saved disk also works with later versions.'), el('div', { class: 'btns' }, b('Save the disk', () => snapshot('disk')), b('Load a disk', () => loadDisk())),
        el('h3', {}, 'The whole page'), note('“Save as HTML” puts your machine into a copy of this page: one file that you open anywhere to go on.'), el('div', { class: 'btns' }, b('Save as HTML', () => snapshot('html')))];
      return [el('h3', {}, 'Running machine'), ...files, el('h3', {}, 'In this browser'), check('keep', 'Keep changes in this browser (from the next start on)'), s, el('div', { class: 'btns' }, b('Sleep now', () => sleep())), note('Asleep, the programs that are open are kept in this browser as well. They go on when you come back to this page.'),
        el('h3', {}, 'Start afresh'), note('Erasing the disk removes your files and what you installed. Wiping also removes the settings and everything else that Vesper stored in this browser.'), el('div', { class: 'btns' }, b('Erase the disk', () => eraseDisk(), 'warn'), b('Wipe all storage', () => wipeAll(), 'danger'))]; }],
    net: ['Network', 'globe', () => [note('A page can only fetch from sites that allow it, so HTTP and HTTPS work with PyPI, npm, GitHub raw files and others, but not everywhere. A relay lifts that: it is a server that carries Ethernet frames over a WebSocket, such as /usr/src/vesper/tools/relay.py. Whoever runs it can see your traffic.'), field('Relay', text('relay', 'wss://relay.example')), field('CORS proxy', text('corsProxy', 'https://proxy.example/?url={url}'), 'Used when a site refuses the direct request. The proxy sees those requests.'), note('Both count from the next start on.')]],
    about: ['About', 'star', () => [el('div', { class: 'about', html: LOGO + `<h2>Vesper Linux ${VERSION}</h2><p>Linux ${KERNEL}, compiled to WebAssembly</p>` }), note('A whole computer in one web page: a real Linux kernel, an x86 processor that translates programs to WebAssembly, and a desktop whose windows are part of the page. Nothing is sent anywhere except what programs in it send.'), note('Built from Linux, musl, glibc, BusyBox, wlroots, Xwayland, Mesa, Wine, OpenJDK and many more free programs. Their licences are in ', el('code', {}, '/usr/share/licenses'), ', the source of Vesper itself is in ', el('code', {}, '/usr/src/vesper'), '.')]],
  };
  const body = el('div', { class: 'setbody' }), nav = el('nav', { class: 'places' }), box = el('div', { class: 'settings' }, nav, body);
  settingsWin = new Win({ title: 'Settings', icon: tile('sliders', 'ash'), w: 680, h: 480, min: [340, 260], content: box, ondestroy: () => { settingsWin = null; }, onfocus: () => {} });
  settingsWin.page = p => { nav.replaceChildren(...Object.entries(PAGES).map(([k, [n, ic]]) => { const b = el('button', { class: 'place' + (k === p ? ' on' : ''), onclick: () => settingsWin.page(k), html: icon(ic) }); b.append(el('span', {}, n)); return b; })); body.replaceChildren(el('h2', {}, PAGES[p][0]), ...PAGES[p][2]()); body.scrollTop = 0; };
  settingsWin.page(page);
}
