#!/usr/bin/env python3
"""mkindex.py OUT: package index for vpkg, from build/dl/nix/{store-paths.xz,packages.json.br}

A line per package: name, version, hashes of the store paths that may be it
(the channel lists x86_64 and aarch64 without telling them apart), program,
description.  The first line has the hashes of both architectures' glibc."""
import sys, json, lzma, re, subprocess, collections, os
D = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../build/dl/nix/')
sp = [l[11:] for l in lzma.open(D + 'store-paths.xz', 'rt').read().split()]
by = collections.defaultdict(list)
for x in sp: by[x[33:]].append(x[:32])
if not os.path.exists(D + 'pk.json'):
    subprocess.run(['node', '-e', '''const z=require("zlib"),fs=require("fs"),d=process.argv[1];const p=JSON.parse(z.brotliDecompressSync(fs.readFileSync(d+"packages.json.br"),{maxOutputLength:2**31-1})).packages;
fs.writeFileSync(d+"pk.json",JSON.stringify(Object.entries(p).map(([a,x])=>[a,x.name,x.pname,x.version,(x.meta&&x.meta.description)||"",x.meta&&x.meta.mainProgram||"",(x.meta&&x.meta.outputsToInstall||[]).join(" "),x.system])))''', D], check=True)
def libc():
    x, o = [], []
    for name, hs in by.items():
        if not re.fullmatch(r'glibc-2[\d.-]*', name): continue
        for h in hs:
            ls = subprocess.run(['curl', '-fsS', '-m', '30', f'https://cache.nixos.org/{h}.ls'], capture_output=True).stdout
            if ls[:1] != b'{': ls = subprocess.run([D + '../../../tools/hostrun', 'zstd', '-dc'], input=ls, capture_output=True, check=True).stdout
            ls = ls.decode()
            (x if 'ld-linux-x86-64' in ls else o).append(h)
    return x, o
x, o = libc()
if not x: raise SystemExit('no x86_64 glibc found')
rows = []
for attr, name, pname, ver, desc, prog, outs, system in json.load(open(D + 'pk.json')):
    attr = {'elmPackages.nodejs': 'nodejs', 'python313Packages.python': 'python3'}.get(attr, attr)
    if '.' in attr or system != 'x86_64-linux': continue
    outs = [w for w in outs.split() if w not in ('man', 'doc', 'info')] or ['out']
    want = 'bin' if 'bin' in outs else 'out' if 'out' in outs else outs[0]
    hs = by.get(name if want == 'out' else f'{name}-{want}') or by.get(name)
    if not hs or len(hs) > 12: continue
    desc = ' '.join(desc.split())[:110]
    rows.append('\t'.join([attr.lstrip('_') if attr[1:2].isdigit() else attr, ver or name, ''.join(hs), prog if prog != attr else '', desc]))
rows.sort()
open(sys.argv[1], 'w').write('#\t' + ''.join(x) + '\t' + ''.join(o) + '\n' + '\n'.join(rows) + '\n')
print(len(rows), 'packages; glibc', x, o)
