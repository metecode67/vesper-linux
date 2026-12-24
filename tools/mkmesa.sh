#!/bin/bash
# mkmesa.sh: Mesa -- EGL, OpenGL, GBM -- with the driver for the page's graphics card (virgl) and one that draws by itself (softpipe), for
# browsers without WebGL.  Twice: build/mesa for musl, like the rest of the system, and build/mesa64 for glibc, for programs from elsewhere.
# Each is compiled in a small system of its own, Alpine and Debian, because Mesa wants many programs and libraries.
set -e
cd "$(dirname "$0")/.."; V=26.3.2
[ -d build/dl/mesa/mesa-$V ] || tar xJf build/dl/mesa/mesa-$V.tar.xz -C build/dl/mesa
U=-mpf; [ "$(id -u)" = 0 ] || U=-rmpf
inside() { unshare $U sh -c "mount -t proc proc $1/proc; mount --rbind /dev $1/dev; mount -t tmpfs none $1/tmp; exec chroot $1 $2 env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME=/tmp LC_ALL=C.UTF-8 /bin/sh /src/build.sh"; }
# build SYSTEM OUT ENV-PROGRAM OPTIONS LDFLAGS
build() {
  local M=$1 O=$2; mkdir -p $M/{proc,dev,tmp,src,out}; rm -rf $M/out/* $M/src/mesa; cp -a build/dl/mesa/mesa-$V $M/src/mesa
  # softpipe does it, but does not say so; Direct3D 10 and 11 in Wine want it
  sed -i 's/^   caps->depth_clip_disable = true;/&\n   caps->polygon_offset_clamp = true;/' $M/src/mesa/src/gallium/drivers/softpipe/sp_screen.c; grep -q polygon_offset_clamp $M/src/mesa/src/gallium/drivers/softpipe/sp_screen.c
  cat > $M/src/build.sh <<X
set -e
cd /src/mesa; export CFLAGS="-O2 -msse4.2 -g0 -ffunction-sections -fdata-sections -fno-semantic-interposition" LDFLAGS="-Wl,--gc-sections -Wl,-O1 $5"; export CXXFLAGS="\$CFLAGS"
meson setup /tmp/b --prefix=/usr --libdir=lib -Dbuildtype=plain -Db_ndebug=true -Db_lto=false -Dgallium-drivers=virgl,softpipe -Dvulkan-drivers= -Dllvm=disabled -Dplatforms=x11,wayland -Dglx=dri -Degl=enabled -Dgbm=enabled \
  -Dopengl=true -Dgles1=disabled -Dgles2=enabled -Dvideo-codecs= -Dgallium-va=disabled -Dgallium-rusticl=false -Dvalgrind=disabled -Dlibunwind=disabled -Dlmsensors=disabled -Dbuild-tests=false -Dxmlconfig=disabled -Dshader-cache=enabled -Dzstd=enabled -Dspirv-tools=disabled -Dtools= $4
ninja -C /tmp/b; DESTDIR=/out ninja -C /tmp/b install
X
  inside $M "$3" > $O.log 2>&1 || { tail -30 $O.log; exit 1; }
  rm -rf $O; mkdir -p $O; cp -a $M/out/usr $O/; rm -rf $O/usr/include $O/usr/lib/pkgconfig $M/src/mesa; find $O -name '*.so*' -type f | xargs llvm-strip${LLVM_SUFFIX:-} --strip-all; touch $O/done
}
if [ ! build/mesa/done -nt "$0" ]; then
  M=build/mesaroot
  if [ ! -d $M ]; then
    rm -rf $M.part; o=$(python3 -I tools/apkget.py $M.part busybox bash coreutils findutils build-base meson python3 py3-mako py3-yaml py3-packaging py3-setuptools flex bison pkgconf glslang \
      libdrm-dev wayland-dev wayland-protocols libx11-dev libxext-dev libxfixes-dev libxshmfence-dev libxxf86vm-dev libxrandr-dev libxcb-dev xcb-util-keysyms-dev libxdamage-dev expat-dev zlib-dev zstd-dev); mv $M.part $M; echo "$o" | cut -c1-60
  fi
  for l in $($M/lib/ld-musl-x86_64.so.1 $M/bin/busybox --list); do [ -e $M/bin/$l ] || [ -L $M/bin/$l ] || [ -e $M/usr/bin/$l ] || [ -L $M/usr/bin/$l ] || ln -s /bin/busybox $M/bin/$l; done
  build $M build/mesa "/bin/busybox" "-Dglvnd=disabled" ""
fi
if [ ! build/mesa64/done -nt "$0" ]; then
  M=build/debroot
  if [ ! -f $M/done ]; then
    rm -rf $M; o=$(python3 -I tools/debroot.py $M gcc g++ libc6-dev bash coreutils findutils sed grep gawk meson ninja-build python3-mako python3-yaml python3-packaging python3-setuptools flex bison pkgconf glslang-tools libdrm-dev libwayland-dev \
      libwayland-egl-backend-dev wayland-protocols libx11-dev libx11-xcb-dev libxext-dev libxfixes-dev libxshmfence-dev libxxf86vm-dev libxrandr-dev libxdamage-dev libxcb1-dev libxcb-glx0-dev libxcb-dri2-0-dev libxcb-dri3-dev libxcb-present-dev \
      libxcb-sync-dev libxcb-xfixes0-dev libxcb-shm0-dev libxcb-randr0-dev libxcb-keysyms1-dev libexpat1-dev zlib1g-dev libzstd-dev libglvnd-dev)
    python3 -I tools/apkget.py $M.wl wayland-protocols > /dev/null; cp -a $M.wl/usr/share/wayland-protocols $M/usr/share/; cp $M.wl/usr/share/pkgconfig/wayland-protocols.pc $M/usr/share/pkgconfig/; rm -rf $M.wl; touch $M/done       # Debian's are too old
  fi
  # what the installation scripts of the packages would have done
  ln -sf gcc $M/usr/bin/cc; ln -sf g++ $M/usr/bin/c++; ln -sf gawk $M/usr/bin/awk; [ -e $M/bin/sh ] || ln -s bash $M/usr/bin/sh; mkdir -p $M/etc; echo /usr/lib/x86_64-linux-gnu > $M/etc/ld.so.conf
  # A program from Nixpkgs looks nowhere else for the libraries of the driver, and for those of the libraries not at all: so the driver names them, too
  L=/usr/lib/x86_64-linux-gnu
  build $M build/mesa64 "" "-Dglvnd=enabled -Dgbm-backends-path=/usr/lib/vesper/gl64/gbm" "-static-libstdc++ -static-libgcc -Wl,-rpath,/lib/x86_64-linux-gnu -Wl,--no-as-needed $L/libXau.so.6 $L/libXdmcp.so.6 $L/libbsd.so.0 $L/libmd.so.0 $L/libffi.so.8 -Wl,--as-needed"
fi
