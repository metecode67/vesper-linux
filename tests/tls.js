// node tests/tls.js: the gateway's TLS server against OpenSSL (the one in Node.js)
'use strict';
const tls = require('tls'), net = require('net'), crypto = require('crypto'), { makeCA, TlsServer, useChaCha } = require('../web/tls.js');
const CIPHER = process.argv[2] || 'chacha'; useChaCha(() => require('fs').readFileSync(require('path').join(__dirname, `../build/${CIPHER}.wasm`)));       // chacha, chacha0 (without SIMD), aes
(async () => {
  const ca = await makeCA(), cache = new Map(), data = crypto.randomBytes(300000); let bad = 0;
  const srv = net.createServer(sock => {
    const s = new TlsServer(ca, 'x', cache, b => sock.write(b)); s.onfail = e => { srv.why = e.message; sock.destroy(); };
    let n = 0; s.ondata = d => { n += d.length; if (n === data.length) { s.write(new Uint8Array(data)); s.close(); s.flushed().then(() => sock.end()); } };
    sock.on('data', d => s.feed(new Uint8Array(d))); sock.on('error', () => {});
  }).listen(0, '127.0.0.1', async () => {
    const go = (name, opts, want) => new Promise(ok => {
      const got = [], c = tls.connect({ port: srv.address().port, host: '127.0.0.1', servername: 'example.org', ca: ca.pem, ...opts }, () => { c.write(data); });
      let proto, end = e => { const r = e || !proto ? 'error' : Buffer.concat(got).equals(data) ? proto : 'wrong data'; if (r !== want) bad++; console.log(r === want ? 'ok  ' : 'FAIL', name.padEnd(40), r, r === 'error' ? `(${e && !srv.why ? e.message : srv.why})` : ''); srv.why = ''; end = () => {}; ok(); };
      c.on('secureConnect', () => { proto = c.getProtocol() + ' ' + c.getCipher().name + (c.alpnProtocol ? ' ' + c.alpnProtocol : ''); }); c.on('data', d => got.push(d)); c.on('end', () => end()); c.on('error', e => end(e));
    });
    const E = 'ECDHE-ECDSA-AES128-GCM-SHA256';
    await go('default', {}, 'TLSv1.3 TLS_CHACHA20_POLY1305_SHA256'); await go('only AES', { ciphers: 'TLS_AES_128_GCM_SHA256' }, 'TLSv1.3 TLS_AES_128_GCM_SHA256'); await go('only AES-256 is refused', { ciphers: 'TLS_AES_256_GCM_SHA384', minVersion: 'TLSv1.3' }, 'error'); await go('1.3, P-256, ALPN', { ecdhCurve: 'P-256', ALPNProtocols: ['h2', 'http/1.1'] }, 'TLSv1.3 TLS_CHACHA20_POLY1305_SHA256 http/1.1'); await go('1.3, P-384 first (retry)', { ecdhCurve: 'P-384:X25519' }, 'TLSv1.3 TLS_CHACHA20_POLY1305_SHA256');
    await go('1.2', { maxVersion: 'TLSv1.2' }, 'TLSv1.2 ' + E); await go('1.2, P-256, ALPN', { maxVersion: 'TLSv1.2', ecdhCurve: 'P-256', ALPNProtocols: ['http/1.1'] }, `TLSv1.2 ${E} http/1.1`);
    await go('1.2, no extended master secret', { maxVersion: 'TLSv1.2', secureOptions: 1 }, 'TLSv1.2 ' + E); await go('1.1 is refused', { maxVersion: 'TLSv1.1', minVersion: 'TLSv1.1', ciphers: 'ALL@SECLEVEL=0' }, 'error'); await go('an unknown authority is refused', { ca: undefined }, 'error');
    console.log(bad ? bad + ' failed' : 'all good'); process.exit(bad ? 1 : 0);
  });
})();
