/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _ASM_WASM_PROCESSOR_H
#define _ASM_WASM_PROCESSOR_H
#ifndef __ASSEMBLER__
#include <linux/cache.h>
#include <asm/page.h>
#include <asm/ptrace.h>
#include <asm/processor-flags.h>
struct task_struct;

#define TASK_SIZE_MAX		((1UL << 47) - PAGE_SIZE)
#define IA32_PAGE_OFFSET	0xffffe000UL
#define TASK_SIZE		(test_thread_flag(TIF_ADDR32) ? IA32_PAGE_OFFSET : TASK_SIZE_MAX)
#define TASK_SIZE_OF(t)		(test_tsk_thread_flag(t, TIF_ADDR32) ? IA32_PAGE_OFFSET : TASK_SIZE_MAX)
#define TASK_UNMAPPED_BASE	PAGE_ALIGN(TASK_SIZE / 3)
#define STACK_TOP		TASK_SIZE
#define STACK_TOP_MAX		TASK_SIZE_MAX

/* FP/SSE state, kept in the same layout as struct x86_fpu in emu/x86cpu.h */
struct x86_fpu_state { u8 b[1024]; } __aligned(16);

struct thread_struct {
	unsigned long	sp;		/* shadow stack pointer while switched out */
	unsigned long	fs_base, gs_base;
	/* as in struct x86_cpu; current while another task runs, like the FP state */
	u16		sel[6];
	u32		tls_base[3], tls_used;
	unsigned long	cr2, error_code, trap_nr;
	int		(*kfn)(void *);
	void		*karg;
	u8		started;	/* has its own wasm stack already */
	u8		again;		/* in a loaded machine: on its first way to user mode, see state.c */
	u8		keep_stack;	/* something on the stack is linked from elsewhere */
	u8		v3;		/* CPUID tells of AVX, see x86_v3() */
	struct x86_fpu_state fpu;
};
#define INIT_THREAD { .started = 1, }

#define task_pt_regs(t) \
	((struct pt_regs *)((unsigned long)task_stack_page(t) + THREAD_SIZE) - 1)
#define KSTK_EIP(t)	(task_pt_regs(t)->ip)
#define KSTK_ESP(t)	(task_pt_regs(t)->sp)

void start_thread(struct pt_regs *regs, unsigned long ip, unsigned long sp);
void compat_start_thread(struct pt_regs *regs, u32 ip, u32 sp);
static inline unsigned long __get_wchan(struct task_struct *p) { return 0; }
void cpu_relax(void);
#define cpu_relax cpu_relax
#define ARCH_HAS_PREFETCH
#define ARCH_HAS_PREFETCHW
#define ARCH_HAS_SPINLOCK_PREFETCH
#define prefetch(x) ((void)(x))
#define prefetchw(x) ((void)(x))
#define spin_lock_prefetch(x) ((void)(x))
#endif
#endif
