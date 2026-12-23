# SPDX-License-Identifier: GPL-2.0
obj-y := glue.o interp.o decode.o sse.o fpu.o jit.o jit_insn.o
# performance matters more than size here; no kernel conventions about floats
emu-flags := -O2 -msimd128 -fno-math-errno -Wno-missing-prototypes -Wno-parentheses -Wno-frame-larger-than -Wno-implicit-fallthrough $(EMU_DEFS)
CFLAGS_interp.o := $(emu-flags)
CFLAGS_decode.o := $(emu-flags)
CFLAGS_sse.o := $(emu-flags)
CFLAGS_fpu.o := $(emu-flags)
CFLAGS_jit.o := $(emu-flags)
CFLAGS_jit_insn.o := $(emu-flags)
