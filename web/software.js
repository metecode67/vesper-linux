// Software: what can be installed, to look through, install, open, update and remove.  The whole list is in the machine, so searching
// needs no network.  Most of it comes from Nixpkgs by way of vpkg; ELSEWHERE has what is better taken from elsewhere.
const SHELF = [
  ['Internet', 'globe', 'chromium netsurf-browser=NetSurf thunderbird=Thunderbird hexchat=HexChat pidgin=Pidgin filezilla=FileZilla transmission_4-gtk=Transmission qbittorrent=qBittorrent wireshark=Wireshark'],
  ['Office', 'page', 'libreoffice=LibreOffice gnumeric=Gnumeric abiword=AbiWord evince=Evince mupdf=MuPDF zathura=Zathura xournalpp=Xournal++'],
  ['Graphics', 'image', 'gimp=GIMP inkscape=Inkscape krita=Krita darktable rawtherapee=RawTherapee feh gthumb=gThumb'],
  ['Sound and video', 'play', 'mpv vlc=VLC audacity=Audacity lmms=LMMS ardour=Ardour musescore=MuseScore'],
  ['Games', 'flame', 'superTuxKart=SuperTuxKart neverball=Neverball openarena=OpenArena teeworlds=Teeworlds armagetronad=Armagetron extremetuxracer=Extreme+Tux+Racer xmoto=X-Moto superTux=SuperTux wesnoth=Battle+for+Wesnoth openttd=OpenTTD warzone2100=Warzone+2100 freeciv=Freeciv hedgewars=Hedgewars pingus=Pingus chromium-bsu=Chromium+B.S.U. crawlTiles=Dungeon+Crawl gnome-chess=GNOME+Chess gnome-mines=GNOME+Mines aisleriot=AisleRiot'],
  ['Emulators', 'grid', 'dosbox=DOSBox scummvm=ScummVM gzdoom=GZDoom ironwail=Ironwail mgba=mGBA fceux=FCEUX mednafen=Mednafen retroarch=RetroArch'],
  ['Programming', 'chip', 'geany=Geany vscodium=VSCodium emacs=Emacs meld=Meld gitg sqlitebrowser=DB+Browser+for+SQLite godot=Godot nodejs=Node.js go=Go rustc=Rust gcc=GCC ruby=Ruby php=PHP ghc=Haskell'],
  ['Science', 'star', 'stellarium=Stellarium celestia=Celestia gnuplot octave=GNU+Octave maxima=Maxima R stockfish=Stockfish'],
  ['Windows', 'glass', 'webview2'],
  ['Fonts', 'pen', 'noto-fonts-monochrome-emoji=Noto+Emoji noto-fonts-color-emoji=Noto+Color+Emoji noto-fonts-cjk-sans=Noto+Sans+CJK noto-fonts=Noto+Fonts liberation_ttf=Liberation'],
].map(([n, ic, l]) => [n, ic, l.split(' ').map(x => x.split('=')).map(([id, t]) => [id, t && t.replace(/\+/g, ' ')])]);
const ELSEWHERE = [
  { id: 'chromium', title: 'Chromium', d: 'The complete web browser, for sites that the quick one of the desktop cannot show', prog: 'chromium', from: 'Alpine Linux', apk: true },
  { id: 'webview2', title: 'WebView2', d: 'Shows web pages inside of Windows programs. Many of them ask for it', prog: '', from: 'Microsoft, under its own licence', add: 'webview2 install', del: 'webview2 remove', size: '295 MB to load, 800 MB on the disk', if: 'wine' },
];
const softTitles = new Map([...SHELF.flatMap(x => x[2]).filter(x => x[1]), ...ELSEWHERE.map(p => [p.id, p.title])]), PROGRAMS = HOME + '/Programs';
const soft = { list: null, by: null, have: new Map(), jobs: new Map(), queue: [], free: 0 };
async function softIndex() {
  if (soft.list) return; const t = dec.decode(await fs.read('/usr/share/vesper/packages', 32 << 20));
  soft.list = [...ELSEWHERE.filter(p => !p.if || has[p.if]).map(p => ({ version: '', low: (p.id + ' ' + p.title + ' ' + p.d).toLowerCase(), ...p })), ...t.split('\n').filter(l => l && l[0] !== '#').map(l => { const [id, version, , prog, d] = l.split('\t'); return { id, version, prog, d: d || '', low: (id + ' ' + (d || '')).toLowerCase() }; }).filter(p => !ELSEWHERE.some(x => x.id === p.id))];
  soft.by = new Map();
  for (const p of soft.list) {
    p.lowerId = p.id.toLowerCase();
    p.penalty = /^(python|perl|haskell|lua|ocaml|ruby|emacs|vim)\S*(Packages|Plugins|-)/.test(p.id) ? 10 : 0;
    soft.by.set(p.id, p);
  }
}
async function softHave() {            // what is installed, and how much room is left
  const r = await fs.call('exec', '/', `vpkg installed; echo =; apk list -I ${ELSEWHERE.filter(p => p.apk).map(p => p.id).join(' ')} 2>/dev/null | cut -d' ' -f1; echo =; webview2 status 2>/dev/null`), [nix, apk, wv] = dec.decode(r.data).split(/^=$/m);
  soft.have = new Map(nix.split('\n').filter(Boolean).map(l => { const [id, v, p] = l.split('\t'); return [id, { version: (/-(\d.*)$/.exec(v) || [0, v])[1], programs: p.replace(/ and \d+ more$/, '').split(', ').filter(Boolean) }]; }));
  for (const l of (apk || '').trim().split('\n')) for (const p of ELSEWHERE) if (p.apk && l.startsWith(p.id + '-') && /^\d/.test(l.slice(p.id.length + 1))) soft.have.set(p.id, { version: l.slice(p.id.length + 1), programs: [p.prog] });
  if (/^[\d.]+$/.test((wv || '').trim())) soft.have.set('webview2', { version: wv.trim(), programs: [] });
  [soft.free, soft.all] = (await fs.call('space', '/')).text.split(' ').map(Number); await loadApps();
}
// installed in another version than the list of this Vesper has
const softOld = () => soft.by ? [...soft.have].filter(([id, h]) => { const p = soft.by.get(id); return p && p.version && p.version !== h.version; }).map(([id]) => id) : [];
const appImages = () => extra.filter(a => /^appimage-/.test(a.id)).map(a => ({ id: a.id, title: a.n, version: '', d: a.d || 'AppImage', app: a, file: (/"([^"]+)"/.exec(a.exec) || [])[1] || '', from: 'a file of yours' }));
const softApp = id => { const h = soft.have.get(id); return h && extra.find(a => !a.hidden && a.exec && h.programs.includes(a.exec.trim().split(/\s+/)[0].replace(/^"|"$/g, '').split('/').pop())); };
function softFind(q) {                 // the name counts more than the description
  const words = q.toLowerCase().split(/\s+/).filter(Boolean), out = [];
  const boundaries = words.map(x => new RegExp('\\b' + x.replace(/[^\w]/g, '\\$&')));
  for (const p of soft.list) {
    let s = 0; const id = p.lowerId;
    for (let i = 0; i < words.length; i++) {
      const x = words[i];
      if (!p.low.includes(x)) { s = -1; break; }
      s += id === x || p.prog === x ? 100 : id.startsWith(x) ? 40 : id.includes(x) ? 20 : boundaries[i].test(p.low) ? 8 : 2;
    }
    if (s > 0) out.push([s - id.length / 50 - p.penalty, p]);
  }
  return out.sort((a, b) => b[0] - a[0]).map(x => x[1]);
}
let softWin = null;
function openSoftware(q = '') {
  if (softWin) { softWin.focus(); if (q) softWin.find(q); return softWin; }
  const list = el('div', { class: 'softlist', role: 'listbox', tabIndex: 0, 'aria-label': 'Programs' }), info = el('div', { class: 'softinfo' }), stat = el('div', { class: 'fstatus two' }), nav = el('nav', { class: 'places', 'aria-label': 'Kinds of programs' }); let page = SHELF[0][0], shown = 100, at = null, rows = [];
  const find = el('input', { type: 'search', class: 'ffind', placeholder: 'Search 20,000 programs', 'aria-label': 'Search', spellcheck: false, autofocus: true, value: q, oninput: () => { shown = 100; at = null; draw(); list.scrollTop = 0; }, onkeydown: e => { if (e.key === 'ArrowDown') { list.focus(); if (!at && rows[0]) pick(rows[0]); e.preventDefault(); } } });
  const box = el('div', { class: 'files soft' }, el('div', { class: 'ftools' }, el('span', { html: icon('search') }), find, el('button', { class: 'btn', onclick: e => { const r = e.currentTarget.getBoundingClientRect(); popup([{ label: 'From your computer…', icon: 'upload', run: () => softFile() }, { label: 'From an address…', icon: 'globe', run: () => softAddress() }], r.left, r.bottom + 2); } }, 'Add a program…')), el('div', { class: 'fmain' }, nav, el('div', { class: 'fcol' }, list, info)), stat);
  const w = softWin = new Win({ title: 'Software', icon: tile('box', 'plum'), w: 860, h: 580, min: [320, 300], content: box, ondestroy: () => { softWin = null; } });
  const go = p => { page = p; find.value = ''; shown = 100; at = null; draw(); list.scrollTop = 0; }, name = p => p.title || softTitles.get(p.id) || p.id;
  const picture = p => { const app = p.app || softApp(p.id), e = el('span', { class: 'spic' }); e.innerHTML = app && app.pic || tile(name(p).replace(/[^a-z0-9]/gi, '').slice(0, 2), hueOf(p.id)); return e; };
  const b = (n, f, c = '') => el('button', { class: 'btn ' + c, onclick: f }, n), needs = p => p.apk || p.add ? !(cfg.wisp || cfg.relay) : false;
  const acts = p => {
    if (p.app) return [b('Open', () => runApp(p.app), 'main'), b('Remove', async () => { const r = await ask({ title: 'Remove', text: `Take “${p.title}” out of the menu?`, fields: [{ name: 'f', type: 'checkbox', label: `Delete the file as well: ${p.file}`, value: true }], buttons: ['Cancel', 'Remove'] }); if (r) guard(fs.sh(`appimage --remove ${sh(p.file)}${r.values.f ? `; rm -f ${sh(p.file)}` : ''}`).then(loadApps).then(() => { at = null; draw(); })); })];
    const have = soft.have.get(p.id), job = soft.jobs.get(p.id), app = softApp(p.id); if (job) return [job.bar = el('progress', job.all ? { max: job.all, value: job.got } : {}), job.txt = el('small', {}, job.text)];
    if (!have) return [needs(p) ? b('Set up a relay first', () => openSettings('net')) : b('Install', () => softRun(p, 'install'), 'main')];
    return [app ? b('Open', () => runApp(app), 'main') : have.programs.length ? b(p.apk ? 'Open' : 'Open in a terminal', () => { const n = have.programs.includes(p.prog) ? p.prog : have.programs.includes(p.id) ? p.id : have.programs[0]; if (p.apk) launch(n, name(p)); else inTerminal(n + '; exec bash', n); }, 'main') : null, softOld().includes(p.id) ? b('Update', () => softRun(p, 'install')) : null, b('Remove', () => softRun(p, 'remove'))];
  };
  const size = async (p, out) => {
    if (p.size) { out.textContent = p.size; return; } out.textContent = 'asking…'; const say = p.apk && needs(p) ? 'known once there is a relay' : 'the package server could not be reached';
    try {
      if (p.apk) { const t = dec.decode((await fs.call('exec', '/', `apk --wait 60 update -q 2>&1; apk --wait 60 add -s 2>&1 | tail -n 1; apk --wait 60 add -s ${sh(p.id)} 2>&1 | tail -n 1`)).data).match(/([\d.]+) (KiB|MiB|GiB) in/g).map(x => { const [, n, u] = /([\d.]+) (\w)/.exec(x); return n * { K: 2 ** 10, M: 2 ** 20, G: 2 ** 30 }[u]; }); if (t.length < 2) throw 0; out.textContent = p.size = `${mb(t[1] - t[0])} on the disk`; return; }
      const [load, disk] = dec.decode((await fs.call('exec', '/', `vpkg size ${sh(p.id)} 2>&1`)).data).trim().split(' ').map(Number); if (!(disk >= 0)) throw 0; out.textContent = `${mb(load)} to load, ${mb(disk)} on the disk${disk > soft.free && !(automatic() && disk < soft.free + 8e9) ? `. That does not fit, ${mb(soft.free)} are free: Settings, Machine` : ''}`;
    } catch { out.textContent = say; }
  };
  const pick = p => {
    at = p; for (const e of list.children) if (e.p) { const on = e.p.id === p.id; e.classList.toggle('on', on); e.setAttribute('aria-selected', on); if (on) e.scrollIntoView({ block: 'nearest' }); } info.hidden = false;
    const have = soft.have.get(p.id), out = el('dd', {}), row = (k, v) => v ? [el('dt', {}, k), typeof v === 'string' ? el('dd', {}, v) : v] : null;
    info.replaceChildren(picture(p), el('div', { class: 'sabout' }, el('h3', {}, name(p)), el('p', {}, p.d), el('dl', {}, row('Version', [p.version, have && have.version !== p.version ? `${have.version}${p.version ? ' is installed' : ''}` : ''].filter(Boolean).join(', ')), p.app ? row('File', p.file) : have ? row('Programs', have.programs.join(', ')) : row('Size', out), row('From', p.from || 'Nixpkgs, checked against its signature'), p.id !== name(p) && !p.app ? row('Package', p.id) : null)), el('div', { class: 'sact' }, acts(p)));
    if (!have && !p.app) size(p, out);
  };
  const line = p => {
    const have = p.app || soft.have.has(p.id), job = soft.jobs.get(p.id), r = el('div', { class: 'srow' + (at && at.id === p.id ? ' on' : ''), role: 'option', onclick: () => pick(p), ondblclick: () => { const x = $('.sact .btn', info); if (x) x.click(); } }, picture(p), el('b', {}, name(p)), el('span', { class: 'sver' }, have && !p.app ? soft.have.get(p.id).version : p.version), el('span', { class: 'sdesc' }, p.d), el('span', { class: 'shave' }, job ? 'working…' : softOld().includes(p.id) ? 'update' : have ? 'installed' : '')); r.p = p; return r;
  };
  list.addEventListener('keydown', e => { const i = rows.findIndex(p => at && p.id === at.id), n = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: rows.length - 1, PageDown: i + 10, PageUp: i - 10 }[e.key]; if (n !== undefined) { e.preventDefault(); const p = rows[clamp(n, 0, rows.length - 1)]; if (p) pick(p); } else if (e.key === 'Enter') { const x = $('.sact .btn', info); if (x) x.click(); } });
  const draw = () => {
    const old = softOld(), ai = appImages(), side = (id, n, ic) => { const x = el('button', { class: 'place' + (!find.value && page === id ? ' on' : ''), onclick: () => go(id), html: icon(ic) }); x.append(el('span', {}, n)); return x; };
    nav.replaceChildren(el('h4', {}, 'Kinds'), ...SHELF.filter(x => x[0] !== 'Windows' || has.wine).map(([n, ic]) => side(n, n, ic)), el('h4', {}, 'On this machine'), side('', `Installed (${soft.have.size})`, 'check'), side('*old', `Updates (${old.length})`, 'reload'), side('*ai', `AppImages (${ai.length})`, 'cube'));
    if (!soft.list) { list.replaceChildren(el('p', { class: 'note' }, 'Reading the list…')); info.hidden = true; return; }
    const known = id => soft.by.get(id) || { id, version: '', d: '', prog: '' }, l = find.value.trim() ? softFind(find.value) : page === '*ai' ? ai : page === '*old' ? old.map(known) : page ? SHELF.find(x => x[0] === page)[2].map(x => soft.by.get(x[0])).filter(Boolean) : [...soft.have.keys()].map(known);
    rows = l.slice(0, shown); list.replaceChildren(...rows.map(line), ...(l.length > shown ? [el('button', { class: 'btn smore', onclick: () => { shown += 200; draw(); } }, `${(l.length - shown).toLocaleString()} more`)] : []), ...(l.length ? [] : [el('p', { class: 'note' }, find.value ? 'Nothing has that in its name or description.' : page === '*old' ? 'Everything is as new as the list.' : page === '*ai' ? 'An AppImage is a whole program in one file. Add one from your computer or from an address, with the button above.' : 'Nothing is installed yet.')]));
    if (at && rows.some(p => p.id === at.id)) pick(rows.find(p => p.id === at.id)); else { at = null; info.hidden = true; }
    stat.replaceChildren(el('span', {}, `${l.length.toLocaleString()} program${l.length === 1 ? '' : 's'}${old.length && page === '*old' ? '' : ''}`), el('span', {}, soft.free ? `Free space: ${mb(soft.free)}` : '')); if (old.length > 1 && page === '*old' && !find.value) list.append(el('button', { class: 'btn main smore', onclick: () => { for (const id of old) softRun(known(id), 'install'); } }, 'Update all'));
  };
  w.redraw = draw; w.find = q => { find.value = q; at = null; draw(); const p = rows.find(p => p.id === q) || rows[0]; if (p) pick(p); }; draw(); softIndex().then(draw).then(softHave).then(() => q ? w.find(q) : draw()).catch(e => toast(e.message, true)); return w;
}
// a program in a file: an AppImage goes into the menu, the others are opened as in the file manager
async function softAdd(path) {
  const x = extOf(path); if (x === 'appimage') { await fs.sh(`chmod +x ${sh(path)} && appimage --add ${sh(path)} 2>&1`); await loadApps(); const a = appImages().find(a => a.file === path); toast([`${a ? a.title : baseOf(path)} is in the menu. `, a ? el('button', { class: 'btn', onclick: () => runApp(a.app) }, 'Open') : '']); if (softWin) softWin.redraw(); return; }
  if (['exe', 'msi', 'jar', 'bat'].includes(x)) { const [e] = await fs.stat(path); e.name = baseOf(path); openPath(path, e); return; }
  toast(`${baseOf(path)} is in ${dirOf(path)}. It is not a kind of program that Vesper can install; AppImages, .exe, .msi and .jar work.`, true);
}
function softFile() {
  const i = el('input', { type: 'file', multiple: true, onchange: () => guard((async () => { await fs.call('mkdirs', PROGRAMS); for (const f of i.files) { const p = `${PROGRAMS}/${f.name}`; await new Promise((ok, no) => { feed.push({ file: f, path: p, done: e => e ? no(new Error(e)) : ok() }); pushFeed(); }); await softAdd(p); } })()) }); i.click();
}
async function softAddress() {
  const r = await ask({ title: 'Add a program', text: 'The address of an AppImage, or of a Windows or Java program:', fields: [{ name: 'u', label: 'Address', value: 'https://' }], buttons: ['Cancel', 'Get it'] }); if (!r || !/^https?:\/\/./.test(r.values.u.trim())) return;
  const t = toast('Asking…'); t.classList.add('stay'); try { const a = await webGet(r.values.u.trim(), { dir: PROGRAMS, onprogress: (n, all, name) => { t.textContent = `${name}: ${mb(n)}${all > 0 ? ' of ' + mb(all) : ''}`; } }); if (!a.file) throw new Error(a.status === 502 ? 'That site does not let web pages read it. This takes a relay: Settings, Network' : a.status >= 400 ? `The site answered with error ${a.status}` : 'There is a web page at this address, not a program'); await softAdd(a.file); } catch (e) { toast(e.message, true); } finally { t.remove(); }
}
// one after the other, because they share their parts
function softRun(p, how) {
  if (soft.jobs.has(p.id)) return; const again = () => { if (softWin) softWin.redraw(); };
  soft.jobs.set(p.id, { text: 'Waiting', got: 0, all: 0 }); soft.queue.push([p, how]); again(); if (soft.busy) return; soft.busy = true;
  (async () => {
    for (let x; x = soft.queue.shift();) {
      const [p, how] = x, job = soft.jobs.get(p.id); let err = '', rest = ''; job.text = how === 'install' ? 'Looking up' : 'Removing'; again();
      const say = t => { job.text = t; if (job.txt) job.txt.textContent = t; if (job.bar && job.all) { job.bar.max = job.all; job.bar.value = job.got; } };
      try {
        const cmd = p.apk ? how === 'install' ? `apk --wait 120 add --progress-fd 1 ${sh(p.id)} 2>&1` : `apk --wait 120 del ${sh(p.id)} 2>&1` : p.add ? `${how === 'install' ? p.add : p.del} 2>&1` : `VPKG_PAGE=1 vpkg ${how} ${sh(p.id)} 2>&1`, r = await fs.call('exec', '/', cmd, { onpart: d => { const l = (rest + dec.decode(d)).split('\n'); rest = l.pop(); for (const s of l) { const m = /^@ (\d+) (\d+)$/.exec(s) || p.apk && /^(\d+)\/(\d+)$/.exec(s.trim()); if (m) { job.got = +m[1]; job.all = +m[2]; say(p.apk ? `${Math.round(job.got / job.all * 100)} %` : `${mb(job.got)} of ${mb(job.all)}`); } else { err = s.replace(/\x1b\[[0-9;]*[a-zA-Z]|\r/g, '').trim() || err; if (p.add) say(err.slice(0, 60)); } } } });
        if (+r.text) throw new Error((rest || err || 'it failed').replace(/\x1b\[[0-9;]*[a-zA-Z]|\r/g, '').trim());
        soft.jobs.delete(p.id); await softHave(); const app = softApp(p.id);
        if (how === 'install') toast(['', el('b', {}, p.title || softTitles.get(p.id) || p.id), ' is installed. ', app ? el('button', { class: 'btn', onclick: () => runApp(app) }, 'Open') : '']);
      } catch (e) { soft.jobs.delete(p.id); if (e.message === GONE) { soft.queue = []; break; } toast(`${p.title || p.id}: ${e.message}`, true); }
      again();
    }
    soft.busy = false;
  })();
}
