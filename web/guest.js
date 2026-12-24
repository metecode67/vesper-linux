// Windows of programs in the machine.  The other half is distro/src/dusk.c, which describes the messages.
const KEYS = { Escape: 1, Digit1: 2, Digit2: 3, Digit3: 4, Digit4: 5, Digit5: 6, Digit6: 7, Digit7: 8, Digit8: 9, Digit9: 10, Digit0: 11, Minus: 12, Equal: 13, Backspace: 14, Tab: 15, KeyQ: 16, KeyW: 17, KeyE: 18, KeyR: 19, KeyT: 20, KeyY: 21, KeyU: 22, KeyI: 23, KeyO: 24, KeyP: 25, BracketLeft: 26, BracketRight: 27, Enter: 28, ControlLeft: 29, KeyA: 30, KeyS: 31, KeyD: 32, KeyF: 33, KeyG: 34, KeyH: 35, KeyJ: 36, KeyK: 37, KeyL: 38, Semicolon: 39, Quote: 40, Backquote: 41, ShiftLeft: 42, Backslash: 43, KeyZ: 44, KeyX: 45, KeyC: 46, KeyV: 47, KeyB: 48, KeyN: 49, KeyM: 50, Comma: 51, Period: 52, Slash: 53, ShiftRight: 54, NumpadMultiply: 55, AltLeft: 56, Space: 57, CapsLock: 58, F1: 59, F2: 60, F3: 61, F4: 62, F5: 63, F6: 64, F7: 65, F8: 66, F9: 67, F10: 68, NumLock: 69, ScrollLock: 70, Numpad7: 71, Numpad8: 72, Numpad9: 73, NumpadSubtract: 74, Numpad4: 75, Numpad5: 76, Numpad6: 77, NumpadAdd: 78, Numpad1: 79, Numpad2: 80, Numpad3: 81, Numpad0: 82, NumpadDecimal: 83, IntlBackslash: 86, F11: 87, F12: 88, IntlRo: 89, Convert: 92, KanaMode: 93, NonConvert: 94, NumpadEnter: 96, ControlRight: 97, NumpadDivide: 98, AltRight: 100, Home: 102, ArrowUp: 103, PageUp: 104, ArrowLeft: 105, ArrowRight: 106, End: 107, ArrowDown: 108, PageDown: 109, Insert: 110, Delete: 111, Pause: 119, IntlYen: 124, MetaLeft: 125, MetaRight: 126, ContextMenu: 127, F13: 183, F14: 184, F15: 185, F16: 186, F17: 187, F18: 188 };
const BUTTONS = [0x110, 0x112, 0x111, 0x113, 0x114];
const MAC = /Mac|iPhone|iPad/.test(navigator.platform);

// the canvas of a surface; the machine's worker draws on it
const newPic = id => { const c = el('canvas', { width: 1, height: 1 }); dusk.pics.set(id, c); const off = c.transferControlToOffscreen(); post({ t: 'pic', id, canvas: off }, [off]); return c; };
const dusk = {
  up: false, views: new Map(), pics: new Map(), focused: 0, asked: 0, drag: null, last: null,
  say(s) { if (this.up) { const b = enc.encode(s); post({ t: 'ctl', ch: 1, b }, [b.buffer]); } },
  // ---- the size of the desktop, the keyboard
  async screen() {
    if (!this.up) return;
    const a = area(), [l, v = ''] = (cfg.keys === 'auto' ? await guessLayout() : cfg.keys).split(':');
    this.layout = l + v; this.scale = cfg.sharp && devicePixelRatio > 1.25 ? 2 : 1;
    this.say(`o ${a.w} ${a.h} ${this.scale} ${l} ${v}`);
  },
  focus(id) {                          // the last one that is asked for in one go counts
    this.want = id;
    if (!this.soon) { this.soon = true; queueMicrotask(() => { this.soon = false; if (this.want !== this.focused) { this.focused = this.want; this.say('f' + this.want); } }); }
  },
  reset() {
    this.up = false; this.drag = null; this.focused = 0;
    for (const v of [...this.views.values()]) this.gone(v);
    this.views.clear(); this.pics.clear();
  },
  gone(v) { this.views.delete(v.id); if (v.win) v.win.destroy(); else v.el.remove(); if (this.drag && this.drag.icon === v.id) this.drag.icon = 0; },
};
areaChanged.push(() => { clearTimeout(dusk.areaTimer); dusk.areaTimer = setTimeout(() => dusk.screen(), 120); });

const fromDusk = {
  r() { dusk.reset(); dusk.up = true; dusk.screen(); },
  w(s) {
    const p = JSON.parse(s); let v = dusk.views.get(p.id);
    const fresh = !v, was = v && v.p;
    if (fresh) { v = { id: p.id, el: guestEl(p.id) }; dusk.views.set(p.id, v); }
    v.p = p; v.el.classList.toggle('csd', !!p.csd);
    if (p.kind === 'window') {
      const min = [Math.max(p.min ? p.min[0] : 0, 40), Math.max(p.min ? p.min[1] : 0, 24)], max = p.max || [0, 0], fixed = !!(p.max && p.min && p.max[0] && p.max[0] <= p.min[0] && p.max[1] <= p.min[1]);
      const parent = p.parent && (dusk.views.get(p.parent) || {}).win;
      if (fresh) {
        const at = p.placed && (p.x || p.y) ? { x: p.x, y: p.y } : {};
        v.win = new Win({ title: p.title || nameOf(p.app) || 'Window', icon: iconOf(p.app), w: Math.max(p.w, 1), h: Math.max(p.h, 1), min, max, bare: !!(p.csd || p.bare), quiet: !!p.quiet, resizable: !fixed, parent, content: v.el, class: 'guestwin', hidden: true, app: p.app, above: !!p.above, ...at,
          onfocus: () => { dusk.focus(p.id); sink.focus({ preventScroll: true }); }, onblur: () => { dusk.focus(0); }, onshow: on => dusk.say(`v ${p.id} ${+on}`), onplace: () => place(v),
          sizeTo: (n, d) => { v.goal = { ...n, d }; ghost(v); size(v); }, onsizing: (on, d) => { v.sizing = on; if (!on) { $('#ghost') && $('#ghost').remove(); v.waiting = 0; size(v); } },
          onclose: () => { if (v.closing && Date.now() - v.closing > 2500) forceQuit(v); else { v.closing = v.closing || Date.now(); dusk.say('x' + p.id); } return false; },
          more: () => [{ label: 'Force quit', danger: true, run: () => forceQuit(v) }] });
        v.win.id = p.id; v.win.show(); launched(p.app);
        if (p.fullscreen) v.win.fullscreen(true); else if (p.maximized) v.win.maximize(true);
        if (p.minimized) v.win.minimize(true);
      } else {
        const w = v.win; w.min = min; w.max = max;
        if (was.title !== p.title) w.setTitle(p.title || nameOf(p.app) || 'Window');
        if (was.app !== p.app && !v.pic) { w.app = p.app; w.setIcon(iconOf(p.app)); }
        if (w.resizable === fixed) w.setResizable(!fixed);
        if (w.bare !== !!(p.csd || p.bare)) { w.setBare(!!(p.csd || p.bare)); if (w.state !== 'normal') w.fill(); else { w.keepIn(); w.apply(); } }
        if (parent && w.parent !== parent) w.parent = parent;
        if (was.maximized !== p.maximized && !!p.maximized !== (w.state === 'max')) w.maximize(!!p.maximized);
        if (was.fullscreen !== p.fullscreen && !!p.fullscreen !== (w.state === 'full')) w.fullscreen(!!p.fullscreen);
      }
    } else if (p.kind === 'popup') {
      const o = dusk.views.get(p.parent), host = o ? (o.win ? pops(o.win) : o.el) : $('#free');
      v.el.style.left = p.x + 'px'; v.el.style.top = p.y + 'px';
      if (v.el.parentNode !== host) host.append(v.el);
    } else { v.el.style.left = p.x + 'px'; v.el.style.top = p.y + 'px'; if (fresh) $('#free').append(v.el); if (p.kind === 'drag') { v.el.classList.add('drag'); moveDrag(); } }
  },
  t(s) {
    const [first, ...list] = s.split('|'), [id, gx, gy, gw, gh] = first.split(' ').map(Number), v = dusk.views.get(id);
    if (!v) return; v.tree = s;
    const old = new Set(v.el.querySelectorAll(':scope > canvas'));
    list.forEach((l, i) => {
      const [sid, x, y, w, h, bw, bh, ...src] = l.split(' ').map(Number); let c = dusk.pics.get(sid);
      if (!c) c = newPic(sid);
      const st = c.style; st.left = x - gx + 'px'; st.top = y - gy + 'px'; st.zIndex = i;
      // left alone, a canvas changes its size together with its picture
      if (src.length || w !== bw || h !== bh) { st.width = w + 'px'; st.height = h + 'px'; } else st.width = st.height = '';
      st.objectViewBox = src.length ? `xywh(${src.map(n => n + 'px').join(' ')})` : ''; st.objectFit = src.length ? 'fill' : '';
      if (c.parentNode !== v.el) v.el.append(c);
      old.delete(c);
    });
    for (const c of old) c.remove();
    if (!v.win) { v.el.style.width = gw + 'px'; v.el.style.height = gh + 'px'; v.gw = gw; return; }
    const w = v.win; v.size = [gw, gh]; v.waiting = 0;
    if (w.state === 'normal' && gw && gh && (w.w !== gw || w.h !== gh)) {
      const d = v.goal ? v.goal.d : '';     // the edge that is not being pulled stays where it is
      if (d.includes('w')) w.x += w.w - gw; if (d.includes('n')) w.y += w.h - gh;
      w.w = gw; w.h = gh; v.sent = null; w.apply();
    }
    if (v.goal) { if (v.sizing) size(v); else if (Math.abs(v.goal.w - gw) < 40 && Math.abs(v.goal.h - gh) < 40) v.goal = null; }
  },
  u(s) { const v = dusk.views.get(+s); if (v) dusk.gone(v); },
  q(s) {
    const q = JSON.parse(s), v = dusk.views.get(q.id), w = v && v.win; if (!v) return;
    if (!w) { if (q.want === 'place') { v.el.style.left = q.x + 'px'; v.el.style.top = q.y + 'px'; } return; }
    const e = dusk.last, held = e && e.buttons;
    if (q.want === 'move' || q.want === 'resize') {
      if (!held) return;
      for (const x of dusk.views.values()) if (x.el.hasPointerCapture(e.pointerId)) x.el.releasePointerCapture(e.pointerId);
      const fake = { pointerId: e.pointerId, clientX: e.clientX, clientY: e.clientY, button: 0 }, d = q.edges;
      addEventListener('pointerup', () => dusk.say(`b ${BUTTONS[0]} 0`), { once: true, capture: true });
      if (q.want === 'move') w.dragMove(fake, true); else w.dragSize(fake, (d & 1 ? 'n' : d & 2 ? 's' : '') + (d & 4 ? 'w' : d & 8 ? 'e' : ''));
    } else if (q.want === 'maximize') w.maximize(!!q.on); else if (q.want === 'fullscreen') w.fullscreen(!!q.on);
    else if (q.want === 'minimize') w.minimize(!!q.on); else if (q.want === 'activate') w.focus();
    else if (q.want === 'attention') { if (Win.active !== w) w.task.classList.add('news'); } else if (q.want === 'menu') w.menu(e.clientX, e.clientY);
    else if (q.want === 'place' && w.state === 'normal') { w.x = q.x; w.y = q.y; w.keepIn(); w.apply(); }
  },
  c(s) { space.style.setProperty('--gc', s === 'none' ? 'none' : /^[a-z-]+$/.test(s) ? s : 'default'); },
  C(b) {
    const nl = b.indexOf(10), [hx, hy, w, h] = dec.decode(b.subarray(0, nl)).split(' ').map(Number);
    space.style.setProperty('--gc', `url(${picture(b.subarray(nl + 1), w, h)}) ${clamp(hx, 0, w - 1)} ${clamp(hy, 0, h - 1)}, default`);
  },
  i(b) { const nl = b.indexOf(10), [id, w, h] = dec.decode(b.subarray(0, nl)).split(' ').map(Number), v = dusk.views.get(id); if (v && v.win) { v.icon = b.slice(); v.pic = true; v.win.setIcon(`<img alt="" src="${picture(b.subarray(nl + 1), w, h)}">`); } },
  s(b) { (dusk.copy = dusk.copy || []).push(b.slice()); },
  S(b) { const t = dec.decode(cat(...(dusk.copy || []), b)); dusk.copy = null; if (t !== dusk.text) { dusk.text = t; copied(t, true); } },
  g(s) {
    const id = +s; dusk.drag = id ? { icon: id } : null; app.classList.toggle('dragging', !!id);
    if (id && dusk.last) for (const x of dusk.views.values()) if (x.el.hasPointerCapture(dusk.last.pointerId)) x.el.releasePointerCapture(dusk.last.pointerId);
    moveDrag();
  },
  y(s) {
    const v = dusk.views.get(+s); dusk.lock = null;
    if (!v) { if (document.pointerLockElement) document.exitPointerLock(); return; }
    dusk.lock = v.el; const p = v.el.requestPointerLock({ unadjustedMovement: true }); if (p) p.catch(() => { const q = v.el.requestPointerLock(); if (q) q.catch(() => {}); });
  },
};
const cat = (...a) => { const r = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of a) { r.set(x, o); o += x.length; } return r; };
const BINARY = 'CisS';
const duskMessage = b => { const op = String.fromCharCode(b[0]), f = fromDusk[op]; if (op === 'c' || op === 'C') dusk.cursor = b.slice(); if (f) f(BINARY.includes(op) ? b.subarray(1) : dec.decode(b.subarray(1))); };
const picture = (d, w, h) => { const c = el('canvas', { width: w, height: h }); c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(d), w, h), 0, 0); return c.toDataURL(); };
const pops = w => { let p = $('.pops', w.root); if (!p) w.root.append(p = el('div', { class: 'pops' })); return p; };
const forceQuit = async v => { const r = await ask({ title: 'Force quit', text: `End “${v.p.title || v.p.app || 'this program'}” now? What it has not saved is lost.`, buttons: ['Cancel', 'Force quit'], danger: true, parent: v.win }); if (r) dusk.say('X' + v.id); else v.closing = 0; };

function place(v) {                    // tell the program where it is, not too often
  const f = () => {
    v.placing = 0; v.placed = Date.now();
    if (!dusk.views.has(v.id)) return;
    const w = v.win, flags = (w.state === 'max') | (w.state === 'full') << 1 | !!v.sizing << 2 | (w.state === 'left' || w.state === 'right') << 3, [gw, gh] = v.sizing || (v.goal && w.state === 'normal') ? [v.goal ? v.goal.w : w.w, v.goal ? v.goal.h : w.h] : [w.w, w.h];
    const s = `c ${v.id} ${Math.round(w.x)} ${Math.round(w.y)} ${gw} ${gh} ${flags}`;
    if (s !== v.sent) { v.sent = s; dusk.say(s); }
  };
  if (!v.placing) { const d = v.win.root.classList.contains('moving') ? 100 - (Date.now() - (v.placed || 0)) : 0; if (d > 0) v.placing = setTimeout(f, d); else { v.placing = 1; queueMicrotask(f); } }
}
function size(v) {                     // the next size goes out when the last one was drawn, or after a while
  if (!v.goal) return;
  if (v.waiting && Date.now() - v.waiting < 250) { clearTimeout(v.later); v.later = setTimeout(() => size(v), 260); return; }
  if (v.size && v.size[0] === v.goal.w && v.size[1] === v.goal.h && v.sizing) return;
  v.waiting = Date.now(); place(v);
}
function ghost(v) {
  let g = $('#ghost'); if (!g) space.append(g = el('div', { id: 'ghost' }));
  const f = v.win.frame, n = v.goal; g.style.cssText = `left:${n.x}px;top:${n.y - f}px;width:${n.w}px;height:${n.h + f}px`;
}

// ------------------------------------------------------------- pointer
function moveDrag() { const d = dusk.drag, v = d && dusk.views.get(d.icon), e = dusk.last; if (v && e) { const r = space.getBoundingClientRect(); v.el.style.left = e.clientX - r.left + 'px'; v.el.style.top = e.clientY - r.top + 'px'; } }
function guestEl(id) {
  const g = el('div', { class: 'guest' }); let touch = null;
  const at = e => { const r = g.getBoundingClientRect(); return `m ${id} ${(e.clientX - r.left).toFixed(1)} ${(e.clientY - r.top).toFixed(1)}`; };
  const locked = () => document.pointerLockElement === g;
  const press = (b, on) => dusk.say(`b ${b} ${on}`);
  g.addEventListener('pointermove', e => {
    if (e.target.closest('.guest') !== g) return;
    dusk.last = e;
    if (locked()) { if (e.movementX || e.movementY) dusk.say(`R ${e.movementX} ${e.movementY}`); return; }
    if (touch) {
      const dx = e.clientX - touch.x, dy = e.clientY - touch.y;
      if (touch.mode === 'tap' && Math.hypot(dx, dy) > 9) { clearTimeout(touch.timer); touch.mode = 'scroll'; }
      if (touch.mode === 'scroll') { dusk.say(`a ${(touch.y - e.clientY).toFixed(1)} ${(touch.x - e.clientX).toFixed(1)} 0 0`); touch.x = e.clientX; touch.y = e.clientY; }
      if (touch.mode === 'held' && Math.hypot(dx, dy) > 9) { touch.mode = 'drag'; press(BUTTONS[0], 1); }
      if (touch.mode === 'drag') dusk.say(at(e));
      return;
    }
    dusk.say(at(e)); if (dusk.drag) moveDrag();
  });
  g.addEventListener('pointerdown', e => {
    if (e.target.closest('.guest') !== g) return;
    dusk.last = e; e.preventDefault(); sink.focus({ preventScroll: true });
    if (dusk.lock === g && !locked()) g.requestPointerLock();
    else if (!locked()) g.setPointerCapture(e.pointerId);
    if (e.pointerType === 'touch') { dusk.say(at(e)); touch = { x: e.clientX, y: e.clientY, mode: 'tap', timer: setTimeout(() => { touch.mode = 'held'; if (navigator.vibrate) navigator.vibrate(15); }, 480) }; return; }
    if (!locked()) dusk.say(at(e));
    press(BUTTONS[e.button] || BUTTONS[0], 1);
  });
  const up = e => {
    if (e.target.closest('.guest') !== g) return;
    dusk.last = e;
    if (touch) { clearTimeout(touch.timer); const b = touch.mode === 'tap' ? 0 : touch.mode === 'held' ? 2 : -1; if (b >= 0) { press(BUTTONS[b], 1); press(BUTTONS[b], 0); } else if (touch.mode === 'drag') press(BUTTONS[0], 0); touch = null; return; }
    if (e.type === 'pointercancel') press(BUTTONS[0], 0); else if (!dusk.drag) press(BUTTONS[e.button] || BUTTONS[0], 0);
  };
  g.addEventListener('pointerup', up); g.addEventListener('pointercancel', up);
  g.addEventListener('pointerleave', e => { if (!e.buttons && !locked()) dusk.say('l'); });
  g.addEventListener('contextmenu', e => e.preventDefault());
  g.addEventListener('wheel', e => {
    if (e.target.closest('.guest') !== g) return;
    e.preventDefault(); if (e.ctrlKey && !dusk.ctrl) return;
    const notch = d => d && (e.deltaMode || (Math.abs(d) >= 100 && Number.isInteger(d)) || (e.wheelDelta && !(e.wheelDelta % 120))) ? Math.sign(d) * Math.max(1, e.deltaMode ? 1 : Math.round(Math.abs(d) / 120)) : 0;
    const f = d => notch(d) ? 15 * notch(d) : d * .6;
    dusk.say(`a ${f(e.deltaY)} ${f(e.deltaX)} ${120 * notch(e.deltaY)} ${120 * notch(e.deltaX)}`);
  }, { passive: false });
  return g;
}
addEventListener('pointerup', e => { if (dusk.drag) { dusk.last = e; dusk.say(`b ${BUTTONS[0]} 0`); } }, true);
addEventListener('pointermove', e => { if (dusk.drag) { dusk.last = e; moveDrag(); if (!e.target.closest || !e.target.closest('.guest')) dusk.say('l'); } }, true);
addEventListener('pointerdown', e => { if (dusk.up && !(e.target.closest && e.target.closest('.guest'))) dusk.say('d'); }, true);
document.addEventListener('pointerlockchange', () => {
  const on = document.pointerLockElement; dusk.say(on ? 'Y1' : 'Y0');
  // The browser keeps the Esc with which one gets the mouse back.  The game has to know: it is what opens its menu.
  if (!on && dusk.lock) { dusk.say(`k ${KEYS.Escape} 1`); dusk.say(`k ${KEYS.Escape} 0`); }
});

// ------------------------------------------------------------- keyboard
// It all goes through one field that nobody sees: this is where browsers hand out what was pasted, or put together by an input method.
const sink = el('textarea', { id: 'keys', autocomplete: 'off', spellcheck: false, 'aria-label': 'Keyboard of the machine', tabIndex: -1 }); sink.setAttribute('autocapitalize', 'off'); sink.setAttribute('autocorrect', 'off');
document.body.append(sink); sink.value = ' ';
{
  const down = new Set(); let caps = false, num = true, ctrlAt = 0, pasting = null;
  const code = e => { const c = KEYS[e.code]; return MAC && (c === 125 || c === 126) ? 29 : c; };
  const press = (c, v) => { if (v) down.add(c); else down.delete(c); dusk.ctrl = down.has(29) || down.has(97); dusk.say(`k ${c} ${v}`); };
  const pasted = text => { clearTimeout(pasting.t); const p = pasting; pasting = null; if (text !== null && text !== dusk.text) sendClip(text); p.keys(); };
  sink.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
    const c = code(e); if (!c) return;
    const k = e.getModifierState('CapsLock'), n = MAC || e.getModifierState('NumLock');
    if (k !== caps || n !== num) { caps = k; num = n; dusk.say(`M ${+k} ${+n}`); }
    if (c === 58 || c === 69) return;
    if (c === 29) ctrlAt = e.timeStamp;
    if (c === 100 && e.ctrlKey && e.timeStamp - ctrlAt < 3) press(29, 0);        // Windows says AltGr this way
    if (e.repeat) { e.preventDefault(); if (![29, 42, 54, 56, 97, 100].includes(c)) dusk.say(`k ${c} 2`); return; }
    if (((e.ctrlKey || (MAC && e.metaKey)) && c === 47) || (e.shiftKey && c === 110)) { pasting = { keys: () => { press(c, 1); }, t: setTimeout(() => pasting && pasted(null), 250) }; return; }
    e.preventDefault();
    if (e.key.length === 1 && !e.shiftKey && !k && !e.ctrlKey && !e.altKey && !e.metaKey && dusk.layout === 'us' && PLAIN[e.key] && PLAIN[e.key][1]) return typeText(e.key);   // keyboards on a screen do not say Shift
    press(c, 1);
  });
  sink.addEventListener('keyup', e => {
    const c = code(e); if (!c || c === 58 || c === 69) return;
    e.preventDefault(); if (pasting) pasted(null);
    if (down.has(c)) press(c, 0);
    if (MAC && c === 29) for (const x of [...down]) press(x, 0);              // it does not tell about the others
  });
  sink.addEventListener('paste', e => { e.preventDefault(); const t = e.clipboardData.getData('text/plain'); if (pasting) pasted(t); else { sendClip(t); press(29, 1); press(47, 1); press(47, 0); press(29, 0); } });
  sink.addEventListener('copy', e => e.preventDefault()); sink.addEventListener('cut', e => e.preventDefault());
  const reset = () => { sink.value = ' '; sink.setSelectionRange(1, 1); };
  sink.addEventListener('beforeinput', e => { if (e.inputType === 'deleteContentBackward') { press(14, 1); press(14, 0); e.preventDefault(); } else if (e.inputType === 'insertLineBreak') { press(28, 1); press(28, 0); e.preventDefault(); } });
  sink.addEventListener('input', e => { if (e.isComposing) return; if (e.data) typeText(e.data); reset(); });
  sink.addEventListener('compositionend', e => { if (e.data) typeText(e.data); setTimeout(reset); });
  sink.addEventListener('blur', () => { if (down.size) { down.clear(); dusk.ctrl = false; dusk.say('K'); } });
  const PLAIN = {}, S = 'Shift';
  for (const [a, b] of [['`1234567890-=', '~!@#$%^&*()_+'], ['qwertyuiop[]\\', 'QWERTYUIOP{}|'], ["asdfghjkl;'", 'ASDFGHJKL:"'], ['zxcvbnm,./', 'ZXCVBNM<>?']]) [...a].forEach((ch, i) => {
    const c = { '`': 41, '-': 12, '=': 13, '[': 26, ']': 27, '\\': 43, ';': 39, "'": 40, ',': 51, '.': 52, '/': 53 }[ch] || KEYS[/\d/.test(ch) ? 'Digit' + ch : 'Key' + ch.toUpperCase()]; PLAIN[ch] = [c]; PLAIN[b[i]] = [c, S]; });
  PLAIN[' '] = [57]; PLAIN['\n'] = [28]; PLAIN['\t'] = [15];
  dusk.type = s => {
    if (dusk.layout === 'us' && [...s].every(c => PLAIN[c])) for (const c of s) { const [k, shift] = PLAIN[c]; if (shift) press(42, 1); press(k, 1); press(k, 0); if (shift) press(42, 0); }
    else for (let i = 0, a = [...s]; i < a.length; i += 150) dusk.say('T' + a.slice(i, i + 150).join(''));
  };
}
const typeText = s => dusk.type(s);
function sendClip(text) { dusk.text = text; const b = enc.encode(text); for (let i = 0; i <= b.length; i += 60000) { const last = i + 60000 >= b.length, p = new Uint8Array(1 + Math.min(60000, b.length - i)); p[0] = last ? 80 : 112; p.set(b.subarray(i, i + 60000), 1); post({ t: 'ctl', ch: 1, b: p }, [p.buffer]); } }
// something was copied in the machine
function copied(text, quiet) {
  if (guestReady && text.length < 60000) ctl('P', text);
  if (text !== dusk.text) sendClip(text);
  navigator.clipboard.writeText(text).then(() => quiet || toast('Copied to the clipboard'), () => { copied.later = text; if (!quiet) toast('Copied. The browser takes it over with the next click.'); });
}
addEventListener('pointerdown', () => { if (copied.later !== undefined) { const t = copied.later; copied.later = undefined; navigator.clipboard.writeText(t).catch(() => {}); } }, true);
// and outside, if the browser lets the page look without asking each time
addEventListener('focus', async () => { try { if (dusk.up && (await navigator.permissions.query({ name: 'clipboard-read' })).state === 'granted') { const t = await navigator.clipboard.readText(); if (t && t !== dusk.text) sendClip(t); } } catch {} });

const LAYOUTS = [['us', 'English (US)'], ['us:intl', 'English (US, international)'], ['gb', 'English (UK)'], ['de', 'German'], ['ch', 'Swiss German'], ['ch:fr', 'Swiss French'], ['at', 'Austrian'], ['fr', 'French'], ['be', 'Belgian'], ['ca', 'Canadian French'], ['nl', 'Dutch'], ['es', 'Spanish'], ['latam', 'Spanish (Latin America)'], ['pt', 'Portuguese'], ['br', 'Portuguese (Brazil)'], ['it', 'Italian'], ['tr', 'Turkish'], ['tr:f', 'Turkish (F)'], ['pl', 'Polish'], ['cz', 'Czech'], ['sk', 'Slovak'], ['hu', 'Hungarian'], ['ro', 'Romanian'], ['hr', 'Croatian'], ['si', 'Slovenian'], ['rs', 'Serbian'], ['bg', 'Bulgarian'], ['gr', 'Greek'], ['se', 'Swedish'], ['no', 'Norwegian'], ['dk', 'Danish'], ['fi', 'Finnish'], ['is', 'Icelandic'], ['ee', 'Estonian'], ['lv', 'Latvian'], ['lt', 'Lithuanian'], ['ru', 'Russian'], ['ua', 'Ukrainian'], ['il', 'Hebrew'], ['ara', 'Arabic'], ['ir', 'Persian'], ['in', 'Indian'], ['jp', 'Japanese'], ['kr', 'Korean'], ['us:dvorak', 'Dvorak'], ['us:colemak', 'Colemak'], ['de:neo', 'Neo']];
async function guessLayout() {
  let k = null; try { const m = await navigator.keyboard.getLayoutMap(); if (m.size) k = c => m.get(c) || ''; } catch {}
  const lang = navigator.language.toLowerCase(), l2 = lang.slice(0, 2);
  if (!k) return { de: lang === 'de-ch' ? 'ch' : lang === 'de-at' ? 'at' : 'de', fr: lang === 'fr-ch' ? 'ch:fr' : lang === 'fr-ca' ? 'ca' : lang === 'fr-be' ? 'be' : 'fr', es: lang === 'es-es' || lang === 'es' ? 'es' : 'latam', pt: lang === 'pt-br' ? 'br' : 'pt', it: 'it', tr: 'tr', pl: 'pl', cs: 'cz', sk: 'sk', hu: 'hu', sv: 'se', nb: 'no', nn: 'no', no: 'no', da: 'dk', fi: 'fi', is: 'is', ru: 'ru', uk: 'ua', el: 'gr', he: 'il', bg: 'bg', en: lang === 'en-gb' ? 'gb' : 'us' }[l2] || 'us';
  const q = k('KeyQ'), y = k('KeyY'), semi = k('Semicolon'), quote = k('Quote'), br = k('BracketLeft');
  if (q === 'a') return k('Equal') === '-' ? 'be' : 'fr';
  if (q === "'") return 'us:dvorak'; if (k('KeyE') === 'f' && k('KeyS') === 'r') return 'us:colemak'; if (q === 'f') return 'tr:f';
  if (q === 'й') return k('KeyS') === 'і' ? 'ua' : 'ru'; if (q === ';') return 'gr';
  if (semi === 'ö' && y === 'z') return k('Minus') === "'" ? 'ch' : 'de'; if (semi === 'é' && y === 'z') return k('Digit0') === 'ö' ? 'hu' : 'ch:fr';
  if (semi === 'ů') return 'cz'; if (semi === 'ô') return 'sk'; if (semi === 'č') return 'hr'; if (semi === 'ñ') return quote === '{' ? 'latam' : 'es'; if (semi === 'ò') return 'it'; if (semi === 'ş') return 'tr'; if (semi === 'ø') return 'no'; if (semi === 'æ') return quote === 'ø' ? 'dk' : 'is';
  if (semi === 'ç') return br === '+' ? 'pt' : 'br'; if (semi === 'ö') return l2 === 'fi' ? 'fi' : 'se';
  if (k('Backslash') === '#') return 'gb';
  return l2 === 'pl' ? 'pl' : 'us';
}
