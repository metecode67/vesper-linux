const G = '-Xlog:gc:file=/tmp/gc.log';
process.env.LIMIT = 1080; process.env.RUNS = JSON.stringify([
 { name: 'as it is', cmdline: 'quiet jitnames', vars: `JDK_JAVA_OPTIONS=${G}`, prof: true, settle: 60 },
 { name: 'both compilers', cmdline: 'quiet jitnames', vars: `JDK_JAVA_OPTIONS="${G} -XX:TieredStopAtLevel=4 -XX:ReservedCodeCacheSize=96m"`, settle: 150, prof: true }]);
require('./mcspeed.js');
