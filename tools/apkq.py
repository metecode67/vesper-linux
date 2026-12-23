#!/usr/bin/env python3
# apkq.py NAME...: size and dependencies of Alpine packages
import sys, os
d = {}
base = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../build/dl/idx')
def load():
    for repo in ('main', 'community'):
        cur = {}
        for l in open(f'{base}/{repo}/APKINDEX', encoding='utf-8'):
            l = l.rstrip('\n')
            if not l:
                if cur: cur['repo'] = repo; d.setdefault(cur['P'], cur)
                cur = {}
            else: cur[l[0]] = l[2:]
        if cur: cur['repo'] = repo; d.setdefault(cur['P'], cur)
    prov = {}
    for p in d.values():
        for x in p.get('p', '').split(): prov.setdefault(x.split('=')[0], p['P'])
    return d, prov
def closure(names, prov, skip=()):
    out, todo = [], list(names)
    while todo:
        n = todo.pop(0)
        n = __import__('re').split('[<>=~]', n)[0]
        if n.startswith('!'): continue
        if n not in d: n = prov.get(n)
        if not n or n in out or n in skip: continue
        out.append(n); todo += d[n].get('D', '').split()
    return out
if __name__ == '__main__':
    d, prov = load()
    for n in sys.argv[1:]:
        if n not in d and n not in prov: print(n, 'MISSING'); continue
        c = closure([n], prov)
        print(f"{n} {d[c[0]]['V']} {int(d[c[0]]['S'])//1024}K installed {int(d[c[0]]['I'])//1024}K; closure {sum(int(d[x]['S']) for x in c)//1024}K/{sum(int(d[x]['I']) for x in c)//1024}K: {' '.join(c[1:])}")
