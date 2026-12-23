#!/usr/bin/env python3
"""mkcpio.py OUT SRC=DST...: a newc archive with the given executables (for the initramfs)"""
import sys
out = bytearray(); ino = 1
def add(name, mode, data=b''):
    global ino
    n = name.encode() + b'\0'
    out.extend(b'070701' + b''.join(b'%08X' % v for v in (ino, mode, 0, 0, 1, 0, len(data), 0, 0, 0, 0, len(n), 0)) + n)
    out.extend(b'\0' * (-len(out) % 4)); out.extend(data); out.extend(b'\0' * (-len(out) % 4)); ino += 1
for a in sys.argv[2:]:
    s, d = a.split('='); add(d, 0o100755, open(s, 'rb').read())
add('TRAILER!!!', 0)
open(sys.argv[1], 'wb').write(out)
