#!/bin/bash
# run.sh: a Java program that uses a bit of everything, compiled and run in Vesper; it has to print what it prints on a real processor
cd "$(dirname "$0")/../.."; T=${T:-100}; O=$(mktemp -d); trap 'rm -rf $O' EXIT; mkdir $O/d; cp tests/java/Check.java tests/java/expected.txt $O/d
tools/hostrun mksquashfs $O/d $O/d.sqfs -comp zstd -noappend -quiet -no-progress
T=$T ./run.sh -m 1024 -i build/initrd.cpio -d ${ROOT:-build/root.sqfs} -d $O/d.sqfs -a 'vesper.ram quiet' --ps '❯' \
  --in 'mount -r /dev/vdb /mnt; javac -d /tmp /mnt/Check.java; for l in 1 4; do java -XX:TieredStopAtLevel=$l -cp /tmp Check | cmp - /mnt/expected.txt; echo "level $l: ${PIPESTATUS[*]}."; done\npoweroff -f' 2> $O/err | tr -d '\r' > $O/out
grep -a -o 'level [14]: [0-9 ]*\.' $O/out; [ "$(grep -a -c 'level [14]: 0 0\.' $O/out)" = 2 ]
