#!/usr/bin/env python3
"""getdoom.py DIR: the doomgeneric sources that the build uses, file by file"""
import re, sys, os, concurrent.futures, urllib.request
B = 'https://raw.githubusercontent.com/ozkl/doomgeneric/e257a09527062bfb986b6e5e0780839b6cbd5b71/doomgeneric/'
d = sys.argv[1]; os.makedirs(d, exist_ok=True)
def get(n):
    f = os.path.join(d, n)
    if not os.path.exists(f):
        try: b = urllib.request.urlopen(B + n, timeout=30).read()
        except urllib.error.HTTPError: return n, None
        open(f, 'wb').write(b)
    return n, open(f, encoding='latin1').read()
mk = open(os.path.join(d, '../Makefile')).read()
todo = {o[:-2] + '.c' for o in re.search(r'^SRC_DOOM = (.*)$', mk, re.M)[1].split()} - {'doomgeneric_xlib.c'}
done = set()
with concurrent.futures.ThreadPoolExecutor(12) as ex:
    while todo:
        new = set()
        for n, t in ex.map(get, sorted(todo)):
            done.add(n)
            if t is None: print('missing', n); continue
            new |= set(re.findall(r'^\s*#\s*include\s+"([^"/]+)"', t, re.M))
        todo = new - done
print(len(done), 'files')
