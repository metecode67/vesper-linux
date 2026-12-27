#!/bin/bash
# run.sh: 32-bit Linux programs in Vesper; what they print has to be what the same programs print on this computer's processor.
# Needs gcc-multilib and g++-multilib, whose C library goes along for the programs that are linked dynamically.  KEEP=DIR keeps the outputs.
cd "$(dirname "$0")/../.." || exit 1; S=tests/linux32; O=$(mktemp -d); trap '[ -z "$KEEP" ] || cp "$O/here" "$O/real" "$O/out" "$KEEP/"; rm -rf "$O"' EXIT; mkdir "$O/d"; export LD_PRELOAD=
CC="gcc -m32 -O2 -msse2 -w"; C32="g++ -m32 -O2 -std=c++20 -pthread -w"
{ as --32 $S/hello.s -o "$O/hello.o" && ld -m elf_i386 "$O/hello.o" -o "$O/d/hello" &&
  for p in calls signals run32; do $CC -static $S/$p.c -o "$O/d/$p" || exit; done &&
  $C32 -static $S/threads.cpp -o "$O/d/threads-static" && $C32 $S/threads.cpp -o "$O/d/threads" && $CC -DDYN $S/calls.c -o "$O/d/calls-dyn"; } 2> "$O/err" || { cat "$O/err"; exit 1; }
mkdir "$O/d/lib"; for l in ld-linux.so.2 libc.so.6 libm.so.6 libgcc_s.so.1 libstdc++.so.6; do cp -L "$($CC -print-file-name=$l)" "$O/d/lib/" || exit 1; done
cat > "$O/d/all" <<'X'
cd "$(dirname "$0")"; ld="lib/ld-linux.so.2 --library-path lib"
t() { echo "<$*"; "$@" 2>&1; echo "= $?"; }
t ./hello; t ./calls; t ./signals; t ./threads-static; t $ld ./threads libm.so.6; t $ld ./calls-dyn; t ./run32
X
(cd "$O/d" && bash ./all) | grep -v '^ERROR: ld.so: object' > "$O/real"		# something that this computer loads into all programs
tools/mksq.sh "$O/d" "$O/d.sqfs" 1 > /dev/null 2>&1 || exit 1
T=${T:-120} ./run.sh -m ${M:-1024} -i build/initrd.cpio -d "${ROOT:-build/root.sqfs}" -d "$O/d.sqfs" -a 'vesper.ram quiet' --ps '❯' \
  --in 'mount -r /dev/vdb /mnt; bash /mnt/all > /tmp/o; echo; echo "<<<"; cat /tmp/o; echo ">>>"\npoweroff -f' 2> "$O/err" | tr -d '\r' > "$O/out"
sed -n '/^<<<$/,/^>>>$/p' "$O/out" | sed '1d;$d' > "$O/here"
if diff "$O/real" "$O/here"; then echo "32-bit programs: as on a real processor ($(wc -l < "$O/here") lines)"; else tail -3 "$O/err"; exit 1; fi
