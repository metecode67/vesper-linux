// SPDX-License-Identifier: GPL-2.0
#include <linux/init.h>
#include <linux/mm.h>
#include <linux/memblock.h>
#include <linux/swap.h>
#include <linux/sched/mm.h>
#include <asm/pgtable.h>
#include <asm/tlbflush.h>
#include <asm/mmu_context.h>
#include <asm/sections.h>
#include "../emu/x86cpu.h"

pgd_t swapper_pg_dir[PTRS_PER_PGD] __aligned(PAGE_SIZE) __section(".bss..page_aligned");
unsigned long empty_zero_page[PAGE_SIZE / sizeof(unsigned long)] __aligned(PAGE_SIZE) __section(".bss..page_aligned");
struct mm_struct *x86_loaded_mm = &init_mm;
u32 *x86_code_map;

static const pgprot_t protection_map[16] = {
	[VM_NONE]					= PAGE_NONE,
	[VM_READ]					= PAGE_READONLY,
	[VM_WRITE]					= PAGE_COPY,
	[VM_WRITE | VM_READ]				= PAGE_COPY,
	[VM_EXEC]					= PAGE_READONLY_EXEC,
	[VM_EXEC | VM_READ]				= PAGE_READONLY_EXEC,
	[VM_EXEC | VM_WRITE]				= PAGE_COPY_EXEC,
	[VM_EXEC | VM_WRITE | VM_READ]			= PAGE_COPY_EXEC,
	[VM_SHARED]					= PAGE_NONE,
	[VM_SHARED | VM_READ]				= PAGE_READONLY,
	[VM_SHARED | VM_WRITE]				= PAGE_SHARED,
	[VM_SHARED | VM_WRITE | VM_READ]		= PAGE_SHARED,
	[VM_SHARED | VM_EXEC]				= PAGE_READONLY_EXEC,
	[VM_SHARED | VM_EXEC | VM_READ]			= PAGE_READONLY_EXEC,
	[VM_SHARED | VM_EXEC | VM_WRITE]		= PAGE_SHARED_EXEC,
	[VM_SHARED | VM_EXEC | VM_WRITE | VM_READ]	= PAGE_SHARED_EXEC,
};
DECLARE_VM_GET_PAGE_PROT

void __init paging_init(void)
{
	unsigned long max_zone_pfn[MAX_NR_ZONES] = { 0 };

	x86_code_map = memblock_alloc_or_panic(max_pfn * sizeof(u32), PAGE_SIZE);
	max_zone_pfn[ZONE_NORMAL] = max_low_pfn;
	free_area_init(max_zone_pfn);
}

void __init mem_init(void)
{
	extern unsigned long x86_max_code_pages;

	if (!x86_max_code_pages)
		x86_max_code_pages = clamp(max_low_pfn / 14, 4000UL, 40000UL);
	x86_init();
}

void switch_mm(struct mm_struct *prev, struct mm_struct *next, struct task_struct *tsk)
{
	if (next == x86_loaded_mm)
		return;
	x86_loaded_mm = next;
	x86_ctx_switch(&x86, next, &next->context.slot);
}

void x86_mm_forget(struct mm_struct *mm) { x86_ctx_forget(&x86, mm, mm->context.slot); }

/* fork() has only taken the right to write away, and keeps mm locked until flush_tlb_mm() */
static struct mm_struct *forking;
void x86_mm_forked(struct mm_struct *mm) { forking = mm; }
void x86_tlb_flush_all(void)
{
	if (forking && forking == x86_loaded_mm)
		x86_tlb_clear_w(&x86);
	else
		x86_tlb_clear(&x86);
	forking = NULL;
}

void x86_tlb_flush_user(unsigned long start, unsigned long end) { x86_tlb_flush_range(&x86, start, end); }

void x86_tlb_flush_page(unsigned long va)
{
	unsigned long i = (va >> PAGE_SHIFT) & (TLB_SIZE - 1);

	va &= PAGE_MASK;
	if (x86.tlb_r[i].tag == va)
		x86_tlb_drop(&x86, &x86.tlb_r[i]);
	if (x86.tlb_w[i].tag == va)
		x86_tlb_drop(&x86, &x86.tlb_w[i]);
	x86_code_unmap(&x86, va);
}

void x86_invalidate_pages(unsigned long pfn, unsigned long nr)
{
	for (; nr--; pfn++)
		if (x86_code_map[pfn])
			x86_code_flush_page(pfn);
}

void arch_free_page(struct page *page, int order)
{
	unsigned long pfn = page_to_pfn(page);

	if (x86_code_pages)
		x86_invalidate_pages(pfn, 1UL << order);
}
