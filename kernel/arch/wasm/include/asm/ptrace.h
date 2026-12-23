/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _ASM_WASM_PTRACE_H
#define _ASM_WASM_PTRACE_H
#include <uapi/asm/ptrace.h>
#ifndef __ASSEMBLER__
#include <linux/thread_info.h>

/* First 18 words mirror struct x86_cpu so that entry/exit is one block copy. */
struct pt_regs {
	unsigned long ax, cx, dx, bx, sp, bp, si, di;
	unsigned long r8, r9, r10, r11, r12, r13, r14, r15;
	unsigned long ip;
	unsigned long flags;
	unsigned long orig_ax;
	unsigned long cs, ss;
	unsigned long pad;
};
#define __USER_CS	0x33
#define __USER32_CS	0x23		/* 32-bit code within a 64-bit process, as Wine has it */
#define __USER_DS	0x2b

#define user_mode(regs)			(((regs)->cs & 3) == 3)
#define instruction_pointer(regs)	((regs)->ip)
#define instruction_pointer_set(regs, v) ((regs)->ip = (v))
#define profile_pc(regs)		instruction_pointer(regs)
#define user_stack_pointer(regs)	((regs)->sp)
#define kernel_stack_pointer(regs)	((regs)->sp)
#define frame_pointer(regs)		((regs)->bp)
#define regs_return_value(regs)		((regs)->ax)
static inline void regs_set_return_value(struct pt_regs *regs, unsigned long rc) { regs->ax = rc; }
#define regs_irqs_disabled(regs)	(!((regs)->flags & (1UL << 9)))
#define current_pt_regs()		task_pt_regs(current)
#define arch_has_single_step()		(1)
#endif
#endif
