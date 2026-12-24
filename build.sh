#!/bin/sh
# build.sh: make vesper.html from nothing.  See README.md for what has to be installed.
set -eu
cd "$(dirname "$0")"
say() { printf '\033[33m==\033[0m %s\n' "$*"; }
missing=
for t in clang wasm-ld llvm-ar g++ make flex bison bc cmake ninja python3 node curl xz ar patch perl dpkg-deb flock unshare llvm-strip llvm-dlltool ld.lld openssl; do command -v $t >/dev/null || missing="$missing $t"; done
[ -z "$missing" ] || { echo "please install:$missing"; exit 1; }
say "sources";  tools/fetch.sh
say "wasm-opt"; W=build/binaryen-version_133/out
[ -x $W/bin/wasm-opt ] || { cmake -G Ninja -S build/binaryen-version_133 -B $W -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTS=OFF -DBUILD_STATIC_LIB=ON -DENABLE_WERROR=OFF >/dev/null; ninja -C $W wasm-opt >/dev/null; }
say "kernel";   tools/kernel.sh
say "distro";   distro/build.sh
say "page";     node tools/mkhtml.js vesper.html
