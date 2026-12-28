// trial: start times of large programs, the published page and this one, in turn on the same computer
const { spawnSync } = require('child_process');
for (const page of ['https://metecode67.github.io/vesper-linux/', 'vesper.html']) { console.log('=== ' + page); const r = spawnSync('node', [__dirname + '/programs.js', page], { env: { ...process.env, PROFILE: '', SHOT: '', T: '560' }, encoding: 'utf8' }); console.log(r.stdout.split('\n').filter(l => /^(time|ok|FAILED|all|LIMIT)/.test(l)).join('\n')); }
