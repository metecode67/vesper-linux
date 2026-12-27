# Wine: Windows programs.  Alpine's package without symbols and without what distro/wine/drop lists, and a ready C: drive,
# made here by that Wine itself, so that nothing has to be set up on first use.  WINE=0 leaves it all out.
if [ "${WINE:-1}" != 0 ]; then
  WB=build/wine; WR=$WB/root
  if [ ! -e $WB/done ] || [ distro/wine/drop -nt $WB/done ] || [ distro/build.d/wine.sh -nt $WB/done ] || [ distro/wine/vesper.reg -nt $WB/done ]; then
    rm -rf $WB; mkdir -p $WR
    SKIP="$SKIP opencl libgphoto2 krb5-libs gst-plugins-base gstreamer libpcap pcsc-lite-libs libpulse sane libusb wayland-libs-client wayland-libs-egl libxkbcommon" \
      python3 -I tools/apkget.py $WR $PACKAGES $WINE_LIBS wine | cut -c1-120
    ( cd $WR/usr/lib/wine; cd x86_64-unix; rm -f gphoto2.so kerberos.so opencl.so sane.so wineusb.so winewayland.so winedmo.so winegstreamer.so winepulse.so winscard.so wpcap.so winebth.so winevulkan.so wineps.so )
    find $WR/usr/lib/wine/*-windows -type f | xargs -P "$(nproc)" -n 40 llvm-strip${LLVM_SUFFIX:-} --strip-all 2>/dev/null || :
    mkdir -p $WR/{proc,dev,tmp,root}; printf '127.0.0.1 localhost vesper %s\n' "$(hostname)" > $WR/etc/hosts; : > $WR/etc/resolv.conf
    cp distro/wine/vesper.reg $WR/tmp/vesper.reg
    ID=; [ "$(id -u)" = 0 ] || ID=-r
    unshare $ID -m -p -f sh -c "mount -t proc proc $WR/proc; mount --rbind /dev $WR/dev; exec chroot $WR /bin/busybox sh -c 'export HOME=/root USER=root PATH=/usr/bin:/bin WINEDEBUG=-all; timeout 60 wineboot -i; timeout 20 wine regedit /S /tmp/vesper.reg; wineserver -k; timeout 20 wineserver -w'" > $WB/prefix.log 2>&1 || :
    [ -s $WR/root/.wine/system.reg ] || { cat $WB/prefix.log; echo "Wine could not make its drive"; exit 1; }
    # only now drop files: the setup tries forever to copy one that it does not find
    C=$WR/root/.wine/drive_c/windows
    ( set -f; set -- $(sed 's/#.*//' distro/wine/drop); set +f
      for d in $WR/usr/lib/wine/{x86_64,i386}-windows $WR/usr/share/wine/{nls,fonts} $C/{system32,syswow64}{,/drivers,/wbem}; do ( cd $d; for p; do rm -f $p; done ); done )
    rm -rf $WR/usr/share/wine/{winmd,gecko,mono} $C/{system32,syswow64}/winmetadata $C/winsxs/*{msxml2,vc80.atl,vc90.atl}* $C/Microsoft.NET $C/twain*
    touch $WB/done
  fi
  for d in usr/lib/wine usr/share/wine root/.wine; do mkdir -p $R/${d%/*}; cp -a $WR/$d $R/$d; done
  cp -a $WR/usr/bin/wineserver $R/usr/bin/
  install -m 755 distro/wine/wine $R/usr/bin/wine; install -D -m 644 distro/wine/vesper.reg $R/usr/share/vesper/wine.reg
  $CC -static distro/src/winapp.c -o $R/usr/lib/vesper/winapp
  # keep.exe, a Windows program without any library but Wine's
  K=$WB/keep; X=${LLVM_SUFFIX:-}; mkdir -p $K $R/usr/lib/vesper
  printf 'LIBRARY user32.dll\nEXPORTS\nGetDesktopWindow\nEnumWindows\nIsWindowVisible\n' > $K/user32.def; printf 'LIBRARY kernel32.dll\nEXPORTS\nSleep\nExitProcess\nGetStdHandle\nWriteFile\nCloseHandle\n' > $K/kernel32.def
  for l in user32 kernel32; do llvm-dlltool$X -m i386:x86-64 -d $K/$l.def -l $K/lib$l.a; done
  clang$X --target=x86_64-pc-windows-gnu -Oz -ffreestanding -fno-stack-protector -mno-stack-arg-probe -c distro/wine/keep.c -o $K/keep.o
  ld.lld$X -m i386pep --subsystem windows -e start -s -o $R/usr/lib/vesper/keep.exe $K/keep.o -L$K -luser32 -lkernel32
  # dcomp.dll, for WebView2 (distro/files/usr/bin/webview2)
  H=build/winehdr/usr/include/wine
  printf 'LIBRARY user32.dll\nEXPORTS\nGetDC\nReleaseDC\nGetWindowLongW\nSetWindowLongW\n' > $K/u.def; printf 'LIBRARY gdi32.dll\nEXPORTS\nGdiFlush\nGetPixel\nSetDIBitsToDevice\n' > $K/g.def
  printf 'LIBRARY kernel32.dll\nEXPORTS\nGetProcessHeap\nHeapAlloc\nHeapFree\nInitializeCriticalSection\nEnterCriticalSection\nLeaveCriticalSection\nLoadLibraryW\nGetProcAddress\nVirtualProtect\nDisableThreadLibraryCalls\nTerminateProcess\nGetCurrentProcess\nQueryPerformanceCounter\nQueryPerformanceFrequency\n' > $K/k.def
  printf 'LIBRARY ntdll.dll\nEXPORTS\nmemcmp\n' > $K/n.def; for l in u g k n; do llvm-dlltool$X -m i386:x86-64 -d $K/$l.def -l $K/lib$l.a; done
  clang++$X --target=x86_64-pc-windows-gnu -O2 -std=c++17 -ffreestanding -fno-exceptions -fno-rtti -fno-threadsafe-statics -fno-stack-protector -mno-stack-arg-probe -w -nostdinc -isystem $H/msvcrt -isystem $H/windows -c distro/wine/dcomp.cpp -o $K/dcomp.o
  ld.lld$X -m i386pep --shared -e start -s -o $R/usr/lib/vesper/dcomp.dll $K/dcomp.o -L$K -lu -lg -lk -ln
  for n in wine64 msiexec notepad regedit regsvr32 wineboot winecfg wineconsole winefile winemine winepath; do ln -sf wine $R/usr/bin/$n; done
  mkdir -p $R/usr/share/licenses/wine; cp build/linux/LICENSES/preferred/LGPL-2.1 $R/usr/share/licenses/wine/
  echo "Wine as packaged by Alpine Linux, files unchanged except for removed symbols. Source: https://dl.winehq.org/wine/source/ and https://git.alpinelinux.org/aports/tree/community/wine" > $R/usr/share/licenses/wine/README
fi
