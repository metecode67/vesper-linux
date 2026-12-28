// node tests/frames.js [web directory] [arrays|indexed|objects] — rendered WebGL 2 benchmark, using Playwright.
// Times an offscreen scene and a GPU completion check. Excludes guest CPU and display refresh.
// node tests/frames.js PAGE.html — all three scenes with this web directory and with the published one (main),
// which must draw the same pixels, then the frame counter of the page's System Monitor with a program that draws.
'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { execFileSync } = require('node:child_process');
const SCENES = ['arrays','indexed','objects'];
function renderFrames(Gpu, gl, mode = 'arrays') {
  if (!['arrays','indexed','objects'].includes(mode)) throw Error('Unknown scene ' + mode);
  const indexed = mode === 'indexed', objects = mode === 'objects';
  const width = 640, height = 360, cols = 40, rows = 24;
  const g = new Gpu({ buffer: new ArrayBuffer(64) }, gl.canvas, gl, { log(s) { throw Error(s); } });
  const sub = g.newSub();
  g.ctxs.set(1, { sub: 0, subs: new Map([[0, sub]]) });
  g.create(1, { target: 2, format: 67, w: width, h: height, levels: 1 });
  g.create(2, { target: 2, format: 16, w: width, h: height, levels: 1 });
  const vs = 'VERT\nDCL IN[0..1]\nDCL CONST[0]\nDCL OUT[0], POSITION\nDCL OUT[1], GENERIC[0]\n0: ADD OUT[0], IN[0], CONST[0]\n1: MOV OUT[1], IN[1]\n2: END';
  const fs = 'FRAG\nDCL IN[0], GENERIC[0], PERSPECTIVE\nDCL OUT[0], COLOR\n0: MOV OUT[0], IN[0]\n1: END';
  [{ res: 1, level: 0, z: 0, fmt: 67 }, { res: 2, level: 0, z: 0, fmt: 16 }, { text: vs }, { text: fs },
    { cull: 0, ccw: 1, halfz: 0, sc: 0, psize: 1, psv: 0, clip: 0 },
    { st: [{ on: 0 }], ref: 0, z: 1, zw: 1, zf: 1 }, { rt: [{ m: 15, on: 0 }] },
    { e: [0,16].map(off => ({ off, div: 0, vb: 0, f: 31 })) }].forEach((o, i) => sub.objs.set(i + 1, o));
  Object.assign(sub.st, { fb: { c: [1], z: 2 }, sh: [3,4], rs: 5, dsa: 6, blend: 7, ve: 8,
    vb: [{ r: 3, stride: 32, off: 0 }], vp: [width/2,height/2,.5,width/2,height/2,.5] });
  // Each block has three visible faces. Vary the transform per row or per object.
  const vertices = [], indices = [], words = [8 << 16 | 7, 5, 0,0,0,0, 0,0x3ff00000,0], offsets = [];
  const faces = [[4,5,7,6], [0,2,6,4], [2,3,7,6]];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (!x || objects) {
        offsets.push(words.length + 4);
        words.push(6 << 16 | 12, 0,0, 0,0,0,0);
      }
      const start = vertices.length / 8;
      if (indexed) words.push(3 << 16 | 11,4,2,indices.length*2);
      for (let i = 0; i < 3; i++) {
        const base = vertices.length / 8;
        if (indexed) indices.push(base,base+1,base+2,base,base+2,base+3);
        for (const corner of indexed ? [0,1,2,3] : [0,1,2,0,2,3]) {
          const n = faces[i][corner], u = n & 1, v = n >> 1 & 1, z = n >> 2;
          const px = (x + .13 + .59 * u + .17 * z) / cols, py = (y + .22 + .59 * v - .17 * z) / rows;
          const shade = [.8,.5,1][i];
          vertices.push(2*px-1, 2*py-1, .5-z, 1, (.2+.6*x/cols)*shade, (.3+.6*y/rows)*shade, .8*shade, 1);
        }
      }
      words.push(12 << 16 | 8, indexed ? 0 : start,18,4,+indexed,1,0,0,0,0,0,0,0);
    }
  }
  g.create(3, { target: 0, w: vertices.length * 4 });
  new Float32Array(g.res.get(3).data.buffer).set(vertices);
  if (indexed) {
    g.create(4, { target: 0, w: indices.length * 2 });
    new Uint16Array(g.res.get(4).data.buffer).set(indices);
  }
  const commands = new Uint32Array(words), floats = new Float32Array(commands.buffer), sync = new Uint8Array(4);
  function frame(i) {
    for (let j = 0; j < offsets.length; j++) floats[offsets[j]] = Math.sin(i * .15 + j * .35) * .007;
    g.submit(1, commands);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, sync);
  }
  for (let i = 0; i < 15; i++) frame(i);
  const samples = [], begin = performance.now(), before = g.draws;
  for (let i = 0; i < 60; i++) {
    const t = performance.now();
    frame(i);
    samples.push(performance.now() - t);
  }
  const elapsed = performance.now() - begin;
  const pixels = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  const error = gl.getError();
  let lit = 0, checksum = 0;
  for (let i = 0; i < pixels.length; i++) {
    if (i % 4 === 2 && pixels[i]) lit++;
    checksum = (Math.imul(checksum, 31) + pixels[i]) >>> 0;
  }
  if (error || lit < width * height / 4 || g.draws - before !== cols * rows * samples.length)
    throw Error('Unexpected rendering result ' + JSON.stringify({ error, lit, draws: g.draws - before }));
  samples.sort((a,b) => a-b);
  return { renderer: g.name, mode, width, height, objects: cols * rows, frames: samples.length,
    fps: 1000 * samples.length / elapsed, medianMs: samples[30], p95Ms: samples[56], lit, checksum };
}
const SOFTWARE = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
async function measure(browser, web, mode) {
  const code = ['tgsi','gpu','gpudraw'].map(f => fs.readFileSync(path.join(web, f + '.js'), 'utf8')).join('\n');
  const page = await browser.newPage();
  try {
    await page.addScriptTag({ content: code + '\nwindow.run = (gl,mode) => (' + renderFrames + ')(Gpu, gl, mode);' });
    return await page.evaluate(mode => {
      const gl = new OffscreenCanvas(640, 360).getContext('webgl2', { antialias: false, powerPreference: 'high-performance' });
      if (!gl) throw Error('WebGL 2 unavailable');
      return window.run(gl, mode);
    }, mode);
  } finally { await page.close(); }
}
// The web directory of another commit, in a temporary directory. null without git or a network.
function published(ref, dir) {
  try {
    const git = (...a) => execFileSync('git', a, { cwd: path.join(__dirname, '..'), stdio: ['ignore','pipe','ignore'], maxBuffer: 1 << 28 });
    git('fetch', '-q', '--depth', '1', 'origin', ref);
    fs.mkdirSync(dir);
    execFileSync('tar', ['x', '-C', dir], { input: git('archive', 'FETCH_HEAD', 'web') });
    return path.join(dir, 'web');
  } catch { return null; }
}
async function whole(page) {
  const { chromium } = require('playwright'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'frames-'));
  let bad = 0;
  const check = (name, ok, more = '') => { console.log(ok ? 'ok  ' : 'FAIL', name, more); if (!ok) bad++; };
  const browser = await chromium.launch({ args: SOFTWARE });
  try {
    const cards = { 'this one': path.join(__dirname, '../web') };
    for (const ref of ['main', '99ea283c414fcf83f96e6696bf8c7f3a630f45a1']) {
      const web = published(ref, path.join(tmp, ref));
      if (web) cards[ref] = web; else console.log('no', ref, 'to compare with');
    }
    for (const scene of SCENES) {
      // Take turns, so that a busy moment of the computer does not hit one version alone.
      const runs = Object.fromEntries(Object.keys(cards).map(k => [k, []]));
      for (let i = 0; i < 5; i++) for (const k in cards) runs[k].push(await measure(browser, cards[k], scene));
      const sums = new Set(Object.values(runs).flat().map(r => r.checksum));
      check('the scene ' + scene, sums.size === 1, sums.size === 1 ? 'the same pixels in all runs' : [...sums].join());
      for (const k in runs) {
        const r = runs[k].sort((a,b) => a.fps - b.fps)[2];
        console.log('     ', k.padEnd(9), r.fps.toFixed(0).padStart(5), 'FPS,', r.medianMs.toFixed(2), 'ms per frame,', r.p95Ms.toFixed(2), 'ms at the 95th percentile');
      }
    }
    // The counter: a program in the machine, whose frames the monitor and the load meter count.
    const p = await browser.newPage({ viewport: { width: 1100, height: 760 } });
    await p.goto(/^https?:/.test(page) ? page : 'file://' + path.resolve(page));
    const until = async (f, ms) => { try { await p.waitForFunction(f, null, { timeout: ms, polling: 100 }); return true; } catch { return false; } };
    const started = () => document.body.dataset.ready;
    if (await until(() => document.querySelector('#cover .btn.main') || document.body.dataset.ready, 60000) && !await p.evaluate(started)) await p.locator('#cover .btn.main').click();
    check('the page starts', await until(started, 90000));
    const title = () => p.evaluate(() => document.querySelector('#meters').title);
    check('no frames before a program draws', await until(() => / 0\.0 FPS/.test(document.querySelector('#meters').title), 15000), await title());
    await p.evaluate(() => { vesper.launch('glxgears'); });
    check('the load meter counts the frames of glxgears', await until(() => +/([\d.]+) FPS/.exec(document.querySelector('#meters').title)?.[1] > 1, 60000), await title());
    await p.locator('#meters').click();
    check('the monitor shows them, too', await until(() => [...document.querySelectorAll('.mcard small')].some(x => parseFloat(/([\d.]+) FPS/.exec(x.textContent)?.[1]) > 1), 15000),
      await p.evaluate(() => [...document.querySelectorAll('.mcard small')].map(x => x.textContent).join('; ')));
    if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT + '-monitor.jpg', type: 'jpeg', quality: 70 });
  } finally { await browser.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
  process.exitCode = bad ? 1 : 0;
}
async function main() {
  if (/\.html$|^https?:/.test(process.argv[2] || '')) return whole(process.argv[2]);
  const web = path.resolve(process.argv[2] || path.join(__dirname, '../web'));
  const browser = await require('playwright').chromium.launch({ headless: !process.env.HEADED });
  try { console.log(await measure(browser, web, process.argv[3] || 'arrays')); }
  finally { await browser.close(); }
}
module.exports = renderFrames;
if (require.main === module) main().catch(e => { console.error(e); process.exitCode = 1; });
