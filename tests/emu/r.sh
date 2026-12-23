#!/bin/bash
# build and run the JIT tester: r.sh seed count kind [program]
cd "$(dirname "$0")" && make jit 2>&1 | grep -E "error:|undefined|warning:" | head -20
timeout -s KILL ${T:-100} node jitdiff.js "$@"
