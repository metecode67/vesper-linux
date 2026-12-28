// The text editor: a view that draws only the rows on the screen (TextView), and a window with tabs around it.  What a text can do is in text.js.
const LONG = 2000, PAD = 6;            // a line that is longer than this goes on in the next row, even if lines are not wrapped
const wordChar = /[\p{L}\p{N}\p{M}_]/u, graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
const SHOWN = { '\x7f': '␡', '\u2028': '␤', '\u2029': '¶', '\ufeff': '␣', '\xa0': '⍽', '\u200b': '·', '\u202e': '‮␣', '\u202d': '␣' }, ODD = /[\0-\x08\n-\x1f\x7f\xa0\u200b\u2028\u2029\u202d\u202e\ufeff]/g;
const drawn = s => s.replace(ODD, c => c < ' ' ? String.fromCharCode(0x2400 + c.charCodeAt(0)) : SHOWN[c][0] === '‮' ? '␣' : SHOWN[c]);

class TextView {
  constructor(o) {                     // { typed, moved, menu }: after a change, after the caret went somewhere
    Object.assign(this, { doc: null, wrap: false, tab: 4, size: 13, tops: null, rows: new Map(), goal: null, find: null, breaks: new Map(), widest: 0, composing: false, mirror: null, readonly: false }, o);
    this.ta = el('textarea', { spellcheck: false, autofocus: true, wrap: 'off', autocapitalize: 'off', autocomplete: 'off', 'aria-label': 'Text' }); this.ta.setAttribute('autocorrect', 'off');
    this.caret = el('div', { class: 'tcaret' }); this.space = el('div', { class: 'tspace' }, this.caret); this.probe = el('span', { class: 'tprobe' }, '0'.repeat(100)); this.sc = el('div', { class: 'tscroll' }, this.space); this.el = el('div', { class: 'tview' }, this.sc, this.probe, this.ta);
    this.keys = this.commands(); const ta = this.ta;
    this.sc.addEventListener('scroll', () => this.draw()); new ResizeObserver(() => { if (this.doc && this.sc.clientWidth) { this.measure(); if (this.wrap && this.room() !== this.cols) this.layout(); this.draw(); } }).observe(this.sc);
    ta.addEventListener('keydown', e => this.key(e)); ta.addEventListener('input', () => this.read());
    ta.addEventListener('beforeinput', e => { const f = { historyUndo: () => this.undo(), historyRedo: () => this.redo(), insertLineBreak: () => this.newline(), insertParagraph: () => this.newline() }[e.inputType]; if (f || this.readonly) { e.preventDefault(); if (f && !this.readonly) f(); } });
    ta.addEventListener('compositionstart', () => { this.doc.rest(); this.composing = true; }); ta.addEventListener('compositionend', () => { this.read(); this.composing = false; this.doc.rest(); this.sync(); });
    ta.addEventListener('focus', () => { this.el.classList.add('on'); }); ta.addEventListener('blur', () => { this.el.classList.remove('on'); });
    for (const k of ['copy', 'cut']) ta.addEventListener(k, e => { const t = this.taken(); e.preventDefault(); if (!t) return; e.clipboardData.setData('text/plain', t); if (guestReady && dusk.up && t.length < 1e6) sendClip(t); if (k === 'cut') this.cut(); });
    ta.addEventListener('paste', e => { e.preventDefault(); this.paste(e.clipboardData.getData('text/plain')); });
    // the mouse: one click, two for a word, three for a line; a finger scrolls, and puts the caret with a tap
    let last = null, n = 0; this.sc.addEventListener('pointerdown', e => {
      const r = this.sc.getBoundingClientRect(); if (e.button || e.pointerType === 'touch' || !this.doc || e.clientX - r.left >= this.sc.clientWidth || e.clientY - r.top >= this.sc.clientHeight) return;
      n = last && e.timeStamp - last.t < 450 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 5 ? n % 3 + 1 : 1; last = { t: e.timeStamp, x: e.clientX, y: e.clientY };
      const side = e.clientX - r.left < this.gutter, unit = p => side || n === 3 ? this.lineOf(p) : n === 2 ? this.wordOf(p) : [p, p], first = e.shiftKey ? [this.doc.sel.a, this.doc.sel.a] : unit(this.at(e.clientX, e.clientY)); let lx = e.clientX, ly = e.clientY;
      const to = () => { const [a, b] = unit(this.at(lx, ly)), back = isBefore(a, first[0]); this.select(back ? first[1] : first[0], back ? a : b, 'drag'); }; to(); this.focus();
      const t = setInterval(() => { const q = this.sc.getBoundingClientRect(), y = ly < q.top ? ly - q.top : Math.max(0, ly - q.bottom), x = lx < q.left + this.gutter ? lx - q.left - this.gutter : Math.max(0, lx - q.right); if (!y && !x) return; this.sc.scrollTop += y; if (x > 0 || this.sc.scrollLeft) this.sc.scrollLeft += x; to(); }, 40);
      track(e, ev => { lx = ev.clientX; ly = ev.clientY; to(); }, () => { clearInterval(t); this.focus(); }, 'text');
    });
    this.sc.addEventListener('click', e => { if (e.pointerType === 'touch') { this.select(this.at(e.clientX, e.clientY)); this.focus(); } });
    this.el.addEventListener('contextmenu', e => { e.preventDefault(); if (!this.doc) return; const p = this.at(e.clientX, e.clientY), { a, b } = this.range(); if (e.button === 2 || e.pointerType === 'touch') if (isBefore(p, a) || isBefore(b, p) || samePlace(a, b)) { if (e.pointerType === 'touch') this.select(...this.wordOf(p)); else this.select(p); } this.focus(); this.menu(e.clientX, e.clientY); });
  }
  focus() { this.ta.focus({ preventScroll: true }); }

  // ---- sizes
  measure() { const w = this.probe.getBoundingClientRect().width / 100; if (w) this.cw = w; this.rh = Math.round(this.size * 1.5); this.gutter = Math.ceil((Math.max(3, String(this.doc.lines.length).length) + 1.6) * (this.cw || 8)); this.left = this.gutter + 6; this.el.style.setProperty('--gut', this.gutter + 'px'); }
  room() { return Math.max(16, Math.floor((this.sc.clientWidth - this.left - 4) / this.cw)); }
  setting(o) { Object.assign(this, o); this.el.style.setProperty('--ts', this.size + 'px'); this.el.style.setProperty('--tab', this.tab); if (this.doc) { const p = this.doc.sel.h; this.layout(); this.draw(); this.reveal(p); this.draw(); } }
  layout() {
    this.measure(); const L = this.doc.lines, n = L.length, tab = this.tab, c = this.cols = this.wrap ? this.room() : LONG; this.breaks.clear(); this.widest = 0; this.tops = null; this.digits = String(n).length;
    if (this.wrap || L.some(s => s.length > c)) { const t = this.tops = new Int32Array(n + 1); for (let i = 0; i < n; i++) t[i + 1] = t[i] + 1 + (breaksOf(L[i], c, tab) || '').length; }
    if (!this.wrap) for (let i = 0; i < n; i++) this.wide(L[i]);
    for (const r of this.rows.values()) r.el.remove(); this.rows.clear();
  }
  wide(s) { if (s.length * this.tab > this.widest) this.widest = Math.max(this.widest, s.length > LONG ? LONG : columnOf(s, s.length, this.tab)); }
  changed(a, b, end) {                 // the text has changed: only these lines are looked at again
    const L = this.doc.lines, n = L.length, o = this.tops, tab = this.tab; if (a.l === b.l && b.l === end.l) this.breaks.delete(a.l); else this.breaks.clear();
    if (String(n).length !== this.digits) { this.digits = String(n).length; this.measure(); }
    let long = false; for (let l = a.l; l <= end.l; l++) { long ||= L[l].length > LONG; if (!this.wrap) this.wide(L[l]); } if (!o) { if (long) this.layout(); return; }
    const count = l => 1 + (breaksOf(L[l], this.cols, tab) || '').length; if (a.l === b.l && b.l === end.l && count(a.l) === o[a.l + 1] - o[a.l]) return;
    const t = this.tops = new Int32Array(n + 1); t.set(o.subarray(0, a.l + 1)); for (let l = a.l; l <= end.l; l++) t[l + 1] = t[l] + count(l);
    const d = t[end.l + 1] - o[b.l + 1]; for (let i = end.l + 2, j = b.l + 2; i <= n; i++, j++) t[i] = o[j] + d;
  }
  get total() { return this.tops ? this.tops[this.doc.lines.length] : this.doc.lines.length; }
  parts(l) { if (!this.tops) return null; let b = this.breaks.get(l); if (b === undefined) { if (this.breaks.size > 500) this.breaks.clear(); this.breaks.set(l, b = breaksOf(this.doc.lines[l], this.cols, this.tab)); } return b; }
  // a row on the screen is a part of a line: { r, l, from, to, last }
  row(r) {
    r = clamp(r, 0, this.total - 1); const t = this.tops; let l = r, k = 0; if (t) { let a = 0, b = this.doc.lines.length; while (b - a > 1) { const m = a + b >> 1; if (t[m] <= r) a = m; else b = m; } l = a; k = r - t[l]; }
    const p = this.parts(l), n = this.doc.lines[l].length; return { r, l, k, from: k ? p[k - 1] : 0, to: p && k < p.length ? p[k] : n, last: !p || k === p.length };
  }
  rowOf(p) { const b = this.parts(p.l); let k = 0; if (b) while (k < b.length && b[k] <= p.c) k++; return this.row((this.tops ? this.tops[p.l] : p.l) + k); }
  // A browser's element cannot be higher than some 17 million pixels.  Beyond that, scrolling takes larger steps
  get scale() { return Math.max(1, (this.total * this.rh + 2 * PAD - this.sc.clientHeight) / (12e6 - this.sc.clientHeight)); }
  get top() { return this.sc.scrollTop * this.scale; }

  // ---- drawing
  extent() { const high = Math.min(12e6, this.total * this.rh + 2 * PAD) + 'px', wide = this.wrap ? '100%' : `max(100%, ${Math.ceil(this.left + (this.widest + 2) * this.cw)}px)`; if (this.high !== high) this.space.style.height = this.high = high; if (this.wideness !== wide) this.space.style.width = this.wideness = wide; }
  draw() {
    const d = this.doc, s = this.sc, H = s.clientHeight; if (!d || !H || !this.cw) return;
    this.extent(); const n = this.total, rh = this.rh;
    const top = this.top, off = top - s.scrollTop, first = Math.max(0, Math.floor((top - PAD) / rh) - 3), last = Math.min(n - 1, Math.ceil((top + H) / rh) + 3), { a, b } = this.range(), some = !samePlace(a, b), h = d.sel.h, now = this.rowOf(h), pair = some ? null : this.pair(h);
    const to = this.row(last).l; if (!d.learn(to, 6)) this.later(to); this.shown = [first, last];
    for (const [r, x] of this.rows) if (r < first || r > last) { x.el.remove(); this.rows.delete(r); }
    let line = -1, col, hits;
    for (let r = first; r <= last; r++) {
      const w = this.row(r), t = d.lines[w.l]; if (w.l !== line) { line = w.l; col = d.colours(line); hits = this.find && t.length <= 1e5 ? d.hits(this.find, line) : []; }
      const marks = hits.map(x => [x[0], x[1], some && a.l === line && x[0] === a.c && samePlace(b, { l: line, c: x[1] }) ? 'on' : 'hit']); if (some && a.l <= line && b.l >= line) marks.push([a.l === line ? a.c : 0, b.l === line ? b.c : 1e9, 'sel']); if (pair) for (const p of pair) if (p.l === line) marks.push([p.c, p.c + 1, 'pair']);
      const html_ = `<b>${w.k ? '' : line + 1}</b><span>${this.paint(t, w.from, w.to, col, marks)}</span>`, cls = 'tl' + (line === h.l && !some ? ' cur' : '') + (some && w.last && a.l <= line && b.l > line ? ' nl' : ''); let x = this.rows.get(r);
      if (!x) { x = { el: el('div') }; this.rows.set(r, x); this.space.append(x.el); } if (x.html !== html_) x.el.innerHTML = x.html = html_; if (x.cls !== cls) x.el.className = x.cls = cls; const y = PAD + r * rh - off; if (x.y !== y) x.el.style.top = (x.y = y) + 'px';
    }
    const x = this.xOf(now, h.c), y = PAD + now.r * rh - off; this.caret.style.transform = `translate(${x}px, ${y}px)`; if (this.blinked !== x + ' ' + y) { this.blinked = x + ' ' + y; this.caret.style.animation = 'none'; void this.caret.offsetWidth; this.caret.style.animation = ''; }
    // where a list of characters to choose from should open
    this.ta.style.transform = `translate(${clamp(x - s.scrollLeft, 0, s.clientWidth)}px, ${clamp(y - s.scrollTop, 0, H - rh)}px)`;
  }
  later(to) { if (this.timer) return; const d = this.doc; this.timer = setTimeout(() => { this.timer = 0; if (this.doc !== d) return; if (d.learn(to, 12)) this.draw(); else this.later(to); }); }
  paint(t, from, to, col, marks) {
    const put = (a, b, c) => { if (a >= b) return ''; const s = html(drawn(t.slice(a, b))); return c ? `<i class="${c}">${s}</i>` : s; }; let out = '';
    if (!marks.length) { if (!col) return put(from, to, ''); let p = 0; for (let i = 0; i < col.length && p < to; i += 2) { const e = col[i]; if (e > from) { out += put(Math.max(p, from), Math.min(e, to), col[i + 1]); } p = e; } return p < to ? out + put(Math.max(p, from), to, '') : out; }
    const cuts = new Set([from, to]); for (const [a, b] of marks) { cuts.add(clamp(a, from, to)); cuts.add(clamp(b, from, to)); } if (col) for (let i = 0; i < col.length; i += 2) cuts.add(clamp(col[i], from, to));
    const c = [...cuts].sort((a, b) => a - b); let k = 0; for (let i = 0; i + 1 < c.length; i++) { const a = c[i]; while (col && k < col.length && col[k] <= a) k += 2; out += put(a, c[i + 1], [col && col[k + 1], ...marks.filter(m => m[0] <= a && m[1] > a).map(m => m[2])].filter(Boolean).join(' ')); }
    return out;
  }
  pair(h) {                            // the bracket next to the caret, and the one it belongs to
    const L = this.doc.lines, s = L[h.l]; let c = h.c, k = s ? '([{)]}'.indexOf(s[c] || '-') : -1; if (k < 0 && c) k = '([{)]}'.indexOf(s[--c]); if (k < 0) return null;
    const open = '([{)]}'[k], shut = '([{)]}'[(k + 3) % 6], d = k < 3 ? 1 : -1; let l = h.l, i = c, n = 0, left = 20000;
    for (;;) { const t = L[l]; for (; i >= 0 && i < t.length && left--; i += d) { const x = t[i]; if (x === open) n++; else if (x === shut && !--n) return [{ l: h.l, c }, { l, c: i }]; } l += d; if (left <= 0 || l < 0 || l >= L.length) return null; i = d > 0 ? 0 : L[l].length - 1; }
  }
  // from characters to pixels and back: counted if all are of one width, else measured
  xOf(w, c) { const t = this.doc.lines[w.l].slice(w.from, w.to), i = c - w.from; if (PLAIN.test(t)) return this.left + i * this.cw; const x = this.rows.get(w.r); return x ? this.left + this.span(x.el.lastChild, i) : this.left + columnOf(t, i, this.tab) * this.cw; }
  span(box, i) {
    if (!i) return 0; const it = document.createTreeWalker(box, NodeFilter.SHOW_TEXT), g = this.ruler ||= document.createRange(); let n; while ((n = it.nextNode())) { if (i <= n.length) break; i -= n.length; } if (!n) return box.getBoundingClientRect().width;
    g.setStart(n, Math.max(0, i - 1)); g.setEnd(n, i); const q = g.getBoundingClientRect(); return q.right - box.getBoundingClientRect().left;
  }
  at(X, Y) {
    const r = this.sc.getBoundingClientRect(), w = this.row(Math.floor((Y - r.top + this.top - PAD) / this.rh)), x = X - r.left + this.sc.scrollLeft - this.left, t = this.doc.lines[w.l].slice(w.from, w.to), e = this.rows.get(w.r); let i;
    if (PLAIN.test(t)) i = clamp(Math.round(x / this.cw), 0, t.length); else if (!e) i = placeOf(t, Math.max(0, x / this.cw), this.tab); else { let a = 0, b = t.length; while (b > a) { const m = a + b + 1 >> 1; if ((this.span(e.el.lastChild, m) + this.span(e.el.lastChild, m - 1)) / 2 <= x) a = m; else b = m - 1; } i = a; while (i < t.length && (widthOf(t, i, 0, 4) === 0 || t.charCodeAt(i) >= 0xdc00 && t.charCodeAt(i) < 0xe000)) i++; }
    if (i === t.length && !w.last && i) i--; return { l: w.l, c: w.from + i };
  }
  reveal(p, middle) {                  // scroll so that this place can be seen
    this.extent(); const w = this.rowOf(p), y = PAD + w.r * this.rh, H = this.sc.clientHeight, k = this.scale, top = this.top, x = this.xOf(w, p.c), s = this.sc; if (!H) return;
    if (y < top + (middle ? this.rh * 2 : 0) || y + this.rh > top + H - (middle ? this.rh * 2 : 0)) s.scrollTop = (middle ? y - H / 2.5 : y < top ? y - PAD : y + this.rh + PAD - H) / k;
    if (x < s.scrollLeft + this.left + 10) s.scrollLeft = x - this.left - 60; else if (x > s.scrollLeft + s.clientWidth - 14) s.scrollLeft = x - s.clientWidth + 60;
  }

  // ---- where the caret is
  range() { const { a, h } = this.doc.sel; return isBefore(h, a) ? { a: h, b: a } : { a, b: h }; }
  select(a, h = a, how) {              // how: 'drag' leaves the view where it is; 'typed': after a change
    const d = this.doc; d.sel = { a: d.put(a), h: d.put(h) }; if (how !== 'up') this.goal = null; if (how !== 'typed') d.rest();
    if (how !== 'drag') this.reveal(d.sel.h, how === 'middle'); this.draw(); this.sync(); this.moved();
  }
  // The hidden field holds the line with the caret, for what the browser, the keyboard of a phone or a screen reader wants to know, and to change it
  sync() {
    if (this.composing || !this.doc) return; const L = this.doc.lines, { a, b } = this.range(), one = a.l === b.l && b.c - a.c < 2000, ta = this.ta; let m;
    if (one) { const f = Math.max(0, a.c - 1000), up = !f && a.l > 0, from = up ? { l: a.l - 1, c: L[a.l - 1].length } : { l: a.l, c: f }, to = { l: a.l, c: Math.min(L[a.l].length, b.c + 1000) }, t = (up ? '\n' : '') + L[a.l].slice(f, to.c).replace(/[\r\0]/g, '·'); m = { a: from, b: to, t, s: a.c - f + +up, e: b.c - f + +up }; } else m = { a, b, t: '…', whole: true, s: 0, e: 1 };
    this.mirror = m; if (ta.value !== m.t) ta.value = m.t; if (ta.selectionStart !== m.s || ta.selectionEnd !== m.e) ta.setSelectionRange(m.s, m.e);
  }
  read() {                             // the browser has changed the hidden field: what is different?
    const m = this.mirror, v = this.ta.value, d = this.doc; if (!m || this.readonly) return this.sync(); let i = 0, j = 0; const o = m.t, n = Math.min(o.length, v.length); if (!m.whole) { while (i < n && i < m.s && o[i] === v[i]) i++; while (j < n - i && o[o.length - 1 - j] === v[v.length - 1 - j]) j++; if (i === m.s) while (i < n - j && o[i] === v[i]) i++; }
    const place = k => m.whole ? k ? m.b : m.a : o[0] === '\n' ? k ? { l: m.b.l, c: m.b.c - o.length + k } : m.a : { l: m.a.l, c: m.a.c + k }, a = place(i), b = place(m.whole ? 1 : o.length - j), t = v.slice(i, v.length - j); if (samePlace(a, b) && !t) return;
    const e = d.edit(a, b, t, this.composing ? 'compose' : t.length === 1 ? 'type' : ''), at = this.ta.selectionEnd; if (this.composing) this.mirror = { a: m.a, b: m.whole ? e : { l: m.b.l, c: m.b.c + v.length - o.length }, t: v, s: Math.min(m.s, v.length) };
    const k = at - v.length + j, h = k < 0 && t.includes('\n') ? e : { l: e.l, c: e.c + k }; if (t === '}' || t === ']' || t === ')') this.outdent(e, t); this.select(d.put(this.then || h), undefined, 'typed'); this.then = null; this.typed();
  }
  put(t, kind = '') { if (this.readonly) return; const { a, b } = this.range(), e = this.doc.edit(a, b, t, kind); this.select(e, e, 'typed'); this.typed(); }
  paste(t) { if (t) { this.doc.rest(); this.put(t.replace(/\r\n?/g, '\n')); this.doc.rest(); } }
  taken() { const { a, b } = this.range(); return samePlace(a, b) ? this.doc.lines[a.l] + '\n' : this.doc.text(a, b); }       // without a selection: the line
  cut() { if (this.readonly) return; const { a, b } = this.range(); if (samePlace(a, b)) this.dropLines(); else this.put(''); }
  undo() { if (!this.readonly && this.doc.undo()) { const { a, h } = this.doc.sel; this.select(a, h); this.typed(); } }
  redo() { if (!this.readonly && this.doc.redo()) { const { a, h } = this.doc.sel; this.select(a, h); this.typed(); } }

  // ---- moving
  side(p, d) {                         // one character to the left or right, whatever it is made of
    const L = this.doc.lines, s = L[p.l]; if (d < 0 ? !p.c : p.c >= s.length) return p.l + d < 0 || p.l + d >= L.length ? p : { l: p.l + d, c: d < 0 ? L[p.l - 1].length : 0 };
    if (s.charCodeAt(d < 0 ? p.c - 1 : p.c) < 0x300 && (d < 0 || !(s.charCodeAt(p.c + 1) >= 0x300)) || !graphemes) return { l: p.l, c: p.c + d }; const f = Math.max(0, p.c - 40); let c = p.c + d;
    for (const g of graphemes.segment(s.slice(f, p.c + 40))) { const x = f + g.index, y = x + g.segment.length; if (d < 0 ? x < p.c && y >= p.c : x <= p.c && y > p.c) { c = d < 0 ? x : y; break; } } return { l: p.l, c };
  }
  word(p, d) {
    let q = this.side(p, d); if (q.l !== p.l) return q; const s = this.doc.lines[p.l], kind = i => { const c = s[i]; return c === undefined ? -1 : /\s/.test(c) ? 0 : wordChar.test(c) || c >= '\ud800' && c < '\ue000' ? 1 : 2; }; let c = p.c;
    if (d > 0) { const k = kind(c); if (k) while (kind(c) === k) c++; while (kind(c) === 0) c++; } else { while (kind(c - 1) === 0) c--; const k = kind(c - 1); while (c && kind(c - 1) === k) c--; } return { l: p.l, c };
  }
  wordOf(p) { const s = this.doc.lines[p.l], t = c => c === undefined ? -1 : /\s/.test(c) ? 0 : wordChar.test(c) ? 1 : 2, i = p.c && (p.c >= s.length || t(s[p.c]) !== 1 && t(s[p.c - 1]) === 1) ? p.c - 1 : p.c, k = t(s[i]); let a = i, b = i; if (k >= 0) { while (a && t(s[a - 1]) === k && k !== 2) a--; while (t(s[b]) === k) { b++; if (k === 2) break; } } return [{ l: p.l, c: a }, { l: p.l, c: b }]; }
  lineOf(p) { return [{ l: p.l, c: 0 }, p.l + 1 < this.doc.lines.length ? { l: p.l + 1, c: 0 } : { l: p.l, c: this.doc.lines[p.l].length }]; }
  up(n) {                              // rows up or down, in the same column as far as there is one
    const h = this.doc.sel.h, w = this.rowOf(h), t = r => this.doc.lines[r.l].slice(r.from, r.to); if (w.r + n < 0) return { l: 0, c: 0 }; if (w.r + n >= this.total) return this.doc.end;
    const g = this.goal ??= columnOf(t(w), h.c - w.from, this.tab), v = this.row(w.r + n), s = t(v); let c = placeOf(s, g, this.tab); if (!v.last && c >= s.length && c) c--; return { l: v.l, c: v.from + c };
  }
  go(p, more, how) { this.select(more ? this.doc.sel.a : p, p, how); }

  // ---- changes to whole lines
  block() { const { a, b } = this.range(); return [a.l, b.l > a.l && !b.c ? b.l - 1 : b.l]; }
  lines(f) {                           // the lines of the selection, each made anew
    if (this.readonly) return; const d = this.doc, [x, y] = this.block(), old = d.lines.slice(x, y + 1), now = f(old), s = d.sel; d.edit({ l: x, c: 0 }, { l: y, c: d.lines[y].length }, now);
    const move = p => { if (p.l < x || p.l > y || now.length !== old.length) return p; const o = old[p.l - x], n = now[p.l - x], ind = /^\s*/.exec(o)[0].length; return { l: p.l, c: p.c >= ind && (p.c || n.length < o.length || samePlace(s.a, s.h)) ? Math.max(0, p.c + n.length - o.length) : p.c }; }; this.select(move(s.a), move(s.h), 'typed'); d.rest(); this.typed();
  }
  get unit() { return this.doc.tabs ? '\t' : ' '.repeat(this.doc.indent || 4); }
  indent(out) {
    const { a, b } = this.range(), u = this.unit; if (!out && a.l === b.l) return this.put(this.doc.tabs ? '\t' : ' '.repeat(u.length - columnOf(this.doc.lines[a.l], a.c, this.tab) % u.length), 'type');
    this.lines(L => L.map(s => out ? s.replace(new RegExp(`^(?:\t| {1,${u === '\t' ? this.tab : u.length}})`), '') : s && u + s));
  }
  outdent(e, t) {                      // a closing bracket, first in its line, goes under the line with the opening one
    const L = this.doc.lines, s = L[e.l]; if (s.slice(0, e.c - 1).trim() || !this.doc.lang) return; this.doc.sel = { a: e, h: e }; const p = this.pair({ l: e.l, c: e.c - 1 }); if (!p) return; const ind = /^\s*/.exec(L[p[1].l])[0]; if (ind.length < e.c - 1) { this.doc.edit({ l: e.l, c: 0 }, { l: e.l, c: e.c - 1 }, ind); this.then = { l: e.l, c: ind.length + 1 }; }
  }
  newline() {
    const { a, b } = this.range(), s = this.doc.lines[a.l].slice(0, a.c), ind = /^[ \t]*/.exec(s)[0], L = this.doc.lang, more = L && !['md', 'diff', 'conf'].includes(L.key) && (L.key === 'python' || L.key === 'yaml' ? /[{([:]\s*$/ : L.key === 'sh' ? /(?:[{(]|\b(?:then|do|else))\s*$/ : /[{([]\s*$/).test(s) && !/^\s*(#|\/\/)/.test(s), shut = more && /^\s*[}\])]/.test(this.doc.lines[b.l].slice(b.c)); if (this.readonly) return;
    this.doc.rest(); const e = this.doc.edit(a, b, '\n' + ind + (more ? this.unit : '') + (shut ? '\n' + ind : '')), h = shut ? { l: a.l + 1, c: ind.length + this.unit.length } : e; this.select(h, h, 'typed'); this.typed();
  }
  comment() {
    const c = this.doc.lang && this.doc.lang.comment || (this.doc.lang ? null : '#'); if (!c) return; const [o, z] = Array.isArray(c) ? c : [c + (/\s$/.test(c) ? '' : ' '), ''], t = o.trimEnd(), T = z.trimStart();
    this.lines(L => { const full = L.filter(s => s.trim()), off = full.length && full.every(s => s.trimStart().startsWith(t) && (!T || s.trimEnd().endsWith(T))), n = Math.min(...full.map(s => /^\s*/.exec(s)[0].length)); return L.map(s => { if (!s.trim()) return s; if (!off) return s.slice(0, n) + o + s.slice(n) + z; const i = s.indexOf(t); let r = s.slice(0, i) + s.slice(i + (s.startsWith(o, i) ? o.length : t.length)); if (T) r = r.replace(/\s+$/, '').slice(0, -T.length).replace(/ $/, ''); return r; }); });
  }
  dropLines() { if (this.readonly) return; const d = this.doc, [x, y] = this.block(), n = d.lines.length, c = d.sel.h.c; d.rest(); if (y + 1 < n) d.edit({ l: x, c: 0 }, { l: y + 1, c: 0 }, ''); else d.edit(x ? { l: x - 1, c: d.lines[x - 1].length } : { l: 0, c: 0 }, d.end, ''); const p = { l: Math.min(x, d.lines.length - 1), c }; this.select(p, p, 'typed'); d.rest(); this.typed(); }
  shift(n) { if (this.readonly) return; const d = this.doc, [x, y] = this.block(), s = d.sel; if (n < 0 ? !x : y + 1 >= d.lines.length) return; const a = Math.min(x, x + n), b = Math.max(y, y + n), L = d.lines.slice(a, b + 1); if (n < 0) L.push(L.shift()); else L.unshift(L.pop()); d.edit({ l: a, c: 0 }, { l: b, c: d.lines[b].length }, L); this.select({ l: s.a.l + n, c: s.a.c }, { l: s.h.l + n, c: s.h.c }, 'typed'); d.rest(); this.typed(); }
  twice() { if (this.readonly) return; const d = this.doc, { a, b } = this.range(), s = d.sel; d.rest(); if (!samePlace(a, b) && a.l === b.l) { const e = d.edit(b, b, d.text(a, b)); this.select(b, e, 'typed'); } else { const [x, y] = this.block(), L = d.lines.slice(x, y + 1), n = L.length; d.edit({ l: y, c: d.lines[y].length }, { l: y, c: d.lines[y].length }, ['', ...L]); this.select({ l: s.a.l + n, c: s.a.c }, { l: s.h.l + n, c: s.h.c }, 'typed'); } d.rest(); this.typed(); }

  // ---- keys.  C: Ctrl or Cmd, A: Alt; Shift is given along
  commands() {
    const page = () => Math.max(1, Math.floor(this.sc.clientHeight / this.rh) - 1), h = () => this.doc.sel.h, mac = /Mac|iP/.test(navigator.platform || ''), some = () => { const { a, b } = this.range(); return !samePlace(a, b); }, L = p => this.doc.lines[p.l];
    const home = s => { const p = h(), w = this.rowOf(p), at = w.k ? w.from : /^\s*/.exec(L(p))[0].length; this.go({ l: p.l, c: p.c === at ? 0 : at }, s); }, end = s => { const p = h(), w = this.rowOf(p); this.go({ l: p.l, c: w.last || p.c === w.to - 1 ? L(p).length : w.to - 1 }, s); };
    const kill = (to, kind) => { if (some()) return this.put(''); const p = h(), q = to(p); if (samePlace(p, q) || this.readonly) return; const [a, b] = isBefore(p, q) ? [p, q] : [q, p]; this.doc.edit(a, b, '', kind); this.select(a, a, 'typed'); this.typed(); };
    const back = p => { const s = L(p).slice(0, p.c), n = this.doc.indent || 4; return !this.doc.tabs && p.c && !s.trim() && !s.includes('\t') && s.length % n === 0 && s.length >= n ? { l: p.l, c: p.c - n } : this.side(p, -1); };
    const flat = (d, s) => { const { a, b } = this.range(); this.go(some() && !s ? d < 0 ? a : b : this.side(h(), d), s); }, first = s => this.go({ l: 0, c: 0 }, s), last = s => this.go(this.doc.end, s), rows = (n, s) => this.go(this.up(n), s, 'up'), slide = n => { this.sc.scrollTop += n * this.rh / this.scale; };
    return { ArrowLeft: s => flat(-1, s), ArrowRight: s => flat(1, s), ArrowUp: s => rows(-1, s), ArrowDown: s => rows(1, s), PageUp: s => { slide(-page()); rows(-page(), s); }, PageDown: s => { slide(page()); rows(page(), s); }, Home: home, End: end,
      'C-ArrowLeft': s => mac ? home(s) : this.go(this.word(h(), -1), s), 'C-ArrowRight': s => mac ? end(s) : this.go(this.word(h(), 1), s), 'C-ArrowUp': s => mac ? first(s) : slide(-1), 'C-ArrowDown': s => mac ? last(s) : slide(1), 'C-Home': first, 'C-End': last, ...(mac ? { 'A-ArrowLeft': s => this.go(this.word(h(), -1), s), 'A-ArrowRight': s => this.go(this.word(h(), 1), s), 'A-Backspace': () => kill(p => this.word(p, -1)), 'A-Delete': () => kill(p => this.word(p, 1)) } : {}),
      Backspace: () => kill(back, 'back'), Delete: s => s && some() ? (copied(this.taken(), true), this.cut()) : kill(p => this.side(p, 1), 'del'), 'C-Backspace': () => kill(p => this.word(p, -1)), 'C-Delete': () => kill(p => this.word(p, 1)), Enter: () => this.newline(), 'C-Enter': s => { const l = h().l; if (s) { this.select({ l, c: 0 }); this.put('\n'); this.select({ l, c: 0 }); } else { this.select({ l, c: L(h()).length }); this.newline(); } },
      Tab: s => this.indent(s), 'C-a': () => this.select({ l: 0, c: 0 }, this.doc.end, 'drag'), 'C-z': s => s ? this.redo() : this.undo(), 'C-y': () => this.redo(), 'C-]': () => this.lines(x => x.map(s => s && this.unit + s)), 'C-[': () => this.indent(true), 'C-/': () => this.comment(), 'C-d': s => { if (s) return this.twice(); const { a, b } = this.range(); if (samePlace(a, b)) return this.select(...this.wordOf(a)); if (a.l !== b.l) return; const r = this.doc.find(TextDoc.pattern(this.doc.text(a, b), { exact: true }), b); if (r) this.select(r.a, r.b, 'middle'); },
      'C-k': s => { if (s) this.dropLines(); }, 'C-l': () => { const [x, y] = this.block(); this.select({ l: x, c: 0 }, this.lineOf({ l: y, c: 0 })[1]); }, 'A-ArrowUp': s => s ? this.twice() : this.shift(-1), 'A-ArrowDown': s => s ? this.twice() : this.shift(1) };
  }
  key(e) {
    if (e.isComposing || e.keyCode === 229 || !this.doc || e.getModifierState('AltGraph')) return; const c = e.ctrlKey || e.metaKey; let k = e.key; if (k.length === 1) { k = k.toLowerCase(); if (c && k > '\x7f') k = /^Key(.)$/.test(e.code) ? e.code[3].toLowerCase() : k; if (!c) return; }
    if (k === 'Tab' && (c || e.altKey)) return; const f = this.keys[(c ? 'C' : '') + (e.altKey ? 'A' : '') + (c || e.altKey ? '-' : '') + k]; if (!f) return; e.preventDefault(); e.stopPropagation(); f(e.shiftKey);
  }
}

// ------------------------------------------------------------- choosing a file: -> its path, or null
Object.assign(G, { undo: '<path d="M8 5L4 9l4 4M4 9h9.5a5.500 5.500 0 0 1 0 11H9"/>', redo: '<path d="M16 5l4 4-4 4M20 9h-9.5a5.500 5.500 0 0 0 0 11H15"/>', wrap: '<path d="M4 6h16M4 12h13a3 3 0 0 1 0 6h-4M15 15.500L12.500 18l2.500 2.500M4 18h4"/>' });
let pickedIn = null;                   // the folder of the last time
function pickPath({ title, save, path, dir, parent = Win.active, button }) {    // dir: where to begin, if there is no path
  return new Promise(done => {
    let over = false; const end = p => { if (over) return; over = true; if (p) pickedIn = dirOf(p); v.close(); w.destroy(); done(p || null); }, b = (label, ic, f) => el('button', { class: 'fb', title: label, 'aria-label': label, onclick: f, html: icon(ic) });
    const name = el('input', { autofocus: true, type: 'text', spellcheck: false, value: path ? baseOf(path) : '', 'aria-label': 'Name' }), here = el('span', { class: 'phere' });
    const v = new FileView({ el: el('div', { role: 'listbox', 'aria-label': 'Files' }), go: p => go(p), changed: () => { const e = v.sel.size === 1 && v.get([...v.sel][0]); if (e && e.type !== 'd') name.value = e.name; } });
    v.open = n => { const e = v.get(n); if (!e) return; if (e.type === 'd') go(v.pathOf(n)); else { name.value = n; take(); } };
    const go = p => v.load(p).then(ok => { if (ok) here.textContent = v.path; }, e => { toast(e.message, true); if (!v.path && p !== HOME) go(HOME); });
    const take = async () => {
      let p = name.value.trim(); if (!p) return name.focus(); p = p[0] === '/' ? p : p.startsWith('~/') ? HOME + p.slice(1) : join(v.path || HOME, p); const [e] = await fs.stat(p); if (e && e.type === 'd') { name.value = ''; return go(p); }
      if (!save && !e) return toast(`${p} is not there.`, true); if (save && e && p !== path && !await ask({ title: 'Already there', text: `Replace “${baseOf(p)}”?`, buttons: ['Cancel', 'Replace'], parent: w })) return; end(p);
    };
    const w = new Win({ title, icon: parent ? parent.icon : tile('folder', 'amber'), w: 620, h: 420, min: [300, 240], parent, modal: true, quiet: true, class: 'picker', onclose: () => { end(); return false; }, content: el('div', { class: 'files' },
      el('div', { class: 'ftools' }, b('Up', 'up', () => v.up()), b('Home', 'home', () => go(HOME)), b('Desktop', 'screen', () => go(DESKTOP)), here), el('div', { class: 'fstack' }, v.el), el('form', { class: 'pname', onsubmit: e => { e.preventDefault(); take(); } }, el('label', {}, 'Name', name), el('button', { class: 'btn', type: 'button', onclick: () => end() }, 'Cancel'), el('button', { class: 'btn main' }, button || (save ? 'Save' : 'Open')))) });
    w.root.addEventListener('keydown', e => { if (e.key === 'Escape') { end(); e.stopPropagation(); } }); go(path ? dirOf(path) : dir || pickedIn || HOME); name.focus(); name.setSelectionRange(0, name.value.replace(/\.[^.]*$/, '').length);
  });
}

// ------------------------------------------------------------- the window
const DRAFTS = HOME + '/.local/state/vesper/drafts', MOST = 64 << 20, editors = new Set(); let draftsDir = null;
const draftId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6), look = () => cfg.edit ||= { wrap: false, size: 13, tab: 4 };
const hashOf = b => { let h = 5381; for (let i = 0; i < b.length; i++) h = h * 33 ^ b[i]; return h >>> 0; };
// tabs or spaces, and how many: as in the text so far
function indentOf(lines, lang) {
  const n = {}; let tabs = 0, last = 0; for (const s of lines.slice(0, 3000)) { if (!s) continue; if (s[0] === '\t') { tabs++; continue; } const k = /^ */.exec(s)[0].length; if (k > last && k - last > 1 && k - last < 9) n[k - last] = (n[k - last] || 0) + 1; last = k; }
  const best = Object.entries(n).sort((a, b) => b[1] - a[1])[0]; if (tabs > (best ? best[1] : 0)) return { tabs: true, indent: 4 };
  return { tabs: !best && ['make', 'go'].includes(lang), indent: best ? +best[0] : ['yaml', 'json', 'html'].includes(lang) ? 2 : 4 };
}
const watched = new Map();             // folder -> { off, docs }: one watch for all files of a folder
function watchDoc(d, on) {
  const dir = d.watched; if (dir) { d.watched = null; const w = watched.get(dir); w.docs.delete(d); if (!w.docs.size) { w.off(); watched.delete(dir); } }
  if (!on || !d.path) return; const at = d.watched = dirOf(d.path); let w = watched.get(at); if (!w) { w = { docs: new Set() }; watched.set(at, w); w.off = fs.watch(at, () => { for (const x of w.docs) x.home.check(x); }); } w.docs.add(d);
}

class EditWin {
  constructor() {
    this.docs = []; this.doc = null; editors.add(this); const b = (label, ic, f) => el('button', { class: 'fb', title: label, 'aria-label': label, onclick: f, html: icon(ic) }), small = (label, name, f) => el('button', { class: 'fb txt', title: label, 'aria-label': label, 'aria-pressed': 'false', onclick: e => { const on = e.currentTarget.getAttribute('aria-pressed') !== 'true'; e.currentTarget.setAttribute('aria-pressed', on); f(on); } }, name);
    const v = this.view = new TextView({ typed: () => this.typed(), moved: () => this.stat(), menu: (x, y) => this.menu(x, y) }), opt = this.opt = {}, set = k => on => { opt[k] = on; this.search(); };
    this.q = el('input', { type: 'text', placeholder: 'Find', 'aria-label': 'Find', spellcheck: false, oninput: () => this.search(true) }); this.by = el('input', { type: 'text', placeholder: 'Replace with', 'aria-label': 'Replace with', spellcheck: false }); this.hits = el('span', { class: 'hits', 'aria-live': 'polite' });
    this.bar = el('div', { class: 'findbar', hidden: true }, this.q, small('Large and small letters differ', 'Aa', set('exact')), small('Whole words', 'ab', set('word')), small('Regular expression', '.*', set('re')), b('Previous (Shift+F3)', 'up', () => this.next(true)), b('Next (F3)', 'down', () => this.next()), this.hits, el('span', { class: 'by' }, this.by, el('button', { class: 'btn', onclick: () => this.swap() }, 'Replace'), el('button', { class: 'btn', onclick: () => this.swapAll() }, 'All')), b('Close', 'x', () => this.closeFind()));
    this.wrapping = b('Wrap lines', 'wrap', () => { look().wrap = !look().wrap; saveCfg(); for (const e of editors) e.dress(); }); this.runs = b('Run', 'play', () => this.run()); this.tabbar = el('div', { class: 'ftabs', role: 'tablist', hidden: true }); this.note = el('div', { class: 'enote', hidden: true });
    this.where = el('button', { class: 'st', title: 'Go to line (Ctrl+G)', onclick: () => this.goto() }); const st = (k, title) => this[k] = el('button', { class: 'st', title, onclick: e => { const r = e.currentTarget.getBoundingClientRect(); popup(this.choices(k), r.left, r.top, 0, { up: r.top - 4 }); } });
    this.back = b('Undo (Ctrl+Z)', 'undo', () => { v.undo(); v.focus(); }); this.fwd = b('Redo (Ctrl+Y)', 'redo', () => { v.redo(); v.focus(); });
    this.box = el('div', { class: 'editor' }, el('div', { class: 'ftools' }, b('New tab (Alt+N)', 'plus', () => this.open()), b('Open… (Ctrl+O)', 'folder', () => this.pick()), b('Save (Ctrl+S)', 'save', () => this.save()), this.back, this.fwd, b('Find and replace (Ctrl+F)', 'search', () => this.showFind()), this.wrapping, this.runs, el('i', { class: 'gap' }), b('More', 'list', e => { const r = e.currentTarget.getBoundingClientRect(); popup(this.more(), r.right, r.bottom + 2, 0, { flip: true }); })),
      this.tabbar, this.bar, this.note, v.el, el('div', { class: 'fstatus two' }, this.where, el('span', { class: 'sts' }, st('lang', 'Language'), st('indents', 'Indentation'), st('ends', 'Line ends'), st('code', 'Encoding'))));
    this.box.addEventListener('keydown', e => this.key(e)); this.box.addEventListener('dragover', e => { if (e.dataTransfer.types.includes(DND)) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; } }, true); this.box.addEventListener('drop', e => { const d = e.dataTransfer.getData(DND); if (d) { e.preventDefault(); e.stopPropagation(); for (const p of JSON.parse(d)) this.open(p); } }, true);
    const w = this.win = new Win({ title: 'Text Editor', icon: tile('pen', 'blue'), w: 760, h: 520, min: [300, 200], content: this.box, class: 'editwin', onclose: () => { const l = this.docs.filter(d => d.dirty); if (!l.length) return true; this.leave(l).then(ok => { if (ok) w.destroy(); }); return false; }, ondestroy: () => { editors.delete(this); for (const d of this.docs) this.gone(d); } });
    w.editing = () => this.doc && this.doc.path; w.texts = () => ({ at: this.docs.indexOf(this.doc), tabs: this.docs.map(d => ({ path: d.path, at: d.sel.h, draft: d.dirty ? this.draftOf(d) : null })) }); this.dress();
  }
  dress() { const { wrap, size, tab } = look(); this.wrapping.classList.toggle('on', wrap); this.view.setting({ wrap, size, tab }); }

  // ---- files
  open(path, draft, at) {              // -> the text of a new tab.  draft: what was not saved yet
    const old = path && this.docs.find(d => d.path === path); if (old && !draft) { this.show(old); return old; }
    const d = new TextDoc(), one = this.docs.length === 1 && this.docs[0]; Object.assign(d, { path: path || null, home: this, id: draftId(), mtime: 0, size: -1, tabs: false, indent: 4, loading: !!path, drafts: [], listeners: [(a, b, e) => { if (this.doc === d) this.view.changed(a, b, e); }] });
    if (draft) { d.lines = draft.text.split('\n'); Object.assign(d, { eol: draft.eol, code: draft.code, id: draft.id, mtime: draft.mtime, size: draft.size, hash: draft.hash, forced: true, loading: false, drafts: draft.files || [] }); if (draft.at) d.sel = { a: d.put(draft.at), h: d.put(draft.at) }; }
    this.docs.splice(this.doc ? this.docs.indexOf(this.doc) + 1 : 0, 0, d); if ((path || draft) && one && !one.path && !one.dirty && !one.loading && one.lines.length === 1 && !one.lines[0]) { this.docs.splice(this.docs.indexOf(one), 1); this.gone(one); }
    this.known(d); this.show(d); watchDoc(d, true); if (path && !draft) this.load(d, at); else if (path) this.check(d); return d;
  }
  known(d) { const k = langOf(d.path || '', d.lines[0]); if (!d.chosen) { d.lang = k ? langs(k) : null; d.fresh(); } Object.assign(d, indentOf(d.lines, k)); }
  async bytes(d, size) {               // large files show how far it is
    if (!size) return fs.read(d.path, MOST); const parts = []; let n = 0, t = 0; await fs.call('read', d.path, 0, MOST, { onpart: p => { parts.push(p.slice()); n += p.length; if (this.doc === d && size > 3e6 && Date.now() - t > 100) { t = Date.now(); this.where.textContent = `Reading, ${Math.round(n / size * 100)}%`; } } }); return cat(...parts);
  }
  async load(d, at) {
    try {
      const [st] = await fs.stat(d.path); if (d.closed) return; if (!st) { d.loading = false; this.show(d); return; } if (st.type === 'd') { this.drop(d); openFiles(d.path); return; }
      const b = await this.bytes(d, st.size); if (d.closed) return; const { text, code } = decodeText(b), { lines, eol } = splitText(text);
      Object.assign(d, { lines, eol, code, mtime: st.mtime, size: st.size, hash: hashOf(b), loading: false, cut: st.size > MOST }); if (at) d.sel = { a: d.put(at), h: d.put(at) }; this.known(d); if (this.doc === d) { this.view.layout(); this.show(d); if (at) this.view.select(at, at, 'middle'); }
      if (d.cut) this.say(d, `This file has ${mb(st.size)}. Only the first ${mb(MOST)} are shown, and it cannot be saved from here.`);
    } catch (e) { toast(e.message, true); if (!d.closed) this.drop(d); }
  }
  // another program may have written the file, or removed it
  async check(d) {
    if (d.saving || d.loading || d.closed || d.cut || !d.path) return; if (d.checking) { d.checking = 2; return; } const now = Date.now(); if (now < d.calm) { d.later ||= setTimeout(() => { d.later = 0; this.check(d); }, d.calm - now); return; } d.checking = 1;
    try {
      const path = d.path, [st] = await fs.stat(path); if (d.saving || d.path !== path) return; if (!st || st.type === 'd') { if (d.size >= 0 && !d.lost) { d.lost = true; if (!d.dirty) d.forced = true; this.say(d, 'This file is not there any more. The text is still here: saving puts it back.'); this.title(); } return; }
      if (d.lost) { d.lost = false; this.say(d); } if (st.mtime === d.mtime && st.size === d.size && (Date.now() - st.mtime > 4000 || st.size > 4e6)) return;
      const b = await fs.read(path, MOST), h = hashOf(b); if (d.saving || d.path !== path || d.closed) return; if (h === d.hash && b.length === d.size) { d.mtime = st.mtime; return; }
      const take = () => { this.reread(d, b, st, h); this.say(d); }; if (!d.dirty) return take();
      if (d.asked !== h) { d.asked = h; this.say(d, 'Another program has changed this file, and you have, too.', ['Read it again', take], ['Keep my text', () => { Object.assign(d, { mtime: st.mtime, size: st.size, hash: h }); this.say(d); }]); }
    } catch {} finally { const more = d.checking === 2; d.checking = 0; d.calm = Date.now() + 8 * (Date.now() - now); if (more) this.check(d); }
  }
  reread(d, b, st, h) {                // only what differs is changed, and it can be taken back
    const { text, code } = decodeText(b), { lines, eol } = splitText(text), o = d.lines, top = o.length, n = Math.min(lines.length, top), s = d.sel, end = l => ({ l, c: o[l].length }); let i = 0, j = 0; while (i < n && o[i] === lines[i]) i++; while (j < n - i && o[top - 1 - j] === lines[lines.length - 1 - j]) j++;
    const m = lines.slice(i, lines.length - j); d.rest(); if (i) d.edit(end(i - 1), end(top - 1 - j), ['', ...m]); else if (j) d.edit({ l: 0, c: 0 }, { l: top - j, c: 0 }, [...m, '']); else d.edit({ l: 0, c: 0 }, d.end, lines);
    const shift = p => d.put(p.l >= top - j ? { l: p.l + d.lines.length - top, c: p.c } : p); d.sel = { a: shift(s.a), h: shift(s.h) }; Object.assign(d, { eol, code, mtime: st.mtime, size: st.size, hash: h, asked: 0 }); d.keep(); d.rest(); this.undraft(d); if (this.doc === d) { this.view.draw(); this.view.sync(); } this.title(); this.stat();
  }
  async save(as, d = this.doc) {       // -> saved?
    if (d.loading) return false; if (!guestReady) { toast('The system is still starting. Save again in a moment.', true); return false; } while (d.saving) await d.saving; if (d.cut) { toast('Only a part of this file is here. Saving would cut it off.', true); return false; } let path = d.path;
    if (as || !path) { path = await pickPath({ title: 'Save as', save: true, path: path || `${pickedIn || HOME}/New document.txt`, parent: this.win }); if (!path) return false; }
    let b = d.bytes(); if (!b) { if (!await ask({ title: 'Other characters', text: `${CHARSETS[d.code]} does not have all the characters of this text.`, buttons: ['Cancel', 'Save as UTF-8'], parent: this.win })) return false; d.code = 'utf-8'; b = d.bytes(); }
    const same = path === d.path;
    try {
      if (same && d.size >= 0) { const [st] = await fs.stat(path); if (st && (st.mtime !== d.mtime || st.size !== d.size) && hashOf(await fs.read(path, MOST)) !== d.hash && !await ask({ title: 'Changed by another program', text: `“${baseOf(path)}” is not as it was when you opened it. Write over what is in it now?`, buttons: ['Cancel', 'Write over it'], danger: true, parent: this.win })) return false; b = d.bytes(); }
      let done; d.saving = new Promise(r => { done = r; }); d.saved = done; d.rest(); const mark = d.mark; await this.write(d, path, b, same ? d.size >= 0 && !d.lost : (await fs.stat(path)).length); const [st] = await fs.stat(path); d.keep(mark); Object.assign(d, { path, mtime: st ? st.mtime : 0, size: b.length, hash: hashOf(b), lost: false, asked: 0 }); if (!same) { watchDoc(d, true); this.known(d); } this.undraft(d); if (d.dirty) this.draft(d); this.say(d); ctl('S'); return true;      // dirty: something was typed meanwhile
    } catch (e) { toast(`${baseOf(path)} was not saved: ${e.message}`, true); this.draft(d); return false; } finally { this.free(d); this.title(); this.stat(); if (this.doc === d) this.view.draw(); }
  }
  free(d) { const f = d.saved; d.saving = d.saved = null; if (f) f(); }
  // What replaces a file is written next to the drafts first: if the page is closed in the middle of it, or the disk is full, the old one is still whole
  async write(d, path, b, over) { if (!over && b.length < 60000) return writeFile(path, b); const t = `${DRAFTS}/${d.id}.new`; try { await fs.call('mkdirs', DRAFTS); await writeFile(t, b); await fs.sh(`cat ${sh(t)} > ${sh(path)}`); } finally { fs.call('delete', t).catch(() => {}); } }
  async pick() { const p = await pickPath({ title: 'Open', parent: this.win, dir: this.doc.path && dirOf(this.doc.path) }); if (p) this.open(p); }
  say(d, text, ...acts) { d.said = text ? [text, acts] : null; if (this.doc === d) this.tell(); }
  tell() { const s = this.doc.said; this.note.hidden = !s; if (s) this.note.replaceChildren(el('span', {}, s[0]), ...s[1].map(([n, f]) => el('button', { class: 'btn', onclick: f }, n)), el('button', { class: 'fb', 'aria-label': 'Close', html: icon('x'), onclick: () => this.say(this.doc) })); }

  // ---- a copy of what is not saved yet goes to the disk soon after each change, for when the page is closed all the same
  // Each goes to a new name, and the one before is deleted after that: whatever happens in between, one of them is whole
  draftOf(d) { return { path: d.path, id: d.id, eol: d.eol, code: d.code, mtime: d.mtime, size: d.size, hash: d.hash, at: d.sel.h, when: Date.now(), files: d.drafts, text: d.lines.join('\n') }; }
  draft(d) { d.waits ||= setTimeout(() => this.keepDraft(d), clamp(12 * (d.cost || 0), 1500, 30000)); }
  async keepDraft(d) {
    clearTimeout(d.waits); d.waits = 0; if (d.closed || !guestReady) return; if (!d.dirty) return this.undraft(d); const t = Date.now(), old = d.drafts, f = `${DRAFTS}/${d.id}-${t.toString(36)}.json`; d.storing = (d.storing || 0) + 1;
    try { await (draftsDir ||= fs.call('mkdirs', DRAFTS).catch(() => { draftsDir = null; })); d.drafts = [...old, f]; await writeFile(f, JSON.stringify(this.draftOf(d))); d.drafts = [f]; d.unkept = false; if (old.length) await fs.call('delete', ...old).catch(() => {}); ctl('S'); } catch { d.drafts = [...old, f]; d.unkept = true; }
    d.storing--; d.cost = Date.now() - t; if (d.closed || !d.dirty) this.undraft(d);
  }
  undraft(d) { clearTimeout(d.waits); d.waits = 0; if (d.drafts.length) { fs.call('delete', ...d.drafts.splice(0)).catch(() => {}); } }

  // ---- tabs
  show(d) {
    const v = this.view; if (this.doc && this.doc !== d) this.doc.scroll = [v.sc.scrollLeft, v.sc.scrollTop]; const other = v.doc !== d; this.doc = d; v.doc = d; v.readonly = v.ta.readOnly = d.loading || !!d.cut; if (other) { v.goal = null; v.layout(); v.extent(); [v.sc.scrollLeft, v.sc.scrollTop] = d.scroll || [0, 0]; }
    v.draw(); v.sync(); this.title(); this.stat(); this.tell(); if (!this.bar.hidden) this.search();
  }
  title() {
    const d = this.doc, name = x => x.path ? baseOf(x.path) : 'New document'; if (!d) return; this.win.setTitle(`${d.dirty ? '• ' : ''}${name(d)}${d.path ? ` (${dirOf(d.path)})` : ''}`); this.runs.hidden = !/\.(py|sh|js|lua|java|c)$/.test(d.path || ''); this.back.disabled = !d.undos.length; this.fwd.disabled = !d.redos.length;
    this.tabbar.hidden = this.docs.length < 2; if (this.tabbar.hidden) return; const now = JSON.stringify(this.docs.map(x => [x.id, x.path, x.dirty, x === d])); if (this.drawn === now) return; this.drawn = now;
    this.tabbar.replaceChildren(...this.docs.map(x => el('div', { class: 'ftab', role: 'tab', 'aria-selected': x === d, tabIndex: 0, title: x.path || '', onclick: () => { this.show(x); this.view.focus(); }, onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { this.show(x); this.view.focus(); e.preventDefault(); } }, onauxclick: e => { if (e.button === 1) this.close(x); } }, el('span', {}, (x.dirty ? '• ' : '') + name(x)), el('button', { class: 'wb', 'aria-label': `Close ${name(x)}`, html: icon('x'), onclick: e => { e.stopPropagation(); this.close(x); } })))); $('[aria-selected=true]', this.tabbar).scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  async close(d = this.doc) { if (this.docs.length === 1) return this.win.close(); if (d.dirty) { this.show(d); if (!await this.leave([d])) return; } this.drop(d); this.view.focus(); }
  drop(d) { const i = this.docs.indexOf(d); if (i < 0) return; this.gone(d); this.docs.splice(i, 1); if (!this.docs.length) return this.win.destroy(); if (this.doc === d) this.show(this.docs[Math.min(i, this.docs.length - 1)]); else this.title(); }
  gone(d) { d.closed = true; watchDoc(d); this.undraft(d); }
  quit() { for (const d of this.docs) { clearTimeout(d.waits); d.waits = 0; d.drafts = []; } this.win.destroy(); }      // without a question, and without deleting the copies
  async leave(l) {                     // -> may these be closed?
    const names = l.map(d => `“${d.path ? baseOf(d.path) : 'New document'}”`), r = await ask({ title: 'Not saved yet', text: l.length === 1 ? `Save the changes to ${l[0].path ? names[0] : 'the new document'}?` : `Save the changes to ${names.slice(0, 5).join(', ')}${l.length > 5 ? ` and ${l.length - 5} more` : ''}?`, buttons: ['Cancel', 'Discard', l.length > 1 ? 'Save all' : 'Save'], parent: this.win }); if (!r) return false;
    if (r.button !== 'Discard') for (const d of l) { this.show(d); if (!await this.save(false, d)) return false; } return true;
  }
  typed() { const d = this.doc; if (d.size < 0 && !d.path && !d.chosen && d.undos.length < 30) { const k = langOf('', d.lines[0]); if (k !== (d.lang ? d.lang.key : null) && k) { d.lang = langs(k); d.fresh(); } } this.draft(d); this.title(); if (!this.bar.hidden) { clearTimeout(this.counting); this.counting = setTimeout(() => this.count(), 200); } }

  // ---- finding
  showFind(more) { const v = this.view, { a, b } = v.range(); this.bar.hidden = false; if (a.l === b.l && a.c !== b.c) this.q.value = this.opt.re ? this.q.value : this.doc.text(a, b); this.from = a; this.search(); const f = more && this.q.value ? this.by : this.q; f.focus(); f.select(); }
  closeFind() { this.bar.hidden = true; this.view.find = null; this.view.draw(); this.view.focus(); }
  search(go) {                         // go: to the first one, while the word is being typed
    const v = this.view; let re = null; this.q.classList.remove('bad'); try { re = TextDoc.pattern(this.q.value, this.opt); } catch { this.q.classList.add('bad'); this.hits.textContent = 'Not a regular expression'; v.find = null; v.draw(); return; }
    v.find = re; if (go && re) { const r = this.doc.find(re, this.from || v.range().a); if (r) v.select(r.a, r.b, 'middle'); } v.draw(); this.count();
  }
  count() { const v = this.view; if (!v.find || !this.doc) { this.hits.textContent = ''; return; } const { n, k } = this.doc.count(v.find, v.range().a), many = n >= 1e5 ? 'more than ' : ''; this.hits.textContent = !n ? 'Not found' : k ? `${k.toLocaleString()} of ${many}${n.toLocaleString()}` : many + n.toLocaleString(); this.q.classList.toggle('bad', !n); }
  next(back) { const v = this.view; if (!v.find) { if (!this.q.value) return this.showFind(); this.search(); if (!v.find) return; } const { a, b } = v.range(), r = this.doc.find(v.find, back ? a : b, back); if (r) { this.from = r.a; v.select(r.a, r.b, 'middle'); } this.count(); }
  swap() { const v = this.view; if (!v.find || v.readonly) return; const { a, b } = v.range(), r = this.doc.find(v.find, a); if (r && samePlace(r.a, a) && samePlace(r.b, b)) { this.doc.rest(); const e = this.doc.replace(v.find, this.by.value, a, !this.opt.re); this.doc.rest(); if (e) { v.select(e, e, 'typed'); this.typed(); } } this.next(); }
  swapAll() { const v = this.view; if (!v.find || v.readonly) return; this.doc.rest(); const n = this.doc.replaceAll(v.find, this.by.value, !this.opt.re), { a, h } = this.doc.sel; v.select(a, h, 'typed'); this.doc.rest(); if (n) this.typed(); this.count(); toast(n ? `${n.toLocaleString()} replaced` : 'Not found'); }
  async goto() { const d = this.doc, r = await ask({ title: 'Go to line', fields: [{ name: 'l', label: `Line, 1 to ${d.lines.length.toLocaleString()}`, value: String(d.sel.h.l + 1) }], buttons: ['Cancel', 'Go'], parent: this.win }), m = r && /^\s*(\d+)(?:\s*[:,]\s*(\d+))?/.exec(r.values.l.replace(/(\d)[.,’ ](?=\d{3}\b)/g, '$1')); if (m) this.view.select({ l: m[1] - 1, c: m[2] ? m[2] - 1 : 0 }, undefined, 'middle'); this.view.focus(); }

  // ---- the line below, and menus
  stat() {
    const d = this.doc, { a, b } = this.view.range(), s = d.lines[d.sel.h.l]; if (d.loading) { this.where.textContent = 'Reading…'; return; } const n = samePlace(a, b) ? 0 : a.l === b.l ? b.c - a.c : b.l - a.l < 5000 ? d.text(a, b).length : 0;
    this.where.textContent = `Line ${(d.sel.h.l + 1).toLocaleString()} of ${d.lines.length.toLocaleString()}, column ${columnOf(s.length > 1e5 ? '' : s, Math.min(d.sel.h.c, s.length), this.view.tab) + 1}` + (samePlace(a, b) ? '' : a.l === b.l ? ` (${n} selected)` : ` (${(b.l - a.l + 1).toLocaleString()} lines selected)`);
    this.lang.textContent = d.lang ? LANGNAMES[d.lang.key] : 'Text'; this.indents.textContent = d.tabs ? 'Tabs' : `${d.indent} spaces`; this.ends.textContent = d.lines[0].endsWith('\r') && d.eol === '\n' ? 'Mixed line ends' : { '\n': 'LF', '\r\n': 'CRLF', '\r': 'CR' }[d.eol]; this.code.textContent = CHARSETS[d.code]; this.back.disabled = !d.undos.length; this.fwd.disabled = !d.redos.length;
  }
  choices(k) {
    const d = this.doc, v = this.view, done = other => { if (other) { d.forced = true; this.draft(d); } this.title(); this.stat(); v.draw(); v.focus(); };
    if (k === 'lang') return [['', 'Text'], ...Object.entries(LANGNAMES)].map(([x, n]) => ({ label: n, check: (d.lang ? d.lang.key : '') === x, run: () => { d.lang = x ? langs(x) : null; d.chosen = true; d.fresh(); done(); } }));
    if (k === 'indents') return [{ label: 'Tabs', check: d.tabs, run: () => { d.tabs = true; done(); } }, ...[2, 3, 4, 8].map(n => ({ label: `${n} spaces`, check: !d.tabs && d.indent === n, run: () => { d.tabs = false; d.indent = n; done(); } })), '-', ...[2, 4, 8].map(n => ({ label: `A tab is ${n} columns wide`, check: look().tab === n, run: () => { look().tab = n; saveCfg(); for (const e of editors) e.dress(); done(); } }))];
    if (k === 'ends') return Object.entries(EOLS).map(([x, n]) => ({ label: n, check: d.eol === x, run: () => { const t = d.lines.some(s => s.includes('\r')); if (t) { d.rest(); d.edit({ l: 0, c: 0 }, d.end, d.lines.join('\n').replace(/\r\n?/g, '\n')); d.sel = { a: d.put(d.sel.a), h: d.put(d.sel.h) }; d.rest(); } const other = d.eol !== x; d.eol = x; done(other); } }));
    return Object.entries(CHARSETS).map(([x, n]) => ({ label: n, check: d.code === x, run: () => { const other = d.code !== x; d.code = x; done(other); } }));
  }
  menu(x, y) {
    const v = this.view, { a, b } = v.range(), some = !samePlace(a, b), ro = v.readonly;
    popup([{ label: 'Undo', icon: 'undo', key: 'Ctrl+Z', off: ro || !this.doc.undos.length, run: () => { v.undo(); v.focus(); } }, { label: 'Redo', icon: 'redo', key: 'Ctrl+Y', off: ro || !this.doc.redos.length, run: () => { v.redo(); v.focus(); } }, '-', { label: 'Cut', icon: 'cut', key: 'Ctrl+X', off: ro || !some, run: () => { copied(v.taken(), true); v.cut(); v.focus(); } }, { label: 'Copy', icon: 'copy', key: 'Ctrl+C', off: !some, run: () => { copied(v.taken(), true); v.focus(); } },
      { label: 'Paste', icon: 'paste', key: 'Ctrl+V', off: ro, run: () => { v.focus(); navigator.clipboard.readText().then(t => v.paste(t), () => toast('Press Ctrl+V to paste here.')); } }, { label: 'Select all', key: 'Ctrl+A', run: () => { v.select({ l: 0, c: 0 }, this.doc.end, 'drag'); v.focus(); } }, '-', { label: 'Find and replace', icon: 'search', key: 'Ctrl+F', run: () => this.showFind() }, { label: 'Comment or uncomment', key: 'Ctrl+/', off: ro || !!this.doc.lang && !this.doc.lang.comment, run: () => { v.comment(); v.focus(); } }, { label: 'Go to line…', key: 'Ctrl+G', run: () => this.goto() }], x, y);
  }
  more() {
    const d = this.doc, size = n => { look().size = clamp(n, 8, 32); saveCfg(); for (const e of editors) e.dress(); };
    return [{ label: 'Save as…', icon: 'save', key: 'Ctrl+Shift+S', run: () => this.save(true) }, { label: 'Read it again from the disk', icon: 'reload', off: !d.path || d.loading, run: async () => { const [st] = await fs.stat(d.path); if (!st) return toast('This file is not on the disk.', true); const b = await fs.read(d.path, MOST); this.reread(d, b, st, hashOf(b)); } }, { label: 'Show it in its folder', icon: 'folder', off: !d.path, run: () => { const w = openFiles(dirOf(d.path)); setTimeout(() => w.view && w.view.select([baseOf(d.path)], true), 400); } }, { label: 'Save to your computer', icon: 'download', run: () => save(d.path ? baseOf(d.path) : 'New document.txt', [d.bytes() || enc.encode(d.text())]) },
      '-', { label: 'Go to line…', key: 'Ctrl+G', run: () => this.goto() }, { label: 'Wrap lines', check: look().wrap, key: 'Alt+Z', run: () => this.wrapping.click() }, { label: 'Larger text', key: 'Ctrl++', run: () => size(look().size + 1) }, { label: 'Smaller text', key: 'Ctrl+-', run: () => size(look().size - 1) }, '-', { label: 'New window', icon: 'window', run: () => openEditor() }, { label: 'Close tab', icon: 'x', key: 'Alt+W', run: () => this.close() }, '-', { label: 'Keys…', icon: 'keyboard', run: () => tell_('Keys', el('div', { class: 'ekeys' }, KEYLIST.flatMap(([k, t]) => [el('kbd', {}, k), el('span', {}, t)]))) }];
  }
  async run() { const d = this.doc; if (d.dirty && !await this.save()) return; const path = d.path, f = sh(path), c = { py: `python3 ${f}`, sh: `bash ${f}`, js: `qjs ${f}`, lua: `lua5.4 ${f}`, java: `d=$(mktemp -d) && javac -d $d ${f} && java -cp $d ${sh(baseOf(path).slice(0, -5))}`, c: `tcc -run ${f}` }[extOf(path)]; inTerminal(`${c}; echo; read -n1 -rsp 'It ended. Press a key.'`, baseOf(path), dirOf(path)); }
  key(e) {
    const c = e.ctrlKey || e.metaKey, in_ = this.bar.contains(e.target); let k = e.key.length === 1 ? e.key.toLowerCase() : e.key; if (e.getModifierState('AltGraph')) return; if ((c || e.altKey) && k > '\x7f' && /^Key.$/.test(e.code)) k = e.code[3].toLowerCase(); const tab = i => { const n = this.docs.length; this.show(this.docs[(i + n) % n]); this.view.focus(); }, at = this.docs.indexOf(this.doc);
    const f = c && !e.altKey ? { s: () => this.save(e.shiftKey), f: () => this.showFind(), h: () => this.showFind(true), g: () => e.shiftKey ? this.next(true) : this.goto(), o: () => this.pick(), '+': () => this.size(1), '=': () => this.size(1), '-': () => this.size(-1), 0: () => { look().size = 12; this.size(1); }, F4: () => this.close(), PageDown: () => tab(at + 1), PageUp: () => tab(at - 1), Tab: () => tab(at + (e.shiftKey ? -1 : 1)) }[k]
      : e.altKey && !c ? { n: () => this.open(), t: () => this.open(), w: () => this.close(), z: () => this.wrapping.click(), PageDown: () => tab(at + 1), PageUp: () => tab(at - 1), ...(/^[1-9]$/.test(k) && k <= this.docs.length ? { [k]: () => tab(k - 1) } : {}) }[k]
      : { F3: () => this.next(e.shiftKey), F5: this.runs.hidden ? undefined : () => this.run(), Escape: this.bar.hidden ? undefined : () => this.closeFind(), Enter: in_ && e.target === this.q ? () => this.next(e.shiftKey) : in_ && e.target === this.by ? () => this.swap() : undefined }[k];
    if (f) { e.preventDefault(); e.stopPropagation(); f(); }
  }
  size(d) { look().size = clamp(look().size + d, 8, 32); saveCfg(); for (const e of editors) e.dress(); }
}
const KEYLIST = [['Ctrl+S', 'Save'], ['Ctrl+O', 'Open'], ['Alt+N, Alt+W', 'New tab, close tab'], ['Alt+1 to 9', 'Go to a tab'], ['Ctrl+Z, Ctrl+Y', 'Undo, redo'], ['Ctrl+F, Ctrl+H', 'Find, replace'], ['F3, Shift+F3', 'Next, previous'], ['Ctrl+G', 'Go to line'], ['Ctrl+D', 'Select the word, then where it comes next'], ['Ctrl+L', 'Select the line'], ['Tab, Shift+Tab', 'Indent lines more, less'], ['Ctrl+/', 'Comment or uncomment lines'], ['Alt+↑, Alt+↓', 'Move lines up, down'], ['Ctrl+Shift+D', 'Duplicate lines'], ['Ctrl+Shift+K', 'Delete lines'], ['Alt+Z', 'Wrap lines'], ['F5', 'Run the program']];

function openEditor(path, draft, at) { // draft: text that is not saved yet; at: { l, c } to go to
  if (path) for (const e of editors) { const d = e.docs.find(d => d.path === path); if (d) { e.show(d); e.win.focus(); if (at) e.view.select(at, at, 'middle'); return e.win; } }
  const z = e => +e.win.root.style.zIndex || 0, e = (path || draft) && [...editors].filter(e => e.win.desk === Win.desk).sort((a, b) => z(b) - z(a))[0] || new EditWin(); e.open(path, draft, at); e.win.focus(); return e.win;
}
function restoreEditor({ tabs, at }) { const e = new EditWin(); for (const t of tabs) e.open(t.path, t.draft, t.at); if (e.docs[at]) e.show(e.docs[at]); return e.win; }
const allDocs = () => [...editors].flatMap(e => e.docs.map(d => [e, d]));
// all that is not saved to its draft, now: before the page or the machine goes away
const saveDrafts = () => Promise.all(allDocs().filter(([, d]) => d.waits).map(([e, d]) => e.keepDraft(d)));
const turnOff = op => Promise.race([saveDrafts(), wait(4000)]).then(() => ctl(op));
document.addEventListener('visibilitychange', () => { if (document.hidden) saveDrafts(); });
addEventListener('beforeunload', e => { if (allDocs().some(([e, d]) => !e.aside && d.dirty && (d.waits || d.storing || d.unkept || !guestReady || !keeping))) { saveDrafts(); e.preventDefault(); } });
// The machine is there (again).  Windows from before go on, and texts that the page was closed with are offered
let offered = null;
async function lostDrafts() {
  draftsDir = null; for (const [e, d] of allDocs()) { e.aside = false; e.free(d); if (d.dirty) e.draft(d); e.check(d); }
  const l = (await fs.list(DRAFTS).catch(() => ({ entries: [] }))).entries.filter(e => e.name.endsWith('.json')), open = new Map(allDocs().map(([, d]) => [d.id, d])), ids = new Map(), bad = [], texts = slept.splice(0); if (!l.length && !texts.length) return;
  for (const e of l) { const id = e.name.replace(/(-\w+)?\.json$/, ''), f = join(DRAFTS, e.name); if (open.has(id)) { if (!open.get(id).drafts.includes(f)) bad.push(f); continue; } let d = null; try { d = JSON.parse(dec.decode(await fs.read(f, 1 << 28))); } catch {} const x = ids.get(id) || { files: [] }; ids.set(id, x); x.files.push(f); if (d && typeof d.text === 'string' && !(x.d && x.d.when > d.when)) x.d = d; }
  for (const d of texts) { const x = ids.get(d.id) || { files: [] }; if (!open.has(d.id) && !(x.d && x.d.when > d.when)) { x.d = d; x.add = true; ids.set(d.id, x); } }      // state.js: from a machine that could not go on
  const found = []; for (const { d, files, add } of ids.values()) {       // not what cannot be read, and not what has been saved after all
    let b = null; if (d && d.path) try { b = await fs.read(d.path, MOST); } catch {} const x = b && encodeText(d.text.split('\n').join(d.eol), d.code); if (!d || x && x.length === b.length && hashOf(x) === hashOf(b)) bad.push(...files); else { found.push(Object.assign(d, { files })); if (add) try { const f = `${DRAFTS}/${d.id}-${Date.now().toString(36)}.json`; await fs.call('mkdirs', DRAFTS); await writeFile(f, JSON.stringify(d)); files.push(f); } catch { texts.kept = true; } } }
  if (texts.length && !texts.kept) forgetSleep();
  if (bad.length) fs.call('delete', ...bad).catch(() => {}); if (!found.length) return;
  const drop = () => fs.call('delete', ...found.flatMap(d => d.files)).catch(() => {}), name = d => `“${d.path ? baseOf(d.path) : (d.text.trim().split('\n')[0] || 'New document').slice(0, 30)}”`;
  if (offered) offered.remove(); const t = offered = toast([el('b', {}, 'Text that was not saved'), el('p', {}, `The page was closed with changes to ${found.slice(0, 3).map(name).join(', ')}${found.length > 3 ? ` and ${found.length - 3} more` : ''}. They are still here.`), el('div', { class: 'btns' }, el('button', { class: 'btn main', onclick: () => { t.remove(); restoreEditor({ tabs: found.map(d => ({ path: d.path, draft: d })), at: 0 }); } }, 'Open'), el('button', { class: 'btn', onclick: () => { t.remove(); drop(); } }, 'Throw away'))]); t.classList.add('stay');
}
