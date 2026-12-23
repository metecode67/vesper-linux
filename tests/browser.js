// node tests/browser.js FILE.html STEP...: drive the page in Chromium, from file://
//   type:TEXT (\n = Enter)  wait:MS  until:REGEX (console text)  shot:NAME  click:SELECTOR  eval:JS  tab:ID  key:KEY  reload  untiljs:JS
const { chromium } = require('playwright'), path = require('path');
const SP = process.env.SP || require('os').tmpdir();
(async () => {
  const [file, ...steps] = process.argv.slice(2), t0 = Date.now(), el = () => ((Date.now() - t0) / 1000).toFixed(1) + 's';
  const killer = setTimeout(() => { console.log('TIME LIMIT'); process.exit(3); }, (+process.env.T || 60) * 1000);
  const args = ['--autoplay-policy=no-user-gesture-required', ...(process.env.ARGS || '').split(' ').filter(Boolean)];
  const opts = { args, viewport: { width: +process.env.W || 1280, height: +process.env.H || 800 }, deviceScaleFactor: +process.env.DPR || 1, acceptDownloads: true, ignoreHTTPSErrors: false };
  if (process.env.HTTPS_PROXY && process.env.NET) opts.proxy = { server: process.env.HTTPS_PROXY };
  let b, ctx;
  if (process.env.PROFILE) ctx = await chromium.launchPersistentContext(process.env.PROFILE, opts);
  else { b = await chromium.launch({ args, proxy: opts.proxy }); ctx = await b.newContext(opts); }
  const p = await ctx.newPage();
  p.on('console', m => { if (!process.env.QUIET || m.type() === 'error') console.log(`[${el()} ${m.type()}] ${m.text().slice(0, 600)}`); });
  p.on('pageerror', e => { console.log('[pageerror]', e.stack.slice(0, 900)); if (!process.env.GOON) setTimeout(() => process.exit(4), 300); });
  p.on('download', async d => { const f = path.join(SP, 'dl-' + d.suggestedFilename()); await d.saveAs(f); console.log(`[${el()} download] ${f}`); });
  await p.goto('file://' + path.resolve(file));
  const text = () => p.evaluate(() => [...window.vesper.terms.values()].map(t => { const b = t.term.buffer.active, o = []; for (let i = 0; i < b.length; i++) o.push(b.getLine(i).translateToString(true)); return o.join('\n'); }).join('\n=====\n'));
  let code = 0;
  for (const s of steps) {
    const i = s.indexOf(':'), op = i < 0 ? s : s.slice(0, i), a = i < 0 ? '' : s.slice(i + 1);
    try {
      if (op === 'type') { for (const c of a.replace(/\\n/g, '\n')) await p.keyboard.type(c === '\n' ? '\r' : c); }
      else if (op === 'key') await p.keyboard.press(a);
      else if (op === 'wait') await p.waitForTimeout(+a);
      else if (op === 'until') { const r = new RegExp(a, 'm'); while (!r.test(await text())) await p.waitForTimeout(100); console.log(`[${el()}] saw ${a}`); }
      else if (op === 'untiljs') { await p.waitForFunction(a, null, { timeout: 0 }); console.log(`[${el()}] true: ${a}`); }
      else if (op === 'shot') { await p.screenshot({ path: path.join(SP, a + '.png') }); console.log(`[${el()}] ${SP}/${a}.png`); }
      else if (op === 'click') await p.click(a, { timeout: 5000 });
      else if (op === 'move') { const [x, y] = a.split(',').map(Number); await p.mouse.move(x, y); }
      else if (op === 'at') { const [x, y] = a.split(',').map(Number); await p.mouse.click(x, y); }
      else if (op === 'files') { const [sel, ...f] = a.split(','); await p.setInputFiles(sel, f); }
      else if (op === 'eval') console.log(`[${el()}] =>`, JSON.stringify(await p.evaluate(a)));
      else if (op === 'text') console.log(await text());
      else if (op === 'reload') await p.reload();
      else console.log('unknown step', s);
    } catch (e) { console.log(`[${el()}] step ${s}: ${e.message.slice(0, 500)}`); code = 1; }
  }
  clearTimeout(killer); await ctx.close(); if (b) await b.close(); process.exit(code);
})();
