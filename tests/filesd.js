// node tests/filesd.js: the file service (distro/src/filesd.c) in a machine without a browser, asked by the page's own client (the top of web/files.js).
// ROOT, KERNEL and T as in tests/state.js, or a page as an argument: then what is in it.  SPEED=1 measures instead.  Prints ok or FAIL lines.
'use strict';
const fs_ = require('fs'), path = require('path'), W = path.join(__dirname, '..'), { Machine } = require('../web/machine.js'), wait = ms => new Promise(r => setTimeout(r, ms));
const t0 = performance.now(); let out = '', bad = 0; const check = (what, ok, more = '') => { console.log(ok ? 'ok  ' : 'FAIL', ((performance.now() - t0) / 1000).toFixed(1).padStart(5), what, ok ? '' : more); if (!ok) bad++; };
setTimeout(() => { console.log('TIME LIMIT', out.slice(-600)); process.exit(3); }, (+process.env.T || 60) * 1000);
let page = null; const { unpack } = require('../web/text7.js'), part = (id, gz = true) => {
  if (!page) page = fs_.readFileSync(process.argv[2]);
  const a = page.indexOf(`<script type="text/plain" id="${id}"`), b = page.indexOf('>', a) + 1, h = page.toString('latin1', a, b), t = page.toString('utf8', b, page.indexOf('</script>', b)), d = Buffer.from(unpack(t, +(/data-n="(\d+)"/.exec(h) || [])[1] || Math.floor(t.length * 7 / 8))); return gz ? require('zlib').gunzipSync(d) : d; };
const piecesOf = () => { part('p-kernel'); const n = +/id="p-root" data-n="(\d+)"/.exec(page.toString('latin1', 0, page.indexOf('id="p-worker"')))[1], l = []; for (let i = 0; i * 458752 < n; i++) l.push(part('r-' + i, false)); return Buffer.concat(l).subarray(0, n); };
const rom = d => { return { size: d.length, readonly: true, rw(w, o, b) { if (w) return false; b.set(d.subarray(o, o + b.length)); return true; } }; };
const small = { size: 64 << 20, d: new Uint8Array(64 << 20), rw(w, o, b) { if (w) this.d.set(b, o); else b.set(this.d.subarray(o, o + b.length)); return true; } };       // a small disk, to fill it up
const q = [], pump = () => { while (q.length && m.ctlInput(q[0], 2)) q.shift(); if (q.length) setTimeout(pump, 1); }, src = fs_.readFileSync(W + '/web/files.js', 'utf8'), dec = new TextDecoder();
const { fs, join } = new Function('enc', 'dec', 'cat', 'post', src.slice(0, src.indexOf('const extOf')) + '; return { fs, join };')(new TextEncoder(), dec, (...a) => Buffer.concat(a), d => { q.push(Buffer.from(d.b)); pump(); });
const fail = e => { console.log('CRASH', e.stack || e, out.slice(-1500)); process.exit(1); };
const m = new Machine({ memoryMB: +process.env.MB || 1024, disks: [rom(process.argv[2] ? piecesOf() : fs_.readFileSync(process.env.ROOT || W + '/build/root.sqfs')), small], console: (p, b) => { out += Buffer.from(b).toString('latin1'); if (process.env.V) process.stdout.write(b); }, halt() {}, panic: fail, crash: fail, log() {}, ctl: (b, ch) => { if (!b.length) pump(); else if (ch === 2) fs.message(new Uint8Array(b)); } });
m.boot(new WebAssembly.Module(process.argv[2] ? part('p-kernel') : fs_.readFileSync(process.env.KERNEL || W + '/build/vmlinux.wasm')), 'console=hvc0 vesper.ram quiet', process.argv[2] ? part('p-initrd') : fs_.readFileSync(W + '/build/initrd.cpio')); page = null;
const time = async (n, f, k = 1) => { const l = []; let r; for (let i = 0; i < k; i++) { const t = performance.now(); r = await f(i); l.push(performance.now() - t); } console.log('    ' + n.padEnd(48), l.map(x => x.toFixed(0)).join(' '), 'ms'); return r; };
const err = p => p.then(r => 'worked: ' + r.text, e => e.message), last = () => did;       // the number of the last job that can be undone
let did = ''; { const send = fs.send; fs.send = function (id, op, ...a) { if (/^(copy|move|link|renames?|trash|restore|perm|take)$/.test(op)) did = id; return send.call(this, id, op, ...a); }; }
// a tree as text: names, what is in the files, where links go
const tree = d => fs.sh(`cd ${d} && find . -mindepth 1 ! -name '.renaming*' | sort | while read -r f; do if [ -L "$f" ]; then echo "$f -> $(readlink "$f")"; elif [ -d "$f" ]; then echo "$f/"; else echo "$f: $(head -c 40 "$f")"; fi; done`);
// files as the page brings them: [path] or [path, contents]
async function take(policy, dir, files, more = {}) {
  let id, sent = 0, back = 0, room = null; const says = [], size = files.reduce((n, f) => n + (f[1] || '').length, 0), waits = [];
  const end = fs.call('take', policy, dir, size, { ...more, id: i => { id = i; }, onprogress: d => { back = d; if (room && sent - back < 2e6) { room(); room = null; } }, onpart: d => { for (const c of dec.decode(d)) { says.push(c); const w = waits.shift(); if (w) w(c); } } });
  end.catch(() => { while (waits.length) waits.shift()('s'); if (room) room(); });
  for (const [p, b, when = 0] of files) {
    if (b === undefined) { fs.feed(id, 'D', p); continue; }
    fs.feed(id, 'F', `${b.length}\0${when}\0${p}`); const go = new Promise(r => { waits.push(r); });
    if (b.length > 1e6 && await go === 's') { continue; }
    for (let o = 0; o < b.length; o += 60000) { const d = b.slice(o, o + 60000); sent += d.length; fs.feed(id, 'W', typeof d === 'string' ? Buffer.from(d) : d); if (sent - back >= 2e6) await new Promise(r => { room = r; }); }
  }
  fs.feed(id, 'E', ''); const r = await end; return { says: says.join(''), left: +r.text, id };
}

const speed = async () => {
  await fs.sh('mkdir -p /tmp/b /root/c /root/d; cd /tmp/b; seq -f "file number %05g.txt" 10000 | while read -r l; do : > "$l"; done; head -c 200000000 /dev/urandom > /root/c/big; cp -r /usr/lib/python3.14 /root/py');
  await time('list 10,000 files', () => fs.list('/tmp/b'), 8); await time('list /usr/bin', () => fs.list('/usr/bin'), 5);
  await time('copy 200 MB', i => fs.call('copy', 'r', '/root/d', '/root/c/big'), 4); await fs.sh('rm /root/d/*');
  await time('copy 10,000 empty files', () => fs.call('copy', 'o', '/root/d', '/tmp/b')); await time('move them on the same disk', () => fs.call('move', 'o', '/root/c', '/root/d/b')); await time('move them into a folder that is there', () => fs.sh('mkdir -p /root/d/b').then(() => fs.call('move', 'o', '/root/d', '/root/c/b')));
  await time('trash them', () => fs.call('trash', '/root/d/b')); await time('delete them', () => fs.call('delete', '/root/.local/share/Trash/files/b'));
  await time('copy the libraries of Python', () => fs.call('copy', 'o', '/root/d', '/root/py')); const [b, n] = (await fs.call('size', '/root/py')).text.split(' '); console.log(`      (${n} files, ${b} bytes)`);
  await time('read 200 MB', () => fs.call('read', '/root/c/big', 0, 1e15, { onpart() {} }), 3);
};
if (process.env.SPEED) speed().then(() => process.exit(0), fail); else (async () => {
  // ---- copying, with questions
  await fs.sh('mkdir -p t/a/sub t/b; cd t; echo one > a/one; echo two > a/sub/two; ln -s one a/link; chmod 750 a/sub; chmod 600 a/one; touch -d 2020-01-02 a/one; head -c 3000000 /dev/zero | tr "\\0" x > a/big; truncate -s 50000000 a/holes', '/root');
  let r = await fs.call('copy', 'a', '/root/t/b', '/root/t/a'); const first = last(), like = await tree('/root/t/a');
  check('a folder is copied', await tree('/root/t/b/a') === like && r.text === '0', await tree('/root/t/b'));
  check('with modes, times and holes', await fs.sh('cd t/b/a; stat -c "%a %Y" one sub; [ $(stat -c %b holes) -lt 100 ] && echo holes', '/root') === await fs.sh('cd t/a; stat -c "%a %Y" one sub; echo holes', '/root'));
  const asked = []; let say = ['o', 's', 'r', 'O']; const onquestion = (w, l) => { asked.push([w, ...l]); return say.shift(); };
  await fs.sh('cd t; echo new > a/one; echo new > a/sub/two; rm a/big a/holes', '/root'); r = await fs.call('copy', 'a', '/root/t/b', '/root/t/a', { onquestion }); const second = last();
  check('it asks what to do with names that are there', asked.length === 4 && asked[0][0] === 'there' && asked[0][1] === '/root/t/a' && asked[0][2] === '/root/t/b/a' && asked.every(q => q[0] === 'there'), JSON.stringify(asked)); const all = await tree('/root/t/b/a');
  check('and does it', r.text === '1' && (all.match(/new/g) || []).length === 2 && /\(2\)/.test(all) && /big: xxx/.test(all), all);
  r = await fs.call('undo', second); check('undone: what was replaced is back', await tree('/root/t/b/a') === like && r.text === '0 0', r.text + await tree('/root/t/b/a'));
  await fs.sh('echo mine > t/b/a/sub/mine; echo changed > t/b/a/one', '/root'); r = await fs.call('undo', first); check('undoing leaves what was changed since', await tree('/root/t/b') === './a/\n./a/one: changed\n./a/sub/\n./a/sub/mine: mine\n' && r.text === '1 0', r.text + await tree('/root/t/b'));
  check('only once', /no longer/.test(await err(fs.call('undo', first))));
  await fs.sh('rm -r t; mkdir -p t/a t/b/a; cd t; echo 1 > a/x; echo 2 > b/a/x; echo 3 > a/y', '/root'); await fs.call('copy', 's', '/root/t/b', '/root/t/a/x', '/root/t/a/y'); await fs.call('copy', 's', '/root/t/b/a', '/root/t/a/x', '/root/t/a/y'); check('leave out', await tree('/root/t/b') === './a/\n./a/x: 2\n./a/y: 3\n./x: 1\n./y: 3\n', await tree('/root/t/b'));
  await fs.call('copy', 'o', '/root/t/a', '/root/t/a/x'); check('onto itself makes a second one', /x \(2\): 1/.test(await tree('/root/t/a'))); check('not into itself', /cannot go into itself/.test(await err(fs.call('copy', 'a', '/root/t/a', '/root/t'))));

  // ---- moving
  await fs.sh('rm -r t; mkdir -p t/a/sub t/b/a/sub /tmp/m; cd t; echo 1 > a/x; echo 2 > a/sub/y; echo old > b/a/x', '/root'); const before = await tree('/root/t'), node = await fs.sh('stat -c %i t/a/sub/y', '/root');
  await fs.call('move', 'o', '/root/t/b', '/root/t/a'); const moved = last(); check('move into a folder that is there', await tree('/root/t') === './b/\n./b/a/\n./b/a/sub/\n./b/a/sub/y: 2\n./b/a/x: 1\n' && await fs.sh('stat -c %i t/b/a/sub/y', '/root') === node, await tree('/root/t'));
  await fs.call('undo', moved); check('undone', await tree('/root/t') === before, await tree('/root/t'));
  await fs.call('move', 'a', '/tmp/m', '/root/t/a'); check('to another disk', await tree('/root/t') === './b/\n./b/a/\n./b/a/sub/\n./b/a/x: old\n' && await tree('/tmp/m/a') === './sub/\n./sub/y: 2\n./x: 1\n', await tree('/root/t')); await fs.call('undo', last()); check('undone', await tree('/root/t') === before && await tree('/tmp/m') === '', await tree('/root/t') + await tree('/tmp/m'));
  await fs.sh('cd t; mkdir d; echo f > d/f; echo file > x', '/root'); await fs.call('move', 'o', '/root/t/b/a', '/root/t/x'); await fs.call('undo', last()); check('a file that replaced one, undone', await fs.sh('cat t/x t/b/a/x', '/root') === 'file\nold\n');
  await fs.call('renames', '/root/t', 'x', 'd', 'd', 'x'); check('names change places', /\.\/d: file\n\.\/x\/\n\.\/x\/f: f/.test(await tree('/root/t')), await tree('/root/t')); await fs.call('undo', last()); check('undone', /\.\/d\/\n\.\/d\/f: f\n\.\/x: file/.test(await tree('/root/t')), await tree('/root/t'));
  const same = await tree('/root/t'); check('or none of them do', /File exists/.test(await err(fs.call('renames', '/root/t', 'x', 'new', 'd', 'b'))) && await tree('/root/t') === same, await tree('/root/t'));

  // ---- trash
  await fs.sh('echo odd > "t/ä %41\n(1).txt"; echo x > /tmp/m/far', '/root'); const odd = await tree('/root/t'); await fs.call('trash', '/root/t/ä %41\n(1).txt', '/root/t/b', '/tmp/m/far'); const put = last(), names = dec.decode((await fs.call('trashed')).data).split('\0');
  check('the trash knows where things were', names.includes('/root/t/ä %41\n(1).txt') && names.includes('/tmp/m/far') && names.some(n => /^\d{4}-\d\d-\d\dT/.test(n)), JSON.stringify(names)); await fs.call('undo', put); check('undone', await tree('/root/t') === odd && await fs.sh('cat /tmp/m/far; ls -A ~/.local/share/Trash/info') === 'x\n', await tree('/root/t'));
  await fs.call('trash', '/root/t/x'); await fs.sh('echo other > t/x', '/root'); r = await fs.call('restore', 'x'); check('put back, next to one with that name', dec.decode(r.data) === '/root/t/x (2)\0' && await fs.sh('cat "t/x (2)"', '/root') === 'file\n', dec.decode(r.data));

  // ---- waiting, stopping, a disk that is full
  await fs.sh('mkdir -p /mnt/full; mke2fs -q -t ext4 /dev/vdb && mount /dev/vdb /mnt/full; mkdir -p ~/big; for i in 1 2 3 4 5 6; do head -c 12000000 /dev/urandom > ~/big/$i; done; mkdir ~/more; for i in $(seq 30); do ln ~/big/1 ~/more/$i; done');
  { let id, d = 0; const p = err(fs.call('copy', 'o', '/tmp/m', '/root/more', { id: i => { id = i; }, onprogress: n => { if (n > 0 && !d) { d = n; fs.send('0', 'pause', id); } } })); await wait(700); const a = +(await fs.call('size', '/tmp/m')).text.split(' ')[0]; await wait(300); const b = +(await fs.call('size', '/tmp/m')).text.split(' ')[0];
    check('a job waits', a === b && b < 360000000, `${a} ${b}`); fs.cancel(id); check('and stops', await p === 'Stopped', await p); const l = await fs.sh('cd /tmp/m/more; for f in *; do [ $(stat -c %s $f) = 12000000 ] || echo $f; done'); check('nothing is left half done', l === '', l); await fs.call('undo', id); check('the rest can be undone', await fs.sh('ls /tmp/m') === 'far\n'); }
  { const l = []; r = await fs.call('copy', 'a', '/mnt/full', '/root/big', { onquestion: (w, q) => { l.push([w, ...q]); if (l.length === 1) return fs.sh('cd /mnt/full/big; rm "$(ls | head -n 1)"').then(() => 't'); return 'S'; } }); check('a full disk: again, then leave the rest', l.length === 2 && l[0][0] === 'full' && +l[0][2] > 1e7 && +l[0][3] < 1.3e7 && +r.text >= 1 && await fs.sh('cd /mnt/full/big; for f in *; do cmp $f ~/big/$f; done') === '', JSON.stringify(l) + r.text);
    check('without questions it says why', /No space left/.test(await err(fs.call('copy', 'o', '/mnt/full', '/root/big')))); await fs.sh('mkdir -p t/old; echo keep > /mnt/full/6x; mv /mnt/full/6x /mnt/full/6; cp ~/big/1 t/6', '/root'); const free = +(await fs.call('space', '/mnt/full')).text.split(' ')[0]; if (free > 12000000) await fs.sh(`head -c ${free - 5000000} /dev/zero > /mnt/full/more`); await err(fs.call('copy', 'o', '/mnt/full', '/root/t/6')); check('what was to be replaced is still there then', await fs.sh('cat /mnt/full/6') === 'keep\n', await fs.sh('ls -la /mnt/full')); }

  // ---- long requests, permissions, sizes
  await fs.sh('mkdir -p many; cd many; seq 5000 | while read i; do : > "a rather long name for a file, number $i"; done', '/root'); { const l = (await fs.list('/root/many')).entries; await fs.call('trash', ...l.map(e => join('/root/many', e.name))); check('5,000 at once', l.length === 5000 && await fs.sh('ls many | wc -l; ls ~/.local/share/Trash/files | wc -l', '/root') === '0\n5000\n'); await fs.call('undo', last()); check('and back', await fs.sh('ls many | wc -l', '/root') === '5000\n'); }
  await fs.sh('rm -rf p; mkdir -p p/d; cd p; echo > f; echo > d/run; chmod 755 d/run; chmod 700 d', '/root'); await fs.call('perm', '64-', '-', '', '', '1', '/root/p'); check('permissions, with all that is inside', await fs.sh('cd p; stat -c "%a %n" . f d d/run', '/root') === '755 .\n644 f\n750 d\n755 d/run\n', await fs.sh('cd p; stat -c "%a %n" . f d d/run', '/root')); await fs.call('undo', last()); check('undone', await fs.sh('cd p; stat -c "%a %n" f d d/run', '/root') === '644 f\n700 d\n755 d/run\n');
  await fs.call('perm', '---', '1', '1000', 'nobody', '0', '/root/p/f'); check('owner, group, may be run', await fs.sh('stat -c "%a %u %G" p/f', '/root') === '755 1000 nobody\n'); check('a user who is not there', /no user/.test(await err(fs.call('perm', '---', '-', 'nobody2', '', '0', '/root/p/f'))));
  { const l = []; await fs.call('sizes', '/root/big', '/root/p', { onpart: d => l.push(dec.decode(d)) }); check('sizes', l[0] === '72000000 6\0/root/big\0', JSON.stringify(l)); }

  // ---- finding
  const find = async (dir, name, text = '', hidden = '0', most = 1000) => { const r = await fs.call('search', dir, most, hidden, name.toLowerCase(), name.toUpperCase(), text.toLowerCase(), text.toUpperCase()), f = dec.decode(r.data).split('\0'), l = []; for (let i = 0; i + 4 < f.length; i += 4) l.push(f[i + 1] + (f[i + 3] ? '|' + f[i + 3] : '')); l.end = r.text; return l.sort(); };
  await fs.sh('rm -rf s; mkdir -p s/Straße/.git; cd s; printf "a\\nb\\n   the ÄRGER is here \\t indeed\\r\\nz" > Straße/Notes.TXT; printf "\\0ärger" > bin; echo ärger > Straße/.git/x; (seq 200000; echo Ärger 7) > long; ln -s Straße l', '/root');
  check('find names', (await find('/root/s', 'STRASSE')).length === 0 && (await find('/root/s', 'sTRAße')).join() === 'Straße', (await find('/root/s', 'sTRAße')).join()); check('patterns', (await find('/root/s', '*.t?t')).join() === 'Straße/Notes.TXT'); check('hidden ones', (await find('/root/s', 'x', '', '1')).join() === 'Straße/.git/x,Straße/Notes.TXT', (await find('/root/s', 'x', '', '1')).join());
  { const l = await find('/root/s', '', 'ärger'); check('text, with its line', l.join() === 'Straße/Notes.TXT|3:    the ÄRGER is here   indeed,long|200001: Ärger 7', l.join()); } { const l = await find('/usr', 'a', '', '0', 50); check('no more than wanted', l.length === 50 && l.end === '50 1', l.end); }

  // ---- nothing gets lost
  await fs.sh('rm -rf l; mkdir -p l/a l/b /mnt/none /mnt/few ~/.cache/vesper/undo; cd l; echo new > a/x; echo old > b/x; echo new > a/y; echo old > b/y; ln -s nowhere a/gone', '/root');
  await fs.call('copy', 'o', '/root/l/b', '/root/l/a/x'); await fs.sh('echo more >> l/b/x', '/root'); r = await fs.call('undo', last()); check('what was replaced comes back beside what was changed since', await fs.sh('cat l/b/x "l/b/x (2)"', '/root') === 'new\nmore\nold\n' && r.text === '1 0 1', r.text + await tree('/root/l/b')); await fs.sh('rm "l/b/x (2)"; echo old > l/b/x', '/root');
  { let n = 0; r = await fs.call('copy', 'a', '/root/l/b', '/root/l/a/x', '/root/l/a/y', { onquestion: async () => { if (!n++) return 'o'; fs.send('0', 'forget'); await fs.sh('sleep .3'); return 's'; } }); await fs.call('undo', last()); check('emptying the trash leaves a job that still goes on what it needs', n === 2 && await fs.sh('cat l/b/x', '/root') === 'old\n', n + await tree('/root/l/b')); }
  await fs.call('copy', 'o', '/root/l/a', '/root/l/a/gone'); check('a link to nothing, copied to where it is', await fs.sh('readlink l/a/gone "l/a/gone (2)"', '/root') === 'nowhere\nnowhere\n', await tree('/root/l/a'));
  await fs.sh('mount -t tmpfs -o size=4k,nr_inodes=1 none ~/.cache/vesper/undo; mkdir -p t; head -c 30000000 /dev/zero > t/6; echo keep > /mnt/none/6 && mount -t tmpfs -o size=1m none /mnt/none && echo keep > /mnt/none/6', '/root'); r = await err(fs.call('copy', 'o', '/mnt/none', '/root/t/6')); check('no room for the notes either: what was to be replaced stays', /No space left/.test(r) && await fs.sh('cat /mnt/none/6; ls -A /mnt/none') === 'keep\n6\n', r + await fs.sh('ls -lA /mnt/none')); await fs.sh('umount ~/.cache/vesper/undo');
  await fs.sh('mount -t tmpfs -o nr_inodes=2 none /mnt/few; echo old > /mnt/few/x'); { const l = []; r = await take('a', '/mnt/few', [['x', 'new']], { onquestion: w => { l.push(w); return w === 'there' ? 'o' : 's'; } }); check('nor for a new file: the old one is put back', l.join() === 'there,full' && await fs.sh('cat /mnt/few/x; ls -A /mnt/few') === 'old\nx\n', l.join() + await fs.sh('ls -lA /mnt/few')); }
  await fs.sh('mkdir -p /tmp/far/in; mount -t tmpfs none /tmp/far/in; for i in 1 2 3 4; do echo $i > /tmp/far/$i; done'); r = await err(fs.call('trash', '/tmp/far')); check('a folder of another disk that cannot be taken away whole: the trash has all of it', /busy/i.test(r) && await fs.sh('cd ~/.local/share/Trash/files/far; cat 1 2 3 4; cat ../../info/far.trashinfo | sed -n 2p') === '1\n2\n3\n4\nPath=/tmp/far\n', r + await fs.sh('find /tmp/far ~/.local/share/Trash')); await fs.sh('umount /tmp/far/in; rm -rf /tmp/far ~/.local/share/Trash');
  { const long = 'ä'.repeat(125) + '.txt', a = '/root/l/' + long; await fs.sh(`echo long > ${a}`); await fs.call('copy', 'o', '/root/l', a); await fs.call('trash', a); const t = last(), k = await fs.sh('cd l; for f in ä*; do cat "$f"; echo "$f"; done', '/root'); await fs.call('undo', t); check('names that are as long as they may be: a second one, the trash and back', k === `long\n${'ä'.repeat(123)} (2).txt\n` && await fs.sh(`cat ${a}`) === 'long\n', k + await fs.sh('ls l', '/root')); }
  await fs.sh('mkdir -p l/p; echo > l/out; chmod 600 l/out; ln -s ../out l/p/link', '/root'); await fs.call('perm', '644', '-', '', '', '1', '/root/l/p'); await fs.call('undo', last()); check('undoing permissions does not follow links', await fs.sh('stat -c %a l/out', '/root') === '600\n', await fs.sh('stat -c %a l/out', '/root'));
  await fs.sh('mkdir -p /mnt/small; mount -t tmpfs -o size=1m none /mnt/small; echo text > /mnt/small/t; head -c 900000 /dev/zero > /mnt/small/z'); r = await err(take('w', '/mnt/small', [['t', Buffer.alloc(3e6, 'x')]])); check('an editor without room leaves what is there', /No space left/.test(r) && await fs.sh('cat /mnt/small/t') === 'text\n', r);

  // ---- files from the computer
  await fs.sh('rm -rf in; mkdir -p in/pics; echo old > in/pics/1; echo mine > in/x', '/root'); const big = Buffer.alloc(5000000, 'data. ');
  { say = ['r', 's']; asked.length = 0; const f = [['pics'], ['pics/1', 'one'], ['pics/deep/2', 'two', 1.6e12], ['x', 'skip'], ['empty', ''], ['run.sh', '#!/bin/sh\necho hi'], ['big', big]]; r = await take('a', '/root/in', f, { onquestion }); const t = await tree('/root/in');
    check('files come in', t === `./big: ${big.subarray(0, 40)}\n./empty: \n./pics/\n./pics (2)/\n./pics (2)/1: one\n./pics (2)/deep/\n./pics (2)/deep/2: two\n./pics/1: old\n./run.sh: #!/bin/sh\necho hi\n./x: mine\n` && r.says === 'ggsggg' && r.left === 1, t + r.says + r.left); check('with their times, programs can run', await fs.sh('cd in; stat -c %Y "pics (2)/deep/2"; ./run.sh; stat -c %s big', '/root') === '1600000000\nhi\n5000000\n'); check('it asked twice', asked.length === 2 && asked[1][1] === 'x', JSON.stringify(asked));
    await fs.call('undo', r.id); check('undone', await tree('/root/in') === './pics/\n./pics/1: old\n./x: mine\n', await tree('/root/in')); }
  await fs.sh('chmod 750 in/x; ln -s x in/l', '/root'); await take('w', '/root/in', [['l', 'written']]); check('an editor writes into the file', await fs.sh('cat in/x; stat -c %a in/x; readlink in/l', '/root') === 'written750\nx\n', await fs.sh('cat in/x; stat -c %a in/x; readlink in/l', '/root'));
  { const e = await take('o', '/mnt/full', [['huge', big], ['huge2', big]]).then(() => 'worked', e => e.message); check('no room for them', /No space left/.test(e) && !/huge2/.test(await fs.sh('ls /mnt/full')), e); }
  console.log(bad ? `${bad} FAILED` : 'all good'); process.exit(bad ? 1 : 0);
})().catch(fail);
