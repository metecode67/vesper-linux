process.env.LIMIT = 1080; process.env.RUNS = JSON.stringify([
 { name: 'as it is', prof: true },
 { name: 'with sounds, as in 3.0', loud: true, before: "cp /usr/lib/vesper/minecraft/alsoft.conf /tmp/new.conf; printf 'frequency = 22050\\nchannels = stereo\\nperiod_size = 1024\\nperiods = 4\\nsources = 32\\nresampler = point\\n' > /usr/lib/vesper/minecraft/alsoft.conf" },
 { name: 'with sounds, new', loud: true, prof: true, before: 'cp /tmp/new.conf /usr/lib/vesper/minecraft/alsoft.conf' }]);
require('./mcspeed.js');
