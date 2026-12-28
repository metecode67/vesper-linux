// The desktop: windows, panel, menus, dialogs.  Knows nothing about what is in the windows.
const app = $('#app');
document.documentElement.dataset.look = cfg.theme;
app.replaceChildren(
  el('div', { id: 'space', tabIndex: -1 }, el('div', { id: 'wall', 'aria-hidden': 'true' }), el('div', { id: 'icons' }), el('div', { id: 'windows' }), el('div', { id: 'free' }), el('div', { id: 'snap', hidden: true }), el('div', { id: 'toasts', 'aria-live': 'polite' })),
  el('nav', { id: 'panel', 'aria-label': 'Panel' },
    el('button', { id: 'start', class: 'pb', title: 'Programs', 'aria-expanded': 'false', onclick: () => startMenu(), html: LOGO }), el('div', { id: 'launch' }), el('div', { id: 'pager' }),
    el('div', { id: 'tasks', role: 'toolbar', 'aria-label': 'Windows' }), el('div', { id: 'tray' })),
  el('div', { id: 'layer' }), el('div', { id: 'cover', hidden: true, role: 'dialog', 'aria-modal': 'true' }), el('div', { id: 'drop', hidden: true }, 'Drop files to put them into the machine'));
const space = $('#space');
const area = () => ({ w: space.clientWidth, h: space.clientHeight });
// A finger is the main pointer: everything that is pressed gets larger (web/touch.css).  On a small screen each window fills it.
const coarse = matchMedia('(pointer: coarse)'), small = () => space.clientWidth < 700 || coarse.matches && space.clientHeight < 440;

const toast = (msg, bad) => {
  const t = el('div', { class: 'toast' + (bad ? ' bad' : ''), role: bad ? 'alert' : 'none' });
  t.append(...[].concat(msg)); $('#toasts').append(t);
  const l = [...$('#toasts').children]; if (l.length > 4) (l.find(x => !x.classList.contains('stay')) || l[0]).remove();      // those that wait for an answer stay as long as they can
  setTimeout(() => t.classList.contains('stay') || t.remove(), bad ? 9000 : 5000);
  return t;
};
// what a program has to say, by way of distro/src/notify.c: id, program, title, text, urgency, ms, icon, key, label, ...
const notes = new Map();
function notified([id, program, title, text, urgency, ms, image, ...acts]) {
  const old = notes.get(id); if (old) { notes.delete(id); clearTimeout(old.timer); old.root.remove(); } if (title === undefined || !title && !text) return;
  const away = say => { if (!notes.delete(id)) return; clearTimeout(n.timer); n.root.remove(); if (say) ctl('N', id); }, keys = []; for (let i = 0; i + 1 < acts.length; i += 2) keys.push([acts[i], acts[i + 1]]);
  const press = k => { ctl('N', `${id} ${k}`); away(true); }, main = keys.find(k => k[0] === 'default'), pic = el('span', { class: 'spic' }), plain = s => s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/?[a-z][^>]*>/gi, '').replace(/&(lt|gt|amp|quot|apos);/g, (_, e) => ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" })[e]);
  pic.innerHTML = iconOf(program) || tile('bell', 'amber'); if (image) fs.call('icon', image.replace(/^file:\/\//, '')).then(r => { const svg = r.data[0] === 60; pic.innerHTML = `<img alt="" src="data:image/${svg ? 'svg+xml' : 'png'};base64,${base64(r.data)}">`; }, () => {});
  const n = { root: el('div', { class: 'toast note' + (urgency === '2' ? ' bad' : ''), role: urgency === '2' ? 'alert' : 'none', onclick: e => { if (!e.target.closest('button')) { if (main) press('default'); else away(true); } } }, pic, el('div', {}, el('b', {}, plain(title)), text ? el('p', {}, plain(text)) : null, keys.some(k => k[0] !== 'default') ? el('div', { class: 'btns' }, keys.filter(k => k[0] !== 'default').map(([k, l]) => el('button', { class: 'btn', onclick: () => press(k) }, l))) : null), el('button', { class: 'wb x', title: 'Close', 'aria-label': 'Close', html: icon('x'), onclick: () => away(true) })) };
  notes.set(id, n); $('#toasts').append(n.root); if (urgency !== '2' && ms !== '0') n.timer = setTimeout(() => away(true), +ms > 0 ? clamp(+ms, 1500, 60000) : 7000);
}
const slider = (label, min, max, step, value, show, set, note) => {
  const out = el('output', {}, show(value)), i = el('input', { type: 'range', min, max, step, value, 'aria-label': label, oninput: () => { out.textContent = show(+i.value); set(+i.value); fill(); } }), fill = () => i.style.setProperty('--at', `${(i.value - min) / (max - min) * 100}%`); fill();
  const l = el('label', { class: 'slide' }, el('span', {}, label), out, i, note ? el('small', {}, note) : null); l.input = i; return l;
};
// locks the sliders for memory and storage: the machine then takes what it needs
const autoSwitch = (sliders, then) => {
  const lock = () => { for (const s of sliders) { s.classList.toggle('locked', automatic()); if (s.input) s.input.disabled = automatic(); } }; lock();
  return el('label', { class: 'check auto' }, el('input', { type: 'checkbox', role: 'switch', checked: automatic(), onchange: e => { cfg.auto = e.target.checked; saveCfg(); lock(); if (then) then(); } }), el('span', {}, 'Memory and storage as needed', el('small', {}, `Starts with ${gb(STARTMB)} of memory and takes up to ${gb(AUTOMB)} when programs need it. The disk grows by itself, up to ${MAXDISK} GB if the browser allows it.`)));
};
const cover = (title, text, actions, pre) => {
  const c = $('#cover'), was = !c.hidden;
  c.hidden = !title; if (!title && was) { veiled(); Win.refocus(); }
  if (title) { c.replaceChildren(el('div', { class: 'card', tabIndex: -1 }, el('h1', {}, title), el('p', { id: 'covertext' }, text), pre ? el('pre', {}, pre) : null, el('div', { class: 'btns' }, actions.map(([n, f, main]) => el('button', { class: 'btn' + (main ? ' main' : ''), onclick: f }, n))))); c.setAttribute('aria-label', title); c.setAttribute('aria-describedby', 'covertext'); veiled(); ($('.main', c) || $('.btn', c) || c.firstChild).focus(); }
};
// without a window in front the keyboard is for the icons
const toIcons = () => { const d = $('#icons'); (d.tabIndex >= 0 ? d : space).focus({ preventScroll: true }); };
// what is behind such a notice cannot be reached with the keyboard either
const veiled = () => { const on = !$('#cover').hidden; for (const x of [space, $('#panel')]) x.inert = on; };
new MutationObserver(veiled).observe($('#cover'), { attributeFilter: ['hidden'] });

// ------------------------------------------------------------- windows
let TITLE = coarse.matches ? 40 : 24;  // as in the style sheets
class Win {
  static desk = 0;                     // the workspace that is shown
  static goto(n) {
    if (n === Win.desk) return; Win.desk = n;
    for (const w of Win.all) { const away = w.desk !== n; w.root.classList.toggle('away', away); w.task.hidden = away; if (w.onshow && !w.minimized) w.onshow(!away); }
    if (!Win.active || Win.active.desk !== n) { Win.none(); Win.next(); } drawPager();
  }
  send(n) { for (const w of Win.all) if (w === this || w.parent === this) { w.desk = n; w.root.classList.toggle('away', n !== Win.desk); w.task.hidden = n !== Win.desk; if (w.onshow && !w.minimized) w.onshow(n === Win.desk); } if (n !== Win.desk && Win.active === this) { Win.none(); Win.next(this); } drawPager(); }
  static all = new Set(); static active = null; static z = 10; static cascade = 0;
  // x, y, w, h are the inside of the window, in #space; the title bar sits on top of it
  constructor(o) {
    Object.assign(this, { x: null, y: null, w: 720, h: 460, min: [220, 120], max: [0, 0], title: '', icon: tile('window'), bare: false, quiet: false, resizable: true, state: 'normal', minimized: false }, o);
    this.desk = this.parent ? this.parent.desk : Win.desk; this.name = el('span', { class: 'name' });
    this.bar = el('header', { class: 'bar', role: 'none' }, this.pic = el('span', { class: 'pic', html: this.icon }), this.name,
      this.btn('min', 'Minimize', () => this.minimize(true)), this.btn('max', 'Maximize', () => this.maximize(this.state !== 'max')), this.btn('x', 'Close', () => this.close()));
    this.body = el('div', { class: 'body' });
    this.root = el('section', { class: 'win ' + (o.class || ''), role: 'dialog', 'aria-modal': this.modal ? 'true' : undefined, tabIndex: -1 }, this.bar, this.body, ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map(d => el('div', { class: 'grip ' + d, onpointerdown: e => this.dragSize(e, d) })));
    let last = null;
    this.bar.addEventListener('pointerdown', e => {
      if (e.button || e.target.closest('button')) return;
      const twice = last && e.timeStamp - last.timeStamp < 400 && Math.hypot(e.clientX - last.clientX, e.clientY - last.clientY) < 6; last = twice ? null : e;
      if (twice && this.resizable) { this.focus(); this.maximize(this.state !== 'max'); } else this.dragMove(e);
    });
    this.bar.addEventListener('contextmenu', e => { e.preventDefault(); this.menu(e.clientX, e.clientY); });
    this.root.addEventListener('pointerdown', () => { if (Win.active !== this) this.focus(); }, true);
    this.root.addEventListener('focusin', e => { if (e.target !== this.root) this.last = e.target; if (Win.active !== this && !this.minimized && this.root.parentNode === $('#windows')) this.focus(); });
    this.root.addEventListener('keydown', e => goRound(e, this.root));
    if (this.content) this.body.append(this.content);
    this.task = el('button', { class: 'task', onclick: () => { if (Win.active === this && !this.minimized) this.minimize(true); else this.focus(); }, onauxclick: e => { if (e.button === 1) this.close(); }, oncontextmenu: e => { e.preventDefault(); this.menu(e.clientX, e.clientY); } });
    this.setTitle(this.title); this.setBare(this.bare); this.setResizable(this.resizable);
    Win.all.add(this);
    if (!this.quiet) $('#tasks').append(this.task);
    if (o.hidden) return;
    this.show();
  }
  btn(kind, label, f) { return el('button', { class: 'wb ' + kind, title: label, 'aria-label': label, html: icon(kind), onclick: f }); }
  get frame() { return this.bare || this.state === 'full' ? 0 : TITLE; }
  show() {
    this.wish = [this.w, this.h]; this.place();
    $('#windows').append(this.root);
    this.suit(); this.fresh = this.filled; this.focus();     // fresh: it never had a place of its own
  }
  // the desktop has another size.  On a small screen a window fills it, until there is room again
  suit() {
    const s = small() && this.resizable && (!this.bare || this.csd);
    if (s && this.state !== 'max' && this.state !== 'full') { this.filled = true; this.setState('max'); }
    else if (this.filled && !small()) {
      this.filled = false;
      if (this.state === 'max') { this.setState('normal'); if (this.fresh) { [this.w, this.h] = this.wish; this.x = null; this.place(); } } this.fresh = false;
    }
    if (this.state !== 'normal') this.fill(); else if (this.x !== null) this.fitIn();
  }
  fitIn() {
    const { x, y, w, h } = this;
    if (coarse.matches) {              // a finger cannot get at what hangs over the edge, least of all below the keyboard: all of it comes in, until there is room again
      const a = area(), t = this.frame, o = this.was || [x, y, w, h]; if (!this.was) this.room = lastArea;
      [this.x, this.y, this.w, this.h] = o; if (this.resizable) { this.w = Math.min(o[2], Math.max(this.min[0], a.w)); this.h = Math.min(o[3], Math.max(this.min[1], a.h - t)); }
      this.x = clamp(o[0], 0, Math.max(0, a.w - this.w)); this.y = clamp(o[1], t, Math.max(t, a.h - this.h)); if (a.w >= this.room.w && a.h >= this.room.h) { [this.x, this.y, this.w, this.h] = o; this.keepIn(); }
      this.was = o.every((v, i) => v === [this.x, this.y, this.w, this.h][i]) ? null : o;
    } else this.keepIn();
    if (x !== this.x || y !== this.y || w !== this.w || h !== this.h) this.apply();
  }
  place() {                            // where a new window goes
    const a = area(), p = this.parent;
    if (this.x === null) {
      if (p && !p.minimized) { this.x = p.x + (p.w - this.w) / 2; this.y = p.y + (p.h - this.h) / 2; }
      else { const c = Win.cascade++ % 6 * 30; this.x = Math.max(8, (a.w - this.w) / 2 - 60) + c; this.y = Math.max(8, (a.h - this.h - TITLE) / 2.6) + this.frame + c * .8; }
    }
    if (this.resizable && this.state === 'normal') { this.w = Math.min(this.w, Math.max(this.min[0], a.w - 12)); this.h = Math.min(this.h, Math.max(this.min[1], a.h - this.frame - 8)); }
    this.x = Math.min(this.x, Math.max(0, a.w - this.w - 4)); this.y = Math.min(this.y, Math.max(this.frame, a.h - this.h - 6));
    this.keepIn(); this.apply();
  }
  keepIn() {
    const a = area();
    this.x = Math.round(clamp(this.x, 60 - this.w, a.w - 60)); this.y = Math.round(clamp(this.y, this.frame, Math.max(this.frame, a.h - 8)));
  }
  apply(quiet) {
    const s = this.root.style, t = this.frame;
    s.left = this.x + 'px'; s.top = this.y - t + 'px'; s.width = this.w + 'px'; s.height = this.h + t + 'px';
    this.root.classList.toggle('maxed', this.state === 'max' || this.state === 'full'); this.root.classList.toggle('full', this.state === 'full'); this.root.classList.toggle('tiled', this.state === 'left' || this.state === 'right');
    app.classList.toggle('has-full', [...Win.all].some(w => w.state === 'full' && !w.minimized && w.desk === Win.desk));
    if (!quiet && this.onplace) this.onplace(); drawPager();
  }
  setTitle(t) { this.title = t; this.name.textContent = t; this.root.setAttribute('aria-label', t || 'Window'); this.drawTask(); }
  setIcon(svg) { this.icon = svg; this.pic.innerHTML = svg; this.drawTask(); }
  setBare(b) { this.bare = b; this.root.classList.toggle('bare', b); }
  setResizable(r) { this.resizable = r; this.root.classList.toggle('fixed', !r); }
  drawTask() { this.task.innerHTML = this.icon; this.task.setAttribute('aria-label', this.title || 'Window'); this.task.append(el('span', {}, this.title || 'Window')); this.task.title = this.title; }
  focus() {
    if (this.desk !== Win.desk) Win.goto(this.desk);
    if (this.minimized) { this.minimized = false; this.root.classList.remove('gone'); if (this.onshow) this.onshow(true); }
    const old = Win.active;
    // the windows a window belongs to come along, and its dialogs stay on top
    const chain = []; for (let w = this; w && !chain.includes(w); w = w.parent) chain.unshift(w);
    for (const w of chain) w.root.style.zIndex = ++Win.z;
    for (const w of Win.all) if (w.parent && chain.includes(w.parent) && !chain.includes(w)) w.root.style.zIndex = ++Win.z;
    if (this.above) this.root.style.zIndex = ++Win.z + 100000;
    if (old === this) { if (this.onfocus) this.onfocus(); return; }
    Win.active = this;
    if (old) { old.root.classList.remove('active'); old.task.classList.remove('on'); old.task.setAttribute('aria-pressed', false); if (old.onblur) old.onblur(); }
    this.root.classList.add('active'); this.task.classList.add('on'); this.task.setAttribute('aria-pressed', true); this.task.classList.remove('news'); this.root.classList.remove('gone');
    this.apply(true); this.task.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (this.onfocus) this.onfocus(); else if (!this.root.contains(document.activeElement)) { const f = this.last && this.last.isConnected ? this.last : $('[autofocus], [aria-current=page]', this.body) || !coarse.matches && $('input, textarea, select', this.body) || $('button:not(.wb)', this.body); (f || this.root).focus({ preventScroll: true }); }
  }
  // the keyboard goes back to where it was in the window in front
  static refocus() { const w = Win.active; if (!w) toIcons(); else if (w.onfocus) { w.onfocus(); if (!w.root.contains(document.activeElement) && document.activeElement === document.body) w.root.focus({ preventScroll: true }); } else (w.last && w.last.isConnected ? w.last : w.root).focus({ preventScroll: true }); }
  static none() { const w = Win.active; if (!w) return; Win.active = null; w.root.classList.remove('active'); w.task.classList.remove('on'); w.task.setAttribute('aria-pressed', false); if (w.onblur) w.onblur(); }
  static next(but) {
    let best = null;
    for (const w of Win.all) if (w !== but && !w.minimized && w.desk === Win.desk && w.root.isConnected && !w.quiet && (!best || +w.root.style.zIndex > +best.root.style.zIndex)) best = w;
    if (best) best.focus(); else { Win.none(); toIcons(); }
  }
  minimize(on) {
    if (on === this.minimized) return;
    if (!on) { this.focus(); return; }
    this.minimized = true; this.root.classList.add('gone'); this.apply(true);
    if (this.onshow) this.onshow(false);
    if (Win.active === this) Win.next(this);
  }
  setState(s, at) {                    // normal, max, full, left, right
    if (s === this.state) { this.fill(); return; }
    if (this.state === 'normal') { this.old = this.was || [this.x, this.y, this.w, this.h]; this.was = null; }
    if (s === 'full') this.before = this.state;
    this.state = s;
    if (s === 'normal' && this.old) { [this.x, this.y, this.w, this.h] = this.old; if (at) { this.x = at.x - this.w * at.f; this.y = at.y; } this.keepIn(); if (coarse.matches && !at) this.fitIn(); }
    $('.wb.max', this.bar).innerHTML = icon(s === 'normal' ? 'max' : 'unmax');
    this.fill();
  }
  fill() {
    const a = area(), t = this.frame;
    if (this.state === 'max' || this.state === 'full') Object.assign(this, { x: 0, y: t, w: a.w, h: a.h - t });
    else if (this.state !== 'normal') Object.assign(this, { x: this.state === 'left' ? 0 : a.w >> 1, y: t, w: a.w >> 1, h: a.h - t });
    this.apply();
  }
  maximize(on) { if (this.resizable || !on) this.setState(on ? 'max' : 'normal'); }
  fullscreen(on) { this.setState(on ? 'full' : this.before && this.before !== 'full' ? this.before : 'normal'); }
  close() { if (this.onclose && this.onclose() === false) return; this.destroy(); }
  destroy() {
    if (!Win.all.delete(this)) return;
    for (const w of [...Win.all]) if (w.parent === this) { w.parent = null; if (w.modal) w.destroy(); }
    this.gone = true; this.root.remove(); this.task.remove(); this.apply(true);
    if (this.ondestroy) this.ondestroy(); drawPager();
    if (Win.active === this) { Win.active = null; if (this.parent && !this.parent.gone) this.parent.focus(); else Win.next(this); }
  }
  menu(x, y, keys) {      // keys: it was asked for with the keyboard
    const room = this.resizable && !small(), here = keys && this.state === 'normal';
    popup([
      this.minimized ? { label: 'Restore', run: () => this.focus() } : { label: 'Minimize', run: () => this.minimize(true) },
      room && { label: this.state === 'max' ? 'Restore size' : 'Maximize', run: () => { this.focus(); this.maximize(this.state !== 'max'); } },
      room && { label: 'Left half', run: () => { this.focus(); this.setState('left'); } }, room && { label: 'Right half', run: () => { this.focus(); this.setState('right'); } },
      here && { label: 'Move with the keyboard', run: () => this.byKeys(false) }, here && this.resizable && { label: 'Size with the keyboard', run: () => this.byKeys(true) },
      { label: 'Full screen', run: () => { this.focus(); this.fullscreen(this.state !== 'full'); } },
      { label: `To workspace ${2 - this.desk}`, run: () => this.send(1 - this.desk) }, { label: 'On top', check: !!this.above, run: () => { this.above = !this.above; this.focus(); } },
      ...(this.more ? ['-', ...this.more()] : []), '-', { label: 'Close', icon: 'x', run: () => this.close() }], x, y, 0, { name: `Window ${this.title}` });
  }
  menuHere() { const r = this.root.getBoundingClientRect(); this.menu(Math.max(0, r.left) + 4, Math.max(0, r.top) + this.frame + 2, true); }
  // arrow keys move or size it (one pixel with Shift), Enter ends that, Esc takes it back
  byKeys(sizes) {
    this.focus(); const was = [this.x, this.y, this.w, this.h], t = toast(sizes ? 'Arrow keys change the size of the window. Enter keeps it, Esc takes it back.' : 'Arrow keys move the window. Enter leaves it there, Esc takes it back.'); t.classList.add('stay'); this.root.focus({ preventScroll: true }); this.root.classList.add('moving');
    const end = () => { removeEventListener('keydown', on, true); this.root.removeEventListener('focusout', end); t.remove(); this.root.classList.remove('moving'); if (this.onsizing && sizes) this.onsizing(false, 'se'); }, on = e => {
      const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key], step = e.shiftKey ? 1 : 20; if (/^(Shift|Control|Alt|Meta)/.test(e.key)) return; e.preventDefault(); e.stopImmediatePropagation();
      if (d) { const n = sizes ? [this.x, this.y, Math.max(this.w + d[0] * step, this.min[0]), Math.max(this.h + d[1] * step, this.min[1])] : [this.x + d[0] * step, this.y + d[1] * step, this.w, this.h]; if (sizes && this.sizeTo) this.sizeTo({ x: n[0], y: n[1], w: n[2], h: n[3] }, 'se'); else { [this.x, this.y, this.w, this.h] = n; this.keepIn(); this.apply(); } }
      else { if (e.key === 'Escape') { if (sizes && this.sizeTo) this.sizeTo({ x: was[0], y: was[1], w: was[2], h: was[3] }, 'se'); else { [this.x, this.y, this.w, this.h] = was; this.apply(); } } end(); Win.refocus(); }
    };
    if (this.onsizing && sizes) this.onsizing(true, 'se'); addEventListener('keydown', on, true); this.root.addEventListener('focusout', end);
  }
  // ---- moving and sizing with the pointer
  dragMove(e, at) {
    const sx = e.clientX, sy = e.clientY, ox = this.x, oy = this.y;
    let moved = false, side = null; const edge = e.pointerType === 'touch' ? 18 : 6;
    this.focus();
    // a finger that stays where it is asks for the menu, as the right button does
    const long = e.pointerType === 'touch' && setTimeout(() => { if (moved) return; stop(); if (navigator.vibrate) navigator.vibrate(15); this.menu(sx, sy); }, 500);
    const stop = track(e, ev => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < 5) return;
      const r = space.getBoundingClientRect(), px = ev.clientX - r.left, py = ev.clientY - r.top, a = area();
      if (!moved) {
        moved = true; this.was = null; this.root.classList.add('moving');
        if (this.state !== 'normal') { if (small()) return; this.setState('normal', { x: px, y: py + (at ? 0 : TITLE / 2), f: clamp((sx - r.left - ox) / this.w, .1, .9) }); this.grab = [px - this.x, py - this.y]; } else this.grab = [sx - r.left - ox, sy - r.top - oy];
      }
      if (this.state !== 'normal') return;
      this.x = px - this.grab[0]; this.y = py - this.grab[1]; this.keepIn(); this.apply();
      side = !this.resizable ? null : py < edge ? 'max' : px < edge ? 'left' : px > a.w - edge ? 'right' : null;
      const s = $('#snap'); s.hidden = !side;
      if (side) s.style.cssText = side === 'max' ? 'inset:6px' : side === 'left' ? 'inset:6px 50% 6px 6px' : 'inset:6px 6px 6px 50%';
    }, () => { clearTimeout(long); this.root.classList.remove('moving'); $('#snap').hidden = true; if (side) this.setState(side); });
  }
  dragSize(e, d) {
    if (!this.resizable || this.state === 'max' || this.state === 'full' || e.button > 0) return;
    const sx = e.clientX, sy = e.clientY, o = { x: this.x, y: this.y, w: this.w, h: this.h }, a = area();
    this.focus(); this.was = null; if (this.state !== 'normal') this.state = 'normal';
    const lim = (v, i) => { v = Math.max(v, this.min[i] || 40); return this.max[i] ? Math.min(v, Math.max(this.max[i], this.min[i])) : v; };
    if (this.onsizing) this.onsizing(true, d);
    track(e, ev => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy, n = { ...o };
      if (d.includes('e')) n.w = lim(o.w + dx, 0); if (d.includes('s')) n.h = lim(o.h + dy, 1);
      if (d.includes('w')) { n.w = lim(o.w - dx, 0); n.x = o.x + o.w - n.w; } if (d.includes('n')) { n.h = lim(Math.min(o.h - dy, o.h + o.y - this.frame), 1); n.y = o.y + o.h - n.h; }
      for (const k in n) n[k] = Math.round(n[k]);
      if (this.sizeTo) this.sizeTo(n, d); else { Object.assign(this, n); this.apply(); }
    }, () => { if (this.onsizing) this.onsizing(false, d); }, d + '-resize');
  }
}
// follow the pointer until it is let go; the veil keeps frames and other windows from taking the events.  -> a function that lets go of it
function track(e, move, end, cursor = '') {
  const veil = el('div', { class: 'veil' }), id = e.pointerId; veil.style.cursor = cursor;
  document.body.append(veil); if (e.preventDefault) e.preventDefault();
  const on = ev => { if (ev.pointerId === id) move(ev); }, off = ev => { if (ev.pointerId !== undefined && ev.pointerId !== id) return; removeEventListener('pointermove', on, true); removeEventListener('pointerup', off, true); removeEventListener('pointercancel', off, true); veil.remove(); end(ev); };
  addEventListener('pointermove', on, true); addEventListener('pointerup', off, true); addEventListener('pointercancel', off, true);
  return () => off({});
}
// Tab goes round in the window or menu it is in, instead of into one behind it.  Ctrl+Alt+Tab and Ctrl+Alt+P lead out
function goRound(e, root) {
  if (e.key !== 'Tab' || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
  const at = document.activeElement, l = [...root.querySelectorAll('a[href], button, input, select, textarea, iframe, [controls], [contenteditable], [tabindex]')].filter(x => x.tabIndex >= 0 && !x.disabled && x.checkVisibility({ visibilityProperty: true })), side = e.shiftKey ? 2 : 4;
  if (!l.length) e.preventDefault(); else if (!l.some(x => x !== at && at.compareDocumentPosition(x) & side)) { e.preventDefault(); l.at(e.shiftKey ? -1 : 0).focus(); }
}
// buttons of the frame, of toolbars and the panel leave the keyboard where it is
addEventListener('mousedown', e => { if (e.target.closest && e.target.closest('.wb, .fb, .mb, .ftab, .crumb, .bar, .grip, #panel')) e.preventDefault(); }, true);
let lastArea = area();
new ResizeObserver(() => {
  const a = area(); if (a.w === lastArea.w && a.h === lastArea.h) return;
  for (const w of Win.all) w.suit();
  lastArea = a;
  for (const f of areaChanged) f();
}).observe(space);
const areaChanged = [];
coarse.addEventListener('change', () => { TITLE = coarse.matches ? 40 : 24; for (const w of Win.all) { w.suit(); if (w.x !== null) w.apply(); } });

// ------------------------------------------------------------- menus
let openMenus = [];
// the keyboard goes back to what had it before
const closeMenus = (from = 0) => {
  const l = openMenus.splice(from), held = l.some(m => m.contains(document.activeElement)), back = l[0] && l[0].back; for (const m of l) { m.remove(); if (m.done) m.done(); }
  if (held) if (back && back.isConnected && back !== document.body) back.focus({ preventScroll: true }); else Win.refocus();
};
// items: { label, icon, key, run, off, check, sub, danger, x: closes what the line is about } or '-'
function popup(items, x, y, depth = 0, opts = {}) {
  closeMenus(depth);
  const m = el('div', { class: 'menu ' + (opts.kind || ''), role: 'menu', 'aria-label': opts.name, tabIndex: -1 }), over = depth && small() && openMenus[depth - 1]; m.back = document.activeElement; let typed = '', when = -1e9;
  if (over) items = [{ label: opts.name || 'Back', icon: 'left', back: true, run: () => closeMenus(depth) }, '-', ...items];      // no room beside it: it lies on top
  items = items.filter(Boolean).filter((it, i, a) => it !== '-' || (i && a[i - 1] !== '-' && i < a.length - 1));
  for (const it of items) {
    if (it === '-') { m.append(el('hr')); continue; }
    const go = () => { if (it.off) return; if (it.sub) { const r = b.getBoundingClientRect(); popup(it.sub(), r.right - 4, r.top - 5, depth + 1, { left: r.left + 4, name: it.label }); b.setAttribute('aria-expanded', true); openMenus[depth + 1].done = () => b.setAttribute('aria-expanded', false); const f = $('.mi:not(.back)', openMenus[depth + 1]); if (f) f.focus(); return; } if (!it.back) closeMenus(); it.run(); };
    const b = el('button', { class: 'mi' + (it.danger ? ' danger' : '') + (it.back ? ' back' : ''), role: it.check === undefined ? 'menuitem' : 'menuitemcheckbox', 'aria-checked': it.check === undefined ? undefined : String(!!it.check), 'aria-haspopup': it.sub ? 'menu' : undefined, 'aria-expanded': it.sub ? 'false' : undefined, tabIndex: -1, title: it.title || '', disabled: !!it.off, onclick: go, oncontextmenu: e => { e.preventDefault(); if (it.ctx) popup(it.ctx(), e.clientX, e.clientY, depth + 1); }, onpointerenter: e => { if (e.pointerType === 'touch') return; b.focus({ preventScroll: true }); if (openMenus.length > depth + 1 && !it.sub) closeMenus(depth + 1); else if (it.sub && !it.off && openMenus.length <= depth + 1) go(); } },
      el('span', { class: 'mic', html: it.check ? icon('check') : it.icon ? (it.icon[0] === '<' ? it.icon : icon(it.icon)) : '' }), el('span', { class: 'ml' }, it.label), it.key ? el('kbd', {}, it.key) : null, it.sub ? el('span', { class: 'mic', html: icon('chev') }) : null);
    if (!it.x) m.append(b); else {
      const x = el('button', { class: 'mx', role: 'menuitem', tabIndex: -1, title: 'Close', 'aria-label': `Close ${it.label}`, html: icon('x'), onclick: () => { const l = [...m.querySelectorAll('.mi')], n = l[l.indexOf(b) + 1] || l[l.indexOf(b) - 1]; b.parentNode.remove(); if (!n) closeMenus(); it.x(); if (n && n.isConnected) n.focus(); } }); m.append(el('div', { class: 'mline', role: 'none' }, b, x));
    }
  }
  m.addEventListener('keydown', e => {
    if (e.key === 'Escape') { closeMenus(); e.preventDefault(); e.stopPropagation(); return; }
    const here = document.activeElement, l = [...m.querySelectorAll('.mi:not(:disabled)')], i = l.indexOf(here), step = n => { l[(i + n + l.length) % l.length].focus(); }, x = here.parentNode.classList.contains('mline') && here.parentNode.lastChild; if (!l.length) return;
    if (e.key === 'ArrowDown') step(1); else if (e.key === 'ArrowUp') step(i < 0 ? 0 : -1); else if (e.key === 'Home') l[0].focus(); else if (e.key === 'End') l.at(-1).focus(); else if (e.key === 'Tab') step(e.shiftKey ? i < 0 ? 0 : -1 : 1);
    else if (e.key === 'ArrowRight' && here.getAttribute('aria-haspopup')) here.click(); else if (e.key === 'ArrowRight' && x) x.focus(); else if (e.key === 'ArrowLeft' && here === x) here.previousSibling.focus(); else if (e.key === 'Delete' && x) x.click();
    else if (e.key === 'ArrowLeft' && depth) { closeMenus(depth); } else if (e.key === ' ' && !(e.timeStamp - when < 900)) here.click(); else if (e.key.length === 1) {      // the first letters of an item; the same letter again: the next one
      const c = e.key.toLowerCase(); typed = e.timeStamp - when < 900 && typed !== c ? typed + c : c; when = e.timeStamp;
      const y = l.map(b => b.innerText.trim().toLowerCase().startsWith(typed)), n = y.findIndex((v, k) => v && k >= i + (typed.length < 2)); (l[n < 0 ? y.indexOf(true) : n] || here).focus();
    } else return;
    e.preventDefault(); e.stopPropagation();
  });
  $('#layer').append(m); openMenus.push(m);
  if (over) { m.style.minWidth = over.offsetWidth + 'px'; m.style.minHeight = over.offsetHeight + 'px'; }
  const w = m.offsetWidth, h = m.offsetHeight; if (over) { x = over.offsetLeft; y = Math.max(6, over.offsetTop + over.offsetHeight - h); }
  if (x + w > innerWidth - 6) x = opts.left !== undefined ? opts.left - w : Math.max(6, opts.flip ? x - w : innerWidth - w - 6);
  if (y + h > innerHeight - 6) y = Math.max(6, opts.up !== undefined ? opts.up - h : innerHeight - h - 6);
  m.style.left = Math.max(x, 0) + 'px'; m.style.top = y + 'px';
  if (!depth) m.focus({ preventScroll: true });
  return m;
}
addEventListener('pointerdown', e => { if (openMenus.length && !e.target.closest('.menu, #start')) closeMenus(); }, true);
addEventListener('blur', () => { if (!document.hasFocus()) closeMenus(); });

// ------------------------------------------------------------- dialogs
// fields: { name, label, value, type, options }; resolves to null, or { button, values }
let asks = 0;
function ask({ title, text, fields = [], buttons = ['Cancel', 'OK'], parent = Win.active, danger, icon: ic, select }) {
  return new Promise(done => {
    const inputs = {}, box = el('form', { class: 'ask', onsubmit: e => { e.preventDefault(); finish(buttons[buttons.length - 1]); } });
    const finish = b => { if (over) return; over = true; const values = {}; for (const k in inputs) values[k] = inputs[k].type === 'checkbox' ? inputs[k].checked : inputs[k].value; w.destroy(); done(b === buttons[0] && buttons.length > 1 ? null : { button: b, values }); };
    let over = false;
    if (text) box.append(el('div', { class: 'asktext' }, ic ? el('span', { class: 'askicon', html: ic }) : null, el('div', {}, [].concat(text).map(t => typeof t === 'string' ? el('p', {}, t) : t))));
    for (const f of fields) {
      const i = inputs[f.name] = f.options ? el('select', {}, f.options.map(([v, n]) => el('option', { value: v }, n))) : el('input', { type: f.type || 'text', spellcheck: false });
      if (f.type === 'checkbox') i.checked = !!f.value; else i.value = f.value ?? (f.options ? f.options[0][0] : '');
      box.append(el('label', { class: f.type === 'checkbox' ? 'check' : 'row' }, f.type === 'checkbox' ? [i, el('span', {}, f.label)] : [f.label, i]));
    }
    box.append(el('div', { class: 'btns end' }, buttons.map((b, i) => el('button', { class: 'btn' + (i === buttons.length - 1 ? danger ? ' danger' : ' main' : ''), type: i === buttons.length - 1 ? 'submit' : 'button', onclick: i === buttons.length - 1 ? undefined : () => finish(b) }, b))));
    const w = new Win({ title, w: Math.min(420, area().w - 20), h: 60, content: box, parent, modal: true, resizable: false, quiet: true, class: 'dialog', icon: ic || (parent ? parent.icon : tile('info')), hidden: true, onclose: () => { finish(buttons[0]); return false; }, onfocus: () => {} });
    document.body.append(w.root); w.root.style.width = w.w + 'px'; w.h = box.offsetHeight + 2; w.root.remove(); closeMenus(); w.show(); w.root.setAttribute('role', danger ? 'alertdialog' : 'dialog'); if (text) { $('.asktext', box).id = 'ask' + ++asks; w.root.setAttribute('aria-describedby', 'ask' + asks); }
    w.root.addEventListener('keydown', e => { if (e.key === 'Escape') { finish(buttons[0]); e.stopPropagation(); } });
    const first = Object.values(inputs)[0] || $('.btns .btn:last-child', box); first.focus();
    if (first.select) { first.select(); if (select && first.value) first.setSelectionRange(0, select); }
  });
}
const tell_ = (title, text) => ask({ title, text, buttons: ['OK'] });

// ------------------------------------------------------------- wallpaper
const hills = (a, b, c) => `<path d="M0 700C260 610 420 640 640 690S1080 760 1300 670 1500 620 1600 650V1000H0z" fill="${a}"/><path d="M0 800C200 740 460 790 700 810S1180 760 1600 790V1000H0z" fill="${b}"/><path d="M0 905C300 850 640 900 900 890S1360 850 1600 890V1000H0z" fill="${c}"/>`;
const stars = n => { let s = '', r = 7; const next = () => (r = r * 16807 % 2147483647) / 2147483647; for (let i = 0; i < n; i++) s += `<circle cx="${(next() * 1600).toFixed()}" cy="${(next() ** 1.4 * 560).toFixed()}" r="${(.5 + next() * 1.1).toFixed(1)}" opacity="${(.25 + next() * .6).toFixed(2)}"/>`; return `<g fill="#fff">${s}</g>`; };
const scene = (stops, h, extra = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMax slice"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1">${stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join('')}</linearGradient><radialGradient id="g"><stop offset="0" stop-color="#ffe2b0" stop-opacity=".9"/><stop offset=".25" stop-color="#f4b266" stop-opacity=".35"/><stop offset="1" stop-color="#f4b266" stop-opacity="0"/></radialGradient></defs><rect width="1600" height="1000" fill="url(#s)"/>${extra}${h}</svg>`;
const evening = '<circle cx="1130" cy="330" r="130" fill="url(#g)"/><path d="M1130 296l6.500 27.500L1164 330l-27.500 6.500L1130 364l-6.500-27.500L1096 330l27.500-6.500z" fill="#fff3dc"/>';
const WALLS = {
  blue: ['Blue', () => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#23456e"/><stop offset=".55" stop-color="#4a7aa8"/><stop offset="1" stop-color="#8fb4d4"/></linearGradient></defs><rect width="1600" height="1000" fill="url(#s)"/><path d="M800 330l30 125L955 485l-125 30L800 640l-30-125L645 485l125-30z" fill="#fff" opacity=".16"/><path d="M560 700h480" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".16"/></svg>`],
  dusk: ['Dusk', () => scene([[0, '#141a2c'], [.38, '#3a2f4e'], [.6, '#8a4d5e'], [.74, '#d58a5f'], [.8, '#f0b878']], hills('#4b3249', '#2c2236', '#171624'), stars(70) + evening)],
  night: ['Night', () => scene([[0, '#070a12'], [.55, '#121a2c'], [.8, '#24324a']], hills('#141c2b', '#0e1420', '#090d15'), stars(170) + evening)],
  dawn: ['Dawn', () => scene([[0, '#7fa7c9'], [.45, '#c9d3da'], [.7, '#f2d5b8'], [.8, '#f6c39a']], hills('#8fa3a8', '#6a8285', '#4a6265'), '')],
  sea: ['Sea', () => scene([[0, '#0f2530'], [.6, '#245a5e'], [.8, '#6cb5a5']], hills('#1f4c50', '#163a3f', '#0e282d'), stars(30))],
  plain: ['Plain', () => null],
};
function wallpaper() {
  const w = $('#wall'); let img = null; try { img = cfg.wall === 'own' && localStorage.getItem('vesper-wall'); } catch {}
  const s = !img && (WALLS[cfg.wall] || WALLS.blue)[1]();
  w.style.backgroundImage = img ? `url("${img}")` : 'none'; w.innerHTML = s || '';
}
wallpaper();
