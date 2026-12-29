// Windows of programs in the machine.  The other half is distro/src/dusk.c, which describes the messages.
const KEYS = { Escape: 1, Digit1: 2, Digit2: 3, Digit3: 4, Digit4: 5, Digit5: 6, Digit6: 7, Digit7: 8, Digit8: 9, Digit9: 10, Digit0: 11, Minus: 12, Equal: 13, Backspace: 14, Tab: 15, KeyQ: 16, KeyW: 17, KeyE: 18, KeyR: 19, KeyT: 20, KeyY: 21, KeyU: 22, KeyI: 23, KeyO: 24, KeyP: 25, BracketLeft: 26, BracketRight: 27, Enter: 28, ControlLeft: 29, KeyA: 30, KeyS: 31, KeyD: 32, KeyF: 33, KeyG: 34, KeyH: 35, KeyJ: 36, KeyK: 37, KeyL: 38, Semicolon: 39, Quote: 40, Backquote: 41, ShiftLeft: 42, Backslash: 43, KeyZ: 44, KeyX: 45, KeyC: 46, KeyV: 47, KeyB: 48, KeyN: 49, KeyM: 50, Comma: 51, Period: 52, Slash: 53, ShiftRight: 54, NumpadMultiply: 55, AltLeft: 56, Space: 57, CapsLock: 58, F1: 59, F2: 60, F3: 61, F4: 62, F5: 63, F6: 64, F7: 65, F8: 66, F9: 67, F10: 68, NumLock: 69, ScrollLock: 70, Numpad7: 71, Numpad8: 72, Numpad9: 73, NumpadSubtract: 74, Numpad4: 75, Numpad5: 76, Numpad6: 77, NumpadAdd: 78, Numpad1: 79, Numpad2: 80, Numpad3: 81, Numpad0: 82, NumpadDecimal: 83, IntlBackslash: 86, F11: 87, F12: 88, IntlRo: 89, Convert: 92, KanaMode: 93, NonConvert: 94, NumpadEnter: 96, ControlRight: 97, NumpadDivide: 98, AltRight: 100, Home: 102, ArrowUp: 103, PageUp: 104, ArrowLeft: 105, ArrowRight: 106, End: 107, ArrowDown: 108, PageDown: 109, Insert: 110, Delete: 111, Pause: 119, IntlYen: 124, MetaLeft: 125, MetaRight: 126, ContextMenu: 127, F13: 183, F14: 184, F15: 185, F16: 186, F17: 187, F18: 188 };
const BUTTONS = [0x110, 0x112, 0x111, 0x113, 0x114];
const MAC = /Mac|iPhone|iPad/.test(navigator.platform);

// the canvas of a surface; the machine's worker draws on it
const newPic = id => { const c = el('canvas', { width: 1, height: 1 }); dusk.pics.set(id, c); const off = c.transferControlToOffscreen(); post({ t: 'pic', id, canvas: off }, [off]); return c; };
const dusk = {
  up: false, softLock: false, views: new Map(), pics: new Map(), focused: 0, asked: 0, drag: null, last: null,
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
areaChanged.push(() => { for (const v of dusk.views.values()) { const w = v.win; if (w && w.state === 'normal' && !w.resizable && v.size && w.x !== null) { const k = scaleOf(v), [gw, gh] = v.size.map(n => Math.round(n * k)); if (w.w !== gw || w.h !== gh) { w.was = null; w.w = gw; w.h = gh; w.apply(); w.fitIn(); } } } clearTimeout(dusk.areaTimer); dusk.areaTimer = setTimeout(() => dusk.screen(), 120); });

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
        v.win = new Win({ title: p.title || nameOf(p.app) || 'Window', icon: iconOf(p.app), w: Math.max(p.w, 1), h: Math.max(p.h, 1), min, max, bare: !!(p.csd || p.bare), csd: !!p.csd, quiet: !!p.quiet, resizable: !fixed, parent, content: v.el, class: 'guestwin', hidden: true, app: p.app, above: !!p.above, ...at,
          onfocus: () => { dusk.focus(p.id); sink.setAttribute('aria-label', `${v.win.title}: keyboard`); sink.focus({ preventScroll: true }); }, onblur: () => { dusk.focus(0); }, onshow: on => dusk.say(`v ${p.id} ${+on}`), onplace: () => place(v),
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
        w.csd = !!p.csd;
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
    const w = v.win; v.size = [gw, gh]; v.waiting = 0; const k = scaleOf(v), sw = Math.round(gw * k), sh = Math.round(gh * k);
    if (w.state === 'normal' && gw && gh && (w.w !== sw || w.h !== sh)) {
      const d = v.goal ? v.goal.d : '';     // the edge that is not being pulled stays where it is
      if (d.includes('w')) w.x += w.w - sw; if (d.includes('n')) w.y += w.h - sh;
      w.w = sw; w.h = sh; v.sent = null; if (k < 1) w.x = Math.round((area().w - sw) / 2); w.apply(); if (coarse.matches && !v.sizing) w.fitIn();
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
      for (const x of dusk.views.values()) { x.el.letGo(); if (x.el.hasPointerCapture(e.pointerId)) x.el.releasePointerCapture(e.pointerId); }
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
    if (id && dusk.last) for (const x of dusk.views.values()) if (x.el.letGo(), x.el.hasPointerCapture(dusk.last.pointerId)) x.el.releasePointerCapture(dusk.last.pointerId);
    moveDrag();
  },
  y(s) {
    const v = dusk.views.get(+s); dusk.lock = null;
    if (dusk.softLock) { dusk.softLock = false; dusk.say('Y0'); }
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

// Programs have a smallest size.  Where that does not fit on the screen, they are shown smaller: on phones, and on tablets that are held upright
function scaleOf(v) {
  const w = v.win, a = area(), full = w.state !== 'normal', on = `${w.state} ${full ? [w.w, w.h] : [a.w, a.h]}`; if (v.scaledFor !== on) { v.scaledFor = on; v.k = 1; }
  if (v.size && (coarse.matches || small())) {
    const m = full ? [w.w, w.h] : [a.w, a.h - w.frame], k = Math.max(.35, Math.min(1, m[0] / v.size[0], Math.max(.55, m[1] / v.size[1]))); if (k < (v.k || 1) * .985) v.k = k;
  }
  const k = v.k || 1; if ((v.shown || 1) !== k) {
    v.shown = k; v.el.style.cssText = k < 1 ? `inset:0 auto auto 0;width:${100 / k}%;height:${100 / k}%;transform:scale(${k});transform-origin:0 0` : ''; const p = pops(w); p.style.transform = k < 1 ? `scale(${k})` : ''; p.style.transformOrigin = '0 0'; if (k < 1 && full) place(v);
  }
  return k;
}
function place(v) {                    // tell the program where it is, not too often
  const f = () => {
    v.placing = 0; v.placed = Date.now();
    if (!dusk.views.has(v.id)) return;
    const w = v.win, flags = (w.state === 'max') | (w.state === 'full') << 1 | !!v.sizing << 2 | (w.state === 'left' || w.state === 'right') << 3, k = scaleOf(v), [gw, gh] = v.sizing || (v.goal && w.state === 'normal') ? [v.goal ? v.goal.w : w.w, v.goal ? v.goal.h : w.h] : k < 1 ? w.state === 'normal' ? v.size : [Math.floor(w.w / k), Math.floor(w.h / k)] : [w.w, w.h];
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
// Fingers: a tap is a click, one that stays a click with the right button, or, when it then moves, a drag.  One that moves at once scrolls, and so do two;
// two that spread zoom (Ctrl and the wheel, which most programs know), two that tap are the right button.  -> true: the event is dealt with
function fingers(g, id, at, press) {
  const on = new Map(); let mode = '', timer = 0, start = null, last = null, fling = 0, speed = [0, 0], when = 0;
  const middle = () => { const l = [...on.values()]; return { x: l.reduce((n, p) => n + p.x, 0) / l.length, y: l.reduce((n, p) => n + p.y, 0) / l.length, d: l.length > 1 ? Math.hypot(l[0].x - l[1].x, l[0].y - l[1].y) : 0 }; };
  const scroll = (dx, dy) => { const k = g.getBoundingClientRect().width / g.offsetWidth || 1; dusk.say(`a ${(-dy / k).toFixed(1)} ${(-dx / k).toFixed(1)} 0 0`); };
  const wheel = n => { dusk.say(`k ${KEYS.ControlLeft} 1`); dusk.say(`a ${15 * n} 0 ${120 * n} 0`); dusk.say(`k ${KEYS.ControlLeft} 0`); };
  const click = b => { press(BUTTONS[b], 1); press(BUTTONS[b], 0); }, title = e => { const v = dusk.views.get(id), r = g.getBoundingClientRect(); return v && v.win && v.win.csd && v.win.state === 'normal' && e.clientY - r.top < 46; };
  const glide = () => { let t = performance.now(); const step = n => { const dt = Math.min(40, n - t); t = n; const f = .996 ** dt; speed = speed.map(v => v * f); if (Math.hypot(...speed) < .03 || !g.isConnected) { fling = 0; return; } scroll(speed[0] * dt, speed[1] * dt); fling = requestAnimationFrame(step); }; fling = requestAnimationFrame(step); };
  g.letGo = () => { on.clear(); clearTimeout(timer); mode = ''; };      // the page itself follows the finger from here on
  return e => {
    if (e.type === 'pointerdown') {
      cancelAnimationFrame(fling); fling = 0; on.set(e.pointerId, { x: e.clientX, y: e.clientY }); clearTimeout(timer); last = middle();
      if (on.size === 1) {
        mode = 'tap'; start = last; when = e.timeStamp; speed = [0, 0]; if (dusk.lock === g && !dusk.softLock) { dusk.softLock = true; dusk.say('Y1'); } if (!dusk.softLock) dusk.say(at(e));      // no browser gives a finger the pointer lock
        timer = setTimeout(() => { mode = 'held'; if (navigator.vibrate) navigator.vibrate(15); if (dusk.softLock) press(BUTTONS[0], 1); }, 480);
      } else if (on.size === 2 && (mode === 'tap' || mode === 'scroll')) { mode = 'two'; start = last; when = e.timeStamp; } else if (mode === 'two') mode = 'over';
      return;
    }
    const p = on.get(e.pointerId); if (!p) { if (dusk.drag && e.type === 'pointermove') { dusk.say(at(e)); moveDrag(); } return; }
    if (e.type === 'pointermove') {
      p.x = e.clientX; p.y = e.clientY; const m = middle(), far = Math.hypot(m.x - start.x, m.y - start.y);
      if (dusk.softLock && on.size === 1) { dusk.say(`R ${((m.x - last.x) * 1.5).toFixed(1)} ${((m.y - last.y) * 1.5).toFixed(1)}`); last = m; if (mode === 'tap' && far > 9) { clearTimeout(timer); mode = 'look'; } return; }
      if (mode === 'tap' && far > 9) { clearTimeout(timer); if (title(e)) { mode = 'drag'; press(BUTTONS[0], 1); } else mode = 'scroll'; }
      if (mode === 'held' && far > 9) { mode = 'drag'; press(BUTTONS[0], 1); }
      if (mode === 'two') { if (start.d && Math.abs(m.d / start.d - 1) > .14) mode = 'pinch'; else if (far > 9) mode = 'scroll'; }
      if (mode === 'scroll') { const dt = Math.max(4, e.timeStamp - (last.t || e.timeStamp - 16)), dx = m.x - last.x, dy = m.y - last.y; if (dx || dy) { scroll(dx, dy); speed = [speed[0] * .6 + dx / dt * .4, speed[1] * .6 + dy / dt * .4]; } m.t = e.timeStamp; last = m; }
      else if (mode === 'pinch') { while (m.d > start.d * 1.16) { start.d *= 1.16; wheel(-1); } while (m.d < start.d / 1.16) { start.d /= 1.16; wheel(1); } }
      else if (mode === 'drag') { dusk.say(at(e)); if (dusk.drag) moveDrag(); }
      return;
    }
    // a finger is lifted, or the browser takes it away
    on.delete(e.pointerId); clearTimeout(timer); const off = e.type === 'pointercancel';
    if (mode === 'drag') { press(BUTTONS[0], 0); mode = 'over'; } else if (dusk.softLock) { if (mode === 'held') press(BUTTONS[0], 0); else if (mode === 'tap' && !off) click(0); mode = 'over'; }
    else if (!off && mode === 'tap') { click(0); mode = 'over'; } else if (!off && mode === 'held') { click(2); mode = 'over'; } else if (!off && mode === 'two' && e.timeStamp - when < 350) { click(2); mode = 'over'; }
    else if (mode === 'scroll' && !on.size && !off && last && e.timeStamp - (last.t || 0) < 60 && Math.hypot(...speed) > .25 && !matchMedia('(prefers-reduced-motion: reduce)').matches) glide();
    if (on.size) last = middle(); else mode = '';
  };
}
function guestEl(id) {
  const g = el('div', { class: 'guest' });
  const at = e => { const r = g.getBoundingClientRect(), k = r.width / g.offsetWidth || 1; return `m ${id} ${((e.clientX - r.left) / k).toFixed(1)} ${((e.clientY - r.top) / k).toFixed(1)}`; };
  const locked = () => document.pointerLockElement === g;
  const press = (b, on) => dusk.say(`b ${b} ${on}`), touch = fingers(g, id, at, press);
  g.addEventListener('pointermove', e => {
    if (e.target.closest('.guest') !== g) return;
    dusk.last = e; if (e.pointerType === 'touch') return touch(e);
    if (locked()) { if (e.movementX || e.movementY) dusk.say(`R ${e.movementX} ${e.movementY}`); return; }
    dusk.say(at(e)); if (dusk.drag) moveDrag();
  });
  g.addEventListener('pointerdown', e => {
    if (e.target.closest('.guest') !== g) return;
    dusk.last = e; e.preventDefault(); sink.focus({ preventScroll: true });
    if (e.pointerType === 'touch') { g.setPointerCapture(e.pointerId); return touch(e); }
    if (dusk.lock === g && !locked()) g.requestPointerLock();
    else if (!locked()) g.setPointerCapture(e.pointerId);
    if (!locked()) dusk.say(at(e));
    press(BUTTONS[e.button] || BUTTONS[0], 1);
  });
  const up = e => {
    if (e.target.closest('.guest') !== g) return;
    dusk.last = e; if (e.pointerType === 'touch') return touch(e);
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
  const press = (c, v) => { if (v) down.add(c); else down.delete(c); dusk.ctrl = down.has(29) || down.has(97); if (onScreen()) post({ t: 'input', dev: 0, ev: [[1, c, v]] }); else dusk.say(`k ${c} ${v}`); };
  const onScreen = () => screenWin && Win.active === screenWin;      // a keyboard on the screen writes there by way of this field, too
  const pasted = text => { clearTimeout(pasting.t); const p = pasting; pasting = null; if (text !== null && text !== dusk.text) sendClip(text); p.keys(); };
  dusk.press = press;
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
    if ((dusk.layout === 'us' || onScreen()) && [...s].every(c => PLAIN[c])) for (const c of s) { const [k, shift] = PLAIN[c]; if (shift) press(42, 1); press(k, 1); press(k, 0); if (shift) press(42, 0); }
    else for (let i = 0, a = [...s]; i < a.length; i += 150) dusk.say('T' + a.slice(i, i + 150).join(''));
  };
  // the key with this letter, for Ctrl and Alt together with a keyboard on the screen, which says only the letter
  dusk.stroke = ch => {
    const l = (dusk.layout || 'us').slice(0, 2), c = ch.toLowerCase(), swap = ['de', 'ch', 'at', 'hu', 'cz', 'sk', 'hr', 'si'].includes(l) ? 'yzzy' : ['fr', 'be'].includes(l) ? 'aqqazwwz' : '', i = [...swap].findIndex((x, i) => !(i % 2) && x === c), p = PLAIN[i >= 0 ? swap[i + 1] : ch] || PLAIN[c];
    if (!p) return false; if (p[1]) press(42, 1); press(p[0], 1); press(p[0], 0); if (p[1]) press(42, 0); return true;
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
