// The browser.  The machine fetches the pages (distro/src/webd.c: its network, its relay, its cookies, its certificates), the
// browser around us draws them: quick, but not everything works in here.  For the rest there is a real Chromium to install.
//
// Each page gets a frame of its own, sandboxed, so it belongs to no site and can touch neither Vesper nor another page.
// Pictures, styles and scripts of https sites are loaded by the frame from where they are, and from nowhere else: the rest, and so
// all that could be on this computer or in its network, only comes through the machine.  webShim, which runs in the frame first, brings
// links, forms and everything that would need the site's own origin to us.  What that may read is decided here, not there.
const WEBUA = navigator.userAgent.replace('Headless', ''), SEARCH = 'https://html.duckduckgo.com/html/?q=', DOWNLOADS = HOME + '/Downloads';
// 198.18.x.y: what Vesper gives to names behind a relay (lookup() in net.js); it may stand for a device of the person's own network
const LOCAL = /^(localhost|127(\.\d+){3}|0(\.\d+){3}|\[::1?\]|vesper)$/, PRIVATE = /^(10\.|192\.168\.|169\.254\.|198\.1[89]\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[789]\d|1[01]\d|12[0-7])\.|\[f[cd]|\[fe80)/;
const near = u => LOCAL.test(u.hostname) || /(^|\.)(localhost|vesper)\.?$|^10\.0\.2\./.test(u.hostname) ? 2 : PRIVATE.test(u.hostname) || /^[^.:]+\.?$|(^|\.)(local|lan|home|home\.arpa|internal|intranet|private|corp|localdomain|fritz\.box)\.?$/.test(u.hostname) ? 1 : 0, inside = u => near(u) > 0;      // 2: this machine, 1: a private network
const direct = u => u.protocol === 'https:' && !u.port && !inside(u);                // what a frame loads by itself
// Servers in the machine: their pages must not get what this computer has on the same port, so the frame sees a name that does not exist
const away = u => { u = new URL(u); if (LOCAL.test(u.hostname)) u.hostname = 'localhost.vesper.invalid'; return u.href; }, real = u => { u = new URL(u); if (u.hostname === 'localhost.vesper.invalid') u.hostname = 'localhost'; return u.href; };
const addressOf = s => {
  s = s.trim(); if (/^\d{2,5}(\/|$)/.test(s)) return 'http://localhost:' + s + (s.includes('/') ? '' : '/');
  if (/^(https?|mailto|tel):/i.test(s)) return s;
  if (!/\s/.test(s) && /^(localhost|\[[0-9a-f:]+\]|[\w-]+(\.[\w-]+)*\.([a-z][a-z0-9-]+|\d+))\.?(:\d+)?([/?#]|$)/i.test(s)) { const u = new URL('http://' + s); return (inside(u) ? 'http://' : 'https://') + s; }
  return SEARCH + encodeURIComponent(s);
};

let webTmp = 0; const WEBMOST = 100e6;
// -> { status, url, headers: [[name, value]], type, body, file, media, inside }.  how: letters for webd, see there; page: whose cookies must fit, too;
// onhead(answer) hears of it before the body comes, and onbody(bytes) gets that in pieces
async function webGet(url, { method = 'GET', headers = [], how = '1', page = '', dir = '', body = null, onhead, onbody, ...more } = {}) {
  if (!/^[A-Z][A-Z-]{0,19}$/.test(method) || /^(CONNECT|TRACE|TRACK)$/.test(method)) throw new Error('not allowed'); url = new URL(url).href; if (url.length > 30000) throw new Error('The address is too long');      // it comes from a page: only one word, nothing after it
  const h = new Map([['user-agent', WEBUA], ['accept-language', navigator.languages.join(',') || 'en'], ['accept', '*/*'], ...headers.map(([k, v]) => [k.toLowerCase(), v])]); let kind = '', data = '';
  if (body !== null) if (typeof body === 'string' && body.length < 15000) { kind = 'b'; data = body; } else { kind = 'f'; data = `/tmp/.web${++webTmp}`; await new Promise((ok, no) => { feed.push({ file: new Blob([body]), path: data, quiet: true, done: e => e ? no(new Error(e)) : ok() }); pushFeed(); }); }
  let r, id, n = 0; const parts = [], given = more.id; more.id = i => { id = i; if (given) given(i); }; await fs.call('web', method, url, webHeads(h), how + (page && ' ' + page), dir, kind, data, { ...more, onpart: d => { if (!r) { r = webHead(d); if (onhead) onhead(r); } else if (onbody) onbody(d.slice()); else if ((n += d.length) < WEBMOST) parts.push(d); else if (id) { fs.send('0', 'webstop', id); id = 0; parts.length = 0; } } }).catch(e => { if (n < WEBMOST) throw e; });
  if (n >= WEBMOST) throw Object.assign(new Error('It sends more than 100 MB. “Save to Downloads” in the menu stores it instead'), { title: 'This page is too large' });
  r.body = cat(...parts); return r;
}
const webHeads = h => [...h].filter(x => /^[\w-]+$/.test(x[0])).map(x => `${x[0]}: ${String(x[1]).replace(/[\r\n\0]+/g, ' ')}`).join('\n');
const webHead = d => {
  const [first, ...l] = dec.decode(d).trimEnd().split(/\r?\n/), r = { status: parseInt(first), url: first.slice(first.indexOf(' ') + 1), headers: l.map(x => /^([\w-]+):\s*([^]*?)\s*$/.exec(x)).filter(Boolean).map(x => [x[1].toLowerCase(), x[2]]) };
  r.get = k => { const x = r.headers.find(x => x[0] === k); return x ? x[1] : ''; }; r.type = r.get('content-type').toLowerCase(); r.file = r.get('vesper-file'); r.media = !!r.get('vesper-media'); r.inside = !!r.get('vesper-inside'); return r;
};
function webSend(id, kind, b) {                                                     // a message to a WebSocket, in pieces: capitals say that more follows
  for (let i = 0; i === 0 || i < b.length; i += 50000) { const d = cat(enc.encode(`0\0websend\0${id}\0${i + 50000 < b.length ? kind.toUpperCase() : kind}\0`), b.subarray(i, i + 50000), new Uint8Array(1)); if (fs.up) post({ t: 'ctl', ch: 2, b: d }, [d.buffer]); }
}
const webText = r => {
  let c = (/charset=["']?([\w-]+)/.exec(r.type) || [])[1]; if (!c) { const m = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(new TextDecoder('latin1').decode(r.body.subarray(0, 4096))); c = m && m[1]; }
  try { return new TextDecoder(c || 'utf-8', { fatal: !c }).decode(r.body); } catch { return new TextDecoder(c ? 'utf-8' : 'windows-1252').decode(r.body); }
};

// ---- what runs in the frame, before anything of the page
const webShim = function (D) {
  const P = parent, W = window, doc = document, waiting = new Map(), flows = new Map(), native = W.fetch.bind(W), line = new MessageChannel(), L = line.port1; let n = 0; doc.currentScript.remove();
  const tell = (m, t) => L.postMessage(m, t || []), abs = u => new URL(u, doc.baseURI).href, def = (o, k, d) => { try { Object.defineProperty(o, k, { configurable: true, ...d }); } catch {} };
  const ask = (m, t) => new Promise((ok, no) => { waiting.set(++n, [ok, no]); tell({ ...m, id: n }, t); });
  const jump = h => { let id = h.slice(1); try { id = decodeURIComponent(id); } catch {} const t = !id || id === 'top' ? doc.documentElement : doc.getElementById(id) || doc.getElementsByName(id)[0]; if (t) t.scrollIntoView(); };
  // The line belongs to this document: whatever comes into the frame after it does not get it
  L.onmessage = e => {
    const m = e.data; if (m.ping) tell({ alive: true }); else if (m.id) {
      const w = waiting.get(m.id), c = flows.get(m.id); waiting.delete(m.id); if (w && m.err) w[1](new TypeError(m.err)); else if (w) { m.flow = new ReadableStream({ start: c => { flows.set(m.id, c); }, cancel: () => { flows.delete(m.id); tell({ stop: m.id }); } }); w[0](m); }
      else if (c && m.part) c.enqueue(new Uint8Array(m.part)); else if (c) { flows.delete(m.id); if (m.err) c.error(new TypeError(m.err)); else c.close(); }
    } else if (m.hash !== undefined) jump(m.hash);
  }; P.postMessage({ vesper: D.key }, '*', [line.port2]);
  const go = (u, more) => { const x = abs(u); if (/^javascript:/i.test(x)) return; tell({ go: x, ...more }); };
  const here = new URL(D.url), place = W.__place = { toString: () => here.href, assign: u => go(u), replace: u => go(u, { replace: true }), reload: () => go(D.url, { replace: true }), get href() { return here.href; }, set href(u) { go(u); }, get hash() { return here.hash; }, set hash(h) { here.hash = h; jump(here.hash || '#'); tell({ url: here.href }); } };
  for (const k of ['pathname', 'search', 'hostname', 'host', 'origin', 'protocol', 'port']) def(place, k, { get: () => here[k] });
  const click = e => {
    if (e.defaultPrevented || e.button > 1) return; const a = e.composedPath().find(x => x.tagName && /^a(rea)?$/i.test(x.tagName) && x.hasAttribute('href')); if (!a) return;
    const h = a.getAttribute('href').trim(); if (/^javascript:/i.test(h)) return; e.preventDefault();
    if (h[0] === '#') { here.hash = h; jump(h); tell({ url: here.href, push: true }); } else go(h, { tab: e.button === 1 || e.ctrlKey || e.metaKey || a.target === '_blank' });
  };
  W.addEventListener('click', click); W.addEventListener('auxclick', click);
  const submit = (f, b) => {
    const at = k => b && b.getAttribute('form' + k) || f.getAttribute(k), how = (at('method') || 'get').toLowerCase(), to = abs(at('action') || D.url), l = [...(b && b.name ? new FormData(f, b) : new FormData(f))], tab = at('target') === '_blank'; if (how === 'dialog') return;
    const plain = new URLSearchParams(l.map(([k, v]) => [k, typeof v === 'string' ? v : v.name]));
    if (how !== 'post') { const u = new URL(to); u.search = plain; go(u.href, { tab }); }
    else if (/multipart/i.test(at('enctype') || '')) { const fd = new FormData(); for (const [k, v] of l) fd.append(k, v); const r = new Response(fd), type = r.headers.get('content-type'); r.arrayBuffer().then(b => tell({ go: to, tab, post: b, type }, [b])); }
    else tell({ go: to, tab, post: String(plain), type: 'application/x-www-form-urlencoded' });
  };
  W.addEventListener('submit', e => { if (e.defaultPrevented) return; e.preventDefault(); submit(e.target, e.submitter); });
  W.addEventListener('submit', e => { const f = e.target, b = e.submitter; setTimeout(() => { if (!e.defaultPrevented) submit(f, b); }); }, true);        // the page kept it from us
  HTMLFormElement.prototype.submit = function () { submit(this); };
  W.open = u => { if (u) go(u, { tab: true }); return null; };
  for (const k of ['pushState', 'replaceState']) { const o = history[k].bind(history); history[k] = (s, t, u) => { try { o(s, ''); } catch {} if (u !== undefined && u !== null) { here.href = abs(u); tell({ url: here.href, push: k === 'pushState' }); } }; }
  // what a page without a site does not have: cookies and storage
  const jar = new Map(D.cookies.split('; ').filter(Boolean).map(c => { const i = c.indexOf('='); return [c.slice(0, i), c.slice(i + 1)]; }));
  def(doc, 'cookie', { get: () => [...jar].map(x => x.join('=')).join('; '), set: c => { c = String(c); const [p, ...more] = c.split(';'), i = p.indexOf('='), k = p.slice(0, i).trim(), x = /expires=([^;]+)/i.exec(c); if (/max-age=(0|-)/i.test(c) || x && Date.parse(x[1]) < Date.now()) jar.delete(k); else jar.set(k, p.slice(i + 1).trim()); tell({ cookie: c }); } });
  const box = (name, o) => {
    const m = new Map(Object.entries(o)), set = (k, v) => { m.set(String(k), String(v)); tell({ store: name, k: String(k), v: String(v) }); }, del = k => { m.delete(String(k)); tell({ store: name, k: String(k) }); };
    const f = { getItem: k => m.has(String(k)) ? m.get(String(k)) : null, setItem: set, removeItem: del, clear: () => { for (const k of [...m.keys()]) del(k); }, key: i => [...m.keys()][i] ?? null };
    def(W, name, { value: new Proxy(f, { get: (_, k) => k === 'length' ? m.size : k in f ? f[k] : m.get(k), set: (_, k, v) => { set(k, v); return true; }, deleteProperty: (_, k) => { del(k); return true; }, has: (_, k) => k in f || m.has(k), ownKeys: () => [...m.keys()], getOwnPropertyDescriptor: (_, k) => m.has(k) ? { value: m.get(k), enumerable: true, configurable: true, writable: true } : undefined }) });
  };
  box('localStorage', D.local); box('sessionStorage', D.session);
  // requests: those to the page's own site go through the machine, the others too if the site does not allow them here
  const viaVesper = async r => {
    const b = /^(GET|HEAD)$/.test(r.method) ? null : await r.arrayBuffer(), id = n + 1, sig = r.signal; if (sig && sig.aborted) throw sig.reason;
    const a = ask({ get: r.url, method: r.method, headers: [...r.headers], body: b, omit: r.credentials === 'omit' }, b ? [b] : []); if (!sig) return answer(await a, r.method);
    return new Promise((ok, no) => { sig.addEventListener('abort', () => { no(sig.reason); const c = flows.get(id); flows.delete(id); tell({ stop: id }); if (c) c.error(sig.reason); }, { once: true }); a.then(a => ok(answer(a, r.method)), no); });
  };
  const answer = (a, method) => { const x = new Response([204, 205, 304].includes(a.status) || method === 'HEAD' ? null : a.flow, { status: a.status < 200 ? 502 : a.status, headers: a.headers }); def(x, 'url', { value: a.url }); return x; };
  // a part of the page (a picture, a style, a script, a film), whatever the site says about reading
  const load = async (u, headers = []) => answer(await ask({ load: u, headers }));
  W.fetch = async (i, o) => { const r = new Request(typeof i === 'string' || i instanceof URL ? abs(i) : i, o); if (!/^http/.test(r.url)) return native(r); if (new URL(r.url).origin === D.origin) return viaVesper(r); const c = r.clone(); try { return await native(r); } catch { return viaVesper(c); } };
  W.XMLHttpRequest = class XMLHttpRequest extends EventTarget {
    constructor() { super(); Object.assign(this, { readyState: 0, status: 0, statusText: '', response: '', responseType: '', responseURL: '', timeout: 0, withCredentials: false, upload: new EventTarget(), _h: new Headers() }); }
    open(m, u) { this._m = m; this._u = abs(u); this._r = null; this._to(1); }
    setRequestHeader(k, v) { this._h.append(k, v); } overrideMimeType() {} getResponseHeader(k) { return this._r ? this._r.headers.get(k) : null; } getAllResponseHeaders() { return this._r ? [...this._r.headers].map(x => x.join(': ') + '\r\n').join('') : ''; }
    abort() { if (this.readyState > 0 && this.readyState < 4) { this._gone = true; this._say('abort'); this._say('loadend'); } this.readyState = 0; }
    _say(t, n = 0) { const e = new ProgressEvent(t, { lengthComputable: n > 0, loaded: n, total: n }); this.dispatchEvent(e); const f = this['on' + t]; if (typeof f === 'function') f.call(this, e); } _to(n) { this.readyState = n; this._say('readystatechange'); }
    get responseText() { return typeof this.response === 'string' ? this.response : ''; } get responseXML() { try { return new DOMParser().parseFromString(this.responseText, 'text/xml'); } catch { return null; } }
    async send(b) {
      this._gone = false; const late = this.timeout && setTimeout(() => { if (this.readyState < 4) { this._gone = true; this.readyState = 4; this._say('timeout'); this._say('loadend'); } }, this.timeout); this._say('loadstart');
      try {
        const r = await W.fetch(this._u, { method: this._m, headers: this._h, body: /^(get|head)$/i.test(this._m) ? undefined : b, credentials: this.withCredentials ? 'include' : 'same-origin' }); if (this._gone) return;
        this._r = r; this.status = r.status; this.statusText = r.statusText; this.responseURL = r.url; this._to(2); const t = this.responseType, d = t === 'arraybuffer' ? await r.arrayBuffer() : t === 'blob' ? await r.blob() : await r.text(); if (this._gone) return;
        if (t === 'json') try { this.response = JSON.parse(d); } catch { this.response = null; } else if (t === 'document') this.response = new DOMParser().parseFromString(d, 'text/html'); else this.response = d; const n = d.length || d.byteLength || d.size || 0; this._to(3); this._say('progress', n); this._to(4); this._say('load', n);
      } catch { if (this._gone) return; this.status = 0; this._to(4); this._say('error'); } finally { clearTimeout(late); } this._say('loadend');
    }
  };
  ['UNSENT', 'OPENED', 'HEADERS_RECEIVED', 'LOADING', 'DONE'].forEach((k, i) => { W.XMLHttpRequest[k] = W.XMLHttpRequest.prototype[k] = i; });
  // connections that stay: to the page's own site through the machine, which has its cookies
  const say = (o, e) => { o.dispatchEvent(e); const f = o['on' + e.type]; if (typeof f === 'function') f.call(o, e); }, Sock = W.WebSocket, Events = W.EventSource;
  W.WebSocket = class WebSocket extends EventTarget {
    constructor(u, p = []) {
      let x; try { x = new URL(u, doc.baseURI); if (/^http/.test(x.protocol)) x.protocol = x.protocol.replace('http', 'ws'); } catch {} if (!x || !/^wss?:$/.test(x.protocol)) throw new DOMException(`The URL '${u}' is invalid.`, 'SyntaxError');
      if (x.protocol === 'wss:' && !x.port && x.host !== here.host) return new Sock(x.href, p);
      super(); Object.assign(this, { url: x.href, readyState: 0, protocol: '', extensions: '', binaryType: 'blob', bufferedAmount: 0, onopen: null, onmessage: null, onerror: null, onclose: null, _n: n + 1, _last: Promise.resolve() });
      ask({ sock: x.href, protocols: [].concat(p).map(String) }).then(m => this._run(m)).catch(() => this._over(1006, '', true));
    }
    async _run(m) {
      this.protocol = m.protocol; this.readyState = 1; say(this, new Event('open')); let got = [];
      for (const r = m.flow.getReader(); ;) {
        const { value: v, done } = await r.read(); if (done) return this._over(1006, ''); if (v[0] === 99) { if (this.readyState < 2) this._put('c', v.slice(1)); setTimeout(() => tell({ stop: this._n }), 1000); return this._over(v.length > 2 ? v[1] << 8 | v[2] : 1005, new TextDecoder().decode(v.subarray(3))); }
        got.push(v.subarray(1)); if (v[0] < 97) continue; const b = new Blob(got), t = v[0] === 116; got = []; say(this, new MessageEvent('message', { origin: new URL(this.url).origin, data: t ? await b.text() : this.binaryType === 'arraybuffer' ? await b.arrayBuffer() : b }));
      }
    }
    _put(kind, b) { this._last = this._last.then(async () => { b = b instanceof Blob ? await b.arrayBuffer() : b.slice(0); if (ArrayBuffer.isView(b)) b = b.buffer; tell({ to: this._n, kind, data: b }, [b]); }); }
    _over(code, reason, bad) { if (this.readyState === 3) return; this.readyState = 3; if (bad) say(this, new Event('error')); say(this, new CloseEvent('close', { code, reason, wasClean: code !== 1006 })); }
    send(d) { if (!this.readyState) throw new DOMException('Still in CONNECTING state.', 'InvalidStateError'); if (this.readyState > 1) return; if (d instanceof Blob || d instanceof ArrayBuffer) this._put('b', d); else if (ArrayBuffer.isView(d)) this._put('b', d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength)); else this._put('t', new TextEncoder().encode(String(d))); }
    close(code, why = '') { if (this.readyState > 1) return; if (!this.readyState) { tell({ stop: this._n }); this._over(1006, '', true); return; } this.readyState = 2; this._put('c', code ? new Uint8Array([code >> 8, code & 255, ...new TextEncoder().encode(why)]) : new Uint8Array(0)); setTimeout(() => { if (this.readyState < 3) { tell({ stop: this._n }); this._over(1006, ''); } }, 3000); }
  };
  W.EventSource = class EventSource extends EventTarget {
    constructor(u, o) { const x = abs(u); if (new URL(x).origin !== D.origin) return new Events(x, o); super(); Object.assign(this, { url: x, readyState: 0, withCredentials: false, onopen: null, onmessage: null, onerror: null, _stop: new AbortController() }); this._go(); }
    close() { this.readyState = 2; this._stop.abort(); }
    async _go() {
      for (let pause = 3000, last = ''; this.readyState < 2; await new Promise(r => setTimeout(r, pause))) {
        try {
          const r = await W.fetch(this.url, { headers: { accept: 'text/event-stream', ...(last ? { 'last-event-id': last } : {}) }, signal: this._stop.signal }); if (r.status !== 200 || !/event-stream/.test(r.headers.get('content-type'))) { this.readyState = 2; say(this, new Event('error')); return; }
          this.readyState = 1; say(this, new Event('open')); let s = '', data = [], type = ''; const d = new TextDecoder();
          for (const rd = r.body.getReader(); ;) {
            const { value, done } = await rd.read(); if (done) break; s += d.decode(value, { stream: true }); const l = s.split(/\r\n|\n|\r(?!$)/); s = l.pop();
            for (const x of l) if (!x) { if (data.length) say(this, new MessageEvent(type || 'message', { data: data.join('\n'), lastEventId: last, origin: D.origin })); data = []; type = ''; } else { const m = /^([^:]*):? ?([^]*)$/.exec(x); if (m[1] === 'data') data.push(m[2]); else if (m[1] === 'event') type = m[2]; else if (m[1] === 'id') last = m[2]; else if (m[1] === 'retry' && +m[2]) pause = +m[2]; }
          }
        } catch {} if (this.readyState < 2) { this.readyState = 0; say(this, new Event('error')); }
      }
    }
  }; ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach((k, i) => { W.WebSocket[k] = W.WebSocket.prototype[k] = i; if (i !== 2) W.EventSource[k] = W.EventSource.prototype[k] = Math.min(i, 2); });
  navigator.sendBeacon = (u, body) => { W.fetch(u, { method: 'POST', body, mode: 'no-cors' }).catch(() => {}); return true; };
  // What only pages with a site have.  A page that looks before it uses it finds nothing; the rest gets what it can do without a site
  try { delete Navigator.prototype.serviceWorker; } catch {} for (const k of ['caches', 'SharedWorker', 'cookieStore']) try { delete W[k]; } catch {}
  const no = () => { const r = Object.assign(new EventTarget(), { readyState: 'pending', result: undefined, error: null, source: null, transaction: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null }); setTimeout(() => { r.readyState = 'done'; r.error = new DOMException('This window stores no databases.', 'InvalidStateError'); say(r, new Event('error', { bubbles: true, cancelable: true })); }); return r; };
  def(W, 'indexedDB', { value: { open: no, deleteDatabase: no, databases: async () => [], cmp: (a, b) => a < b ? -1 : +(a > b) } }); def(doc, 'domain', { get: () => here.hostname, set() {} });
  try { new BroadcastChannel('vesper').close(); } catch { W.BroadcastChannel = class BroadcastChannel extends EventTarget { constructor(k) { super(); this.name = String(k); } postMessage() {} close() {} }; }
  const turns = new Map(); def(navigator, 'locks', { value: { query: async () => ({ held: [], pending: [] }), request(k, o, f) { f ||= o; const r = (turns.get(k) || Promise.resolve()).then(() => f({ name: k, mode: o.mode || 'exclusive' })); turns.set(k, r.catch(() => {})); return r; } } });
  const post = W.postMessage.bind(W), from = Object.getOwnPropertyDescriptor(MessageEvent.prototype, 'origin'); W.postMessage = (m, o, t) => o && typeof o === 'object' && !Array.isArray(o) ? post(m, { ...o, targetOrigin: '*' }) : post(m, '*', t || []); def(MessageEvent.prototype, 'origin', { get() { const o = from.get.call(this); return this.source === W && o === 'null' ? D.origin : o; } });
  // a worker of the page's site: it starts at once, waits for its script, and gets what was said to it until then
  const workerShim = function (at) {
    const S = self, early = [], load = S.importScripts.bind(S), get = S.fetch.bind(S), abs = u => new URL(u, at).href; S.__place = new URL(at); S.__vesper = { import: (base, name) => import(new URL(name, base).href), meta: url => ({ url }) }; S.importScripts = (...l) => load(...l.map(abs)); S.fetch = (i, o) => get(typeof i === 'string' || i instanceof URL ? abs(i) : i, o);
    const wait = async e => { e.stopImmediatePropagation(); if (!e.data || !e.data.vesperScript) { early.push(e); return; } S.removeEventListener('message', wait); if (e.data.module) await import(e.data.vesperScript); else load(e.data.vesperScript); for (const m of early) S.dispatchEvent(new MessageEvent('message', { data: m.data, ports: [...m.ports] })); }; S.addEventListener('message', wait);
  };
  // the parts that its script names go along: the page's site may need its cookies for them
  const withParts = async (t, at, deep = 0) => {
    for (const [all, x] of deep < 5 ? t.matchAll(/\bimportScripts\s*\(((?:\s*(?:"[^"\n]+"|'[^'\n]+')\s*,?)+)\)/g) : []) try { const l = await Promise.all([...x.matchAll(/["']([^"']+)["']/g)].map(async m => { const r = await text(new URL(m[1], at).href); return quote(blob(await withParts(r.text, r.url, deep + 1), 'text/javascript')); })); t = t.replace(all, () => `importScripts(${l})`); } catch {}
    return placed(t, quote(at));
  };
  if (W.Worker) W.Worker = class Worker extends W.Worker {
    constructor(u, o = {}) {
      const x = abs(u); if (!/^http/.test(x)) { super(x, o); return; } if (new URL(x).origin !== D.origin) throw new DOMException(`Script at '${x}' cannot be accessed from origin '${D.origin}'.`, 'SecurityError');
      super(blob(`(${workerShim})(${quote(x)})`, 'text/javascript'), { name: o.name || '' }); const module = o.type === 'module';
      (module ? mods.ready(mods.source(x)) : text(x).then(async r => blob(await withParts(r.text, r.url), 'text/javascript'))).then(vesperScript => super.postMessage({ vesperScript, module }), () => failed(this));
    }
  };
  // what could not be loaded from here: through the machine.  The page hears of an error only if that fails, too
  const quote = JSON.stringify, { placed } = scriptParts(), blob = (b, type) => URL.createObjectURL(new Blob([b], { type })), failed = t => { t.dispatchEvent(new Event('error')); };
  W.addEventListener('error', async e => {
    let t = e.target, tag = t && t.tagName; if (!e.isTrusted) return;
    if (tag === 'SOURCE' && /^(VIDEO|AUDIO)$/.test((t.parentNode || t).tagName)) { t = t.parentNode; if (t.vesperTried) return; e.stopImmediatePropagation(); clearTimeout(t.vesperLate); t.vesperLate = setTimeout(() => { if (t.networkState === 3) film(t, [...t.querySelectorAll('source')].filter(s => !s.type || t.canPlayType(s.type)).map(s => s.src)); }, 50); return; }
    if (!/^(IMG|SCRIPT|LINK|INPUT|VIDEO|AUDIO)$/.test(tag || '') || tag === 'LINK' && !/stylesheet/i.test(t.rel)) return; const at = tag === 'LINK' ? t.href : t.currentSrc || t.src, u = at && abs(at); if (!/^http/.test(u || '') || t.vesperTried === u) return; t.vesperTried = u; e.stopImmediatePropagation();
    if (/^(VIDEO|AUDIO)$/.test(tag)) { film(t, [u]); return; }
    try {
      const a = answer(await ask({ load: u, css: tag === 'LINK' })), type = (a.headers.get('content-type') || '').split(';')[0]; if (!a.ok) throw new TypeError();
      if (tag === 'SCRIPT') { const s = doc.createElement('script'); s.src = blob(t.integrity ? await a.arrayBuffer() : placed(await a.text(), quote(u)), 'text/javascript'); s.dataset.vesperSrc = u; if (t.integrity) s.integrity = t.integrity; s.onload = () => t.dispatchEvent(new Event('load')); s.onerror = () => failed(t); t.after(s); }
      else if (tag === 'LINK') { t.vesperTried = t.href = blob(await a.arrayBuffer(), 'text/css'); }
      else { const at = blob(await a.arrayBuffer(), type); t.removeAttribute('srcset'); if (t.parentNode && t.parentNode.tagName === 'PICTURE') for (const s of t.parentNode.querySelectorAll('source')) s.remove(); t.src = at; }
    } catch { failed(t); }
  }, true);
  // ---- films and sound: in pieces if the site gives those and the browser takes them, otherwise as a whole
  const films = new WeakMap(), play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () { return play.call(this).catch(async e => { await new Promise(r => setTimeout(r, 80)); const f = films.get(this); if (e.name !== 'NotSupportedError' || !f || !await f) throw e; return play.call(this); }); };
  const film = (el, list) => { el.vesperTried = el.currentSrc || el.src || 'its sources'; const f = (async () => { for (const u of list) try { await oneFilm(el, u); return true; } catch {} return false; })(); films.set(el, f); f.then(ok => { if (!ok) { el.vesperTried ||= true; failed(el); } }); };
  const oneFilm = async (el, u) => {
    const PART = 1 << 19, of = r => +(/\/(\d+)$/.exec(r.headers.get('content-range') || '') || [])[1], part = async (a, b) => { const r = await load(u, [['range', `bytes=${a}-${b - 1}`]]); if (r.status !== 206) throw new Error('no parts'); return r; };
    let r = await load(u, [['range', `bytes=0-${PART - 1}`]]); if (!r.ok) throw new Error('not found'); const type = (r.headers.get('content-type') || '').split(';')[0], given = r.status === 206 ? of(r) : +r.headers.get('content-length'); let file;
    if (r.status === 206 && given > PART) { const first = new Uint8Array(await r.arrayBuffer()); file = { size: given, read: async (a, b) => b <= first.length ? first.subarray(a, b) : new Uint8Array(await (await part(a, b)).arrayBuffer()) }; r = null; }
    else if (r.status === 200 && given > PART && given < 2e9) {                    // a server without parts: it comes once, from the beginning, and is kept
      const got = [], rd = r.body.getReader(); let n = 0, end = false, more = []; const now = () => { for (const f of more.splice(0)) f(); };
      (async () => { for (; ;) { const { value, done } = await rd.read(); if (done) break; got.push([n, value]); n += value.length; now(); } })().catch(() => {}).finally(() => { end = true; now(); });
      const upTo = async b => { while (n < b && !end) await new Promise(f => more.push(f)); if (n < b) throw new Error('it ended early'); }; file = { size: given, whole: async () => { await upTo(given); return got.map(x => x[1]); }, read: async (a, b) => { await upTo(b); const o = new Uint8Array(b - a); let lo = 0, hi = got.length - 1; while (lo < hi) { const m = lo + hi + 1 >> 1; if (got[m][0] <= a) lo = m; else hi = m - 1; } for (; lo < got.length && got[lo][0] < b; lo++) { const [p, x] = got[lo], s = Math.max(0, a - p); o.set(x.subarray(s, Math.min(x.length, b - p)), Math.max(0, p - a)); } return o; } };
    }
    if (file) try { await feedMedia(el, file); return; } catch (e) { console.debug('Not in pieces: ' + e.message); }
    const all = file && file.whole ? await file.whole() : [await (r || await load(u)).arrayBuffer()]; await new Promise((ok, no) => { el.addEventListener('loadedmetadata', ok, { once: true }); el.addEventListener('error', () => no(new Error('unknown format')), { once: true }); el.src = URL.createObjectURL(new Blob(all, { type })); });
  };
  // ---- modules: "vesper-module" is what webPage() makes of them, and here of those that scripts make.  They run in their order when the page is
  // there; until then the page is not told that it is.
  const closed = new Set(/\.invalid(:|$)/.test(here.host) ? [here.origin] : []), text = async u => {
    const o = new URL(u).origin; let r = null; if (!closed.has(o)) try { r = await native(u, { credentials: 'omit' }); if (!r.ok) r = null; } catch { closed.add(o); }
    r ||= await viaVesper(new Request(u)); if (!r.ok || /html/i.test(r.headers.get('content-type') || '')) throw new TypeError('Failed to fetch the module ' + u); return { text: await r.text(), url: r.url || u };
  };
  const mods = webModules(text); W.__vesper = { import: mods.import, meta: mods.meta }; const MOD = 'vesper-module', known = new Map(), type = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'type');
  def(HTMLScriptElement.prototype, 'type', { get() { const t = type.get.call(this); return t === MOD ? 'module' : t; }, set(v) { type.set.call(this, /^module$/i.test(v) ? MOD : v); } });
  HTMLScriptElement.prototype.setAttribute = function (k, v) { return Element.prototype.setAttribute.call(this, k, /^type$/i.test(k) && /^module$/i.test(v) ? MOD : v); };
  const src = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'src'); def(HTMLScriptElement.prototype, 'src', { get() { return this.dataset.vesperSrc || src.get.call(this); }, set(v) { delete this.dataset.vesperSrc; src.set.call(this, v); } });
  const begin = e => { let p = known.get(e); if (!p) { const src = e.getAttribute('src'); known.set(e, p = mods.ready(src !== null ? mods.source(abs(src)) : mods.inline(e.textContent, doc.baseURI))); p.catch(() => {}); } return p; };
  const run = async e => { if (e.vesperRan) return; e.vesperRan = true; let at; try { at = await begin(e); } catch (x) { console.error(x); failed(e); return; } try { await import(at); } catch (x) { reportError(x); } if (e.hasAttribute('src')) e.dispatchEvent(new Event('load')); };
  let here_ = false, wait = D.modules, loaded = false; const state = Object.getOwnPropertyDescriptor(Document.prototype, 'readyState'), PARTS = `script[type=${MOD}],link[rel=vesper-preload][href]`; if (wait) def(doc, 'readyState', { get: () => wait ? here_ ? 'interactive' : 'loading' : state.get.call(doc) });
  const scripts = () => doc.querySelectorAll(`script[type=${MOD}]`), seen = () => { if (!D.scripts) return; for (const e of doc.querySelectorAll('link[rel=vesper-preload][href]')) { e.rel = 'vesper-preloaded'; mods.source(abs(e.getAttribute('href'))).catch(() => {}); } for (const e of scripts()) if (here_ && !wait || e.hasAttribute('async') && (e.hasAttribute('src') || e.nextSibling)) run(e); else if (e.hasAttribute('src') || e.nextSibling) begin(e); };
  if (D.scripts) new MutationObserver(l => { if (l.some(x => [...x.addedNodes].some(e => e.nodeType === 1 && (e.matches(PARTS) || e.firstElementChild && e.querySelector(PARTS))))) seen(); }).observe(doc, { childList: true, subtree: true });
  const hold = async e => {
    if (!wait || !e.isTrusted) return; e.stopImmediatePropagation(); if (e.type === 'load') { loaded = true; return; } here_ = true; title(); const l = [...scripts()]; for (const e of l) begin(e);
    for (const e of l) await Promise.race([run(e), new Promise(r => setTimeout(r, 15000))]); wait = false; seen(); doc.dispatchEvent(new Event('DOMContentLoaded', { bubbles: true })); if (loaded) { doc.dispatchEvent(new Event('readystatechange')); W.dispatchEvent(new Event('load')); }
  };
  if (D.scripts) { W.addEventListener('DOMContentLoaded', hold, true); W.addEventListener('load', e => { if (e.target === doc) hold(e); }, true); }
  let said; const title = () => { if (doc.title !== said) tell({ title: said = doc.title }); };
  doc.addEventListener('DOMContentLoaded', () => { here_ = true; seen(); title(); new MutationObserver(title).observe(doc.head, { childList: true, subtree: true, characterData: true }); if (here.hash) jump(here.hash); if (D.y) scrollTo(0, D.y); tell({ shown: true }); });
  W.addEventListener('load', () => { if (D.y) scrollTo(0, D.y); tell({ done: true }); });
  let t = 0; W.addEventListener('scroll', () => { t ||= setTimeout(() => { t = 0; tell({ y: Math.round(scrollY) }); }, 300); }, { passive: true });
  W.addEventListener('pointerdown', () => tell({ focus: true }), true);
};

// ---- the page as the frame gets it.  What looks through a page here runs in Vesper's own thread, so it has to take a time in proportion to
// the page's length, whatever is in it: f(tag, name) gets each of these tags, or f(tag, code) each script, once, and says what is to stand there.
const webTags = (text, f) => { const end = text.lastIndexOf('>') + 1; return text.slice(0, end).replace(/<(meta|script|link|img|base)\b[^>]*>/gi, f) + text.slice(end); };
const webScripts = (text, f) => {
  const from = /<script\b/gi, to = /<\/script/gi; let r = '', at = 0;
  for (let m; m = from.exec(text);) { const a = text.indexOf('>', m.index) + 1; to.lastIndex = a; const e = a && to.exec(text); if (!e) break; r += text.slice(at, m.index) + f(text.slice(m.index, a), text.slice(a, e.index)); at = from.lastIndex = e.index; } return r + text.slice(at);
};
const webPage = (text, D, scripts) => {
  let own; webTags(text, (t, name) => { if (!own && /^base$/i.test(name)) own = /\bhref\s*=\s*["']?([^"'\s>]+)/i.exec(t); return ''; }); let base = D.url; if (own) try { base = away(new URL(own[1].replace(/&amp;/g, '&'), D.url)); } catch {}
  D.scripts = !!scripts; D.modules = false; const { placed } = scriptParts(), data = /(?<![\w-])type\s*=\s*["']?(?!text\/javascript|application\/javascript|module\b|["'\s>])/i;
  text = webTags(text, (t, name) => {
    if (/^meta$/i.test(name)) return /http-equiv\s*=\s*["']?(content-security-policy|refresh)/i.test(t) ? '' : t;
    if (!/^base$/i.test(name) && !/\bintegrity\s*=|type\s*=\s*["']?module|preload/i.test(t)) t = t.replace(/\scrossorigin(\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/i, ''); return /^link$/i.test(name) ? t.replace(/(\brel\s*=\s*["']?)modulepreload\b/i, '$1vesper-preload') : t;
  });
  text = webScripts(text, (tag, code) => /(?<![\w-])type\s*=\s*["']?module\b/i.test(tag) ? (D.modules = D.scripts, tag.replace(/(?<![\w-])type\s*=\s*["']?module["']?/i, 'type="vesper-module"') + code) : tag + (data.test(tag) || /\bsrc\s*=/i.test(tag) ? code : placed(code, 'document.baseURI')));
  // Before everything of the page, whose own beginning may be meant to deceive.  Only https of the usual port is loaded by the frame itself: nothing of this computer, its network, the relay
  const policy = `default-src https://* data: blob: 'unsafe-inline' 'unsafe-eval'; connect-src https://* wss://* data: blob:; form-action 'none'; webrtc 'block'${scripts ? '' : `; script-src 'nonce-${D.key}'`}`, kind = /<!doctype[^>]*>/i.exec(text.slice(0, 4000));
  return (kind ? kind[0] : '') + `<meta http-equiv="Content-Security-Policy" content="${policy}"><base href="${html(base)}"><script nonce="${D.key}">{const mediaParts=${mediaParts},feedMedia=${feedMedia},scriptParts=${scriptParts},webModules=${webModules};(${webShim})(${JSON.stringify(D).replace(/</g, '\\u003c')})}</script>` + text;
};
const webRefresh = text => { let m; webTags(text, (t, name) => { if (!m && /^meta$/i.test(name) && /http-equiv\s*=\s*["']?refresh/i.test(t)) m = t; return ''; }); const c = m && /content\s*=\s*("([^"]*)"|'([^']*)')/i.exec(m), x = c && /^\s*([\d.]+)\s*[;,]\s*(?:url\s*=\s*)?['"]?([^'"]+)/i.exec(c[2] || c[3] || ''); return x ? [+x[1], x[2].replace(/&amp;/g, '&').trim()] : null; };
// The text of a style, with its addresses written out.  load(url) -> { type, body, url }: what the frame does not load by itself goes along
async function webCss(text, at, load, depth = 0) {
  const RE = /(@import\s+)?url\(\s*(?:"([^"\n]*)"|'([^'\n]*)'|([^\s"'()]+))\s*\)|(@import\s+)(?:"([^"\n]+)"|'([^'\n]+)')/gi, name = m => m[2] ?? m[3] ?? m[4] ?? m[6] ?? m[7] ?? '', full = x => { try { return /^(data|blob):|^#/i.test(x.trim()) ? null : new URL(x.trim(), at); } catch { return null; } }, got = new Map();
  await Promise.all([...text.matchAll(RE)].map(m => [full(name(m)), m[1] || m[5]]).filter(([u]) => u && /^http/.test(u.protocol) && !direct(u)).map(async ([u, style]) => {
    const k = u.href; if (got.has(k) || got.size > 80) return; got.set(k, k); try { const r = await load(k); if (style || /^text\/css/.test(r.type)) { if (depth < 4) got.set(k, 'data:text/css;charset=utf-8;base64,' + base64(enc.encode(await webCss(webText(r), r.url, load, depth + 1)))); } else if (r.body.length < 3e6) got.set(k, `data:${/^[\w/+.-]+/.exec(r.type) || ''};base64,${base64(r.body)}${u.hash}`); } catch {}
  }));
  return text.replace(RE, (...m) => { const u = full(name(m)); return !u ? m[0] : `${m[1] || m[5] || ''}url("${got.get(u.href) || u.href}")`; });
}
// A page whose scripts and styles the frame does not load by itself: they go along, so that they come in their order
async function webWhole(text, at, load) {
  const doc = new DOMParser().parseFromString(text, 'text/html'), { placed } = scriptParts(), l = [], own = doc.querySelector('base[href]'); let base = at; if (own) try { base = new URL(own.getAttribute('href'), at).href; } catch {}
  const late = p => Promise.race([p, wait(12000)]).catch(() => {}), as = (type, t) => `data:text/${type};charset=utf-8;base64,${base64(enc.encode(t))}`, of = (e, k) => { try { const u = new URL(e.getAttribute(k), base); return /^http/.test(u.protocol) && !direct(u) ? u.href : ''; } catch { return ''; } };
  for (const e of doc.querySelectorAll('script[src]:not([nomodule], [integrity])')) { const u = of(e, 'src'); if (u && /^$|javascript|ecmascript/i.test(e.type)) l.push(late(load(u).then(r => { e.dataset.vesperSrc = away(u); e.setAttribute('src', as('javascript', placed(webText(r), JSON.stringify(away(r.url))))); }))); }
  for (const e of doc.querySelectorAll('link[rel~=stylesheet i][href]:not([integrity])')) { const u = of(e, 'href'); if (u) l.push(late(load(u).then(async r => { e.setAttribute('href', as('css', await webCss(webText(r), r.url, load))); }))); }
  for (const e of doc.querySelectorAll('style')) if (/url\(|@import/i.test(e.textContent)) l.push(late(webCss(e.textContent, base, load).then(t => { e.textContent = t; }))); for (const e of doc.querySelectorAll('[style*="url("]')) l.push(late(webCss(e.getAttribute('style'), base, load).then(t => e.setAttribute('style', t))));
  await Promise.all(l); return (doc.doctype ? new XMLSerializer().serializeToString(doc.doctype) : '') + doc.documentElement.outerHTML;
}

// ---- the window
const webStores = new Map(), webWins = new Set(); let webMarks;
try { webMarks = JSON.parse(localStorage.getItem('vesper-marks')); } catch {} webMarks ||= [['Wikipedia', 'https://www.wikipedia.org/'], ['DuckDuckGo', 'https://html.duckduckgo.com/html/'], ['Hacker News', 'https://news.ycombinator.com/'], ['OpenStreetMap wiki', 'https://wiki.openstreetmap.org/']];
class WebTab {
  constructor(win) { this.win = win; this.page = this.next = null; this.hist = []; this.h = -1; this.title = 'New tab'; this.view = el('div', { class: 'webview' }); this.tab = el('div', { class: 'webtab', role: 'tab', onclick: () => win.show(this), onauxclick: e => { if (e.button === 1) win.drop(this); } }, this.name = el('span', {}, this.title), el('button', { class: 'fb', title: 'Close tab', 'aria-label': 'Close tab', html: icon('x'), onclick: e => { e.stopPropagation(); win.drop(this); } })); this.start(); }
  get url() { return this.hist[this.h] ? this.hist[this.h].url : ''; }
  setTitle(t) { this.title = t || (this.url && new URL(this.url).host) || 'New tab'; this.name.textContent = this.title; if (this.hist[this.h]) this.hist[this.h].title = this.title; this.win.tell(); }
  busy(on, what = '') { this.loading = on; this.what = what; this.tab.classList.toggle('busy', on); this.win.tell(); }
  stop() { if (this.id) this.end(this.id); this.id = null; this.forget(this.next); this.next = null; this.run = null; clearTimeout(this.timer); this.busy(false); }
  end(id) { fs.send('0', 'webstop', id); }
  forget(P) { if (P) { P.gone = true; for (const id of P.asked.values()) if (id) this.end(id); P.asked.clear(); } }
  leave() { const P = this.page; this.page = null; this.forget(P); if (P && P.port) P.port.close(); }          // the page is gone, and what it asked for with it
  // P: what holds for this page as long as it is there, whatever the tab does next: { url, origin, inner: does it come from this machine or a private network?, entry, asked }
  static page(url, inner, entry) { return { url, origin: new URL(url).origin, inner, entry, asked: new Map(), key: crypto.getRandomValues(new Uint32Array(4)).join('') }; }
  frame(text, P, y, scripts = cfg.webjs) {
    this.leave(); this.page = P; this.next = null; if (this.run) this.run.there = true; const s = webStores.get(P.origin) || webStores.set(P.origin, { localStorage: {}, sessionStorage: {} }).get(P.origin), D = { key: P.key, url: away(P.url), origin: new URL(away(P.url)).origin, cookies: this.cookies || '', local: s.localStorage, session: s.sessionStorage, y: y || 0 };
    const f = el('iframe', { title: 'Page', sandbox: 'allow-scripts allow-forms', allow: 'fullscreen; autoplay; picture-in-picture', referrerPolicy: 'no-referrer' }), at = URL.createObjectURL(new Blob([webPage(text, D, scripts)], { type: 'text/html;charset=utf-8' })); let n = 0; f.src = at;
    f.addEventListener('load', () => {
      setTimeout(() => URL.revokeObjectURL(at), 1000); if (this.f !== f) return; this.busy(false, this.what); if (++n < 2 || this.page !== P || !P.port) return;
      P.alive = false; P.port.postMessage({ ping: 1 }); setTimeout(() => { if (this.page !== P || P.alive) return; this.leave(); this.setTitle('Another page'); this.win.typed(this, ''); this.busy(false, 'The page went on by itself, past the machine. What is here now comes from your own browser, and Vesper does not know its address.'); }, 1200);
    }); this.f = f; this.view.replaceChildren(f);
  }
  message(title, text, buttons = []) { this.leave(); this.f = null; this.view.replaceChildren(el('div', { class: 'webmsg' }, el('h2', {}, title), [].concat(text).map(t => el('p', {}, t)), el('div', { class: 'btns' }, buttons.map(([n, f], i) => el('button', { class: 'btn' + (i ? '' : ' main'), onclick: f }, n))))); }
  start() {
    this.leave(); this.f = null; const ports = el('div', { class: 'webtiles' }), t = (n, u) => el('button', { class: 'webtile', title: u, onclick: () => this.go(u) }, el('b', {}, n), el('small', {}, u.replace(/^https?:\/\/(www\.)?|\/$/g, '')));
    this.view.replaceChildren(el('div', { class: 'webstart' }, cfg.wisp || cfg.relay ? null : el('p', { class: 'relay' }, 'Without a relay, only sites that let every page read them can be reached. ', el('button', { class: 'btn', onclick: () => openSettings('net') }, 'Set up a relay')), el('h3', {}, 'Bookmarks'), el('div', { class: 'webtiles' }, webMarks.map(([n, u]) => t(n, u))), ports));
    fs.sh("ss -Hltn | awk '{print $4}' | grep -o '[0-9]*$' | sort -nu").then(l => { l = l.trim().split('\n').filter(p => p && p !== '0'); if (l.length) ports.before(el('h3', {}, 'Servers in this machine')); ports.append(...l.map(p => t(`Port ${p}`, `http://localhost:${p}/`))); }).catch(() => {});
  }
  async go(where, { old, post, type, replace, patient, outside, by } = {}) {
    const url = addressOf(where), from = this.url; if (!/^https?:/i.test(url)) { toast(['This takes a program of your computer: ', el('a', { href: url, target: '_blank', rel: 'noopener' }, url)]); return; }
    if (!old && !post && this.page && this.page.port && this.page.entry === this.hist[this.h] && url.includes('#') && url.split('#')[0] === from.split('#')[0]) { this.hist.splice(++this.h, 1e9, { ...this.hist[this.h - 1], url }); this.page.entry = this.hist[this.h]; this.page.url = url; this.page.port.postMessage({ hash: new URL(url).hash }); this.win.tell(); return; }
    if (old && this.hist[this.h]) outside ||= this.hist[this.h].outside; this.stop(); const run = this.run = { own: !by, at: Date.now() }; this.busy(true, 'Waiting for ' + new URL(url).host); this.win.typed(this, url);
    if (!old && this.hist[this.h]) this.hist[this.h].text = this.hist[this.h].text && this.hist.length < 30 ? this.hist[this.h].text : null;
    try {
      let r, text; const e = old && this.hist[this.h];
      if (e && e.text) { text = e.text; r = { status: 200, url: e.url, type: 'text/html', get: () => '' }; this.cookies = dec.decode((await fs.call('cookies', url)).data); }
      else for (const end = Date.now() + (patient ? 9000 : 3000); !r;) try { r = await this.fetch(url, { by, post, dir: DOWNLOADS, outside, headers: [['accept', 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8'], ['upgrade-insecure-requests', '1'], ...(type ? [['content-type', type]] : []), ...(/^http/.test(by || from) && new URL(by || from).origin === new URL(url).origin ? [['referer', (by || from).split('#')[0]]] : []), ...(by && post !== undefined ? [['origin', new URL(by).origin]] : [])], id: id => { this.id = id; }, onprogress: (n, all, name) => { if (this.run === run) this.busy(true, `${name}: ${mb(n)}${all > 0 ? ' of ' + mb(all) : ''}`); } }); } catch (x) { if (this.run !== run) return; if (!LOCAL.test(new URL(url).hostname) || !/connect/i.test(x.message) || Date.now() > end) throw x; await wait(400); }
      if (this.run !== run) return; this.id = null;
      if (r.file) { run.there = true; this.busy(false, ''); const f = r.file; toast([`${baseOf(f)} is in Downloads. `, el('button', { class: 'btn', onclick: () => openFiles(dirOf(f)) }, 'Show')]); this.win.typed(this, from); if (!from) this.start(); return; }
      const at = r.url + (url.includes('#') && !r.url.includes('#') ? '#' + url.split('#')[1] : ''); if (r.status === 502 && r.get('via') === 'Vesper') throw new Error('no relay'); this.leave();
      if (!old) { if (replace && this.h >= 0) this.h--; this.hist.splice(++this.h, 1e9, { url: at, title: '', outside }); } else this.hist[this.h].url = at;
      const entry = this.hist[this.h], t = r.type || 'text/html'; if (!(e && e.text)) entry.inner = r.inside || inside(new URL(at)); const P = this.next = WebTab.page(at, !!entry.inner, entry);
      if (!text) { const l = (await fs.call('cookies', at)).data; if (this.run !== run) return; this.cookies = dec.decode(l); }
      if (/^(text\/html|application\/xhtml)/.test(t)) {
        text ||= webText(r); const again = webRefresh(text); if (!direct(new URL(at)) && !entry.text) { entry.source = text; text = await webWhole(text, at, u => this.whole(u, P)); if (this.run !== run) return; }
        if (r.status < 300 && text.length < 3e6 && !post) entry.text = text; this.frame(text, P, entry.y); if (again && again[0] < 60) this.timer = setTimeout(() => { const u = new URL(again[1], at); if (near(u) <= near(new URL(at))) this.go(u.href, { replace: true, by: at, outside: !P.inner }); }, again[0] * 1000);
      } else if (r.media) this.frame(`<title>${html(baseOf(new URL(at).pathname))}</title><body style="margin:0;background:#222;display:grid;place-items:center;min-height:100vh"><${/^audio/.test(t) ? 'audio' : 'video'} controls autoplay style="max-width:100%;max-height:100vh" src="${html(away(at))}"></${/^audio/.test(t) ? 'audio' : 'video'}>`, P);
      else if (/^image\//.test(t)) this.frame(`<title>${html(baseOf(new URL(at).pathname))}</title><body style="margin:0;background:#222;display:grid;place-items:center;min-height:100vh"><img style="max-width:100%" src="data:${t};base64,${base64(r.body)}">`, P);
      else this.frame(`<title>${html(baseOf(new URL(at).pathname) || new URL(at).host)}</title><pre style="white-space:pre-wrap;font:13px/1.5 monospace">${html(webText(r))}</pre>`, P);
      this.what = r.status >= 400 ? `The site answered with error ${r.status}` : ''; this.setTitle(''); this.win.typed(this, at);
    } catch (x) {
      if (this.run !== run || x.message === 'Stopped') return; this.busy(false, ''); if (!old) this.hist.splice(++this.h, 1e9, { url, title: '' }); this.win.typed(this, url); this.setTitle('');
      const mine = ['Open in your own browser', () => window.open(url, '_blank', 'noopener')], again = ['Try again', () => this.go(url, { old: true })], host = new URL(url).host;
      if (x.title) this.message(x.title, [x.message + '.'], [again]);
      else if (x.message === 'no relay' || !(cfg.wisp || cfg.relay) && !inside(new URL(url))) this.message(`${host} does not let web pages read it`, ['Vesper lives in a web page, and those may only read sites that allow it. A relay lifts that: a small program on your own computer.'], [['Set up a relay', () => openSettings('net')], again, mine]);
      else this.message(`${host} cannot be reached`, [x.message + '.', ...(LOCAL.test(new URL(url).hostname) ? ['Does a server listen on that port in the machine?'] : cfg.wisp && !relayUp ? ['The relay is unavailable. Check Settings > Network.'] : [])], [again, ...(inside(new URL(url)) ? [] : [mine])]);
    }
  }
  async save() {
    const u = this.url, t = toast('Saving…'); t.classList.add('stay');
    try { const r = await webGet(u, { how: '1a', dir: DOWNLOADS, headers: [['referer', new URL(u).origin + '/']], onprogress: (n, all, name) => { t.textContent = `${name}: ${mb(n)}${all > 0 ? ' of ' + mb(all) : ''}`; } }); if (!r.file) throw new Error(`The site answered with error ${r.status}`); toast([`${baseOf(r.file)} is in Downloads. `, el('button', { class: 'btn', onclick: () => openFiles(dirOf(r.file)) }, 'Show')]); } catch (e) { toast('Not saved: ' + e.message); } finally { t.remove(); }
  }
  back(n) { if (this.hist[this.h + n]) { this.h += n; this.go(this.url, { old: true }); } }
  // A page by itself.  A form that a page sends to another site brings none of the cookies that are there, or any page could act there as this person
  async fetch(url, { by, post, outside, headers, ...more }) {
    let method = post !== undefined ? 'POST' : 'GET', body = post ?? null, other = false;
    for (let n = 0; n < 20; n++) {                                                  // also not when its own site sends the form on from there (307)
      const form = method === 'POST' && by; if (form && new URL(by).hostname !== new URL(url).hostname) other = true; const r = await webGet(url, { ...more, method, body, headers, how: (outside ? 'o' : '') + (!form ? '1' : other ? 'mp' : 'm1'), page: form && other ? by : '' }), to = r.get('location'); if (!form || !/^30[12378]$/.test(r.status) || !to) return r;
      const next = new URL(to, url); if (next.origin !== new URL(url).origin) headers = headers.filter(x => x[0] !== 'referer'); url = next.href; if (r.status < 304) { method = 'GET'; body = null; headers = headers.filter(x => !/^(content-type|origin)$/i.test(x[0])); }
    }
    throw new Error('Too many redirects');
  }
  // from the page P.  It may say anything, so everything here is only what it could do as a page of its site
  async heard(m, P) {
    const e = P.entry, here = e && this.hist[this.h] === e;                                                                                        // not so when the tab is on its way to another one
    if (m.alive) P.alive = true; if (m.focus) this.win.w.focus(); if (typeof m.title === 'string' && here) this.setTitle(m.title.slice(0, 200)); if (typeof m.y === 'number' && e) e.y = m.y; if (m.done && here) this.busy(false, this.what);
    if (typeof m.url === 'string' && here) { const u = real(m.url); if (new URL(u).origin !== P.origin) return; P.url = u; if (m.push) { this.hist.splice(++this.h, 1e9, { url: u, title: this.title, inner: P.inner, outside: !P.inner }); P.entry = this.hist[this.h]; if (this.hist.length > 300) { this.hist.shift(); this.h--; } } else e.url = u; this.win.typed(this, u); this.win.tell(); }
    if (typeof m.go === 'string') {
      const u = real(m.go), o = { post: typeof m.post === 'string' || m.post instanceof ArrayBuffer ? m.post : undefined, type: m.type && String(m.type), replace: !!m.replace, outside: !P.inner, by: P.url }; if (!/^(https?|mailto|tel):/i.test(u) || near(new URL(u)) > near(new URL(P.url))) return;
      const r = this.run; if (!m.tab && r && r.own && !r.there && !(Date.now() - r.at > 5500 && navigator.userActivation && navigator.userActivation.isActive)) return;                   // the person has asked for another page: this one does not keep them here, unless they click in it
      if (m.tab) { if (this.win.tabs.length < 20 && Date.now() - (this.opened || 0) > 500) { this.opened = Date.now(); this.win.add().go(u, o); } } else this.go(u, o);
    }
    if (typeof m.cookie === 'string') fs.call('cookie', m.cookie.replace(/\0/g, ''), P.url).catch(() => {});
    if (m.store === 'localStorage' || m.store === 'sessionStorage') { const s = webStores.get(P.origin)[m.store], k = String(m.k); if (m.v === undefined) delete s[k]; else { const v = String(m.v); let n = k.length + v.length, c = 0; for (const x in s) if (x !== k) { n += x.length + s[x].length; c++; } if (n < 5e6 && c < 2000) s[k] = v; } }
    if (m.stop) { const id = P.asked.get(m.stop); P.asked.delete(m.stop); if (id) this.end(id); }
    if (m.to && /^[tbc]$/.test(m.kind) && m.data instanceof ArrayBuffer) { const id = P.asked.get(m.to); if (id) webSend(id, m.kind, new Uint8Array(m.data)); }
    if (m.get || m.load || m.sock) {
      if (P.asked.has(m.id)) return; P.asked.set(m.id, '');                                                                                       // one number, one answer: what is asked twice could not be ended
      const say = (a, t) => { if (this.page === P) P.port.postMessage({ id: m.id, ...a }, t || []); };
      (m.sock ? this.socket(m, P, say) : m.css ? this.whole(m.load, P).then(async r => { const b = enc.encode(await webCss(webText(r), r.url, u => this.whole(u, P))); say({ status: 200, url: away(r.url), headers: [['content-type', 'text/css']] }); say({ part: b.buffer }, [b.buffer]); }) : this.request(m, P, say)).then(() => say({}), () => say({ err: 'Failed to fetch' })).finally(() => P.asked.delete(m.id));
    }
  }
  // a part of the page P -> { type, body, url }
  async whole(u, P) {
    const id = Symbol(), l = []; let r = null; P.asked.set(id, ''); P.got ||= 0;         // all of it is kept here, so there is an end to it
    try { await this.request({ id, load: u }, P, a => { if (!a.part) r = a; else if ((P.got += a.part.byteLength) < 2 * WEBMOST) l.push(new Uint8Array(a.part)); else { const k = P.asked.get(id); if (k) this.end(k); P.asked.set(id, ''); } }); } finally { P.asked.delete(id); }
    if (!r || r.status >= 400) throw new Error('not found'); return { type: r.type, body: cat(...l), url: real(r.url) };
  }
  // Of its own site a page gets WebSockets with the cookies.  Others see where they come from (Origin), and decide
  async socket(m, P, say) {
    const u = new URL(real(m.sock)), own = new URL(P.url), same = u.host === own.host && u.protocol === own.protocol.replace('http', 'ws'); let r; if (!/^wss?:$/.test(u.protocol) || inside(u) && !same || P.gone || P.asked.size > 500) throw new Error('not allowed');
    const l = (Array.isArray(m.protocols) ? m.protocols : []).filter(x => /^[\w.+~|!#$%&'*^`-]+$/.test(x)); await fs.call('websock', u.href, webHeads(new Map([['user-agent', WEBUA], ['origin', P.origin], ...(l.length ? [['sec-websocket-protocol', l.join(', ')]] : [])])), same ? P.inner ? '1' : '1o' : 'o',
      { id: id => this.took(P, m.id, id), onpart: d => { if (r) { d = d.slice(); say({ part: d.buffer }, [d.buffer]); } else { r = webHead(d); if (r.status === 101) say({ status: 101, protocol: r.get('sec-websocket-protocol') }); else say({ err: 'refused' }); } } });
  }
  took(P, m, id) { if (P.asked.has(m)) P.asked.set(m, id); else queueMicrotask(() => this.end(id)); }        // what webd calls it, or the page has given up already
  // Every address on the way is looked at as if the page had asked for it itself.  Its own site gets the cookies and is open to it.  Of others it
  // may read what they allow, and show (load) what a page can show; servers in the machine and in private networks are open to nobody else
  async request(m, P, say) {
    const mine = P.asked, no = () => { throw new Error('not allowed'); }, drop = /^(cookie2?|host|origin|referer|connection|keep-alive|content-length|transfer-encoding|te|trailer|upgrade|expect|via|date|user-agent|accept-encoding|sec-.*|proxy-.*|access-control-request-.*)$/, at = P.url, own = P.origin;
    let u = new URL(real(m.get || m.load)), method = String(m.method || 'GET').toUpperCase(), body = m.body ?? null, headers = (m.headers || []).map(x => [String(x[0]).toLowerCase(), String(x[1])]).filter(x => !drop.test(x[0])), who = own, away_ = false;
    for (let n = 0; n < 20; n++) {
      if (P.gone || mine.size > 3000) no(); const same = !away_ && u.origin === own; if (!/^https?:$/.test(u.protocol) || inside(u) && !same) no();
      if (!same && (!/^(GET|HEAD|POST)$/.test(method) || headers.some(([k, v]) => !/^(accept|accept-language|content-language|content-type|range)$/i.test(k) || /^range$/i.test(k) && !/^bytes=\d+-\d*$/.test(v) || /content-type/i.test(k) && !/^(text\/plain|multipart\/form-data|application\/x-www-form-urlencoded)/i.test(v)))) no();
      let next = null, bad = false, told = false; const stop = () => { bad = true; const id = mine.get(m.id); if (id) this.end(id); };
      const r = await webGet(u.href, { method, body, how: 'm' + (P.inner && same ? '' : 'o') + (same && !m.omit ? '1' : ''), headers: [...headers, ['referer', same ? at.split('#')[0] : own + '/'], ...(same && /^(GET|HEAD)$/.test(method) ? [] : [['origin', who]])], id: id => this.took(P, m.id, id),
        onhead: r => {
          const may = r.get('access-control-allow-origin'); if (m.get && !same && may !== '*' && may !== who) return stop();                 // the site's own word about who may read it
          if (/^30[12378]$/.test(r.status) && r.get('location')) { next = r.get('location'); return; }
          if (!same && !m.get && /html|json|xml/.test(r.type) && !/svg/.test(r.type)) return stop();                                        // nothing that a page could show
          const open = `,${r.get('access-control-expose-headers').toLowerCase().replace(/\s/g, '')},`; told = true;
          say({ status: r.status, url: away(u.href), headers: r.headers.filter(([k]) => !/^(set-cookie|vesper-)/.test(k) && (same || !m.get || open.includes(',*,') || open.includes(`,${k},`) || /^(cache-control|content-(language|length|type|range)|expires|last-modified|pragma)$/.test(k))), type: r.type });
        }, onbody: b => { if (told && !bad) say({ part: b.buffer }, [b.buffer]); } }).catch(e => { if (!bad) throw e; });
      if (bad || !r) no(); if (!next) return; if (!mine.has(m.id)) no();                                                                    // the page has given up
      const to = new URL(next, u); if (to.origin !== own) away_ = true; if (u.origin !== own && to.origin !== u.origin) who = 'null';
      if (r.status === 303 && method !== 'HEAD' || /^30[12]$/.test(r.status) && method === 'POST') { method = 'GET'; body = null; headers = headers.filter(x => !/^content-/i.test(x[0])); } u = to;
    }
    no();
  }
}
class WebWin {
  constructor() {
    const b = (label, ic, f) => el('button', { class: 'fb', type: 'button', title: label, 'aria-label': label, onclick: f, html: icon(ic) });
    this.tabs = []; this.address = el('input', { type: 'text', spellcheck: false, autocomplete: 'off', placeholder: 'Address, or words to search for', 'aria-label': 'Address', onfocus: () => setTimeout(() => this.address.select()), oninput: () => { this.typing = true; }, onblur: () => { this.typing = false; } });
    this.strip = el('div', { class: 'webtabs', role: 'tablist' }); this.views = el('div', { class: 'webviews' }); this.stat = el('div', { class: 'fstatus' });
    this.box = el('div', { class: 'web' }, this.strip, el('form', { class: 'ftools', onsubmit: e => { e.preventDefault(); this.typing = false; this.cur.go(this.address.value); this.views.focus(); } }, this.bBack = b('Back', 'left', () => this.cur.back(-1)), this.bFwd = b('Forward', 'right', () => this.cur.back(1)), this.bLoad = b('Reload', 'reload', () => { const t = this.cur; if (t.loading) t.stop(); else if (t.url) { t.hist[t.h].text = null; t.go(t.url, { old: true }); } }), this.address, this.bMark = b('Bookmark', 'star', () => this.mark()), this.bNew = b('New tab', 'plus', () => { this.add(); this.address.focus(); }), b('Menu', 'list', e => { const r = e.currentTarget.getBoundingClientRect(); popup(this.menu(), r.right - 230, r.bottom + 4); })), this.views, this.stat);
    this.w = new Win({ title: 'Web', icon: tile('globe', 'sea'), w: 940, h: 620, min: [320, 220], content: this.box, ondestroy: () => { webWins.delete(this); for (const t of this.tabs) t.stop(); } }); webWins.add(this); this.add();
  }
  add() { const t = new WebTab(this); this.tabs.push(t); this.strip.append(t.tab); this.views.append(t.view); this.show(t); return t; }
  show(t) { this.cur = t; this.typing = false; for (const x of this.tabs) { x.view.hidden = x !== t; x.tab.setAttribute('aria-selected', x === t); } this.strip.hidden = this.tabs.length < 2; this.address.value = t.url ? decodeURI_(t.url) : ''; this.tell(); }
  drop(t) { t.stop(); const i = this.tabs.indexOf(t); this.tabs.splice(i, 1); t.tab.remove(); t.view.remove(); if (!this.tabs.length) this.w.destroy(); else if (this.cur === t) this.show(this.tabs[Math.min(i, this.tabs.length - 1)]); else this.show(this.cur); }
  typed(t, u) { if (t === this.cur && !this.typing) this.address.value = u ? decodeURI_(u) : ''; }
  tell() { const t = this.cur; if (!t || !this.w) return; this.w.setTitle(t.url ? t.title : 'Web'); this.stat.textContent = t.what || ''; this.stat.hidden = !t.what; this.bBack.disabled = t.h < 1; this.bFwd.disabled = t.h >= t.hist.length - 1; this.bLoad.innerHTML = icon(t.loading ? 'x' : 'reload'); this.bLoad.title = t.loading ? 'Stop' : 'Reload'; this.bMark.classList.toggle('on', webMarks.some(m => m[1] === t.url)); }
  mark() { const t = this.cur, i = webMarks.findIndex(m => m[1] === t.url); if (!t.url) return; if (i < 0) webMarks.push([t.title, t.url]); else webMarks.splice(i, 1); try { localStorage.setItem('vesper-marks', JSON.stringify(webMarks)); } catch {} this.tell(); }
  menu() {
    const t = this.cur, u = t.url, off = !u;
    return [...(this.bNew.offsetParent ? [] : [{ label: 'Forward', icon: 'right', off: this.bFwd.disabled, run: () => t.back(1) }, { label: 'Bookmark', check: webMarks.some(m => m[1] === u), off, run: () => this.mark() }, '-', { label: 'New tab', icon: 'plus', run: () => this.bNew.click() }]), { label: 'New window', icon: 'window', run: () => new WebWin().address.focus() }, '-', { label: 'Open in Chromium', icon: 'globe', off, run: () => openChromium(u) }, { label: 'Open in your own browser', off: off || inside(new URL(u)), run: () => window.open(u, '_blank', 'noopener') }, '-',
      { label: 'Run scripts of pages', check: cfg.webjs, run: () => { cfg.webjs = !cfg.webjs; saveCfg(); if (u) t.go(u, { old: true }); } }, { label: 'Page source', icon: 'page', off: off || !(t.hist[t.h] || {}).text, run: () => { const s = t.hist[t.h].source || t.hist[t.h].text, n = this.add(); n.frame(`<title>Source</title><pre style="white-space:pre-wrap;font:13px/1.5 monospace">${html(s)}</pre>`, WebTab.page(u, false), 0, false); } }, { label: 'Copy the address', icon: 'copy', off, run: () => copied(u) }, { label: 'Save to Downloads', icon: 'download', off, run: () => t.save() },
      { label: 'Downloads', icon: 'folder', run: () => fs.call('mkdirs', DOWNLOADS).then(() => openFiles(DOWNLOADS)) }, '-', { label: 'Forget cookies and stored data', icon: 'trash', run: async () => { webStores.clear(); await fs.sh('rm -f /root/.config/vesper/cookies.txt; pkill -x webd; true').catch(() => {}); toast('The browser has forgotten all sites.'); } }];
  }
}
const decodeURI_ = u => { try { return decodeURI(u).replace(/[\s\u200b-\u200f\u202a-\u202e]/g, encodeURIComponent); } catch { return u; } };
// The first word of a frame, from before anything of the page has run, brings its line to us.  Nothing else that comes from there counts
addEventListener('message', e => { const m = e.data; if (!m || typeof m.vesper !== 'string') return; for (const w of webWins) for (const t of w.tabs) { const P = t.page; if (t.f && P && !P.port && e.source === t.f.contentWindow && m.vesper === P.key && e.ports[0]) { P.port = e.ports[0]; P.port.onmessage = e => { if (t.page === P && e.data) t.heard(e.data, P).catch(() => {}); }; } } });
function openWeb(at, more) { let w = [...webWins].pop(); if (!w) w = new WebWin(); else { w.w.focus(); if (at && w.cur.url) w.add(); } if (at) w.cur.go(at, more); else w.address.focus(); return w; }
const openPreview = at => openWeb(at && addressOf(String(at)), { patient: true });
async function openChromium(u) {
  if (await fs.sh('command -v chromium').then(() => true, () => false)) { launch(`chromium ${sh(u || 'about:blank')}`, 'Chromium'); return; }
  toast(['Chromium is not installed yet. ', el('button', { class: 'btn', onclick: () => openSoftware('chromium') }, 'Show it in Software')]);
}
