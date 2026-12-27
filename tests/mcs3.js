const G = '-Xlog:gc:file=/tmp/gc.log';
process.env.LIMIT = 1100; process.env.RUNS = JSON.stringify([
 { name: 'as it is', vars: `JDK_JAVA_OPTIONS=${G}` },
 { name: 'C1 inlines more', vars: `JDK_JAVA_OPTIONS="${G} -XX:C1MaxInlineSize=70 -XX:C1MaxInlineLevel=15 -XX:C1MaxTrivialSize=12"` },
 { name: 'display lists', vars: `JDK_JAVA_OPTIONS=${G}`, before: 'sed -i s/useVbo:true/useVbo:false/ .minecraft/options.txt; grep -c useVbo:false .minecraft/options.txt' },
 { name: 'no framebuffer object', vars: `JDK_JAVA_OPTIONS=${G}`, before: 'sed -i "s/useVbo:false/useVbo:true/; s/fboEnable:true/fboEnable:false/" .minecraft/options.txt; grep -E "useVbo|fbo" .minecraft/options.txt' },
 { name: 'as it is, again', vars: `JDK_JAVA_OPTIONS=${G}`, before: 'sed -i "s/fboEnable:false/fboEnable:true/" .minecraft/options.txt' }]);
require('./mcspeed.js');
