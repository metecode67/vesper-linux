# runs inside build/jdk, a small Alpine system with the whole JDK: makes /opt/java, the one for the distro
set -e
cd /tmp; J=/opt/java
M=java.se,jdk.compiler,jdk.jartool,jdk.jshell,jdk.httpserver,jdk.unsupported,jdk.unsupported.desktop,jdk.zipfs,jdk.charsets,jdk.management,jdk.net,jdk.security.auth,jdk.naming.dns,jdk.accessibility,jdk.jfr,jdk.nio.mapmode,jdk.jdeps,jdk.dynalink,jdk.jcmd
# One processor that translates the machine code of the JIT once more: only the quick compiler pays off
O="-XX:TieredStopAtLevel=1 -XX:-UsePerfData"
S=-XX:+UseSerialGC		# what Java chooses there by itself, but not here
rm -rf $J
jlink --add-modules $M --compress zip-0 --strip-java-debug-attributes --no-header-files --no-man-pages --add-options="$O" --output $J
cp /usr/lib/jvm/java-25-openjdk/lib/security/cacerts $J/lib/security/ 2>/dev/null || :
PATH=$J/bin:$PATH
# classes that common programs load, in a form that only has to be mapped; and for the compiler what it needs at the start
java $S -Xshare:dump -XX:SharedClassListFile=/tmp/classes.txt > dump.log 2>&1 || { tail dump.log; exit 1; }
mkdir -p t; printf 'import java.util.*;\npublic class T { interface A { int f(int x); } record P(int a, String b) {} public static void main(String[] a) { List<P> l = new ArrayList<>(); for (int i = 0; i < 9; i++) l.add(new P(i, "x" + i)); A f = x -> x + 1; System.out.println(l.stream().mapToInt(P::a).map(f::f).sum()); } }\n' > t/T.java
java $S -XX:AOTCacheOutput=$J/lib/javac.aot -m jdk.compiler/com.sun.tools.javac.Main -d t t/T.java > aot.log 2>&1
java $S -XX:AOTCache=$J/lib/javac.aot -XX:AOTMode=on -m jdk.compiler/com.sun.tools.javac.Main -d t t/T.java
[ "$(java -cp t T)" = 45 ]
