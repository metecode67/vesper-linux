#!/usr/bin/env python3
"""apkget.py ROOT PKG...: install Alpine packages (and what they need) into a directory, without running their scripts."""
import sys, os, subprocess, tarfile, io, zlib, hashlib, base64
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import apkq
BASE = os.path.dirname(os.path.abspath(__file__)) + '/../build/dl/apk'
URL = 'https://dl-cdn.alpinelinux.org/alpine/v3.25'
def members(data):
    "the gzip streams an apk consists of: signature, control, data"
    out = []
    while data:
        z = zlib.decompressobj(31); body = z.decompress(data) + z.flush()
        out.append((data[:len(data) - len(z.unused_data)], body)); data = z.unused_data
    return out
def fetch(p):
    f = f"{BASE}/{p['P']}-{p['V']}.apk"
    if not os.path.exists(f):
        subprocess.run(['curl', '-fsS', '-m', '300', '--retry', '3', '-o', f + '.tmp', f"{URL}/{p['repo']}/x86_64/{p['P']}-{p['V']}.apk"], check=True)
        os.rename(f + '.tmp', f)
    m = members(open(f, 'rb').read())
    want = p['C']
    if want.startswith('Q1') and base64.b64encode(hashlib.sha1(m[1][0]).digest()).decode() != want[2:]:
        raise SystemExit('checksum mismatch: ' + f)
    return m
def install(root, p):
    m = fetch(p)
    ctl = tarfile.open(fileobj=io.BytesIO(m[1][1] + b'\0' * 1024))
    info = ctl.extractfile('.PKGINFO').read().decode()
    dh = [l.split(' = ')[1] for l in info.splitlines() if l.startswith('datahash')]
    if dh and hashlib.sha256(m[2][0]).hexdigest() != dh[0]: raise SystemExit('data hash mismatch: ' + p['P'])
    files = []
    with tarfile.open(fileobj=io.BytesIO(m[2][1])) as t:
        for x in t:
            x.uid = x.gid = 0
            if x.name.startswith('/') or '..' in x.name.split('/'): raise SystemExit('bad path ' + x.name)
            dst = os.path.join(root, x.name)
            if not x.isdir() and os.path.lexists(dst): os.unlink(dst)
            t.extract(x, root, set_attrs=True, filter='fully_trusted')
            files.append((x.name, x.isdir()))
    return files
def record(db, p, files, skip):
    "an entry for the installed-packages file of apk"
    for k in 'CPVASITULomtcDpikr':
        v = p.get(k)
        if k == 'D' and v: v = ' '.join(w for w in v.split() if not any(w == s or w in skip[s] for s in skip))
        if v: db.write(f'{k}:{v}\n')
    dirs = {}
    for n, isdir in files:
        if isdir: dirs.setdefault(n.rstrip('/'), [])
        else: dirs.setdefault(os.path.dirname(n), []).append(os.path.basename(n))
    for d in sorted(dirs):
        db.write(f'F:{d}\n' + ''.join(f'R:{f}\n' for f in sorted(dirs[d])))
    db.write('\n')
if __name__ == '__main__':
    root, names = sys.argv[1], sys.argv[2:]
    d, prov = apkq.load()
    os.makedirs(root, exist_ok=True)
    for n in names:
        if n not in d and n not in prov: raise SystemExit('no such package: ' + n)
    c = apkq.closure(names, prov, skip=os.environ.get('SKIP', '').split())
    tot = 0
    skip = {s: {x.split('=')[0] for x in d.get(s, {}).get('p', '').split()} for s in os.environ.get('SKIP', '').split()}
    os.makedirs(root + '/lib/apk/db', exist_ok=True); os.makedirs(root + '/etc/apk', exist_ok=True)
    with open(root + '/lib/apk/db/installed', 'w') as db:
        for n in c:
            record(db, d[n], install(root, d[n]), skip); tot += int(d[n]['I'])
    open(root + '/etc/apk/world', 'w').write('\n'.join(sorted(names)) + '\n')
    open(root + '/lib/apk/db/triggers', 'w'); open(root + '/lib/apk/db/lock', 'w')
    open(root + '/etc/apk/arch', 'w').write('x86_64\n')
    os.makedirs(root + '/usr/share/licenses', exist_ok=True)
    with open(root + '/usr/share/licenses/alpine-packages', 'w') as f:
        f.write('Binary packages of Alpine Linux v3.25 in this system: name, version, licence, home page.\nTheir sources: https://git.alpinelinux.org/aports and https://distfiles.alpinelinux.org/distfiles/v3.25/\n\n')
        for n in sorted(c): f.write(f"{n} {d[n]['V']}  {d[n].get('L', '')}  {d[n].get('U', '')}\n")
    print(len(c), 'packages,', tot >> 20, 'MB:', ' '.join(c))
