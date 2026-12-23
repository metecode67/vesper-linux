#!/bin/bash
# mksq.sh DIR OUT [zstd level]; START=LIST: files to put at the beginning, see distro/start.list
cd "$(dirname "$0")/.." || exit 1; rm -f "$2"; sort=()
if [ "$START" ]; then
	n=32000
	while read -r p; do case $p in ''|'#'*) continue;; esac; for f in "$1"/$p; do [ -f "$f" ] && [ ! -L "$f" ] && echo "${f#"$1"/} $((n--))"; done; done < "$START" > "$2.sort"
	sort=(-sort "$2.sort")
fi
exec tools/hostrun mksquashfs "$1" "$2" -comp zstd -Xcompression-level ${3:-3} -b ${BS:-131072} -all-root -quiet -no-progress "${sort[@]}"
