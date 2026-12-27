process.env.LIMIT = 1080; process.env.RUNS = JSON.stringify([
 { name: 'keeps its classes', term: true, java: '-XX:+AutoCreateSharedArchive -XX:SharedArchiveFile=/root/.minecraft/classes.jsa' },
 { name: 'has its classes', term: true, java: '-XX:+AutoCreateSharedArchive -XX:SharedArchiveFile=/root/.minecraft/classes.jsa' },
 { name: 'both compilers, 4', settle: 240, java: '-XX:TieredStopAtLevel=4 -XX:Tier3DelayOn=0 -XX:ReservedCodeCacheSize=96m -XX:CompileThresholdScaling=4' }]);
require('./mcspeed.js');
