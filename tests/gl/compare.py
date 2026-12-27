# compare.py A B [NAME...]: the outputs of two runs of gltest; numbers may differ a little.  Prints what does not fit, except for cases that begin with a NAME
import re, sys
def read(p):
    r = {}
    for l in open(p, errors='replace'):
        m = re.match(r'([\w ]+):(( \S+)+)$', l.rstrip())
        if m and '(' not in l: r.setdefault(m[1], m[2].split())
        elif not l.startswith('done') and l.strip() and 'EGL' not in l and 'Mesa' not in l: r.setdefault('! ' + l.strip()[:150], [])
    return r
# what WebGL has nothing for: one constant for the source and another for the target of blending, and two of the 16 logic operations
KNOWN = {'blend 23', 'logic ops 11', 'logic ops 14'}
a, b = read(sys.argv[1]), read(sys.argv[2]); bad = 0; eps = lambda x: max(.0085, abs(x) * 6e-3)
def same(x, y):
    if x == y: return True
    try: return all((p == q) or abs(float(p) - float(q)) <= eps(float(p)) for p, q in zip(x.split(','), y.split(',')))
    except ValueError: return False
for k in list(a) + [k for k in b if k not in a]:
    x, y = a.get(k), b.get(k)
    if k in KNOWN or k.startswith(tuple(sys.argv[3:])): continue
    if x is None or y is None: bad += 1; print(f'{k}: only in {"the first" if y is None else "the second"}'); continue
    d = [i for i in range(max(len(x), len(y))) if i >= len(x) or i >= len(y) or not same(x[i], y[i])]
    if d: bad += 1; print(f'{k}: {len(d)} of {len(x)} differ, at {d[0]}: {x[d[0]] if d[0] < len(x) else "-"} | {y[d[0]] if d[0] < len(y) else "-"}')
print(f'{len(a)} cases, {bad} do not fit'); sys.exit(bad > 0)
