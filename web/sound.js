// ------------------------------------------------------------- sound
//   the machine (worker)   SoundCard, web/soundcard.js: 32 streams and their clocks
//        | MessagePort, past the page itself, which may be busy
//   the browser's sound thread (AudioWorklet)   Mixer, web/mixer.js
//        |
//   loudness (GainNode), speakers
// Browsers play nothing before the first click or key press in a page.
let audio = null, gain = null, mixer = null, playing = 0, silentNote = false;
const loudness = () => cfg.mute ? 0 : (cfg.volume / 100) ** 2, audible = () => !!audio && audio.state === 'running';      // loudness: also for what the page itself plays
// cfg.volume or cfg.mute has changed; told: by a program in the machine
function setVolume(told) {
  if (gain) gain.gain.setTargetAtTime(loudness(), audio.currentTime, 0.01);
  const b = $('#t-snd'), wants = playing && !audible(); if (b) { b.innerHTML = icon(loudness() && !wants ? 'sound' : 'mute'); b.title = wants ? 'Click anywhere to hear the sound' : cfg.mute ? 'Volume: muted' : `Volume: ${cfg.volume}%`; }
  if (told !== true) post({ t: 'volume', v: cfg.volume, on: !cfg.mute }); dispatchEvent(new Event('vesper-volume'));
}
const mute = on => { cfg.mute = on; if (!on && !cfg.volume) cfg.volume = 50; saveCfg(); setVolume(); };
function wakeAudio() {
  if (audio) { if (audio.state !== 'running' && audio.state !== 'closed') audio.resume().catch(() => {}); return; }
  try { audio = new AudioContext({ latencyHint: 'interactive' }); } catch { return; }
  gain = audio.createGain(); gain.gain.value = loudness(); gain.connect(audio.destination); audio.onstatechange = () => setVolume(true);
  makeMixer().then(m => { mixer = m; connectSound(); });
}
// -> a function that gives the mixer its way to the machine
async function makeMixer() {
  try {
    const code = `'use strict'; ${Mixer}
      registerProcessor('vesper', class extends AudioWorkletProcessor {
        constructor() {
          super(); let to = null; this.mixer = new Mixer(sampleRate, m => { if (to) to.postMessage(m); });
          this.port.onmessage = e => { if (to) to.onmessage = null; to = e.data; to.onmessage = e => this.mixer.message(e.data); };
        }
        process(_, [[l, r]]) { this.mixer.mix(l, r, l.length); return true; }
      });`;
    await audio.audioWorklet.addModule('data:text/javascript,' + encodeURIComponent(code));      // a blob is refused where the page is a file
    const node = new AudioWorkletNode(audio, 'vesper', { numberOfInputs: 0, outputChannelCount: [2] }); node.connect(gain); return port => node.port.postMessage(port, [port]);
  } catch {              // not from http:// addresses: then the page itself mixes, and breaks off when it is busy
    let to = null; const m = new Mixer(audio.sampleRate, x => { if (to) to.postMessage(x); }), node = audio.createScriptProcessor(2048, 0, 2); node.connect(gain); audio.node = node;
    node.onaudioprocess = e => { const l = new Float32Array(2048), r = new Float32Array(2048); m.mix(l, r, 2048); e.outputBuffer.copyToChannel(l, 0); e.outputBuffer.copyToChannel(r, 1); };
    return port => { if (to) to.onmessage = null; to = port; to.onmessage = e => m.message(e.data); };
  }
}
// for each machine that starts, and when the mixer is there
function connectSound() {
  if (!mixer || !worker) return; const { port1, port2 } = new MessageChannel(); mixer(port1); post({ t: 'speaker', port: port2 }, [port2]); soundPlays(playing);
}
// so many programs play now
function soundPlays(n) {
  playing = n; if (n && audio) post({ t: 'latency', s: audio.baseLatency + (audio.outputLatency || 0) }); setVolume(true);
  if (n && !silentNote) setTimeout(() => { if (playing && !audible() && !silentNote) { silentNote = true; toast('Click anywhere to hear the sound. Browsers wait for that.'); } }, 1500);
}
addEventListener('pointerdown', wakeAudio, true); addEventListener('pointerup', wakeAudio, true); addEventListener('keydown', wakeAudio, true); setVolume(true);
function volume(e) {
  const out = el('output'), button = el('button', { class: 'flat', onclick: () => { mute(!cfg.mute && cfg.volume > 0); show(); } });
  const s = el('input', { type: 'range', min: 0, max: 100, 'aria-label': 'Volume', oninput: () => { cfg.volume = +s.value; cfg.mute = false; setVolume(); show(); }, onchange: saveCfg });
  const show = () => { const off = !loudness(); button.innerHTML = icon(off ? 'mute' : 'sound'); button.title = off ? 'Sound on' : 'Mute'; button.setAttribute('aria-label', button.title); s.value = cfg.volume; out.textContent = cfg.mute ? 'Muted' : cfg.volume + '%'; };
  show(); panelBox(e, el('div', { class: 'vol' }, button, s, out)); s.focus();
}
