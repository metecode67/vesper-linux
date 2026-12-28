// Programs that are part of the page: the screen, editor, viewer, web preview, settings.
let worker = null, running = false, guestReady = false;
const post = (m, tr) => worker && worker.postMessage(m, tr || []);
const ctl = (op, ...parts) => {
  const b = parts.map(p => typeof p === 'string' ? enc.encode(p) : typeof p === 'number' ? Uint8Array.of(p) : p), r = new Uint8Array(1 + b.reduce((n, x) => n + x.length, 0));
  r[0] = op.charCodeAt(0); let o = 1; for (const x of b) { r.set(x, o); o += x.length; }
  post({ t: 'ctl', b: r }, [r.buffer]);
};

// ------------------------------------------------------------- the framebuffer
let screenWin = null, fbSize = [1024, 768];
function openScreen(byGuest) {
  if (screenWin) { screenWin.focus(); return screenWin; }
  const canvas = el('canvas', { width: 1024, height: 768, tabIndex: 0, class: cfg.crisp ? 'crisp' : '', 'aria-label': 'Screen of the machine' });
  const box = el('div', { class: 'screen' }, el('div', { class: 'box' }, canvas), el('div', { class: 'hint' }, el('button', { onclick: () => canvas.requestPointerLock() }, 'Capture the mouse'), el('button', { onclick: () => screenWin.fullscreen(true) }, 'Fill the desktop'), el('span', {}, 'Ctrl+Alt+↓ leaves it')));
  const a = area(), s = Math.min(1, (a.w - 60) / fbSize[0], (a.h - 110) / fbSize[1]);
  const w = screenWin = new Win({ title: 'Screen', icon: tile('screen', 'ink'), w: fbSize[0] * s | 0, h: (fbSize[1] * s | 0) + 30, min: [320, 240], content: box, class: 'screenwin', onfocus: () => canvas.focus({ preventScroll: true }), onshow: on => post({ t: 'show', on }),
    ondestroy: () => { screenWin = null; post({ t: 'show', on: false }); if (byGuest || w.used) fs.call('exec', '/', 'read p < /run/vesper/screen.pid && kill $p').catch(() => {}); } });
  w.used = byGuest;
  const down = new Set(), key = (e, v) => { const c = KEYS[e.code]; if (!c) return; e.preventDefault(); if (e.repeat) return; if (v) down.add(c); else down.delete(c); post({ t: 'input', dev: 0, ev: [[1, c, v]] }); };
  canvas.addEventListener('keydown', e => key(e, 1)); canvas.addEventListener('keyup', e => key(e, 0));
  canvas.addEventListener('blur', () => { if (down.size) post({ t: 'input', dev: 0, ev: [...down].map(c => [1, c, 0]) }); down.clear(); });
  const locked = () => document.pointerLockElement === canvas;
  canvas.addEventListener('pointermove', e => {
    if (locked()) { if (e.movementX || e.movementY) post({ t: 'input', dev: 1, ev: [[2, 0, e.movementX], [2, 1, e.movementY]] }); return; }
    const r = canvas.getBoundingClientRect(), f = (v, a, n) => clamp(Math.round((v - a) / n * 32767), 0, 32767);
    post({ t: 'input', dev: 2, ev: [[3, 0, f(e.clientX, r.left, r.width)], [3, 1, f(e.clientY, r.top, r.height)]] });
  });
  const button = (e, v) => { const b = [0x110, 0x112, 0x111][e.button]; if (b) post({ t: 'input', dev: locked() ? 1 : 2, ev: [[1, b, v]] }); };
  canvas.addEventListener('pointerdown', e => { canvas.focus(); if (!locked()) canvas.setPointerCapture(e.pointerId); button(e, 1); e.preventDefault(); });
  canvas.addEventListener('pointerup', e => button(e, 0)); canvas.addEventListener('contextmenu', e => e.preventDefault());
  canvas.addEventListener('wheel', e => { e.preventDefault(); post({ t: 'input', dev: locked() ? 1 : 2, ev: [[2, 8, e.deltaY > 0 ? -1 : 1]] }); }, { passive: false });
  const off = canvas.transferControlToOffscreen(); post({ t: 'canvas', canvas: off }, [off]); post({ t: 'show', on: true });
  return w;
}

// ------------------------------------------------------------- sound
let audio = null, gain = null, sndAt = 0, sndRate = 44100, sndCh = 2;
const setVolume = () => { if (gain) gain.gain.value = (cfg.volume / 100) ** 2; const b = $('#t-snd'); if (b) b.innerHTML = icon(cfg.volume ? 'sound' : 'mute'); };
const wakeAudio = () => { if (!audio) { try { audio = new AudioContext({ latencyHint: 'interactive' }); gain = audio.createGain(); gain.connect(audio.destination); setVolume(); } catch { return; } } if (audio.state === 'suspended') audio.resume(); };
addEventListener('pointerdown', wakeAudio, true); addEventListener('keydown', wakeAudio, true); setVolume();
function pcm(b) {
  if (!audio || audio.state !== 'running') return;
  const s = new Int16Array(b.buffer, 0, b.length >> 1), n = s.length / sndCh | 0; if (!n) return;
  const buf = audio.createBuffer(sndCh, n, sndRate);
  for (let c = 0; c < sndCh; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) d[i] = s[i * sndCh + c] / 32768; }
  const src = audio.createBufferSource(); src.buffer = buf; src.connect(gain);
  if (sndAt < audio.currentTime + 0.005) sndAt = audio.currentTime + 0.04;
  if (sndAt > audio.currentTime + 1.5) return;
  src.start(sndAt); sndAt += buf.duration;
}

// ------------------------------------------------------------- files from and to this computer
let xferId = 0, feeding = false, more = null;
const downloads = new Map(), uploads = new Map(), feed = [];
async function pushFeed() {            // one file after the other, in pieces, waiting for room
  if (feeding) return;
  feeding = true; let done = 0, all = feed.reduce((n, f) => n + (f.file ? f.file.size : 0), 0), t = null, count = 0; const start = Date.now();
  while (feed.length) {
    const f = feed.shift();
    if (f.dir) { await fs.call('mkdirs', f.dir).catch(() => {}); continue; }
    const id = xferId = (xferId + 1) % 128, ok = new Promise(r => uploads.set(id, r)); count++;
    ctl('U', id, f.path);
    for (let o = 0; o < f.file.size; o += 60000) {
      const b = new Uint8Array(await f.file.slice(o, o + 60000).arrayBuffer()), r = new Uint8Array(b.length + 2);
      r[0] = 87; r[1] = id; r.set(b, 2);
      const room = new Promise(x => { more = x; }); post({ t: 'ctl', b: r, ask: true }, [r.buffer]); await room;
      done += b.length; if (!t && Date.now() - start > 700) { t = toast(''); t.classList.add('stay'); } if (t) t.textContent = `Uploading ${f.path.split('/').pop()}: ${mb(done)} of ${mb(all = Math.max(all, done))}`;
    }
    ctl('E', id); const err = await ok; uploads.delete(id); if (f.done) f.done(err); if (err) toast(`${f.path}: ${err}`, true);
    f.last = f.path;
    if (!feed.length && !f.quiet) toast(count === 1 ? `${f.path.split('/').pop()} is in ${dirOf(f.path)}` : `${count} files are in the machine`);
  }
  if (t) t.remove(); feeding = false;
}
const upload = async list => {
  if (!guestReady) return toast('The system is still starting.', true);
  const n = list.reduce((n, f) => n + (f.file ? f.file.size : 0), 0);
  if (n > 5e7 && keeping) {            // rather now than in the middle of it
    let q = await browserRoom().catch(() => null);
    if (q && q.left < n * 1.02 && q.more && await ask({ title: 'More room is needed', text: `This is ${mb(n)}, but the browser lets this page store only ${mb(Math.max(0, q.left))} more. Allow more? The browser may ask you, too.`, buttons: ['Cancel', 'Allow more'], parent: null })) { await askRoom(); q = await browserRoom(); }
    if (q && q.left < n * 1.02) { toast(`Not enough room: this is ${mb(n)}, and the browser lets this page store only ${mb(Math.max(0, q.left))} more.`, true); for (const f of list) if (f.done) f.done('no room'); return; }
  }
  feed.push(...list); pushFeed();
};
const writeFile = (path, data) => new Promise((ok, no) => upload([{ file: new Blob([data]), path, quiet: true, done: e => e ? no(new Error(e)) : ok() }]));
let dragDepth = 0; const dropped = () => { dragDepth = 0; $('#drop').hidden = true; };
addEventListener('dragenter', e => { if (e.dataTransfer.types.includes('Files')) { dragDepth++; if (!(e.target.closest && e.target.closest('.fileview, .places, .pathbar'))) $('#drop').hidden = false; e.preventDefault(); } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('dragleave', () => { if (--dragDepth <= 0) dropped(); });
addEventListener('drop', e => { e.preventDefault(); dropped(); if (e.dataTransfer.files.length) takeDrop(e.dataTransfer, DESKTOP); });

// ------------------------------------------------------------- a look at web servers inside the machine
// ------------------------------------------------------------- settings
let settingsWin = null, gpuName = '', gpuWhy = '';
const RELAYPY = /*@wisp*/'';
let relayUp = false, blockedAt = 0; const blockedHosts = new Set();
const relayShown = () => { const e = $('#relaystate'); if (!e) return; const s = cfg.relay ? 'on' : !cfg.wisp ? 'off' : relayUp ? 'on' : 'wait'; e.dataset.s = s; e.textContent = cfg.relay ? 'This machine is on the Ethernet relay.' : { off: 'No relay: only sites that allow it can be reached.', on: 'Connected to the Wisp relay.', wait: 'Waiting for the Wisp relay to connect.' }[s]; };
function blocked(host, port) {         // something in the machine wanted more than a page can do
  if (cfg.relay || blockedHosts.has(host + port) || Date.now() < blockedAt) return; blockedHosts.add(host + port); blockedAt = Date.now() + 20000;
  const t = toast([el('b', {}, cfg.wisp ? 'The relay does not answer' : 'This takes a relay'), el('p', {}, `${host}${port === 443 || port === 80 ? ' does not let web pages read it' : `, port ${port}, cannot be reached from a web page`}. With a small program on your computer everything can be reached.`), el('div', { class: 'btns' }, el('button', { class: 'btn main', onclick: () => { t.remove(); openSettings('net'); } }, 'Network settings'), el('button', { class: 'btn', onclick: () => t.remove() }, 'Not now'))], true); t.classList.add('stay');
}
function openSettings(page = 'look') {
  if (settingsWin) { settingsWin.focus(); settingsWin.page(page); return; }
  const field = (label, input, note) => el('label', { class: 'row' }, label, input, note ? el('small', {}, note) : null);
  const set = (k, f = x => x, then) => e => { cfg[k] = e.target.type === 'checkbox' ? e.target.checked : f(e.target.value); saveCfg(); if (then) then(); };
  const sel = (k, opts, f, then) => { const s = el('select', { onchange: set(k, f, then) }, opts.map(([v, n]) => el('option', { value: v }, n))); s.value = String(cfg[k]); return s; };
  const text = (k, ph) => el('input', { type: 'text', value: cfg[k], placeholder: ph, spellcheck: false, onchange: set(k, s => s.trim()) });
  const check = (k, label, then) => el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: cfg[k], onchange: set(k, undefined, then) }), el('span', {}, label));
  const note = (...t) => el('p', { class: 'note' }, ...t);
  const changed = el('div', { class: 'btns', hidden: true }, el('button', { class: 'btn main', onclick: () => restart() }, 'Restart with these sizes'));
  const sizes = () => { const m = memorySlider(), d = diskSlider(); return [autoSwitch([m, d], () => { changed.hidden = false; }), m, d]; };
  const memorySlider = () => slider('Memory', 256, MOSTMB, 128, memoryMB(), gb, v => { cfg.memory = v; saveCfg(); changed.hidden = false; }, `What all programs together can use. The default is ${gb(AUTOMB)}.`);
  const diskSlider = () => {
    const box = el('div', {}), full = 'As much as this machine may store in the browser. Only what is really used takes up space.';
    fs.call('space', '/').then(async r => {
      const [free, all] = r.text.split(' ').map(Number), used = Math.max(1, Math.ceil((all - free) * 1.1 / GIB)), now = Math.ceil(all / GIB), q = navigator.storage && navigator.storage.estimate ? (await navigator.storage.estimate()).quota : 0;
      const s = slider('Storage', Math.min(used, now), MAXDISK, 1, cfg.disk || now, v => v + ' GB', v => { cfg.disk = v === now ? 0 : v; saveCfg(); changed.hidden = false; }, `${full} ${mb(all - free)} is in use${q ? `; the browser itself allows about ${mb(q)}` : ''}.`); box.input = s.input; s.input.disabled = automatic(); box.replaceChildren(s);
    }).catch(() => {});
    return box;
  };
  const shortcuts = () => [el('h3', {}, 'Shortcuts'), el('table', { class: 'keys', html: [['Ctrl+Alt+T', 'Terminal'], ['Ctrl+Alt+F', 'Files'], ['Ctrl+Alt+R', 'Run a program or a command'], ['Ctrl+Alt+Esc', 'Programs'], ['Ctrl+Alt+Tab', 'Next window: hold Ctrl and Alt, press Tab again for the one after that'], ['Ctrl+Alt+W', 'All windows. Delete closes one'], ['Ctrl+Alt+Space', 'What the window in front can do: move, size, close'], ['Ctrl+Alt+← →', 'Left half, right half'], ['Ctrl+Alt+↑ ↓', 'Maximize, smaller again'], ['Ctrl+Alt+D', 'Show the desktop'], ['Ctrl+Alt+PgUp, PgDn', 'First, second workspace'], ['Ctrl+Alt+P', 'To the panel. Arrow keys go along it, Esc leaves it'], ['Ctrl+Shift+C, V', 'Copy and paste in terminals']].map(([k, t]) => `<tr><td><kbd>${k}</kbd></td><td>${t}</td></tr>`).join('') }), note('In full screen (Programs, below) Alt+Tab switches between the windows of Vesper, too, and Esc reaches the programs.')];
  const finger = () => [el('h3', {}, 'With a finger'), el('table', { class: 'keys', html: [['Tap', 'Click. In Files one tap opens; “Select more” in the menu chooses several'], ['Hold, let go', 'Right button'], ['Hold, then move', 'Drag'], ['Move, or two fingers', 'Scroll'], ['Two fingers apart', 'Zoom, in terminals the size of the text'], ['Hold the title', 'What the window can do'], ['Keyboard in the panel', 'Writing in programs with windows. In terminals a tap is enough']].map(([k, t]) => `<tr><td><kbd>${k}</kbd></td><td>${t}</td></tr>`).join('') })];
  const PAGES = {
    look: ['Desktop', 'image', () => [
      el('h3', {}, 'Wallpaper'), el('div', { class: 'walls' }, Object.entries(WALLS).map(([k, [n, f]]) => { const s = f(), b = el('button', { class: 'wallpic' + (cfg.wall === k ? ' on' : ''), title: n, onclick: () => { cfg.wall = k; saveCfg(); wallpaper(); settingsWin.page('look'); } }, el('i', { html: '' }), n); if (s) b.firstChild.style.backgroundImage = `url("${url(s)}")`; return b; })), note('Any picture in the file manager can be used as well: ' + (coarse.matches ? 'hold it.' : 'right-click it.')),
      field('Colours', sel('theme', [['dark', 'Dark'], ['light', 'Light']], undefined, () => { document.documentElement.dataset.look = cfg.theme; })),
      field('Text size in terminals', el('input', { type: 'number', min: 8, max: 32, value: cfg.font, onchange: e => setFont(+e.target.value) })), field('Colours of terminals', sel('scheme', schemeNames(), undefined, paintTerms)),
      check('sharp', 'Sharp windows on high-density screens', () => dusk.screen()), note('Wayland programs then draw four times as many pixels, which takes them longer. X11 programs stay as they are.')]],
    keys: ['Keyboard', 'keyboard', () => [field('Layout, for programs with windows', sel('keys', [['auto', 'Automatic'], ...LAYOUTS], undefined, () => dusk.screen()), 'Terminals and the rest of the desktop follow your browser.'), check('reader', 'Screen readers can read what terminals show', paintTerms), ...(coarse.matches ? [...finger(), ...shortcuts()] : navigator.maxTouchPoints ? [...shortcuts(), ...finger()] : shortcuts())]],
    machine: ['Machine', 'chip', () => [el('div', { class: 'btns' }, el('button', { class: 'btn main', onclick: () => turnOff('B') }, 'Restart'), el('button', { class: 'btn', onclick: () => turnOff('Q') }, 'Shut down'), el('button', { class: 'btn warn', onclick: () => hardReset() }, 'Reset')),
      ...sizes(), changed, el('h3', {}, 'More'), note('What is changed here counts from the next start on.'), field('Screen, for programs without windows', sel('fb', [['640x480', '640 × 480'], ['800x600', '800 × 600'], ['1024x768', '1024 × 768'], ['1280x720', '1280 × 720'], ['1280x800', '1280 × 800'], ['1600x900', '1600 × 900'], ['1920x1080', '1920 × 1080']])), field('Extra kernel command line', text('cmdline', 'quiet')), el('h3', {}, '3D graphics'), check('gpu', 'Let programs use the graphics card of this computer'), note(gpuName ? `Now in use: ${gpuName}${/swiftshader|llvmpipe|software|basic render/i.test(gpuName) ? '. This is a program that draws without a graphics card, so 3D is slow. Hardware acceleration may be off in the browser.' : '.'}` : cfg.gpu ? `Not in use: this browser does not offer WebGL 2 at the moment${gpuWhy ? ` (${gpuWhy})` : ''}. The emulated processor draws 3D instead, which is very slow. Mostly it helps to turn on “Use graphics acceleration when available” in the settings of the browser and to start it again.` : 'Off: the emulated processor draws 3D, which is very slow.')]],
    disk: ['Save and load', 'db', () => { const s = note(''); if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then(e => { s.textContent = keeping ? `This browser stores ${mb(e.usage || 0)} for Vesper.` : 'Changes are not being kept at the moment.'; });
      const b = (n, f, c = '') => el('button', { class: 'btn ' + c, onclick: f }, n), files = [
        note('The state is everything: your files, and the programs that are open, which go on exactly where they were. It can be loaded in any browser with the same version of Vesper.'), el('div', { class: 'btns' }, b('Save the state', () => saveState(), 'main'), b('Load a state', () => loadState())),
        el('h3', {}, 'Disk'), note('Only your files and what you installed. A saved disk also works with later versions.'), el('div', { class: 'btns' }, b('Save the disk', () => snapshot('disk')), b('Load a disk', () => loadDisk())),
        el('h3', {}, 'The whole page'), note('“Save as HTML” puts your machine into a copy of this page: one file that you open anywhere to go on.'), el('div', { class: 'btns' }, b('Save as HTML', () => snapshot('html')))];
      return [el('h3', {}, 'Running machine'), ...files, el('h3', {}, 'In this browser'), check('keep', 'Keep changes in this browser (from the next start on)'), s, el('div', { class: 'btns' }, b('Sleep now', () => sleep())), note('Asleep, the programs that are open are kept in this browser as well. They go on when you come back to this page.'),
        el('h3', {}, 'Start afresh'), note('Erasing the disk removes your files and what you installed. Wiping also removes the settings and everything else that Vesper stored in this browser.'), el('div', { class: 'btns' }, b('Erase the disk', () => eraseDisk(), 'warn'), b('Wipe all storage', () => wipeAll(), 'danger'))]; }],
    folders: ['Folders', 'link', () => sharePage()],
    net: ['Network', 'globe', () => {
      const address = el('input', { type: 'text', value: cfg.wisp, placeholder: 'ws://127.0.0.1:8771/…/', spellcheck: false, onchange: () => { const u = address.value.trim(); if (u && !/^wss?:\/\/[^/]+/.test(u)) { toast('The address of a relay begins with ws:// or wss://', true); return; } cfg.wisp = u; saveCfg(); relayUp = false; post({ t: 'relay', url: u }); relayShown(); } });
      setTimeout(relayShown);
      return [el('p', { class: 'relay', id: 'relaystate' }), note(`Vesper uses the public Wisp relay at ${defaults.wisp} by default. The operator can see destinations and unencrypted traffic. You can use your own relay or leave the field empty to use only the browser’s network access.`),
        field('Relay', address, 'Changes take effect immediately. An Ethernet relay takes precedence while active.'),
        el('h3', {}, 'Your own relay'), el('ol', { class: 'note' }, el('li', {}, 'Save the relay program. It is one file and needs Python 3.8 or newer. ', el('button', { class: 'btn', onclick: () => save('wisp.py', [RELAYPY], 'text/x-python') }, 'Save wisp.py')), el('li', {}, 'Run it in a terminal of your computer: ', el('code', {}, 'python3 wisp.py')), el('li', {}, 'Paste the address it prints into the Relay field above.')),
        el('h3', {}, 'Others'), field('Ethernet relay', text('relay', 'wss://relay.example'), 'A server that puts this machine on a real network: tools/relay.py in the source.'), field('CORS proxy', text('corsProxy', 'https://proxy.example/?url={url}'), 'Used when there is no relay and a site refuses the page. The proxy sees everything in those requests.'), note('These two count from the next start on.')];
    }],
    about: ['About', 'star', () => [el('div', { class: 'about', html: LOGO + `<h2>Vesper Linux ${VERSION}</h2><p>Linux ${KERNEL}, compiled to WebAssembly</p>` }), note('A whole computer in one web page: a real Linux kernel, an x86 processor that translates programs to WebAssembly, and a desktop whose windows are part of the page. Nothing is sent anywhere except what programs in it send.'), note('Built from Linux, musl, glibc, BusyBox, wlroots, Xwayland, Mesa, Wine, OpenJDK and many more free programs. Their licences are in ', el('code', {}, '/usr/share/licenses'), ', the source of Vesper itself is in ', el('code', {}, '/usr/src/vesper'), '.')]],
  };
  const body = el('div', { class: 'setbody' }), nav = el('nav', { class: 'places' }), box = el('div', { class: 'settings' }, nav, body);
  settingsWin = new Win({ title: 'Settings', icon: tile('sliders', 'ash'), w: 680, h: 480, min: [340, 260], content: box, ondestroy: () => { settingsWin = null; } });
  settingsWin.page = p => { settingsWin.at = p; const had = nav.contains(document.activeElement) || document.activeElement === settingsWin.root; nav.replaceChildren(...Object.entries(PAGES).map(([k, [n, ic]]) => { const b = el('button', { 'aria-current': k === p ? 'page' : undefined, class: 'place' + (k === p ? ' on' : ''), onclick: () => settingsWin.page(k), html: icon(ic) }); b.append(el('span', {}, n)); return b; })); body.replaceChildren(el('h2', {}, PAGES[p][0]), ...PAGES[p][2]()); body.scrollTop = 0; const on = $('.on', nav); on.scrollIntoView({ block: 'nearest', inline: 'center' }); if (had) on.focus({ preventScroll: true }); };
  settingsWin.page(page);
}
