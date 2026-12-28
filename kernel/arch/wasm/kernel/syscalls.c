// SPDX-License-Identifier: GPL-2.0
/* System call table (x86_64 numbering) and the few x86-only calls. */
#include <linux/syscalls.h>
#include <linux/linkage.h>
#include <linux/mm.h>
#include <linux/mman.h>
#include <linux/prctl.h>
#include <linux/sched.h>
#include <asm/prctl.h>
#include <asm/syscall.h>
#include "../emu/x86cpu.h"

SYSCALL_DEFINE6(mmap, unsigned long, addr, unsigned long, len, unsigned long, prot,
		unsigned long, flags, unsigned long, fd, unsigned long, off)
{
	if (off & ~PAGE_MASK)
		return -EINVAL;
	if ((flags & (MAP_32BIT | MAP_FIXED | MAP_FIXED_NOREPLACE)) == MAP_32BIT) {
		struct vm_unmapped_area_info info = {
			.length = PAGE_ALIGN(len), .low_limit = 0x40000000, .high_limit = 0x80000000,
		};

		mmap_read_lock(current->mm);
		addr = vm_unmapped_area(&info);
		mmap_read_unlock(current->mm);
		if (IS_ERR_VALUE(addr))
			return addr;
	}
	return ksys_mmap_pgoff(addr, len, prot, flags, fd, off >> PAGE_SHIFT);
}

SYSCALL_DEFINE2(arch_prctl, int, option, unsigned long, arg2)
{
	switch (option) {
	case ARCH_SET_FS:
		if (arg2 >= TASK_SIZE_MAX)
			return -EPERM;
		current->thread.fs_base = arg2;
		x86_clear_sel(SEG_FS);
		return 0;
	case ARCH_SET_GS:
		if (arg2 >= TASK_SIZE_MAX)
			return -EPERM;
		current->thread.gs_base = arg2;
		x86_clear_sel(SEG_GS);
		return 0;
	case ARCH_GET_FS:
		return put_user(current->thread.fs_base, (unsigned long __user *)arg2);
	case ARCH_GET_GS:
		return put_user(current->thread.gs_base, (unsigned long __user *)arg2);
	case ARCH_GET_CPUID:
		return 1;
	case ARCH_SET_V3:
		current->thread.v3 = !!arg2;
		return 0;
	}
	return -EINVAL;
}

SYSCALL_DEFINE0(ni_syscall)
{
	return -ENOSYS;
}

/* x86 hardware we do not have */
#undef COND_SYSCALL
#define COND_SYSCALL(name)						\
	long __x64_sys_##name(const struct pt_regs *__unused);		\
	long __x64_sys_##name(const struct pt_regs *__unused) { return -ENOSYS; }
COND_SYSCALL(iopl);
COND_SYSCALL(ioperm);
COND_SYSCALL(modify_ldt);
COND_SYSCALL(map_shadow_stack);
COND_SYSCALL(uretprobe);
COND_SYSCALL(uprobe);

#define __SYSCALL_NORETURN __SYSCALL
#define __SYSCALL(nr, sym) extern long __x64_##sym(const struct pt_regs *);
#include <asm/syscalls_64.h>
#undef __SYSCALL
#define __SYSCALL(nr, sym) __x64_##sym,
/*
 * No syscall user dispatch.  Only Wine asks for it, and with musl it gets the
 * range of code that may always make system calls out of a field of struct
 * sigaction that musl does not fill in: the return from any signal handler
 * then kills the program.  Without this feature it does fine.
 */
static long wasm_prctl(const struct pt_regs *regs)
{
	return (int)regs->di == PR_SET_SYSCALL_USER_DISPATCH ? -EINVAL : __x64_sys_prctl(regs);
}

const sys_call_ptr_t sys_call_table[] = {
#include <asm/syscalls_64.h>
	[__NR_prctl] = wasm_prctl,
};
