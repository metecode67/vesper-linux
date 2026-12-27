process.env.LIMIT = 1080; process.env.RUNS = JSON.stringify([
 { name: 'keeps its classes', term: true, java: '-XX:+AutoCreateSharedArchive -XX:SharedArchiveFile=/root/.minecraft/classes.jsa' },
 { name: 'has its classes', term: true, java: '-XX:+AutoCreateSharedArchive -XX:SharedArchiveFile=/root/.minecraft/classes.jsa' },
 { name: 'as it is' },
 { name: 'display lists', options: { useVbo: false } },
 { name: 'view distance 2', options: { renderDistance: 2 } }]);
require('./mcspeed.js');
