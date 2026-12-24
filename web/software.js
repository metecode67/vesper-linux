// Software: what vpkg offers, to look through, install, open and remove.  The whole list is in the machine, so searching needs no network.
const SHELF = [
  ['Games', 'flame', 'superTuxKart neverball openarena teeworlds armagetronad extremetuxracer xmoto superTux wesnoth openttd warzone2100 freeciv hedgewars pingus chromium-bsu crawlTiles gnome-chess gnome-mines aisleriot'],
  ['Retro', 'grid', 'dosbox scummvm gzdoom ironwail mgba fceux mednafen retroarch'],
  ['Pictures', 'image', 'gimp inkscape krita darktable rawtherapee feh gthumb'],
  ['Sound and video', 'play', 'mpv vlc audacity lmms ardour musescore'],
  ['Office', 'page', 'libreoffice gnumeric abiword evince mupdf zathura xournalpp'],
  ['Internet', 'globe', 'netsurf-browser chromium thunderbird hexchat pidgin filezilla transmission_4-gtk qbittorrent wireshark'],
  ['Development', 'chip', 'geany vscodium emacs meld gitg sqlitebrowser godot nodejs go rustc gcc ruby php ghc'],
  ['Science', 'star', 'stellarium celestia gnuplot octave maxima R stockfish'],
  ['Fonts', 'pen', 'noto-fonts-monochrome-emoji noto-fonts-color-emoji noto-fonts-cjk-sans noto-fonts liberation_ttf'],
];
const soft = { list: null, by: null, have: new Map(), jobs: new Map(), queue: [], free: 0 };
async function softIndex() {
  if (soft.list) return; const t = dec.decode(await fs.read('/usr/share/vesper/packages', 32 << 20));
  soft.list = t.split('\n').filter(l => l && l[0] !== '#').map(l => { const [id, version, , prog, d] = l.split('\t'); return { id, version, prog, d: d || '', low: (id + ' ' + (d || '')).toLowerCase() }; }); soft.by = new Map(soft.list.map(p => [p.id, p]));
}
async function softHave() {            // what is installed, and how much room is left
  const r = await fs.call('exec', '/', 'vpkg installed'); soft.have = new Map(dec.decode(r.data).split('\n').filter(Boolean).map(l => { const [id, v, p] = l.split('\t'); return [id, { version: v, programs: p.replace(/ and \d+ more$/, '').split(', ').filter(Boolean) }]; }));
  soft.free = +(await fs.call('space', '/')).text.split(' ')[0]; await loadApps();
}
const softApp = id => { const h = soft.have.get(id); return h && extra.find(a => !a.hidden && a.exec && h.programs.includes(a.exec.trim().split(/\s+/)[0].replace(/^"|"$/g, '').split('/').pop())); };
function softFind(q) {                 // the name counts more than the description
  const w = q.toLowerCase().split(/\s+/).filter(Boolean), out = [];
  for (const p of soft.list) { let s = 0; const id = p.id.toLowerCase(); for (const x of w) { const i = p.low.indexOf(x); if (i < 0) { s = -1; break; } s += id === x || p.prog === x ? 100 : id.startsWith(x) ? 40 : id.includes(x) ? 20 : new RegExp('\\b' + x.replace(/[^\w]/g, '\\$&')).test(p.low) ? 8 : 2; } if (s > 0) out.push([s - id.length / 50 - (/^(python|perl|haskell|lua|ocaml|ruby|emacs|vim)\S*(Packages|Plugins|-)/.test(p.id) ? 10 : 0), p]); }
  return out.sort((a, b) => b[0] - a[0]).map(x => x[1]);
}
let softWin = null;
function openSoftware(q = '') {
  if (softWin) { softWin.focus(); return softWin; }
  const list = el('div', { class: 'softlist' }), stat = el('div', { class: 'fstatus' }), nav = el('nav', { class: 'places', 'aria-label': 'Kinds of programs' }); let page = 'Games', shown = 60;
  const find = el('input', { type: 'search', class: 'ffind', placeholder: 'Search 20,000 programs', 'aria-label': 'Search', spellcheck: false, autofocus: true, value: q, oninput: () => { shown = 60; draw(); list.scrollTop = 0; } });
  const box = el('div', { class: 'files soft' }, el('div', { class: 'ftools' }, find), el('div', { class: 'fmain' }, nav, list), stat);
  const w = softWin = new Win({ title: 'Software', icon: tile('box', 'plum'), w: 820, h: 560, min: [320, 260], content: box, ondestroy: () => { softWin = null; } });
  const go = p => { page = p; find.value = ''; shown = 60; draw(); list.scrollTop = 0; };
  const row = p => {
    const have = soft.have.get(p.id), job = soft.jobs.get(p.id), app = softApp(p.id), b = (n, f, c = '') => el('button', { class: 'btn ' + c, onclick: e => { e.stopPropagation(); f(e.currentTarget); } }, n), pic = el('span', { class: 'spic' }); pic.innerHTML = app && app.pic || tile(p.id.replace(/[^a-z0-9]/gi, '').slice(0, 2), hueOf(p.id));
    const acts = job ? [job.bar = el('progress', job.all ? { max: job.all, value: job.got } : {}), job.txt = el('small', {}, job.text)] : have ? [app ? b('Open', () => runApp(app), 'main') : have.programs.length ? b('Open', () => { const n = have.programs.includes(p.prog) ? p.prog : have.programs.includes(p.id) ? p.id : have.programs[0]; inTerminal(n + '; exec bash', n); }, 'main') : null, b('Remove', () => softRun(p, 'remove'))] : [b('Install', () => softRun(p, 'install'), 'main')];
    const r = el('div', { class: 'srow', tabIndex: 0, onclick: () => more(p, r) }, pic, el('div', { class: 'stext' }, el('b', {}, p.id), el('small', {}, p.version), el('p', {}, p.d)), el('div', { class: 'sact' }, acts)); return r;
  };
  const more = async (p, r) => {       // what it would cost
    if ($('.sinfo', r) || soft.jobs.has(p.id)) return; const i = el('p', { class: 'sinfo' }, soft.have.has(p.id) ? `Programs: ${soft.have.get(p.id).programs.join(', ') || 'none'}` : 'Asking how large it is…'); $('.stext', r).append(i); if (soft.have.has(p.id)) return;
    try { const [load, disk] = dec.decode((await fs.call('exec', '/', `vpkg size ${sh(p.id)} 2>&1`)).data).trim().split(' ').map(Number); if (!(disk >= 0)) throw 0; i.textContent = `${mb(load)} to load, ${mb(disk)} on the disk${disk > soft.free ? `. That does not fit: ${mb(soft.free)} are free. The disk can be made larger in Settings, Machine` : ''}.`; } catch { i.textContent = 'The package server could not be reached.'; }
  };
  const draw = () => {
    nav.replaceChildren(...SHELF.map(([n, ic]) => { const b = el('button', { class: 'place' + (!find.value && page === n ? ' on' : ''), onclick: () => go(n), html: icon(ic) }); b.append(el('span', {}, n)); return b; }), el('h4', {}, 'On this machine'), (() => { const b = el('button', { class: 'place' + (!find.value && page === '' ? ' on' : ''), onclick: () => go(''), html: icon('check') }); b.append(el('span', {}, `Installed (${soft.have.size})`)); return b; })());
    if (!soft.list) { list.replaceChildren(el('p', { class: 'note' }, 'Reading the list…')); return; }
    const l = find.value.trim() ? softFind(find.value) : page ? SHELF.find(x => x[0] === page)[2].split(' ').map(id => soft.by.get(id)).filter(Boolean) : [...soft.have.keys()].map(id => soft.by.get(id) || { id, version: '', d: '', prog: '' });
    list.replaceChildren(...l.slice(0, shown).map(row), ...(l.length > shown ? [el('button', { class: 'btn smore', onclick: () => { shown += 100; draw(); } }, `${l.length - shown} more`)] : []), ...(l.length ? [] : [el('p', { class: 'note' }, find.value ? 'Nothing has that in its name or description.' : 'Nothing is installed yet.')]));
    stat.textContent = `${find.value ? `${l.length.toLocaleString()} found  ·  ` : ''}${mb(soft.free)} free on the disk  ·  from Nixpkgs, every part is checked against a signature`;
  };
  w.redraw = draw; draw(); softIndex().then(draw).then(softHave).then(draw).catch(e => toast(e.message, true)); return w;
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
        const r = await fs.call('exec', '/', `VPKG_PAGE=1 vpkg ${how} ${sh(p.id)} 2>&1`, { onpart: d => { const l = (rest + dec.decode(d)).split('\n'); rest = l.pop(); for (const s of l) { const m = /^@ (\d+) (\d+)$/.exec(s); if (m) { job.got = +m[1]; job.all = +m[2]; say(`${mb(job.got)} of ${mb(job.all)}`); } else err = s.replace(/\x1b\[[0-9;]*[a-zA-Z]|\r/g, '').trim() || err; } } });
        if (+r.text) throw new Error((rest || err || 'it failed').replace(/\x1b\[[0-9;]*[a-zA-Z]|\r/g, '').trim());
        soft.jobs.delete(p.id); await softHave(); const app = softApp(p.id);
        if (how === 'install') toast(['', el('b', {}, p.id), ' is installed. ', app ? el('button', { class: 'btn', onclick: () => runApp(app) }, 'Open') : '']);
      } catch (e) { soft.jobs.delete(p.id); if (e.message === GONE) { soft.queue = []; break; } toast(`${p.id}: ${e.message}`, true); }
      again();
    }
    soft.busy = false;
  })();
}
