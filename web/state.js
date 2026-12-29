// The running machine, saved: with its programs and their windows, not only its disk.  As a file, or in this browser while it sleeps.
// The file: "VSTATE01", u32 length, JSON, then memory, the devices' bytes (see worker.js), and the disk as in a .vdisk
const STATE = 'VSTATE01';
const geo = w => ({ x: w.x, y: w.y, w: w.w, h: w.h, old: w.old, state: w.state, before: w.before, min: w.minimized, above: !!w.above, z: +w.root.style.zIndex || 0 });
function setGeo(w, g) {
  const n = g.state !== 'normal' && g.old ? g.old : [g.x, g.y, g.w, g.h]; w.state = 'normal'; [w.x, w.y, w.w, w.h] = n.map(Number); w.above = g.above; w.keepIn(); w.apply();
  if (g.state !== 'normal') { w.setState(g.state); w.before = g.before; } if (g.min) w.minimize(true); w.suit();
}
// all that is on the desktop.  The machine must be waiting, or its output goes on
async function pageState() {
  await Promise.all([...terms.values()].map(t => new Promise(r => t.term.write('', r)))); const active = Win.active;
  const mark = w => ({ ...geo(w), on: w === active || undefined }), views = [...dusk.views.values()];
  return {
    terms: termStates(mark),
    views: views.map(v => ({ p: v.p, tree: v.tree, icon: v.icon ? base64(v.icon) : null, geo: v.win ? mark(v.win) : null })), up: dusk.up, cursor: dusk.cursor ? base64(dusk.cursor) : null, text: dusk.text || '',
    files: [...fileWins].map(f => ({ tabs: f.tabs.map(t => t.path).filter(Boolean), at: f.tabs.indexOf(f.view), geo: mark(f.win) })), watches: [...fs.watchers.keys()], calls: fs.n,
    editors: [...editors].map(e => ({ ...e.win.texts(), geo: mark(e.win) })), screen: screenWin && screenWin.used ? mark(screenWin) : null,
  };
}
function restorePage(s) {
  // the windows of the editor from before: a machine that has slept here brings the same ones, and one from a file its own.  Unsaved text of another machine stays
  for (const e of [...editors]) if (e.aside || !e.docs.some(d => d.dirty)) e.quit(); for (const [, d] of allDocs()) Object.assign(d, { id: draftId(), drafts: [] });
  const jobs = [], later = (g, f) => jobs.push([g ? g.z : 0, g, f]);
  const terminal = termRestorer(); for (const t of s.terms) later(t.geo, () => terminal(t));
  // windows of programs, as their messages would come; what belongs to another window comes after it
  if (s.up) { dusk.up = true; dusk.text = s.text; if (s.cursor) duskMessage(fromBase64(s.cursor)); }
  const show = v => { fromDusk.w(JSON.stringify(v.p)); if (v.icon) fromDusk.i(fromBase64(v.icon)); if (v.tree) fromDusk.t(v.tree); const x = dusk.views.get(v.p.id); return x && x.win; };
  for (const v of s.views) if (v.geo && v.p.kind === 'window') later(v.geo, () => show(v));
  fs.n = s.calls || 0; fs.up = true; for (const id of s.watches || []) fs.send('0', 'unwatch', String(id));
  for (const f of s.files) later(f.geo, () => { const w = openFiles(f.tabs[0] || HOME); for (const p of f.tabs.slice(1)) w.newTab(p); if (w.tabs[f.at]) w.show(w.tabs[f.at]); return w.win; });
  for (const e of s.editors) later(e.geo, () => restoreEditor(e));
  if (s.screen) later(s.screen, () => { const w = openScreen(true); w.used = true; return w; });
  let front = null; for (const [, g, f] of jobs.sort((a, b) => a[0] - b[0])) { const w = f(); if (w && g && !w.away) { setGeo(w, g); if (g.on) front = w; } }
  for (const v of s.views) if (!v.geo || v.p.kind !== 'window') show(v);
  if (front && !front.minimized) front.focus(); else Win.none(); dusk.screen();
}

// ------------------------------------------------------------- taking it out of the machine
let stated = null;
// -> { head, mem, aux, blocks }; the machine waits until goon
async function takeState(gz) {
  const r = await Promise.race([new Promise(ok => { stated = ok; post({ t: 'savestate', gz }); }), wait(60000).then(() => ({ why: 'the machine does not answer' }))]); stated = null;
  if (r.why) throw new Error(r.why);
  return { head: { version: VERSION, machine: MACHINE, when: Date.now(), gz, dev: r.json, page: await pageState() }, mem: r.mem, aux: r.aux, blocks: r.blocks };
}
const stateFile = (head, parts) => { const j = enc.encode(JSON.stringify({ ...head, sizes: parts.map(b => b.size) })), n = new DataView(new ArrayBuffer(4)); n.setUint32(0, j.length); return new Blob([STATE, n.buffer, j, ...parts]); };
// a file or blob -> { head, mem, aux, disk }, parts of it that are read later; null: it is something else
async function readState(file) {
  const b = await bytesOf(file.slice(0, 12)); if (dec.decode(b.subarray(0, 8)) !== STATE) return null;
  const n = new DataView(b.buffer).getUint32(8); let head; try { head = JSON.parse(await file.slice(12, 12 + n).text()); } catch { throw new Error('the file is cut off'); }
  let at = 12 + n; const [mem, aux, disk] = head.sizes.map(s => { const p = file.slice(at, at + s); at += s; return p; }); if (at > file.size) throw new Error('the file is cut off');
  return { head, mem, aux, disk };
}
const canSave = () => { if (exporting) return false; if (!running || !guestReady) { toast('The system is still starting.', true); return false; } if (feeding) { toast('Files are being copied into the machine. Wait until that is done.', true); return false; } return true; };
const stateFailed = e => toast(`The running machine could not be saved: ${e.message || e}. The disk can be saved in any case.`, true);
async function saveState() {
  if (!canSave()) return; exporting = true; const t = toast('Saving the running machine…'); t.classList.add('stay');
  try {
    const s = await takeState(true); post({ t: 'goon' }); let disk; try { disk = await packDisk(MAXDISK * GIB, diskBlocks(s.blocks)); } finally { post({ t: 'settled' }); }
    const f = stateFile(s.head, [s.mem, s.aux, disk]), d = new Date(), two = n => String(n).padStart(2, '0');
    if (await save(`vesper-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.vstate`, [f])) toast(`The running machine is saved (${mb(f.size)}).`);
  } catch (e) { post({ t: 'goon' }); post({ t: 'settled' }); stateFailed(e); } finally { t.remove(); exporting = false; }
}

// ------------------------------------------------------------- sleeping: kept next to the disk until the next start
const sleepDB = f => new Promise((ok, no) => {
  const r = indexedDB.open(diskName + '-state', 1); r.onupgradeneeded = () => r.result.createObjectStore('state'); r.onerror = () => no(r.error);
  r.onsuccess = () => { const t = r.result.transaction('state', 'readwrite'), q = f(t.objectStore('state')); t.oncomplete = () => { r.result.close(); ok(q.result); }; t.onerror = t.onabort = () => { r.result.close(); no(t.error || new Error('the browser did not store it')); }; };
});
const forgetSleep = () => sleepDB(o => o.delete('state')).catch(() => {});
// The first block has the time of the last mount: if that is another one, the disk was used without the programs that slept
const firstBlock = async () => { const b = (await store.range(0, 0))[0]; return b ? b[1] : new Uint8Array(0); };
// Texts that were not saved yet, in the editor of a machine that cannot go on.  They are offered like those that a closed page has left (lostDrafts() in editor.js)
const slept = [];
function rescue({ page, when = 0 }) {
  for (const e of page && page.editors || []) for (const { path, draft: d } of e.tabs || [e]) if (d && typeof d.text === 'string') {
    if (d.id) { slept.push({ ...d, when }); continue; }
    // Vesper 3.0 kept the text, what was saved of it, and which line ends it had
    const eol = d.crlf ? '\r\n' : '\n', saved = encodeText(String(d.saved || '').split('\n').join(eol), 'utf-8'); slept.push({ path: path || null, id: draftId(), eol, code: 'utf-8', mtime: 0, size: path ? saved.length : -1, hash: hashOf(saved), when, files: [], text: d.text });
  }
  return slept.length > 0;
}
async function asleep() {
  let s; try { s = await sleepDB(o => o.get('state')); } catch { return null; } if (!s) return null;
  const b = await firstBlock(), same = b.length === s.first.length && b.every((x, i) => x === s.first[i]);
  if (same && s.head.machine === MACHINE) return s;
  if (!rescue(s.head)) await forgetSleep(); toast(same ? 'Vesper has been updated since it went to sleep, so the programs that were open could not go on. Your files are all there.' : 'The disk was used while Vesper slept, so the programs that were open could not go on.', true); return null;
}
async function sleep() {
  if (!canSave()) return; if (!keeping) { toast('Nothing is kept in this browser at the moment, so Vesper cannot sleep. You can save the running machine as a file.', true); return; }
  exporting = true; cover('Going to sleep…', 'The programs that are open are stored in this browser.', []);
  try {
    const s = await takeState(false), room = await browserRoom(); if (s.blocks.length) throw new Error('the browser does not store everything at the moment');
    if (room.left < s.mem.size + s.aux.size) { await askRoom(); if ((await browserRoom()).left < s.mem.size + s.aux.size) throw new Error(`that needs ${mb(s.mem.size + s.aux.size)}, and this browser lets the page store only ${mb(room.left)} more`); }
    const first = await firstBlock(); await sleepDB(o => o.put({ head: s.head, mem: s.mem, aux: s.aux, first }, 'state')); stop(true); for (const e of editors) e.aside = true;      // they are in what sleeps
    cover('Vesper is asleep', 'You can close this tab. Your programs go on where they were as soon as you come back.', [['Wake up', () => { cover(); start(); }, true], ['Shut down instead', async () => { for (const e of editors) e.aside = false; await forgetSleep(); powerOff(); }]]);
  } catch (e) { await forgetSleep(); post({ t: 'goon' }); post({ t: 'settled' }); cover(); stateFailed(e); } finally { exporting = false; }
}
