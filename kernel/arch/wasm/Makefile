# SPDX-License-Identifier: GPL-2.0
KBUILD_DEFCONFIG := vesper_defconfig
# what programs see: user mode is x86_64
UTS_MACHINE := x86_64

# bulk-memory: memcpy/memset.  No threads, no SIMD in the kernel proper.
KBUILD_CPPFLAGS	+= -include $(srctree)/arch/wasm/include/asm/compat-defs.h
# drivers/unpack.c reads .xz files with checks that the kernel does not know, and has a better one
KBUILD_CPPFLAGS += -DXZ_DEC_ANY_CHECK
KBUILD_CFLAGS	+= -mbulk-memory -msign-ext -mnontrapping-fptoint -mmutable-globals
KBUILD_CFLAGS	+= -mno-atomics -Wno-unused-command-line-argument -Wno-null-pointer-arithmetic
# visible in user-ABI headers that have to know about the x86_64 layout
KBUILD_CPPFLAGS	+= -D__wasm_x86_64_abi__

core-y		+= arch/wasm/kernel/ arch/wasm/mm/ arch/wasm/emu/ arch/wasm/drivers/
libs-y		+= arch/wasm/lib/

PHONY += wasmobjs
wasmobjs: vmlinux.a $(KBUILD_VMLINUX_LIBS)
	$(Q)$(MAKE) $(build)=init init/version-timestamp.o

archheaders:
	$(Q)$(MAKE) $(build)=arch/wasm/entry all

define archhelp
  echo '  vmlinux.a - kernel objects; link with vesper/tools/wlink'
endef
