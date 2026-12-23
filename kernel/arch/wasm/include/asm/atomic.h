/* SPDX-License-Identifier: GPL-2.0 */
/*
 * Uniprocessor without asynchronous interrupts: plain read-modify-write
 * sequences are already atomic with respect to everything that can observe
 * them.
 */
#ifndef _ASM_WASM_ATOMIC_H
#define _ASM_WASM_ATOMIC_H
#include <linux/types.h>
#include <asm/cmpxchg.h>
#include <asm/barrier.h>
#include <asm/rwonce.h>

#define arch_atomic_read(v)		__READ_ONCE((v)->counter)
#define arch_atomic_set(v, i)		__WRITE_ONCE((v)->counter, (i))
#define ATOMIC64_INIT(i)		{ (i) }
#define arch_atomic64_read(v)		__READ_ONCE((v)->counter)
#define arch_atomic64_set(v, i)		__WRITE_ONCE((v)->counter, (i))

#define __WOP(pfx, T, op, c_op)						\
static __always_inline void arch_##pfx##_##op(T i, pfx##_t *v)		\
{ __WRITE_ONCE(v->counter, __READ_ONCE(v->counter) c_op i); }		\
static __always_inline T arch_##pfx##_fetch_##op(T i, pfx##_t *v)	\
{ T o = __READ_ONCE(v->counter); __WRITE_ONCE(v->counter, o c_op i); return o; }
#define __WOPR(pfx, T, op, c_op) __WOP(pfx, T, op, c_op)		\
static __always_inline T arch_##pfx##_##op##_return(T i, pfx##_t *v)	\
{ T n = __READ_ONCE(v->counter) c_op i; __WRITE_ONCE(v->counter, n); return n; }

__WOPR(atomic, int, add, +)
__WOPR(atomic, int, sub, -)
__WOP(atomic, int, and, &)
__WOP(atomic, int, or, |)
__WOP(atomic, int, xor, ^)
__WOP(atomic, int, andnot, & ~)
__WOPR(atomic64, s64, add, +)
__WOPR(atomic64, s64, sub, -)
__WOP(atomic64, s64, and, &)
__WOP(atomic64, s64, or, |)
__WOP(atomic64, s64, xor, ^)
__WOP(atomic64, s64, andnot, & ~)
#undef __WOP
#undef __WOPR
#define arch_atomic_add_return		arch_atomic_add_return
#define arch_atomic_sub_return		arch_atomic_sub_return
#define arch_atomic_fetch_add		arch_atomic_fetch_add
#define arch_atomic_fetch_sub		arch_atomic_fetch_sub
#define arch_atomic_fetch_and		arch_atomic_fetch_and
#define arch_atomic_fetch_or		arch_atomic_fetch_or
#define arch_atomic_fetch_xor		arch_atomic_fetch_xor
#define arch_atomic_andnot		arch_atomic_andnot
#define arch_atomic_fetch_andnot	arch_atomic_fetch_andnot
#define arch_atomic64_add_return	arch_atomic64_add_return
#define arch_atomic64_sub_return	arch_atomic64_sub_return
#define arch_atomic64_fetch_add		arch_atomic64_fetch_add
#define arch_atomic64_fetch_sub		arch_atomic64_fetch_sub
#define arch_atomic64_fetch_and		arch_atomic64_fetch_and
#define arch_atomic64_fetch_or		arch_atomic64_fetch_or
#define arch_atomic64_fetch_xor		arch_atomic64_fetch_xor
#define arch_atomic64_andnot		arch_atomic64_andnot
#define arch_atomic64_fetch_andnot	arch_atomic64_fetch_andnot
#endif
