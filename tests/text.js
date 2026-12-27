// node tests/text.js: what the text editor does to a text, without a page: encodings, undo, search, colours, wrapping
'use strict';
const assert = require('assert'), { TextDoc, decodeText, encodeText, splitText, langs, langOf, breaksOf, columnOf, placeOf, LANGNAMES, LANGEXT } = require('../web/text.js');
const load = b => { const { text, code } = decodeText(b), { lines, eol } = splitText(text); return new TextDoc(lines, eol, code); }, at = (l, c) => ({ l, c }), same = (a, b) => Buffer.from(a).equals(Buffer.from(b));
let seed = +process.argv[2] || 1; const rnd = n => { seed = seed * 48271 % 2147483647; return seed % n; };
// bytes come out as they went in, whatever they are
const all = Uint8Array.from({ length: 256 }, (_, i) => i), utf = s => new TextEncoder().encode(s);
for (const [n, b, code, eol] of [['plain', utf('a\nb\n'), 'utf-8', '\n'], ['empty', utf(''), 'utf-8', '\n'], ['Windows', utf('a\r\nb\r\n'), 'utf-8', '\r\n'], ['Mac', utf('a\rb'), 'utf-8', '\r'], ['mixed', utf('a\r\nb\nc\r'), 'utf-8', '\n'], ['BOM', utf('\ufeffä\n'), 'utf-8-bom', '\n'], ['Latin', Buffer.from('caf\xe9 \x80\x81\n', 'latin1'), 'latin1', '\n'], ['all bytes', all, 'latin1'], ['UTF-16', Buffer.from('\ufeffhä\r\n', 'utf16le'), 'utf-16le', '\r\n'], ['UTF-16 BE', Buffer.from('\ufeffhä\n', 'utf16le').swap16(), 'utf-16be', '\n'], ['odd', Uint8Array.of(0xff, 0xfe, 65), 'latin1'], ['NUL', utf('a\0b\u2028c'), 'utf-8']]) {
  const d = load(new Uint8Array(b)); assert.equal(d.code, code, n); if (eol) assert.equal(d.eol, eol, n); assert(same(d.bytes(), b), n);
}
assert.equal(encodeText('ł', 'latin1'), null); assert.equal(decodeText(Uint8Array.of(0x80, 0x9f)).text, '€Ÿ');
// changes against plain strings, all taken back, all made again
const where = (s, i) => { const l = s.slice(0, i).split('\n'); return at(l.length - 1, l[l.length - 1].length); };
{ const d = new TextDoc(['one', 'two', '/* three */', 'four']); d.lang = langs('c'); d.learn(9); let s = d.text(); const past = [s];
  for (let i = 0; i < 4000; i++) {
    const a = rnd(s.length + 1), b = Math.min(s.length, a + (rnd(3) ? 0 : rnd(12))), t = ['', 'x', ' ', '\n', '/*', '*/', 'ab\ncd\n', '\n\n\n'][rnd(8)], e = d.edit(where(s, a), where(s, b), t);
    const n = s.slice(0, a) + t + s.slice(b); if (n !== s) { past.push(n); s = n; } assert.equal(d.text(), s); assert.deepEqual(e, where(s, a + t.length)); if (!rnd(3)) d.learn(rnd(d.lines.length + 2));
    if (!rnd(40)) { d.learn(1e9); const f = new TextDoc(d.lines.slice()); f.lang = d.lang; f.learn(1e9); assert.deepEqual(d.states, f.states, 'the states of the lines after ' + i); }
  }
  const n = Math.min(3000, past.length - 1); for (let i = 1; i <= n; i++) { assert(d.undo()); if (!(i % 50)) assert.equal(d.text(), past[past.length - 1 - i]); } assert(!d.undo()); while (d.redo()); assert.equal(d.text(), s);
}
// typing is taken back word by word
{ const d = new TextDoc(['']); let p = at(0, 0); for (const c of 'hello big world') { p = d.edit(p, p, c, 'type'); d.sel = { a: p, h: p }; } assert.equal(d.undos.length, 3); d.undo(); assert.equal(d.text(), 'hello big '); d.undo(); d.undo(); assert.equal(d.text(), ''); assert(!d.dirty); d.redo(); assert(d.dirty); d.keep(); assert(!d.dirty);
  p = d.end; for (let i = 0; i < 3; i++) p = d.edit(at(0, p.c - 1), p, '', 'back') && at(0, p.c - 1); assert.equal(d.text(), 'hel'); d.undo(); assert.equal(d.text(), 'hello '); assert(!d.dirty);
  d.edit(at(0, 0), at(0, 1), '', 'del'); d.edit(at(0, 0), at(0, 1), '', 'del'); d.undo(); assert.equal(d.text(), 'hello ');
  d.edit(at(0, 6), at(0, 6), 'k', 'compose'); d.edit(at(0, 6), at(0, 7), 'か', 'compose'); d.edit(at(0, 6), at(0, 7), '蚊か', 'compose'); assert.equal(d.text(), 'hello 蚊か'); d.undo(); assert.equal(d.text(), 'hello '); }
// search
{ const d = new TextDoc(['One two', 'two (one)', 'TWO', 'x.y xzy']), P = TextDoc.pattern; const f = (q, p, back, o) => { const r = d.find(P(q, o), p, back); return r && [r.a.l, r.a.c, r.b.c].join(); };
  assert.equal(f('two', at(0, 0)), '0,4,7'); assert.equal(f('two', at(0, 5)), '1,0,3'); assert.equal(f('two', at(2, 1)), '0,4,7'); assert.equal(f('two', at(0, 4), true), '2,0,3'); assert.equal(f('two', at(1, 0), true), '0,4,7'); assert.equal(f('TWO', at(0, 0), false, { exact: true }), '2,0,3'); assert.equal(f('(one)', at(0, 0)), '1,4,9'); assert.equal(f('nothing', at(0, 0)), null); assert.equal(f('one', at(0, 1)), '1,5,8'); assert.equal(f('one', at(0, 0), true), '1,5,8');
  assert.equal(f('x.y', at(3, 1)), '3,0,3'); assert.equal(f('x.y', at(3, 1), false, { re: true }), '3,4,7'); assert.equal(f('w', at(0, 0), false, { word: true }), null); assert.throws(() => P('(', { re: true })); assert.deepEqual(d.count(P('two'), at(1, 0)), { n: 3, k: 2 }); assert.deepEqual(d.count(P('^', { re: true })), { n: 0, k: 0 });
  assert.equal(d.replaceAll(P('two'), 'a$1\\n', true), 3); assert.equal(d.text(), 'One a$1\\n\na$1\\n (one)\na$1\\n\nx.y xzy'.replace('\n\na', '\na')); d.undo(); assert.equal(d.text(), 'One two\ntwo (one)\nTWO\nx.y xzy');
  assert.equal(d.replaceAll(P('(\\w)(\\w+)', { re: true }), '$2\\n$1'), 6); assert.equal(d.lines[0], 'ne'); d.undo(); assert.equal(d.undos.length, 0); assert.equal(d.replaceAll(P('zz'), ''), 0); d.replace(P('one'), 'three\nfour', at(1, 5), true); assert.equal(d.lines[2], 'four)'); }
// colours
const show = (k, ...lines) => { const d = new TextDoc(lines); d.lang = langs(k); d.learn(1e9); return lines.map((s, i) => { const o = d.colours(i), r = []; let p = 0; for (let j = 0; j < o.length; j += 2) { if (o[j + 1]) r.push(o[j + 1] + ':' + s.slice(p, o[j])); assert(o[j] >= p && o[j] <= s.length); p = o[j]; } return r.join(' '); }); };
const is = (k, lines, want) => assert.deepEqual(show(k, ...lines), want, k);
is('c', ['#include <a.h>', 'int f(char *s) /* a', 'b */ { return "x\\"y"; } // c', "if (x == 0x1f) g('\"');"], ['p:#include <a.h>', 'k:int f:f k:char c:/* c: a', 'c:b */ k:return s:"x\\"y" c:// c', "k:if n:0x1f f:g s:'\"'"]);
is('js', ['const a = /[/"]+/g, b = 4 / 2; `x', '${1} "`; null'], ['k:const s:/[/"]+/g n:4 n:2 s:` s:x', 's:${1} "` t:null']);
is('python', ['def f(self): """doc', "it's", '""" # c', '@x.y', "r'a' + 1.5e3"], ['k:def f:f t:self s:""" s:doc', "s:it's", 's:""" c:# c', 'p:@x.y', "s:'a' n:1.5e3"]);
is('sh', ['if [ "$x" ]; then echo $y # c', 'cat <<EOF >a', "don't", 'EOF', 'a=1; b="x', 'y"; fi'], ['k:if s:"$x" k:then t:echo v:$y c:# c', 'k:<<EOF', "s:don't", 'k:EOF', 'a:a n:1 a:b s:" s:x', 's:y" k:fi']);
is('html', ['<!-- a', 'b --><p class="x">it\'s</p>', '<script>let a = "</b>"', '</script><i>'], ['c:<!-- c: a', 'c:b --> k:<p a:class s:"x" k:> k:</p k:>', 'k:<script k:> k:let s:"</b>"', 'k:</script k:> k:<i k:>']);
is('json', ['{"a": "b", "c": [1, true]}'], ['a:"a" s:"b" a:"c" n:1 k:true']); is('yaml', ['- name: "x" # c', 'url: http://a#b'], ['a:- name s:"x" c:# c', 'a:url']); is('md', ['# T', '```c', '# x', '```', 'a `b` [c](d)'], ['k:# T', 's:```c', 's:# x', 's:```', 's:`b` f:[c](d)']);
is('lua', ['--[[ a', ']] local x = [[', ' y]]'], ['c:--[[ c: a', 'c:]] k:local s:[[', 's: y]]']); is('diff', ['+a', '-b', '@@ 1', '+++ x'], ['i:+a', 'd:-b', 'k:@@ 1', 'p:+++ x']); is('conf', ['[a]', 'b = "c" # d', '; e'], ['k:[a]', 'a:b s:"c" c:# d', 'c:; e']); is('sql', ['SELECT count(*) from t -- x'], ['k:SELECT t:count k:from c:-- x']);
for (const k of Object.keys(LANGNAMES)) { assert(langs(k), k); show(k, 'a "b" \'c\' /* 1', '# x <a b="c">', '', '*/ `y` -- z', '$a = {b: 1}; @c "', '日本 "é" ~ \0', '```', "it's"); const s = Array.from({ length: 300 }, () => String.fromCharCode(32 + rnd(95))).join(''); for (let i = 0; i < 40; i++) show(k, ...s.slice(rnd(290)).split(' ')); }
for (const [p, k, f] of [['/a/x.py', 'python'], ['/a/Makefile', 'make'], ['/root/.bashrc', 'sh'], ['/a/run', 'python', '#!/usr/bin/env python3'], ['/a/x.txt', null], ['/etc/fstab', 'conf'], ['/a/CMakeLists.txt', 'cmake'], ['/a/x.HPP', 'cpp'], ['/a/.gitignore', 'conf'], ['/a/.vimrc', 'vim']]) assert.equal(langOf(p, f), k, p);
assert.deepEqual(Object.keys(LANGEXT).sort(), Object.keys(LANGNAMES).sort());
// widths and rows
assert.equal(columnOf('\ta日b', 3, 4), 7); assert.equal(columnOf('a\tb', 2, 4), 4); assert.equal(placeOf('\ta日b', 5, 4), 2); assert.equal(placeOf('\ta日b', 7, 4), 3); assert.equal(placeOf('e\u0301x', 1, 4), 2); assert.equal(columnOf('😀x', 2, 4), 2);
assert.equal(breaksOf('hello world', 11, 4), null); assert.deepEqual(breaksOf('hello world', 10, 4), [6]); assert.deepEqual(breaksOf('aaaaaaaaaa', 4, 4), [4, 8]); assert.deepEqual(breaksOf('ab cd ef gh', 5, 4), [6]); assert.deepEqual(breaksOf('日本語', 4, 4), [2]); assert.deepEqual(breaksOf('a bbbbbbb', 4, 4), [2, 6]);
for (let i = 0; i < 300; i++) { const s = Array.from({ length: rnd(200) }, () => ' ab\t日x😀'[rnd(8)] || 'q').join(''), c = 4 + rnd(30), b = [0, ...(breaksOf(s, c, 4) || []), s.length]; for (let j = 1; j < b.length; j++) { assert(b[j] > b[j - 1] || !s); let w = 0; const t = s.slice(b[j - 1], b[j]).replace(/[ \t]+$/, ''); w = columnOf(t, t.length, 4); if (!t.includes('\t')) assert(w <= c + 1, `${w} in ${c}`); } }
// large texts: 10 MB, 250,000 lines
if (process.env.TIMES) {
  const line = 'static int value_of(struct item *p, int n) { return p->a[n] + 1; } /* x */', big = utf(Array.from({ length: 140000 }, (_, i) => line + i).join('\n')), T = (n, f) => { const t = performance.now(), r = f(); console.log((performance.now() - t).toFixed(1).padStart(8), 'ms ', n); return r; };
  console.log(big.length, 'bytes'); const d = T('read', () => load(big)); d.lang = langs('c'); T('states of all lines', () => d.learn(1e9)); T('one key', () => d.edit(at(5, 3), at(5, 3), 'x', 'type')); T('states again', () => d.learn(1e9)); T('a new line', () => d.edit(at(5, 3), at(5, 3), '\n')); T('count a word', () => console.log(d.count(TextDoc.pattern('return')))); T('replace all', () => d.replaceAll(TextDoc.pattern('return'), 'RETURN', true)); T('undo', () => d.undo()); T('rows at 80 columns', () => d.lines.reduce((n, s) => n + (breaksOf(s, 80, 4) || []).length, 0)); T('bytes', () => d.bytes()); T('60 lines in colour', () => { for (let i = 0; i < 60; i++) d.colours(i); });
  const one = T('one line of 10 MB: rows', () => { const s = big.reduce ? line.repeat(135000) : ''; return breaksOf(s, 2000, 4).length; }); console.log(one, 'rows');
}
console.log('text: all good');
