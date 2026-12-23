#!/usr/bin/env python3
# show.py seed kind prog[:from[:to]] ...: disassemble parts of failing programs
import subprocess, sys, re, tempfile, os
seed, kind = sys.argv[1:3]
for a in sys.argv[3:]:
    prog, *r = a.split(':')
    lo = int(r[0], 16) if r else 0
    hi = int(r[1], 16) if len(r) > 1 else 1 << 30
    o = subprocess.run(['node', 'jitdiff.js', seed, '1', kind, prog], capture_output=True, text=True).stdout
    st = 0
    for l in o.splitlines():
        if re.match('[0-9a-f][0-9a-f] ', l):
            f = tempfile.NamedTemporaryFile(delete=False); f.write(bytes.fromhex(l)); f.close()
            d = subprocess.run(['objdump', '-D', '-b', 'binary', '-mi386:x86-64', '--adjust-vma=%d' % st, f.name], capture_output=True, text=True).stdout
            os.unlink(f.name)
            for x in d.splitlines():
                m = re.match(r'\s*([0-9a-f]+):\t', x)
                if m and lo <= int(m[1], 16) <= hi: print(x)
        elif l.startswith('start'): st = int(l.split()[1], 16)
        elif not l.startswith(('ran', kind)): print(l)
