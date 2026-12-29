// Work with files that takes long: the window that shows it, what it asks, and undoing it.  The other half is "moving things" in distro/src/filesd.c.
const span = s => s < 50 ? `${Math.max(1, Math.round(s))} seconds` : s < 90 ? 'a minute' : s < 5400 ? `${Math.round(s / 60)} minutes` : `${Math.round(s / 3600)} hours`;
const some = l => l.length === 1 ? `“${baseOf(l[0])}”` : `${l.length.toLocaleString()} items`;
class Job {                            // one line of the window.  stop(), hold(on): how to end it, and to let it wait
  constructor(label, stop, hold) { Object.assign(this, { label, onstop: stop, onhold: hold, t0: performance.now(), held: false, heldFor: 0, last: [0, 0], rate: 0 }); this.timer = setTimeout(() => this.show(), 500); }
  show() {
    const b = (label, f) => el('button', { class: 'btn', onclick: f }, label);
    this.row = el('div', { class: 'job' }, el('b', { title: this.label }, this.label), el('div', { class: 'jobbtns' }, this.onhold ? this.wait = b('Pause', () => this.hold(!this.held)) : null, b('Stop', () => { this.stopped = true; if (this.held) this.hold(false); this.onstop(); })), this.bar = el('progress', { max: 1 }), this.text = el('small', {}, '…'), this.what = el('small', {}));
    if (!Job.win) { const a = area(); Job.win = new Win({ title: 'File operations', w: Math.min(400, a.w - 20), h: 90, x: a.w - 420, y: a.h - 120, content: el('div', { class: 'jobs' }), resizable: false, icon: tile('copy', 'sea'), onfocus: () => {}, onclose: () => { Job.win.minimize(true); return false; } }); }
    $('.jobs', Job.win.body).append(this.row); Job.fit(); if (this.at) this.tell(...this.at);
  }
  static fit() { const b = $('.jobs', Job.win.body), n = b.childElementCount, w = Job.win; if (!n) { Job.win = null; w.onclose = null; w.destroy(); return; } w.h = Math.min(420, b.scrollHeight && n * 92); w.keepIn(); w.apply(); }
  hold(on) { this.held = on; if (on) this.heldAt = performance.now(); else this.heldFor += performance.now() - this.heldAt; this.wait.textContent = on ? 'Go on' : 'Pause'; this.onhold(on); if (on) this.text.textContent = 'Waiting'; }
  tell(done, all, name, files = 0) {       // bytes of how many; -1: still counting
    this.at = [done, all, name, files]; if (!this.row || this.held) return; const now = performance.now() - this.heldFor, [t, d] = this.last, count = `${files.toLocaleString()} file${files === 1 ? '' : 's'}`;
    if (now - t > 900) { if (t && done >= d) { const r = (done - d) / (now - t) * 1000; this.rate = this.rate ? this.rate * .7 + r * .3 : r; } this.last = [now, done]; }
    if (done < 0 || !all) { this.bar.removeAttribute('value'); this.text.textContent = done < 0 ? `Counting: ${count}, ${mb(all)}` : files ? count : 'Working…'; }
    else { this.bar.value = done / all; this.text.textContent = `${mb(done)} of ${mb(all)}${this.rate > 1 && now - this.t0 > 2500 ? `, ${mb(this.rate)}/s, about ${span((all - done) / this.rate)} left` : ''}`; }
    this.what.textContent = this.what.title = name;
  }
  end() { clearTimeout(this.timer); if (this.row) { this.row.remove(); this.row = null; Job.fit(); } }
}
const jobs = {
  // an operation of filesd -> its answer; an error has the number of the job, too.  more, besides what fs.call() takes: job(j) gets the line, seen(done) hears of the progress
  async run(label, op, ...a) {
    const more = typeof a[a.length - 1] === 'object' && !Array.isArray(a[a.length - 1]) ? a.pop() : {}; let id; const j = new Job(label, () => fs.cancel(id), on => fs.send('0', on ? 'pause' : 'resume', id)); if (more.job) more.job(j);
    try { const r = await fs.call(op, ...a, { onquestion, ...more, onprogress: (...p) => { if (!more.job) j.tell(...p); if (more.seen) more.seen(p[0]); }, id: i => { id = i; if (more.id) more.id(i); } }); r.id = id; return r; } catch (e) { e.id = id; throw e; } finally { j.end(); }
  },
};
const guard = p => p.catch(e => { if (e.message !== 'Stopped') toast(e.message, true); });

// ------------------------------------------------------------- what a job asks
// for the buttons and the letters see filesd.c.  The first button ends the job
async function pickOne(o, letters, forAll) {
  const r = await ask({ parent: Win.active && Win.active.modal ? null : Win.active, ...o, fields: forAll ? [{ name: 'all', type: 'checkbox', label: forAll }] : [] }); if (!r) return 'x';
  const c = letters[o.buttons.indexOf(r.button)]; return r.values.all && c !== 't' ? c.toUpperCase() : c;
}
async function onquestion(what, l) {
  if (what === 'there') {
    const one = i => { const [type, , mode, size, mtime] = l[i].split(' '); return { name: l[i + 1], type, link: null, mode: parseInt(mode, 8), size: +size, mtime: +mtime * 1000 }; }, a = one(2), b = one(5), dirs = a.type === 'd' && b.type === 'd', when = fileDates();
    const row = (label, e, more) => el('div', { class: 'askfile' }, el('img', { alt: '', src: picOf(e, '') }), el('div', {}, el('b', {}, label), el('span', {}, `${e.type === 'd' ? 'Folder' : mb(e.size)}, changed ${when(e.mtime)}${more}`))), newer = a.mtime === b.mtime ? '' : a.mtime > b.mtime ? ' (newer)' : ' (older)', same = !dirs && a.size === b.size && a.mtime === b.mtime;
    return pickOne({ title: 'Already there', text: [`“${b.name}” is already in ${dirOf(l[1])}.`, row('There now', b, ''), row(dirs ? 'To be put into it' : 'To be put in its place', a, same ? ' (seems to be the same)' : newer)], buttons: ['Stop', 'Skip', 'Keep both', dirs ? 'Merge' : 'Replace'] }, 'xsro', 'Do the same with all others');
  }
  if (what === 'full') {
    const [path, need, free] = l, room = async () => (await fs.call('space', '/')).text.split(' ').map(Number), [f, all] = await room();
    if (automatic() && keeping && Math.abs(f - free) < 1e8) { grewAt = 0; await growDisk(Math.min(4096, f / 1048576), all / 1048576); await wait(1500); if ((await room())[0] > f + 1e8) return 't'; }        // the machine's own disk can grow
    return pickOne({ title: 'The disk is full', icon: tile('db', 'rose'), text: [`There is no room for “${baseOf(path)}”. What is left to do needs ${mb(+need)}, and ${mb(+free)} is free.`, 'Make room, for example by emptying the trash, and try again.'], buttons: ['Stop', 'Skip', 'Try again'] }, 'xst');
  }
  return pickOne({ title: 'It did not work', icon: tile('info', 'rose'), text: `“${baseOf(l[0])}”: ${l[1]}.`, buttons: ['Stop', 'Try again', 'Skip'] }, 'xts', 'Skip everything that does not work');
}

// ------------------------------------------------------------- undoing
const past = {
  done: [], undone: [], MOST: 30,
  // back(), again(): what undoes it and does it once more; id: the job that filesd can undo by itself
  add(o) { this.done.push(o); for (const x of this.undone.splice(0)) this.drop(x); while (this.done.length > this.MOST) this.drop(this.done.shift()); },
  drop(o) { if (o.id) fs.send('0', 'forget', o.id); },
  clear() { this.done = []; this.undone = []; },
  async undo() {
    const o = this.done.pop(); if (!o) return toast('There is nothing to undo.');
    if (o.back) await o.back(); else { const { text } = await jobs.run(`Undoing: ${o.label}`, 'undo', o.id).catch(e => { if (e.message === 'Stopped') this.done.push(o); throw e; }), [left, lost, beside] = text.split(' ').map(Number); if (left) toast(`${left === 1 ? 'One item was' : `${left} items were`} changed or replaced since, and stayed as it is.`); if (lost) toast(`${lost === 1 ? 'One file' : `${lost} files`} that had been replaced could not be brought back.`, true); if (beside) toast(`${beside === 1 ? 'One file' : `${beside} files`} that had been replaced ${beside === 1 ? 'is' : 'are'} back under another name, because what replaced ${beside === 1 ? 'it' : 'them'} was changed since.`); }
    if (o.again) this.undone.push(o); if (this.said) this.said.remove(); this.said = toast(`Undone: ${o.label}`);
  },
  async redo() { const o = this.undone.pop(); if (!o) return toast('There is nothing to do again.'); const rest = this.undone; this.undone = []; try { await o.again(); } finally { this.undone = rest; } },
};
// an operation that filesd can undo
async function act(label, op, ...a) {
  let id = null; try { return await jobs.run(label, op, ...a, { id: i => { id = i; } }); } finally { if (id && fs.up) past.add({ label, id, again: () => act(label, op, ...a) }); }
}

// ------------------------------------------------------------- copying, the trash
const clip = { mode: null, paths: [] };
async function transfer(how, paths, to) {   // how: copy, move, link
  if (!paths.length || how === 'move' && paths.every(p => dirOf(p) === to)) return;
  await act(`${{ copy: 'Copying', move: 'Moving', link: 'Linking' }[how]} ${some(paths)}`, how, 'a', to, ...paths);
}
const paste = to => guard((async () => { if (!clip.mode) return; const c = { ...clip }; if (c.mode === 'move') { clip.mode = null; clip.paths = []; } await transfer(c.mode, c.paths, to); })());
const duplicate = paths => guard(act(`Copying ${some(paths)}`, 'copy', 'r', dirOf(paths[0]), ...paths));
async function toTrash(paths) {
  if (paths.some(p => p === TRASH || p.startsWith(TRASH + '/'))) return guard(remove(paths));
  try {
    await act(`Moving ${some(paths)} to the trash`, 'trash', ...paths); const mine = past.done.at(-1), t = toast([el('span', {}, `${some(paths)} ${paths.length === 1 ? 'is' : 'are'} in the trash.`), ' ', el('button', { class: 'btn', onclick: () => { t.remove(); if (past.done.at(-1) === mine) guard(past.undo()); } }, 'Undo')]);
  } catch (e) { if (/No space left/.test(e.message)) { if (await ask({ title: 'No room in the trash', text: `There is no room to keep ${some(paths)} in the trash. Delete ${paths.length === 1 ? 'it' : 'them'} for good?`, buttons: ['Cancel', 'Delete'], danger: true, icon: tile('trash', 'rose') })) await guard(jobs.run('Deleting', 'delete', ...paths)); } else if (e.message !== 'Stopped') toast(e.message, true); }
}
async function remove(paths) {
  const r = await ask({ title: 'Delete', text: `Delete ${paths.length === 1 ? some(paths) : `these ${some(paths)}`} for good? This cannot be undone.`, buttons: ['Cancel', 'Delete'], danger: true, icon: tile('trash', 'rose') });
  if (r) await jobs.run(`Deleting ${some(paths)}`, 'delete', ...paths);
}
async function emptyTrash() {
  const l = (await fs.list(TRASH).catch(() => ({ entries: [] }))).entries; if (!l.length) return toast('The trash is empty.');
  const size = fs.call('size', TRASH).then(r => mb(+r.text.split(' ')[0]), () => ''), text = el('p', {}, `Delete ${l.length === 1 ? 'the item' : `all ${l.length.toLocaleString()} items`} in the trash for good?`); size.then(s => { if (s) text.append(` That makes ${s} free.`); });
  const r = await ask({ title: 'Empty the trash', text: [text], buttons: ['Cancel', 'Empty the trash'], danger: true, icon: tile('trash', 'rose') });
  if (r) { past.clear(); fs.send('0', 'forget'); await guard(jobs.run('Emptying the trash', 'delete', ...l.map(e => join(TRASH, e.name)))); }        // what could be undone needs room, too
}
async function restore(names) {
  await guard(jobs.run('Restoring', 'restore', ...names).then(r => { const l = dec.decode(r.data).split('\0').filter(Boolean); past.add({ label: `Restoring ${some(l)}`, back: () => fs.call('trash', ...l) }); toast(l.length === 1 ? `“${baseOf(l[0])}” is back in ${dirOf(l[0])}.` : `${l.length.toLocaleString()} items are back where they were.`); }));
}

// ------------------------------------------------------------- archives
const ZIP = /\.(zip|whl|war|ear|jar|7z|rar|cab|iso|deb|rpm|dmg|arj|lzh|cpio|wim|msi|squashfs|sqfs)$/i, TAR = /\.(tar(\.\w+)?|tgz|txz|tbz2?|tzst|apk)$/i;
const unpacker = { gz: 'gunzip -c', tgz: 'gunzip -c', apk: 'gunzip -c', xz: 'unxz -c', txz: 'unxz -c', bz2: 'bunzip2 -c', tbz: 'bunzip2 -c', tbz2: 'bunzip2 -c' };
const percent = j => { let rest = ''; return d => { rest = (rest + dec.decode(d)).slice(-200); const m = /(\d+)%(?!.*\d+%)(?:\s+\d*)?\s*-?\s*([^\r\n\b]*)/s.exec(rest); if (m) j(+m[1], m[2]); }; };
async function extract(path, password) {
  const n = baseOf(path), dir = dirOf(path), x = extOf(n), stem = n.replace(/\.(tar\.\w+|\w+)$/i, ''), size = ((await fs.stat(path))[0] || {}).size || 0; let cmd, input = [], out = '';
  if (TAR.test(n)) { cmd = unpacker[x] ? `set -o pipefail; ${unpacker[x]} | tar xf -` : x === 'tar' ? 'tar xf -' : `set -o pipefail; 7zz x -spd -so ${sh(path)} | tar xf -`; if (unpacker[x] || x === 'tar') input = [path]; }
  else if (unpacker[x]) { cmd = `${unpacker[x]} > ${sh(stem)}`; input = [path]; } else if (ZIP.test(n) || x === 'zst') cmd = `7zz x -y -spd -bsp1 -bso0 ${sh('-p' + (password || ''))} ${sh(path)}`; else return toast(`${n}: this kind of archive cannot be opened`, true);
  // The command runs beside the shell, which can then be stopped at any moment.  It may write one more file while the folder is taken away: then once more
  // into a folder of its own, unless there is only one thing in it; beside something of the same name it gets a number.  After a NUL it says what came out of it
  const all = `p=$PWD t=./.extract-$$-$RANDOM; trap 'trap "" TERM; kill 0; for i in 1 2 3 4 5; do rm -rf "$p/$t" && break; sleep .1; done; exit 143' TERM; mkdir "$t" && cd "$t" && { { ${cmd}; } <&0 & wait $!; } || { r=$?; cd ..; rm -rf "$t"; exit $r; }; if [ $(ls -A | head -2 | wc -l) = 1 ]; then f=$(ls -A) s=$t/$f d=$f; else s=$t d=${sh(stem)}; chmod 755 .; fi; cd ..; x= b=$d; [ -d "$s" ] || case $d in ?*.*) x=.\${d##*.} b=\${d%.*};; esac; k=2; while [ -e "./$d" ] || [ -L "./$d" ]; do d="$b ($k)$x"; k=$((k+1)); done; mv -T "$s" "./$d" || { rm -rf "$t"; exit 1; }; [ -d "$t" ] && rmdir "$t"; printf '\\0%s' "$d"`;
  await guard((async () => {
    let j = null; const see = percent((p, f) => j.tell(size * p / 100, size, f)), r = await jobs.run(`Extracting ${n}`, 'exec', dir, all, ...input, { ...(input.length ? {} : { job: x => { j = x; } }), onpart: d => { out = (out + dec.decode(d)).slice(-4000); if (j) see(d); } });
    if (+r.text) {
      if (/password|encrypted/i.test(out)) { const a = await ask({ title: 'A password is needed', text: password ? 'That was not the right one.' : `“${n}” can only be opened with a password.`, fields: [{ name: 'p', type: 'password', label: 'Password' }], buttons: ['Cancel', 'Extract'], icon: tile('lock', 'amber') }); if (a) return extract(path, a.values.p); return; }
      throw new Error(out.trim().split('\n').filter(l => l.trim() && !/%/.test(l)).slice(-3).join('\n') || `${n} could not be extracted`);
    }
    const made = join(dir, out.split('\0').pop()); past.add({ label: `Extracting “${n}”`, back: () => fs.call('trash', made), again: () => extract(path, password) });
  })());
}
// their names for a command that runs in their folder.  Too many for one command go into a file, which T (tar) or @ (7zz) reads
let lists = 0;
async function named(paths, how = '-T ') { const l = paths.map(p => './' + baseOf(p)), t = l.map(sh).join(' '); if (t.length < 100000) return t; const f = `/tmp/.names-${++lists}`; await writeFile(f, l.join('\n') + '\n'); return how + f; }
async function compress(paths) {
  const dir = dirOf(paths[0]), kinds = [['.zip', '.zip'], ['.tar.gz', '.tar.gz'], ['.7z', '.7z (small, slow)'], ['.tar.xz', '.tar.xz (small, slow)'], ['.tar', '.tar (not compressed)']];
  const r = await ask({ title: 'Compress', fields: [{ name: 'n', label: 'Name', value: paths.length === 1 ? baseOf(paths[0]) : baseOf(dir) === '/' ? 'files' : baseOf(dir) }, { name: 'k', label: 'Kind', options: kinds }], buttons: ['Cancel', 'Compress'] });
  if (!r || !r.values.n) return; if (r.values.n.includes('/')) return toast('A name cannot contain “/”.', true);
  await guard((async () => {
    const taken = new Set((await fs.list(dir)).entries.map(e => e.name)), k = r.values.k; let out = r.values.n + k, i = 2; while (taken.has(out)) out = `${r.values.n} (${i++})${k}`;
    const zip = k === '.zip' || k === '.7z', o = sh('./' + out), part = `.compress-${Date.now()}`, [all, files] = (await fs.call('size', ...paths)).text.split(' ').map(Number); let j = null, n = 0, says = '';
    // the name is there when all of it is: 7zz sees to that itself
    const cmd = zip ? `7zz a -t${k.slice(1)} -spd -snl -bsp1 -bso0 ${o} ${await named(paths, '@')}` : `set -o pipefail; tar cvf - ${await named(paths)} ${{ '.tar': '', '.tar.gz': '| gzip', '.tar.xz': '| 7zz a -txz -si -so -an -bso0 -bsp0' }[k]} > ${part} && mv -T ${part} ${o}`, see = percent((p, f) => j.tell(all * p / 100, all, f));
    try {
      const x = await jobs.run(`Compressing ${some(paths)}`, 'exec', dir, cmd, { job: x => { j = x; }, onpart: d => { const t = dec.decode(d); says = (says + t).slice(-2000); if (zip) see(d); else { n += t.split('\n').length - 1; j.tell(all * Math.min(1, n / files), all, t.trim().split('\n').pop(), n); } } });
      if (+x.text) throw new Error(says.trim().split('\n').slice(-3).join('\n') || 'It could not be compressed');
    } catch (e) { for (const n of [out, part]) fs.call('delete', join(dir, n)).catch(() => {}); throw e; }
    past.add({ label: `Compressing ${some(paths)}`, back: () => fs.call('trash', join(dir, out)) });
  })());
}
