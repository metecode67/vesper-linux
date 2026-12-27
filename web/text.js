// Text as the editor keeps it: lines, undo, search, encodings, colours.  Knows nothing of the page, so tests/text.js can try it in Node.

// ------------------------------------------------------------- bytes and line ends, both of them kept as they were
const CHARSETS = { 'utf-8': 'UTF-8', 'utf-8-bom': 'UTF-8 with BOM', 'utf-16le': 'UTF-16 LE', 'utf-16be': 'UTF-16 BE', latin1: 'Windows-1252' }, EOLS = { '\n': 'Unix (LF)', '\r\n': 'Windows (CRLF)', '\r': 'Old Mac (CR)' };
// 128 to 159 in Windows-1252; the other bytes, and the five that have no sign there, stand for themselves
const HIGH = '€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8dŽ\x8f\x90‘’“”•–—˜™š›œ\x9džŸ';
function decodeText(b) {               // -> { text, code }.  What is no valid Unicode is read byte by byte, so nothing gets lost
  const code = b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? 'utf-8-bom' : b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : b[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : 'utf-8', skip = { 'utf-8-bom': 3, 'utf-16le': 2, 'utf-16be': 2 }[code] || 0;
  try { return { text: new TextDecoder(code.replace('-bom', ''), { fatal: true, ignoreBOM: true }).decode(b.subarray(skip)), code }; } catch {}
  let text = ''; for (let i = 0; i < b.length; i += 8192) text += String.fromCharCode.apply(null, b.subarray(i, i + 8192));
  return { text: text.replace(/[\x80-\x9f]/g, c => HIGH[c.charCodeAt(0) - 128]), code: 'latin1' };
}
function encodeText(text, code) {      // -> bytes, or null: this encoding does not have all the characters
  if (code === 'utf-8') return new TextEncoder().encode(text);
  if (code === 'utf-8-bom') return new TextEncoder().encode('\ufeff' + text);
  if (code === 'latin1') { const r = new Uint8Array(text.length); for (let i = 0; i < text.length; i++) { let c = text.charCodeAt(i); if (c > 255 || c > 127 && c < 160) { const h = HIGH.indexOf(text[i]); if (h < 0) return null; c = 128 + h; } r[i] = c; } return r; }
  const v = new DataView(new ArrayBuffer(text.length * 2 + 2)), le = code === 'utf-16le'; v.setUint16(0, 0xfeff, le);
  for (let i = 0; i < text.length; i++) v.setUint16(i * 2 + 2, text.charCodeAt(i), le);
  return new Uint8Array(v.buffer);
}
function splitText(text) {             // -> { lines, eol }.  With line ends of several kinds, \r stays where it is, as a character
  if (text.includes('\r')) {
    if (!text.includes('\n')) return { lines: text.split('\r'), eol: '\r' };
    const lines = text.split('\r\n'); if (lines.every(l => !l.includes('\n'))) return { lines, eol: '\r\n' };
  }
  return { lines: text.split('\n'), eol: '\n' };
}

// ------------------------------------------------------------- the text.  A place in it is { l: line, c: character }, both from 0
const isBefore = (a, b) => a.l < b.l || a.l === b.l && a.c < b.c, samePlace = (a, b) => a.l === b.l && a.c === b.c;
const swapRows = (a, i, j, m) => { if (m.length < 5000) { a.splice(i, j - i, ...m); return a; } return a.slice(0, i).concat(m, a.slice(j)); };
class TextDoc {
  constructor(lines = [''], eol = '\n', code = 'utf-8') {
    Object.assign(this, { lines, eol, code, undos: [], redos: [], ids: 0, floor: 0, kept: 0, forced: false, sel: { a: { l: 0, c: 0 }, h: { l: 0, c: 0 } }, lang: null, listeners: [] }); this.fresh();
  }
  get dirty() { return this.forced || (this.undos.length ? this.undos[this.undos.length - 1].id : this.floor) !== this.kept; }
  keep() { this.kept = this.undos.length ? this.undos[this.undos.length - 1].id : this.floor; this.forced = false; }
  get end() { const l = this.lines.length - 1; return { l, c: this.lines[l].length }; }
  put(p) { const l = Math.max(0, Math.min(p.l, this.lines.length - 1)); return { l, c: Math.max(0, Math.min(p.c, this.lines[l].length)) }; }
  rows(a, b) { if (a.l === b.l) return [this.lines[a.l].slice(a.c, b.c)]; const r = this.lines.slice(a.l, b.l + 1); r[0] = r[0].slice(a.c); r[r.length - 1] = r[r.length - 1].slice(0, b.c); return r; }
  text(a = { l: 0, c: 0 }, b = this.end) { return this.rows(a, b).join('\n'); }
  bytes() { return encodeText(this.lines.join(this.eol), this.code); }
  // the change itself -> where it ends
  swap(a, b, rows) {
    const l = this.lines, n = rows.length, first = l[a.l].slice(0, a.c), last = l[b.l].slice(b.c), end = { l: a.l + n - 1, c: (n === 1 ? a.c : 0) + rows[n - 1].length };
    if (n === 1 && a.l === b.l) l[a.l] = first + rows[0] + last; else { const m = rows.slice(); m[0] = first + m[0]; m[n - 1] += last; this.lines = swapRows(l, a.l, b.l + 1, m); }
    this.moved(a, b, end); for (const f of this.listeners) f(a, b, end); return end;
  }
  // from a to b now comes this.  kind: type, back, del, compose: such changes, one after the other, are taken back together
  edit(a, b, text, kind = '') {
    const rows = typeof text === 'string' ? text.split('\n') : text, was = this.rows(a, b), top = this.undos[this.undos.length - 1], now = Date.now(); if (rows.length === was.length && rows.every((r, i) => r === was[i])) return b;
    const sel = this.sel, end = this.swap(a, b, rows); this.redos = [];
    if (top && kind && top.kind === kind && top.id !== this.kept && now - top.t < 4000 && a.l === top.a.l && rows.length + was.length + top.now.length + top.was.length === 4) {
      const x = top.now[0]; let ok = true;
      if (kind === 'back' && samePlace(b, top.a)) { top.was[0] = was[0] + top.was[0]; top.a = a; }
      else if (kind === 'del' && samePlace(a, top.a)) { top.was[0] += was[0]; top.b = { l: a.l, c: top.b.c + was[0].length }; }
      else if (kind === 'compose' ? a.c >= top.a.c && b.l === top.e.l && b.c <= top.e.c : kind === 'type' && samePlace(a, top.e) && samePlace(a, b) && !(/\s$/.test(x) && /^\S/.test(rows[0]))) top.now[0] = x.slice(0, a.c - top.a.c) + rows[0] + x.slice(b.c - top.a.c);
      else ok = false;
      if (ok) { top.e = { l: top.a.l, c: top.a.c + top.now[0].length }; top.t = now; return end; }
    }
    this.undos.push({ a, b, e: end, was, now: rows.slice(), kind, sel, t: now, id: ++this.ids }); if (this.undos.length > 3000) this.floor = this.undos.shift().id;
    return end;
  }
  rest() { const t = this.undos[this.undos.length - 1]; if (t) t.t = 0; }     // what comes next is a change of its own
  undo() { const u = this.undos.pop(); if (!u) return false; u.after = this.sel; this.swap(u.a, u.e, u.was); this.redos.push(u); this.sel = u.sel; this.rest(); return true; }
  redo() { const u = this.redos.pop(); if (!u) return false; this.swap(u.a, u.b, u.now); u.t = 0; this.undos.push(u); this.sel = u.after || { a: u.e, h: u.e }; return true; }

  // ---- searching.  re comes from TextDoc.pattern(), and works line by line
  static pattern(q, { exact, word, re } = {}) {     // may throw: not a regular expression
    if (!q) return null; let s = re ? q : q.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'); if (word) s = `(?<![\\p{L}\\p{N}_])(?:${s})(?![\\p{L}\\p{N}_])`;
    try { return new RegExp(s, exact ? 'gu' : 'giu'); } catch (e) { if (word) throw e; return new RegExp(s, exact ? 'g' : 'gi'); }
  }
  hits(re, l, from = 0) { const s = this.lines[l], r = []; re.lastIndex = from; for (let m; (m = re.exec(s));) { if (m[0]) r.push([m.index, m.index + m[0].length]); else if (++re.lastIndex > s.length) break; } return r; }
  find(re, p, back) {                  // the next one from p on, or the one before p; starts again at the other end
    const n = this.lines.length;
    for (let i = 0; i <= n; i++) {
      const l = (p.l + (back ? n - i % n : i)) % n, h = this.hits(re, l), k = back ? h.filter(x => i === 0 ? x[1] <= p.c : i < n || x[1] > p.c).pop() : h.find(x => i === 0 ? x[0] >= p.c : i < n || x[0] < p.c);
      if (k) return { a: { l, c: k[0] }, b: { l, c: k[1] } };
    }
    return null;
  }
  count(re, at, most = 100000) {       // -> { n: how many, k: which of them starts at this place }
    let n = 0, k = 0; for (let l = 0; l < this.lines.length && n < most; l++) for (const h of this.hits(re, l)) { n++; if (at && l === at.l && h[0] === at.c) k = n; }
    return { n, k };
  }
  replace(re, by, a, plain) {          // one, that starts at a -> where it ends
    const s = this.lines[a.l]; re.lastIndex = a.c; const m = re.exec(s); if (!m || m.index !== a.c) return null;
    return this.edit(a, { l: a.l, c: a.c + m[0].length }, plain ? by : TextDoc.fill(by, m));
  }
  static fill(by, m) { return by.replace(/\\([nt\\])|\$(\$|&|\d{1,2}|<\w+>)/g, (_, e, d) => e ? { n: '\n', t: '\t', '\\': '\\' }[e] : d === '$' ? '$' : d === '&' ? m[0] : d[0] === '<' ? (m.groups || {})[d.slice(1, -1)] ?? '' : m[+d] ?? ''); }
  replaceAll(re, by, plain) {          // as one change -> how many
    let n = 0, first = -1, last = 0; const out = [];
    for (let l = 0; l < this.lines.length; l++) {
      const s = this.lines[l], h = this.hits(re, l); if (!h.length) { if (first >= 0) out.push(s); continue; }
      let r = '', at = 0; for (const [x, y] of h) { if (plain) r += s.slice(at, x) + by; else { re.lastIndex = x; r += s.slice(at, x) + TextDoc.fill(by, re.exec(s)); } at = y; }
      if (first < 0) first = l; n += h.length; for (const x of (r + s.slice(at)).split('\n')) out.push(x); last = out.length;
    }
    if (n) { out.length = last; let to = first; for (let l = this.lines.length - 1; l >= first; l--) if (this.hits(re, l).length) { to = l; break; } this.edit({ l: first, c: 0 }, { l: to, c: this.lines[to].length }, out); }
    return n;
  }

  // ---- colours: each line starts in a state (inside of a comment, say).  [0, upto) is known, and what is in tail still fits together
  fresh() { this.states = [0]; this.upto = 1; this.tail = null; }
  moved(a, b, end) {
    if (!this.lang) return; const d = end.l - b.l, t = this.tail;
    if (d) this.states = swapRows(this.states, a.l + 1, b.l + 1, new Array(end.l - a.l).fill(0));
    if (t && t.to > b.l + 1) { t.from = Math.max(t.from, b.l + 1) + d; t.to += d; } else if (t && t.to > a.l) this.tail = null;
    if (this.upto > a.l + 1) { if (!this.tail && this.upto > b.l + 1) this.tail = { from: b.l + 1 + d, to: this.upto + d }; this.upto = a.l + 1; }
  }
  // work out the states up to this line, or for so many ms -> done?
  learn(to, ms = Infinity) {
    const L = this.lang, n = Math.min(to + 1, this.lines.length), stop = performance.now() + ms; if (!L || L.flat) return true;
    while (this.upto < n) {
      const i = this.upto, s = L.after(this.lines[i - 1], this.states[i - 1]), t = this.tail;
      if (t && i >= t.from) { if (i < t.to && this.states[i] === s) { this.upto = t.to; this.tail = null; continue; } if (i + 1 >= t.to) this.tail = null; else t.from = i + 1; }
      this.states[i] = s; this.upto = i + 1; if (!(i & 255) && performance.now() > stop) return this.upto >= n;
    }
    return true;
  }
  colours(l) { return this.lang ? this.lang.line(this.lines[l], this.upto > l ? this.states[l] : 0) : null; }     // [end, class, end, class...]
}

// ------------------------------------------------------------- languages
// A language is a list of modes, mode 0 to begin with, each a list of rules: [class, expression, the mode after it, the language in there].
// Classes: c comment, s string, k keyword, n number, t type or constant, f function, p directive, a name of a setting, v variable, w a word to look up
class Lang {
  constructor(o) { Object.assign(this, { kw: '', ty: '', comment: null, caps: false }, o); this.words = new Map([...this.ty.split(' ').map(w => [w, 't']), ...this.kw.split(' ').map(w => [w, 'k'])]); this.flat = this.modes.length < 2 && !this.here; this.res = this.modes.map(m => new RegExp(m.map(r => `(${r[1]})`).join('|'), this.ci ? 'gi' : 'g')); }
  static here = [];                    // the words that end a <<WORD
  line(s, state, out = []) {           // colours, and what the next line starts with
    if (s.length > 20000) { this.next = state; return out; }
    if (state >= 4096) { const end = s.trim() === Lang.here[state >> 12]; this.next = end ? state & 63 : state; out.push(s.length, end ? 'k' : 's'); return out; }
    let m = state & 63, inner = state >> 6, p = 0, wait = 0;
    while (p <= s.length) {
      const re = this.res[m], rules = this.modes[m], sub = rules.lang; re.lastIndex = p; const x = re.exec(s);
      if (sub) { const L = langs(sub), to = x ? x.index : s.length, o = []; L.line(s.slice(p, to), inner, o); inner = L.next & 63; for (let i = 0; i < o.length; i += 2) out.push(o[i] + p, o[i + 1]); }
      if (!x || p === s.length && !x[0]) break;
      let k = 1; while (x[k] === undefined) k++; const r = rules[k - 1], e = x.index + x[0].length; let c = r[0];
      if (x.index > p) out.push(x.index, '');
      if (c === 'w') { const w = this.ci ? x[0].toLowerCase() : x[0]; c = this.words.get(w) || (s[e] === '(' ? 'f' : this.caps && /^[A-Z]\w*[a-z]/.test(w) ? 't' : ''); }
      else if (c === 'h') { c = 'k'; const w = /(\w+)\W*$/.exec(x[0])[1]; let i = Lang.here.indexOf(w); if (i < 0) i = Lang.here[0] === undefined ? (Lang.here.push(''), Lang.here.push(w) - 1) : Lang.here.push(w) - 1; wait = i; }
      out.push(e, c); if (r[2] !== undefined) { m = r[2]; inner = 0; } if (e === p && r[2] === undefined) p++; else p = e;
    }
    this.next = wait ? wait << 12 | m : m | inner << 6; return out;
  }
  after(s, state) { if (!state && this.hint && !this.hint.test(s)) return 0; this.line(s, state); return this.next; }
}
const langs = (() => {
  const str = q => q.split('').map(c => `${c}(?:[^${c}\\\\]|\\\\.)*${c}?`).join('|'), num = '\\b(?:0[xX][\\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\\d[\\d_]*(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)\\w*\\b', word = '[A-Za-z_$\\u00c0-\\uffff][\\w$\\u00c0-\\uffff]*', until = (c, e, to = 0) => [[c, `.*?${e}`, to], [c, '.+']];
  const curly = (kw, ty = '', o = {}) => ({ kw, ty, comment: '//', caps: true, hint: /\/\*|`/, modes: [[...(o.first || []), ['c', '\\/\\*', 1], ['c', '\\/\\/.*'], ...(o.tick ? [['s', '`', 2]] : []), ['s', str(o.quotes || `"'`)], ['n', num], ...(o.more || []), ['w', word]], until('c', '\\*\\/'), ...(o.tick ? [[['s', '(?:[^`\\\\]|\\\\.)*`', 0], ['s', '.+']]] : [])] });
  const hash = (kw, ty = '', more = [], o = {}) => ({ kw, ty, comment: '#', modes: [[['c', '#.*'], ...more, ['s', str(`"'`)], ['n', num], ['w', word]]], ...o });
  const C = 'auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while', CTY = 'NULL true false bool size_t ssize_t FILE int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t u8 u16 u32 u64 s8 s16 s32 s64 uintptr_t intptr_t off_t pid_t', JS = 'async await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new of return set static super switch this throw try typeof var void while with yield', JTY = 'true false null undefined NaN Infinity console document window globalThis';
  const setting = [['s', str(`"'`)], ['n', num], ['k', '\\b(?:true|false|yes|no|on|off|null|none)\\b']];
  const src = {
    c: () => curly(C, CTY, { first: [['p', '^\\s*#\\s*\\w+(?:\\s*<[^>]*>)?']] }),
    cpp: () => curly(C + ' alignas alignof asm catch class concept consteval constexpr constinit co_await co_return co_yield decltype delete explicit export final friend mutable namespace new noexcept operator override private protected public requires static_assert static_cast dynamic_cast reinterpret_cast const_cast template this thread_local throw try typeid typename using virtual', CTY + ' nullptr std string vector wchar_t', { first: [['p', '^\\s*#\\s*\\w+(?:\\s*<[^>]*>)?']] }),
    js: () => curly(JS, JTY, { tick: true, more: [['s', '(?<=(?:^|[=(,:;!&|?{}\\[+*%<>~^-]|\\breturn)\\s*)\\/(?![*/])(?:[^\\\\/\\[]|\\\\.|\\[(?:[^\\]\\\\]|\\\\.)*\\])+\\/\\w*']] }),
    ts: () => curly(JS + ' abstract as declare enum implements interface is keyof namespace private protected public readonly satisfies type', JTY + ' any boolean never number object string symbol unknown', { tick: true, first: [['p', '@\\w+']] }),
    java: () => curly('abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public record return sealed short static strictfp super switch synchronized this throw throws transient try var void volatile while yield', 'true false null', { first: [['s', '"""', 2], ['p', '@\\w+']] }),
    cs: () => curly('abstract as async await base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern finally fixed float for foreach get goto if implicit in int interface internal is lock long namespace new object operator out override params partial private protected public readonly record ref return sbyte sealed set short sizeof stackalloc static string struct switch this throw try typeof uint ulong unchecked unsafe ushort using var virtual void volatile where while yield', 'true false null', { first: [['p', '^\\s*#\\w+']] }),
    go: () => curly('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var', 'true false nil iota append cap close copy delete len make new panic print println recover bool byte error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr any', { tick: true }),
    rust: () => curly('as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type union unsafe use where while', 'true false bool char f32 f64 i8 i16 i32 i64 i128 isize str u8 u16 u32 u64 u128 usize Some None Ok Err', { quotes: '"', first: [['p', '#!?\\[[^\\]]*\\]?']], more: [['s', "'(?:[^'\\\\]|\\\\.[^']*)'"], ['v', "'\\w+"], ['f', '\\w+!(?=[\\s(\\[{])']] }),
    kotlin: () => curly('abstract actual annotation as break by catch class companion const constructor continue crossinline data do else enum expect external final finally for fun get if import in infix init inline inner interface internal is lateinit noinline object open operator out override package private protected public reified return sealed set super suspend tailrec this throw try typealias val var vararg when where while', 'true false null', { first: [['s', '"""', 2], ['p', '@\\w+']] }),
    swift: () => curly('actor as async await break case catch class continue default defer deinit do else enum extension fallthrough fileprivate final for func guard if import in indirect init inout internal is lazy let mutating open operator override private protocol public repeat rethrows return self Self static struct subscript super switch throw throws try typealias unowned var weak where while', 'true false nil', { quotes: '"', first: [['s', '"""', 2], ['p', '[@#]\\w+']] }),
    php: () => curly('abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enum extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new or print private protected public readonly require require_once return static switch throw trait try unset use var while xor yield', 'true false null self parent', { first: [['p', '<\\?(?:php|=)?|\\?>'], ['v', '\\$\\w+'], ['c', '#(?!\\[).*']] }),
    python: () => hash('and as assert async await break case class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return try while with yield', 'True False None self cls int str float bool list dict set tuple bytes object type print len range open super isinstance enumerate zip map filter sorted reversed sum min max abs any all Exception ValueError TypeError KeyError', [['p', '^\\s*@[\\w.]+'], ['s', '\\b[rRbBfFuU]{0,2}"""|"""', 1], ['s', "\\b[rRbBfFuU]{0,2}'''|'''", 2]], { hint: /"""|'''/, caps: true, more: 1 }),
    sh: () => hash('if then else elif fi for while until do done case esac in function select time return exit break continue local export readonly declare typeset unset shift eval exec source set trap', 'echo printf read cd test alias true false', [], { here: true, hint: /["'`]|<</, modes: [[['c', '(?<![^\\s;(])#.*'], ['h', '<<-?\\s*(?:"\\w+"|\'\\w+\'|\\\\?[A-Za-z_]\\w*)'], ['s', '\\\\.'], ['s', '"(?:[^"\\\\]|\\\\.)*"'], ['s', '"', 1], ['s', "'[^']*'"], ['s', "'", 2], ['v', '\\$(?:\\{[^}]*\\}|\\w+|[@#?*!$-])'], ['a', '\\b[A-Za-z_]\\w*(?=\\+?=)'], ['n', '\\b\\d+\\b'], ['w', '[\\w-]+']], [['s', '(?:[^"\\\\]|\\\\.)*"', 0], ['s', '.+']], until('s', "'")] }),
    lua: () => ({ kw: 'and break do else elseif end for function goto if in local not or repeat return then until while', ty: 'true false nil self print pairs ipairs require string table math io os type tostring tonumber', comment: '--', hint: /\[=*\[/, modes: [[['c', '--\\[=*\\[', 1], ['c', '--.*'], ['s', '\\[=*\\[', 2], ['s', str(`"'`)], ['n', num], ['w', word]], until('c', '\\]=*\\]'), until('s', '\\]=*\\]')] }),
    ruby: () => hash('BEGIN END alias and begin break case class def defined do else elsif end ensure for if in module next not or redo rescue retry return self super then undef unless until when while yield require attr_reader attr_writer attr_accessor puts', 'true false nil', [['v', '[@$]{1,2}\\w+'], ['t', '(?<![:\\w]):\\w+']], { caps: true }),
    perl: () => hash('and cmp continue do else elsif eq for foreach ge gt if last le lt my ne next no not or our package print printf redo require return say sub undef unless until use while xor', '', [['v', '[$@%][\\w:]+|\\$.']]),
    nix: () => ({ kw: 'assert else if in inherit let or rec then with', ty: 'true false null import builtins map', comment: '#', hint: /\/\*|''/, modes: [[['c', '#.*'], ['c', '\\/\\*', 1], ['s', "''", 2], ['s', str('"')], ['a', '[\\w.-]+(?=\\s*=[^=])'], ['n', num], ['w', "[A-Za-z_][\\w'-]*"]], until('c', '\\*\\/'), until('s', "''(?![$'])")] }),
    sql: () => ({ kw: 'add all alter and as asc begin between by cascade case check column commit constraint create cross database default delete desc distinct drop else end except exists explain foreign from full group having if in index inner insert intersect into is join key left like limit natural not null offset on or order outer pragma primary references replace returning right rollback select set table temp then to transaction trigger union unique update using vacuum values view virtual when where with', ty: 'bigint blob boolean char date datetime decimal double float int integer numeric real serial smallint text time timestamp varchar count sum avg min max coalesce', ci: true, comment: '--', hint: /\/\*/, modes: [[['c', '--.*'], ['c', '\\/\\*', 1], ['s', `'(?:[^']|'')*'?|"[^"]*"?`], ['n', num], ['w', word]], until('c', '\\*\\/')] }),
    css: () => ({ comment: ['/* ', ' */'], hint: /\/\*/, modes: [[['c', '\\/\\*', 1], ['c', '^\\s*\\/\\/.*'], ['s', str(`"'`)], ['k', '@[\\w-]+|!important'], ['n', '#[\\da-fA-F]{3,8}\\b|-?(?:\\d*\\.)?\\d+(?:%|[a-z]+)?'], ['v', '--[\\w-]+|\\$[\\w-]+'], ['a', '[\\w-]+(?=\\s*:\\s)'], ['f', '[\\w-]+(?=\\()'], ['t', '[.#][\\w-]+|::?[\\w-]+']], until('c', '\\*\\/')] }),
    html: () => ({ comment: ['<!-- ', ' -->'], hint: /</, modes: [[['c', '<!--', 1], ['p', '<[!?][^>]*>?'], ['k', '<script\\b', 3], ['k', '<style\\b', 5], ['k', '<\\/?[\\w:.-]+', 2], ['t', '&#?\\w+;']], until('c', '-->'), ...[0, 4, 'js', 6, 'css'].map(to => typeof to === 'string' ? Object.assign([['k', `<\\/${to === 'js' ? 'script' : 'style'}`, 2]], { lang: to }) : [['k', '\\/>', 0], ['k', '>', to], ['s', `"[^"]*"?|'[^']*'?`], ['a', '[^\\s=>"\'/]+(?=\\s*=)'], ['a', '[^\\s=>"\'/]+']])] }),
    json: () => ({ comment: '//', modes: [[['a', '"(?:[^"\\\\]|\\\\.)*"(?=\\s*:)'], ['s', str('"')], ['n', '-?' + num], ['k', '\\b(?:true|false|null)\\b'], ['c', '\\/\\/.*']]] }),
    yaml: () => ({ comment: '#', modes: [[['c', '(?<!\\S)#.*'], ['p', '^(?:---|\\.\\.\\.)|(?<!\\S)[&*!][\\w!-]+'], ['a', '^\\s*(?:- +)*(?:"[^"]*"|[^\\s#:\'"&*!-][^:#]*?)(?=\\s*:(?:\\s|$))'], ...setting]] }),
    conf: () => ({ comment: '#', modes: [[['c', '^\\s*[#;].*|(?<=\\s)#.*'], ['k', '^\\s*\\[.*\\]'], ['a', '^\\s*[\\w.@%/"-]+(?:\\[\\w+\\])?(?=\\s*[=:])'], ...setting]] }),
    make: () => ({ comment: '#', modes: [[['c', '#.*'], ['v', '\\$(?:\\([^)]*\\)|\\{[^}]*\\}|.)'], ['k', '^\\s*-?(?:ifeq|ifneq|ifdef|ifndef|else|endif|include|export|define|endef|override)\\b'], ['a', '^\\s*[\\w.-]+(?=\\s*[:+?!]*=)'], ['f', '^[^\\s:=#][^:=#]*(?=:)'], ['s', str(`"'`)]]] }),
    docker: () => hash('from run cmd label maintainer expose env add copy entrypoint volume user workdir arg onbuild stopsignal healthcheck shell as', '', [['v', '\\$(?:\\{[^}]*\\}|\\w+)']], { ci: true }),
    cmake: () => hash('if elseif else endif foreach endforeach while endwhile function endfunction macro endmacro return set include project option', 'ON OFF TRUE FALSE', [['v', '\\$\\{[^}]*\\}']]),
    md: () => ({ comment: ['<!-- ', ' -->'], hint: /```|~~~|<!--/, modes: [[['k', '^#{1,6}\\s.*|^(?:=+|-{3,})\\s*$'], ['s', '^\\s*(?:```|~~~).*', 1], ['c', '<!--', 2], ['c', '^\\s*>.*'], ['p', '^\\s*(?:[-*+]|\\d+[.)])(?=\\s)'], ['s', '`[^`]+`'], ['t', '\\*\\*[^*]+\\*\\*|__[^_]+__'], ['f', '!?\\[[^\\]]*\\]\\([^)]*\\)|https?:\\/\\/[^\\s)>]+']], [['s', '^\\s*(?:```|~~~)\\s*$', 0], ['s', '.+']], until('c', '-->')] }),
    diff: () => ({ modes: [[['p', '^(?:diff|index|---|\\+\\+\\+|new file|deleted file|similarity|rename|old mode|new mode).*'], ['k', '^@@.*'], ['i', '^\\+.*'], ['d', '^-.*']]] }),
    asm: () => ({ kw: 'section global extern bits default rel org equ times align', ty: 'db dw dd dq resb resw resd resq byte word dword qword rax rbx rcx rdx rsi rdi rsp rbp eax ebx ecx edx esi edi esp ebp al bl cl dl r8 r9 r10 r11 r12 r13 r14 r15', ci: true, comment: ';', modes: [[['c', '[;#].*'], ['p', '^\\s*[.%]\\w+'], ['f', '^\\s*[\\w.$@]+:'], ['s', str(`"'`)], ['n', num], ['w', '%?[\\w.]+']]] }),
    vim: () => ({ kw: 'if else elseif endif for endfor while endwhile function endfunction return let set call execute autocmd augroup command map nmap imap vmap nnoremap inoremap vnoremap noremap syntax highlight colorscheme filetype plugin on off', comment: '" ', modes: [[['c', '^\\s*".*'], ['s', str(`"'`)], ['v', '\\b[gbwtslav]:\\w+'], ['n', num], ['w', word]]] }),
    lisp: () => ({ kw: 'define lambda let let* letrec if cond else case when unless begin do defun defmacro defvar defcustom setq progn quote and or not loop while dolist require provide interactive', ty: 'nil t', comment: ';;', modes: [[['c', ';.*'], ['s', '"(?:[^"\\\\]|\\\\.)*"?'], ['t', "#[tf]\\b|(?<=[\\s(]):[\\w-]+|'[\\w*-]+"], ['n', num], ['w', '[\\w*+<>=!?/-]+']]] }),
    hs: () => ({ kw: 'case class data default deriving do else foldr if import in infix infixl infixr instance let module newtype of qualified then type where', comment: '--', caps: true, hint: /\{-/, modes: [[['c', '\\{-', 1], ['c', '--.*'], ['s', '"(?:[^"\\\\]|\\\\.)*"?'], ['n', num], ['w', "[A-Za-z_][\\w']*"]], until('c', '-\\}')] }),
  };
  const done = {}; return k => { if (!src[k]) return null; if (!done[k]) { const o = src[k](); o.key = k; if (['java', 'kotlin', 'swift'].includes(k)) { o.modes.push(until('s', '"""')); o.hint = /\/\*|"""/; } if (k === 'python') o.modes.push(until('s', '"""'), until('s', "'''")); done[k] = new Lang(o); } return done[k]; };
})();
const LANGNAMES = { asm: 'Assembler', c: 'C', cs: 'C#', cpp: 'C++', cmake: 'CMake', css: 'CSS', diff: 'Diff', docker: 'Dockerfile', go: 'Go', hs: 'Haskell', html: 'HTML and XML', java: 'Java', js: 'JavaScript', json: 'JSON', kotlin: 'Kotlin', lisp: 'Lisp', lua: 'Lua', make: 'Makefile', md: 'Markdown', nix: 'Nix', perl: 'Perl', php: 'PHP', python: 'Python', ruby: 'Ruby', rust: 'Rust', conf: 'Settings', sh: 'Shell', sql: 'SQL', swift: 'Swift', ts: 'TypeScript', vim: 'Vim', yaml: 'YAML' };
const LANGEXT = { c: 'c h', cpp: 'cc cpp cxx hpp hh hxx ino', js: 'js mjs cjs jsx', ts: 'ts tsx mts', java: 'java gradle groovy scala dart', cs: 'cs', go: 'go', rust: 'rs', kotlin: 'kt kts', swift: 'swift', php: 'php', python: 'py pyw pyi', sh: 'sh bash zsh ash ebuild', lua: 'lua', ruby: 'rb', perl: 'pl pm', nix: 'nix', sql: 'sql', css: 'css scss less', html: 'html htm xhtml xml svg rc plist xsl ui', json: 'json jsonc webmanifest', yaml: 'yaml yml', conf: 'ini conf cfg toml properties desktop service rules lock env theme', make: 'mk mak', cmake: 'cmake', md: 'md markdown', diff: 'diff patch', docker: 'dockerfile', asm: 'asm s nasm', vim: 'vim', lisp: 'el lisp scm clj cl', hs: 'hs' };
const langByExt = {}; for (const [k, v] of Object.entries(LANGEXT)) for (const e of v.split(' ')) langByExt[e] = k;
// which language a file is in, by its name, or by its first line
function langOf(path, first = '') {
  const n = path.split('/').pop(), x = /\.([^.]+)$/.exec(n), e = x && langByExt[x[1].toLowerCase()]; if (n === 'CMakeLists.txt') return 'cmake'; if (e && !(e === 'html' && x[1] === 'rc' && !/^\s*</.test(first))) return e;
  if (/^(GNU)?makefile/i.test(n)) return 'make'; if (/^(Docker|Container)file/.test(n)) return 'docker'; if (/^\.?(bash|zsh|profile|ash)|^(APK|PKG)BUILD$|^profile$/.test(n)) return 'sh'; if (/^\.?vimrc$/.test(n)) return 'vim';
  const m = /^#!.*?\b(python|bash|dash|ash|zsh|sh|lua|node|qjs|perl|ruby)/.exec(first); if (m) return { python: 'python', lua: 'lua', node: 'js', qjs: 'js', perl: 'perl', ruby: 'ruby' }[m[1]] || 'sh';
  if (/^<\?xml|^<!doctype html|^<html/i.test(first)) return 'html'; if (/^(diff --git|--- |Index: )/.test(first)) return 'diff'; if (!x && /^\/etc\//.test(path) || /^\.\w*(rc|config|ignore|attributes)$/.test(n)) return 'conf';
  return null;
}

// ------------------------------------------------------------- how wide it is, in columns
const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]|[\ud83c-\ud83e\ud840-\ud87f][\udc00-\udfff]/, NONE = /^[\p{M}\u200b-\u200f\ufe00-\ufe0f]/u, PLAIN = /^[\x20-\x7e]*$/;
const widthOf = (s, i, x, tab) => { const c = s.charCodeAt(i); if (c === 9) return tab - x % tab; if (c < 0x300) return 1; const p = s.slice(i, i + 2); return NONE.test(p) ? 0 : WIDE.test(c >= 0xd800 && c < 0xdc00 ? p : p[0]) ? 2 : 1; };
const stepOf = (s, i) => { const c = s.charCodeAt(i); return c >= 0xd800 && c < 0xdc00 && i + 1 < s.length ? 2 : 1; };
function columnOf(s, c, tab) { if (PLAIN.test(s)) return c; let x = 0; for (let i = 0; i < c; i += stepOf(s, i)) x += widthOf(s, i, x, tab); return x; }
function placeOf(s, col, tab) { if (PLAIN.test(s)) return Math.min(col, s.length); let x = 0, i = 0; while (i < s.length) { const w = widthOf(s, i, x, tab); if (x + w / 2 > col) break; x += w; i += stepOf(s, i); } while (i < s.length && i && widthOf(s, i, x, tab) === 0) i += stepOf(s, i); return i; }
// where a line that is too long goes on in a new row: after a space, if there is one
function breaksOf(s, cols, tab) {
  if (s.length <= cols && (s.length * tab <= cols || PLAIN.test(s))) return null;
  const r = []; let x = 0, from = 0, word = 0, wx = 0;
  for (let i = 0; i < s.length;) {
    const c = s.charCodeAt(i), n = c < 0x300 ? 1 : stepOf(s, i), w = c > 31 && c < 0x300 ? 1 : widthOf(s, i, x, tab);
    if (c === 32 || c === 9) { x += w; i += n; word = i; wx = x; continue; }
    if (x + w > cols && i > from) { if (word > from) { from = word; x -= wx; } else { from = i; x = 0; } r.push(from); word = from; wx = 0; continue; }
    x += w; i += n;
  }
  return r.length ? r : null;
}
if (typeof module !== 'undefined') module.exports = { TextDoc, decodeText, encodeText, splitText, langs, langOf, breaksOf, columnOf, placeOf, LANGNAMES, LANGEXT };
