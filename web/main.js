// The machine behind the desktop: its worker, its disk, turning it on and off.
const guest = {
  y() { synced && synced(); },
  r() {
    guestReady = true; const tz = Intl.DateTimeFormat().resolvedOptions().timeZone; if (tz) ctl('T', tz);
    fs.call('exec', '/', 'mkdir -p ' + TRASH + '; for p in java wine; do command -v $p; done').then(r => { has = {}; for (const l of dec.decode(r.data).split('\n')) if (l) has[l.split('/').pop()] = true; loadApps(); }).catch(() => {});
    deskIcons(); document.body.dataset.ready = '1';
    if (HOSTED && !cfg.told) { cfg.told = true; saveCfg(); toast(NONET); }
  },
  x(b) { closeShell(b[0], true); },
  f(b) { const d = downloads.get(b[0]) || { parts: [], n: 0 }, s = dec.decode(b.subarray(1)).split('\0'); d.size = +s[0]; d.name = s[1].split('/').pop(); downloads.set(b[0], d); },
  d(b) { const d = downloads.get(b[0]); if (d) { d.parts.push(b.slice(1)); d.n += b.length - 1; } },
  z(b) { const d = downloads.get(b[0]); if (d) { downloads.delete(b[0]); save(d.name, d.parts).then(ok => ok && toast(`Saved ${d.name} (${mb(d.n)})`)); } },
  e(b) { downloads.delete(b[0]); toast(dec.decode(b.subarray(1)), true); },
  u(b) { const f = uploads.get(b[0]); if (f) f(dec.decode(b.subarray(1))); },
  o(b) {
    const u = dec.decode(b); if (/^\d+$/.test(u)) openPreview(u + '/'); else if (/^(https?|mailto):/i.test(u)) toast(['A program wants to open ', el('a', { href: u, target: '_blank', rel: 'noopener' }, u)]);
    else if (u[0] === '/') fs.stat(u).then(([e]) => { if (e) { e.name = baseOf(u); openPath(u, e); } });
  },
  c(b) { copied(dec.decode(b)); },
  s(b) { const [total, free] = dec.decode(b).split(' ').map(Number); $('#m-ram').textContent = Math.round((total - free) / 1024) + ' MB'; meterText = `, memory ${Math.round((total - free) / 1024)} of ${Math.round(total / 1024)} MB`; },
  v() { openScreen(true).used = true; },
  V() { if (screenWin && screenWin.used) { screenWin.used = false; const w = screenWin; w.ondestroy = () => { screenWin = null; post({ t: 'show', on: false }); }; w.destroy(); } },
};
let exporting = null, synced = null;
function snapshot(kind) {              // the guest writes everything out first
  if (exporting) return;
  exporting = kind;
  const go = synced = () => { if (synced === go) { synced = null; post({ t: 'export' }); } };
  if (guestReady && running) { ctl('S'); setTimeout(go, 5000); } else go();
}
async function exported(d) {
  const data = await deflate(packDisk(d.blocks, d.size)), what = exporting; exporting = null;
  if (what === 'disk') return save('vesper-disk.vdisk', [data]);
  let s = ''; for (let i = 0; i < data.length; i += 32766) s += btoa(String.fromCharCode(...data.subarray(i, i + 32766)));
  const parts = ['<!DOCTYPE html>\n<html lang="en">\n<head>', pristineHead, '</head>\n<body>\n<div id="app"><p class="wait">Vesper Linux is unpacking itself&hellip;</p></div>\n'];
  for (const x of document.querySelectorAll('script')) {
    if (x.id === 'p-disk') parts.push(`<script type="text/plain" id="p-disk" data-id="${Date.now()}">`, s, '</scr' + 'ipt>\n'); else if (x.id || !x.src) parts.push(x.outerHTML, '\n');
  }
  parts.push('</body>\n</html>\n');
  save('vesper.html', parts, 'text/html');
}
function loadDisk() {
  const i = el('input', { type: 'file', accept: '.vdisk', onchange: async () => {
    try { const d = unpackDisk(await inflate(new Uint8Array(await i.files[0].arrayBuffer()))); stop(); await store.clear(); await store.put([...d.blocks]); cfg.keep = true; saveCfg(); start(); } catch (e) { toast('That file could not be loaded: ' + e.message, true); }
  } });
  i.click();
}
const eraseDisk = () => cover('Erase the disk?', 'Everything you changed or installed is deleted from this browser. The system itself stays.', [['Cancel', () => cover()], ['Erase and restart', async () => { cover(); stop(); try { await store.clear(); } catch {} start(); }, true]]);
const hardReset = () => { stop(); start(); };


// ------------------------------------------------------------- the machine
let keeping = false, release = null;
let storeBad = false;
const onworker = {
  out(d) { const t = terms.get(d.port); if (t) { t.term.write(d.b); if (Win.active !== t.win) t.win.task.classList.add('news'); } },
  compiled() {}, log(d) { console.log('machine:', d.s); }, netlog(d) { console.info('net:', d.s); },
  fb(d) { fbSize = [d.w, d.h]; },
  snd(d) { if (d.on) { sndRate = d.rate; sndCh = d.ch; sndAt = 0; } }, pcm(d) { pcm(d.b); },
  ctl(d) { if (d.ch === 1) return duskMessage(d.b); if (d.ch === 2) return fs.message(d.b); const f = guest[String.fromCharCode(d.b[0])]; if (f) f(d.b.subarray(1)); },
  picgone(d) { const c = dusk.pics.get(d.id); if (c) { c.remove(); dusk.pics.delete(d.id); } },
  more() { const f = more; more = null; f && f(); },
  stats(d) { meter(d); },
  async disk(d) {
    let failed = false;
    try { await store.put(d.blocks); if (storeBad) toast('The browser stores the disk again.'); }
    catch (e) { failed = true; if (!storeBad) toast(`The browser could not store the disk (${e.message}). Changes stay in this tab only until there is room: free some, or use Save.`, true); }
    storeBad = failed; post({ t: 'saved', failed }); if (finish) finish();
  },
  saved() { if (finish) finish(); },
  halt(d) { running = false; finish = () => { finish = null; if (d.why === 1) { stop(); start(); } else cover('Vesper is off', keeping ? 'Your files are safe in this browser.' : 'Nothing was kept, the next start is a fresh one.', [['Start again', () => { cover(); stop(); start(); }, true]]); }; setTimeout(() => finish && finish(), 3000); },
  panic(d) { cover('The kernel panicked', 'The machine has stopped. Starting again usually helps; if it does not, erase the disk in the settings.', [['Start again', () => { cover(); stop(); start(); }, true], ['Look at the console', () => { cover(); newShell(); }]], d.s); },
  crash(d) { cover('The machine crashed', 'Something in the emulated hardware went wrong. This is a bug in Vesper, not in your program.', [['Start again', () => { cover(); stop(); start(); }, true]], d.s); },
  export(d) { exported(d); },
  got(d) { const p = pendingGets.get(d.id); pendingGets.delete(d.id); if (p) d.err ? p[1](new Error(d.err)) : p[0](d.r); },
};
let finish = null;
function stop() {
  if (worker) worker.terminate();
  worker = exporting = synced = null; running = guestReady = false; delete document.body.dataset.ready;
  if (release) { release(); release = null; }
  fs.reset(); dusk.reset(); if (screenWin) { screenWin.used = false; screenWin.destroy(); }
  if (deskView) { deskView.close(); deskView = null; $('#icons').replaceChildren(); }
  for (const w of [...Win.all]) if (w.root.classList.contains('filewin')) w.destroy();
  for (const t of [...terms.values()]) { t.win.destroy(); t.term.dispose(); }
  terms.clear(); for (const f of starting.values()) f();
}
// two machines must not write the same disk
const lockDisk = () => new Promise(ok => {
  if (!navigator.locks) return ok(true);
  navigator.locks.request(diskName, { ifAvailable: true }, l => { ok(!!l); return l && new Promise(r => { release = r; }); }).catch(() => ok(true));
});
// the system, for a page that comes without it
let system = null;
async function takeSystem(file) {
  if (!file) return;
  cover('Reading the system', 'This takes a few seconds.', []);
  try { system = await readSystem(file); } catch (e) { askSystem(`${file.name} cannot be used: ${e.message}. `); return; }
  try { await systemDB(o => o.put(system, 'system')); } catch { toast('This browser does not keep the system file. You will be asked for it again next time.', true); }
  cover(); start();
}
const askSystem = (why = '') => cover('Choose your vesper.html', why + 'An artifact cannot hold the Linux system with its programs, about 190 MB. They are in vesper.html, the file with the same machine for your own computer. It is read here in your browser and not uploaded, and kept, so this is needed only once.',
  [['Choose vesper.html', () => { const i = el('input', { type: 'file', accept: '.html,text/html', onchange: () => takeSystem(i.files[0]) }); i.click(); }, true], ['Where to get it', () => visit('https://github.com/metecode67/vesper-linux')]]);
if (HOSTED) {
  addEventListener('drop', e => { if (!system && e.dataTransfer.files.length) { e.preventDefault(); e.stopPropagation(); takeSystem(e.dataTransfer.files[0]); } }, true);
  addEventListener('dragover', e => { if (!system) e.preventDefault(); }, true);
}
async function haveSystem() {
  if (!system) try { const s = await systemDB(o => o.get('system')); if (s && s.version === VERSION) system = s; } catch {}
  if (!system) askSystem();
  return !!system;
}
const forgetSystem = async () => { try { await systemDB(o => o.delete('system')); } catch {} system = null; stop(); start(); };
async function start() {
  if (typeof WebAssembly !== 'object' || !WebAssembly.Suspending) {
    cover('This browser is missing a piece', 'Vesper runs every Linux process on its own WebAssembly stack, which needs JavaScript Promise Integration (JSPI). Chrome, Edge and other Chromium browsers have it from version 137 on; other browsers may have it, or a setting for it, by now.', [['Try again', () => location.reload(), true]]);
    return;
  }
  if (HOSTED && !await haveSystem()) return;
  const blob = URL.createObjectURL(new Blob([$('#p-worker').textContent], { type: 'text/javascript' }));
  worker = new Worker(blob);
  worker.onmessage = e => { const f = onworker[e.data.t]; if (f) f(e.data); };
  worker.onerror = e => { onworker.crash({ s: `${e.message} (${e.lineno}:${e.colno})` }); };
  const t0 = makeTerm(0, 'Terminal');
  t0.term.write('\x1b[38;5;242m');     // the kernel's log, until the first prompt
  keeping = cfg.keep;
  let disk = null, root;
  if (HOSTED) { root = [await bytesOf(system.root)]; } else root = payloadParts('p-root');
  const part = async k => HOSTED ? bytesOf(system[k]) : payload('p-' + k), shipped = unpackDisk(await inflate(await part('disk')));
  if (keeping) {
    if (!await lockDisk()) { keeping = false; toast('Vesper is open in another tab, which owns the disk. Changes made here are not kept.', true); }
    try {
      disk = await store.load();
    } catch (e) { keeping = false; toast('This browser does not let the page store anything, so changes are not kept. ' + (e.message || ''), true); }
  }
  if (!disk || !disk.size) { disk = shipped.blocks; if (keeping) await store.put([...disk].map(([i, b]) => [i, b.slice()])).catch(() => { keeping = false; }); }
  const m = { t: 'boot', kernel: await part('kernel'), root: await root, initrd: await part('initrd'), disk: [...disk], diskSize: shipped.size, keep: keeping, memory: memoryMB(), relay: HOSTED ? '' : cfg.relay, corsProxy: HOSTED ? '' : cfg.corsProxy, nonet: HOSTED && NONET,
    cmdline: `fb=${cfg.fb} ${/*@cmdline*/''} ${keeping ? '' : 'vesper.volatile '}${cfg.cmdline}`, sizes: [[t0.term.cols, t0.term.rows]] };
  running = true;
  post(m, [m.kernel.buffer, ...m.root.map(p => p.buffer), ...(m.initrd ? [m.initrd.buffer] : []), ...m.disk.map(d => d[1].buffer)]);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) { if (guestReady) ctl('S'); post({ t: 'save' }); } });
addEventListener('beforeunload', e => { post({ t: 'save' }); if (feeding) e.preventDefault(); });
window.vesper = { unpack, cfg, terms, post, ctl, fs, dusk, Win, newShell, openFiles, openEditor, openViewer, openPreview, openSettings, openScreen, launch, get ready() { return guestReady; } };
start();
