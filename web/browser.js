// The browser.  The machine fetches the pages (distro/src/webd.c: its network, its relay, its cookies, its certificates), the
// browser around us draws them: quick, but not everything works in here.  For the rest there is a real Chromium to install.
//
// Each page gets a frame of its own, sandboxed, so it belongs to no site and can touch neither Vesper nor another page.
// Pictures, styles and scripts are loaded by the frame from where they are; webShim, which runs in it first, brings links,
// forms and everything that would need the site's own origin to us.  What that may read is decided here, not there.
const WEBUA = navigator.userAgent.replace('Headless', ''), SEARCH = 'https://html.duckduckgo.com/html/?q=', DOWNLOADS = HOME + '/Downloads';
const LOCAL = /^(localhost|127(\.\d+){3}|0\.0\.0\.0|\[::1?\]|vesper)$/, PRIVATE = /^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[f[cd]|\[fe80)/;
const inside = u => LOCAL.test(u.hostname) || PRIVATE.test(u.hostname);
// Servers in the machine: their pages must not get what this computer has on the same port, so the frame sees a name that does not exist
const away = u => { u = new URL(u); if (LOCAL.test(u.hostname)) u.hostname = 'localhost.vesper.invalid'; return u.href; }, real = u => { u = new URL(u); if (u.hostname === 'localhost.vesper.invalid') u.hostname = 'localhost'; return u.href; };
const addressOf = s => {
  s = s.trim(); if (/^\d{2,5}(\/|$)/.test(s)) return 'http://localhost:' + s + (s.includes('/') ? '' : '/');
  if (/^(https?|mailto|tel):/i.test(s)) return s;
  if (!/\s/.test(s) && /^(localhost|\[[0-9a-f:]+\]|[\w-]+(\.[\w-]+)*\.([a-z][a-z0-9-]+|\d+))\.?(:\d+)?([/?#]|$)/i.test(s)) { const u = new URL('http://' + s); return (inside(u) ? 'http://' : 'https://') + s; }
  return SEARCH + encodeURIComponent(s);
};

let webTmp = 0;
// -> { status, url, headers: [[name, value]], type, body, file }
async function webGet(url, { method = 'GET', headers = [], cookies = true, dir = '', body = null, ...more } = {}) {
  const h = new Map([['user-agent', WEBUA], ['accept-language', navigator.languages.join(',') || 'en'], ['accept', '*/*'], ...headers.map(([k, v]) => [k.toLowerCase(), v])]); let kind = '', data = '';
  if (body !== null) if (typeof body === 'string' && body.length < 15000) { kind = 'b'; data = body; } else { kind = 'f'; data = `/tmp/.web${++webTmp}`; await new Promise((ok, no) => { feed.push({ file: new Blob([body]), path: data, quiet: true, done: e => e ? no(new Error(e)) : ok() }); pushFeed(); }); }
  const { data: d } = await fs.call('web', method, url, [...h].filter(x => /^[\w-]+$/.test(x[0])).map(x => `${x[0]}: ${String(x[1]).replace(/[\r\n\0]+/g, ' ')}`).join('\n'), cookies ? '1' : '', dir, kind, data, more);
  let e = 0; while (e + 1 < d.length && !(d[e] === 10 && d[e + 1] === 10)) e++;
  const [first, ...l] = dec.decode(d.subarray(0, e)).split(/\r?\n/), r = { status: parseInt(first), url: first.slice(first.indexOf(' ') + 1), headers: l.map(x => [x.slice(0, x.indexOf(':')).trim().toLowerCase(), x.slice(x.indexOf(':') + 1).trim()]).filter(x => x[0]), body: d.slice(e + 2) };
  r.get = k => { const x = r.headers.find(x => x[0] === k); return x ? x[1] : ''; }; r.type = r.get('content-type').toLowerCase(); r.file = r.get('vesper-file'); return r;
}
const webText = r => {
  let c = (/charset=["']?([\w-]+)/.exec(r.type) || [])[1]; if (!c) { const m = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(new TextDecoder('latin1').decode(r.body.subarray(0, 4096))); c = m && m[1]; }
  try { return new TextDecoder(c || 'utf-8', { fatal: !c }).decode(r.body); } catch { return new TextDecoder(c ? 'utf-8' : 'windows-1252').decode(r.body); }
};

// ---- what runs in the frame, before anything of the page
const webShim = function (D) {
  const P = parent, W = window, doc = document, waiting = new Map(), native = W.fetch.bind(W); let n = 0; doc.currentScript.remove();
  const tell = (m, t) => P.postMessage({ vesper: D.key, ...m }, '*', t || []), abs = u => new URL(u, doc.baseURI).href, def = (o, k, d) => { try { Object.defineProperty(o, k, { configurable: true, ...d }); } catch {} };
  const ask = (m, t) => new Promise((ok, no) => { waiting.set(++n, [ok, no]); tell({ ...m, id: n }, t); });
  const jump = h => { let id = h.slice(1); try { id = decodeURIComponent(id); } catch {} const t = !id || id === 'top' ? doc.documentElement : doc.getElementById(id) || doc.getElementsByName(id)[0]; if (t) t.scrollIntoView(); };
  W.addEventListener('message', e => {
    const m = e.data; if (e.source !== P || !m || m.vesper !== D.key) return; e.stopImmediatePropagation();
    if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); if (w) m.err ? w[0 + 1](new TypeError(m.err)) : w[0](m); } else if (m.hash !== undefined) jump(m.hash); else if (m.y) scrollTo(0, m.y);
  }, true);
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
    const b = /^(GET|HEAD)$/.test(r.method) ? null : await r.arrayBuffer(), a = await ask({ get: r.url, method: r.method, headers: [...r.headers], body: b, omit: r.credentials === 'omit' }, b ? [b] : []);
    const x = new Response([204, 205, 304].includes(a.status) || r.method === 'HEAD' ? null : a.body, { status: a.status < 200 ? 502 : a.status, headers: a.headers }); def(x, 'url', { value: a.url }); return x;
  };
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
  // what could not be loaded from here: through the machine
  W.addEventListener('error', async e => {
    const t = e.target, tag = t && t.tagName; if (!/^(IMG|SCRIPT|LINK|INPUT)$/.test(tag || '') || t.vesperTried || tag === 'LINK' && !/stylesheet/i.test(t.rel)) return; const u = tag === 'LINK' ? t.href : t.currentSrc || t.src; if (!/^http/.test(u || '')) return; t.vesperTried = true;
    if (tag === 'SCRIPT' && t.type === 'module') { tell({ needs: true }); return; }
    try {
      const a = await ask({ load: u }); if (a.status >= 400) return; let b = a.body; if (tag === 'LINK') b = new TextDecoder().decode(b).replace(/url\(\s*(["']?)(?!data:|#)([^"')]+)\1\s*\)/g, (_, q, x) => `url("${new URL(x, u)}")`).replace(/@import\s+(["'])([^"']+)\1/g, (_, q, x) => `@import "${new URL(x, u)}"`);
      const at = URL.createObjectURL(new Blob([b], { type: tag === 'LINK' ? 'text/css' : tag === 'SCRIPT' ? 'text/javascript' : a.type.split(';')[0] }));
      if (tag === 'SCRIPT') { const s = doc.createElement('script'); s.src = at; s.onload = () => t.dispatchEvent(new Event('load')); t.after(s); } else if (tag === 'LINK') t.href = at; else { t.removeAttribute('srcset'); if (t.parentNode && t.parentNode.tagName === 'PICTURE') for (const s of t.parentNode.querySelectorAll('source')) s.remove(); t.src = at; }
    } catch {}
  }, true);
  let said; const title = () => { if (doc.title !== said) tell({ title: said = doc.title }); };
  doc.addEventListener('DOMContentLoaded', () => { title(); new MutationObserver(title).observe(doc.head, { childList: true, subtree: true, characterData: true }); if (here.hash) jump(here.hash); if (D.y) scrollTo(0, D.y); tell({ shown: true }); });
  W.addEventListener('load', () => { if (D.y) scrollTo(0, D.y); tell({ done: true }); });
  let t = 0; W.addEventListener('scroll', () => { t ||= setTimeout(() => { t = 0; tell({ y: Math.round(scrollY) }); }, 300); }, { passive: true });
  W.addEventListener('pointerdown', () => tell({ focus: true }), true);
};

// ---- the page as the frame gets it
const webPage = (text, D, scripts) => {
  const own = /<base\b[^>]*\bhref\s*=\s*["']?([^"'\s>]+)/i.exec(text); let base = D.url; if (own) try { base = away(new URL(own[1].replace(/&amp;/g, '&'), D.url)); } catch {}
  const strayed = /(?<![\w$.]|\b(?:var|let|const|function)\s+)((?:(?:window|document|self|top|parent)\.)?location)(\.href)?(?=\s*=(?![=>]))/g, asked = /(?<![\w$.])(?:(?:window|document|self|top|parent)\.)?location(?=\.(?:replace|assign|reload|pathname|search|hostname|host|origin|protocol|port|href|hash)\b)/g;
  text = text.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy[^>]*>/gi, '').replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh[^>]*>/gi, '')
    .replace(/<(script|link|img)\b[^>]*>/gi, t => /\bintegrity\s*=|type\s*=\s*["']?module|preload/i.test(t) ? t : t.replace(/\scrossorigin(\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/i, ''))
    .replace(/(<script\b(?![^>]*\bsrc\s*=)[^>]*>)([^]*?)(?=<\/script)/gi, (_, tag, code) => tag + code.replace(strayed, '__place.href').replace(asked, '__place'));
  const head = `<base href="${html(base)}"><script nonce="${D.key}">(${webShim})(${JSON.stringify(D).replace(/</g, '\\u003c')})</script>` + (scripts ? '' : `<meta http-equiv="Content-Security-Policy" content="script-src 'nonce-${D.key}'">`);
  const at = /<head\b[^>]*>/i.exec(text) || /<html\b[^>]*>/i.exec(text) || /^\s*<!doctype[^>]*>/i.exec(text), i = at ? at.index + at[0].length : 0; return text.slice(0, i) + head + text.slice(i);
};
const webRefresh = text => { const m = /<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/i.exec(text), c = m && /content\s*=\s*("([^"]*)"|'([^']*)')/i.exec(m[0]), x = c && /^\s*([\d.]+)\s*[;,]\s*(?:url\s*=\s*)?['"]?([^'"]+)/i.exec(c[2] || c[3] || ''); return x ? [+x[1], x[2].replace(/&amp;/g, '&').trim()] : null; };
// A page of a server in the machine: the frame could not load its parts, so they go along
async function webWhole(text, url) {
  const doc = new DOMParser().parseFromString(text, 'text/html'), o = new URL(url).origin, part = async (e, k) => {
    try { const u = new URL(e.getAttribute(k), url); if (u.origin !== o) return; const r = await webGet(u.href); if (r.status >= 400) return;
      if (e.tagName === 'LINK') e.replaceWith(Object.assign(doc.createElement('style'), { textContent: webText(r) })); else if (e.tagName === 'SCRIPT') { e.removeAttribute('src'); e.textContent = webText(r).replace(/<\/script/gi, '<\\/script'); } else { e.removeAttribute('srcset'); e.setAttribute(k, `data:${r.type};base64,${base64(r.body)}`); } } catch {}
  };
  await Promise.all([...[...doc.querySelectorAll('img[src]')].map(e => part(e, 'src')), ...[...doc.querySelectorAll('script[src]:not([type=module])')].map(e => part(e, 'src')), ...[...doc.querySelectorAll('link[rel=stylesheet]')].map(e => part(e, 'href'))]);
  return (doc.doctype ? '<!DOCTYPE html>' : '') + doc.documentElement.outerHTML;
}

// ---- the window
const webStores = new Map(), webWins = new Set(); let webMarks;
try { webMarks = JSON.parse(localStorage.getItem('vesper-marks')); } catch {} webMarks ||= [['Wikipedia', 'https://www.wikipedia.org/'], ['DuckDuckGo', 'https://html.duckduckgo.com/html/'], ['Hacker News', 'https://news.ycombinator.com/'], ['OpenStreetMap wiki', 'https://wiki.openstreetmap.org/']];
class WebTab {
  constructor(win) { this.win = win; this.hist = []; this.h = -1; this.title = 'New tab'; this.view = el('div', { class: 'webview' }); this.tab = el('div', { class: 'webtab', role: 'tab', onclick: () => win.show(this), onauxclick: e => { if (e.button === 1) win.drop(this); } }, this.name = el('span', {}, this.title), el('button', { class: 'fb', title: 'Close tab', 'aria-label': 'Close tab', html: icon('x'), onclick: e => { e.stopPropagation(); win.drop(this); } })); this.start(); }
  get url() { return this.hist[this.h] ? this.hist[this.h].url : ''; }
  setTitle(t) { this.title = t || (this.url && new URL(this.url).host) || 'New tab'; this.name.textContent = this.title; if (this.hist[this.h]) this.hist[this.h].title = this.title; this.win.tell(); }
  busy(on, what = '') { this.loading = on; this.what = what; this.tab.classList.toggle('busy', on); this.win.tell(); }
  stop() { if (this.id) fs.send('0', 'webstop', this.id); this.id = null; this.run = null; clearTimeout(this.timer); this.busy(false); }
  frame(text, url, y, scripts = cfg.webjs) {
    const o = new URL(url).origin, s = webStores.get(o) || webStores.set(o, { localStorage: {}, sessionStorage: {} }).get(o); this.origin = o; this.key = crypto.getRandomValues(new Uint32Array(4)).join('');
    const D = { key: this.key, url: away(url), origin: new URL(away(url)).origin, cookies: this.cookies || '', local: s.localStorage, session: s.sessionStorage, y: y || 0 };
    const f = el('iframe', { title: 'Page', sandbox: 'allow-scripts allow-forms', referrerPolicy: 'no-referrer' }), at = URL.createObjectURL(new Blob([webPage(text, D, scripts)], { type: 'text/html;charset=utf-8' })); f.src = at; f.addEventListener('load', () => { setTimeout(() => URL.revokeObjectURL(at), 1000); if (this.f === f) this.busy(false, this.what); }); this.f = f; this.view.replaceChildren(f);
  }
  message(title, text, buttons = []) { this.f = null; this.view.replaceChildren(el('div', { class: 'webmsg' }, el('h2', {}, title), [].concat(text).map(t => el('p', {}, t)), el('div', { class: 'btns' }, buttons.map(([n, f], i) => el('button', { class: 'btn' + (i ? '' : ' main'), onclick: f }, n))))); }
  start() {
    this.f = null; const ports = el('div', { class: 'webtiles' }), t = (n, u) => el('button', { class: 'webtile', title: u, onclick: () => this.go(u) }, el('b', {}, n), el('small', {}, u.replace(/^https?:\/\/(www\.)?|\/$/g, '')));
    this.view.replaceChildren(el('div', { class: 'webstart' }, cfg.wisp || cfg.relay ? null : el('p', { class: 'relay' }, 'Without a relay, only sites that let every page read them can be reached. ', el('button', { class: 'btn', onclick: () => openSettings('net') }, 'Set up a relay')), el('h3', {}, 'Bookmarks'), el('div', { class: 'webtiles' }, webMarks.map(([n, u]) => t(n, u))), ports));
    fs.sh("ss -Hltn | awk '{print $4}' | grep -o '[0-9]*$' | sort -nu").then(l => { l = l.trim().split('\n').filter(p => p && p !== '0'); if (l.length) ports.before(el('h3', {}, 'Servers in this machine')); ports.append(...l.map(p => t(`Port ${p}`, `http://localhost:${p}/`))); }).catch(() => {});
  }
  async go(where, { old, post, type, replace, patient } = {}) {
    const url = addressOf(where), from = this.url; if (!/^https?:/i.test(url)) { toast(['This takes a program of your computer: ', el('a', { href: url, target: '_blank', rel: 'noopener' }, url)]); return; }
    if (!old && !post && this.f && url.includes('#') && url.split('#')[0] === from.split('#')[0]) { this.hist.splice(++this.h, 1e9, { ...this.hist[this.h - 1], url }); this.f.contentWindow.postMessage({ vesper: this.key, hash: new URL(url).hash }, '*'); this.win.tell(); return; }
    this.stop(); const run = this.run = {}; this.busy(true, 'Waiting for ' + new URL(url).host); this.win.typed(this, url);
    if (!old && this.hist[this.h]) this.hist[this.h].text = this.hist[this.h].text && this.hist.length < 30 ? this.hist[this.h].text : null;
    try {
      let r, text; const e = old && this.hist[this.h];
      if (e && e.text) { text = e.text; r = { status: 200, url: e.url, type: 'text/html', get: () => '' }; this.cookies = dec.decode((await fs.call('cookies', url)).data); }
      else for (const end = Date.now() + (patient ? 9000 : 3000); !r;) try { r = await webGet(url, { method: post !== undefined ? 'POST' : 'GET', body: post ?? null, dir: DOWNLOADS, headers: [['accept', 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8'], ['upgrade-insecure-requests', '1'], ...(type ? [['content-type', type]] : []), ...(/^http/.test(from) && new URL(from).origin === new URL(url).origin ? [['referer', from.split('#')[0]], ...(post !== undefined ? [['origin', new URL(from).origin]] : [])] : [])], id: id => { this.id = id; }, onprogress: (n, all, name) => { if (this.run === run) this.busy(true, `${name}: ${mb(n)}${all > 0 ? ' of ' + mb(all) : ''}`); } }); } catch (x) { if (this.run !== run) return; if (!LOCAL.test(new URL(url).hostname) || !/connect/i.test(x.message) || Date.now() > end) throw x; await wait(400); }
      if (this.run !== run) return; this.id = null;
      if (r.file) { this.busy(false, ''); const f = r.file; toast([`${baseOf(f)} is in Downloads. `, el('button', { class: 'btn', onclick: () => openFiles(dirOf(f)) }, 'Show')]); this.win.typed(this, from); if (!from) this.start(); return; }
      const at = r.url + (url.includes('#') && !r.url.includes('#') ? '#' + url.split('#')[1] : ''); if (r.status === 502 && r.get('via') === 'Vesper') throw new Error('no relay');
      if (!old) { if (replace && this.h >= 0) this.h--; this.hist.splice(++this.h, 1e9, { url: at, title: '' }); } else this.hist[this.h].url = at;
      const entry = this.hist[this.h], t = r.type || 'text/html';
      if (!text) this.cookies = dec.decode((await fs.call('cookies', at)).data);
      if (/^(text\/html|application\/xhtml)/.test(t)) {
        text ||= webText(r); const again = webRefresh(text); if (LOCAL.test(new URL(at).hostname) && !entry.text) { text = await webWhole(text, at); if (this.run !== run) return; }
        if (r.status < 300 && text.length < 3e6 && !post) entry.text = text; this.frame(text, at, entry.y); if (again && again[0] < 60) this.timer = setTimeout(() => this.go(new URL(again[1], at).href, { replace: true }), again[0] * 1000);
      } else if (/^image\//.test(t)) this.frame(`<title>${html(baseOf(new URL(at).pathname))}</title><body style="margin:0;background:#222;display:grid;place-items:center;min-height:100vh"><img style="max-width:100%" src="data:${t};base64,${base64(r.body)}">`, at);
      else this.frame(`<title>${html(baseOf(new URL(at).pathname) || new URL(at).host)}</title><pre style="white-space:pre-wrap;font:13px/1.5 monospace">${html(webText(r))}</pre>`, at);
      this.what = r.status >= 400 ? `The site answered with error ${r.status}` : ''; this.setTitle(''); this.win.typed(this, at);
    } catch (x) {
      if (this.run !== run || x.message === 'Stopped') return; this.busy(false, ''); if (!old) this.hist.splice(++this.h, 1e9, { url, title: '' }); this.win.typed(this, url); this.setTitle('');
      const mine = ['Open in your own browser', () => window.open(url, '_blank', 'noopener')], again = ['Try again', () => this.go(url, { old: true })], host = new URL(url).host;
      if (x.message === 'no relay' || !(cfg.wisp || cfg.relay) && !inside(new URL(url))) this.message(`${host} does not let web pages read it`, ['Vesper lives in a web page, and those may only read sites that allow it. A relay lifts that: a small program on your own computer.'], [['Set up a relay', () => openSettings('net')], again, mine]);
      else this.message(`${host} cannot be reached`, [x.message + '.', ...(LOCAL.test(new URL(url).hostname) ? ['Does a server listen on that port in the machine?'] : cfg.wisp && !relayUp ? ['The relay is unavailable. Check Settings > Network.'] : [])], [again, ...(inside(new URL(url)) ? [] : [mine])]);
    }
  }
  back(n) { if (this.hist[this.h + n]) { this.h += n; this.go(this.url, { old: true }); } }
  // from the page.  It may say anything, so everything here is only what it could do as a page of its site
  async heard(m) {
    const e = this.hist[this.h], answer = (a, t) => { if (this.f) this.f.contentWindow.postMessage({ vesper: m.vesper, id: m.id, ...a }, '*', t || []); };
    if (m.focus) this.win.w.focus(); if (typeof m.title === 'string') this.setTitle(m.title.slice(0, 200)); if (typeof m.y === 'number' && e) e.y = m.y; if (m.done) this.busy(false, this.what); if (m.needs) { this.what = 'Parts of this page only work in a real browser: see the menu'; this.win.tell(); }
    if (typeof m.url === 'string') { const u = real(m.url); if (new URL(u).origin !== this.origin) return; if (m.push) this.hist.splice(++this.h, 1e9, { url: u, title: this.title }); else e.url = u; this.win.typed(this, u); this.win.tell(); }
    if (typeof m.go === 'string') { const u = real(m.go), o = { post: m.post, type: m.type && String(m.type), replace: !!m.replace }; if (inside(new URL(u)) && !inside(new URL(this.url))) return; if (m.tab) { if (this.win.tabs.length < 20 && Date.now() - (this.opened || 0) > 500) { this.opened = Date.now(); this.win.add().go(u, o); } } else this.go(u, o); }
    if (typeof m.cookie === 'string') fs.call('cookie', m.cookie.replace(/\0/g, ''), this.url).catch(() => {});
    if (m.store === 'localStorage' || m.store === 'sessionStorage') { const s = webStores.get(this.origin)[m.store]; if (m.v === undefined) delete s[m.k]; else if (Object.keys(s).length < 2000 && String(m.v).length < 2e6) s[String(m.k)] = String(m.v); }
    if (m.get || m.load) try {
      const u = new URL(real(m.get || m.load)), same = u.origin === this.origin; if (inside(u) && !same) throw new Error('not allowed');
      const drop = /^(cookie|host|origin|referer|connection|content-length|user-agent|accept-encoding|sec-.*|proxy-.*)$/i, method = String(m.method || 'GET').toUpperCase(), headers = (m.headers || []).filter(x => !drop.test(x[0]));
      if (!same && (!/^(GET|HEAD|POST)$/.test(method) || headers.some(([k, v]) => !/^(accept|accept-language|content-language|content-type)$/i.test(k) || /content-type/i.test(k) && !/^(text\/plain|multipart\/form-data|application\/x-www-form-urlencoded)/i.test(v)))) throw new Error('Failed to fetch');
      const r = await webGet(u.href, { method, body: m.body ?? null, cookies: same && !m.omit, headers: [...headers, ['referer', same ? this.url.split('#')[0] : this.origin + '/'], ...(same && /^(GET|HEAD)$/.test(method) ? [] : [['origin', this.origin]])] }), may = r.get('access-control-allow-origin');
      if (m.get && !same && may !== '*' && may !== this.origin) throw new Error('Failed to fetch');       // the site's own word about who may read it
      const b = r.body.buffer; answer({ status: r.status, url: away(r.url), headers: r.headers.filter(x => !/^set-cookie/.test(x[0])), type: r.type, body: b }, [b]);
    } catch (x) { answer({ err: 'Failed to fetch' }); }
  }
}
class WebWin {
  constructor() {
    const b = (label, ic, f) => el('button', { class: 'fb', type: 'button', title: label, 'aria-label': label, onclick: f, html: icon(ic) });
    this.tabs = []; this.address = el('input', { type: 'text', spellcheck: false, autocomplete: 'off', placeholder: 'Address, or words to search for', 'aria-label': 'Address', onfocus: () => setTimeout(() => this.address.select()) });
    this.strip = el('div', { class: 'webtabs', role: 'tablist' }); this.views = el('div', { class: 'webviews' }); this.stat = el('div', { class: 'fstatus' });
    this.box = el('div', { class: 'web' }, this.strip, el('form', { class: 'ftools', onsubmit: e => { e.preventDefault(); this.cur.go(this.address.value); this.views.focus(); } }, this.bBack = b('Back', 'left', () => this.cur.back(-1)), this.bFwd = b('Forward', 'right', () => this.cur.back(1)), this.bLoad = b('Reload', 'reload', () => { const t = this.cur; if (t.loading) t.stop(); else if (t.url) { t.hist[t.h].text = null; t.go(t.url, { old: true }); } }), this.address, this.bMark = b('Bookmark', 'star', () => this.mark()), b('New tab', 'plus', () => { this.add(); this.address.focus(); }), b('Menu', 'list', e => { const r = e.currentTarget.getBoundingClientRect(); popup(this.menu(), r.right - 230, r.bottom + 4); })), this.views, this.stat);
    this.w = new Win({ title: 'Web', icon: tile('globe', 'sea'), w: 940, h: 620, min: [320, 220], content: this.box, ondestroy: () => { webWins.delete(this); for (const t of this.tabs) t.stop(); } }); webWins.add(this); this.add();
  }
  add() { const t = new WebTab(this); this.tabs.push(t); this.strip.append(t.tab); this.views.append(t.view); this.show(t); return t; }
  show(t) { this.cur = t; for (const x of this.tabs) { x.view.hidden = x !== t; x.tab.setAttribute('aria-selected', x === t); } this.strip.hidden = this.tabs.length < 2; this.address.value = t.url ? decodeURI_(t.url) : ''; this.tell(); }
  drop(t) { t.stop(); const i = this.tabs.indexOf(t); this.tabs.splice(i, 1); t.tab.remove(); t.view.remove(); if (!this.tabs.length) this.w.destroy(); else if (this.cur === t) this.show(this.tabs[Math.min(i, this.tabs.length - 1)]); else this.show(this.cur); }
  typed(t, u) { if (t === this.cur) this.address.value = u ? decodeURI_(u) : ''; }
  tell() { const t = this.cur; if (!t || !this.w) return; this.w.setTitle(t.url ? t.title : 'Web'); this.stat.textContent = t.what || ''; this.stat.hidden = !t.what; this.bBack.disabled = t.h < 1; this.bFwd.disabled = t.h >= t.hist.length - 1; this.bLoad.innerHTML = icon(t.loading ? 'x' : 'reload'); this.bLoad.title = t.loading ? 'Stop' : 'Reload'; this.bMark.classList.toggle('on', webMarks.some(m => m[1] === t.url)); }
  mark() { const t = this.cur, i = webMarks.findIndex(m => m[1] === t.url); if (!t.url) return; if (i < 0) webMarks.push([t.title, t.url]); else webMarks.splice(i, 1); try { localStorage.setItem('vesper-marks', JSON.stringify(webMarks)); } catch {} this.tell(); }
  menu() {
    const t = this.cur, u = t.url, off = !u;
    return [{ label: 'New window', icon: 'window', run: () => new WebWin().address.focus() }, '-', { label: 'Open in Chromium', icon: 'globe', off, run: () => openChromium(u) }, { label: 'Open in your own browser', off: off || inside(new URL(u)), run: () => window.open(u, '_blank', 'noopener') }, '-',
      { label: 'Run scripts of pages', check: cfg.webjs, run: () => { cfg.webjs = !cfg.webjs; saveCfg(); if (u) t.go(u, { old: true }); } }, { label: 'Page source', icon: 'page', off: off || !(t.hist[t.h] || {}).text, run: () => { const s = t.hist[t.h].text, n = this.add(); n.frame(`<title>Source</title><pre style="white-space:pre-wrap;font:13px/1.5 monospace">${html(s)}</pre>`, u); } }, { label: 'Copy the address', icon: 'copy', off, run: () => copied(u) },
      { label: 'Downloads', icon: 'folder', run: () => fs.call('mkdirs', DOWNLOADS).then(() => openFiles(DOWNLOADS)) }, '-', { label: 'Forget cookies and stored data', icon: 'trash', run: async () => { webStores.clear(); await fs.sh('rm -f /root/.config/vesper/cookies.txt; pkill -x webd; true').catch(() => {}); toast('The browser has forgotten all sites.'); } }];
  }
}
const decodeURI_ = u => { try { return decodeURI(u).replace(/[\s\u200b-\u200f\u202a-\u202e]/g, encodeURIComponent); } catch { return u; } };
addEventListener('message', e => { const m = e.data; if (!m || typeof m.vesper !== 'string') return; for (const w of webWins) for (const t of w.tabs) if (t.f && e.source === t.f.contentWindow && m.vesper === t.key) { try { t.heard(m); } catch {} return; } });
function openWeb(at, more) { let w = [...webWins].pop(); if (!w) w = new WebWin(); else { w.w.focus(); if (at && w.cur.url) w.add(); } if (at) w.cur.go(at, more); else w.address.focus(); return w; }
const openPreview = at => openWeb(at && addressOf(String(at)), { patient: true });
async function openChromium(u) {
  if (await fs.sh('command -v chromium').then(() => true, () => false)) { launch(`chromium ${sh(u || 'about:blank')}`, 'Chromium'); return; }
  toast(['Chromium is not installed yet. ', el('button', { class: 'btn', onclick: () => openSoftware('chromium') }, 'Show it in Software')]);
}
