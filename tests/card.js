// node tests/card.js [KERNEL-ARGS]: programs that play in the machine, in Node.  What reaches the loudspeakers is written down and looked at:
// is it the right tone, is it whole, how late is it.  WAV=DIR keeps what was heard.  Needs build/vmlinux.wasm, root.sqfs and initrd.cpio.
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), B = path.join(__dirname, '../build/'), { Machine } = require('../web/machine.js'), { SoundCard } = require('../web/soundcard.js'), { Mixer } = require('../web/mixer.js'), { execFileSync } = require('child_process');
const RATE = +process.env.RATE || 48000, t0 = performance.now(), secs = () => ((performance.now() - t0) / 1000).toFixed(1).padStart(5), wait = ms => new Promise(r => setTimeout(r, ms)), rom = f => { const d = fs.readFileSync(f); return { size: d.length, readonly: true, rw(w, o, b) { if (w) return false; b.set(d.subarray(o, o + b.length)); return true; } }; };

// The sound thread of a browser: takes 512 frames every 10.7 ms, whatever the machine does.  It is worked off late here, but with the time at which it would have been.
class Speaker {
  constructor(rate) {
    this.rate = rate; this.t = performance.now(); this.wall = Date.now() - this.t; this.out = [new Float32Array(rate * 600), new Float32Array(rate * 600)]; this.n = 0; this.toCard = [];
    this.mixer = new Mixer(rate, m => { this.toCard.push(m); if (this.toCard.length === 1) setTimeout(() => { const l = this.toCard; this.toCard = []; for (const m of l) this.port.onmessage && this.port.onmessage({ data: m }); }, 1); });
    this.port = { onmessage: null, postMessage: m => { this.advance(); this.mixer.message(m); } }; this.timer = setInterval(() => this.advance(), 20);
  }
  advance() {
    for (const now = performance.now(); this.t + 512e3 / this.rate <= now;) {
      this.t += 512e3 / this.rate; if (this.n + 512 > this.out[0].length) this.n = 0;
      for (let i = 0; i < 4; i++, this.n += 128) { const [l, r] = this.out; this.mixer.mix(l.subarray(this.n, this.n + 128), r.subarray(this.n, this.n + 128), 128, this.wall + this.t); }
    }
  }
  mark() { this.advance(); return this.n; }
  since(a) { this.advance(); return this.out.map(c => c.slice(a, this.n)); }
}
// what a recording of one tone is like: where it begins and ends (s), its frequency, its loudness, and every place where it breaks off or jumps
function tone(x, hz, rate = RATE) {
  let a = 0, b = x.length - 1; while (a < b && Math.abs(x[a]) < 0.01) a++; while (b > a && Math.abs(x[b]) < 0.01) b--; if (b - a < rate / 50) return { from: a / rate, len: (b - a) / rate, hz: 0, loud: 0, jumps: 0, lost: 0 };
  const W = Math.round(rate / hz * Math.max(2, Math.ceil(hz / 200))), ph = []; let power = 0, k = 0, gap = 0, gaps = 0, longest = 0;
  for (let o = a; o + W <= b; o += W) { let c = 0, s = 0, e = 0; for (let i = 0; i < W; i++) { const w = 2 * Math.PI * hz * (o + i) / rate; c += x[o + i] * Math.cos(w); s += x[o + i] * Math.sin(w); e += x[o + i] ** 2; } ph.push([Math.atan2(c, s), Math.hypot(c, s) * 2 / W]); power += e; k += W; if (e / W < 1e-4) gap++; else { if (gap) { gaps++; longest = Math.max(longest, gap); } gap = 0; } }
  let jumps = 0, turn = 0, drift = 0; const level = Math.sqrt(2 * power / k); for (let i = 1; i < ph.length; i++) { const d = ((ph[i][0] - ph[i - 1][0] + 3 * Math.PI) % (2 * Math.PI)) - Math.PI; if (Math.abs(d) > 0.15 || ph[i][1] < level * .8) jumps++; else { drift += d; turn++; } }
  return { from: a / rate, len: (b - a + 1) / rate, hz: hz + (turn ? drift / turn / 2 / Math.PI * rate / W : 0), loud: level, jumps, gaps, longest: longest * W / rate };
}
const strength = (x, hz, rate = RATE) => { let c = 0, s = 0; for (let i = 0; i < x.length; i++) { const w = 2 * Math.PI * hz * i / rate; c += x[i] * Math.cos(w); s += x[i] * Math.sin(w); } return Math.hypot(c, s) * 2 / x.length; };
const wav = (l, r, rate = RATE) => { const b = Buffer.alloc(44 + l.length * 4); b.write('RIFF', 0); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(l.length * 4, 40); for (let i = 0; i < l.length; i++) { b.writeInt16LE(Math.max(-1, Math.min(1, l[i])) * 32767, 44 + i * 4); b.writeInt16LE(Math.max(-1, Math.min(1, r[i])) * 32767, 46 + i * 4); } return b; };
const sine = (hz, s, rate, a = .5) => Float32Array.from({ length: Math.round(s * rate) }, (_, i) => Math.sin(2 * Math.PI * hz * i / rate) * a);
module.exports = { Speaker, tone, strength, wav, sine, RATE };

if (require.main === module) (async () => {
  let bad = 0, out = '', m, n = 0; const work = fs.mkdtempSync(path.join(os.tmpdir(), 'card-')), check = (what, ok, more = '') => { console.log(ok ? 'ok    ' : 'FAILED', secs(), what, more === '' ? '' : typeof more === 'string' ? more : JSON.stringify(more, (k, v) => typeof v === 'number' ? +v.toFixed(4) : v)); if (!ok) bad++; return ok; };
  process.on('exit', () => fs.rmSync(work, { recursive: true, force: true })); setTimeout(() => { console.log('TIME LIMIT'); console.log(out.slice(-1500)); process.exit(3); }, (+process.env.T || 240) * 1000).unref();
  // files for the programs: tones at several rates, a disk of them
  fs.mkdirSync(work + '/d'); for (const [f, hz, s, r] of [['a48', 440, 3, 48000], ['b48', 660, 3, 48000], ['a22', 440, 2, 22050], ['a44', 440, 2, 44100], ['a96', 440, 2, 96000], ['long', 440, 12, 48000]]) { const x = sine(hz, s, r); fs.writeFileSync(`${work}/d/${f}.wav`, wav(x, x, r)); }
  const mulaw = x => { const s = x < 0 ? 0 : 0x80, v = Math.min(32635, Math.abs(x) * 32768) + 132, e = Math.floor(Math.log2(v)) - 7; return ~(s ^ 0x80 | e << 4 | v >> e + 3 & 15) & 255; };
  const raws = { U8: [1, (b, o, x) => b.writeUInt8(Math.round(128 + x * 127), o)], S16_LE: [2, (b, o, x) => b.writeInt16LE(x * 32767, o)], S16_BE: [2, (b, o, x) => b.writeInt16BE(x * 32767, o)], S24_LE: [4, (b, o, x) => b.writeInt32LE(x * 8388607, o)], S24_3LE: [3, (b, o, x) => b.writeIntLE(Math.round(x * 8388607), o, 3)], S32_LE: [4, (b, o, x) => b.writeInt32LE(x * 2147483647, o)], FLOAT_LE: [4, (b, o, x) => b.writeFloatLE(x, o)], MU_LAW: [1, (b, o, x) => b.writeUInt8(mulaw(x), o)] };
  for (const f in raws) { const x = sine(440, .5, 32000), b = Buffer.alloc(x.length * raws[f][0]); x.forEach((v, i) => raws[f][1](b, i * raws[f][0], v)); fs.writeFileSync(`${work}/d/${f}.raw`, b); }
  { const b = Buffer.alloc(48000 * 16); sine(440, 1, 48000, 2 / 3).forEach((v, i) => { b.writeInt16LE(v * 32767, i * 16); b.writeInt16LE(v * 32767, i * 16 + 2); }); fs.writeFileSync(work + '/d/c8.raw', b); }
  for (const f of (process.env.FILES || '').split(':').filter(f => f)) fs.copyFileSync(f, `${work}/d/${path.basename(f)}`);
  // PulseAudio's own programs, with the libraries that they want, if this computer has them
  const pulse = ['pactl', 'pacat'].every(f => fs.existsSync('/usr/bin/' + f)); if (pulse) for (const f of new Set(['pactl', 'pacat'].flatMap(f => ['/usr/bin/' + f, ...execFileSync('ldd', ['/usr/bin/' + f]).toString().match(/(?<==> )\/\S+/g).filter(l => !/\/lib(c|m|dl|rt|pthread|resolv)\.so/.test(l))]))) fs.copyFileSync(f, `${work}/d/${path.basename(f)}`);
  if (pulse) try { execFileSync('gcc', ['-O1', path.join(__dirname, 'guest/eager.c'), '-o', work + '/d/eager', '-lpulse', '-lm'], { stdio: 'ignore' }); } catch { console.log('-      tests/guest/eager.c: this computer has no libpulse-dev'); }
  execFileSync(path.join(__dirname, '../tools/hostrun'), ['mksquashfs', work + '/d', work + '/d.sqfs', '-comp', 'zstd', '-noappend', '-quiet', '-no-progress'], { stdio: 'ignore' });
  const sp = process.env.OLD ? new (require(path.resolve(process.env.OLD)))(RATE) : new Speaker(RATE), card = sp.card || new SoundCard(); if (!sp.card) card.connect(sp.port);
  m = new Machine({ memoryMB: 1024, disks: [rom(process.env.ROOT || B + 'root.sqfs'), rom(work + '/d.sqfs')], sound: card, console: (p, b) => { if (process.env.V) process.stdout.write(b); out += Buffer.from(b).toString('latin1'); }, halt: () => {}, panic: s => { console.log('PANIC', s, out.slice(-3000)); process.exit(1); }, crash: e => { console.log('CRASH', e.stack.slice(0, 2500)); process.exit(1); }, log: s => console.log('log:', s) });
  const plain = () => Buffer.from(out, 'latin1').toString().replace(/\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\r/g, ''), until = async (re, ms = 20000) => { for (const e = performance.now() + ms; performance.now() < e; await wait(5)) if (re.test(plain())) return true; return false; };
  const sh = async (c, ms) => { const e = `end${++n}.`; out = ''; m.consoleInput(0, Buffer.from(`${c}; echo end$((${n})).\n`)); await until(new RegExp(`\\n?${e.replace('.', '\\.')}\\s`), ms); return plain().split('\n').slice(1).join('\n').replace(new RegExp(e.replace('.', '\\.') + '[^]*'), '').trim(); };
  const heard = async (name, c, ms) => { const a = sp.mark(); const text = await sh(c, ms); await wait(250); const [l, r] = sp.since(a); if (process.env.WAV) fs.writeFileSync(`${process.env.WAV}/${name}.wav`, wav(l, r)); return { l, r, text }; };
  if (sp.patch) sp.patch(m); m.sizes[0] = [100, 30]; await m.boot(new WebAssembly.Module(fs.readFileSync(process.env.KERNEL || B + 'vmlinux.wasm')), 'console=hvc0 vesper.ram quiet ' + process.argv.slice(2).join(' '), fs.readFileSync(B + 'initrd.cpio'));
  if (!check('starts', await until(/❯ $/))) { console.log(plain()); process.exit(1); } await sh('PS1="$ "; cd /tmp; mount -r /dev/vdb /mnt; cat /mnt/* > /dev/null; aplay --version');
  const env = { m, sp, card, sh, heard, check, wait, tone, strength, until, plain, work, get bad() { return bad; } };
  if (process.env.USE) { await require(path.resolve(process.env.USE))(env); process.exit(bad ? 1 : 0); }
  const whole = (t, len, hz = 440) => Math.abs(t.hz - hz) < .5 && !t.jumps && Math.abs(t.len - len) < 0.004 && Math.abs(t.loud - .5) < .02;
  for (const [f, len] of [['a48', 3], ['a22', 2], ['a44', 2], ['a96', 2]]) { const x = await heard(f, `aplay -q /mnt/${f}.wav`), t = tone(x.l, 440); check(`aplay, ${f}`, whole(t, len) && !x.text, x.text || t); }
  {
    const x = await heard('two', '(aplay -q /mnt/a48.wav & sleep .3; aplay -q /mnt/b48.wav; wait)'), mid = x.l.subarray(RATE, 2.5 * RATE); check('two programs at the same time', strength(mid, 440) > .45 && strength(mid, 660) > .45 && !x.text, { a: strength(mid, 440), b: strength(mid, 660), text: x.text });
  }
  for (const f in raws) { const x = await heard(f, `aplay -q -D ${/BE|LAW/.test(f) ? 'default' : 'hw:0,0'} -t raw -c 1 -r 32000 -f ${f} /mnt/${f}.raw`), t = tone(x.l, 440); check(`format ${f}`, whole(t, .5), x.text || t); }
  // mpg123 as in the image, DOOM's way (small pieces, written when there is room), a program that is late, one that stops and goes on
  for (const [name, c, len, more] of [['small buffer (20 ms)', 'aplay -q --buffer-time=20000 /mnt/a48.wav', 3], ['large buffer (2 s)', 'aplay -q --buffer-time=2000000 /mnt/a48.wav', 3], ['mmap', 'aplay -q -M -D hw:0,0 /mnt/a48.wav', 3], ['8 channels', 'aplay -q -t raw -c 8 -r 48000 -f S16_LE /mnt/c8.raw', 1]]) { const x = await heard(name.replace(/\W+/g, '-'), c), t = tone(x.l, 440); check(name, Math.abs(t.hz - 440) < .5 && !t.jumps && Math.abs(t.len - len) < .004 && !x.text, x.text || t); }
  {        // the machine does something else at the same time
    const x = await heard('busy', '(aplay -q /mnt/long.wav & sleep .5; (for i in 1 2 3; do python3 -c "sum(range(9000000))"; done; gzip -c /usr/bin/python3.14 | wc -c) > /dev/null; wait)', 60000), t = tone(x.l, 440); check('no gaps while the machine is busy', whole(t, 12) && !x.text, x.text || t);
  }
  {
    const a = sp.mark(); await sh('aplay -q /mnt/long.wav & sleep 1; echo'); const now = () => { const [l] = sp.since(sp.mark() - RATE / 5); return strength(l, 440); }; const loud = await (await wait(300), now());
    check('amixer shows and sets the volume of the page', /100%.*\[on\]/.test(await sh('amixer sget Master | tail -1')) && /40%/.test(await sh('amixer sset Master 40% | tail -1')) && card.volume.join() === '40,1' && /\[off\]/.test(await sh('amixer sset Master mute | tail -1')) && card.volume.join() === '40,0', card.volume.join());
    card.volume = [70, 1]; m.irq(5); check('and hears when the page changes it', /70%.*\[on\]/.test(await sh('amixer sget Master | tail -1')), plain().slice(0, 300));
    await sh('kill -STOP %1; sleep 1.5; echo'); const quiet = now(); await sh('kill -CONT %1; sleep .8; echo'); const again = now(); await sh('kill %1; sleep .3; echo'); const off = now();
    check('a program that is stopped falls silent, goes on, and is cut off when it ends', loud > .45 && quiet < .01 && again > .45 && off < .01, { loud, quiet, again, off });
  }
  if (!pulse) console.log('-      programs for PulseAudio: this computer has no pactl and pacat (pulseaudio-utils)'); else {
    const pa = c => `LD_LIBRARY_PATH=/mnt XDG_RUNTIME_DIR=/run/user/0 /mnt/${c}`, play = (c, f, more = '--file-format=wav') => pa(`pacat -p ${more} ${c} /mnt/${f} 2>&1`), pid = () => sh('pidof soundd'), before = await pid();
    const info = await sh(pa('pactl info')); check('soundd starts with the first program for PulseAudio', !before && +await pid() > 1 && /Default Sink: vesper/.test(info) && /running/.test(await sh('svc | grep sound')), info.slice(0, 300));
    for (const [name, c, f, len] of [['PulseAudio, 48000 Hz', '', 'a48.wav', 3], ['22050 Hz', '', 'a22.wav', 2], ['a buffer of 30 ms', '--latency-msec=30', 'a48.wav', 3]]) { const x = await heard(name.replace(/\W+/g, '-'), play(c, f)), t = tone(x.l, 440); check(name, whole(t, len) && !x.text, x.text || t); }
    for (const [f, n] of [['U8', 'u8'], ['S16_BE', 's16be'], ['S24_3LE', 's24le'], ['S32_LE', 's32le'], ['FLOAT_LE', 'float32le'], ['MU_LAW', 'ulaw']]) { const x = await heard('pulse-' + f, play(`--raw --format=${n} --channels=1 --rate=32000`, f + '.raw', '')), t = tone(x.l, 440); check('format ' + n, whole(t, .5) && !x.text, x.text || t); }
    { const x = await heard('pulse-two', `(${play('', 'a48.wav')} & sleep .3; aplay -q /mnt/b48.wav; wait)`), mid = x.l.subarray(RATE, 2.5 * RATE), l = [440, 660].map(hz => strength(mid, hz)); check('one for PulseAudio and one for ALSA', l[0] > .45 && l[1] > .45, l); }
    if (fs.existsSync(work + '/d/eager')) { const x = await heard('pulse-eager', pa('eager 8 2>&1'), 60000), t = tone(x.l, 440); check('a program that sends more than it is asked for, as SDL does, is heard to its end', /bytes after/.test(x.text) && Math.abs(t.hz - 440) < 2 && t.len > 7.9, [x.text, t]); }
    { const x = await heard('pulse-busy', `(${play('', 'long.wav')} & sleep .5; for i in 1 2 3; do python3 -c "sum(range(9000000))"; done; wait)`, 60000), t = tone(x.l, 440); check('no gaps while the machine is busy', whole(t, 12), x.text || t); }
    const a = sp.mark(); await sh(`${play('', 'long.wav')} > /dev/null & sleep 1; echo`); await sh(`N=$(${pa('pactl list sink-inputs short')} | cut -f1); ${pa('pactl set-sink-input-volume $N 50%')}`); await wait(400); const soft = strength(sp.since(sp.mark() - RATE / 5)[0], 440);
    await sh(pa('pactl set-sink-volume 0 40%')); const set = card.volume.join(); card.volume = [70, 1]; m.irq(5); check('its volumes', Math.abs(soft - .0625) < .01 && set === '40,1' && /70%/.test(await sh(pa('pactl get-sink-volume 0'))), [soft, set]);
    await sh('kill %1; sleep .3; svc stop sound; sleep .3; echo'); check('svc stop sound', !await pid() && /stopped/.test(await sh('svc | grep sound')) && /refused|No such/.test(await sh(pa('pactl info 2>&1')))); await sh('svc start sound'); check('and start: waits for the next program', !await pid() && /on demand/.test(await sh('svc | grep sound')) && /vesper/.test(await sh(pa('pactl info'))));
  }
  check('nothing in the log of the kernel', !(await sh('dmesg | grep -i "warn\\|bug\\|snd\\|sound\\|pcm" | grep -v "Advanced Linux Sound\\|ALSA device\\|Web Audio"')), plain().slice(0, 600));
  console.log(bad ? `${bad} FAILED` : 'all good'); process.exit(bad ? 1 : 0);
})();
