#!/bin/bash
# run.sh: Windows programs for 32 and 64 bits under Wine in Vesper (headless); the output has to be that of a real processor,
# which is in expected*.txt.  Needs g++-mingw-w64.
cd "$(dirname "$0")/../.."; T=${T:-60}; O=$(mktemp -d); trap 'rm -rf $O' EXIT; mkdir $O/d
for a in i686:32 x86_64:64; do ${a%:*}-w64-mingw32-g++ -O2 -msse2 -static -s -o $O/d/wintest${a#*:}.exe tests/win/wintest.cpp -lws2_32 -lgdi32 || exit; done
tools/hostrun mksquashfs $O/d $O/d.sqfs -comp zstd -noappend -quiet -no-progress
T=$T ./run.sh -m 1024 -i build/initrd.cpio -d ${ROOT:-build/root.sqfs} -d $O/d.sqfs -a 'vesper.ram quiet' --ps '❯' \
  --in 'mount -r /dev/vdb /mnt; for b in 32 64; do echo "<$b"; wine /mnt/wintest$b.exe | cat; echo ">$b"; done\npoweroff -f' 2> $O/err | tr -d '\r' > $O/out; [ ${PIPESTATUS[0]} = 0 ] || { cat $O/err; exit 1; }
r=0
for b in 32 64; do
  sed -n "/<$b\$/,/^>$b\$/p" $O/out | sed '1d;$d' > $O/$b
  if diff $O/$b tests/win/expected$b.txt; then echo "$b-bit programs: as on a real processor ($(wc -l < $O/$b) lines)"; else r=1; fi
done
exit $r
