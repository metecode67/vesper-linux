// Files from and to the computer in front of the user.  The machine's half is take() in distro/src/filesd.c.
const downloads = new Map();                            // what programs in the machine send (vesper get), see main.js
const uploads = new Map(); let more = null;             // main.js still has the two lines of how it was before
let feeding = 0;                                        // files are on their way: not the moment to save the machine or to leave
const AHEAD = 6 << 20, CHUNK = 60000;                   // how much may be on its way: with less, large files wait for the machine; with more, stopping takes long
// files: [{ file, path }, { dir: path }], paths below `dir`, a folder before what is in it.  -> how many were left out.  how: a (ask), w (write into what is there)
async function bring(label, how, dir, files) {
  const size = files.reduce((n, f) => n + (f.file ? f.file.size : 0), 0), answers = []; let id, sent = 0, back = 0, room = null, over = false; const unread = [];
  feeding++; const more = () => { if (room && (over || sent - back < AHEAD)) { room(); room = null; } };
  const job = jobs.run(label, 'take', how, dir, size, { id: i => { id = i; }, seen: d => { back = d; more(); }, onpart: d => { for (const c of d) { const f = answers.shift(); if (f) f(c === 103); } } });       // g: go on
  const end = job.finally(() => { over = true; feeding--; more(); for (const f of answers.splice(0)) f(false); }); end.catch(() => {});
  for (const f of files) {
    if (over) break; if (f.dir) { fs.feed(id, 'D', f.dir); continue; }
    const n = f.file.size, go = new Promise(r => { answers.push(r); }); fs.feed(id, 'F', `${n}\0${f.file.lastModified || 0}\0${f.path}`);
    if (n > 1 << 20 && !await go) continue;             // it is left out: small ones are sent all the same, which is quicker than to wait for the answer
    for (let o = 0; o < n && !over; o += 1 << 20) {
      let d; try { d = new Uint8Array(await f.file.slice(o, o + (1 << 20)).arrayBuffer()); } catch { unread.push(f.path); fs.feed(id, 'X', ''); break; }
      for (let i = 0; i < d.length; i += CHUNK) fs.feed(id, 'W', d.subarray(i, i + CHUNK));
      sent += d.length; if (sent - back >= AHEAD && !over) await new Promise(r => { room = r; });
    }
  }
  if (!over) fs.feed(id, 'E', ''); const r = await end;
  if (unread.length) toast(`${unread.length === 1 ? `“${baseOf(unread[0])}” could` : `${unread.length} files could`} not be read by the browser.`, true);
  return { left: +r.text, id };
}
const upload = (list, dir) => guard((async () => {
  if (!list.length) return; if (!guestReady) throw new Error('The system is still starting.');
  const files = list.filter(f => f.file), n = files.reduce((n, f) => n + f.file.size, 0);
  if (n > 5e7 && keeping) {            // rather now than in the middle of it
    let q = await browserRoom().catch(() => null);
    if (q && q.left < n * 1.02 && q.more && await ask({ title: 'More room is needed', text: `This is ${mb(n)}, but the browser lets this page store only ${mb(Math.max(0, q.left))} more. Allow more? The browser may ask you, too.`, buttons: ['Cancel', 'Allow more'], parent: null })) { await askRoom(); q = await browserRoom(); }
    if (q && q.left < n * 1.02) throw new Error(`Not enough room: this is ${mb(n)}, and the browser lets this page store only ${mb(Math.max(0, q.left))} more.`);
  }
  const tops = [...new Set(list.map(f => (f.dir || f.path).split('/')[0]))], label = `Bringing in ${some(tops)}`, r = await bring(label, 'a', dir, list);
  past.add({ label, id: r.id }); const all = files.length - r.left; if (all > 0) toast(all === 1 ? `“${baseOf(files[0].path)}” is in ${dir}` : `${all.toLocaleString()} files are in ${dir}`);
})());
// writes into the file if there is one, and keeps its permissions.  data: text, bytes or a Blob
const writeFile = async (path, data) => { await bring(`Writing ${baseOf(path)}`, 'w', dirOf(path), [{ file: data instanceof Blob ? data : new Blob([data]), path: baseOf(path) }]); };
const feed = [], pushFeed = () => { for (const f of feed.splice(0)) writeFile(f.path, f.file).then(() => f.done && f.done(''), e => f.done && f.done(e.message)); };

function pickUpload(dir, folder) {
  const i = el('input', { type: 'file', multiple: true, onchange: () => {
    const l = [], dirs = new Set(); for (const f of i.files) { const path = f.webkitRelativePath || f.name; for (let k = path.indexOf('/'); k > 0; k = path.indexOf('/', k + 1)) { const d = path.slice(0, k); if (!dirs.has(d)) { dirs.add(d); l.push({ dir: d }); } } l.push({ file: f, path }); }
    upload(l, dir);
  } }); if (folder) i.webkitdirectory = true; i.click();
}
const uploadMenu = dir => [{ label: 'Files…', icon: 'page', run: () => pickUpload(dir) }, { label: 'A folder…', icon: 'folder', run: () => pickUpload(dir, true) }];

// ---- dropped on the page, folders too
let dragDepth = 0; const dropped = () => { dragDepth = 0; $('#drop').hidden = true; };
addEventListener('dragenter', e => { if (e.dataTransfer.types.includes('Files')) { dragDepth++; if (!(e.target.closest && e.target.closest('.fileview, .places, .pathbar'))) $('#drop').hidden = false; e.preventDefault(); } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('dragleave', () => { if (--dragDepth <= 0) dropped(); });
addEventListener('drop', e => { e.preventDefault(); dropped(); if (e.dataTransfer.files.length) takeDrop(e.dataTransfer, DESKTOP); });
async function takeDrop(dt, dir) {
  const items = [...dt.items].map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean), out = [];
  if (!items.length) return upload([...dt.files].map(f => ({ file: f, path: f.name })), dir);
  const walk = async (x, at) => {
    if (x.isFile) { out.push({ file: await new Promise((ok, no) => x.file(ok, no)), path: at + x.name }); return; }
    const r = x.createReader(); out.push({ dir: at + x.name });
    for (;;) { const l = await new Promise((ok, no) => r.readEntries(ok, no)); if (!l.length) break; for (const y of l) await walk(y, at + x.name + '/'); }
  };
  await guard((async () => { for (const x of items) await walk(x, ''); })()); return upload(out, dir);
}

// ---- to the computer
// Pieces become a Blob now and then: the browser can put that on the disk, bytes in the page stay in memory
const collect = () => { let l = [], n = 0; const all = [], put = d => { l.push(d.slice()); if ((n += d.length) > 32 << 20) end(); }, end = () => { if (l.length) all.push(new Blob(l)); l = []; n = 0; return all; }; return { put, end }; };
const download = paths => guard((async () => {
  const st = await fs.stat(...paths), one = st.length === 1; if (!st.length) throw new Error('It is not there any more.');
  if (one && st[0].type === '-') { const c = collect(); let n = 0, j = null; await jobs.run(`Taking out ${some(paths)}`, 'read', paths[0], 0, 1e15, { job: x => { j = x; }, onpart: d => { c.put(d); n += d.length; j.tell(n, st[0].size, ''); } }); save(baseOf(paths[0]), c.end()); return; }
  // tar packs them, and the browser compresses, which is many times as fast here
  const dir = dirOf(paths[0]), z = new CompressionStream('gzip'), w = z.writable.getWriter(), blob = new Response(z.readable).blob(); let n = 0, all = 0, j = null; blob.catch(() => {}); fs.call('size', ...paths).then(r => { all = +r.text.split(' ')[0]; }, () => {});
  try {
    const r = await jobs.run(`Packing ${some(paths)}`, 'exec', dir, `tar cf - ${await named(paths)} 2>/dev/null`, { job: x => { j = x; }, onpart: d => { n += d.length; w.write(d.slice()).catch(() => {}); j.tell(all ? Math.min(n, all) : 0, all, ''); } });
    if (+r.text && !n) throw new Error('Packing failed'); if (+r.text) toast('Some files could not be read and are not in the archive.', true);
  } catch (e) { w.abort().catch(() => {}); throw e; }
  await w.close(); save((one ? baseOf(paths[0]) : baseOf(dir) === '/' ? 'files' : baseOf(dir)) + '.tar.gz', [await blob]);
})());
