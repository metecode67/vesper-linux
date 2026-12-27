process.env.LIMIT = 1080; process.env.RUNS = JSON.stringify([
 { name: 'published 3.0', page: 'live' },
 { name: 'v31-java' }]);
require('./mcspeed.js');
