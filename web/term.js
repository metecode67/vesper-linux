// Terminals: xterm.js in a window, on one of the consoles of the machine.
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
