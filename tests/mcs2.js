const G = '-Xlog:gc:file=/tmp/gc.log';
process.env.LIMIT = 1100; process.env.RUNS = JSON.stringify([
 { name: 'as it is', vars: `JDK_JAVA_OPTIONS=${G}` },
 { name: '256 MB for new objects', vars: `JDK_JAVA_OPTIONS="${G} -Xms512m -Xmn256m"` },
 { name: 'LWJGL without checks, no fences', vars: `JDK_JAVA_OPTIONS="${G} -Dorg.lwjgl.util.NoChecks=true -XX:+UseSystemMemoryBarrier"` },
 { name: 'Mesa without checks', vars: `MESA_NO_ERROR=1 JDK_JAVA_OPTIONS=${G}` },
 { name: 'as it is, again', vars: `JDK_JAVA_OPTIONS=${G}` }]);
require('./mcspeed.js');
