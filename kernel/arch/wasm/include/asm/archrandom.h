/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _ASM_WASM_ARCHRANDOM_H
#define _ASM_WASM_ARCHRANDOM_H
#include <asm/wasm.h>
static inline size_t __must_check arch_get_random_longs(unsigned long *v, size_t n) { return 0; }
static inline size_t __must_check arch_get_random_seed_longs(unsigned long *v, size_t n)
{
	unsigned long tmp[8];

	n = n < 8 ? n : 8;
	host_random(A32(tmp), n * sizeof(long));
	__builtin_memcpy(v, tmp, n * sizeof(long));
	return n;
}
#endif
