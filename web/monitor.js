// The system monitor: what the machine is doing, and the programs in it, to be ended if need be.
const history = { load: [], rx: [], tx: [], mem: [] };
const remember = (k, v) => { const l = history[k]; l.push(v); if (l.length > 90) l.shift(); };
let monitorWin = null;
function openMonitor() {
  if (monitorWin) { monitorWin.focus(); return monitorWin; }
  let list = [], last = new Map(), when = 0, chosen = 0, key = 'cpu', down = true, timer = 0, info = null, note = '';
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n);
  const card = (name, hue) => { const c = { hue, num: el('b', {}, '–'), sub: el('small', {}), can: el('canvas') }; c.root = el('div', { class: 'mcard' }, el('span', {}, name), c.num, c.sub, c.can); return c; };
  const cpu = card('Processor', '--sea'), mem = card('Memory', '--amber'), net = card('Network', '--rose'), disk = card('Disk', '--dim');
  cpu.sub.title = 'WebGL frames sent to the busiest window each second. Software rendering is not counted.';
  const graph = (c, lines, top) => {
    const { can } = c, r = devicePixelRatio, w = can.clientWidth, h = can.clientHeight; if (!w) return; if (can.width !== Math.round(w * r) || can.height !== Math.round(h * r)) { can.width = Math.round(w * r); can.height = Math.round(h * r); }
    const x = can.getContext('2d'); x.setTransform(r, 0, 0, r, 0, 0); x.clearRect(0, 0, w, h); x.strokeStyle = x.fillStyle = css(c.hue); x.lineWidth = 1.5; x.lineJoin = 'round';
    lines.forEach((l, n) => { if (l.length < 2) return; const at = i => [w - (l.length - 1 - i) * w / 89, h - 1 - Math.min(1, l[i] / top) * (h - 3)]; x.beginPath(); l.forEach((_, i) => x.lineTo(...at(i))); x.globalAlpha = n ? .5 : 1; x.stroke(); if (n) return; x.lineTo(w, h); x.lineTo(at(0)[0], h); x.globalAlpha = .16; x.fill(); }); x.globalAlpha = 1;
  };
  const cols = [['name', 'Program'], ['cpu', 'Processor'], ['mem', 'Memory'], ['ticks', 'Time'], ['pid', 'Number']], heads = cols.map(([k, n]) => el('button', { onclick: () => { if (key === k) down = !down; else { key = k; down = k !== 'name' && k !== 'pid'; } draw(); } }, n));
  const rows = el('div', { class: 'mrows', role: 'listbox', tabIndex: 0, 'aria-label': 'Programs' }), stat = el('span', { class: 'mstat' }), find = el('input', { type: 'search', class: 'ffind', placeholder: 'Search', 'aria-label': 'Search', spellcheck: false, oninput: () => draw() });
  const endBtn = el('button', { class: 'btn', disabled: true, onclick: () => stop(chosen, 15) }, 'End the program');
  const box = el('div', { class: 'files mon' }, el('div', { class: 'mcards' }, cpu.root, mem.root, net.root, disk.root), el('div', { class: 'mhead' }, heads), rows, el('div', { class: 'mfoot' }, stat, find, endBtn));
  const nameFor = (comm, cmd) => { const a = cmd.split(' '), base = s => s.split(/[/\\]/).pop(); let n = base(a[0]) || comm; if (/\.exe\b/i.test(cmd)) { const m = /([^/\\]+\.exe)\b/i.exec(cmd); n = m ? m[1] : n; } else if (/^(python\d?[\d.]*|sh|bash|node|perl|ruby|lua\S*|qjs)$/.test(n)) { const s = a.slice(1).find(x => x && x[0] !== '-'); if (s && !a.includes('-c')) n = base(s); } else if (n === 'java') { const i = a.indexOf('-jar'); n = i > 0 ? base(a[i + 1] || 'java') : base(a.filter(x => x[0] !== '-').pop()); } return n.replace(/^-|:$/g, ''); };
  const time = t => { const s = Math.floor(t / 100), m = Math.floor(s / 60); return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`; };
  const stop = async (pid, sig) => { const p = list.find(x => x.pid === pid); if (!p) return; if (pid === 1 || p.system) { const r = await ask({ title: `End ${p.name}?`, text: 'This program belongs to the system. Without it something will not work until the next start, and windows may close.', buttons: ['Cancel', 'End it'], danger: true, parent: w }); if (!r) return; } try { await fs.call('end', pid, sig); } catch (e) { toast(`${p.name}: ${e.message}`, true); } setTimeout(look, 250); };
  const SYSTEM = /^(init|vesperd|filesd|dusk|Xwayland|vesper|udhcpc|dbus-daemon|syslogd|crond|wineserver|services\.exe|winedevice\.exe|plugplay\.exe|svchost\.exe|rpcss\.exe|explorer\.exe)$/;
  const made = new Map();              // pid -> row, kept from one look to the next
  const row = p => {
    let r = made.get(p.pid); if (r && r.name !== p.name) { r.root.remove(); made.delete(p.pid); r = null; }
    if (!r) { const c = cols.map(() => el('span')), pic = el('i', { class: 'mpic', html: iconOf(p.name.replace(/\.exe$/i, m => m)) }), t = el('b', {}, p.name), s = el('small'); c[0].append(pic, t, s); r = { name: p.name, c, s, root: el('div', { class: 'mrow', role: 'option', onclick: () => { chosen = p.pid; draw(); }, oncontextmenu: e => { e.preventDefault(); chosen = p.pid; draw(); const now = list.find(x => x.pid === p.pid) || p; popup([{ label: 'End', icon: 'x', run: () => stop(p.pid, 15) }, { label: 'End at once, without asking it', run: () => stop(p.pid, 9) }, null, now.state === 'T' ? { label: 'Go on', run: () => stop(p.pid, 18) } : { label: 'Pause', run: () => stop(p.pid, 19) }].filter(x => x !== undefined), e.clientX, e.clientY); } }, c) }; made.set(p.pid, r); }
    r.s.textContent = p.cmd; r.root.title = p.cmd; r.c[1].textContent = p.state === 'T' ? 'paused' : p.cpu < .05 ? '' : p.cpu.toFixed(1) + '%'; r.c[2].textContent = mb(p.mem * 1024); r.c[3].textContent = time(p.ticks); r.c[4].textContent = p.pid; r.c[1].style.setProperty('--load', Math.min(100, p.cpu) + '%'); r.root.classList.toggle('on', p.pid === chosen); r.root.setAttribute('aria-selected', p.pid === chosen); r.root.classList.toggle('sys', p.system); return r.root;
  };
  const draw = () => {
    const q = find.value.trim().toLowerCase(), l = list.filter(p => !q || p.name.toLowerCase().includes(q) || p.cmd.toLowerCase().includes(q) || String(p.pid) === q), s = down ? -1 : 1;
    l.sort((a, b) => (key === 'name' ? a.name.localeCompare(b.name) : a[key] - b[key]) * s || b.mem - a.mem); heads.forEach((h, i) => h.setAttribute('aria-sort', cols[i][0] === key ? down ? 'descending' : 'ascending' : 'none'));
    const want = l.map(row); want.forEach((r, i) => { if (rows.children[i] !== r) rows.insertBefore(r, rows.children[i] || null); }); while (rows.children.length > want.length) rows.lastChild.remove(); for (const pid of made.keys()) if (!list.some(p => p.pid === pid)) made.delete(pid);
    endBtn.disabled = !list.some(p => p.pid === chosen); stat.textContent = note;
  };
  const cards = () => {
    cpu.sub.textContent = frameText;
    const l = history.load, v = l[l.length - 1] || 0; cpu.num.textContent = Math.round(v * 100) + '%'; graph(cpu, [l], 1);
    const rx = history.rx[history.rx.length - 1] || 0, tx = history.tx[history.tx.length - 1] || 0; net.num.textContent = mb(rx + tx) + '/s'; net.sub.textContent = `${mb(rx)} in, ${mb(tx)} out`; graph(net, [history.rx, history.tx], Math.max(1e5, ...history.rx, ...history.tx) * 1.1);
    if (info) { mem.num.textContent = mb((info.total - info.avail) * 1024); mem.sub.textContent = `of ${mb(info.total * 1024)}${info.swap ? `, ${mb((info.swap - info.swapFree) * 1024)} swapped` : ''}`; graph(mem, [history.mem], 1); }
  };
  const look = async () => {
    clearTimeout(timer); if (w.gone || document.hidden || w.minimized) { if (!w.gone) timer = setTimeout(look, 1000); return; }
    try {
      const b = await fs.call('procs'), f = dec.decode(b.data).split('\0'), now = performance.now(), [up, total, avail, swap, swapFree] = f[0].split(' ').map(Number); info = { up, total, avail, swap, swapFree }; remember('mem', (total - avail) / total);
      const old = last; last = new Map(); list = []; let threads = 0;
      for (let i = 1; i + 3 <= f.length; i += 3) { const [pid, ppid, state, ticks, nice, thr, kb] = f[i].split(' '), t = +ticks, name = nameFor(f[i + 1], f[i + 2]), o = old.get(+pid); last.set(+pid, t); threads += +thr; list.push({ pid: +pid, ppid: +ppid, state, ticks: t, mem: +kb, name, cmd: f[i + 2], cpu: o === undefined || !when ? 0 : Math.max(0, (t - o) * 1000 / (now - when)), system: SYSTEM.test(name) }); }
      when = now; note = `${list.length} programs, ${threads} threads, up ${up >= 3600 ? Math.floor(up / 3600) + ' h ' : ''}${Math.floor(up / 60) % 60} min`;
      const [free, all] = (await fs.call('space', '/')).text.split(' ').map(Number); disk.num.textContent = mb(all - free); disk.sub.textContent = `of ${mb(all)}`; disk.can.style.background = `linear-gradient(90deg, var(--amber) ${Math.max(1, (1 - free / all) * 100)}%, var(--edge) 0)`;
      draw(); cards();
    } catch (e) { if (e.message === GONE) return; note = e.message; stat.textContent = note; }
    timer = setTimeout(look, 2000);
  };
  const w = monitorWin = new Win({ title: 'System Monitor', icon: tile('pulse', 'moss'), w: 780, h: 540, min: [360, 300], content: box, ondestroy: () => { monitorWin = null; w.gone = true; clearTimeout(timer); } });
  rows.addEventListener('keydown', e => { const l = [...rows.children], i = l.findIndex(r => r.classList.contains('on')), to = { ArrowDown: i + 1, ArrowUp: Math.max(0, i - 1), Home: 0, End: l.length - 1 }[e.key]; if (to !== undefined && l[to]) { e.preventDefault(); l[to].click(); l[to].scrollIntoView({ block: 'nearest' }); } else if (e.key === 'Delete' && chosen) stop(chosen, 15); });
  w.cards = cards; look(); return w;
}
