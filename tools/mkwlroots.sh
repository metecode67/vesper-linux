#!/bin/bash
# mkwlroots.sh: build/wl/libwlr.a, the parts of wlroots that a compositor without screen and GPU needs, and Xwayland support
set -e
cd "$(dirname "$0")/.."; V=0.20.2; W=$PWD/build/dl/wl/wlroots-$V; B=$PWD/build/wl; S=$PWD/build/sysroot
[ "$B/libwlr.a" -nt "$0" ] && exit 0
rm -rf $B; mkdir -p $B/gen/wlr $B/o
scan() { "$S/lib/ld-musl-x86_64.so.1" --library-path "$S/lib:$S/usr/lib" "$S/usr/bin/wayland-scanner" "$@"; }
P=$S/usr/share/wayland-protocols
sed -n "s/^\t'\([a-z0-9-]*\)': \(wl_protocol_dir \/ \)\{0,1\}'\([^']*\)',.*/\1 \3/p" $W/protocol/meson.build | while read -r n f; do
  [ -f "$P/$f" ] && f=$P/$f || f=$W/protocol/$f; b=$(basename "$f" .xml)
  scan private-code "$f" "$B/gen/$b-protocol.c"; scan server-header "$f" "$B/gen/$b-protocol.h"; scan client-header "$f" "$B/gen/$b-client-protocol.h"
done
sed 's/^#mesondefine \(WLR_HAS_XWAYLAND\)$/#define \1 1/; s/^#mesondefine \(.*\)$/#define \1 0/' $W/include/wlr/config.h.in > $B/gen/wlr/config.h
sed "s/@WLR_VERSION_STR@/\"$V\"/; s/@WLR_VERSION_MAJOR@/0/; s/@WLR_VERSION_MINOR@/20/; s/@WLR_VERSION_MICRO@/2/; s/@WLR_VERSION_RC@/0/; s/^#mesondefine WLR_VERSION_STR/#define WLR_VERSION_STR \"$V\"/; s/^#mesondefine WLR_VERSION_MAJOR/#define WLR_VERSION_MAJOR 0/; s/^#mesondefine WLR_VERSION_MINOR/#define WLR_VERSION_MINOR 20/; s/^#mesondefine WLR_VERSION_MICRO/#define WLR_VERSION_MICRO 2/; s/^#mesondefine WLR_VERSION_RC/#define WLR_VERSION_RC 0/" $W/include/wlr/version.h.in > $B/gen/wlr/version.h
cat > $B/gen/config.h <<'E2'
#define HAVE_EVENTFD 1
#define HAVE_LINUX_SYNC_FILE 1
#define HAVE_XCB_ERRORS 0
#define HAVE_EGL 0
#define HAVE_LIBLIFTOFF 0
#define XWAYLAND_PATH "/usr/bin/Xwayland"
#define HAVE_XWAYLAND_LISTENFD 1
#define HAVE_XWAYLAND_NO_TOUCH_POINTER_EMULATION 1
#define HAVE_XWAYLAND_FORCE_XRANDR_EMULATION 1
#define HAVE_XWAYLAND_TERMINATE_DELAY 1
#define ICONDIR "/usr/share/icons"
E2
cp $B/gen/config.h $B/gen/internal_config.h
F="-DWLR_USE_UNSTABLE -DWLR_LITTLE_ENDIAN=1 -DWLR_BIG_ENDIAN=0 -DWLR_PRIVATE= -D_POSIX_C_SOURCE=200809L -D_WLR_REL_SRC_DIR=\"\" -I$B/gen -I$W/include -isystem $S/usr/include/libdrm -isystem $S/usr/include/pixman-1 -std=c11 -ffunction-sections -fdata-sections -w"
cd $W
# drm-lease and the linked GPU parts are left out; what refers to them is never called and not linked
{ find types util xcursor xwayland render/pixman backend/headless backend/multi -name '*.c' | grep -v drm_lease; ls render/*.c render/allocator/{allocator,shm}.c backend/backend.c | grep -v "egl.c\|lcms2\|dmabuf_fallback"; ls $B/gen/*.c; } |
  xargs -P "$(nproc)" -I{} sh -c '"$0" $1 -c "$2" -o "$3/$(echo "$2" | sed "s,.*gen/,,; s,[/],_,g").o" || { echo "failed: $2"; exit 255; }' ../../../../tools/mcc "$F" {} $B/o
llvm-ar rcs $B/libwlr.a $B/o/*.o
