/* SPDX-License-Identifier: GPL-2.0 */
/*
 * Translated x86 code behaves like a non-coherent instruction cache that is
 * indexed by physical page.
 */
#ifndef _ASM_WASM_CACHEFLUSH_H
#define _ASM_WASM_CACHEFLUSH_H
#include <linux/mm.h>
#define ARCH_IMPLEMENTS_FLUSH_DCACHE_PAGE 1
extern unsigned int *x86_code_map;
void x86_invalidate_pages(unsigned long pfn, unsigned long nr);
static inline void x86_code_dirty(unsigned long pfn)
{
	if (unlikely(x86_code_map[pfn]))
		x86_invalidate_pages(pfn, 1);
}
static inline void flush_dcache_folio(struct folio *folio)
{
	unsigned long i, pfn = folio_pfn(folio);

	for (i = 0; i < folio_nr_pages(folio); i++)
		x86_code_dirty(pfn + i);
}
#define flush_dcache_folio flush_dcache_folio
static inline void flush_dcache_page(struct page *page) { x86_code_dirty(page_to_pfn(page)); }
#define flush_icache_user_page(vma, page, addr, len) flush_dcache_page(page)
#include <asm-generic/cacheflush.h>
#endif
