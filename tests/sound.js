// node tests/sound.js PAGE.html or URL: what reaches the loudspeakers of the page (AudioContext.destination) from programs in the machine: the right tone, whole, in time
'use strict';
const { chromium } = require('playwright'), path = require('path'), fs = require('fs'), os = require('os'), { tone, strength } = require('./card.js');
const MP3 = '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';      // 0.6 s of 440 Hz
// before the page: everything that goes to the loudspeakers is recorded, too, in a sound thread
const recorder = () => {
  const connect = AudioNode.prototype.connect, tap = window.tap = { blocks: [], n: 0 };
  const code = `registerProcessor('tap', class extends AudioWorkletProcessor {
    constructor() { super(); this.b = new Int16Array(4096); this.n = 0; }
    process([i]) { const c = i[0], d = i[1] || c; for (let k = 0; k < 128; k++) { this.b[this.n++] = c ? (c[k] + d[k]) * 16383 : 0; if (this.n === 4096) { this.port.postMessage(this.b); this.b = new Int16Array(4096); this.n = 0; } } return true; }
  })`;
  const script = AudioContext.prototype.createScriptProcessor; AudioContext.prototype.createScriptProcessor = function (...a) { tap.page = true; return script.apply(this, a); };
  AudioNode.prototype.connect = function (to, ...a) {
    if (to instanceof AudioDestinationNode && !tap.ctx) {
      tap.ctx = this.context; tap.ctx.audioWorklet.addModule('data:text/javascript,' + encodeURIComponent(code)).then(() => {
        const n = tap.node = new AudioWorkletNode(tap.ctx, 'tap', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 2, channelCountMode: 'explicit' }); n.port.onmessage = e => { tap.blocks.push(e.data); tap.n += e.data.length; }; connect.call(this, n); connect.call(n, tap.ctx.destination);
      });
    }
    return connect.call(this, to, ...a);
  };
};
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sound-')), page = process.argv[2] || 'vesper.html', url = /^https?:/.test(page) ? page : 'file://' + path.resolve(page), SHOT = process.env.SHOT;
  const t0 = Date.now(), errors = [], round = x => JSON.stringify(x, (k, v) => typeof v === 'number' ? +v.toFixed(3) : v); let bad = 0, p, b, rate; const check = (what, ok, more = '') => { console.log(ok ? 'ok    ' : 'FAILED', ((Date.now() - t0) / 1000).toFixed(1).padStart(5), what, typeof more === 'string' ? more.slice(0, 400) : round(more)); if (!ok) bad++; return ok; };
  setTimeout(async () => { console.log('TIME LIMIT'); if (SHOT) await p.screenshot({ path: SHOT + '-limit.jpg' }).catch(() => {}); process.exit(3); }, (+process.env.T || 330) * 1000);
  const js = (f, a) => p.evaluate(f, a), until = async (f, a, ms = 40000) => { try { await p.waitForFunction(f, a, { timeout: ms, polling: 50 }); return true; } catch { return false; } }, wait = ms => new Promise(r => setTimeout(r, ms));
  const sh = c => js(async c => { const r = await vesper.fs.call('exec', '/tmp', c); return new TextDecoder().decode(r.data).trim(); }, c), ready = () => until(() => document.body.dataset.ready, null, 90000);
  const mark = () => js(() => tap.n), since = async a => {
    const s = await js(a => { const o = new Int16Array(tap.n - a); let at = 0; for (const b of tap.blocks) { if (at + b.length > a) o.set(b.subarray(Math.max(0, a - at)), Math.max(0, at - a)); at += b.length; } let t = ''; const u = new Uint8Array(o.buffer); for (let i = 0; i < u.length; i += 32768) t += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(t); }, Math.max(0, a));
    const u = Buffer.from(s, 'base64'); return Float32Array.from(new Int16Array(u.buffer.slice(u.byteOffset, u.byteOffset + u.length)), x => x / 32767);
  };
  const heard = async (c, during) => { const a = await mark(), r = sh(c); if (during) await during(); const text = await r; await wait(500); return { x: await since(a), text }; };
  const loud = async (hz, s = .3) => { await wait(s * 1000 + 250); const n = await mark(); return strength(await since(n - Math.round(s * rate)), hz, rate); };
  // after how many seconds it is heard at full strength; what a program has written before that and nobody has heard, half a second for aplay, is not made up for
  const heardAfter = async hz => { const t = Date.now(); let l; do { await wait(50); const n = await mark(); l = strength(await since(n - Math.round(.2 * rate)), hz, rate); } while (!(l > .4) && Date.now() - t < 5000); return l > .4 ? (Date.now() - t) / 1000 : null; };
  const open = async () => { b = await chromium.launchPersistentContext(dir, { viewport: { width: 1280, height: 800 }, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }); await b.addInitScript(recorder); await b.addInitScript(() => { if (!localStorage.getItem('vesper')) localStorage.setItem('vesper', JSON.stringify({ wisp: '' })); }); p = b.pages()[0]; p.on('pageerror', e => errors.push(e.message)); await p.goto(url); };
  const click = async () => { await p.mouse.click(640, 500); const ok = await until(() => tap.ctx && tap.ctx.state === 'running' && tap.n > 0); rate = ok && await js(() => tap.ctx.sampleRate); return ok; };
  const whole = (t, len, hz = 440) => Math.abs(t.hz - hz) < 1 && !t.jumps && !t.gaps && Math.abs(t.len - len) < .02;
  const button = () => js(() => `${document.querySelector('#t-snd').title} | ${[...document.querySelectorAll('.toast')].map(t => t.textContent).join(' ')}`);
  await open(); if (!check('starts', await ready())) process.exit(1);
  await sh(`python3 - <<'E'
import wave, math, struct
for n, hz, s in ('a', 440, 3), ('b', 660, 3), ('long', 440, 90), ('other', 660, 90):
    w = wave.open('/tmp/' + n + '.wav', 'wb'); w.setparams((1, 2, 44100, 0, 'NONE', '')); one = b''.join(struct.pack('<h', int(16000 * math.sin(2 * math.pi * hz * i / 44100))) for i in range(4410)); w.writeframes(one * (s * 10)); w.close()
E
echo ${MP3} | base64 -d > a.mp3`);
  {       // nothing may be heard before the first click, but programs go on, and the panel says so
    const r = sh('time -p aplay -q a.wav 2>&1'); await wait(2300); const says = await button(), text = await r, s = +(/real (\S+)/.exec(text) || [])[1]; check('before the first click a program plays in time, and the page says what to do', /Click anywhere/.test(says) && s > 2.8 && s < 4, [says, text]); if (SHOT) await p.screenshot({ path: SHOT + '-click.jpg' });
  }
  const play = () => sh('setsid aplay -q long.wav > /dev/null 2>&1 & echo'), end = async () => { await sh('pkill aplay'); await wait(500); };
  await play(); await wait(700); { const ok = await click(), after = ok && await heardAfter(440), says = await button(); check('the first click turns the sound on', ok && after && after < 1.5 && /^Volume: 100%/.test(says), [after, says]); } check('the mixer has a thread of its own', !await js(() => tap.page)); await end();
  { const { x, text } = await heard('aplay -q a.wav 2>&1'), t = tone(x, 440, rate); check('aplay', whole(t, 3) && !text, text || t); }
  { const { x, text } = await heard('mpg123 -q a.mp3 2>&1'), t = tone(x, 440, rate); check('mpg123', Math.abs(t.hz - 440) < 1 && !t.gaps && Math.abs(t.len - .6) < .08 && !text, text || t); }
  { const { x, text } = await heard('(aplay -q a.wav & sleep .4; aplay -q b.wav; wait) 2>&1'), l = [440, 660].map(hz => strength(x.subarray(rate, 2.5 * rate), hz, rate)); check('two programs at the same time', l[0] > .4 && l[1] > .4 && !text, text || l); }
  { const { x, text } = await heard('aplay -q a.wav 2>&1', async () => { await wait(900); await js(() => { for (const e = performance.now() + 1200; performance.now() < e;); }); }), t = tone(x, 440, rate); check('no gap while the page is busy', whole(t, 3) && !text, text || t); }
  { const { x, text } = await heard('(python3 -c "sum(range(6000000))" & aplay -q a.wav; wait) 2>&1'), t = tone(x, 440, rate); check('no gap while the machine is busy', whole(t, 3) && !text, text || t); }
  {
    await play(); const full = await loud(440); await p.click('#t-snd'); await p.locator('.vol input').fill('50'); const half = await loud(440); if (SHOT) await p.screenshot({ path: SHOT + '-volume.jpg' });
    await p.locator('.vol button').click(); const off = await loud(440), says = await button(), guest = await sh('amixer sget Master | tail -1'); await p.locator('.vol button').click(); const on = await loud(440); await p.keyboard.press('Escape');
    check('volume and mute in the panel', full > .4 && Math.abs(half / full - .25) < .03 && off < .001 && Math.abs(on / half - 1) < .1 && /muted/.test(says) && /50%.*off/.test(guest), [full, half, off, on, says, guest]);
    await sh('amixer -q sset Master 100%'); const l = await loud(440); check('and a program in the machine sets it', l > .4 && /100%/.test(await button()), [l, await button()]); await end();
  }
  {       // a program that speaks only PulseAudio, from Nixpkgs
    const t0 = Date.now(), log = await sh('(vpkg install pulseaudio || { sleep 5; vpkg install pulseaudio; }) 2>&1 | tail -4; du -sh /nix/store | cut -f1'), before = await sh('pidof soundd'); console.log('      ', ((Date.now() - t0) / 1000).toFixed(), 's:', log.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').slice(-300));
    const run = '. /etc/profile; paplay a.wav 2>&1', first = await heard(run), { x, text } = await heard(run), t = tone(x, 440, rate); check('paplay of PulseAudio', !before && Math.abs(t.hz - 440) < 1 && !t.jumps && Math.abs(t.len - 3) < .02 && !text, [before, first.text, text, tone(first.x, 440, rate), t]);
    const { x: y } = await heard('. /etc/profile; (paplay a.wav & sleep .4; aplay -q b.wav; wait) 2>&1'), l = [440, 660].map(hz => strength(y.subarray(rate, 2.5 * rate), hz, rate)); check('at the same time as aplay', l[0] > .4 && l[1] > .4, l);
  }
  {       // put to sleep and woken, both are still playing
    await play(); await sh('. /etc/profile; setsid paplay other.wav > /dev/null 2>&1 & echo'); await wait(1500); const l0 = [await loud(440), await loud(660)]; check('one of each before sleep', l0[0] > .4 && l0[1] > .4, l0);
    await js(() => { vesper.sleep(); }); check('asleep', await until(() => /is asleep/.test(document.querySelector('#cover').textContent), null, 90000)); await b.close(); await open(); check('awake', await ready()); const alive = await sh('pgrep -x "aplay|paplay" | wc -l; pidof soundd'); await click(); const after = await heardAfter(440); const other = await heardAfter(660); check('after waking, both are heard again', /^2\n\d+$/.test(alive) && after && after < 1.5 && other, [alive, after, other]); await sh('pkill paplay'); await end();
  }
  {
    const a = await mark(); await js(() => { vesper.launch('doom', 'DOOM'); }); let e = 0, n = 0; for (; n < 60 && e < .002; n++) { await wait(500); const x = await since(Math.max(a, await mark() - rate)); e = Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length); } check('DOOM', e > .002, { loud: e, after: n / 2 }); if (SHOT) await p.screenshot({ path: SHOT + '-doom.jpg' }); await sh('pkill doom');
  }
  const l = await sh('dmesg | grep -i "warn\\|bug:\\|error" | head -5'); check('nothing in the log of the kernel', !l, l); check('no errors in the page', !errors.length, errors.join('; ')); console.log(bad ? `${bad} FAILED` : 'all good'); await b.close(); process.exit(bad ? 1 : 0);
})();
