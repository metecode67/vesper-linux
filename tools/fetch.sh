#!/bin/sh
# fetch.sh: everything that is not written here, into build/dl (checked), and unpack it; "fetch.sh page|kernel|programs": only what the page needs,
# the kernel as well, or what tools/again.sh compiles with
set -eu
cd "$(dirname "$0")/.."; T=$PWD/tools; mkdir -p build/dl/npm build/dl/doom build/dl/nix build/dl/wl build/dl/apk build/dl/idx build/dl/mesa build/dl/minecraft; cd build/dl
get() { # SHA256 FILE URL
  [ -f "$2" ] || { echo "  $2"; curl -fsSL --retry 3 -o "$2.part" "$3"; mv "$2.part" "$2"; }
  echo "$1  $2" | sha256sum -c --quiet
}
xterm() { get "$1" "npm/_xterm_$2.tgz" "https://registry.npmjs.org/@xterm/$2/-/$2-$3.tgz"; [ -d "npm/_xterm_$2" ] || { mkdir "npm/_xterm_$2"; tar xzf "npm/_xterm_$2.tgz" -C "npm/_xterm_$2" --strip-components=1; }; }
xterm 908e66e04af6c8dc6b00dd3b54de088e2e81e5ed866284fd6c2fb3c2d1c7a3f6 xterm 6.0.0
xterm 26003b4517a132b64e4ff228fd88a5fda3fff5e606c76093f6dcff772e9ecec0 addon-fit 0.11.0
xterm b665667792f916873fe946ba98cc98a1a742af08e163fb66e1c0809c120ca42e addon-unicode11 0.9.0
xterm bf463cfff1af4bb1903509830c62ed06bcd0589039f15ea5fba71d7bae5a86da addon-web-links 0.12.0
xterm b51c9ca08dfd1b35e1f1b833334497a9a8412110569b26e03cb6e1ab7341fb61 addon-webgl 0.19.0
xterm f9a290923dc9c6178446e3fc082c29812a7096a1664fd7bf904022c141c5bbfb addon-serialize 0.14.0
W=${1:-all}; [ $W != page ] || exit 0
DEB=https://deb.debian.org/debian/pool
linux() {
get 92226180b2aebb92a50e71842f84d94d032ac5bbca38adbb9fd975ddeba4c31c linux-6.18.70.tar.xz https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-6.18.70.tar.xz
get 2f3e3d9edc56751499571da073a8a81943ca3fcbc08a945d2c619a7a1d4eb88b binaryen_133.orig.tar.gz $DEB/main/b/binaryen/binaryen_133.orig.tar.gz
if [ ! -d ../linux ]; then
  echo "  unpacking Linux"; tar xf linux-6.18.70.tar.xz -C ..; mv ../linux-6.18.70 ../linux
  patch -s -d ../linux -p1 < ../../kernel/generic.patch
  ln -s ../../../kernel/arch/wasm ../linux/arch/wasm
fi
[ -d ../binaryen-version_133 ] || tar xzf binaryen_133.orig.tar.gz -C ..
}
[ $W = programs ] || linux; [ $W != kernel ] || exit 0

if [ $W != programs ]; then
# wlroots, the library under the desktop's compositor
get 80c567d2ed4efb2cfa6b077f22c7a710d9c78ba4e185a75e8694001114af0733 wl/wlroots-0.20.2.tar.gz https://gitlab.freedesktop.org/wlroots/wlroots/-/releases/0.20.2/downloads/wlroots-0.20.2.tar.gz

# Mesa: OpenGL
get a517285df253e605b5f5cb3ed600c2b2d44540e32ce46aa118d244bec89b103d mesa/mesa-26.3.2.tar.xz https://archive.mesa3d.org/mesa-26.3.2.tar.xz

# DOOM: doomgeneric (GPL) and the shareware episode, unchanged
D=https://raw.githubusercontent.com/ozkl/doomgeneric/e257a09527062bfb986b6e5e0780839b6cbd5b71
for f in doomgeneric/Makefile LICENSE; do [ -f "doom/${f##*/}" ] || curl -fsS -o "doom/${f##*/}" $D/$f; done
[ -d doom/src ] || python3 -I "$T/getdoom.py" doom/src
get 5802f176c0303e228095b5312def53de602781cf4c53e79842257484a0d9e938 doom/wad.deb $DEB/non-free/d/doom-wad-shareware/doom-wad-shareware_1.9.fixed-5_all.deb
[ -d doom/wad ] || { mkdir doom/wad; ( cd doom/wad; ar x ../wad.deb; tar xf data.tar.*; ); }

# free libraries that Minecraft uses.  The game itself is not fetched here, but by the one who plays it: distro/minecraft/minecraft
mc() { get "$1" "minecraft/${2##*/}" "https://libraries.minecraft.net/$2"; }
mc 3fcfbe3203c2ea521bf7640484fd35d6303186ea2e08e72f032d640ca067ffda net/sf/jopt-simple/jopt-simple/4.6/jopt-simple-4.6.jar
mc 147592c5eb8e11fc8394125954f877acf25918bae13aa210c2825aefc3030ed8 com/ibm/icu/icu4j-core-mojang/51.2/icu4j-core-mojang-51.2.jar
mc 6c4b4e50e608763564afa1bde2d25ece9dd715e7c9129540faa1faded4896506 com/paulscode/codecjorbis/20101023/codecjorbis-20101023.jar
mc bb7d17b340afe6abdfbfdaa03683bce4aef39a64887dbab0636eaff3cf2d59ba com/paulscode/codecwav/20101023/codecwav-20101023.jar
mc 333bbefeff5eb1722dc9b8d2e26c38bc69c1efa07d0ca870480f29d8858aa336 com/paulscode/libraryjavasound/20101123/libraryjavasound-20101123.jar
mc 107d11509f6af59b8c2ba23df828bc5d3c4e067b58f3d858c7deb90ca5308f84 com/paulscode/librarylwjglopenal/20100824/librarylwjglopenal-20100824.jar
mc 2882d64550240dd0c026724da664d9f97ef205c91d6a85273d10790d88608f34 com/paulscode/soundsystem/20120107/soundsystem-20120107.jar
mc 833e721817f70d1445eec13d8ce5a86e12af70efac5014356302e2bbc68b3fe2 org/lwjgl/lwjgl/lwjgl/2.9.4-nightly-20150209/lwjgl-2.9.4-nightly-20150209.jar
mc 034456b132a336b72757325bb7aaf99e075681ee5650d2bea21717bd485de42f org/lwjgl/lwjgl/lwjgl_util/2.9.4-nightly-20150209/lwjgl_util-2.9.4-nightly-20150209.jar
mc d312147c3999b868fd649887f45203a4195bc10fc563cee4c4f8d22761421f94 org/lwjgl/lwjgl/lwjgl-platform/2.9.4-nightly-20150209/lwjgl-platform-2.9.4-nightly-20150209-natives-linux.jar

# the list of packages that vpkg knows (moves with the channel, so no checksum)
C=https://channels.nixos.org/nixos-25.11
for f in store-paths.xz packages.json.br; do [ -f nix/$f ] || { echo "  nix/$f"; curl -fsSL --retry 3 -o nix/$f $C/$f; }; done

fi

# the lists of Alpine's packages: they move, too, but are signed, and have the checksums of the packages
for r in main community; do
  [ -f idx/$r/APKINDEX ] && continue
  echo "  idx/$r"; rm -rf idx/$r.part; mkdir idx/$r.part; curl -fsSL --retry 3 -o idx/$r.tar.gz https://dl-cdn.alpinelinux.org/alpine/v3.25/$r/x86_64/APKINDEX.tar.gz
  python3 -I "$T/idxsplit.py" idx/$r.tar.gz idx/$r.part
  openssl dgst -sha1 -verify "$T/alpine-6165ee59.rsa.pub" -signature idx/$r.part/signature idx/$r.part/signed >/dev/null || { echo "bad signature of Alpine's list of packages"; exit 1; }
  rm -rf idx/$r; mv idx/$r.part idx/$r
done
cd ../..

# programs for the build machine and headers to compile against, from Alpine
apkget() { # DIR PACKAGE...
  [ -d "$1" ] && return
  d=$1; shift; rm -rf "$d.part"; o=$(python3 -I tools/apkget.py "$d.part" "$@"); mv "$d.part" "$d"; echo "$o" | cut -c1-60
}
apkget build/host squashfs-tools e2fsprogs zstd
apkget build/sysroot musl-dev linux-headers alsa-lib-dev libx11-dev libxft-dev curl-dev xz-dev zstd-dev openssl-dev \
  wayland-dev wayland-protocols libxkbcommon-dev pixman-dev libdrm-dev xcb-util-wm-dev libxcb-dev
apkget build/dbus dbus-dev
# the C library for 32-bit programs.  tools/again.sh can do without
[ -d build/glibc32 ] || { rm -rf build/glibc32.part; python3 -I tools/getglibc.py build/glibc32.part i386 && mv build/glibc32.part build/glibc32; } || [ $W = programs ]
[ $W != programs ] || exit 0
# only the headers: what Wine itself needs is a lot and comes with distro/build.d/wine.sh
[ "${WINE:-1}" = 0 ] || SKIP="$(python3 -I tools/apkq.py wine-dev | grep -o 'closure.*' | cut -d: -f2)" apkget build/winehdr wine-dev
[ -d build/dl/wl/wlroots-0.20.2 ] || tar xzf build/dl/wl/wlroots-0.20.2.tar.gz -C build/dl/wl
[ -d build/glibc ] || python3 -I tools/getglibc.py build/glibc
[ -f build/packages.idx ] || python3 -I tools/mkindex.py build/packages.idx
