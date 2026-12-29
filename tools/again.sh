#!/bin/bash
# again.sh SITE: build/root.sqfs, initrd.cpio and disk.img from a finished website (a checkout of gh-pages), with our own files and most of our
# own programs made anew.  Takes a minute instead of half an hour, for trying a change; what is released comes from distro/build.sh.
# Needs build/sysroot and build/host (tools/fetch.sh programs).  Not made anew: dusk, Wine's and Java's parts, DOOM.
set -e -o pipefail
S=$(cd "$1" && pwd); cd "$(dirname "$0")/.."; R=build/root; V=$(cat distro/VERSION); shopt -s nullglob
[ -s build/old.sqfs ] && [ build/old.sqfs -nt "$S/index.html" ] || cat "$S"/machine/root-*-[0-9].bin "$S"/machine/root-*-[0-9][0-9].bin > build/old.sqfs
rm -rf $R; tools/hostrun unsquashfs -q -n -d $R build/old.sqfs > /dev/null
CC="tools/mcc -std=gnu2x -Wall -Wno-unused-result"
$CC -static distro/src/vesper.c -o build/vesper; cp build/vesper $R/usr/lib/vesper/vesper
$CC -static distro/src/filesd.c -o $R/usr/lib/vesper/filesd
$CC -static distro/src/soundd.c -o $R/usr/lib/vesper/soundd
[ ! -e $R/usr/bin/wineserver ] || $CC -static distro/src/winapp.c -o $R/usr/lib/vesper/winapp
$CC distro/src/webd.c -lcurl -o $R/usr/lib/vesper/webd
$CC distro/src/vpkg.c -lcurl -llzma -lcrypto -lzstd -o $R/usr/bin/vpkg
[ ! -d build/dbus/usr ] || $CC -Ibuild/dbus/usr/include/dbus-1.0 -Ibuild/dbus/usr/lib/dbus-1.0/include distro/src/notify.c -Lbuild/dbus/usr/lib -ldbus-1 -o $R/usr/lib/vesper/notify
cp -a distro/files/. $R/
install -m 755 distro/minecraft/minecraft $R/usr/bin/minecraft; install -m 755 distro/minecraft/xrandr $R/usr/lib/vesper/minecraft/bin/xrandr; cp distro/minecraft/{log4j2.xml,alsoft.conf} $R/usr/lib/vesper/minecraft/
install -m 755 distro/wine/wine $R/usr/bin/wine; install -m 644 distro/wine/vesper.reg $R/usr/share/vesper/wine.reg; for b in javac jshell; do install -m 755 distro/java/$b $R/usr/bin/$b; done
. distro/build.d/glibc32.sh
rm -rf $R/usr/src/vesper; mkdir -p $R/usr/src/vesper; cp README.md build.sh run.sh $R/usr/src/vesper/
tar cf - --exclude='*.o' --exclude='*.a' --exclude='*.cmd' --exclude='generated' --exclude='asm-offsets.s' --exclude=modules.order --exclude=__pycache__ kernel distro tools web tests | tar xf - -C $R/usr/src/vesper
sed -i "s/@VERSION@/$V/g" $R/etc/os-release $R/etc/issue; echo vesper > $R/etc/hostname
START=distro/start.list BS=${BS:-262144} tools/mksq.sh $R build/root.sqfs ${ZL:-3}
python3 -I tools/mkcpio.py build/initrd.cpio build/vesper=init
rm -f build/disk.img; truncate -s ${DISK:-10G} build/disk.img
tools/hostrun mke2fs -q -t ext4 -L vesper -m 0 -b 4096 -i 32768 -J size=32 -O ^resize_inode,metadata_csum -E lazy_itable_init=0,lazy_journal_init=0,nodiscard build/disk.img
ls -la build/root.sqfs build/initrd.cpio | awk '{print $9, int($5/1024) "K"}'
