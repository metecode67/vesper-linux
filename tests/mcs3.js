process.env.LIMIT = 1080; process.env.RUNS = JSON.stringify([
 { name: 'as it is' },
 { name: 'C1 inlines more', java: '-XX:C1MaxInlineSize=70 -XX:C1MaxInlineLevel=15 -XX:C1MaxTrivialSize=12' },
 { name: 'both compilers, 2', settle: 240, java: '-XX:TieredStopAtLevel=4 -XX:Tier3DelayOn=0 -XX:ReservedCodeCacheSize=96m -XX:CompileThresholdScaling=2' }]);
require('./mcspeed.js');
