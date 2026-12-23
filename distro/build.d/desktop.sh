# the compositor (distro/src/dusk.c) with the parts of wlroots it uses, and Xwayland, which wants libraries for a graphics card
tools/mkwlroots.sh
mkdir -p $R/usr/share/licenses/wlroots; cp build/dl/wl/wlroots-0.20.2/LICENSE $R/usr/share/licenses/wlroots/
I=build/sysroot/usr/include
$CC -DWLR_USE_UNSTABLE -Ibuild/wl/gen -Ibuild/dl/wl/wlroots-0.20.2/include -isystem $I/libdrm -isystem $I/pixman-1 distro/src/dusk.c build/wl/libwlr.a \
  -lwayland-server -lxkbcommon -lpixman-1 -ldrm -lxcb -lxcb-composite -lxcb-ewmh -lxcb-icccm -lxcb-render -lxcb-res -lxcb-xfixes -lm -o $R/usr/lib/vesper/dusk
mkdir -p $R/usr/lib/vesper/nogpu
for l in gbm GL; do
  p=^gbm_; [ $l = GL ] && p='^gl[A-Z]'
  { echo '#include <stdlib.h>'; echo 'void nogpu(void) { abort(); }'
    llvm-nm -D --undefined-only $R/usr/bin/Xwayland | awk '{print $2}' | grep "$p" | sed 's/.*/void &(void) __attribute__((alias("nogpu")));/'; } > build/no$l.c
  $CC -shared -fPIC -Wno-all build/no$l.c -Wl,-soname,lib$l.so.1 -o $R/usr/lib/vesper/nogpu/lib$l.so.1
done
echo 'const void *z(void) { return 0; }
#define N(f) void f(void) __attribute__((alias("z")));
N(eglQueryString) N(eglGetProcAddress) N(eglGetDisplay) N(eglGetCurrentDisplay) N(eglGetCurrentContext) N(eglInitialize) N(eglGetError) N(eglTerminate) N(eglBindAPI)' > build/noEGL.c
$CC -shared -fPIC -Wno-all build/noEGL.c -Wl,-soname,libEGL.so.1 -o $R/usr/lib/vesper/nogpu/libEGL.so.1
python3 -I tools/mkcursors.py $R
cat distro/files/etc/X11/Xresources > $R/usr/share/X11/app-defaults/XTerm
sed -i 's/^! *//' $R/usr/share/X11/app-defaults/XTerm
