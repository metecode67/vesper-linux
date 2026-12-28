#!/usr/bin/env python3
"""getglibc.py DIR [i386]: glibc and libstdc++ from Debian, for programs that were not built for musl; with i386 those for 32-bit programs, and zlib"""
import sys, os, urllib.request, lzma, hashlib, subprocess, re
B = 'https://deb.debian.org/debian/'; out = sys.argv[1]; arch = (sys.argv[2:] or ['amd64'])[0]; triple = {'amd64': 'x86_64', 'i386': 'i386'}[arch] + '-linux-gnu'; dl = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../build/dl/deb'); os.makedirs(dl, exist_ok=True); os.makedirs(out, exist_ok=True)
rel = urllib.request.urlopen(B + 'dists/trixie/Release', timeout=60).read().decode()
want = re.search(r'^ ([0-9a-f]{64})\s+\d+ main/binary-' + arch + r'/Packages\.xz$', rel, re.M)[1]
pk = urllib.request.urlopen(B + f'dists/trixie/main/binary-{arch}/Packages.xz', timeout=120).read()
assert hashlib.sha256(pk).hexdigest() == want
for p in lzma.decompress(pk).decode().split('\n\n'):
    f = dict(re.findall(r'^([A-Za-z0-9-]+): (.*)$', p, re.M))
    if f.get('Package') in ('libc6', 'libstdc++6', 'libgcc-s1') or arch == 'i386' and f.get('Package') == 'zlib1g':
        n = os.path.join(dl, os.path.basename(f['Filename']))
        if not os.path.exists(n): open(n, 'wb').write(urllib.request.urlopen(B + f['Filename'], timeout=120).read())
        assert hashlib.sha256(open(n, 'rb').read()).hexdigest() == f['SHA256'], n
        d = n + '.d'; os.makedirs(d, exist_ok=True)
        subprocess.run(['dpkg-deb', '-x', n, d], check=True)
        print(f['Package'], f['Version'])
        for r, _, fs in os.walk(d):
            for x in fs:
                s = os.path.join(r, x)
                if '/' + triple in r + '/' and '.so' in x and '/gconv' not in r and '/audit' not in r and 'usr/share' not in r:
                    t = os.path.join(out, x)
                    if os.path.lexists(t): os.unlink(t)
                    if os.path.islink(s): os.symlink(os.readlink(s), t)
                    else: open(t, 'wb').write(open(s, 'rb').read()); os.chmod(t, 0o755)
                if x == 'copyright' : os.makedirs(os.path.join(out, 'licenses'), exist_ok=True); open(os.path.join(out, 'licenses', f['Package']), 'wb').write(open(s, 'rb').read())
