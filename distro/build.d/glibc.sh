# programs from other distributions expect glibc here; it does not get in the way of musl
mkdir -p $R/lib64 $R/lib/x86_64-linux-gnu $R/usr/share/licenses/debian
cp -a build/glibc/*.so* $R/lib/x86_64-linux-gnu/; cp build/glibc/licenses/* $R/usr/share/licenses/debian/
rm -f $R/lib/x86_64-linux-gnu/{libc_malloc_debug*,libnss_hesiod*,libnss_compat*,libpcprofile*,libmemusage*,libthread_db*,libBrokenLocale*,libnsl*}
# and what programs with windows, sound and 3D take for granted: X11, Wayland, OpenGL (which finds its driver by way of libglvnd, see below)
[ -f build/deblibs/done ] && [ build/deblibs/done -nt distro/build.d/glibc.sh ] || { rm -rf build/deblibs; python3 -I tools/debroot.py -n build/deblibs libx11-6 libx11-xcb1 libxau6 libxdmcp6 libbsd0 libmd0 libxext6 libxfixes3 libxrender1 \
  libxrandr2 libxcursor1 libxi6 libxinerama1 libxss1 libxxf86vm1 libxshmfence1 libxcb1 libxcb-glx0 libxcb-dri2-0 libxcb-dri3-0 libxcb-present0 libxcb-sync1 libxcb-xfixes0 libxcb-shm0 libxcb-randr0 libxcb-render0 libxcb-keysyms1 \
  libxcb-xkb1 libdrm2 libwayland-client0 libwayland-cursor0 libwayland-egl1 libwayland-server0 libxkbcommon0 libxkbcommon-x11-0 libglvnd0 libgl1 libglx0 libegl1 libgles2 libopengl0 libexpat1 zlib1g libzstd1 libffi8 libasound2t64 libudev1 libcap2 > build/deblibs.txt; touch build/deblibs/done; }
cp -a build/deblibs/usr/lib/x86_64-linux-gnu/*.so* $R/lib/x86_64-linux-gnu/; for p in $(cut -d' ' -f1 build/deblibs.txt); do cp build/deblibs/usr/share/doc/$p/copyright $R/usr/share/licenses/debian/$p 2>/dev/null || :; done
ln -sf /lib/x86_64-linux-gnu/ld-linux-x86-64.so.2 $R/lib64/ld-linux-x86-64.so.2
