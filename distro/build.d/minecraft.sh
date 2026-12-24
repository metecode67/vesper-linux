# What Minecraft 1.8.9 needs besides itself: free libraries (LWJGL, a sound library, ICU, JOpt).  The game is Mojang's; /usr/bin/minecraft gets it from there.
if [ "${JAVA:-1}" != 0 ] && [ "${MINECRAFT:-1}" != 0 ]; then
  M=$R/usr/lib/vesper/minecraft; D=build/dl/minecraft; mkdir -p $M/bin $M/natives $R/usr/share/licenses/minecraft-libraries
  cp $D/*.jar $M/; rm $M/lwjgl-platform-*.jar; unzip -qo $D/lwjgl-platform-*.jar liblwjgl64.so -d $M/natives
  ln -sf /usr/lib/libopenal.so.1 $M/natives/libopenal64.so		# LWJGL's own does not bear musl
  install -m 755 distro/minecraft/minecraft $R/usr/bin/minecraft; install -m 755 distro/minecraft/xrandr $M/bin/xrandr; cp distro/minecraft/log4j2.xml distro/minecraft/alsoft.conf $M/
  $CC -shared -fPIC -Os distro/minecraft/chk.c -o $M/libglibc-chk.so
  cp distro/minecraft/LICENSES $R/usr/share/licenses/minecraft-libraries/README
fi
