process.env.LIMIT = 1080; process.env.RUNS = JSON.stringify([
 { name: 'as it is' },
 { name: 'C1 inlines more', java: '-XX:C1MaxInlineSize=70 -XX:C1MaxInlineLevel=15 -XX:C1MaxTrivialSize=12' },
 { name: 'display lists', options: { useVbo: false } },
 { name: 'view distance 2', options: { renderDistance: 2 } },
 { name: 'as it is, again' }]);
require('./mcspeed.js');
