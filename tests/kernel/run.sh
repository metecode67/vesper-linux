#!/bin/bash
# programs that once made the kernel hang, many address spaces at once, and signals while the kernel copies: tests/kernel/run.sh [SECONDS]
cd "$(dirname "$0")/../.." || exit 1
D=$(mktemp -d); trap 'rm -rf "$D"' EXIT; mkdir "$D/k"; S=${1:-20}
for p in exits spaces faults; do tools/mcc -O1 -Wall tests/kernel/$p.c -o "$D/k/$p" || exit 1; done
tools/mksq.sh "$D/k" "$D/k.sqfs" 1 > /dev/null 2>&1 || exit 1
T=$((S * 3 + 40)) ./run.sh ${KERNEL:+-k "$KERNEL"} -m 512 -i build/initrd.cpio -d "${ROOT:-build/root.sqfs}" -d "$D/k.sqfs" -a "vesper.ram quiet" --ps '❯' \
  --in "mount -r /dev/vdb /mnt; (/mnt/exits $S; /mnt/spaces $S; /mnt/faults $S /usr/lib/libpython3.14.so.1.0 /usr/bin/git) > /tmp/o; echo; cat /tmp/o; poweroff -f" 2>&1 | tr -d '\r' > "$D/o"
grep -aE "all good|FAIL|mixed up" "$D/o" | head -20
[ "$(grep -ac "all good" "$D/o")" = 3 ] || { echo "the machine hangs, memory is mixed up, or signals disturb the kernel"; exit 1; }
