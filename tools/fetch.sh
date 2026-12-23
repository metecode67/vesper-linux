#!/bin/sh
# fetch.sh: everything that is not written here, into build/dl (checked), and unpack it
set -eu
cd "$(dirname "$0")/.."; T=$PWD/tools; mkdir -p build/dl/npm build/dl/doom build/dl/nix; cd build/dl
get() { # SHA256 FILE URL
  [ -f "$2" ] || { echo "  $2"; curl -fsSL --retry 3 -o "$2.part" "$3"; mv "$2.part" "$2"; }
  echo "$1  $2" | sha256sum -c --quiet
}
DEB=https://deb.debian.org/debian/pool
get 92226180b2aebb92a50e71842f84d94d032ac5bbca38adbb9fd975ddeba4c31c linux-6.18.70.tar.xz https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-6.18.70.tar.xz
get 2f3e3d9edc56751499571da073a8a81943ca3fcbc08a945d2c619a7a1d4eb88b binaryen_133.orig.tar.gz $DEB/main/b/binaryen/binaryen_133.orig.tar.gz
xterm() { get "$1" "npm/_xterm_$2.tgz" "https://registry.npmjs.org/@xterm/$2/-/$2-$3.tgz"; [ -d "npm/_xterm_$2" ] || { mkdir "npm/_xterm_$2"; tar xzf "npm/_xterm_$2.tgz" -C "npm/_xterm_$2" --strip-components=1; }; }
xterm 908e66e04af6c8dc6b00dd3b54de088e2e81e5ed866284fd6c2fb3c2d1c7a3f6 xterm 6.0.0
xterm 26003b4517a132b64e4ff228fd88a5fda3fff5e606c76093f6dcff772e9ecec0 addon-fit 0.11.0
xterm b665667792f916873fe946ba98cc98a1a742af08e163fb66e1c0809c120ca42e addon-unicode11 0.9.0
xterm bf463cfff1af4bb1903509830c62ed06bcd0589039f15ea5fba71d7bae5a86da addon-web-links 0.12.0
xterm b51c9ca08dfd1b35e1f1b833334497a9a8412110569b26e03cb6e1ab7341fb61 addon-webgl 0.19.0

# DOOM: doomgeneric (GPL) and the shareware episode, unchanged
D=https://raw.githubusercontent.com/ozkl/doomgeneric/e257a09527062bfb986b6e5e0780839b6cbd5b71
for f in doomgeneric/Makefile LICENSE; do [ -f "doom/${f##*/}" ] || curl -fsS -o "doom/${f##*/}" $D/$f; done
[ -d doom/src ] || python3 -I "$T/getdoom.py" doom/src
get 5802f176c0303e228095b5312def53de602781cf4c53e79842257484a0d9e938 doom/wad.deb $DEB/non-free/d/doom-wad-shareware/doom-wad-shareware_1.9.fixed-5_all.deb
[ -d doom/wad ] || { mkdir doom/wad; ( cd doom/wad; ar x ../wad.deb; tar xf data.tar.*; ); }

# the list of packages that vpkg knows (moves with the channel, so no checksum)
C=https://channels.nixos.org/nixos-25.11
for f in store-paths.xz packages.json.br; do [ -f nix/$f ] || { echo "  nix/$f"; curl -fsSL --retry 3 -o nix/$f $C/$f; }; done
cd ../..

# programs for the build machine and headers to compile against, from Alpine
[ -d build/host ] || python3 -I tools/apkget.py build/host squashfs-tools e2fsprogs zstd | cut -c1-60
[ -d build/sysroot ] || python3 -I tools/apkget.py build/sysroot musl-dev linux-headers alsa-lib-dev libx11-dev libxft-dev curl-dev xz-dev zstd-dev openssl-dev | cut -c1-60
[ -d build/glibc ] || python3 -I tools/getglibc.py build/glibc
[ -f build/packages.idx ] || python3 -I tools/mkindex.py build/packages.idx

if [ ! -d build/linux ]; then
  echo "  unpacking Linux"; tar xf build/dl/linux-6.18.70.tar.xz -C build; mv build/linux-6.18.70 build/linux
  patch -s -d build/linux -p1 < kernel/generic.patch
  ln -s ../../../kernel/arch/wasm build/linux/arch/wasm
fi
[ -d build/binaryen-version_133 ] || tar xzf build/dl/binaryen_133.orig.tar.gz -C build
