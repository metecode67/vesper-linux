#!/bin/sh
# headless boot under Node, with a hard limit
T=${T:-20}; NODE=${NODE:-node}
"$NODE" -e 'process.exit(WebAssembly.Suspending ? 0 : 1)' || { echo "run.sh needs Node.js 24 or newer; NODE=/path/to/node chooses one" >&2; exit 1; }
cd "$(dirname "$0")"; exec timeout -s KILL $((T + 5)) "$NODE" --stack-trace-limit=60 $NODEFLAGS tests/boot.js -t $T "$@"
