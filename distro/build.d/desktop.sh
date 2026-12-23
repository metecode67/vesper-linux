$CC -isystem build/sysroot/usr/include/freetype2 -DWINE=${WINE:-1} distro/src/dusk.c -lXft -lX11 -lm -o $R/usr/bin/dusk
cat distro/files/etc/X11/Xresources > $R/usr/share/X11/app-defaults/XTerm
sed -i 's/^! *//' $R/usr/share/X11/app-defaults/XTerm
