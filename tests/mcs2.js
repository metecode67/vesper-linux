process.env.LIMIT = 1080; process.env.RUNS = JSON.stringify([
 { name: 'with sounds', loud: true, prof: true },
 { name: 'as it is', prof: true },
 { name: 'as it is, again' }]);
require('./mcspeed.js');
