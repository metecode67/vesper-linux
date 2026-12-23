/* SPDX-License-Identifier: GPL-2.0 */
/*
 * Four-level x86_64-format page tables.  Accessed and dirty bits are set by
 * the emulator's page walker exactly like hardware would.
 */
#ifndef _ASM_WASM_PGTABLE_H
#define _ASM_WASM_PGTABLE_H

#include <asm/page.h>
#include <asm-generic/pgtable-nop4d.h>

#define PGDIR_SHIFT	39
#define PGDIR_SIZE	(_AC(1, UL) << PGDIR_SHIFT)
#define PGDIR_MASK	(~(PGDIR_SIZE - 1))
#define PUD_SHIFT	30
#define PUD_SIZE	(_AC(1, UL) << PUD_SHIFT)
#define PUD_MASK	(~(PUD_SIZE - 1))
#define PMD_SHIFT	21
#define PMD_SIZE	(_AC(1, UL) << PMD_SHIFT)
#define PMD_MASK	(~(PMD_SIZE - 1))
#define PTRS_PER_PGD	512
#define PTRS_PER_PUD	512
#define PTRS_PER_PMD	512
#define PTRS_PER_PTE	512
#define USER_PTRS_PER_PGD	256

#define _PAGE_PRESENT	_AC(0x001, UL)
#define _PAGE_RW	_AC(0x002, UL)
#define _PAGE_USER	_AC(0x004, UL)
#define _PAGE_ACCESSED	_AC(0x020, UL)
#define _PAGE_DIRTY	_AC(0x040, UL)
#define _PAGE_PROTNONE	_AC(0x100, UL)	/* only valid if !PRESENT */
#define _PAGE_SPECIAL	_AC(0x200, UL)
#define _PAGE_NX	(_AC(1, UL) << 63)
#define _PAGE_SWP_EXCLUSIVE _AC(0x004, UL)
#define PTE_PFN_MASK	_AC(0x000ffffffffff000, UL)

#define _PAGE_TABLE	(_PAGE_PRESENT | _PAGE_RW | _PAGE_USER | _PAGE_ACCESSED | _PAGE_DIRTY)
#define _PAGE_CHG_MASK	(PTE_PFN_MASK | _PAGE_ACCESSED | _PAGE_DIRTY | _PAGE_SPECIAL)

#define __PGP(x)		__pgprot(_PAGE_ACCESSED | (x))
#define PAGE_NONE	__PGP(_PAGE_PROTNONE)
#define PAGE_READONLY	__PGP(_PAGE_PRESENT | _PAGE_USER | _PAGE_NX)
#define PAGE_READONLY_EXEC __PGP(_PAGE_PRESENT | _PAGE_USER)
#define PAGE_SHARED	__PGP(_PAGE_PRESENT | _PAGE_USER | _PAGE_RW | _PAGE_NX)
#define PAGE_SHARED_EXEC __PGP(_PAGE_PRESENT | _PAGE_USER | _PAGE_RW)
#define PAGE_COPY	PAGE_READONLY
#define PAGE_COPY_EXEC	PAGE_READONLY_EXEC
#define PAGE_KERNEL	__PGP(_PAGE_PRESENT | _PAGE_RW | _PAGE_DIRTY | _PAGE_NX)
#define PAGE_KERNEL_EXEC __PGP(_PAGE_PRESENT | _PAGE_RW | _PAGE_DIRTY)
#define PAGE_KERNEL_RO	__PGP(_PAGE_PRESENT | _PAGE_NX)

#ifndef __ASSEMBLER__
#include <linux/mm_types.h>
struct vm_area_struct;
struct vm_fault;

extern pgd_t swapper_pg_dir[PTRS_PER_PGD];
extern unsigned long empty_zero_page[PAGE_SIZE / sizeof(unsigned long)];
#define ZERO_PAGE(vaddr)	virt_to_page(empty_zero_page)
extern unsigned long wasm_mem_end;

/* There is no kernel page table, hence no vmalloc window (see mm/vmalloc.c) */
#define VMALLOC_START	_AC(0xffff800000000000, UL)
#define VMALLOC_END	_AC(0xffff900000000000, UL)
#define MODULES_VADDR	VMALLOC_START
#define MODULES_END	VMALLOC_END

#define pte_ERROR(e) pr_err("%s:%d: bad pte %016lx\n", __FILE__, __LINE__, pte_val(e))
#define pmd_ERROR(e) pr_err("%s:%d: bad pmd %016lx\n", __FILE__, __LINE__, pmd_val(e))
#define pud_ERROR(e) pr_err("%s:%d: bad pud %016lx\n", __FILE__, __LINE__, pud_val(e))
#define pgd_ERROR(e) pr_err("%s:%d: bad pgd %016lx\n", __FILE__, __LINE__, pgd_val(e))

#define __TBL_BAD(v)	(((v) & ~PTE_PFN_MASK & ~_PAGE_USER) != (_PAGE_TABLE & ~_PAGE_USER))
#define pmd_none(x)	(!pmd_val(x))
#define pmd_present(x)	(pmd_val(x) & _PAGE_PRESENT)
#define pmd_bad(x)	__TBL_BAD(pmd_val(x))
#define pmd_clear(p)	do { *(p) = __pmd(0); } while (0)
#define set_pmd(p, v)	(*(p) = (v))
#define pmd_pfn(x)	((pmd_val(x) & PTE_PFN_MASK) >> PAGE_SHIFT)
#define pmd_page(x)	pfn_to_page(pmd_pfn(x))
#define pmd_page_vaddr(x) ((unsigned long)__va(pmd_val(x) & PTE_PFN_MASK))
#define pmd_leaf(x)	0
#define pud_none(x)	(!pud_val(x))
#define pud_present(x)	(pud_val(x) & _PAGE_PRESENT)
#define pud_bad(x)	__TBL_BAD(pud_val(x))
#define pud_clear(p)	do { *(p) = __pud(0); } while (0)
#define set_pud(p, v)	(*(p) = (v))
#define pud_page(x)	pfn_to_page((pud_val(x) & PTE_PFN_MASK) >> PAGE_SHIFT)
#define pud_pgtable(x)	((pmd_t *)__va(pud_val(x) & PTE_PFN_MASK))
#define pud_leaf(x)	0

#define p4d_none(x)	(!p4d_val(x))
#define p4d_present(x)	(p4d_val(x) & _PAGE_PRESENT)
#define p4d_bad(x)	__TBL_BAD(p4d_val(x))
#define p4d_clear(p)	do { *(p) = __p4d(0); } while (0)
#define set_p4d(p, v)	(*(p) = (v))
#define p4d_page(x)	pfn_to_page((p4d_val(x) & PTE_PFN_MASK) >> PAGE_SHIFT)
#define p4d_pgtable(x)	((pud_t *)__va(p4d_val(x) & PTE_PFN_MASK))

#define pte_none(x)	(!pte_val(x))
#define pte_present(x)	(pte_val(x) & (_PAGE_PRESENT | _PAGE_PROTNONE))
#define pte_pfn(x)	((pte_val(x) & PTE_PFN_MASK) >> PAGE_SHIFT)
#define pte_page(x)	pfn_to_page(pte_pfn(x))
#define pte_clear(mm, a, p) do { *(p) = __pte(0); } while (0)
#define PFN_PTE_SHIFT	PAGE_SHIFT

static inline pte_t pfn_pte(unsigned long pfn, pgprot_t prot)
{ return __pte((pfn << PAGE_SHIFT) | pgprot_val(prot)); }
static inline pte_t pte_modify(pte_t pte, pgprot_t p)
{ return __pte((pte_val(pte) & _PAGE_CHG_MASK) | (pgprot_val(p) & ~_PAGE_CHG_MASK)); }

static inline int pte_write(pte_t p)	{ return !!(pte_val(p) & _PAGE_RW); }
static inline int pte_exec(pte_t p)	{ return !(pte_val(p) & _PAGE_NX); }
static inline int pte_dirty(pte_t p)	{ return !!(pte_val(p) & _PAGE_DIRTY); }
static inline int pte_young(pte_t p)	{ return !!(pte_val(p) & _PAGE_ACCESSED); }
static inline int pte_special(pte_t p)	{ return !!(pte_val(p) & _PAGE_SPECIAL); }
#define __PTE_OP(name, expr) static inline pte_t pte_##name(pte_t p) { return __pte(pte_val(p) expr); }
__PTE_OP(mkclean, & ~_PAGE_DIRTY)
__PTE_OP(mkdirty, | _PAGE_DIRTY)
__PTE_OP(mkold, & ~_PAGE_ACCESSED)
__PTE_OP(mkyoung, | _PAGE_ACCESSED)
__PTE_OP(wrprotect, & ~_PAGE_RW)
__PTE_OP(mkwrite_novma, | _PAGE_RW)
__PTE_OP(mkspecial, | _PAGE_SPECIAL)
#undef __PTE_OP

static inline void set_pte(pte_t *p, pte_t v) { *p = v; }

#define pgprot_noncached(p) (p)
#define pgprot_writecombine(p) (p)

/* the walker never caches non-present entries: nothing to do here */
#define update_mmu_cache(vma, address, ptep) do { } while (0)
#define update_mmu_cache_range(vmf, vma, address, ptep, nr) do { } while (0)

/*
 * Swap PTE:  bits 0,8 clear;  2: exclusive;  3-7: type;  12-62: offset
 */
#define __swp_type(x)		(((x).val >> 3) & 0x1f)
#define __swp_offset(x)		(((x).val & ~_PAGE_NX) >> 12)
#define __swp_entry(t, o)	((swp_entry_t) { (((unsigned long)(t) & 0x1f) << 3) | ((unsigned long)(o) << 12) })
#define __pte_to_swp_entry(p)	((swp_entry_t) { pte_val(p) & ~_PAGE_SWP_EXCLUSIVE })
#define __swp_entry_to_pte(x)	((pte_t) { (x).val })
static inline bool pte_swp_exclusive(pte_t p)	 { return pte_val(p) & _PAGE_SWP_EXCLUSIVE; }
static inline pte_t pte_swp_mkexclusive(pte_t p) { return __pte(pte_val(p) | _PAGE_SWP_EXCLUSIVE); }
static inline pte_t pte_swp_clear_exclusive(pte_t p) { return __pte(pte_val(p) & ~_PAGE_SWP_EXCLUSIVE); }

extern void paging_init(void);
#endif
#endif
