#!/usr/bin/env python3
"""idxsplit.py APKINDEX.tar.gz DIR: the signature of a list of packages, what it signs (the second gzip stream), and the list itself."""
import sys, zlib, tarfile, io
data = open(sys.argv[1], 'rb').read(); z = zlib.decompressobj(31); head = z.decompress(data) + z.flush(); rest = z.unused_data
sig = tarfile.open(fileobj=io.BytesIO(head + bytes(1024))); m = sig.getmembers()[0]
if m.name != '.SIGN.RSA.alpine-devel@lists.alpinelinux.org-6165ee59.rsa.pub': raise SystemExit('signed with another key: ' + m.name)
index = tarfile.open(fileobj=io.BytesIO(zlib.decompress(rest, 31)))
for name, body in ('signature', sig.extractfile(m).read()), ('signed', rest), ('APKINDEX', index.extractfile('APKINDEX').read()): open(sys.argv[2] + '/' + name, 'wb').write(body)
