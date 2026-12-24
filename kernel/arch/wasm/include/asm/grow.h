/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _ASM_WASM_GROW_H
#define _ASM_WASM_GROW_H
/* memory that is there, but not given to the allocator yet: arch/wasm/mm/grow.c */
extern unsigned long wasm_held_pfn, wasm_held_end;
void wasm_hold_memory(unsigned long end);
#define arch_held_pages() (wasm_held_end - wasm_held_pfn)
#endif
