#!/bin/bash
# programs that once made the kernel hang, and many address spaces at once: tests/kernel/run.sh [SECONDS]
cd "$(dirname "$0")/../.." || exit 1
D=$(mktemp -d); trap 'rm -rf "$D"' EXIT; mkdir "$D/k"; S=${1:-20}
for p in exits spaces; do tools/mcc -O1 -Wall tests/kernel/$p.c -o "$D/k/$p" || exit 1; done
tools/mksq.sh "$D/k" "$D/k.sqfs" 1 > /dev/null 2>&1 || exit 1
T=$((S * 2 + 40)) ./run.sh ${KERNEL:+-k "$KERNEL"} -m 512 -i build/initrd.cpio -d "${ROOT:-build/root.sqfs}" -d "$D/k.sqfs" -a "vesper.ram quiet" --ps '❯' \
  --in "mount -r /dev/vdb /mnt; (/mnt/exits $S; /mnt/spaces $S) > /tmp/o; echo; cat /tmp/o; poweroff -f" 2>&1 | tr -d '\r' > "$D/o"
grep -aE "all good|FAIL|mixed up" "$D/o" | head -20
[ "$(grep -ac "all good" "$D/o")" = 2 ] || { echo "the machine hangs, or memory is mixed up"; exit 1; }
