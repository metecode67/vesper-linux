/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _ASM_WASM_TLBFLUSH_H
#define _ASM_WASM_TLBFLUSH_H
#include <linux/mm_types.h>
void x86_tlb_flush_all(void);
void x86_tlb_flush_page(unsigned long va);
void x86_tlb_flush_user(unsigned long start, unsigned long end);
void x86_mm_forget(struct mm_struct *mm);	/* what is cached of one that is not loaded */
extern struct mm_struct *x86_loaded_mm;

static inline void flush_tlb_all(void) { x86_tlb_flush_all(); }
static inline void flush_tlb_mm(struct mm_struct *mm)
{
	if (mm == x86_loaded_mm)
		x86_tlb_flush_all();
	else
		x86_mm_forget(mm);
}
static inline void flush_tlb_page(struct vm_area_struct *vma, unsigned long addr)
{
	if (vma->vm_mm == x86_loaded_mm)
		x86_tlb_flush_page(addr);
	else
		x86_mm_forget(vma->vm_mm);
}
static inline void flush_tlb_range(struct vm_area_struct *vma, unsigned long start, unsigned long end)
{
	if (vma->vm_mm == x86_loaded_mm)
		x86_tlb_flush_user(start & PAGE_MASK, PAGE_ALIGN(end));
	else
		x86_mm_forget(vma->vm_mm);
}
static inline void flush_tlb_kernel_range(unsigned long start, unsigned long end) { }
#endif
