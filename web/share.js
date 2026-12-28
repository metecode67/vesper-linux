// ------------------------------------------------------------- folders of this computer
// A folder that the person picks appears in the machine as /mnt/NAME.  The worker does the work (folder.js), here are the buttons.
// Only what is picked can be reached, for reading unless they say otherwise.  The browser remembers the folders, but after each
// start nothing is connected before a click.  A page that was opened from a file does not remember them, because browsers let all such
// pages read what one of them keeps.
const shares = new Map();       // name -> { name, handle, write, on, files }, those that were connected before as well
const mountOf = s => '/mnt/' + s.name, connected = () => [...shares.values()].filter(s => s.on);
let shareStore = null, shareRefused = false, unsavedFiles = 0, askedFile = 0; const askedFiles = new Map();
const shareDb = () => shareStore ||= new Promise((ok, no) => { const r = indexedDB.open('vesper-folders', 1); r.onupgradeneeded = () => r.result.createObjectStore('folders', { keyPath: 'name' }); r.onerror = () => no(r.error); r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); shareStore = null; }; ok(r.result); }; });       // closed when “Wipe all storage” deletes it
async function remembered(f) { if (location.protocol === 'file:') return null; try { const db = await shareDb(); return await new Promise((ok, no) => { const r = f(db.transaction('folders', 'readwrite').objectStore('folders')); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); } catch { return null; } }       // without it, folders are only picked again
remembered(s => s.getAll()).then(l => { for (const s of l || []) if (!shares.has(s.name)) shares.set(s.name, { ...s, on: false }); sharesChanged(); });

const shareMark = el('button', { class: 'pb', id: 't-share', hidden: true, 'aria-label': 'Folders of this computer', onclick: e => shareBox(e), html: icon('link') });
$('#tray').prepend(shareMark);
function sharesChanged() {
  const l = connected(); shareMark.hidden = !l.length; shareMark.title = `Connected with this computer: ${l.map(s => s.name + (s.write ? '' : ' (read only)')).join(', ')}`;
  if (settingsWin && settingsWin.at === 'folders') settingsWin.page('folders'); dispatchEvent(new Event('vesper-shares'));
}
// a name for /mnt that no other has
function shareName(n) { n = [...n].map(c => c < ' ' || '/\\\x7f'.includes(c) ? '-' : c).join('').replace(/^[.\s-]+|[.\s:]+$/g, '').slice(0, 80) || 'Folder'; for (let i = 1; ; i++) { const x = i > 1 ? `${n} ${i}` : n; if (!shares.has(x)) return x; } }
async function sameShare(handle) { for (const s of shares.values()) if (s.handle && await s.handle.isSameEntry(handle).catch(() => false)) return s; return null; }
const quietly = c => fs.sh(c).catch(() => {});
// A machine that was saved with folders goes on without them: what waits for them gets an error
const CUT = String.raw`grep ' hostfolder ' /proc/mounts | cut -d' ' -f2 | sed 's/\\/\\0/g' | while read -r d; do d=$(printf %b "$d"); umount -f "$d" 2>/dev/null || umount -l "$d"; rmdir "$d"; done`;

async function connectShare(s) {
  if (!guestReady) throw new Error('Vesper is still starting.'); const at = sh(mountOf(s));
  shareRefused = false; post({ t: 'folder', op: 'add', name: s.name, write: s.write, ...(s.files ? { files: s.files, paths: s.files.map(f => f.webkitRelativePath) } : { handle: s.handle }) });
  await quietly(`while mountpoint -q ${at}; do umount -l ${at} || break; done`);
  try { await fs.sh(`mkdir -p ${at} && mount -t hostfolder -o nosuid,nodev,${s.write ? 'rw' : 'ro'} ${sh(s.name)} ${at}`); } catch (e) { post({ t: 'folder', op: 'drop', name: s.name }); await quietly(`rmdir ${at}`); throw new Error(shareRefused ? 'This browser does not hand folders to the machine.' : `“${s.name}” could not be connected: ${e.message}`); }
  s.on = true; shares.set(s.name, s); sharesChanged(); if (s.handle) remembered(d => d.put({ name: s.name, handle: s.handle, write: s.write })); return s;
}
async function disconnectShare(s, sure) {
  if (s.on && !sure) { const l = await askWorker({ op: 'unsaved', name: s.name }).catch(() => null); if ((!l || l.length) && !await ask({ title: `Disconnect “${s.name}”`, icon: tile('link', 'rose'), text: [l ? `Programs still have files in it open that they have written to: ${l.slice(0, 4).join(', ')}${l.length > 4 ? '…' : ''}.` : 'Something is still being written to it, or the machine is too busy to say.', 'What they have not finished is lost. The files on your computer stay as they were before.'], buttons: ['Cancel', 'Disconnect'], danger: true })) return false; }
  s.on = false; post({ t: 'folder', op: 'drop', name: s.name }); if (guestReady) await quietly(`umount ${sh(mountOf(s))} 2>/dev/null || umount -l ${sh(mountOf(s))}; rmdir ${sh(mountOf(s))}`);
  if (!s.handle) shares.delete(s.name); sharesChanged(); return true;
}
async function forgetShare(s) { if (await disconnectShare(s)) { shares.delete(s.name); await remembered(d => d.delete(s.name)); sharesChanged(); } }
// one that was connected before: the browser may ask whether it is still all right
const reconnectShare = s => shareTry(async () => { if (s.handle.requestPermission && await s.handle.requestPermission({ mode: s.write ? 'readwrite' : 'read' }) !== 'granted') throw new Error(`The browser does not allow “${s.name}” any more. Connect the folder again to choose it anew.`); await connectShare(s); openFiles(mountOf(s)); });
const shareWritable = (s, on) => shareTry(async () => {
  if (on && s.handle.requestPermission && await s.handle.requestPermission({ mode: 'readwrite' }) !== 'granted') { sharesChanged(); throw new Error('The browser did not allow it, so the folder stays read-only.'); }
  if (s.on) { if (!on) { const l = await askWorker({ op: 'unsaved', name: s.name }); if (l.length) { sharesChanged(); throw new Error(`Programs are still writing to it: ${l[0]}`); } } if (on) post({ t: 'folder', op: 'write', name: s.name, on }); try { await fs.sh(`mount -o remount,${on ? 'rw' : 'ro'} ${sh(mountOf(s))}`); } catch (e) { sharesChanged(); throw e; } if (!on) post({ t: 'folder', op: 'write', name: s.name, on }); }
  s.write = on; remembered(d => d.put({ name: s.name, handle: s.handle, write: on })); sharesChanged();
});
async function shareTry(f) { try { return await f(); } catch (e) { if (e.name !== 'AbortError') toast(e.message, true); return null; } }

// The browser's own dialog to pick a folder, then ours
const canPick = typeof showDirectoryPicker === 'function', canList = 'webkitdirectory' in HTMLInputElement.prototype;
const pickShare = () => shareTry(async () => {
  if (!guestReady) throw new Error('Vesper is still starting.'); if (canPick) return offerShare(await showDirectoryPicker({ id: 'vesper', mode: 'read' }));
  if (!canList) throw new Error('This browser cannot open folders.');
  const files = await new Promise(ok => { const i = el('input', { type: 'file', webkitdirectory: true, multiple: true, onchange: () => ok([...i.files]), oncancel: () => ok(null) }); i.click(); }); if (!files) return null; if (!files.length) throw new Error('There is nothing in this folder.');
  const s = await connectShare({ name: shareName(files[0].webkitRelativePath.split('/')[0]), files, write: false }); openFiles(mountOf(s)); return s;
});
async function offerShare(handle) {
  const old = await sameShare(handle); if (old && old.on) { openFiles(mountOf(old)); return old; } const name = old ? old.name : shareName(handle.name || 'Folder');
  const r = await ask({ title: `Connect “${name}”`, icon: tile('link', 'sea'), text: `The programs in Vesper will see this folder of your computer, and everything in it, as /mnt/${name}. You can disconnect it at any time in the panel.`, fields: [{ name: 'w', type: 'checkbox', label: 'They may also change, add and delete files in it', value: old && old.write }], buttons: ['Cancel', 'Connect'] });
  if (!r) return null; let write = r.values.w; if (write && handle.requestPermission && await handle.requestPermission({ mode: 'readwrite' }) !== 'granted') { write = false; toast('The browser did not allow changes, so the folder is read-only.'); }
  const s = await connectShare({ name, handle, write }); openFiles(mountOf(s)); return s;
}
// a folder can be dropped on what connects one
function shareDrop(e) {
  e.addEventListener('dragover', ev => { if (ev.dataTransfer.types.includes('Files')) { ev.preventDefault(); ev.stopPropagation(); ev.dataTransfer.dropEffect = 'link'; e.classList.add('drop'); } }); e.addEventListener('dragleave', () => e.classList.remove('drop'));
  e.addEventListener('drop', ev => { ev.preventDefault(); ev.stopPropagation(); e.classList.remove('drop'); const i = ev.dataTransfer.items[0], h = i && i.getAsFileSystemHandle ? i.getAsFileSystemHandle() : null; shareTry(async () => { const x = await h; if (!x) throw new Error('This browser cannot connect folders that are dropped.'); if (x.kind !== 'directory') throw new Error('This is a file. Only folders can be connected.'); return offerShare(x); }); }); return e;
}

// ---- where they are shown: the panel, the settings, the places of the file manager
const shareRow = s => {
  const b = (n, f, c = '') => el('button', { class: 'btn ' + c, onclick: f }, n), w = el('input', { type: 'checkbox', checked: s.write, onchange: () => shareWritable(s, w.checked) });
  return el('div', { class: 'share' + (s.on ? '' : ' off') }, el('span', { class: 'sharepic', html: icon('folder') }), el('div', {}, el('b', {}, s.name), el('small', {}, s.on ? `${mountOf(s)}${s.write ? '' : ', read only'}` : 'Not connected')),
    el('div', { class: 'btns' }, s.on ? [b('Open', () => { closeMenus(); openFiles(mountOf(s)); }), b('Disconnect', () => { closeMenus(); disconnectShare(s); })] : [b('Connect', () => reconnectShare(s), 'main'), b('Forget', () => forgetShare(s))]), s.handle && canPick ? el('label', { class: 'check' }, w, el('span', {}, 'Programs may change it')) : null);
};
const shareBox = e => panelBox(e, el('div', { class: 'shares' }, connected().map(shareRow)), el('div', { class: 'btns end' }, el('button', { class: 'btn', onclick: () => { closeMenus(); openSettings('folders'); } }, 'All folders…')));
function sharePage() {
  const l = [...shares.values()], add = shareDrop(el('button', { class: 'btn main', onclick: pickShare }, 'Connect a folder…'));
  return [el('p', { class: 'note' }, 'A folder of your computer can appear in Vesper as /mnt/NAME, for all programs. They reach only the folders that you choose here, and nothing is connected again after a start before you click on it.'), el('div', { class: 'btns' }, add), l.length ? el('div', { class: 'shares' }, l.map(shareRow)) : null,
    el('p', { class: 'note' }, canPick ? 'What a program writes reaches your computer when it closes the file. Links, permissions and owners cannot be stored in such a folder.' : canList ? 'This browser lets a page only read folders, as they are at the moment when you choose them. Chrome and Edge can also write, and see what changes.' : 'This browser cannot open folders. Chrome and Edge can.')];
}
const sharePlaces = () => [...[...shares.values()].map(s => ({ path: mountOf(s), icon: 'link', name: s.name, off: !s.on, run: s.on ? null : () => reconnectShare(s), menu: s.on ? ['-', { label: 'Disconnect', run: () => disconnectShare(s) }, { label: 'Settings…', run: () => openSettings('folders') }] : [{ label: 'Connect', run: () => reconnectShare(s) }, { label: 'Forget', run: () => forgetShare(s) }] })),
  ...(canPick || canList ? [{ path: null, icon: 'plus', name: 'Connect a folder…', off: true, run: pickShare, ready: shareDrop }] : [])];

// ---- with the worker
const askWorker = d => new Promise((ok, no) => { const id = ++askedFile; askedFiles.set(id, [ok, no]); post({ t: 'folder', id, ...d }); setTimeout(() => { if (askedFiles.delete(id)) no(new Error('The machine does not answer.')); }, 60000); });
// A path in a connected folder -> the browser's own File, with all that Linux has written to it.  Everything else -> null
async function hostFile(path) { const s = connected().find(s => path.startsWith(mountOf(s) + '/')); return s ? askWorker({ op: 'file', name: s.name, path: path.slice(mountOf(s).length + 1) }) : null; }
let shareNews = new Set(), shareTimer = 0;
function shareSays(d) {
  const s = shares.get(d.name);
  if (d.id) { const f = askedFiles.get(d.id); askedFiles.delete(d.id); if (f) d.err ? f[1](new Error(d.err)) : f[0](d.r); }
  else if (d.what === 'start') { for (const x of [...shares.values()]) { x.on = false; if (!x.handle) shares.delete(x.name); } unsavedFiles = 0; sharesChanged(); if (waking) { const t = setInterval(() => { if (guestReady) { clearInterval(t); quietly(CUT); } }, 300); } }
  else if (d.what === 'unsaved') unsavedFiles = d.more;
  else if (d.what === 'failed') toast(`${d.more.path} could not be written to your computer: ${d.more.why}`, true);
  else if (d.what === 'refused') shareRefused = true;
  else if (d.what === 'lost' && s && s.on) { disconnectShare(s, true); toast(`“${s.name}” is not connected any more: the browser took the permission back.`, true); }
  else if (d.what === 'changed' && s && s.on) { for (const p of d.more) shareNews.add(p ? `${mountOf(s)}/${p}` : mountOf(s)); shareTimer ||= setTimeout(() => { shareTimer = 0; const l = shareNews; shareNews = new Set(); for (const w of fileWins) for (const v of w.tabs) if (l.has(v.path)) v.load(v.path, true).catch(() => {}); }, 1200); }       // Linux may believe its own copy for a second
}
addEventListener('beforeunload', e => { if (unsavedFiles) e.preventDefault(); });
