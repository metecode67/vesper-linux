// The machine behind the desktop: its worker, its disk, turning it on and off.
const guest = {
  y() { synced && synced(); },
  r() {
    guestReady = true; const tz = Intl.DateTimeFormat().resolvedOptions().timeZone; if (tz) ctl('T', tz);
    fs.call('exec', '/', 'mkdir -p ' + TRASH + '; for p in java wine; do command -v $p; done').then(r => { has = {}; for (const l of dec.decode(r.data).split('\n')) if (l) has[l.split('/').pop()] = true; loadApps(); }).catch(() => {});
    deskIcons(); lostDrafts(); document.body.dataset.ready = '1'; post({ t: 'settled' }); if (REMOTE) remote.offline().catch(() => {});
    if (asked) { const w = asked; asked = 0; fs.call('space', '/').then(r => { const n = Math.ceil(+r.text.split(' ')[1] / GIB); if (n !== w) toast(`The disk has ${n} GB, not ${w}: ${n > w ? 'what is on it needs more room than that' : 'it could not be made larger'}.`, true); }).catch(() => {}); }
  },
  x(b) { closeShell(b[0], true); },
  f(b) { const d = downloads.get(b[0]) || { parts: [], n: 0 }, s = dec.decode(b.subarray(1)).split('\0'); d.size = +s[0]; d.name = s[1].split('/').pop(); downloads.set(b[0], d); },
  d(b) { const d = downloads.get(b[0]); if (d) { d.parts.push(b.slice(1)); d.n += b.length - 1; } },
  z(b) { const d = downloads.get(b[0]); if (d) { downloads.delete(b[0]); save(d.name, d.parts); toast(`Saved ${d.name} (${mb(d.n)})`); } },
  e(b) { downloads.delete(b[0]); toast(dec.decode(b.subarray(1)), true); },
  o(b) {
    const u = dec.decode(b); if (/^\d+$/.test(u)) openPreview(u + '/'); else if (/^https?:/i.test(u)) openWeb(u); else if (/^mailto:/i.test(u)) toast(['A program wants to open ', el('a', { href: u, target: '_blank', rel: 'noopener' }, u)]);
    else if (u[0] === '/') fs.stat(u).then(([e]) => { if (e) { e.name = baseOf(u); openPath(u, e); } });
  },
  c(b) { copied(dec.decode(b)); },
  n(b) { notified(dec.decode(b).split('\0')); },
  s(b) {
    const [total, free, room, disk] = dec.decode(b).split(' ').map(Number); $('#m-ram').textContent = Math.round((total - free) / 1024) + ' MB'; meterText = `, memory ${Math.round((total - free) / 1024)} of ${Math.round(total / 1024)} MB`;
    if (disk && automatic()) growDisk(room, disk);
  },
  v() { openScreen(true).used = true; },
  V() { if (screenWin && screenWin.used) { screenWin.used = false; const w = screenWin; w.ondestroy = () => { screenWin = null; post({ t: 'show', on: false }); }; w.destroy(); } },
};
let exporting = false, synced = null, frozen = null, waking = null;     // waking: the page's part of a machine that is being loaded
// the blocks in the store, with those that are not in it yet (null: deleted), or only these
async function* diskBlocks(more) {
  const m = new Map(more);
  if (keeping) for await (const l of store.all()) yield m.size ? l.filter(([i]) => !m.has(i)) : l;
  let batch = [];
  for (const block of m) if (block[1]) {
    batch.push(block);
    if (batch.length === 128) { yield batch; batch = []; }
  }
  if (batch.length) yield batch;
}
// The disk the way it is now, as a Blob.  The guest writes everything out first, and what is stored then does not change until it is read.
async function diskCopy() {
  if (!worker) return packDisk(MAXDISK * GIB, store.all());
  if (guestReady && running) await Promise.race([new Promise(r => { synced = r; ctl('S'); }), wait(8000)]); synced = null;
  const blocks = await new Promise(r => { frozen = r; post({ t: 'freeze' }); });
  try { return await packDisk(MAXDISK * GIB, diskBlocks(blocks)); } finally { post({ t: 'settled' }); }
}
async function snapshot(kind) {
  if (exporting) return; if (running && !guestReady) return toast('The system is still starting.', true);
  const how = kind === 'html' && running ? await ask({ title: 'Save as HTML', icon: tile('save', 'sea'), text: 'This makes a copy of the page with your machine in it, as one file that runs anywhere.', fields: [{ name: 'k', label: 'What the copy starts with', options: [['state', 'Everything as it is now, with the programs that are open'], ['disk', 'Your files: Linux starts afresh']] }], buttons: ['Cancel', 'Save'] }) : { values: { k: 'disk' } };
  if (!how || exporting || how.values.k === 'state' && !canSave()) return;
  exporting = true; const t = toast(kind === 'disk' ? 'Packing the disk…' : 'Packing the machine…'); t.classList.add('stay');
  try {
    let state = null, gz;
    if (how.values.k === 'state') try { const s = await takeState(true); post({ t: 'goon' }); gz = await packDisk(MAXDISK * GIB, diskBlocks(s.blocks)); state = stateFile(s.head, [s.mem, s.aux, new Blob([])]); } finally { post({ t: 'goon' }); post({ t: 'settled' }); } else gz = await diskCopy();
    if (kind === 'disk') return void await save('vesper-disk.vdisk', [gz]);
    await save('vesper.html', await vesperHTML(gz, state), 'text/html');
  } catch (e) { toast(`The ${kind === 'disk' ? 'disk' : 'machine'} could not be saved: ${e.message || e}`, true); } finally { t.remove(); exporting = false; }
}
// A .vdisk or .vstate that the user picks.  then: after a disk; go: after a running machine, which has to go on now
const choose = (title, text, l) => new Promise(ok => cover(title, text, l.map(([n, v, main]) => [n, () => ok(v), main])));
function loadFile(accept, then = () => { cover(); start(); }, go = then) {
  const i = el('input', { type: 'file', accept: accept + ',application/gzip,application/octet-stream', onchange: async () => {
    const file = i.files[0]; if (!file) return; const back = $('#cover').hidden ? null : [...$('#cover').childNodes];
    const undo = () => { $('#cover').hidden = !back; if (back) $('#cover').replaceChildren(...back); }, no = m => { undo(); toast(m, true); };
    try {
      cover('Reading the file', file.name, []); const much = el('p', { class: 'note' }, ' ');
      let s = await readState(file), old = null; const image = s ? s.disk : file;
      if (s && s.head.machine !== MACHINE) {
        if (!await choose('Saved with another version', `${file.name} comes from Vesper ${s.head.version}${s.head.version === VERSION ? ', built differently' : ''}. Programs can only go on in the version they were started in, so only the disk in the file can be used here.`, [['Cancel', false], ['Load its disk', true, true]])) return undo();
        old = s.head; s = null;
      } else if (running && !await choose(s ? 'Load this machine?' : 'Load this disk?', `It takes the place of the machine that runs now, with its files${s ? `. It was saved on ${new Date(s.head.when).toLocaleString()}` : ''}.`, [['Cancel', false], ['Load', true, true]])) return undo();
      cover('Reading the file', file.name, []); $('#cover .card').append(much);
      const d = await unpackDisk(image), need = d.count * BLOCK, had = await store.count().catch(() => 0) * BLOCK;       // the whole disk is good, before anything is deleted
      if ((await browserRoom()).left + had < need) { await askRoom(); const q = await browserRoom(); if (q.left + had < need) return no(`${file.name} holds ${mb(need)}, but this browser lets the page store only ${mb(q.left + had)} more.`); }
      stop(true); if (!await lockDisk()) return no('Vesper is open in another tab, which uses the disk.');
      let n = 0; await forgetSleep(); await store.clear(); await unpackDisk(image, async l => { await store.put(l); n += l.length; much.textContent = `${mb(n * BLOCK)} of ${mb(need)}`; });
      cfg.keep = true; cfg.disk = 0; saveCfg(); if (s) { given = { ...s, name: file.name }; go(); } else { if (old) rescue(old); toast(`${file.name} is loaded.`); then(); }
    } catch (e) { if (!worker && !back) { cover(); start(); } no(`${file.name} could not be loaded: ${e.message || e}`); }
  } });
  i.click();
}
const loadDisk = (then, go) => loadFile('.vdisk,.vstate', then, go), loadState = (then, go) => loadFile('.vstate,.vdisk', then, go);
let given = null;                      // a saved machine for the next start
const eraseDisk = () => cover('Erase the disk?', 'Everything you changed or installed is deleted from this browser. The system itself stays.', [['Cancel', () => cover()], ['Erase and restart', async () => { cover(); stop(true); try { await forgetSleep(); await store.clear(); } catch {} start(); }, true]]);
const hardReset = () => { stop(); start(); };
const restart = () => guestReady && running ? turnOff('B') : hardReset();
const wipeAll = () => cover('Wipe all storage?', `Everything that Vesper stored in this browser is deleted for good: your files, installed programs and settings${location.protocol === 'file:' ? ', also those of copies made with “Save as HTML” and opened here' : ''}${REMOTE ? '. The system will be loaded again' : ''}.`, [['Cancel', () => cover()], ['Wipe everything', async () => {
  let done = false;
  cover('Wiping…', 'This takes a moment.', []); for (const e of editors) e.aside = true; stop(); store.close(); if (REMOTE) await remote.wipe(); await wait(100);
  try {
    const names = indexedDB.databases ? (await indexedDB.databases()).map(d => d.name).filter(n => /^vesper(-|$)/.test(n)) : [diskName, diskName + '-state', 'vesper-system'];
    await Promise.all(names.map(n => new Promise((ok, no) => { const r = indexedDB.deleteDatabase(n); r.onsuccess = ok; r.onerror = () => no(r.error); r.onblocked = () => setTimeout(() => done || cover('Close the other tab', 'Vesper is open in another tab. Its storage is wiped as soon as that tab is closed.', []), 1500); })));
    done = true;
    try { for (const k of Object.keys(localStorage)) if (/^vesper(-|$)/.test(k)) localStorage.removeItem(k); } catch {}      // the settings, the wallpaper, bookmarks, where films were left
    location.reload();
  } catch (e) { cover('Not everything could be wiped', String(e && e.message || e), [['Start again', () => location.reload(), true]]); }
}, true]]);


// ------------------------------------------------------------- a disk that grows
let grewAt = 0, upgradedDisk = false;
async function growDisk(free, all) {   // in MiB.  There should always be some GB: programs ask before they write
  const gb = Math.ceil(all / 1024);
  // Older stock images have an 8 GB filesystem. Extend it online once, without delaying startup or shrinking larger disks.
  if (!upgradedDisk && gb === 8 && !META.disk && !META.state) {
    upgradedDisk = true; grewAt = Date.now() + 4000;
    ctl('K', String(DEFAULT_DISK_GB)); return;
  }
  if (!keeping || free > 4096 || all > MAXDISK * 1000 || Date.now() < grewAt) return; grewAt = Date.now() + 4000;
  const want = Math.min(MAXDISK, gb + 8), r = await browserRoom().catch(() => null); if (r && !r.more && r.left < (free + 1024) * 1048576) return;
  ctl('K', String(want)); grewAt = Date.now() + 1000;
}

// ------------------------------------------------------------- the machine
let keeping = false, release = null, asked = 0, yielded = 0;
const onworker = {
  out(d) { termOut(d.port, d.b); },
  rom(d) { const w = worker; if (!guestReady && !firstPieces.has(d.i)) late.push(d.i); pushing.delete(d.i); piece(d.i).then(v => sendPiece(w, d.i, v), broken); },
  compiled() {}, log(d) { console.log('machine:', d.s); }, netlog(d) { console.info('net:', d.s); },
  fb(d) { fbSize = [d.w, d.h]; },
  snd(d) { soundPlays(d.n); }, volume(d) { cfg.volume = d.v; cfg.mute = !d.on; saveCfg(); setVolume(true); },
  ctl(d) { if (d.ch === 1) return duskMessage(d.b); if (d.ch === 2) return fs.message(d.b); const f = guest[String.fromCharCode(d.b[0])]; if (f) f(d.b.subarray(1)); },
  gpu(d) { gpuName = d.name; gpuWhy = d.why || ''; },
  relay(d) { relayChanged(d); }, blocked(d) { blocked(d.host, d.port, d.why); },
  gpureset() { toast('This computer reset its graphics card. If a program shows wrong pictures now, start it again.'); },
  picnew(d) { const old = dusk.pics.get(d.id); if (!old) return; const c = newPic(d.id); c.className = old.className; c.style.cssText = old.style.cssText; old.replaceWith(c); },
  picgone(d) { const c = dusk.pics.get(d.id); if (c) { c.remove(); dusk.pics.delete(d.id); } },
  stats(d) { meter(d); },
  state(d) { const f = stated; stated = null; if (f) f(d); else post({ t: 'goon' }); },
  async loaded(d) { await forgetSleep(); restorePage(waking.page); const old = waking; waking = null; guest.r(); post({ t: 'goon' }); $('#cover').hidden || cover(); if (d.nogpu) toast('Programs that use 3D graphics may not go on: this browser offers none.', true); if (old.file) toast(`${old.file} goes on, saved ${new Date(old.when).toLocaleString()}.`); },
  async unloadable(d) { if (waking) rescue(waking); waking = null; await forgetSleep(); stop(); cover('The programs could not go on', `The saved state cannot be used: ${d.why}. Your files are there.`, [['Start', () => { cover(); start(); }, true]]); },
  frozen(d) { const f = frozen; frozen = null; if (f) f(d.blocks); },
  // The files of the person come before the system, which can be loaded again
  async storing(d) {
    if (d.ok) { toast(yielded ? 'Parts of the system were deleted from this browser to make room for your files. They are loaded again when a program needs them.' : 'Everything is stored again.'); yielded = 0; return; }
    if (!d.first && !yielded) return; const w = worker, again = async ms => { await wait(ms); if (w === worker) post({ t: 'save' }); };
    if (REMOTE && (d.name === 'QuotaExceededError' || yielded)) { if (yielded % 4) { yielded++; return again(1500); } if (await remote.giveWay()) { yielded++; return again(300); } }      // the browser takes some seconds to free what was deleted
    yielded = 0; notStored(d);
  },
  gone() { cover('The browser has deleted the disk', 'Its data for this site was cleared, in the settings of the browser or because the computer ran out of space. What is in this tab now can still be saved, as far as it is there.', [['Start afresh', () => { cover(); stop(); start(); }, true]]); },
  halt(d) { running = false; if (d.why === 1) { stop(); start(); } else powerOff(); },
  panic(d) { cover('The kernel panicked', 'The machine has stopped. Starting again usually helps; if it does not, erase the disk.', [['Start again', () => { cover(); stop(); start(); }, true], ['Look at the console', () => { cover(); newShell(); }], ['Erase the disk…', () => eraseDisk()]], d.s); },
  crash(d) { cover('The machine crashed', 'Something in the emulated hardware went wrong. This is a bug in Vesper, not in your program.', [['Start again', () => { cover(); stop(); start(); }, true]], d.s); },
  folder(d) { shareSays(d); },
  got(d) { const p = pendingGets.get(d.id); pendingGets.delete(d.id); if (p) d.err ? p[1](new Error(d.err)) : p[0](d.r); },
};
async function notStored(d) {
  const q = await browserRoom().catch(() => ({ quota: 0, usage: 0 })), full = d.name === 'QuotaExceededError' || q.left < 1e8;
  const r = await ask({ title: 'Changes are not stored', icon: tile('db', 'rose'), text: full && q.left > q.quota / 10 ? [`The browser has stored ${mb(q.usage)} for this page and refuses more. Private windows are limited like that, whatever they promise; in a normal window there is more room. Or the disk of your computer is full.`, 'What you change from now on is only in this tab. Save the disk to go on with it elsewhere.'] : full ? [`This browser lets the page store ${mb(q.quota)}, and that is used up, whatever else is free on your computer. What you change from now on is only in this tab.`, q.more ? 'You can allow it more; the browser may ask you. Or delete something here.' : 'Delete something here, or free space on your computer. It is tried again every few seconds.'] : [`The browser could not write: ${d.message || d.name}`, 'What you change from now on is only in this tab. It is tried again every few seconds.'],
    buttons: ['Close', 'Save the disk', ...(q.more ? ['Allow more'] : [])], parent: null });
  if (r && r.button === 'Save the disk') snapshot('disk');
  if (r && r.button === 'Allow more') { const ok = await askRoom(), n = await browserRoom(); toast(ok ? `This page may store ${mb(n.quota)} now.` : 'The browser did not allow more.', !ok); post({ t: 'save' }); }
}
const broken = e => { stop(); cover('This page is not complete', `A part of the system is missing: ${e.message || e}. ${REMOTE ? '' : 'The file was probably not downloaded to its end.'}`, [['Try again', () => location.reload(), true]]); };
function stop(keepLock) {
  turn++;
  if (worker) worker.terminate();
  worker = synced = frozen = null; running = guestReady = false; delete document.body.dataset.ready;
  if (release && keepLock !== true) { release(); release = null; }
  fs.reset(); dusk.reset(); if (screenWin) { screenWin.used = false; screenWin.destroy(); }
  if (deskView) { deskView.close(); deskView = null; $('#icons').replaceChildren(); }
  for (const w of [...Win.all]) if (w.root.classList.contains('filewin')) w.destroy();
  closeTerms(); for (const f of starting.values()) f();
}
// two machines must not write the same disk
const lockDisk = () => new Promise(ok => {
  if (release) return ok(true);
  if (!navigator.locks) return ok(true);
  navigator.locks.request(diskName, { ifAvailable: true }, l => { ok(!!l); return l && new Promise(r => { release = r; }); }).catch(() => ok(true));
});
// what is there before the machine runs: how large it is, and its disk
async function startCard(title, text, go) {
  let n = 0, gbs = DEFAULT_DISK_GB; try { n = await store.count(); if (n) gbs = fsGB((await store.range(0, 0))[0][1]) || DEFAULT_DISK_GB; } catch {}
  const room = await browserRoom().catch(() => null), hint = el('small', {}), show = v => { hint.textContent = room && room.left < v * GIB ? `This browser lets the page store ${mb(room.quota)} for now. ${room.more ? 'It may ask you to allow more when you start.' : 'That is the limit, whatever is chosen here.'}` : 'Only what is really used takes up space.'; };
  cover(title, text, [['Start', () => { askRoom(); go(); }, true], ['Load a disk…', () => loadDisk(() => startCard(title, text, go), go)], ['Load a state…', () => loadState(() => startCard(title, text, go), go)], ['Save the disk', () => snapshot('disk')]]);
  const s = slider('Storage', 1, MAXDISK, 1, cfg.disk || gbs, v => v + ' GB', v => { cfg.disk = v === gbs && n ? 0 : v; saveCfg(); show(v); }); s.append(hint); show(cfg.disk || gbs);
  const m = slider('Memory', 256, MOSTMB, 128, memoryMB(), gb, v => { cfg.memory = v; saveCfg(); }); $('#cover .btns').before(autoSwitch([m, s]), m, s);
  const last = $('#cover .btns').lastChild; last.disabled = !n; last.title = n ? `${mb(n * BLOCK)} are stored in this browser` : 'Nothing is stored in this browser yet';
}
const powerOff = () => { const kept = keeping; stop(); startCard('Vesper is off', kept ? 'Your files are safe in this browser.' : 'Nothing was kept, the next start is a fresh one.', () => { cover(); start(); }); };
// Start downloading on the first visit too. Only the progress indicator depends on how much is cached.
const haveSystem = () => remote.looked ||= lookForSystem();
async function lookForSystem() {
  await remote.look(); if (remote.ready) return;
  const goal = () => Math.max(1, remote.goal), ring = el('button', { class: 'pb', id: 't-load', onclick: () => toast(ring.title) }), show = () => { const n = Math.min(remote.got, goal()), p = Math.floor(n / goal() * 100); ring.style.setProperty('--at', p + '%'); ring.title = `${mb(n)} of ${mb(goal())} of the system are loaded. Vesper can be used while the rest is loading.`; ring.setAttribute('aria-label', `Loading, ${p}%`); };
  let last = 0; remote.hooks.tell = () => {
    if (!remote.done) { if (performance.now() - last > 200) { last = performance.now(); show(); } return; }
    remote.hooks.tell = () => {}; ring.remove();
    toast(remote.lazy ? 'This browser is set to save data, so only what a start needs was loaded. The rest comes when a program needs it.' : remote.stored === remote.size ? 'The whole system is in this browser now. The next start needs no download.' : remote.ready && remote.stored ? `This browser gives the page little room: ${mb(remote.stored)} of ${mb(remote.size)} of the system stay in it. The next start needs no download, and the rest is loaded when a program needs it.` : 'This browser does not let the page keep the system, so every visit loads what it needs again.');
  };
  show(); tray.prepend(ring);
}
// The first pieces of the image go to the worker without being asked for.  What the machine wants before its turn is sent at once.
let pushing = new Set(); const late = [];      // late: what a start wanted besides the first pieces (tests/desktop.js: distro/start.list is out of date then)
const sendPiece = (w, i, v) => { if (w !== worker) return; if (typeof v === 'string') w.postMessage({ t: 'rom', i, v }); else w.postMessage({ t: 'rom', i, v }, [v.buffer]); };
async function pushFirst(w) {
  const pending = pushing = new Set(firstPieces), send = async (i, v) => { v = await v; if (pending.delete(i)) sendPiece(w, i, v); };
  if (REMOTE) return void await Promise.all([...pending].map(i => send(i, remote.image(i, true))));
  for (const i of pending) { if (w !== worker) return; await send(i, piece(i)); }
}
let turn = 0;                          // the start that counts: each one, and each stop(), makes those before it give up where they wait
async function start() {
  const me = ++turn, over = () => me !== turn;
  if (typeof WebAssembly !== 'object' || !WebAssembly.Suspending) {
    cover('This browser is missing a piece', 'Vesper runs every Linux process on its own WebAssembly stack, which needs JavaScript Promise Integration (JSPI). Chrome, Edge and other Chromium browsers have it from version 137 on; other browsers may have it, or a setting for it, by now.', [['Try again', () => location.reload(), true]]);
    return;
  }
  if (REMOTE) { await haveSystem(); remote.fill(); }
  const code = (await arrived('p-worker')).textContent; if (over()) return; const blob = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  worker = new Worker(blob); URL.revokeObjectURL(blob); pushFirst(worker).catch(broken);
  worker.onmessage = e => { const f = onworker[e.data.t]; if (f) f(e.data); };
  worker.onerror = e => { onworker.crash({ s: `${e.message} (${e.lineno}:${e.colno})` }); };
  playing = 0; setVolume(); connectSound(); keeping = false; upgradedDisk = false; let st = given, fresh = false; given = null;
  let blocks = null;
  // the browser compiles the kernel while the disk is looked for and, the first time, written
  const target = worker, sent = payload('kernel').then(kernel => target.postMessage({ t: 'compile', kernel }, [kernel.buffer])), initrd = payload('initrd'), shipped = async f => unpackDisk(new Blob([await payload('disk')]), f);
  if (cfg.keep) try {
    const mine = await lockDisk(); if (over()) return; if (!mine) toast('Vesper is open in another tab, which owns the disk. Changes made here are not kept.', true);
    else { fresh = !await store.count(); if (fresh) try { await shipped(l => { if (over()) throw new Error('over'); return store.put(l); }); } catch (e) { if (!over()) await store.clear().catch(() => {}); throw e; } if (over()) return; keeping = true; }
  } catch (e) { if (over()) return; keeping = false; toast('This browser does not let the page store anything, so changes are not kept. ' + (e.message || ''), true); }
  const other = cfg.keep && !keeping && await store.count().then(n => n > 0 && n < 8192, () => false);      // small enough for a copy in memory
  if (!keeping && !other) { blocks = []; await shipped(l => { blocks.push(...l); }); }
  if (!st && keeping && !fresh) st = await asleep(); if (!st && (fresh || blocks) && META.state) st = await readState(new Blob(await payloadParts('state'))).catch(() => null);
  if (over()) return; waking = st && { page: st.head.page, when: st.head.when, file: st.name }; let t0 = null;
  if (st) cover('Waking up…', 'Your programs go on in a moment.', []); else { t0 = makeTerm(0, 'Terminal'); t0.term.write('\x1b[38;5;242m'); }    // the kernel's log, until the first prompt
  await sent; const theInitrd = await initrd; if (over()) return;
  const size = st ? 0 : cfg.disk; cfg.disk = 0; saveCfg(); asked = size;        // asked for once: if that start fails, the disk is as before
  const m = { t: 'boot', hold: !!size, state: st && { json: st.head.dev, gz: st.head.gz, mem: st.mem, aux: st.aux }, root: +META.n, initrd: theInitrd, blocks, store: keeping || other ? diskName : null, diskSize: MAXDISK * GIB, keep: keeping, memory: automatic() ? AUTOMB : memoryMB(), start: automatic() ? STARTMB : 0, gpu: cfg.gpu, relay: cfg.relay, wisp: cfg.wisp, corsProxy: cfg.corsProxy,
    cmdline: `fb=${cfg.fb} ${size ? `vesper.disk=${size * 1024} ` : ''}${/*@cmdline*/''} ${keeping ? '' : 'vesper.volatile '}${cfg.cmdline}`, sizes: t0 ? [[t0.term.cols, t0.term.rows]] : [] };
  running = true;
  const transfers = [];
  if (m.initrd) transfers.push(m.initrd.buffer);
  if (blocks) for (const [, b] of blocks) transfers.push(b.buffer);
  post(m, transfers);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) { if (guestReady) ctl('S'); post({ t: 'save' }); } });
addEventListener('beforeunload', e => { post({ t: 'save' }); if (feeding) e.preventDefault(); });
BUILTIN.player = files => openPlayer(files);
window.vesper = { unpack, cfg, terms, post, ctl, fs, dusk, Win, newShell, openFiles, openEditor, openViewer, openPlayer, openPreview, openWeb, setScheme: paintTerms, openSettings, openScreen, openSoftware, openMonitor, launch, late, saveState, loadState, sleep, shares, connectShare, disconnectShare, hostFile, get ready() { return guestReady; } };
start();
