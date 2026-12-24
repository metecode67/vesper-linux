# programs from other distributions expect glibc here; it does not get in the way of musl
mkdir -p $R/lib64 $R/lib/x86_64-linux-gnu $R/usr/share/licenses/debian
cp -a build/glibc/*.so* $R/lib/x86_64-linux-gnu/; cp build/glibc/licenses/* $R/usr/share/licenses/debian/
rm -f $R/lib/x86_64-linux-gnu/{libc_malloc_debug*,libnss_hesiod*,libnss_compat*,libpcprofile*,libmemusage*,libthread_db*,libBrokenLocale*,libnsl*}
# and what programs with windows, sound and 3D take for granted: X11, Wayland, OpenGL (which finds its driver by way of libglvnd, see below)
[ -f build/deblibs/done ] && [ build/deblibs/done -nt distro/build.d/glibc.sh ] || { rm -rf build/deblibs; python3 -I tools/debroot.py -n build/deblibs libx11-6 libx11-xcb1 libxau6 libxdmcp6 libbsd0 libmd0 libxext6 libxfixes3 libxrender1 \
  libxrandr2 libxcursor1 libxi6 libxinerama1 libxss1 libxxf86vm1 libxshmfence1 libxcb1 libxcb-glx0 libxcb-dri2-0 libxcb-dri3-0 libxcb-present0 libxcb-sync1 libxcb-xfixes0 libxcb-shm0 libxcb-randr0 libxcb-render0 libxcb-keysyms1 \
  libxcb-xkb1 libdrm2 libwayland-client0 libwayland-cursor0 libwayland-egl1 libwayland-server0 libxkbcommon0 libxkbcommon-x11-0 libglvnd0 libgl1 libglx0 libegl1 libgles2 libopengl0 libexpat1 zlib1g libzstd1 libffi8 libasound2t64 libudev1 libcap2 \
  libfontconfig1 libfreetype6 libharfbuzz0b libcom-err2 libgpg-error0 libice6 libsm6 libuuid1 libfribidi0 libgmp10 libp11-kit0 libthai0 libdatrie1 libgraphite2-3 libpng16-16t64 libbrotli1 libbz2-1.0 libusb-1.0-0 \
  libxcomposite1 libxdamage1 libxtst6 libglib2.0-0t64 libpcre2-8-0 libmount1 libblkid1 libselinux1 libatomic1 libgtk-3-0t64 libgtk-3-common gsettings-desktop-schemas libpango-1.0-0 libpangocairo-1.0-0 libpangoft2-1.0-0 \
  libcairo2 libcairo-gobject2 libpixman-1-0 libgdk-pixbuf-2.0-0 libjpeg62-turbo libtiff6 libatk1.0-0t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 libepoxy0 libcloudproviders0 libdbus-1-3 libsystemd0 \
  libnss3 libnspr4 libsqlite3-0 libcups2t64 libsecret-1-0 libgcrypt20 libnotify4 > build/deblibs.txt; touch build/deblibs/done; }
D=build/deblibs/usr/lib/x86_64-linux-gnu
cp -a $D/*.so* $R/lib/x86_64-linux-gnu/; for p in $(cut -d' ' -f1 build/deblibs.txt); do cp build/deblibs/usr/share/doc/$p/copyright $R/usr/share/licenses/debian/$p 2>/dev/null || :; done
ln -sf /lib/x86_64-linux-gnu/ld-linux-x86-64.so.2 $R/lib64/ld-linux-x86-64.so.2
# The last four lines of the list are for AppImages, which expect GTK, fontconfig and NSS (all that is made with Electron does).  Printing and
# TIFF would bring much along and have no use here: of those two libraries there are only the names
for l in libcups.so.2 libtiff.so.6; do rm -f $R/lib/x86_64-linux-gnu/${l%.so*}.so*; python3 -I tools/stublib.py $D/$l $R/lib/x86_64-linux-gnu/$l; done
mkdir -p $R/usr/share/glib-2.0/schemas; cp build/deblibs/usr/share/glib-2.0/schemas/*.xml $R/usr/share/glib-2.0/schemas/
$R/lib/ld-musl-x86_64.so.1 --library-path $R/lib:$R/usr/lib $R/usr/bin/glib-compile-schemas $R/usr/share/glib-2.0/schemas 2>/dev/null; rm -f $R/usr/share/glib-2.0/schemas/*.xml
