# SPDX-License-Identifier: GPL-2.0
kapi := arch/$(SRCARCH)/include/generated/asm
uapi := arch/$(SRCARCH)/include/generated/uapi/asm

$(shell mkdir -p $(uapi) $(kapi))

syscall := $(src)/syscall_64.tbl
syshdr := $(srctree)/scripts/syscallhdr.sh
systbl := $(srctree)/scripts/syscalltbl.sh

quiet_cmd_syshdr = SYSHDR  $@
      cmd_syshdr = $(CONFIG_SHELL) $(syshdr) --abis common,64 --emit-nr $< $@
quiet_cmd_systbl = SYSTBL  $@
      cmd_systbl = $(CONFIG_SHELL) $(systbl) --abis common,64 $< $@

$(uapi)/unistd_64.h: $(syscall) $(syshdr) FORCE
	$(call if_changed,syshdr)
$(kapi)/syscalls_64.h: $(syscall) $(systbl) FORCE
	$(call if_changed,systbl)

uapi-y := $(uapi)/unistd_64.h
kapi-y := $(kapi)/syscalls_64.h
targets += $(addprefix ../../../,$(uapi-y) $(kapi-y))

PHONY += all
all: $(uapi-y) $(kapi-y)
	@:
