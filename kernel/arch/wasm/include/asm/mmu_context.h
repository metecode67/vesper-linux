/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _ASM_WASM_MMU_CONTEXT_H
#define _ASM_WASM_MMU_CONTEXT_H
#include <linux/mm_types.h>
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
/* the last thing that fork() does before it flushes the parent's TLB */
void x86_mm_forked(struct mm_struct *mm);
static inline int arch_dup_mmap(struct mm_struct *oldmm, struct mm_struct *mm)
{
	x86_mm_forked(oldmm);
	return 0;
}
static inline void arch_exit_mmap(struct mm_struct *mm) { }
static inline bool arch_vma_access_permitted(struct vm_area_struct *vma, bool write, bool execute, bool foreign)
{
	return true;
}
#include <asm-generic/mmu_context.h>
#endif
