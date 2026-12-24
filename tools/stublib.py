#!/usr/bin/env python3
"""stublib.py LIB.so OUT.so: a library with the same name, functions and versions, all of which do nothing and return 0.
For what programs insist on having although there is nothing for it to do here, like printing."""
import re, subprocess, sys, tempfile, os
lib, out = sys.argv[1:]; soname = re.search(r'soname: \[(.*?)\]', subprocess.run(['readelf', '-dW', lib], capture_output=True, text=True, check=True).stdout)[1]
code, data, vers = [], [], {}
for l in subprocess.run(['readelf', '--dyn-syms', '-W', lib], capture_output=True, text=True, check=True).stdout.split('\n'):
    f = l.split()
    if len(f) != 8 or f[6] == 'UND' or f[4] not in ('GLOBAL', 'WEAK') or f[6] == 'ABS': continue
    n, _, v = f[7].partition('@@'); n = n.split('@')[0]
    if v: vers.setdefault(v, []).append(n)
    if f[3] in ('FUNC', 'IFUNC'): code.append(n)
    elif f[3] == 'OBJECT': data.append((n, max(8, int(f[2], 0))))
with tempfile.TemporaryDirectory() as t:
    s, m = os.path.join(t, 's.s'), os.path.join(t, 'm')
    with open(s, 'w') as f:
        f.write('.text\n' + ''.join(f'.globl {n}\n.type {n},@function\n{n}:\n' for n in code) + 'xorl %eax,%eax\nret\n.bss\n.balign 32\n' + ''.join(f'.globl {n}\n.type {n},@object\n.size {n},{z}\n{n}: .skip {z}\n.balign 32\n' for n, z in data) + '.section .note.GNU-stack,"",@progbits\n')
    with open(m, 'w') as f: f.write('\n'.join('%s {%s%s};' % (v, ' global: ' if n else '', ' '.join(x + ';' for x in n)) for v, n in vers.items()))
    subprocess.run(['cc', '-shared', '-nostdlib', '-Wl,-soname,' + soname, '-Wl,-z,noexecstack', '-s', *(['-Wl,--version-script=' + m] if vers else []), s, '-o', out], check=True)
