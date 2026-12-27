# SPDX-License-Identifier: GPL-2.0
kapi := arch/$(SRCARCH)/include/generated/asm
uapi := arch/$(SRCARCH)/include/generated/uapi/asm

$(shell mkdir -p $(uapi) $(kapi))

syscall := $(src)/syscall_64.tbl
# that of i386 as it is
syscall32 := $(srctree)/arch/x86/entry/syscalls/syscall_32.tbl
syshdr := $(srctree)/scripts/syscallhdr.sh
systbl := $(srctree)/scripts/syscalltbl.sh

quiet_cmd_syshdr = SYSHDR  $@
      cmd_syshdr = $(CONFIG_SHELL) $(syshdr) --abis common,64 --emit-nr $< $@
quiet_cmd_systbl = SYSTBL  $@
      cmd_systbl = $(CONFIG_SHELL) $(systbl) --abis common,64 $< $@
quiet_cmd_syshdr32 = SYSHDR  $@
      cmd_syshdr32 = $(CONFIG_SHELL) $(syshdr) --abis i386 --emit-nr --prefix ia32_ $< $@
quiet_cmd_systbl32 = SYSTBL  $@
      cmd_systbl32 = $(CONFIG_SHELL) $(systbl) --abis i386 $< $@

$(uapi)/unistd_64.h: $(syscall) $(syshdr) FORCE
	$(call if_changed,syshdr)
$(kapi)/syscalls_64.h: $(syscall) $(systbl) FORCE
	$(call if_changed,systbl)

$(kapi)/unistd_32_ia32.h: $(syscall32) $(syshdr) FORCE
	$(call if_changed,syshdr32)
$(kapi)/syscalls_32.h: $(syscall32) $(systbl) FORCE
	$(call if_changed,systbl32)

uapi-y := $(uapi)/unistd_64.h
kapi-y := $(kapi)/syscalls_64.h $(kapi)/syscalls_32.h $(kapi)/unistd_32_ia32.h
targets += $(addprefix ../../../,$(uapi-y) $(kapi-y))

PHONY += all
all: $(uapi-y) $(kapi-y)
	@:
