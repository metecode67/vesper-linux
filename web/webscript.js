// The scripts of a page in the Web window.  Its frame belongs to no site, and there a page's modules (<script type=module>, import) are not
// loaded, and "location" is not the page's address.  scriptParts() finds both in the text of a script; webModules() loads modules as a browser
// would, with the page's own requests, and hands them to the browser as blobs.  Both run in the frame, as text: they use nothing from outside.
const scriptParts = function () {
  const WORD = /[\w$\u0080-\uffff\\]+/y, FROM = /(?:[\s\w$\u0080-\uffff,{}*]|\/\*[^]*?\*\/|\/\/[^\n]*|(["'])[^"'\n]*\1(?=\s*(?:as|[,}])))*?(?<![\w$])from\s*(["'])([^"'\n]*)\2/y, OUT = /\s*(?:\*(?:\s*as\s+[\w$\u0080-\uffff]+)?|\{[^}]*\})\s*from\s*(["'])([^"'\n]*)\1/y, BARE = /(["'])([^"'\n]*)\1/y, KIND = /\s*(?:with|assert)\s*\{\s*["']?type["']?\s*:\s*["'](\w+)["']\s*,?\s*\}/y;
  const BEFORE = new Set('return typeof instanceof in of new delete void throw case do else yield await default extends'.split(' ')), ROOT = new Set(['window', 'document', 'self', 'globalThis', 'top', 'parent']);
  // -> [{ s, e, how, name, kind }], in order.  how: from (the text s to e is the address of a module), import (a call of it), meta, place, to (location =), field ({ location })
  const scan = (src, module) => {
    const out = [], n = src.length, open = [], bare = [], own = []; let i = 0, last = '', value = false, bound = false, next = -1;          // last: the last piece; value: did something end there that / would divide?
    // "location" is a name of the script's own: in the block that comes next, or in the one around this place
    const binds = (how, from) => { if (how === 'next') { next = from; return; } let k = open.length - 1; if (how === 'var') while (k >= 0 && !open[k].body) k--; if (k < 0) bound = true; else open[k].own = true; };
    const at = (re, k) => { re.lastIndex = k; return re.exec(src); }, blank = k => { for (; ;) { while (k < n && /\s/.test(src[k])) k++; if (src[k] === '/' && src[k + 1] === '*') { k = src.indexOf('*/', k + 2); if (k < 0) return n; k += 2; } else if (src[k] === '/' && src[k + 1] === '/') { k = src.indexOf('\n', k); if (k < 0) return n; } else return k; } };
    const text = q => { for (i++; i < n; i++) if (src[i] === '\\') i++; else if (src[i] === q) { i++; return; } }, tick = () => { for (; i < n; i++) if (src[i] === '\\') i++; else if (src[i] === '`') { i++; return; } else if (src[i] === '$' && src[i + 1] === '{') { i += 2; open.push({ c: '`' }); last = '{'; value = false; return; } };
    const string = (m, k, how) => { const e = m.index + m[0].length, name = m[k], s = e - 1 - name.length, t = at(KIND, e); out.push({ s, e: e - 1, how, name, kind: t ? t[1] : '' }); i = e; last = '"'; value = true; };
    let old = '', older = '', group = '';                               // the two words or signs before the last one
    while (i < n) {
      const c = src[i]; if (c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === '\u2028' || c === '\u2029' || c === '\u00a0' || c === '\ufeff') { i++; continue; }
      if (c === '/') {
        if (src[i + 1] === '/') { i = src.indexOf('\n', i); if (i < 0) break; continue; } if (src[i + 1] === '*') { i = src.indexOf('*/', i + 2); if (i < 0) break; i += 2; continue; }
        if (!value) { let set = false; for (i++; i < n && src[i] !== '\n'; i++) if (src[i] === '\\') i++; else if (src[i] === '[') set = true; else if (src[i] === ']') set = false; else if (src[i] === '/' && !set) { i++; break; } while (/[a-z]/.test(src[i] || '')) i++; value = true; } else { i++; value = false; }
        older = old; old = last; last = '/'; continue;
      }
      if (c === '"' || c === "'") { text(c); older = old; old = last; last = '"'; value = true; continue; }
      if (c === '`') { i++; older = old; old = last; last = '"'; value = true; tick(); continue; }
      const w = at(WORD, i);
      if (w) {
        const id = w[0], s = i, e = i + id.length, free = last !== '.' && !(last === '?.'); i = e;
        if (free && id === 'import') {
          const k = blank(e); if (src[k] === '(' && src[blank(k + 1)] !== ')') { out.push({ s, e: k + 1, how: 'import' }); i = k; older = old; old = last; last = 'import'; value = true; continue; }
          if (src[k] === '.') { const m = /\.\s*meta\b/y; m.lastIndex = k; const x = m.exec(src); if (x) { i = k + x[0].length; out.push({ s, e: i, how: 'meta' }); older = old; old = last; last = 'meta'; value = true; continue; } }
          else if (module && !open.length) { const x = at(BARE, k), y = !x && at(FROM, k); if (x || y) { string(x || y, x ? 2 : 3, 'from'); continue; } }
        } else if (free && module && id === 'export' && !open.length) { const x = at(OUT, e); if (x) { string(x, 2, 'from'); continue; } }
        else if (id === 'location' && src[blank(e)] !== '(') {
          const k = blank(e), c = src[k], to = c === '=' && src[k + 1] !== '=' && src[k + 1] !== '>', from = !free && ROOT.has(old) && older !== '.' && older !== '?.' ? start : -1;
          if (from >= 0) out.push({ s: from, e, how: to ? 'to' : 'place' });
          else if (free) {
            if (/^(var|let|const|function|class|import|as)$/.test(last)) binds(last === 'var' ? 'var' : ''); else if (c === '=' && src[k + 1] === '>') binds(src[blank(k + 2)] === '{' ? 'next' : '', s); const o = open[open.length - 1];
            if ((last === '{' || last === ',') && c === ':' && o && o.c === '{') ; else if (c === ':' && last === 'case') bare.push({ s, e, how: 'place' });
            else { if (o && (last === '{' || last === ',' || last === '(' || last === '...') && (c === ',' || c === '}' || c === ')' || to)) (o.has ||= []).push(open.length); bare.push({ s, e, how: to ? 'to' : o && o.c === '{' && !o.block && (last === '{' || last === ',') && (c === ',' || c === '}') ? 'field' : 'place' }); }
          }
        }
        if (free || last !== '.') { if (ROOT.has(id)) start = s; } older = old; old = last; last = id; value = !(free && BEFORE.has(id)); continue;
      }
      i++;
      if (c === '(' || c === '[' || c === '{') { open.push({ c, at: c === '{' && next >= 0 ? next : i, own: c === '{' && next >= 0, body: c === '{' && (last === '=>' || last === ')' && !/^(if|while|for|with|switch|catch)$/.test(group)), word: last, block: c === '{' && (value || last === ';' || last === '=>' || last === '{' || last === '}' || last === '' || last === ')' || /^(else|do|try|finally)$/.test(last)), decl: /^(var|let|const|catch|import)$/.test(last) ? last : '' }); if (c === '{') next = -1; value = false; }
      else if (c === ')' || c === ']' || c === '}') {
        const o = open.pop() || {}; if (o.own) own.push([o.at, i]); if (c === ')') group = o.word; if (c === '}' && o.c === '`') { older = old; old = last; last = '"'; value = true; tick(); continue; }
        value = c === '}' ? !o.block : !(c === ')' && /^(if|while|for|with)$/.test(o.word));
        if (o.has) { const k = blank(i), then = src[k] === '=' && src[k + 1] !== '=' ? src[k + 1] === '>' ? 'params' : 'takes' : src[k]; if (c === ')' && (then === 'params' || then === '{' && !/^(if|while|for|with|switch)$/.test(o.word))) binds(then === '{' || src[blank(k + 2)] === '{' ? 'next' : '', o.at); else if (c !== ')' && (o.decl || then === 'takes' && !open.length)) binds(o.decl === 'var' ? 'var' : ''); else if (c !== ')' && open.length) (open[open.length - 1].has ||= []).push(...o.has); }
        older = old; old = last; last = c; continue;
      } else value = false;
      if (c === '=' && src[i] === '>') { i++; older = old; old = last; last = '=>'; continue; } if (c === '?' && src[i] === '.' && !/\d/.test(src[i + 1] || '')) { i++; older = old; old = last; last = '?.'; continue; } if (c === '.' && src[i] === '.' && src[i + 1] === '.') { i += 2; older = old; old = last; last = '...'; continue; }
      if ((c === '+' || c === '-') && src[i] === c) { i++; value = old !== '' && /[\w$)\]]$/.test(last); } older = old; old = last; last = c;
    }
    if (!bound) { own.sort((a, b) => a[0] - b[0]); let k = 0, end = -1; for (const x of bare) { while (k < own.length && own[k][0] <= x.s) end = Math.max(end, own[k++][1]); if (x.e > end) out.push(x); } } return out.sort((a, b) => a.s - b.s);
  };
  let start = -1;
  // what a script says about its address goes to the page's; "import" of a script that is no module, too.  own: the text of its own address
  const placed = (src, own) => { if (!/\blocation\b|\bimport\b/.test(src)) return src; const l = scan(src, false); let r = '', at = 0; for (const x of l) { r += src.slice(at, x.s) + (x.how === 'import' ? `__vesper.import(${own},` : x.how === 'to' ? '__place.href' : x.how === 'field' ? 'location:__place' : x.how === 'place' ? '__place' : src.slice(x.s, x.e)); at = x.e; } return r + src.slice(at); };
  return { scan, placed };
};

// get(url) -> { text, url }: a script as the page may read it.  A module becomes a blob in which the addresses of others are those of their blobs.
const webModules = function (get) {
  const S = scriptParts(), doc = document, q = JSON.stringify, loads = new Map(), metas = new Map(), url = /^(?:\.{0,2}\/|[a-z][\w+.-]*:)/i; let map, maps = -1;
  const readMaps = () => {
    const l = doc.querySelectorAll('script[type=importmap]:not([data-vesper])'); if (l.length === maps) return; maps = l.length; map = { imports: {}, scopes: {} };
    const fix = o => { const r = {}; for (const [k, v] of Object.entries(o || {})) try { r[url.test(k) ? new URL(k, doc.baseURI).href : k] = new URL(v, doc.baseURI).href; } catch {} return r; };
    for (const e of l) try { const m = JSON.parse(e.textContent); Object.assign(map.imports, fix(m.imports)); for (const [k, v] of Object.entries(m.scopes || {})) Object.assign(map.scopes[new URL(k, doc.baseURI).href] ||= {}, fix(v)); } catch {}
  };
  const look = (t, k) => { if (Object.hasOwn(t, k)) return t[k]; let best = ''; for (const p in t) if (p.endsWith('/') && k.startsWith(p) && p.length > best.length) best = p; return best && new URL(k.slice(best.length), t[best]).href; };
  const resolve = (name, base) => {
    readMaps(); let k = name; if (url.test(name)) try { k = new URL(name, base).href; } catch {}
    for (const s of Object.keys(map.scopes).sort((a, b) => b.length - a.length)) if (base === s || s.endsWith('/') && base.startsWith(s)) { const x = look(map.scopes[s], k); if (x) return x; }
    const x = look(map.imports, k); if (x) return x; if (!/^[a-z][\w+.-]*:/i.test(k)) throw new TypeError(`Failed to resolve module specifier "${name}"`); return k;
  };
  const make = (text, key, at, kind) => { const parts = kind ? [] : S.scan(text, true); for (const p of parts) if (p.how === 'from') p.to = resolve(p.name, at); return { text, key, at, kind, parts }; };
  const source = (u, kind = '') => { const k = kind + ' ' + u; let p = loads.get(k); if (!p) { loads.set(k, p = get(u).then(a => make(a.text, u, a.url, kind))); p.catch(() => loads.delete(k)); } return p; };
  const whole = async (m, seen = new Set()) => { if (seen.has(m) || m.blob) return; seen.add(m); await Promise.all(m.parts.map(async p => { if (p.how === 'from' && /^http/.test(p.to)) await whole(p.mod = await source(p.to, p.kind), seen); })); };
  const blob = m => {
    if (m.blob) return m.blob; if (m.busy) { m.loop = true; return m.key; } m.busy = true; let r = '', i = 0;       // of modules that need each other one keeps its address, and an import map says where that is
    for (const p of m.parts) { r += m.text.slice(i, p.s) + (p.how === 'from' ? (p.mod ? blob(p.mod) : p.to).replace(/[\\'"]/g, '\\$&') : p.how === 'import' ? `__vesper.import(${q(m.at)},` : p.how === 'meta' ? `__vesper.meta(${q(m.at)})` : p.how === 'to' ? '__place.href' : p.how === 'field' ? 'location:__place' : '__place'); i = p.e; }
    m.blob = URL.createObjectURL(new Blob([r + m.text.slice(i)], { type: { json: 'application/json', css: 'text/css' }[m.kind] || 'text/javascript' })); m.busy = false;
    if (m.loop) { const s = doc.createElement('script'); s.type = 'importmap'; s.dataset.vesper = ''; s.textContent = q({ imports: { [m.key]: m.blob } }); doc.head.append(s); s.remove(); } return m.blob;
  };
  const ready = async m => { m = await m; await whole(m); return blob(m); };
  return {
    source, ready, inline: async (text, at) => make(text, at, at, ''),
    async import(base, name, opt) { const u = resolve(String(name), base), kind = opt && (opt.with || opt.assert || {}).type || ''; if (!/^http/.test(u)) return import(u); const b = await ready(source(u, kind)); return kind ? import(b, { with: { type: kind } }) : import(b); },
    meta(at) { let m = metas.get(at); if (!m) metas.set(at, m = { url: at, resolve: name => resolve(String(name), at) }); return m; }
  };
};
