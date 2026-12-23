// Programs: the menu, the things in the panel, and starting them.
const APPS = /*@apps*/[];
let has = {}, extra = [];              // what the machine offers beyond the list above: .desktop files
const known = APPS.flatMap(([, l]) => l);
const iconFor = a => a.pic || (a.pic = tile(a.i[0], a.i[1]));
const GROUPS = { Game: 'Play', Development: 'Work', Office: 'Work', Utility: 'Work', System: 'Work', Network: 'Work', Graphics: 'Work', AudioVideo: 'Work', Wine: 'Windows programs' };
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
  for (const a of list) if (a.ic && a.tried === undefined) { a.tried = true; fs.call('icon', a.ic).then(r => { const svg = r.data[0] === 60 || dec.decode(r.data.subarray(0, 5)) === '<?xml'; a.pic = `<img alt="" src="data:image/${svg ? 'svg+xml' : 'png'};base64,${base64(r.data)}">`; if (startOpen) drawStart(); for (const w of Win.all) if (w.app && !w.madeIcon && appOf(w.app) === a) { const v = dusk.views.get(w.id); if (!v || !v.pic) w.setIcon(a.pic); } }, () => {}); }
  extra = list; if (startOpen) drawStart();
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
const BUILTIN = { files: () => openFiles(HOME), terminal: () => newShell(), editor: () => openEditor(), web: () => openPreview(), settings: () => openSettings(), software: () => openSoftware(), monitor: () => openMonitor(), screen: () => openScreen() };

// ------------------------------------------------------------- the menu
let startOpen = false;
function startMenu(show = !startOpen) {
  const old = $('#menu'); if (old) old.remove();
  startOpen = show; $('#start').setAttribute('aria-expanded', show);
  if (!show) return;
  closeMenus();
  const find = el('input', { type: 'text', id: 'find', placeholder: 'Search programs, or type a command', spellcheck: false, autocomplete: 'off', oninput: () => drawStart() });
  const m = el('div', { id: 'menu' }, el('div', { class: 'findbox' }, el('span', { html: icon('search') }), find), el('div', { class: 'applist' }),
    el('div', { class: 'foot' }, el('span', { class: 'ver' }, `Vesper ${VERSION}`), el('button', { class: 'btn', onclick: () => { startMenu(false); fullPage(); }, html: icon('full') + 'Full screen' }), el('button', { class: 'btn', title: 'Keep the programs that are open in this browser, and go on later', onclick: () => { startMenu(false); sleep(); }, html: icon('moon') + 'Sleep' }), el('button', { class: 'btn', onclick: () => { startMenu(false); ctl('B'); }, html: icon('reload') + 'Restart' }), el('button', { class: 'btn', onclick: () => { startMenu(false); ctl('Q'); }, html: icon('power') + 'Shut down' })));
  m.addEventListener('keydown', e => {
    const l = [...m.querySelectorAll('.app')], i = l.indexOf(document.activeElement);
    if (e.key === 'Escape') { startMenu(false); $('#start').focus(); }
    else if (e.key === 'Enter' && document.activeElement === find) { if (l[0]) l[0].click(); }
    else if (['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      if (document.activeElement === find) { if (e.key !== 'ArrowDown') return; if (l[0]) l[0].focus(); }
      else { const r = l[i].getBoundingClientRect(), v = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0; let t = null, best = 1e9; if (!v) t = l[i + (e.key === 'ArrowRight' ? 1 : -1)]; else for (const x of l) { const q = x.getBoundingClientRect(), dy = (q.top - r.top) * v; if (dy > 4) { const d = dy * 4 + Math.abs(q.left - r.left); if (d < best) { best = d; t = x; } } } (t || find).focus(); }
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && document.activeElement !== find) { find.focus(); return; } else return;
    e.preventDefault();
  });
  app.append(m); drawStart(); find.focus(); if (guestReady) loadApps();
}
function drawStart() {
  const box = $('#menu .applist'), q = $('#find').value.trim().toLowerCase(); if (!box) return;
  const btn = a => el('button', { class: 'app', title: a.d || a.n, onclick: () => { startMenu(false); runApp(a); }, oncontextmenu: e => { e.preventDefault(); popup([{ label: 'Open', run: () => { startMenu(false); runApp(a); } }, a.h ? null : { label: 'Add to the desktop', icon: 'plus', run: () => pin(a) }], e.clientX, e.clientY); }, html: iconFor(a) }, el('span', {}, a.n, el('small', {}, a.d || '')));
  const groups = APPS.map(([g, l]) => [g, l.filter(a => !a.if || has[a.if])]), more = new Map();
  for (const a of extra) { if (a.hidden || known.some(k => k.x === a.id)) continue; const g = a.cats.map(c => GROUPS[c]).find(Boolean) || 'Work', t = groups.find(x => x[0] === g); more.set(a, 1); t[1].push(a); }
  const st = box.scrollTop;
  if (q) {
    const rank = a => { const n = a.n.toLowerCase(); return n.startsWith(q) ? 0 : n.includes(q) ? 1 : (a.d || '').toLowerCase().includes(q) || (a.t || a.g || a.exec || '').toLowerCase().includes(q) ? 2 : 9; };
    const l = groups.flatMap(g => g[1]).map(a => [rank(a), a]).filter(x => x[0] < 9).sort((a, b) => a[0] - b[0]).map(x => x[1]), cmd = $('#find').value.trim();
    box.replaceChildren(el('div', { class: 'apps' }, l.map(btn), el('button', { class: 'app', onclick: () => { startMenu(false); newShell(cmd + '; exec bash', cmd.split(' ')[0]); }, html: tile('terminal', 'ink') }, el('span', {}, 'Run “' + cmd + '”', el('small', {}, 'in a terminal')))));
  } else box.replaceChildren(...groups.filter(g => g[1].length).flatMap(([g, l]) => [el('h3', {}, g), el('div', { class: 'apps' }, l.map(btn))]));
  box.scrollTop = st;
}
const pin = a => fs.call('new', `${DESKTOP}/${a.n.replace(/\//g, '-')}.desktop`, `[Desktop Entry]\nType=Application\nName=${a.n}\nComment=${a.d || ''}\nExec=${a.exec || a.t || a.g || 'onscreen ' + a.s}\nIcon=${a.ic || ''}\nTerminal=${!!(a.t || a.term)}\n`).then(() => toast(`${a.n} is on the desktop`), e => toast(e.message, true));

function fullPage() {
  if (document.fullscreenElement) { document.exitFullscreen(); return; }
  document.documentElement.requestFullscreen().then(() => { if (navigator.keyboard && navigator.keyboard.lock) navigator.keyboard.lock().catch(() => {}); }, () => toast('The browser did not allow full screen.', true));
}

// ------------------------------------------------------------- the right end of the panel
const tray = $('#tray');
const pbtn = (id, label, ic, f) => el('button', { class: 'pb', id, title: label, 'aria-label': label, onclick: f, html: icon(ic) });
tray.append(
  el('button', { class: 'pb', id: 'meters', title: 'Load', 'aria-label': 'Load of the machine', onclick: () => openMonitor() }, el('canvas', { id: 'graph', width: 72, height: 40 }), el('span', { id: 'm-ram' }, '–')),
  pbtn('t-kbd', 'Keyboard', 'keyboard', () => { sink.focus(); if (navigator.virtualKeyboard) navigator.virtualKeyboard.show(); }),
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
  closeMenus(); const r = e.currentTarget.getBoundingClientRect(), m = el('div', { class: 'menu box', tabIndex: -1 }, kids);
  m.addEventListener('keydown', ev => { if (ev.key === 'Escape') closeMenus(); }); $('#layer').append(m); openMenus.push(m);
  m.style.left = clamp(r.right - m.offsetWidth, 6, innerWidth) + 'px'; m.style.top = r.top - m.offsetHeight - 8 + 'px'; return m;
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
addEventListener('keydown', e => {      // for the desktop itself
  if (e.ctrlKey && e.altKey && !e.shiftKey && !e.metaKey) {
    const f = { KeyT: () => newShell(), KeyF: () => openFiles(HOME), Escape: () => startMenu(), ArrowLeft: () => Win.active && Win.active.setState('left'), ArrowRight: () => Win.active && Win.active.setState('right'), ArrowUp: () => Win.active && Win.active.maximize(true), ArrowDown: () => Win.active && (Win.active.state === 'normal' ? Win.active.minimize(true) : Win.active.setState('normal')), Tab: () => { const l = [...Win.all].filter(w => !w.quiet).sort((a, b) => a.root.style.zIndex - b.root.style.zIndex); if (l[0]) l[0].focus(); } }[e.code];
    if (f) { e.preventDefault(); e.stopImmediatePropagation(); f(); }
  }
}, true);
space.addEventListener('pointerdown', e => { if (e.target === space || e.target.closest('#icons, #wall')) Win.none(); });
