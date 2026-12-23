#!/usr/bin/env python3
"""debroot.py DIR PACKAGE...: Debian packages with all they depend on, unpacked into DIR; prints names and versions.
-n: only these packages.  Nothing of them is run.  The index is checked against the signed Release file's https copy, packages against the index."""
import sys, os, urllib.request, lzma, hashlib, subprocess, re
B = 'https://deb.debian.org/debian/'; args = sys.argv[1:]; alone = args[0] == '-n'; args = args[alone:]; out, want = args[0], args[1:]
dl = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../build/dl/deb'); os.makedirs(dl, exist_ok=True); os.makedirs(out, exist_ok=True)
def get(u):
    for n in range(4):
        try: return urllib.request.urlopen(B + u, timeout=120).read()
        except OSError:
            if n == 3: raise
rel = get('dists/trixie/Release').decode(); sha = re.search(r'^ ([0-9a-f]{64})\s+\d+ main/binary-amd64/Packages\.xz$', rel, re.M)[1]; ix = os.path.join(dl, 'Packages-' + sha[:12])
if not os.path.exists(ix):
    pk = get('dists/trixie/main/binary-amd64/Packages.xz'); assert hashlib.sha256(pk).hexdigest() == sha; open(ix, 'wb').write(lzma.decompress(pk))
P, V = {}, {}
for p in open(ix, encoding='utf-8').read().split('\n\n'):
    f = dict(re.findall(r'^([A-Za-z0-9-]+): (.*)$', p, re.M))
    if 'Package' in f:
        P[f['Package']] = f
        for v in f.get('Provides', '').split(','): V.setdefault(v.split('(')[0].strip(), f['Package'])
done, todo = {}, list(want)
while todo:
    a = todo.pop(0); n = a if a in P else V.get(a)
    if not n: raise SystemExit('no such package: ' + a)
    if n in done: continue
    f = done[n] = P[n]
    if alone: continue
    for dep in (f.get('Pre-Depends', '') + ',' + f.get('Depends', '')).split(','):
        alts = [a.split('(')[0].split(':')[0].strip() for a in dep.split('|') if a.strip()]
        if alts and not any(a in done or V.get(a) in done for a in alts): todo.append(next((a for a in alts if a in P or a in V), alts[0]))
for d in ('bin', 'sbin', 'lib', 'lib64'):       # as base-files has it: packages rely on that
    os.makedirs(os.path.join(out, 'usr', d), exist_ok=True)
    if not alone and not os.path.lexists(os.path.join(out, d)): os.symlink('usr/' + d, os.path.join(out, d))
for n, f in sorted(done.items()):
    p = os.path.join(dl, os.path.basename(f['Filename']))
    if not os.path.exists(p) or hashlib.sha256(open(p, 'rb').read()).hexdigest() != f['SHA256']:
        b = get(f['Filename']); assert hashlib.sha256(b).hexdigest() == f['SHA256'], n; open(p, 'wb').write(b)
    a = subprocess.Popen(['dpkg-deb', '--fsys-tarfile', p], stdout=subprocess.PIPE); subprocess.run(['tar', 'x', '-C', out, '--keep-directory-symlink', '--no-same-owner'], stdin=a.stdout, check=True); assert a.wait() == 0, n
    print(n, f['Version'])
