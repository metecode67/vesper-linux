/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _ASM_WASM_MMU_CONTEXT_H
#define _ASM_WASM_MMU_CONTEXT_H
#include <linux/mm_types.h>
#include <asm-generic/mm_hooks.h>
void switch_mm(struct mm_struct *prev, struct mm_struct *next, struct task_struct *tsk);
#define activate_mm(prev, next)	switch_mm((prev), (next), NULL)
static inline int init_new_context(struct task_struct *tsk, struct mm_struct *mm)
{
	mm->context.slot = 0;		/* may be a copy of the parent's */
	return 0;
}
#define init_new_context init_new_context
void x86_mm_forget(struct mm_struct *mm);
#define destroy_context(mm) x86_mm_forget(mm)
#include <asm-generic/mmu_context.h>
#endif
