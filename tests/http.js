// node tests/http.js PAGE.html: what programs in the guest get through the page's gateway is what the server sent
'use strict';
const { chromium } = require('playwright'), http = require('http'), zlib = require('zlib'), crypto = require('crypto'), path = require('path');
const md5 = b => crypto.createHash('md5').update(b).digest('hex'), text = n => Buffer.from(Array.from({ length: n }, (_, i) => `line ${i} of ${n}\n`).join(''));
const small = text(300), big = text(400000), raw = crypto.randomBytes(5000000), cors = { 'Access-Control-Allow-Origin': '*' };
const srv = http.createServer((q, s) => {
  const u = q.url.slice(1), gz = (b, len) => { const z = zlib.gzipSync(b); s.writeHead(200, { ...cors, 'Content-Type': 'text/plain', 'Content-Encoding': 'gzip', ...(len ? { 'Content-Length': z.length } : {}) }); s.end(q.method === 'HEAD' ? '' : z); };
  if (u === 'gz-small') gz(small, true); else if (u === 'gz-big') gz(big, true); else if (u === 'gz-nolen') gz(big, false);
  else if (u === 'small' || u === 'raw') {
    const b = u === 'raw' ? raw : small, m = /bytes=(\d+)-/.exec(q.headers.range || ''), part = m ? b.subarray(+m[1]) : b;
    s.writeHead(m ? 206 : 200, { ...cors, 'Content-Type': 'application/octet-stream', 'Content-Length': part.length, ...(m ? { 'Content-Range': `bytes ${m[1]}-${b.length - 1}/${b.length}` } : {}) }); s.end(q.method === 'HEAD' ? '' : part);
  } else if (u === 'empty') { s.writeHead(200, { ...cors, 'Content-Length': 0 }); s.end(); }
  else if (u === 'cut') { s.writeHead(200, { ...cors, 'Content-Length': raw.length }); s.write(raw.subarray(0, 1000000)); setTimeout(() => s.destroy(), 300); }
  else if (u === 'echo') { const p = []; q.on('data', d => p.push(d)).on('end', () => { s.writeHead(200, cors); s.end(md5(Buffer.concat(p)) + '\n'); }); }
  else { s.writeHead(404, cors); s.end('nothing here\n'); }
});
srv.listen(0, '127.0.0.1', async () => {
  const b = await chromium.launch({ args: [`--host-resolver-rules=MAP web.test 127.0.0.1:${srv.address().port}`] }), p = await b.newPage(), U = 'http://web.test/';
  // Exercise the browser gateway and its local DNS override, independently of the public relay.
  await p.addInitScript(() => localStorage.setItem('vesper', JSON.stringify({ wisp: '' })));
  await p.goto('file://' + path.resolve(process.argv[2] || 'vesper.html')); await p.waitForFunction('document.body.dataset.ready==="1"', null, { timeout: 60000 });
  const run = async cmd => { const id = 'X' + Math.random().toString(36).slice(2, 8); await p.keyboard.type(`clear; ${cmd}; echo "${id.slice(0, 3)}""${id.slice(3)}:"\n`); for (let i = 0; i < 600; i++) { const s = await p.evaluate(() => { const b = [...vesper.terms.values()][0].term.buffer.active, o = []; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); o.push((l.isWrapped ? '' : '\n') + l.translateToString(true)); } return o.join(''); }), k = s.lastIndexOf(id + ':'); if (k >= 0) return s.slice(0, k).split('\n').filter(x => x && !x.includes('""')).join(' | '); await p.waitForTimeout(50); } return 'TIMEOUT'; };
  let bad = 0; const is = async (name, cmd, want) => { const r = await run(cmd), ok = want instanceof RegExp ? want.test(r) : r === want; if (!ok) bad++; console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : `\n     got  ${r}\n     want ${want}`); };
  const sum = x => x + '  -';
  await is('packed, short', `curl -sS ${U}gz-small | md5sum`, sum(md5(small))); await is('packed, long', `curl -sS ${U}gz-big | md5sum`, sum(md5(big))); await is('packed, no length', `curl -sS ${U}gz-nolen | md5sum`, sum(md5(big)));
  await is('plain, short', `curl -sS ${U}small | md5sum`, sum(md5(small))); await is('plain, long', `curl -sS ${U}raw | md5sum`, sum(md5(raw)));
  await is('several on one connection', `curl -sS ${U}gz-small ${U}gz-big ${U}small ${U}empty ${U}raw | md5sum`, sum(md5(Buffer.concat([small, big, small, raw]))));
  await is('HTTP/1.0', `curl -0 -sS ${U}gz-big | md5sum`, sum(md5(big))); await is('Connection: close', `curl -H 'Connection: close' -sS ${U}gz-small ${U}raw | md5sum`, sum(md5(Buffer.concat([small, raw]))));
  await is('resume', `curl -sS ${U}raw 2>/dev/null | head -c 1234567 > r; curl -sS -C - -o r ${U}raw; md5sum < r`, sum(md5(raw)));
  await is('head of a packed text: no wrong length', `curl -sSI ${U}gz-small | grep -ic content-length`, '0'); await is('head of a binary', `curl -sSI ${U}raw | grep -i content-length | tr -d '\\r'`, /content-length: 5000000/i);
  await is('empty', `curl -sS -w '%{http_code} %{size_download}\\n' ${U}empty`, '200 0'); await is('not found', `curl -sS -w '%{http_code}\\n' ${U}none`, 'nothing here | 404');
  await is('cut off is an error', `curl -sS -o /dev/null ${U}cut 2>/dev/null; echo rc $?`, /^rc (18|56|52)$/); await is('upload', `head -c 3000000 /dev/zero | curl -sS --data-binary @- ${U}echo`, md5(Buffer.alloc(3000000)));
  await b.close(); srv.close(); console.log(bad ? bad + ' failed' : 'all good'); process.exit(bad ? 1 : 0);
});
