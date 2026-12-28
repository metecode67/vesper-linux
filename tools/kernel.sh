#!/bin/sh
# kernel.sh [emu]: compile and link build/vmlinux.wasm; "emu" recompiles the x86 emulator.
# EMU_DEFS=-DJIT_STATS adds counters, OPT=... extra options for wasm-opt.
set -eu
cd "$(dirname "$0")/.."; R=$PWD; B=$R/build
exec 9> $B/kernel.lock; flock 9		# one build at a time
# a tree that was unpacked before generic.patch got longer: the files that are new in there
[ $B/linux/.generic -nt kernel/generic.patch ] || { patch -N -F0 -s -r- -d $B/linux -p1 < kernel/generic.patch > /dev/null || :; touch $B/linux/.generic; }
[ $B/linux/.config -nt kernel/arch/wasm/configs/vesper_defconfig ] || tools/kmake -s vesper_defconfig
[ "${1:-}" != emu ] || rm -f kernel/arch/wasm/emu/*.o
tools/kmake -j"$(nproc)" EMU_DEFS="${EMU_DEFS:-}" wasmobjs > $B/k.log 2>&1 || { grep -E "error|Error" $B/k.log | head -20; exit 1; }
grep -E "arch/wasm.*warning" $B/k.log || :
# merge the objects, lay out the sections, lower 64-bit addressing to 32
[ $B/wlink -nt tools/wlink.cc ] || g++ -O2 -std=c++17 -o $B/wlink tools/wlink.cc
cd $B/linux
wasm-ld -mwasm64 -r -o ../vmlinux.o --whole-archive vmlinux.a init/version-timestamp.o --no-whole-archive arch/wasm/lib/lib.a lib/lib.a
../wlink ../vmlinux.o -o ../vmlinux64.wasm --map ../vmlinux.map
# no --enable-simd: this kernel has to run on processors without it, too, and wasm-opt sees to that
../binaryen-version_133/out/bin/wasm-opt --enable-bulk-memory --enable-bulk-memory-opt --enable-sign-ext --enable-nontrapping-float-to-int \
  --enable-mutable-globals --enable-memory64 ${OPT:-} -g --memory64-lowering ../vmlinux64.wasm -o ../vmlinux.wasm
ls -la ../vmlinux.wasm
