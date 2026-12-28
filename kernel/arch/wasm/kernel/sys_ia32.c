// SPDX-License-Identifier: GPL-2.0
/* 64-bit arguments in pairs of registers, stat64() and mmap() with a structure: as arch/x86 has them. */
#define CONFIG_IA32_EMULATION 1		/* only this file knows it */
#include <../arch/x86/kernel/sys_ia32.c>
