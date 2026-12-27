process.env.LIMIT = 1080; process.env.RUNS = JSON.stringify([
 { name: 'as it is' },
 { name: '256 MB for new objects', java: '-Xms512m -Xmn256m' },
 { name: 'LWJGL and Mesa without checks', vars: 'MESA_NO_ERROR=1', java: '-Dorg.lwjgl.util.NoChecks=true -XX:+UseSystemMemoryBarrier' },
 { name: 'both compilers', java: '-XX:TieredStopAtLevel=4 -XX:ReservedCodeCacheSize=96m', settle: 150 }]);
require('./mcspeed.js');
