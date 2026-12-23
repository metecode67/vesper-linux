#!/bin/bash
# programs that once made the kernel hang: tests/kernel/run.sh [SECONDS]
cd "$(dirname "$0")/../.." || exit 1
D=$(mktemp -d); trap 'rm -rf "$D"' EXIT; mkdir "$D/k"
tools/mcc -O1 -Wall tests/kernel/exits.c -o "$D/k/exits" && tools/mksq.sh "$D/k" "$D/k.sqfs" 1 > /dev/null 2>&1 || exit 1
T=$((${1:-20} + 40)) ./run.sh -m 512 -i build/initrd.cpio -d "${ROOT:-build/root.sqfs}" -d "$D/k.sqfs" -a "vesper.ram quiet" --ps '❯' --in "mount -r /dev/vdb /mnt; /mnt/exits ${1:-20} > /tmp/o; echo; cat /tmp/o; poweroff -f" 2>&1 | tr -d '\r' | grep "all good" || { echo "the machine hangs"; exit 1; }
