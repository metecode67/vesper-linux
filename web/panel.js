// Programs: the menu, the things in the panel, and starting them.
const APPS = /*@apps*/[];
let has = {}, extra = [];              // what the machine offers beyond the list above: .desktop files
const known = APPS;
const iconFor = a => a.pic || (a.pic = tile(a.i[0], a.i[1]));
// the categories of the menu, and what .desktop files call them
const CATS = [['acc', 'Accessories', 'pen', 'Utility'], ['gfx', 'Graphics', 'image', 'Graphics'], ['net', 'Internet', 'globe', 'Network'], ['office', 'Office', 'page', 'Office'], ['dev', 'Programming', 'chip', 'Development'], ['av', 'Sound & Video', 'note', 'AudioVideo Audio Video'], ['sys', 'System Tools', 'sliders', 'System Settings'], ['game', 'Games', 'bomb', 'Game'], ['win', 'Windows Programs', 'glass', 'Wine']];
const hueOf = s => { const k = Object.keys(HUES); let h = 0; for (const c of s) h = h * 31 + c.charCodeAt(0) >>> 0; return k[h % (k.length - 2)]; };

async function loadApps() {            // again each time the menu opens: installing something changes it
  const b = await fs.call('apps').catch(() => null); if (!b) return;
  const f = dec.decode(b.data).split('\0'), list = [];
  for (let i = 0; i + 11 <= f.length; i += 11) {
    const [id, name, comment, exec, ic, cats, mime, term, wm, hidden, path] = f.slice(i, i + 11);
    if (list.some(x => x.id === id)) continue;
    const old = extra.find(x => x.id === id && x.exec === exec);
    list.push(old || { id, n: name, d: comment, exec, ic, cats: cats.split(';'), mime: mime.split(';').filter(Boolean), wm, hidden: hidden === 'true' || !exec, term: term === 'true', path, i: [name.slice(0, 2), hueOf(name)] });
  }
  for (const a of list) if (a.ic && a.tried === undefined) { a.tried = true; fs.call('icon', a.ic).then(r => { const svg = r.data[0] === 60 || dec.decode(r.data.subarray(0, 5)) === '<?xml'; a.pic = `<img alt="" src="data:image/${svg ? 'svg+xml' : 'png'};base64,${base64(r.data)}">`; for (const w of Win.all) if (w.app && !w.madeIcon && appOf(w.app) === a) { const v = dusk.views.get(w.id); if (!v || !v.pic) w.setIcon(a.pic); } }, () => {}); }
  extra = list;
}
const execOf = (a, files = []) => { const l = files.map(sh).join(' '); let c = a.exec.replace(/%[fFuU]/, () => l).replace(/%[fFuUdDnNickvm]/g, '').trim(); if (files.length && !/%[fFuU]/.test(a.exec)) c += ' ' + l; return c; };
const appOf = id => { if (!id) return null; const l = id.toLowerCase(); return extra.find(a => a.id.toLowerCase() === l + '.desktop' || (a.wm && a.wm.toLowerCase() === l)) || extra.find(a => a.id.toLowerCase().endsWith('.' + l + '.desktop')) || null; };
const programOf = id => { if (!id) return null; const l = id.toLowerCase(); return known.find(a => a.x === l + '.desktop' || (a.g && (a.g.split(' ')[0] === l || (l.endsWith('.exe') && a.g.endsWith(' ' + l.slice(0, -4)))))) || null; };
const iconOf = id => { const a = appOf(id); if (a && a.pic) return a.pic; const p = programOf(id); if (p) return iconFor(p); if (id && /\.exe$/i.test(id)) return tile('glass', 'wine'); if (id && /java|jshell|sun-awt|-main$/i.test(id)) return tile('cup', 'rose'); return id ? tile(id.replace(/^.*\./, '').slice(0, 2), hueOf(id)) : tile('window'); };
const nameOf = id => { const a = appOf(id) || programOf(id); return a ? a.n : id || ''; };

// ------------------------------------------------------------- starting something
const starting = new Map();
function launch(cmd, name = cmd, cwd = HOME) {
  if (!guestReady) { toast('The system is still starting.'); return; }
  const key = Symbol(), t = el('button', { class: 'task starting', disabled: true, html: '<i class="spin"></i>' }); t.append(el('span', {}, name)); $('#tasks').append(t);
  const end = () => { if (starting.delete(key)) t.remove(); };
  starting.set(key, end); setTimeout(end, 45000);
  fs.call('launch', cwd, cmd).then(end, e => { end(); if (e.message === GONE) return; const [, code, out] = /^(\d+) ?([^]*)$/.exec(e.message) || [0, '', e.message]; toast([el('b', {}, `${name} ended with an error`), code === '127' && !out ? el('pre', {}, 'not found') : el('pre', {}, out.trim().split('\n').slice(-6).join('\n') || `status ${code}`)], true); });
}
const launched = () => { const [k] = starting.keys(); if (k) starting.get(k)(); };
const inTerminal = (cmd, name, cwd) => newShell((cwd && cwd !== HOME ? `cd ${sh(cwd)}; ` : '') + cmd, name);
function runApp(a, files) {
  if (a.h) return BUILTIN[a.h](files);
  if (a.exec) { const c = execOf(a, files); return a.term ? inTerminal(c, a.n, a.path) : launch(c, a.n, a.path || HOME); }
  if (!guestReady) return toast('The system is still starting.');
  if (a.t) newShell(a.t, a.n, a); else if (a.s) { openScreen(); ctl('D', a.s); } else launch(a.g, a.n);
}
const BUILTIN = { files: () => openFiles(HOME), terminal: () => newShell(), editor: () => openEditor(), web: () => openWeb(), settings: () => openSettings(), software: () => openSoftware(), monitor: () => openMonitor(), screen: () => openScreen() };

// ------------------------------------------------------------- the menu
const inCategory = (id, names) => [...APPS.filter(a => a.c === id && (!a.if || has[a.if])), ...extra.filter(a => !a.hidden && !known.some(k => k.x === a.id) && (CATS.find(c => a.cats.some(x => c[3].split(' ').includes(x))) || CATS[0])[0] === id)].sort((a, b) => collate(a.n, b.n));
const asItem = a => ({ label: a.n, icon: iconFor(a), title: a.d, run: () => runApp(a), ctx: a.h ? null : () => [{ label: 'Add to the desktop', icon: 'plus', run: () => pin(a) }] });
const leaveMenu = () => [{ label: 'Sleep', icon: 'moon', title: 'Keep the programs that are open in this browser, and go on later', run: () => sleep() }, { label: 'Restart', icon: 'reload', run: () => turnOff('B') }, { label: 'Shut down', icon: 'power', run: () => turnOff('Q') }];
function startMenu(show = !openMenus.some(m => m.start)) {
  closeMenus(); if (!show) return; if (guestReady) loadApps(); const r = $('#start').getBoundingClientRect();
  const m = popup([...CATS.map(([id, n, ic]) => inCategory(id).length ? { label: n, icon: ic, sub: () => inCategory(id).map(asItem) } : null), '-',
    { label: 'Preferences', icon: 'sliders', sub: () => [['look', 'Desktop', 'image'], ['keys', 'Keyboard', 'keyboard'], ['machine', 'Machine', 'chip'], ['disk', 'Save and load', 'db'], ['net', 'Network', 'globe'], ['about', 'About', 'star']].map(([p, n, ic]) => ({ label: n, icon: ic, run: () => openSettings(p) })) },
    { label: 'Run…', icon: 'play', key: 'Ctrl+Alt+R', run: runDialog }, '-', { label: 'Full screen', icon: 'full', run: fullPage }, { label: 'Leave', icon: 'power', sub: leaveMenu }], r.left, r.top, 0, { up: r.top, kind: 'start', name: 'Programs' });
  m.start = true; $('#start').setAttribute('aria-expanded', true); m.done = () => $('#start').setAttribute('aria-expanded', false); const f = $('.mi', m); if (f) f.focus();
}
// one line: the name of a program, or a command
function runDialog() {
  const list = el('div', { class: 'runlist' }), inp = el('input', { type: 'text', spellcheck: false, autocomplete: 'off', autofocus: true, placeholder: 'A program or a command', oninput: () => draw() }), term = el('input', { type: 'checkbox' }); let l = [];
  const all = () => [...APPS.filter(a => !a.if || has[a.if]), ...extra.filter(a => !a.hidden && !known.some(k => k.x === a.id))], cmd = () => { const c = inp.value.trim(); if (!c) return; w.destroy(); if (term.checked) newShell(c + '; exec bash', c.split(' ')[0]); else launch(c, c.split(' ')[0]); };
  const draw = () => { const q = inp.value.trim().toLowerCase(), rank = a => { const n = a.n.toLowerCase(); return n.startsWith(q) ? 0 : n.includes(q) ? 1 : (a.d || '').toLowerCase().includes(q) || (a.t || a.g || a.exec || '').toLowerCase().includes(q) ? 2 : 9; }; l = q ? all().map(a => [rank(a), a]).filter(x => x[0] < 9).sort((a, b) => a[0] - b[0]).slice(0, 6).map(x => x[1]) : []; list.replaceChildren(...l.map(a => el('button', { class: 'mi', type: 'button', onclick: () => { w.destroy(); runApp(a); } }, el('span', { class: 'mic', html: iconFor(a) }), el('span', { class: 'ml' }, a.n), el('kbd', {}, a.d || '')))); };
  const box = el('form', { class: 'ask run', onsubmit: e => { e.preventDefault(); const q = inp.value.trim().toLowerCase(), a = l[0]; if (a && a.n.toLowerCase().startsWith(q)) { w.destroy(); runApp(a); } else cmd(); } }, inp, list, el('label', { class: 'check' }, term, el('span', {}, 'Run in a terminal')), el('div', { class: 'btns end' }, el('button', { class: 'btn', type: 'button', onclick: () => w.destroy() }, 'Cancel'), el('button', { class: 'btn main', type: 'submit' }, 'Run')));
  box.addEventListener('keydown', e => { if (e.key === 'Escape') { w.destroy(); return; } const b = [inp, ...list.children], i = b.indexOf(document.activeElement), d = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (d && i >= 0 && b[i + d]) { b[i + d].focus(); e.preventDefault(); } });
  const w = new Win({ title: 'Run', icon: tile('play', 'ash'), w: 420, h: 330, resizable: false, class: 'dialog', content: box }); if (guestReady) loadApps(); return w;
}
const pin = a => fs.call('new', `${DESKTOP}/${a.n.replace(/\//g, '-')}.desktop`, `[Desktop Entry]\nType=Application\nName=${a.n}\nComment=${a.d || ''}\nExec=${a.exec || a.t || a.g || 'onscreen ' + a.s}\nIcon=${a.ic || ''}\nTerminal=${!!(a.t || a.term)}\n`).then(() => toast(`${a.n} is on the desktop`), e => toast(e.message, true));

function fullPage() {
  if (document.fullscreenElement) { document.exitFullscreen(); return; }
  document.documentElement.requestFullscreen({ navigationUI: 'hide' }).then(() => { if (navigator.keyboard && navigator.keyboard.lock) navigator.keyboard.lock().catch(() => {}); }, () => toast('The browser did not allow full screen.', true));
}

// ------------------------------------------------------------- the left end of the panel: programs to start, and the workspaces
$('#launch').append(...[['Files', 'folder', () => openFiles(HOME)], ['Web', 'globe', () => openWeb()], ['Terminal', 'terminal', () => newShell()], ['Show the desktop', 'screen', () => showDesktop()]].map(([n, ic, f]) => el('button', { class: 'pb', title: n, 'aria-label': n, onclick: f, html: ic === 'folder' ? folderIcon() : tile(ic, { globe: 'blue', terminal: 'ink', screen: 'ash' }[ic]) })));
let hiddenByButton = [];
function showDesktop() {
  const l = [...Win.all].filter(w => !w.minimized && !w.quiet && w.desk === Win.desk && w.root.isConnected);
  if (l.length) { hiddenByButton = l; for (const w of l) { w.minimized = true; w.root.classList.add('gone'); if (w.onshow) w.onshow(false); } Win.none(); space.focus({ preventScroll: true }); drawPager(); } else { for (const w of hiddenByButton) if (!w.gone && w.minimized) w.minimize(false); hiddenByButton = []; }
}
const pager = $('#pager'); pager.append(...[0, 1].map(n => el('button', { class: 'desk', title: `Workspace ${n + 1}`, 'aria-label': `Workspace ${n + 1}`, onclick: () => Win.goto(n) })));
pager.addEventListener('wheel', e => Win.goto(e.deltaY > 0 ? 1 : 0), { passive: true });
let pagerDue = 0;
function drawPager() {
  pagerDue ||= requestAnimationFrame(() => {
    pagerDue = 0; const a = area(); [...pager.children].forEach((d, n) => { d.classList.toggle('on', n === Win.desk); d.setAttribute('aria-pressed', n === Win.desk); d.replaceChildren(...[...Win.all].filter(w => w.desk === n && !w.minimized && !w.quiet && w.x !== null && w.root.isConnected).sort((x, y) => x.root.style.zIndex - y.root.style.zIndex).map(w => el('i', { class: w === Win.active ? 'on' : '', style: `left:${clamp(w.x / a.w, 0, .9) * 100}%;top:${clamp((w.y - w.frame) / a.h, 0, .9) * 100}%;width:${Math.min(1, w.w / a.w) * 100}%;height:${Math.min(1, (w.h + w.frame) / a.h) * 100}%` }))); });
  });
}

// ------------------------------------------------------------- the right end of the panel
const tray = $('#tray');
const pbtn = (id, label, ic, f) => el('button', { class: 'pb', id, title: label, 'aria-label': label, onclick: f, html: icon(ic) });
tray.append(
  el('button', { class: 'pb', id: 'meters', title: 'Load', 'aria-label': 'Load of the machine', onclick: () => openMonitor() }, el('canvas', { id: 'graph', width: 72, height: 40 }), el('span', { id: 'm-ram' }, '–')),
  pbtn('t-win', 'Windows', 'windows', e => { const r = e.currentTarget.getBoundingClientRect(); windowList(r.right - 300, r.top, { up: r.top }); }),
  pbtn('t-kbd', 'Keyboard', 'keyboard', () => osk.toggle()),
  pbtn('t-snd', 'Volume', 'sound', e => volume(e)),
  el('button', { class: 'pb', id: 'clock', onclick: e => calendar(e) }));
const load = []; let meterText = '';
function meter(d) {
  load.push(d.load); if (load.length > 36) load.shift();
  remember('load', d.load); remember('rx', d.rx * 1000 / d.ms); remember('tx', d.tx * 1000 / d.ms); if (monitorWin && monitorWin.cards) monitorWin.cards();
  const c = $('#graph').getContext('2d'); c.clearRect(0, 0, 72, 40);
  const st = getComputedStyle(document.documentElement); c.fillStyle = st.getPropertyValue('--sea');
  load.forEach((v, i) => { const h = Math.max(2, v * 38); c.globalAlpha = .55 + .45 * v; c.fillRect((36 - load.length + i) * 2, 40 - h, 1.6, h); });
  $('#meters').title = `Processor ${Math.round(d.load * 100)}%, network ${d.rx + d.tx ? mb((d.rx + d.tx) * 1000 / d.ms) + '/s' : 'idle'}${meterText}`;
}
const tick = () => { const n = new Date(), c = $('#clock'); c.replaceChildren(n.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })); c.title = n.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); setTimeout(tick, 60000 - Date.now() % 60000 + 50); };
tick(); setVolume();
function panelBox(e, ...kids) {
  closeMenus(); const r = e.currentTarget.getBoundingClientRect(), m = el('div', { class: 'menu box', role: 'dialog', 'aria-label': e.currentTarget.getAttribute('aria-label') || 'Calendar', tabIndex: -1 }, kids); m.back = document.activeElement;
  m.addEventListener('keydown', ev => { if (ev.key === 'Escape') closeMenus(); else goRound(ev, m); }); $('#layer').append(m); openMenus.push(m);
  m.style.left = clamp(r.right - m.offsetWidth, 6, innerWidth) + 'px'; m.style.top = r.top - m.offsetHeight - 3 + 'px'; m.focus({ preventScroll: true }); return m;
}
function volume(e) {
  const out = el('output', {}, cfg.volume + '%');
  const s = el('input', { type: 'range', min: 0, max: 100, value: cfg.volume, 'aria-label': 'Volume', oninput: () => { cfg.volume = +s.value; out.textContent = cfg.volume + '%'; setVolume(); }, onchange: saveCfg });
  panelBox(e, el('div', { class: 'vol' }, s, out)); s.focus();
}
function calendar(e) {
  const now = new Date(); let y = now.getFullYear(), m = now.getMonth(); const box = el('div', { class: 'cal' });
  const draw = () => {
    const first = new Date(y, m, 1), lead = (first.getDay() + 6) % 7, days = new Date(y, m + 1, 0).getDate();
    const name = i => new Date(2024, 0, 1 + i).toLocaleDateString([], { weekday: 'narrow' });
    box.replaceChildren(el('header', {}, el('button', { class: 'pb', 'aria-label': 'Month before', onclick: () => { if (--m < 0) { m = 11; y--; } draw(); }, html: icon('left') }), el('b', {}, first.toLocaleDateString([], { month: 'long', year: 'numeric' })), el('button', { class: 'pb', 'aria-label': 'Month after', onclick: () => { if (++m > 11) { m = 0; y++; } draw(); }, html: icon('right') })),
      el('div', { class: 'days' }, [...Array(7).keys()].map(i => el('small', {}, name(i))), Array(lead).fill(0).map(() => el('span')), [...Array(days).keys()].map(i => el('span', { class: i + 1 === now.getDate() && m === now.getMonth() && y === now.getFullYear() ? 'today' : '' }, i + 1))));
  };
  draw(); panelBox(e, box);
}
// ------------------------------------------------------------- the windows from the keyboard, and as a list for a finger
// the last used first
const windowsByUse = () => [...Win.all].filter(w => !w.quiet && w.root.isConnected).sort((a, b) => b.root.style.zIndex - a.root.style.zIndex);
function windowList(x, y, opts) {
  const l = windowsByUse(); if (!l.length) { toast('No window is open.'); return null; }
  const m = popup(l.map(w => ({ label: w.title || 'Window', icon: w.icon, key: w.desk !== Win.desk ? `Workspace ${w.desk + 1}` : w.minimized ? 'Minimized' : '', run: () => w.focus(), x: () => w.close() })), x, y, 0, { ...opts, kind: 'wins', name: 'Windows' });
  m.wins = true; $('.mi', m).focus(); return m;
}
// Alt+Tab, which only a page in full screen gets, or Ctrl+Alt+Tab: the list stays as long as the keys are held
let switching = false;
function switchWindow(step) {
  let m = openMenus.find(m => m.wins); if (!m) { m = windowList(innerWidth / 2 - 150, innerHeight / 3); if (!m) return; if (!Win.active) step = 0; }
  const l = [...m.querySelectorAll('.mi')]; l[(l.indexOf(document.activeElement) + step + l.length) % l.length].focus(); switching = true;
}
addEventListener('keyup', e => { if (!switching || !/^(Control|Alt)/.test(e.key)) return; switching = false; const b = document.activeElement; if (b && b.closest('.wins')) b.click(); }, true);
addEventListener('keydown', e => {      // for the desktop itself
  if (e.altKey && e.code === 'Tab' && !e.metaKey) { e.preventDefault(); e.stopImmediatePropagation(); switchWindow(e.shiftKey ? -1 : 1); return; }
  if (e.ctrlKey && e.altKey && !e.shiftKey && !e.metaKey && !e.getModifierState('AltGraph')) {
    const w = Win.active, f = { KeyT: () => newShell(), KeyF: () => openFiles(HOME), KeyR: () => runDialog(), Escape: () => startMenu(), KeyD: () => showDesktop(), ArrowLeft: () => w && w.setState('left'), ArrowRight: () => w && w.setState('right'), ArrowUp: () => w && w.maximize(true), ArrowDown: () => w && (w.state === 'normal' ? w.minimize(true) : w.setState('normal')),
      KeyW: () => windowList(innerWidth / 2 - 150, innerHeight / 3), Space: () => w && w.menuHere(), KeyP: () => (w && !w.quiet ? w.task : $('#start')).focus(), PageUp: () => Win.goto(0), PageDown: () => Win.goto(1) }[e.code];
    if (f) { e.preventDefault(); e.stopImmediatePropagation(); f(); }
  }
}, true);
$('#panel').addEventListener('keydown', e => {      // arrow keys go along the panel, Esc back to the window
  if (e.key === 'Escape') return Win.refocus();
  const l = [...$('#panel').querySelectorAll('button:not(:disabled)')].filter(b => b.offsetWidth), i = l.indexOf(document.activeElement), to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: l.length - 1 }[e.key];
  if (to !== undefined && !e.ctrlKey && !e.altKey) { e.preventDefault(); l[(to + l.length) % l.length].focus(); }
});
space.addEventListener('pointerdown', e => { if (e.target === space || e.target.closest('#icons, #wall')) Win.none(); });
