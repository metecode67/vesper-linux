#!/bin/bash
# distro/build.sh: make build/root.sqfs, build/initrd.cpio and build/disk.img
set -e -o pipefail
cd "$(dirname "$0")/.."
R=build/root; V=$(cat distro/VERSION)
. distro/packages

rm -rf $R; mkdir -p $R
# The 3D stack and a few other large things that nothing here needs.
SKIP="$SKIP" python3 -I tools/apkget.py $R $PACKAGES $([ "${WINE:-1}" = 0 ] || echo $WINE_LIBS) $([ "${JAVA:-1}" = 0 ] || echo $JAVA_LIBS) | cut -c1-300

# ---- our own programs
mkdir -p $R/usr/lib/vesper $R/etc/vesper $R/usr/share/vesper
CC="tools/mcc -std=gnu2x -Wall -Wno-unused-result"
$CC -static distro/src/vesper.c -o build/vesper
cp build/vesper $R/usr/lib/vesper/vesper
$CC -static distro/src/filesd.c -o $R/usr/lib/vesper/filesd
$CC -static distro/src/soundd.c -o $R/usr/lib/vesper/soundd
$CC distro/src/webd.c -lcurl -o $R/usr/lib/vesper/webd
$CC -static -O2 distro/src/bcj2.c -o $R/usr/lib/vesper/bcj2
for n in dl open xdg-open clip svc onscreen; do ln -sf ../lib/vesper/vesper $R/usr/bin/$n; done
for n in init poweroff reboot halt vesperd; do ln -sf ../lib/vesper/vesper $R/usr/sbin/$n; done
if [ -L $R/sbin ]; then :; else for n in init poweroff reboot halt; do ln -sf ../usr/lib/vesper/vesper $R/sbin/$n; done; fi
for s in distro/build.d/*.sh; do [ -e "$s" ] && . "$s"; done

# ---- busybox names for everything that has no program of its own
for n in $($R/lib/ld-musl-x86_64.so.1 $R/bin/busybox --list); do
  for d in bin sbin usr/bin usr/sbin; do [ -e $R/$d/$n -o -L $R/$d/$n ] && continue 2; done
  ln -s /bin/busybox $R/usr/bin/$n
done

# ---- our own files
mkdir -p $R/usr/share/licenses/{linux,xterm.js}
cp build/linux/COPYING build/linux/LICENSES/preferred/GPL-2.0 $R/usr/share/licenses/linux/
cp build/dl/npm/_xterm_xterm/LICENSE $R/usr/share/licenses/xterm.js/
cp -a distro/files/. $R/
# the source of all this travels along
mkdir -p $R/usr/src/vesper; cp README.md build.sh run.sh $R/usr/src/vesper/
tar cf - --exclude='*.o' --exclude='*.a' --exclude='*.cmd' --exclude='generated' --exclude='asm-offsets.s' --exclude=modules.order --exclude=__pycache__ kernel distro tools web tests | tar xf - -C $R/usr/src/vesper
sed -i "s/@VERSION@/$V/g" $R/etc/os-release $R/etc/issue
echo vesper > $R/etc/hostname
chmod 1777 $R/tmp; chmod 700 $R/root
ln -sf /run/vesper/resolv.conf $R/etc/resolv.conf
ln -sf /proc/self/mounts $R/etc/mtab
# the certificate of the page's gateway is only known after boot
cp $R/etc/ssl/certs/ca-certificates.crt $R/usr/share/vesper/ca-certificates.crt
ln -sf /run/vesper/ca-certificates.crt $R/etc/ssl/certs/ca-certificates.crt
ln -sf /run/vesper/ca-certificates.crt $R/etc/ssl/cert.pem
. distro/slim
# so that the first program with windows does not have to read all fonts
mkdir -p $R/var/cache/fontconfig; find $R/usr/share/fonts -type d -exec touch -d @1767225600 {} +	# whole seconds: squashfs knows no others
$R/lib/ld-musl-x86_64.so.1 --library-path $R/lib:$R/usr/lib $R/usr/bin/fc-cache -s -y $PWD/$R || echo "no font cache"
START=distro/start.list BS=${BS:-262144} tools/mksq.sh $R build/root.sqfs ${ZL:-19}
python3 -I tools/mkcpio.py build/initrd.cpio build/vesper=init

# ---- the empty disk
rm -f build/disk.img; truncate -s ${DISK:-10G} build/disk.img
tools/hostrun mke2fs -q -t ext4 -L vesper -m 0 -b 4096 -i 32768 -J size=32 -O ^resize_inode,metadata_csum -E lazy_itable_init=0,lazy_journal_init=0,nodiscard build/disk.img
ls -la build/root.sqfs build/initrd.cpio | awk '{print $9, int($5/1024) "K"}'; du -k build/disk.img
