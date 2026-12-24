// Just enough TLS 1.3 (RFC 8446) and 1.2 (RFC 5246, 5288, 7627, 8422) to be the
// server for programs in the guest: ChaCha20-Poly1305 (1.3 only; the fastest for
// the emulated processor) or AES-128-GCM, X25519 or P-256,
// certificates from an authority that is made at boot, lives in this page only
// and is trusted by this guest only.
'use strict';
{
const U = x => x instanceof Uint8Array ? x : new Uint8Array(x);
const join = (...a) => { a = a.map(U); const r = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of a) { r.set(x, o); o += x.length; } return r; };
const txt = s => new TextEncoder().encode(s);
const u16 = n => [n >> 8 & 255, n & 255], u24 = n => [n >> 16 & 255, n >> 8 & 255, n & 255];
const vec8 = b => join([b.length], b), vec16 = b => join(u16(b.length), b), vec24 = b => join(u24(b.length), b);
const S = () => crypto.subtle;
const sha = async b => U(await S().digest('SHA-256', b));

// ---- DER
const der = (tag, ...c) => { const b = join(...c), n = b.length; return join([tag], n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255], b); };
const seq = (...c) => der(0x30, ...c), oid = h => der(6, h), int = b => der(2, b[0] & 0x80 ? join([0], b) : b);
const ECDSA_SHA256 = seq(oid([0x2a, 0x86, 0x48, 0xce, 0x3d, 4, 3, 2]));
const nameOf = cn => seq(der(0x31, seq(oid([0x55, 4, 10]), der(12, txt('Vesper')))), der(0x31, seq(oid([0x55, 4, 3]), der(12, txt(cn)))));
const time = t => der(0x17, txt(new Date(t).toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));
const trim = b => { let i = 0; while (i < b.length - 1 && !b[i]) i++; return b.subarray(i); };
const sigDer = s => seq(int(trim(s.subarray(0, 32))), int(trim(s.subarray(32))));
const EC = { name: 'ECDSA', namedCurve: 'P-256' }, SIGN = { name: 'ECDSA', hash: 'SHA-256' };
const ext = (id, critical, body) => seq(oid([0x55, 0x1d, id]), critical ? der(1, [255]) : [], der(4, body));
async function certificate(subject, spki, issuer, issuerKey, exts) {
  const now = Date.now(), serial = crypto.getRandomValues(new Uint8Array(12)); serial[0] = serial[0] & 0x7f | 1;
  const tbs = seq(der(0xa0, int([2])), int(serial), ECDSA_SHA256, nameOf(issuer), seq(time(now - 864e5 * 2), time(now + 864e5 * 365)), nameOf(subject), U(spki), der(0xa3, seq(...exts)));
  return seq(tbs, ECDSA_SHA256, der(3, [0], sigDer(U(await S().sign(SIGN, issuerKey, tbs)))));
}
async function makeCA() {
  const k = await S().generateKey(EC, true, ['sign', 'verify']), spki = U(await S().exportKey('spki', k.publicKey)), kid = (await sha(spki)).subarray(0, 20);
  const cert = await certificate('Vesper Browser Gateway', spki, 'Vesper Browser Gateway', k.privateKey, [ext(19, true, seq(der(1, [255]))), ext(15, true, der(3, [1, 6])), ext(14, false, der(4, kid))]);
  const b64 = btoa(String.fromCharCode(...cert)).replace(/.{64}/g, '$&\n');
  return { key: k.privateKey, kid, cert, pem: `-----BEGIN CERTIFICATE-----\n${b64.trimEnd()}\n-----END CERTIFICATE-----\n` };
}
// for a saved machine: its programs know this certificate
const saveCA = async ca => ({ ...ca, key: U(await S().exportKey('pkcs8', ca.key)) }), loadCA = async ca => ({ ...ca, key: await S().importKey('pkcs8', ca.key, EC, true, ['sign']) });
async function leaf(ca, host) {
  const k = await S().generateKey(EC, false, ['sign', 'verify']), spki = U(await S().exportKey('spki', k.publicKey));
  const san = /^[0-9.]+$/.test(host) ? der(0x87, host.split('.').map(Number)) : der(0x82, txt(host));
  return { key: k.privateKey, cert: await certificate(host.slice(0, 60), spki, 'Vesper Browser Gateway', ca.key, [ext(17, false, seq(san)), ext(15, true, der(3, [7, 0x80])), ext(37, false, seq(oid([0x2b, 6, 1, 5, 5, 7, 3, 1]))), ext(35, false, seq(der(0x80, ca.kid)))]) };
}

// ---- key schedule
const hmac = async (key, data) => U(await S().sign('HMAC', await S().importKey('raw', key.length ? key : new Uint8Array(32), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), data));
const expand = async (secret, label, ctx, len) => (await hmac(secret, join(u16(len), vec8(txt('tls13 ' + label)), vec8(ctx), [1]))).subarray(0, len);
let chacha = null;                     // web/chacha.c
// with SIMD, without, or not at all: then it is AES, which the browser has itself.  Older processors have no SIMD for WebAssembly.
const useChaCha = (...builds) => {
  chacha = null; for (const wasm of builds) if (!chacha) try { const x = new WebAssembly.Instance(new WebAssembly.Module(wasm()), {}).exports, at = i => { const p = x.at(i); return new Uint8Array(x.memory.buffer, p); }; chacha = { x, key: at(0), nonce: at(1), ad: at(2), tag: at(3), text: at(4) }; } catch { /* the next one */ }
};
class Cipher {
  static async make(secret, cha) {
    const c = new Cipher(); c.cha = cha;
    if (cha) c.key = await expand(secret, 'key', [], 32); else
    c.key = await S().importKey('raw', await expand(secret, 'key', [], 16), 'AES-GCM', false, ['encrypt', 'decrypt']);
    c.iv = await expand(secret, 'iv', [], 12); c.n = 0; c.secret = secret;
    return c;
  }
  nonce() { const v = this.iv.slice(); let n = this.n++; for (let i = 11; n; i--) { v[i] ^= n % 256; n = Math.floor(n / 256); } return v; }
  async seal(type, data) {
    const ad = U([23, 3, 3, ...u16(data.length + 17)]), iv = this.nonce();
    if (this.cha) { const c = chacha, n = data.length + 1, r = new Uint8Array(n + 21); c.key.set(this.key); c.nonce.set(iv); c.ad.set(ad); c.text.set(data); c.text[n - 1] = type; c.x.seal(5, n); r.set(ad); r.set(c.text.subarray(0, n), 5); r.set(c.tag.subarray(0, 16), n + 5); return r; }
    return join(ad, await S().encrypt({ name: 'AES-GCM', iv, additionalData: ad }, this.key, join(data, [type])));
  }
  async open(rec) {
    const iv = this.nonce(), n = rec.length - 21; let p;
    if (this.cha) { const c = chacha; if (n < 1 || n > 16640) throw new Error('bad record'); c.key.set(this.key); c.nonce.set(iv); c.ad.set(rec.subarray(0, 5)); c.text.set(rec.subarray(5, 5 + n)); c.tag.set(rec.subarray(5 + n)); if (!c.x.open(5, n)) throw new Error('bad record'); p = c.text.slice(0, n); }
    else p = U(await S().decrypt({ name: 'AES-GCM', iv, additionalData: rec.subarray(0, 5) }, this.key, rec.subarray(5)));
    let e = p.length - 1;
    while (e > 0 && !p[e]) e--;
    return [p[e], p.subarray(0, e)];
  }
}

// TLS 1.2: its key derivation and records
async function prf(secret, label, seed, len) {
  const s = join(txt(label), seed), out = [];
  let a = s;
  for (let n = 0; n < len; n += 32) { a = await hmac(secret, a); out.push(await hmac(secret, join(a, s))); }
  return join(...out).slice(0, len);
}
class Cipher12 {
  static async make(key, iv) { const c = new Cipher12(); c.key = await S().importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt']); c.iv = iv; c.n = 0; return c; }
  seq() { const v = new Uint8Array(8); let n = this.n++; for (let i = 7; n; i--) { v[i] = n % 256; n = Math.floor(n / 256); } return v; }
  async seal(type, data) {
    const q = this.seq();
    return join([type, 3, 3], u16(data.length + 24), q, await S().encrypt({ name: 'AES-GCM', iv: join(this.iv, q), additionalData: join(q, [type, 3, 3], u16(data.length)) }, this.key, data));
  }
  async open(rec) {
    return [rec[0], U(await S().decrypt({ name: 'AES-GCM', iv: join(this.iv, rec.subarray(5, 13)), additionalData: join(this.seq(), rec.subarray(0, 3), u16(rec.length - 29)) }, this.key, rec.subarray(13)))];
  }
}
const algOf = group => group === 0x1d ? { name: 'X25519' } : { name: 'ECDH', namedCurve: 'P-256' };
const agree = async (group, mine, theirs) => U(await S().deriveBits({ name: algOf(group).name, public: await S().importKey('raw', theirs, algOf(group), false, []) }, mine, 256));

class TlsServer {
  constructor(ca, host, cache, out) {
    Object.assign(this, { ca, host, cache, out, buf: new Uint8Array(0), hs: new Uint8Array(0), log: [], state: 'hello', outq: Promise.resolve(), inq: Promise.resolve(), pending: 0 });
  }
  feed(d) {
    this.buf = this.buf.length ? join(this.buf, d) : d;
    while (this.buf.length >= 5) {
      const n = 5 + (this.buf[3] << 8 | this.buf[4]);
      if (this.buf.length < n) break;
      const rec = this.buf.slice(0, n);
      this.buf = this.buf.slice(n);
      this.inq = this.inq.then(() => this.record(rec)).catch(e => { if (this.state !== 'dead') { this.state = 'dead'; this.onfail && this.onfail(e); } });
    }
  }
  async record(rec) {
    if (this.state === 'dead') return;
    if (rec[0] === 20) { if (this.next) { this.rx = this.next; this.next = null; this.locked = true; } return; }
    let type = rec[0], data = rec.subarray(5);
    if (type === 23 || this.locked) [type, data] = await this.rx.open(rec);		// locked: 1.2, where all types are encrypted
    if (type === 21) { if (data[1] === 0) { this.onend && this.onend(); return; } throw new Error('the program refused: alert ' + data[1] + ([48, 42, 46].includes(data[1]) ? ' (does not trust the gateway certificate)' : '')); }
    if (type === 23) { this.ondata && this.ondata(data); return; }
    if (type !== 22) throw new Error('unexpected record');
    this.hs = join(this.hs, data);
    while (this.hs.length >= 4) {
      const n = 4 + (this.hs[1] << 16 | this.hs[2] << 8 | this.hs[3]);
      if (this.hs.length < n) break;
      const m = this.hs.slice(0, n);
      this.hs = this.hs.slice(n);
      await this.message(m);
    }
  }
  hash() { return sha(join(...this.log)); }
  async message(m) {
    if (this.state === 'hello' && m[0] === 1) return this.hello(m);
    if (this.state === 'exchange' && m[0] === 16) return this.exchange(m);
    if (this.state === 'finish12' && m[0] === 20) return this.finish(m);
    if (this.state === 'finish' && m[0] === 20) {
      this.rx = this.rxApp;
      return this.opened();
    }
    if (this.state === 'open' && m[0] === 24 && !this.locked) {                // key update
      this.rx = await Cipher.make(await expand(this.rx.secret, 'traffic upd', [], 32), this.rx.cha);
      if (m[4]) { this.outq = this.outq.then(async () => { this.out(await this.tx.seal(22, U([24, 0, 0, 1, 0]))); this.tx = await Cipher.make(await expand(this.tx.secret, 'traffic upd', [], 32), this.tx.cha); }); }
      return;
    }
    throw new Error('unexpected handshake message ' + m[0]);
  }
  alpn(x) {
    return x[16] && new TextDecoder('latin1').decode(x[16]).includes('\x08http/1.1') ? join([0, 16], vec16(vec16(vec8(txt('http/1.1'))))) : [];
  }
  leaf() {
    let lf = this.cache.get(this.host);
    if (!lf) this.cache.set(this.host, lf = leaf(this.ca, this.host));
    return lf;
  }
  // ---- 1.2: hello, certificate, key; then the program's key and "finished", then ours
  async hello12(m, suites, x) {
    const g = x[10] || U([0, 2, 0, 0x17]), has = id => { for (let i = 2; i < g.length; i += 2) if (g[i] === 0 && g[i + 1] === id) return true; return false; };
    const group = this.group = has(0x1d) ? 0x1d : has(0x17) ? 0x17 : 0;
    if (!group) throw new Error('no common key exchange');
    const mine = await S().generateKey(algOf(group), false, ['deriveBits']), pub = U(await S().exportKey('raw', mine.publicKey));
    this.mine = mine.privateKey; this.ems = !!x[23];
    this.randoms = [m.slice(6, 38), crypto.getRandomValues(new Uint8Array(32))];
    const exts = join(this.ems ? [0, 23, 0, 0] : [], x[0xff01] || suites.includes(0xff) ? [0xff, 1, 0, 1, 0] : [], x[11] ? [0, 11, 0, 2, 1, 0] : [], this.alpn(x));
    const sh = join([2], vec24(join([3, 3], this.randoms[1], [0, 0xc0, 0x2b, 0], exts.length ? vec16(exts) : [])));
    const lf = await this.leaf(), ct = join([11], vec24(vec24(vec24(lf.cert))));
    const key = join([3], u16(group), vec8(pub)), sig = sigDer(U(await S().sign(SIGN, lf.key, join(...this.randoms, key))));
    const ske = join([12], vec24(join(key, [4, 3], vec16(sig)))), done = U([14, 0, 0, 0]);
    this.log.push(m, sh, ct, ske, done);
    this.out(join([22, 3, 3], vec16(join(sh, ct, ske, done))));
    this.state = 'exchange';
  }
  async exchange(m) {
    const [c, s] = this.randoms, shared = await agree(this.group, this.mine, m.slice(5, 5 + m[4]));
    this.log.push(m);
    this.master = this.ems ? await prf(shared, 'extended master secret', await this.hash(), 48) : await prf(shared, 'master secret', join(c, s), 48);
    const k = await prf(this.master, 'key expansion', join(s, c), 40);
    this.next = await Cipher12.make(k.slice(0, 16), k.slice(32, 36));		// from the next change of ciphers on
    this.tx = await Cipher12.make(k.slice(16, 32), k.slice(36, 40));
    this.state = 'finish12';
  }
  async finish(m) {
    const want = await prf(this.master, 'client finished', await this.hash(), 12);
    if (!this.locked || want.some((v, i) => v !== m[4 + i])) throw new Error('wrong "finished" message');
    this.log.push(m);
    const fin = join([20], vec24(await prf(this.master, 'server finished', await this.hash(), 12)));
    this.out(join([20, 3, 3, 0, 1, 1], await this.tx.seal(22, fin)));
    this.opened();
  }
  opened() {
    this.state = 'open';
    if (this.early) { const q = this.early; this.early = null; for (const b of q) this.write(b); }
  }
  async hello(m) {
    const v = new DataView(m.buffer, m.byteOffset, m.length);
    let p = 38;
    const sid = m.subarray(p + 1, p + 1 + m[p]); p += 1 + m[p];
    const suites = []; for (let i = 0, n = v.getUint16(p); i < n; i += 2) suites.push(v.getUint16(p + 2 + i));
    p += 2 + v.getUint16(p); p += 1 + m[p];
    const x = {}; for (let e = p + 2 + v.getUint16(p), q = p + 2; q < e; q += 4 + v.getUint16(q + 2)) x[v.getUint16(q)] = m.subarray(q + 4, q + 4 + v.getUint16(q + 2));
    if (x[0]) this.host = new TextDecoder().decode(x[0].subarray(5));
    const cha = !!chacha && suites.includes(0x1303), suite = [0x13, cha ? 3 : 1, 0];
    if (!cha && !suites.includes(0x1301) || !x[43] || !x[51]) {
      if (suites.includes(0xc02b) && m[4] === 3 && m[5] === 3) return this.hello12(m, suites, x);
      throw new Error('TLS 1.3, or 1.2 with AES-128-GCM needed');
    }
    const share = {}; for (let q = 2; q < x[51].length;) { const n = x[51][q + 2] << 8 | x[51][q + 3]; share[x[51][q] << 8 | x[51][q + 1]] = x[51].subarray(q + 4, q + 4 + n); q += 4 + n; }
    const group = share[0x1d] ? 0x1d : share[0x17] ? 0x17 : 0;
    const versions = [0, 43, 0, 2, 3, 4];
    if (!group) {
      if (this.retried) throw new Error('no common key exchange');
      this.retried = true;
      const hrr = [0xcf, 0x21, 0xad, 0x74, 0xe5, 0x9a, 0x61, 0x11, 0xbe, 0x1d, 0x8c, 0x02, 0x1e, 0x65, 0xb8, 0x91, 0xc2, 0xa2, 0x11, 0x16, 0x7a, 0xbb, 0x8c, 0x5e, 0x07, 0x9e, 0x09, 0xe2, 0xc8, 0xa8, 0x33, 0x9c];
      const r = join([2], vec24(join([3, 3], hrr, vec8(sid), suite, vec16(U([...versions, 0, 51, 0, 2, 0, 0x1d])))));
      this.log = [U([254, 0, 0, 32]), await sha(m), r];
      this.out(join([22, 3, 3], vec16(r), [20, 3, 3, 0, 1, 1]));
      return;
    }
    const mine = await S().generateKey(algOf(group), false, ['deriveBits']), pub = U(await S().exportKey('raw', mine.publicKey));
    const shared = await agree(group, mine.privateKey, share[group]);
    const sh = join([2], vec24(join([3, 3], crypto.getRandomValues(new Uint8Array(32)), vec8(sid), suite, vec16(join(versions, [0, 51], vec16(join(u16(group), vec16(pub))))))));
    this.log.push(m, sh);
    const none = await sha(new Uint8Array(0)), zero = new Uint8Array(32);
    const early = await hmac(zero, zero), hs = await hmac(await expand(early, 'derived', none, 32), shared), h1 = await this.hash();
    const cs = await expand(hs, 'c hs traffic', h1, 32), ss = await expand(hs, 's hs traffic', h1, 32);
    this.rx = await Cipher.make(cs, cha);
    const tx = await Cipher.make(ss, cha);
    const ee = join([8], vec24(vec16(this.alpn(x))));
    const lf = await this.leaf();
    const ct = join([11], vec24(join([0], vec24(join(vec24(lf.cert), [0, 0])))));
    this.log.push(ee, ct);
    const tbs = join(new Uint8Array(64).fill(32), txt('TLS 1.3, server CertificateVerify'), [0], await this.hash());
    const cv = join([15], vec24(join([4, 3], vec16(sigDer(U(await S().sign(SIGN, lf.key, tbs)))))));
    this.log.push(cv);
    const fin = join([20], vec24(await hmac(await expand(ss, 'finished', [], 32), await this.hash())));
    this.log.push(fin);
    this.out(join([22, 3, 3], vec16(sh), [20, 3, 3, 0, 1, 1], await tx.seal(22, join(ee, ct, cv, fin))));
    const master = await hmac(await expand(hs, 'derived', none, 32), zero), h2 = await this.hash();
    this.rxApp = await Cipher.make(await expand(master, 'c ap traffic', h2, 32), cha);
    this.tx = await Cipher.make(await expand(master, 's ap traffic', h2, 32), cha);
    this.state = 'finish';
  }
  write(b) {
    if (this.state !== 'open') { if (this.state !== 'dead') (this.early || (this.early = [])).push(b); return; }
    for (let i = 0; i < b.length; i += 16000) {
      const p = b.slice(i, i + 16000);
      this.outq = this.outq.then(async () => { this.out(await this.tx.seal(23, p)); });
    }
  }
  close() { this.outq = this.outq.then(async () => { if (this.tx) this.out(await this.tx.seal(21, U([1, 0]))); }); }
}
// the connection may only be closed once everything has been encrypted
TlsServer.prototype.flushed = function () { return this.outq; };
Object.assign(globalThis, { makeCA, saveCA, loadCA, TlsServer, useChaCha });
if (typeof module !== 'undefined') module.exports = { makeCA, saveCA, loadCA, TlsServer, useChaCha };
}
