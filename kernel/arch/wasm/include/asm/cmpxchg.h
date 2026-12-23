/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _ASM_WASM_CMPXCHG_H
#define _ASM_WASM_CMPXCHG_H
#include <linux/types.h>
#include <asm/rwonce.h>

#define arch_xchg(ptr, x)						\
({									\
	__typeof__(ptr) __xp = (ptr);					\
	__typeof__(*(ptr)) __xo = READ_ONCE(*__xp);			\
	WRITE_ONCE(*__xp, (__typeof__(*(ptr)))(x));			\
	__xo;								\
})

#define arch_cmpxchg(ptr, o, n)						\
({									\
	__typeof__(ptr) __cp = (ptr);					\
	__typeof__(*(ptr)) __co = (__typeof__(*(ptr)))(o);		\
	__typeof__(*(ptr)) __cn = (__typeof__(*(ptr)))(n);		\
	__typeof__(*(ptr)) __cv = READ_ONCE(*__cp);			\
	if (__cv == __co)						\
		WRITE_ONCE(*__cp, __cn);				\
	__cv;								\
})
#define arch_cmpxchg64(ptr, o, n)	arch_cmpxchg(ptr, o, n)
#define arch_cmpxchg_local(ptr, o, n)	arch_cmpxchg(ptr, o, n)
#define arch_cmpxchg64_local(ptr, o, n)	arch_cmpxchg(ptr, o, n)
#endif
