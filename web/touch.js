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
// a tap on a terminal is for writing.  In the window of a program it can mean anything: there the keyboard comes with its button
{
  let at = null; addEventListener('pointerdown', e => { at = e.pointerType === 'touch' && e.isPrimary && e.target.closest && e.target.closest('.term') ? e : null; }, true);
  addEventListener('pointerup', e => { if (at && e.pointerId === at.pointerId && e.timeStamp - at.timeStamp < 400 && Math.hypot(e.clientX - at.clientX, e.clientY - at.clientY) < 9 && !osk.real && !(osk.on && osk.up)) { const t = [...terms.values()].find(t => t.win.root.contains(e.target)); if (t) { if (!keyField(document.activeElement)) t.win.focus(); osk.toggle(true); } } at = null; }, true);
}
// two fingers make its letters larger and smaller
addEventListener('touchstart', e => {
  const view = e.touches.length === 2 && e.target.closest && e.target.closest('.term'); if (!view) return;
  const far = l => Math.hypot(l[0].clientX - l[1].clientX, l[0].clientY - l[1].clientY), d = far(e.touches), size = cfg.font, move = ev => { if (ev.touches.length !== 2) return; ev.preventDefault(); ev.stopPropagation(); const n = clamp(Math.round(size * far(ev.touches) / d), 8, 32); if (n !== cfg.font) setFont(n); };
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
