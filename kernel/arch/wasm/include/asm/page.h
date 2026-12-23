/* SPDX-License-Identifier: GPL-2.0 */
/*
 * Kernel virtual == physical == offset into linear memory.  Only user mode
 * goes through page tables, and those are walked by the x86 emulator.
 */
#ifndef _ASM_WASM_PAGE_H
#define _ASM_WASM_PAGE_H
#include <linux/const.h>
#include <vdso/page.h>

#define PAGE_OFFSET	_AC(0, UL)
#define PHYS_OFFSET	_AC(0, UL)

#ifndef __ASSEMBLER__
#include <linux/types.h>
#include <linux/pfn.h>
struct page;

typedef struct { unsigned long pte; } pte_t;
typedef struct { unsigned long pmd; } pmd_t;
typedef struct { unsigned long pud; } pud_t;
typedef struct { unsigned long pgd; } pgd_t;
typedef struct { unsigned long pgprot; } pgprot_t;
typedef struct page *pgtable_t;

#define pte_val(x)	((x).pte)
#define pmd_val(x)	((x).pmd)
#define pud_val(x)	((x).pud)
#define pgd_val(x)	((x).pgd)
#define pgprot_val(x)	((x).pgprot)
#define __pte(x)	((pte_t) { (x) })
#define __pmd(x)	((pmd_t) { (x) })
#define __pud(x)	((pud_t) { (x) })
#define __pgd(x)	((pgd_t) { (x) })
#define __pgprot(x)	((pgprot_t) { (x) })

#define clear_page(page)	__builtin_memset((void *)(page), 0, PAGE_SIZE)
#define copy_page(to, from)	__builtin_memcpy((void *)(to), (void *)(from), PAGE_SIZE)
#define clear_user_page(page, vaddr, pg)	clear_page(page)
#define copy_user_page(to, from, vaddr, pg)	copy_page(to, from)

#define __pa(x)			((unsigned long)(x))
#define __va(x)			((void *)((unsigned long)(x)))
#define __pa_symbol(x)		__pa(x)
#define virt_to_pfn(kaddr)	(__pa(kaddr) >> PAGE_SHIFT)
#define pfn_to_virt(pfn)	__va((unsigned long)(pfn) << PAGE_SHIFT)
#define virt_to_page(addr)	pfn_to_page(virt_to_pfn(addr))
#define page_to_virt(page)	pfn_to_virt(page_to_pfn(page))
#define virt_addr_valid(kaddr)	pfn_valid(virt_to_pfn(kaddr))

/* drop translated code when its page goes back to the allocator */
#define HAVE_ARCH_FREE_PAGE
extern unsigned int *x86_code_map;
extern unsigned long x86_code_pages;
void x86_invalidate_pages(unsigned long pfn, unsigned long nr);
void arch_free_page(struct page *page, int order);

#include <asm-generic/memory_model.h>
#include <asm-generic/getorder.h>
#endif
#endif
