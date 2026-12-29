// Windows programs: starting one, and a window with those that are installed or open, and their settings.  What a file is, filesd says (distro/src/winpe.h).
const DRIVE = HOME + '/.wine/drive_c', winTile = () => tile('glass', 'wine');
const winLook = async path => { const f = dec.decode((await fs.call('winapp', path)).data).split('\0'), [bad, bits, con, net] = f[0].split(' ').map(Number); return { bad, bits, console: !!con, net: !!net, kind: f[1], name: f[2], company: f[3], version: f[4], path: f[5], why: f[6] }; };
// A program that cannot run is explained, one for the command line gets a terminal, and all others open their windows by themselves
async function runWindows(path, { name = baseOf(path).replace(/\.lnk$/i, ''), cwd = dirOf(path) } = {}) {
  const l = await winLook(path).catch(() => null);
  if (l && l.bad) {
    const more = l.kind === 'dos' ? 'dosbox' : l.net ? '' : null, r = await ask({ title: l.bad === 1 ? `${name} cannot start` : `${name} lacks something`, text: l.why.split('\n'), icon: winTile(), buttons: l.bad === 2 ? ['Cancel', 'Start it anyway'] : more === null ? ['OK'] : ['Close', 'Look in Software'] });
    if (l.bad === 1) { if (r && more !== null) openSoftware(more); return; } if (!r) return;
  }
  if (l && l.console) return inTerminal(`wine ${sh(path)}; exec bash`, name, cwd);
  launch(`wine ${sh(path)}`, name, cwd);
}

// ------------------------------------------------------------- settings: Wine keeps them in its registry
const WINVER = [['', 'As usual (Windows 10)'], ['win11', 'Windows 11'], ['win81', 'Windows 8.1'], ['win7', 'Windows 7'], ['vista', 'Windows Vista'], ['winxp', 'Windows XP'], ['win2k', 'Windows 2000'], ['win98', 'Windows 98'], ['win95', 'Windows 95']];
const WINSCREEN = [['', 'Windows of their own'], ['640x480', 'One window of 640 × 480'], ['800x600', 'One window of 800 × 600'], ['1024x768', 'One window of 1024 × 768'], ['1280x720', 'One window of 1280 × 720'], ['1600x900', 'One window of 1600 × 900']];
const winSaid = new Map();              // what was changed here: the file follows half a minute later
async function winRegistry() {
  const t = dec.decode(await fs.read(HOME + '/.wine/user.reg', 8 << 20).catch(() => new Uint8Array(0))), all = new Map(); let k = '';
  for (const l of t.split('\n')) { let m; if (l[0] === '[') k = l.slice(1, l.lastIndexOf(']')).replace(/\\\\/g, '\\').toLowerCase(); else if (l[0] === '"' && /^software\\wine(\\(explorer|appdefaults\\[^\\]+)(\\|$)|$)|^control panel\\desktop$/.test(k) && (m = /^"([^"]+)"=(?:"(.*)"|dword:([0-9a-f]+))$/.exec(l.trimEnd()))) all.set(`${k}|${m[1].toLowerCase()}`, m[3] ? String(parseInt(m[3], 16)) : m[2]); }
  for (const [n, v] of winSaid) all.set(n, v); return (key, name) => all.get(`${key}|${name}`.toLowerCase()) || '';
}
async function winSettings(exe, title = exe, bits = 32) {
  const get = await winRegistry(), W = 'Software\\Wine', own = exe ? `${W}\\AppDefaults\\${exe}` : W, is = get(own + '\\Explorer', 'Desktop'), desk = is || (exe ? title.replace(/[^\p{L}\p{N} ._-]/gu, '') : 'Default'), size = is && get(W + '\\Explorer\\Desktops', is), ver = get(own, 'Version').replace('winxp64', 'winxp'), dpi = get('Control Panel\\Desktop', 'LogPixels') || '96';
  const add = (l, v) => l.some(x => x[0] === v) ? l : [...l, [v, v]];
  const r = await ask({ title: exe ? `Settings of ${title}` : 'Settings of Windows programs', icon: winTile(), text: exe ? 'Old games often want a small screen of their own, and some programs a certain version of Windows.' : 'For all Windows programs. One program can have others: choose it in the list.', buttons: ['Cancel', 'Save'], fields: [{ name: 'ver', label: 'Version of Windows', options: add(WINVER.map(x => !exe || x[0] ? x : ['', 'The same as for all others']), ver), value: ver }, { name: 'size', label: 'Its windows', options: add(WINSCREEN.map(x => x[0] ? x : ['', 'On the desktop, like others']), size), value: size }, ...(exe ? [] : [{ name: 'dpi', label: 'Size of letters and buttons', options: add([['96', '100 %'], ['120', '125 %'], ['144', '150 %'], ['192', '200 %']], dpi), value: dpi }])] });
  if (!r) return; const v = r.values, x = v.ver === 'winxp' && (bits === 64 || !exe) ? 'winxp64' : v.ver, q = s => s.replace(/[\\"]/g, '\\$&'), line = (n, s) => s ? `"${n}"="${q(s)}"` : `"${n}"=-`;
  const reg = ['REGEDIT4', '', `[HKEY_CURRENT_USER\\${own}]`, line('Version', x), '', `[HKEY_CURRENT_USER\\${own}\\Explorer]`, line('Desktop', v.size && desk), ...(v.size ? ['', `[HKEY_CURRENT_USER\\${W}\\Explorer\\Desktops]`, line(desk, v.size)] : []), ...(v.dpi ? ['', '[HKEY_CURRENT_USER\\Control Panel\\Desktop]', `"LogPixels"=dword:${(+v.dpi).toString(16).padStart(8, '0')}`] : []), ''].join('\r\n');
  const f = '/tmp/settings.reg'; try { await fs.sh(`printf %s ${sh(reg)} > ${f}; wine regedit /S ${f} && rm -f ${f}`); } catch (e) { toast(`The settings could not be saved: ${e.message}`, true); return; }
  for (const [k, n, s] of [[own, 'Version', x], [own + '\\Explorer', 'Desktop', v.size && desk], [W + '\\Explorer\\Desktops', desk, v.size], ...(v.dpi ? [['Control Panel\\Desktop', 'LogPixels', v.dpi]] : [])]) winSaid.set(`${k}|${n}`.toLowerCase(), s);
  toast(exe ? `Saved. ${title} uses them when it starts the next time.` : 'Saved. Programs use them when they start the next time.');
}

// ------------------------------------------------------------- the window
let winWin = null;
const WINBACK = /^(wine\w*|services|winedevice|plugplay|svchost|rpcss|explorer|keep|conhost|start|winemenubuilder|mscorsvw|rundll32|tabtip|wineboot|regedit)(\.exe)?$/i;    // what Wine runs for itself
const winUnix = s => /^c:/i.test(s) ? DRIVE + s.slice(2).replace(/\\/g, '/') : /^z:/i.test(s) ? s.slice(2).replace(/\\/g, '/') : s[0] === '/' ? s : '';
async function winOpen() {              // the Windows programs that run: their process, file and memory
  const f = dec.decode((await fs.call('procs')).data).split('\0'), l = [];
  for (let i = 1; i + 3 <= f.length; i += 3) { const m = /^(?:\S*\/wine(?:-preloader)? )?(.*?([^\\/]+\.exe))(?:\s|"|$)/i.exec(f[i + 2]), [pid, , , , , , kb] = f[i].split(' '); if (m && !WINBACK.test(m[2])) l.push({ pid: +pid, exe: m[2], path: winUnix(m[1].replace(/^"/, '')), mem: kb * 1024 }); }
  return l;
}
function openWindowsPrograms() {
  if (winWin) { winWin.focus(); return winWin; }
  const list = el('div', { class: 'softlist', role: 'listbox', tabIndex: 0, 'aria-label': 'Windows programs' }), info = el('div', { class: 'softinfo', hidden: true }), stat = el('div', { class: 'fstatus two' }), b = (n, f, c = '') => el('button', { class: 'btn ' + c, onclick: f }, n), at_ = e => e.currentTarget.getBoundingClientRect();
  let open = [], rows = [], at = null, timer = 0, was = '';
  const endAll = b('End all', async () => { if (!await ask({ title: 'End all Windows programs?', text: 'What is not saved in them is lost.', buttons: ['Cancel', 'End them'], danger: true, parent: w })) return; await fs.sh('wineserver -k').catch(() => {}); setTimeout(look, 300); });
  const box = el('div', { class: 'files soft winprogs' }, el('div', { class: 'ftools', style: 'flex-wrap: wrap' }, b('Open a program…', e => { const r = at_(e); popup([{ label: 'From your computer…', icon: 'upload', run: () => softFile() }, { label: 'From an address…', icon: 'globe', run: () => softAddress() }, { label: 'From this machine…', icon: 'folder', run: () => openFiles(HOME) }], r.left, r.bottom + 2); }), b('Drive C:', () => openFiles(DRIVE)), b('Remove programs…', () => launch('wine uninstaller', 'Remove programs')), b('Settings…', () => winSettings()), endAll), list, info, stat);
  const w = winWin = new Win({ title: 'Windows Programs', icon: winTile(), w: 720, h: 500, min: [320, 300], content: box, ondestroy: () => { winWin = null; clearTimeout(timer); } });
  const pic = p => { const e = el('span', { class: 'spic' }); e.innerHTML = p.app ? p.app.exec ? p.app.pic || winTile() : iconFor(p.app) : winTile(); return e; };
  const end = async p => {              // Wine ends a program itself when it is asked to; one that does not even do that is cut off
    for (const x of p.open) await fs.call('end', x.pid, 15).catch(() => {}); await new Promise(ok => setTimeout(ok, 700));
    const still = await winOpen().catch(() => []); for (const x of p.open) if (still.some(y => y.pid === x.pid)) await fs.call('end', x.pid, 9).catch(e => toast(`${p.title}: ${e.message}`, true)); look();
  };
  const keep = p => guard(fs.sh(`mkdir -p ~/.local/share/applications; printf %s ${sh(`[Desktop Entry]\nType=Application\nName=${p.title}\nExec=wine ${sh(p.file).replace(/%/g, "%''")}\nIcon=${p.file}\nPath=${dirOf(p.file)}\nCategories=Wine;\nStartupWMClass=${baseOf(p.file)}\n`)} > ~/.local/share/applications/${sh('win-' + baseOf(p.file) + '.desktop')}`).then(loadApps).then(look).then(() => toast(`${p.title} is in the menu.`)));
  const pick = async p => {
    at = p.id; for (const e of list.children) if (e.p) { const on = e.p === p; e.classList.toggle('on', on); e.setAttribute('aria-selected', on); if (on) e.scrollIntoView({ block: 'nearest' }); }
    if (p.file && !p.about) p.about = await winLook(p.file).catch(() => ({})); if (at !== p.id) return; const a = p.about || {}, row = (k, v) => v ? [el('dt', {}, k), el('dd', {}, v)] : null, file = a.path || p.file, exe = file && /\.exe$/i.test(file) ? baseOf(file) : '';
    const acts = [p.open.length ? null : b('Open', () => p.app ? runApp(p.app) : runWindows(p.file), 'main'), p.open.length ? b('End', () => end(p), 'danger') : null, exe ? b('Settings…', () => winSettings(exe, p.title, a.bits)) : null, exe && file[0] === '/' ? b('Show the file', () => openFiles(dirOf(file))) : null, !p.app && exe ? b('Keep in the menu', () => keep(p)) : null];
    info.hidden = false; info.replaceChildren(pic(p), el('div', { class: 'sabout' }, el('h3', {}, p.title), el('p', {}, p.d || (a.name !== p.title && a.name) || ''), el('dl', {}, row('From', a.company), row('Version', a.version), row('Kind', a.bits ? `${a.bits} bits${a.console ? ', for the command line' : ''}` : ''), row('File', file), row('Memory', p.open.length ? mb(p.open.reduce((n, x) => n + x.mem, 0)) : ''), row('Trouble', a.why))), el('div', { class: 'sact' }, acts));
  };
  const line = p => { const r = el('div', { class: 'srow' + (at === p.id ? ' on' : ''), role: 'option', 'aria-selected': at === p.id, onclick: () => pick(p), ondblclick: () => p.app ? runApp(p.app) : pick(p) }, pic(p), el('b', {}, p.title), el('span', { class: 'sver' }, p.folder), el('span', { class: 'sdesc' }, p.d), el('span', { class: 'shave' }, p.open.length ? 'open' : '')); r.p = p; return r; };
  list.addEventListener('keydown', e => { const i = rows.findIndex(p => p.id === at), n = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: rows.length - 1 }[e.key]; if (n !== undefined) { e.preventDefault(); const p = rows[clamp(n, 0, rows.length - 1)]; if (p) pick(p); } else if (e.key === 'Enter') { const x = $('.sact .btn', info); if (x) x.click(); } });
  const draw = () => {
    const left = new Set(open), take = exe => { const l = open.filter(x => exe && x.exe.toLowerCase() === exe.toLowerCase()); for (const x of l) left.delete(x); return l; };
    const mine = extra.filter(a => !a.hidden && (a.id.startsWith('win:') || a.cats.includes('Wine') && /^wine /.test(a.exec))).map(a => ({ id: a.id, title: a.n, d: a.d, folder: a.id.startsWith('win:') ? a.id.slice(4).split('/').slice(1, -1).pop() || '' : '', app: a, file: a.ic, open: take(a.wm) }));
    const others = APPS.filter(a => a.c === 'win' && a.g).map(a => ({ id: a.g, title: a.n, d: a.d, folder: '', app: a, open: take(a.g.slice(5) + '.exe') }));
    const loose = [...left].map(x => ({ id: x.path + x.pid, title: x.exe.replace(/\.exe$/i, ''), d: x.path, folder: '', file: x.path, open: [x] }));
    rows = [...loose, ...mine.sort((a, b) => collate(a.title, b.title)), ...others]; const now = JSON.stringify(rows.map(p => [p.id, p.title, p.open.map(x => x.pid), !!(p.app && p.app.pic)]));
    stat.replaceChildren(el('span', {}, `${mine.length} installed, ${open.length} open`), el('span', {}, coarse.matches ? '' : 'Double-click opens a program')); endAll.disabled = !open.length; if (now === was) return; was = now;
    list.replaceChildren(...rows.map(line), ...(mine.length ? [] : [el('p', { class: 'note' }, 'Nothing is installed yet. Open the installer of a program, or a program that needs none: 32 and 64-bit ones run, up to Direct3D 11.')])); const p = rows.find(p => p.id === at); if (p) pick(p); else { at = null; info.hidden = true; }
  };
  const look = async () => { clearTimeout(timer); if (w.gone) return; if (!document.hidden && !w.minimized) { open = await winOpen().catch(() => open); if (w.gone) return; draw(); } timer = setTimeout(look, 2500); };
  w.redraw = draw; w.look = look; draw(); loadApps().then(look); return w;
}
APPS.push({ n: 'Windows Programs', d: 'Installed ones, their settings, and drive C:', h: 'windows', i: ['glass', 'wine'], if: 'wine', c: 'win' }); BUILTIN.windows = () => openWindowsPrograms();
queueMicrotask(() => Object.assign(window.vesper, { runWindows, openWindowsPrograms }));
