// Terminals: xterm.js in windows with tabs, each terminal on a console of the machine of its own (/dev/hvc0 and up).
// The shell tells where it is and what it runs with OSC 7 and OSC 133 (distro/files/root/.bashrc).
<<<<<<< HEAD
const CONSOLES = 32, terms = new Map();             // port -> { port, name, term, fit, view, host: its window, or null while it has none, win: that, if it is the tab in front, cwd, run, last }
=======
const CONSOLES = 8, terms = new Map();             // port -> { port, name, term, fit, view, host: its window, or null while it has none, win: that, if it is the tab in front, cwd, run, last }
>>>>>>> claude/v31-next
const DARK = '1b212a e07a78 8fc38b f4b266 7aa5dc c792c4 6cb5a5 cfd5dd 657081 f09c98 aadba4 fbd08f a0c3f0 dfb1dc 93d4c5 f4f6f9', LIGHT = '2b3036 b3373b 3f7d3a 9a6700 2a62b0 8a3f88 22766a 8b9199 6b737c cb474b 4c9246 b07800 3b78cc a5539f 2c8f80 565e67';
// name, background, text, cursor, selection, the sixteen colours, the least contrast that text gets
const SCHEMES = {
  vesper: ['Vesper', '0c0f14', 'd9dde3', 'f4b266', '3b4a5e', DARK, 1], sea: ['Sea', '0b2430', 'cfe0e4', 'f4b266', '2f5366', DARK, 1], moss: ['Moss', '141d17', 'd4dfd0', 'fbd08f', '3c5243', DARK, 1],
  console: ['Console', '000000', 'aaaaaa', 'ffffff', '444444', '000000 aa0000 00aa00 aa5500 0000aa aa00aa 00aaaa aaaaaa 555555 ff5555 55ff55 ffff55 5555ff ff55ff 55ffff ffffff', 2], contrast: ['High contrast', '000000', 'ffffff', 'ffff00', '1c5cb8', DARK, 7],
  paper: ['Paper', 'fbfaf7', '2b3036', 'b5651d', 'c5d6ec', LIGHT, 4.5], sand: ['Sand', 'f3e9d3', '43392f', 'a4501a', 'dcc79c', LIGHT, 4.5],
};
const schemeNames = () => [['auto', 'Like the desktop'], ...Object.entries(SCHEMES).map(([k, s]) => [k, s[0]])];
function scheme() {
  const [, back, text, cursor, sel, ansi, contrast] = SCHEMES[cfg.scheme] || SCHEMES[cfg.scheme === 'auto' && cfg.theme === 'light' ? 'paper' : 'vesper'], c = ansi.split(' ').map(x => '#' + x);
  const theme = { background: '#' + back, foreground: '#' + text, cursor: '#' + cursor, cursorAccent: '#' + back, selectionBackground: '#' + sel, scrollbarSliderBackground: `#${text}38`, scrollbarSliderHoverBackground: `#${text}60`, scrollbarSliderActiveBackground: `#${text}80` };
  ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'].forEach((n, i) => { theme[n] = c[i]; theme['bright' + n[0].toUpperCase() + n.slice(1)] = c[i + 8]; });
  return { theme, minimumContrastRatio: contrast };
}
function paintTerms() { const s = scheme(); document.documentElement.style.setProperty('--term', s.theme.background); for (const t of terms.values()) Object.assign(t.term.options, s); }
new MutationObserver(paintTerms).observe(document.documentElement, { attributeFilter: ['data-look'] }); paintTerms();

class TermWin {
  static all = new Set();
  constructor(name, opts = {}) {
    const a = area(); this.tabs = []; this.at = null; this.font = opts.font || cfg.font;
    this.strip = el('div', { class: 'webtabs', role: 'tablist', hidden: true }); this.views = el('div', { class: 'terms' });
    this.win = new Win({ title: name, icon: opts.icon || tile('terminal', 'ink'), w: Math.min(760, a.w - 24), h: Math.min(470, a.h - 60), min: [260, 120], content: el('div', { class: 'termbox' }, this.strip, this.views), class: 'termwin', onfocus: () => this.at && this.at.term.focus(), onclose: () => { this.shut(this.tabs); return false; } });
    const more = this.win.btn('list', 'Menu of the terminal', () => { const r = more.getBoundingClientRect(); popup(this.menu(), r.left, r.bottom + 2); });
    $('.wb', this.win.bar).before(this.win.btn('plus', 'New tab (Ctrl+Shift+Enter)', () => this.newTab()), more); TermWin.all.add(this);
  }
  add(t, last) {
    t.host = this; this.tabs.splice(last ? this.tabs.length : this.tabs.indexOf(this.at) + 1, 0, t); this.views.append(t.view);
    t.tab = el('div', { class: 'webtab', role: 'tab', onclick: () => this.show(t), onauxclick: e => { if (e.button === 1) this.shut([t]); }, oncontextmenu: e => { e.preventDefault(); this.show(t); popup(this.menu(), e.clientX, e.clientY); } }, t.label = el('span'), el('button', { class: 'fb', title: 'Close tab', 'aria-label': 'Close tab', html: icon('x'), onclick: e => { e.stopPropagation(); this.shut([t]); } }));
    this.strip.replaceChildren(...this.tabs.map(x => x.tab)); this.strip.hidden = this.tabs.length < 2;
  }
  show(t) {
    this.at = t; t.tab.classList.remove('news');
    for (const x of this.tabs) { x.view.hidden = x !== t; x.tab.setAttribute('aria-selected', x === t); if (x !== t && x.gl) { x.gl.dispose(); x.gl = null; } }
    if (!t.gl) try { const g = new WebglAddon.WebglAddon(); g.onContextLoss(() => { g.dispose(); if (t.gl === g) t.gl = null; }); t.term.loadAddon(g); t.gl = g; } catch {}     // browsers allow a page only a few of these
    this.win.setIcon(t.icon); t.name1(); t.size(); if (Win.active === this.win) t.term.focus(); if (this.find && !this.find.bar.hidden) this.find.look();
  }
  step(n) { const l = this.tabs, t = l[(l.indexOf(this.at) + n + l.length) % l.length]; if (t !== this.at) this.show(t); }
  // the terminal leaves this window
  drop(t) {
    const i = this.tabs.indexOf(t); if (i < 0) return; this.tabs.splice(i, 1); t.tab.remove(); t.view.remove(); t.host = null; if (t.gl) { t.gl.dispose(); t.gl = null; } this.strip.hidden = this.tabs.length < 2;
    if (!this.tabs.length) { TermWin.all.delete(this); this.win.destroy(); } else if (this.at === t) this.show(this.tabs[Math.min(i, this.tabs.length - 1)]);
  }
  // as a person closes them.  The first terminal is not the daemon's: it goes on without a window, and comes back with the next one
  async shut(list) {
    list = [...list]; const busy = list.filter(t => t.port && t.run);
    if (busy.length && !await ask({ title: list.length > 1 ? 'Close these terminals?' : 'Close this terminal?', icon: tile('terminal', 'ink'), text: [busy.length > 1 ? `${busy.length} programs are still running in them and will be ended:` : 'This is still running and will be ended:', el('pre', {}, busy.map(t => t.run.cmd || t.title || t.name).join('\n'))], buttons: ['Cancel', 'Close'], parent: this.win })) return;
    for (const t of list) if (t.port) closeShell(t.port); else this.drop(t);
  }
  newTab() { newShell(null, null, { into: this, cwd: this.at.cwd }); }
  zoom(n) { this.font = clamp(n ? this.font + n : cfg.font, 6, 48); for (const t of this.tabs) { t.term.options.fontSize = this.font; t.size(); } }
  menu() {
    const t = this.at, term = t.term, out = t.output(), own = this.tabs.length > 1;
    return [{ label: 'Copy', icon: 'copy', key: 'Ctrl+Shift+C', off: !term.hasSelection(), run: () => t.copy() }, { label: 'Paste', icon: 'paste', key: 'Ctrl+Shift+V', run: () => t.paste() }, { label: 'Select all', run: () => term.selectAll() }, { label: 'Copy the last output', off: !out, title: 'What the last command printed', run: () => copied(out) }, '-',
      { label: 'Find…', icon: 'search', key: 'Ctrl+Shift+F', run: () => this.search() }, { label: 'Clear', run: () => term.clear() }, '-',
      { label: 'New tab here', icon: 'plus', key: 'Ctrl+Shift+Enter', run: () => this.newTab() }, { label: 'New window here', icon: 'terminal', key: 'Ctrl+Shift+N', run: () => newShell(null, null, { cwd: t.cwd, font: this.font }) }, own && { label: 'Move the tab to a window', run: () => { this.drop(t); const w = new TermWin(t.name, { font: this.font }); t.into(w); } }, { label: 'Show this folder', icon: 'folder', off: !t.cwd, run: () => openFiles(t.cwd) }, '-',
      { label: 'Text size', sub: () => [{ label: 'Larger', key: 'Ctrl++', run: () => this.zoom(1) }, { label: 'Smaller', key: 'Ctrl+-', run: () => this.zoom(-1) }, { label: `Usual size (${cfg.font})`, key: 'Ctrl+0', run: () => this.zoom(0) }, '-', { label: `Use ${this.font} everywhere`, off: this.font === cfg.font, run: () => setFont(this.font) }] },
      { label: 'Colours', icon: 'image', sub: () => schemeNames().map(([k, n]) => ({ label: n, check: cfg.scheme === k, run: () => { cfg.scheme = k; saveCfg(); paintTerms(); } })) }, own && '-', own && { label: 'Close tab', icon: 'x', run: () => this.shut([t]) }];
  }
  // the bar to find something in the output
  search() {
    if (!this.find) {
      const inp = el('input', { type: 'search', placeholder: 'Find', 'aria-label': 'Find in the output', spellcheck: false, oninput: () => f.look(true), onkeydown: e => { if (e.key === 'Enter') f.step(e.shiftKey ? 1 : -1); else if (e.key === 'Escape' || e.ctrlKey && e.shiftKey && e.code === 'KeyF') f.close(); else return; e.preventDefault(); e.stopPropagation(); } }), count = el('output'), b = (ic, n, run) => el('button', { class: 'fb', title: n, 'aria-label': n, html: icon(ic), onclick: run });
      const f = this.find = { hits: [], i: -1, marks: [], timer: 0, count, bar: el('div', { class: 'termfind', role: 'search' }, inp, count, b('up', 'The one above (Enter)', () => f.step(-1)), b('goup', 'The one below (Shift+Enter)', () => f.step(1)), b('x', 'Close (Escape)', () => f.close())),
        clean() { for (const m of f.marks) m.dispose(); f.marks = []; },
        // where it is.  fresh: another text was typed, so go to the last place that is not below what one sees
        look: fresh => {
          clearTimeout(f.timer); f.timer = 0; f.clean(); const { term } = this.at, q = inp.value, old = f.hits[f.i]; f.hits = q ? findAll(term, q) : [];
          if (fresh) { const end = term.buffer.active.viewportY + term.rows; f.i = f.hits.findLastIndex(h => h[0].y < end); if (f.i < 0) f.i = f.hits.length - 1; if (q) f.step(0); else term.clearSelection(); } else f.i = old ? f.hits.findIndex(h => h[0].y === old[0].y && h[0].x === old[0].x) : -1;
          const b = term.buffer.active, here = b.baseY + b.cursorY, { theme } = scheme();
          for (const h of f.hits.slice(-1000)) for (const p of h) { const marker = term.registerMarker(p.y - here), d = marker && term.registerDecoration({ marker, x: p.x, width: p.w, backgroundColor: theme.yellow, foregroundColor: theme.background, layer: 'bottom' }); if (d) f.marks.push(d, marker); }
          f.say();
        },
        say() { count.textContent = !inp.value ? '' : !f.hits.length ? 'Not found' : f.i < 0 ? `${f.hits.length}` : `${f.i + 1} of ${f.hits.length}`; },
        step: n => { const l = f.hits, { term } = this.at, b = term.buffer.active; if (!l.length) return; f.i = f.i < 0 ? l.length - 1 : (f.i + n + l.length) % l.length; const h = l[f.i]; term.select(h[0].x, h[0].y, h.reduce((s, p, i) => s + (i < h.length - 1 ? term.cols - p.x : p.w), 0)); if (h[0].y < b.viewportY || h.at(-1).y >= b.viewportY + term.rows) term.scrollToLine(Math.max(0, h[0].y - (term.rows >> 1))); f.say(); },
        close: () => { f.bar.hidden = true; clearTimeout(f.timer); f.clean(); f.hits = []; this.at.term.focus(); } };
      f.input = inp; this.views.append(f.bar);
    }
    const f = this.find, s = this.at.term.getSelection(); f.bar.hidden = false; if (s && !s.includes('\n')) f.input.value = s; f.input.focus(); f.input.select(); f.look(true);
  }
}
// Every place of a text in the output: lists of { y, x, w }, one for each line that it runs over.  Capital letters count only if there are some in the text
function findAll(term, what) {
  const b = term.buffer.active, hits = [], exact = /\p{Lu}/u.test(what), q = exact ? what : what.toLowerCase();
  for (let y = 0, n = b.length; y < n && hits.length < 20000;) {
    const rows = []; let s = '';
    do { const wraps = y + 1 < n && b.getLine(y + 1).isWrapped, l = b.getLine(y); rows.push([y, s.length, l]); s += l.translateToString(!wraps); y++; } while (y < n && b.getLine(y).isWrapped);
    const low = exact ? s : s.toLowerCase(); if (low.length !== s.length) continue;
    // the column of a letter: not its place in the text where there are letters of two columns or of several signs
    const plain = /^[\x20-\x7e]*$/.test(s), column = ([, from, l], i) => { i -= from; if (plain) return i; let x = 0; for (let at = 0; x < term.cols; x++) { const c = l.getCell(x); if (!c.getWidth()) continue; at += c.getChars().length || 1; if (at > i) break; } return x; };
    for (let i = low.indexOf(q); i >= 0; i = low.indexOf(q, i + q.length)) {
      const h = []; rows.forEach((r, k) => { const a = Math.max(i, r[1]), e = Math.min(i + q.length, k + 1 < rows.length ? rows[k + 1][1] : Infinity); if (a < e) { const x = column(r, a); h.push({ y: r[0], x, w: Math.max(1, (plain ? e - r[1] : column(r, e)) - x) }); } }); hits.push(h);
    }
  }
  return hits;
}
let selected = '';                       // for the middle button, where the browser does not know what was selected last
const homely = p => p === HOME ? '~' : p.startsWith(HOME + '/') ? '~' + p.slice(HOME.length) : p;
// opts: icon and of (its name) of a program; into: a window that gets a tab; font, cwd; saved: from termStates()
function makeTerm(port, name, opts = {}) {
  const view = el('div', { class: 'term' }), w = opts.into || new TermWin(name, opts);
  const t = { port, name, view, icon: opts.icon || tile('terminal', 'ink'), o: opts.icon ? opts.of : undefined, title: '', cwd: opts.cwd || '', prompts: [], run: null, last: null, get win() { return this.host && this.host.at === this ? this.host.win : null; },
    // what its tab and window are called: as the program says, or what runs, or where
    get called() { return this.title || this.run && this.run.shown && this.run.cmd || (this.name !== 'Terminal' ? this.name : !this.cwd || this.cwd === HOME ? 'Terminal' : homely(this.cwd)); },
    name1() { const s = this.called; if (!this.host) return; this.label.textContent = this.tab.title = s; if (this.host.at === this && this.host.win.title !== s) this.host.win.setTitle(s); },
    size() {
      if (!view.clientWidth || !view.isConnected) return; const { term } = this, b = term.buffer.active, end = b.viewportY === b.baseY, { rows } = term; this.fit.fit();
      if (end && term.rows !== rows) { const d = term.onRender(() => { d.dispose(); setTimeout(() => { if (terms.get(port) === t) { term.scrollLines(-1); term.scrollToBottom(); } }); }); }      // xterm.js learns the new height of a terminal that was hidden only when it is scrolled
    },
    copy() { const s = this.term.getSelection(); if (s) copied(s, true); }, paste() { this.term.focus(); navigator.clipboard.readText().then(s => this.term.paste(s), () => toast('This browser does not let the page look at the clipboard. Press Ctrl+Shift+V to paste here.')); },
    into(host) { host.add(this); this.term.options.fontSize = host.font; host.show(this); },
    // what the last command printed, or the one that runs now
    output() { const o = this.run || this.last, b = this.term.buffer.normal; if (!o || !o.from || o.from.isDisposed) return ''; const end = o.to ? o.to.isDisposed ? 0 : o.to.line + (o.x ? 1 : 0) : b.baseY + b.cursorY + 1; let s = ''; for (let y = o.from.line; y < end; y++) { const l = b.getLine(y), next = b.getLine(y + 1), wraps = next && next.isWrapped; s += l.translateToString(!wraps) + (wraps ? '' : '\n'); } return s.replace(/\n+$/, '\n'); } };
  w.add(t, !!opts.saved); for (const x of w.tabs) x.view.hidden = x !== t;
  const term = t.term = new Terminal({ fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--mono'), fontSize: w.font, ...scheme(), cursorBlink: !matchMedia('(prefers-reduced-motion: reduce)').matches, scrollback: 8000, allowProposedApi: true, macOptionIsMeta: true });
  const fit = t.fit = new FitAddon.FitAddon();
  term.loadAddon(fit); term.loadAddon(new WebLinksAddon.WebLinksAddon((e, u) => visit(u)));
  term.loadAddon(new Unicode11Addon.Unicode11Addon()); term.unicode.activeVersion = '11';
  term.loadAddon(t.keep = new SerializeAddon.SerializeAddon()); term.open(view);
  term.onData(d => post({ t: 'in', port, b: enc.encode(d) }));
  term.onBinary(d => post({ t: 'in', port, b: Uint8Array.from(d, c => c.charCodeAt(0)) }));
  term.onResize(({ cols, rows }) => post({ t: 'size', port, cols, rows }));
  term.onSelectionChange(() => { selected = term.getSelection() || selected; });
  term.onWriteParsed(() => { const f = t.host && t.host.at === t && t.host.find; if (f && !f.bar.hidden && !f.timer) f.timer = setTimeout(() => f.look(), 250); });
  term.onTitleChange(s => { t.title = s.length < 3 ? '' : s.slice(0, 200); t.name1(); });
  term.parser.registerOscHandler(7, s => { const m = /^file:\/\/[^/]*(\/[^]*)$/.exec(s); if (m) { try { t.cwd = decodeURIComponent(m[1]); } catch { t.cwd = m[1]; } t.name1(); } return true; });
  // a program copies something.  None may read what was copied elsewhere
  term.parser.registerOscHandler(52, s => { const d = s.slice(s.indexOf(';') + 1); if (d && d !== '?' && d.length < 4e6) try { const x = dec.decode(fromBase64(d)); if (x) copied(x); } catch {} return true; });
  if (!port) term.parser.registerOscHandler(777, s => { if (s === 'ended') { t.run = t.last = null; t.title = ''; if (t.host) t.host.drop(t); } return true; });       // distro/src/vesper.c, shell_left()
  term.parser.registerOscHandler(133, s => { shellSays(t, s); return true; });
  term.attachCustomKeyEventHandler(e => termKey(t, e));
  term.attachCustomWheelEventHandler(e => { if (!e.ctrlKey) return true; e.preventDefault(); t.wheel = (t.wheel || 0) + (e.deltaMode ? 40 : 1) * e.deltaY; if (Math.abs(t.wheel) >= 40) { t.host.zoom(t.wheel < 0 ? 1 : -1); t.wheel = 0; } return false; });
  view.addEventListener('contextmenu', e => { e.preventDefault(); popup(t.host.menu(), e.clientX, e.clientY); });
  // The middle button pastes what was selected last.  On Linux the browser does that, with the selection of all programs
  if (!/Linux/.test(navigator.platform)) view.addEventListener('mousedown', e => { if (e.button === 1) e.preventDefault(); });
  view.addEventListener('auxclick', e => { if (e.button !== 1 || term.modes.mouseTrackingMode !== 'none' && !e.shiftKey) return; let came = false; const f = () => { came = true; }; view.addEventListener('paste', f, true); setTimeout(() => { view.removeEventListener('paste', f, true); if (!came && selected) term.paste(selected); }, 60); });
  view.addEventListener('dragover', e => { if (e.dataTransfer.types.includes(DND)) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; } });
  view.addEventListener('drop', e => { const d = e.dataTransfer.getData(DND); if (d) { e.preventDefault(); e.stopPropagation(); term.paste(JSON.parse(d).map(sh).join(' ') + ' '); term.focus(); } });
  new ResizeObserver(() => t.size()).observe(view);
  const o = opts.saved; if (o) { term.resize(o.cols, o.rows); term.write(o.text); t.title = String(o.title || ''); t.cwd = String(o.cwd || ''); if (typeof o.run === 'string') t.run = { cmd: o.run, at: performance.now(), shown: true }; }
  w.show(t); terms.set(port, t); return t;
}
// What the shell says with OSC 133: A before its prompt, B behind it, C before a command runs, D;status after it
function shellSays(t, s) {
  const { term } = t, b = term.buffer.active; if (b.type !== 'normal') return;
  if (s[0] === 'A') { const m = term.registerMarker(0); if (m) { t.prompts = t.prompts.filter(p => !p.isDisposed && p.line !== m.line); t.prompts.push(m); if (t.prompts.length > 1000) t.prompts.shift().dispose(); } }
  if (s[0] === 'B') { if (t.typed) t.typed.m.dispose(); const m = term.registerMarker(0); t.typed = m && { m, x: b.cursorX }; }
  if (s[0] === 'C') {
    let cmd = ''; if (t.typed && !t.typed.m.isDisposed) for (let y = t.typed.m.line, end = b.baseY + b.cursorY, x = t.typed.x; y < end && cmd.length < 200; y++, x = 0) { if (y > t.typed.m.line && !b.getLine(y).isWrapped) break; cmd += b.getLine(y).translateToString(true, x); }
    if (t.last) { if (t.last.from) t.last.from.dispose(); if (t.last.to) t.last.to.dispose(); t.last = null; }
    const r = t.run = { cmd: cmd.trim().slice(0, 200), at: performance.now(), from: term.registerMarker(0), shown: false }; setTimeout(() => { if (t.run === r) { r.shown = true; t.name1(); } }, 400);
  }
  if (s[0] === 'D' && t.run) {
    const r = t.run, code = parseInt(s.slice(2)) || 0; t.run = null; t.last = { from: r.from, to: term.registerMarker(0), x: b.cursorX }; if (r.shown) t.name1();
    if (performance.now() - r.at > 10000 && r.cmd && !(document.hasFocus() && t.host && t.host.at === t && Win.active === t.host.win)) toast([el('p', {}, el('b', {}, r.cmd.length > 60 ? r.cmd.slice(0, 59) + '…' : r.cmd), code ? ` ended with status ${code}. ` : ' is done. '), el('button', { class: 'btn', onclick: () => showTerm(t) }, 'Show')], code > 0 && code < 128);
  }
}
function showTerm(t) { if (terms.get(t.port) !== t) return; if (!t.host) t.into(new TermWin(t.name)); else { t.host.show(t); t.host.win.focus(); } }
// false: it does not go to the program
function termKey(t, e) {
  if (e.type !== 'keydown' || e.metaKey) return true;
  const w = t.host, { term } = t, k = /^[a-z]$/i.test(e.key) ? 'Key' + e.key.toUpperCase() : e.code; let f;
  if (e.ctrlKey && !e.altKey && e.shiftKey) {
    if (k === 'KeyV') return false;                      // the browser pastes
    const jump = d => { const v = term.buffer.active.viewportY, l = t.prompts.filter(p => !p.isDisposed).map(p => p.line).sort((a, b) => a - b), y = d < 0 ? l.findLast(y => y < v) : l.find(y => y > v); if (y !== undefined) term.scrollToLine(y); else if (d > 0) term.scrollToBottom(); };
    f = { KeyC: () => t.copy(), KeyF: () => w.search(), KeyT: () => w.newTab(), Enter: () => w.newTab(), KeyN: () => newShell(null, null, { cwd: t.cwd, font: w.font }), KeyW: () => w.shut([t]), PageUp: () => w.step(-1), PageDown: () => w.step(1), ArrowUp: () => jump(-1), ArrowDown: () => jump(1) }[k];
  } else if (e.altKey && !e.ctrlKey && !e.shiftKey && w.tabs.length > 1 && /^Digit[1-9]$/.test(e.code)) { const x = w.tabs[+e.code[5] - 1]; f = () => x && w.show(x); }
  if (e.ctrlKey && !e.altKey) f = f || { '+': () => w.zoom(1), '=': () => w.zoom(1), '-': () => w.zoom(-1), 0: () => w.zoom(0) }[e.key];
  if (!f) return true; e.preventDefault(); f(); return false;
}
function setFont(n) { cfg.font = clamp(n || 14, 8, 32); saveCfg(); for (const w of TermWin.all) w.zoom(0); }
<<<<<<< HEAD
function termOut(port, b) { const n = b.length, seen = () => post({ t: 'seen', port, n }), t = terms.get(port); if (!t) return seen(); t.term.write(b, seen); const w = t.host; if (!w) return; if (w.at !== t) t.tab.classList.add('news'); if (Win.active !== w.win) w.win.task.classList.add('news'); }
=======
function termOut(port, b) { const t = terms.get(port); if (!t) return; t.term.write(b); const w = t.host; if (!w) return; if (w.at !== t) t.tab.classList.add('news'); if (Win.active !== w.win) w.win.task.classList.add('news'); }
>>>>>>> claude/v31-next
// newShell(): a login shell; with a command, that, in a terminal of its own.  o: cwd, into: a TermWin for a new tab, font, i and n of a program in the menu
function newShell(cmd, name, o = {}) {
  const c = terms.get(0), back = () => { c.into(o.into || new TermWin(c.name, o)); return c; };
  if (!cmd && !o.cwd && !o.into && c && !c.host) return back();
  if (!guestReady) { toast('The system is still starting.'); return null; }
  let p = 1; while (terms.has(p)) p++;
<<<<<<< HEAD
  if (p >= CONSOLES) { if (!cmd && c && !c.host) return back(); toast(`All ${CONSOLES} terminals are in use. Close one first.`, true); return null; }
=======
  if (p >= CONSOLES) { if (!cmd && c && !c.host) return back(); toast(`All ${CONSOLES} terminals are in use. Close one, or take Foot or XTerm in the menu, which have no such limit.`, true); return null; }
>>>>>>> claude/v31-next
  const t = makeTerm(p, cmd && name || 'Terminal', { icon: o.i ? iconFor(o) : undefined, of: o.i ? { n: o.n, i: o.i } : undefined, into: o.into, font: o.font, cwd: o.cwd });
  post({ t: 'size', port: p, cols: t.term.cols, rows: t.term.rows });
  if (cmd) ctl('R', p, (o.cwd ? `cd ${sh(o.cwd)}; ` : '') + cmd); else ctl('L', p, o.cwd || '');
  return t;
}
function closeShell(port, ended) {
  const t = terms.get(port); if (!t) return;
<<<<<<< HEAD
  if (!ended) ctl('H', port); post({ t: 'seen', port, n: Infinity, gone: true });
=======
  if (!ended) ctl('H', port);
>>>>>>> claude/v31-next
  terms.delete(port); if (t.host) t.host.drop(t); t.term.dispose();
}
function closeTerms() { for (const t of terms.values()) { if (t.host) t.host.drop(t); t.term.dispose(); } terms.clear(); }
// for a saved machine (state.js): all terminals, in the order of their tabs
function termStates(mark) {
  const wins = [...TermWin.all];
  return [...wins.flatMap(w => w.tabs), ...[...terms.values()].filter(t => !t.host)].map(t => ({ port: t.port, name: t.name, title: t.title, icon: t.o, cols: t.term.cols, rows: t.term.rows, cwd: t.cwd, run: t.run ? t.run.cmd : null, w: wins.indexOf(t.host), on: !!t.host && t.host.at === t, font: t.host ? t.host.font : cfg.font, text: t.keep.serialize({ scrollback: 4000 }), geo: t.host ? mark(t.host.win) : null }));
}
const termRestorer = () => {
  const wins = [];
  return s => {
    const i = s.icon && s.icon.i && s.icon.i.every(x => /^\w+$/.test(x)) ? { i: s.icon.i } : null, h = wins[s.w], front = h && h.at, t = makeTerm(s.port, s.name, { icon: i ? iconFor(i) : undefined, of: i, saved: s, into: h, font: s.font });
    if (s.w < 0) { t.host.drop(t); return null; } wins[s.w] = t.host; if (front && !s.on) t.host.show(front); return t.host.win;
  };
};
