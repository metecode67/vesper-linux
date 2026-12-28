/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _ASM_WASM_THREAD_INFO_H
#define _ASM_WASM_THREAD_INFO_H

/* Only the shadow stack lives here: wasm locals are on the VM's own stack. */
#define THREAD_SIZE_ORDER	2
#define THREAD_SIZE		(PAGE_SIZE << THREAD_SIZE_ORDER)

#ifndef __ASSEMBLER__
#include <asm/types.h>
#include <asm/page.h>
#include <asm/wasm.h>
struct thread_info {
	unsigned long	flags;
	unsigned long	syscall_work;
	u32		status;
	u32		cpu;
	int		preempt_count;
};
#define INIT_THREAD_INFO(tsk)				\
{							\
	.flags		= 0,				\
	.preempt_count	= INIT_PREEMPT_COUNT,		\
}
#define current_stack_pointer	wasm_get_sp()
#endif

#define HAVE_TIF_RESTORE_SIGMASK
#include <asm-generic/thread_info_tif.h>
#define TIF_SINGLESTEP		16
#define _TIF_SINGLESTEP		BIT(TIF_SINGLESTEP)
#define TIF_ADDR32		17	/* a 32-bit program: addresses below 4 GiB */
/* thread_info.status */
#define TS_COMPAT		2	/* in a system call by int $0x80 */
#define in_ia32_syscall()	(current_thread_info()->status & TS_COMPAT)
#endif
