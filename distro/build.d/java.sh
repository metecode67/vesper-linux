# OpenJDK, cut to what is useful here: made by the JDK itself, which runs on the build machine in a directory of its own
if [ "${JAVA:-1}" != 0 ]; then
  J=build/jdk
  [ -x $J/usr/lib/jvm/java-25-openjdk/bin/jlink ] || python3 -I tools/apkget.py $J openjdk25-jdk | cut -c1-100
  if [ ! -f $J/opt/java/lib/javac.aot ] || [ distro/java/jlink.sh -nt $J/opt/java/lib/javac.aot ]; then
    mkdir -p $J/{proc,dev,tmp,root,opt}
    for a in cat cp ls mkdir rm sh tail; do ln -sf /bin/busybox $J/bin/$a; done
    cp distro/java/jlink.sh distro/java/classes.txt $J/tmp/
    C=$(command -v chroot); U=-mpf; [ "$(id -u)" = 0 ] || U=-rmpf
    : > $J/dev/null; [ "$(id -u)" != 0 ] || { rm -f $J/dev/null $J/dev/urandom; mknod -m 666 $J/dev/null c 1 3; mknod -m 666 $J/dev/urandom c 1 9; }
    unshare $U --mount-proc=$PWD/$J/proc env -i PATH=/usr/lib/jvm/java-25-openjdk/bin:/usr/bin:/bin HOME=/tmp "$C" $J /bin/sh /tmp/jlink.sh
  fi
  mkdir -p $R/usr/lib/jvm $R/usr/share/licenses
  cp -a $J/opt/java $R/usr/lib/jvm/java-25
  mv $R/usr/lib/jvm/java-25/legal $R/usr/share/licenses/openjdk 2>/dev/null || :
  ln -sf java-25 $R/usr/lib/jvm/default-jvm
  for b in $J/opt/java/bin/*; do b=${b##*/}; ln -sf ../lib/jvm/java-25/bin/$b $R/usr/bin/$b; done
  printf '#!/bin/sh\nexec java -jar "$@"\n' > $R/usr/lib/vesper/jar; chmod +x $R/usr/lib/vesper/jar
  for b in javac jshell; do rm $R/usr/bin/$b; install -m 755 distro/java/$b $R/usr/bin/$b; done
fi
