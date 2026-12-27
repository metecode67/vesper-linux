process.env.LIMIT = 1080; process.env.RUNS = JSON.stringify([
 { name: 'as it is' },
 { name: 'C1 inlines more', java: '-XX:C1MaxInlineSize=70 -XX:C1MaxInlineLevel=15 -XX:C1MaxTrivialSize=12' },
 { name: '256 MB for new objects', java: '-Xms512m -Xmn256m' },
 { name: 'both, and no checks', vars: 'MESA_NO_ERROR=1', java: '-XX:C1MaxInlineSize=70 -XX:C1MaxInlineLevel=15 -XX:C1MaxTrivialSize=12 -Xms512m -Xmn256m -Dorg.lwjgl.util.NoChecks=true -XX:+UseSystemMemoryBarrier' }]);
require('./mcspeed.js');
