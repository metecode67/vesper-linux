// node tests/d3d.js PAGE.html [MODE...]: Direct3D and OpenGL under Wine, see tests/win/3d.js.  Installs the compiler that it needs if there is none
const fs = require('fs'); if (!fs.existsSync('/usr/bin/x86_64-w64-mingw32-g++')) require('child_process').execFileSync('sudo', ['apt-get', 'install', '-y', '-qq', 'g++-mingw-w64'], { stdio: 'ignore' });
if (process.argv.length < 4) process.argv.push('new', 'nogl'); require('./win/3d.js');
