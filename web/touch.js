// Phones and tablets: the keyboard on the screen, a row of keys above it that it does not have, and text from keyboards that name no keys.
// Moving and sizing windows is in desk.js, fingers in the windows of programs are in guest.js, sizes in touch.css.

// ------------------------------------------------------------- what is typed goes to a terminal, or to a program through #keys
const keyField = f => !!f && (f === sink || !!f.classList && f.classList.contains('xterm-helper-textarea'));
const keysTo = () => {
  const w = Win.active; if (!w || w.minimized) return null; if (w === screenWin || w.content && w.content.classList.contains('guest')) return { field: sink };
  const l = [...terms.values()], t = l.find(t => t.term.textarea === document.activeElement) || l.find(t => t.win === w); return t ? { field: t.term.textarea, term: t.term } : null;
};
const CODES = { Escape: 27, Tab: 9, Enter: 13, Backspace: 8, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34, Insert: 45, Delete: 46 }; for (let i = 1; i < 13; i++) CODES['F' + i] = 111 + i;
const MODS = { ControlLeft: 'Ctrl', AltLeft: 'Alt', ShiftLeft: 'Shift' };
const osk = {
  on: false,                           // wanted for terminals and programs.  Not all the time: it covers half of the screen
  up: false,                           // is there
  real: false,                         // someone types on a keyboard with keys
  mods: new Map(),                     // Ctrl, Alt and Shift of the row: 1 for the next key, 2 until they are pressed again
  toggle(on = !this.on) {
    const k = keysTo(), d = document.activeElement, w = Win.active, f = k ? k.field : w && [d, w.last, $('input[type=text], input[type=search], textarea', w.body)].find(x => x && x.isConnected && /^(INPUT|TEXTAREA)$/.test(x.tagName));
    if (!f) { toast('Nothing here takes text.'); return; }
    if (!k) { if (this.up) f.blur(); else { f.blur(); f.focus(); } return; }
    this.on = on; this.real = false; f.inputMode = on ? 'text' : 'none'; f.blur(); f.focus({ preventScroll: true }); this.draw();      // a new focus: browsers do not look at a changed inputMode
  },
  draw() { const show = this.on && !!keysTo(); if (!show && this.mods.size) this.let(2); keyrow.hidden = !show; for (const b of keyrow.querySelectorAll('[data-mod]')) { const s = this.mods.get(b.dataset.mod) || 0; b.setAttribute('aria-pressed', !!s); b.classList.toggle('locked', s === 2); } },
  hold(m) { const n = ((this.mods.get(m) || 0) + 1) % 3, k = keysTo(); if (n) this.mods.set(m, n); else this.mods.delete(m); if (k && !k.term && n !== 2) dusk.press(KEYS[m], +!!n); this.draw(); },
  let(upTo = 1) { const k = keysTo(); for (const [m, s] of [...this.mods]) if (s <= upTo) { this.mods.delete(m); if (!k || !k.term) dusk.press(KEYS[m], 0); } this.draw(); },
  // a key with a name goes down or up
  key(code, on) {
    const k = keysTo(); if (!k) return;
    if (!k.term) dusk.press(KEYS[code], +on); else if (on) k.field.dispatchEvent(new KeyboardEvent('keydown', { key: code, code, keyCode: CODES[code], ctrlKey: this.mods.has('ControlLeft'), altKey: this.mods.has('AltLeft'), shiftKey: this.mods.has('ShiftLeft'), bubbles: true, cancelable: true }));
    if (!on && this.mods.size) this.let();
  },
  write(s) {
    const k = keysTo(); if (!k || !s) return;
    if (this.mods.size) {
      const [c, ...rest] = [...s], ctrl = this.mods.has('ControlLeft');
      if (!k.term) { if (!dusk.stroke(c)) dusk.type(c); } else k.term.input((this.mods.has('AltLeft') ? '\x1b' : '') + (!ctrl ? this.mods.has('ShiftLeft') ? c.toUpperCase() : c : c === ' ' ? '\0' : c === '/' ? '\x1f' : /[a-z@[\]\\^_]/i.test(c) ? String.fromCharCode(c.toUpperCase().charCodeAt(0) & 31) : c));
      this.let(); if (rest.length) this.write(rest.join(''));
    } else if (k.term) k.term.input(s.replace(/\r?\n/g, '\r')); else dusk.type(s);
  },
};

// ------------------------------------------------------------- the row
const rowKey = (label, what = label, name = what) => {
  let again = 0, by = 0; const named = what in CODES, mod = what in MODS;
  const down = () => { b.classList.add('down'); if (mod) osk.hold(what); else if (named) osk.key(what, true); else osk.write(what); }, up = () => { clearTimeout(again); if (!b.classList.contains('down')) return; b.classList.remove('down'); if (named) osk.key(what, false); };
  const b = el('button', { class: 'key', tabIndex: -1, 'aria-label': name, 'data-mod': mod ? what : undefined, html: label.startsWith('<') ? label : html(label) });
  b.addEventListener('pointerdown', e => {      // not a click: a key can be held, and the field keeps the focus, or the keyboard would go away
    e.preventDefault(); by = e.timeStamp; down(); const k = keysTo(); if (!mod && k && (k.term || !named)) { const f = () => { down(); again = setTimeout(f, 60); }; again = setTimeout(f, 420); }
  });
  for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(t, up);
  b.addEventListener('click', e => { if (e.timeStamp - by > 1500 && !e.detail) { down(); up(); } });      // a screen reader
  return b;
};
const keyline = (...l) => el('div', {}, l.map(k => rowKey(...[].concat(k))));
const keyrow = el('div', { id: 'keyrow', role: 'toolbar', 'aria-label': 'Keys', hidden: true },
  keyline(['Esc', 'Escape'], ['Tab', 'Tab'], ['Ctrl', 'ControlLeft', 'Ctrl'], ['Alt', 'AltLeft', 'Alt'], '|', '/', '-', [icon('left'), 'ArrowLeft', 'Left'], [icon('up'), 'ArrowUp', 'Up'], [icon('down'), 'ArrowDown', 'Down'], [icon('right'), 'ArrowRight', 'Right']),
  keyline(['Shift', 'ShiftLeft', 'Shift'], '~', '\\', '*', '&', ['Home', 'Home'], ['End', 'End'], ['PgUp', 'PageUp', 'Page up'], ['PgDn', 'PageDown', 'Page down'], ['Ins', 'Insert'], ['Del', 'Delete']), keyline(...Array.from({ length: 12 }, (_, i) => ['F' + (i + 1), 'F' + (i + 1)])));
{ const more = el('button', { class: 'key', tabIndex: -1, 'aria-label': 'More keys', 'aria-expanded': 'false', html: icon('more') }); more.addEventListener('pointerdown', e => e.preventDefault()); more.addEventListener('click', () => more.setAttribute('aria-expanded', keyrow.classList.toggle('more'))); keyrow.firstChild.append(more); }
$('#panel').before(keyrow);

// ------------------------------------------------------------- the size that is left above the keyboard
{
  const v = visualViewport, tall = {};
  const measure = () => {
    if (!coarse.matches || v.scale > 1.02) return;
    // most browsers make the page itself smaller (interactive-widget in index.html); where they do not, it is done here
    const cut = innerHeight - v.height > 2; app.style.height = cut ? v.height + 'px' : ''; app.style.translate = cut && v.offsetTop > 1 ? `0 ${v.offsetTop}px` : ''; if (scrollY) scrollTo(0, 0);
    const most = tall[innerWidth] = Math.max(tall[innerWidth] || 0, v.height), up = most - v.height > 140; if (up === osk.up) return;
    osk.up = up; app.classList.toggle('typing', up);
    if (!up && osk.on) { osk.on = false; const k = keysTo(); if (k) k.field.inputMode = 'none'; osk.draw(); }      // put away by its own button
  };
  v.addEventListener('resize', measure); v.addEventListener('scroll', measure); addEventListener('resize', measure); measure();
}
addEventListener('focusin', e => {
  if (keyField(e.target)) { if (coarse.matches) e.target.inputMode = osk.on ? 'text' : 'none'; else e.target.removeAttribute('inputmode'); e.target.autocomplete = 'off'; typing.fill(e.target); } osk.draw();
}, true);
sink.addEventListener('blur', () => { osk.mods.clear(); osk.draw(); });
// ------------------------------------------------------------- a finger on a terminal, where xterm.js knows none
// A tap is for writing.  (In the window of a program it can mean anything: there the keyboard comes with its button.)  A finger that moves scrolls: what was
// printed before, or the program that fills the terminal.  One that stays takes the word below it, and more when it then moves; the menu to copy it follows.
{
  let g = null, fling = 0, quiet = 0;
  const cell = (g, x, y) => { const T = g.t.term, r = $('.xterm-screen', T.element).getBoundingClientRect(); return [clamp(Math.floor((x - r.left) / r.width * T.cols), 0, T.cols - 1), T.buffer.active.viewportY + clamp(Math.floor((y - r.top) / r.height * T.rows), 0, T.rows - 1)]; };
  const scroll = (g, d) => {
    const T = g.t.term, h = $('.xterm-screen', T.element).offsetHeight / T.rows; g.rest += d / h; const n = Math.trunc(g.rest); if (!n) return; g.rest -= n;
    if (T.modes.mouseTrackingMode !== 'none') for (let i = 0; i < Math.abs(n); i++) $('.xterm-screen', T.element).dispatchEvent(new WheelEvent('wheel', { deltaY: Math.sign(n), deltaMode: 1, clientX: g.x, clientY: g.y, bubbles: true, cancelable: true }));
    else if (T.buffer.active.type === 'alternate') T.input(`\x1b${T.modes.applicationCursorKeysMode ? 'O' : '['}${n > 0 ? 'B' : 'A'}`.repeat(Math.abs(n))); else T.scrollLines(n);
  };
  const take = (g, x, y) => {      // from the word where it began to the place where the finger is
    const T = g.t.term, n = T.cols, [c, r] = cell(g, x, y), at = r * n + c, from = Math.min(g.word[0], at), to = Math.max(g.word[1], at); T.select(from % n, Math.floor(from / n), to - from + 1);
  };
  const held = () => {
    const T = g.t.term, [c, r] = cell(g, g.x, g.y), line = T.buffer.active.getLine(r), is = i => i >= 0 && i < T.cols && line && line.getCell(i) && (line.getCell(i).getWidth() === 0 || /[^\s"'`()<>|;,\u2500-\u257f]/.test(line.getCell(i).getChars()));
    let a = c, b = c; if (is(c)) { while (is(a - 1)) a--; while (is(b + 1)) b++; } g.mode = 'held'; g.word = [r * T.cols + a, r * T.cols + b]; if (is(c)) take(g, g.x, g.y); else T.clearSelection(); if (navigator.vibrate) navigator.vibrate(15);
  };
  addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch') return; cancelAnimationFrame(fling); if (g) { clearTimeout(g.timer); g = null; return; }      // two fingers
    const v = e.isPrimary && e.target.closest && e.target.closest('.term'), t = v && [...terms.values()].find(t => v.contains(t.term.element)); if (!t) return;
    g = { t, id: e.pointerId, x: e.clientX, y: e.clientY, last: e.clientY, when: e.timeStamp, speed: 0, rest: 0, mode: 'tap', timer: setTimeout(held, 450) };
  }, true);
  addEventListener('pointermove', e => {
    if (!g || e.pointerId !== g.id) return; const far = Math.hypot(e.clientX - g.x, e.clientY - g.y);
    if (g.mode === 'tap' && far > 9) { clearTimeout(g.timer); g.mode = 'scroll'; } if (g.mode === 'held' && far > 9) g.mode = 'take';
    if (g.mode === 'take') take(g, e.clientX, e.clientY); else if (g.mode === 'scroll') { const d = g.last - e.clientY, dt = Math.max(4, e.timeStamp - g.when); g.speed = g.speed * .6 + d / dt * .4; g.last = e.clientY; g.when = e.timeStamp; scroll(g, d); }
  }, true);
  const end = e => {
    if (!g || e.pointerId !== g.id) return; const it = g, off = e.type === 'pointercancel'; g = null; clearTimeout(it.timer);
    if (it.mode === 'tap') { if (!off && coarse.matches && !osk.real && !(osk.on && osk.up)) { if (!keyField(document.activeElement)) it.t.win.focus(); osk.toggle(true); } return; }
    if (it.mode !== 'scroll') { quiet = e.timeStamp; if (!off) e.target.dispatchEvent(new MouseEvent('contextmenu', { clientX: e.clientX, clientY: e.clientY, bubbles: true, cancelable: true })); return; }
    if (off || e.timeStamp - it.when > 60 || Math.abs(it.speed) < .25 || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let at = performance.now(); const step = n => { const dt = Math.min(40, n - at); at = n; it.speed *= .996 ** dt; if (Math.abs(it.speed) < .03 || !it.t.term.element.isConnected) return; scroll(it, it.speed * dt); fling = requestAnimationFrame(step); }; fling = requestAnimationFrame(step);
  };
  addEventListener('pointerup', end, true); addEventListener('pointercancel', end, true);
  // the browser's own long press comes while the finger is still there, or just after
  addEventListener('contextmenu', e => { if (e.isTrusted && e.target.closest && e.target.closest('.term') && (g || e.timeStamp - quiet < 600)) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
}
// two fingers make its letters larger and smaller
addEventListener('touchstart', e => {
  const view = e.touches.length === 2 && e.target.closest && e.target.closest('.term'); if (!view) return; const t = [...terms.values()].find(t => view.contains(t.term.element)), host = t && t.host;      // host: the window with its tabs, which has a size of its own
  const far = l => Math.hypot(l[0].clientX - l[1].clientX, l[0].clientY - l[1].clientY), d = far(e.touches), size = host ? host.font : cfg.font, move = ev => { if (ev.touches.length !== 2) return; ev.preventDefault(); ev.stopPropagation(); const n = clamp(Math.round(size * far(ev.touches) / d), 8, 32); if (host) { if (n !== host.font) host.zoom(n - host.font); } else if (n !== cfg.font) setFont(n); };
  const end = () => { view.removeEventListener('touchmove', move, true); removeEventListener('touchend', end, true); removeEventListener('touchcancel', end, true); }; view.addEventListener('touchmove', move, { passive: false, capture: true }); addEventListener('touchend', end, true); addEventListener('touchcancel', end, true);
}, { passive: true, capture: true });

// ------------------------------------------------------------- keyboards that name no keys
// Those on a screen put words together in the field and change them as they like, with corrections and gestures; the key events say only that something
// happened.  So the field is compared with what it held before: what is gone is taken back with Backspace, what is new is typed.  xterm.js and the
// handlers in guest.js do not see these events.  Chinese and Japanese go on their way when the word is chosen.
const typing = {
  now: coarse.matches, held: '', making: false, PAD: '        ',        // something in front, or there would be nothing for Backspace to delete
  fill(f) { this.making = false; if (this.now) { f.value = this.held = this.PAD; f.setSelectionRange(f.value.length, f.value.length); } },
  changed(f, data) {
    if (this.making && (/^(zh|ja)/.test(navigator.language) || /[\u3040-\u30ff\u3100-\u312f\u3400-\u9fff]/.test(data || ''))) return;
    const a = [...this.held], b = [...f.value]; let i = 0; while (i < a.length && a[i] === b[i]) i++;
    for (let n = i; n < a.length; n++) { osk.key('Backspace', true); osk.key('Backspace', false); }
    this.held = f.value; const s = b.slice(i).join(''); if (s) osk.write(s);
    if (!this.making && (!f.value.startsWith(this.PAD) || f.value.length > 200 || /\n/.test(s))) this.fill(f);
  },
};
addEventListener('keydown', e => {
  if (!e.isTrusted || !keyField(e.target)) return;
  if (e.code) { if (typing.now) { typing.now = false; e.target.value = e.target === sink ? ' ' : ''; } if (!osk.real && !osk.up) { osk.real = true; if (osk.on) { osk.on = false; osk.draw(); } } return; }
  if (!coarse.matches) return; if (!typing.now) { typing.now = true; typing.fill(e.target); }
  e.stopImmediatePropagation();
  if (e.key in CODES) { e.preventDefault(); osk.key(e.key, true); osk.key(e.key, false); if (!typing.making) typing.fill(e.target); }
  else if (e.key.length === 1 && (e.ctrlKey || e.altKey)) { e.preventDefault(); const m = [e.ctrlKey && 'ControlLeft', e.altKey && 'AltLeft'].filter(Boolean); for (const x of m) { osk.mods.set(x, 1); if (!keysTo().term) dusk.press(KEYS[x], 1); } osk.write(e.key); }
}, true);
for (const t of ['keyup', 'keypress']) addEventListener(t, e => { if (e.isTrusted && !e.code && typing.now && keyField(e.target)) e.stopImmediatePropagation(); }, true);
for (const t of ['compositionstart', 'compositionupdate', 'compositionend', 'beforeinput', 'input']) addEventListener(t, e => {
  if (!typing.now || !keyField(e.target)) return; e.stopImmediatePropagation();
  if (t === 'compositionstart') typing.making = true; else if (t === 'compositionend') { typing.making = false; typing.changed(e.target); } else if (t === 'input') typing.changed(e.target, e.data);
}, true);
