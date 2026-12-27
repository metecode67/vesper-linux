/* SPDX-License-Identifier: GPL-2.0 */
/*
 * Same idea as x86_64's: every entry in the syscall table has the type
 * long (*)(const struct pt_regs *).  Here it is a hard requirement, because
 * a wasm call_indirect with a mismatched signature traps.
 */
#ifndef _ASM_WASM_SYSCALL_WRAPPER_H
#define _ASM_WASM_SYSCALL_WRAPPER_H
#include <asm/ptrace.h>

extern long __x64_sys_ni_syscall(const struct pt_regs *regs);

#define SC_X86_64_REGS_TO_ARGS(x, ...)					\
	__MAP(x, __SC_ARGS						\
		,, regs->di,, regs->si,, regs->dx			\
		,, regs->r10,, regs->r8,, regs->r9)

#define __SYSCALL_DEFINEx(x, name, ...)					\
	static long __se_sys##name(__MAP(x, __SC_LONG, __VA_ARGS__));	\
	static inline long __do_sys##name(__MAP(x, __SC_DECL, __VA_ARGS__)); \
	long __x64_sys##name(const struct pt_regs *regs);		\
	long __x64_sys##name(const struct pt_regs *regs)		\
	{								\
		return __se_sys##name(SC_X86_64_REGS_TO_ARGS(x, __VA_ARGS__)); \
	}								\
	static long __se_sys##name(__MAP(x, __SC_LONG, __VA_ARGS__))	\
	{								\
		long ret = __do_sys##name(__MAP(x, __SC_CAST, __VA_ARGS__)); \
		__MAP(x, __SC_TEST, __VA_ARGS__);			\
		__PROTECT(x, ret, __MAP(x, __SC_ARGS, __VA_ARGS__));	\
		return ret;						\
	}								\
	static inline long __do_sys##name(__MAP(x, __SC_DECL, __VA_ARGS__))

#define SYSCALL_DEFINE0(sname)						\
	SYSCALL_METADATA(_##sname, 0);					\
	long __x64_sys_##sname(const struct pt_regs *__unused);		\
	long __x64_sys_##sname(const struct pt_regs *__unused)

#define COND_SYSCALL(name)						\
	__weak long __x64_sys_##name(const struct pt_regs *__unused);	\
	__weak long __x64_sys_##name(const struct pt_regs *__unused)	\
	{								\
		return sys_ni_syscall();				\
	}

/*
 * The system calls of 32-bit programs that need other code.  x86_int80() has
 * put the arguments where x86_64 has them.
 */
#define COMPAT_SYSCALL_DEFINEx(x, name, ...)				\
	static long __se_compat_sys##name(__MAP(x, __SC_LONG, __VA_ARGS__)); \
	static inline long __do_compat_sys##name(__MAP(x, __SC_DECL, __VA_ARGS__)); \
	long __x64_compat_sys##name(const struct pt_regs *regs);	\
	long __x64_compat_sys##name(const struct pt_regs *regs)		\
	{								\
		return __se_compat_sys##name(SC_X86_64_REGS_TO_ARGS(x, __VA_ARGS__)); \
	}								\
	static long __se_compat_sys##name(__MAP(x, __SC_LONG, __VA_ARGS__)) \
	{								\
		return __do_compat_sys##name(__MAP(x, __SC_DELOUSE, __VA_ARGS__)); \
	}								\
	static inline long __do_compat_sys##name(__MAP(x, __SC_DECL, __VA_ARGS__))

#define COMPAT_SYSCALL_DEFINE0(name)					\
	long __x64_compat_sys_##name(const struct pt_regs *__unused);	\
	long __x64_compat_sys_##name(const struct pt_regs *__unused)

#define COND_SYSCALL_COMPAT(name)					\
	__weak long __x64_compat_sys_##name(const struct pt_regs *__unused); \
	__weak long __x64_compat_sys_##name(const struct pt_regs *__unused) \
	{								\
		return sys_ni_syscall();				\
	}
#endif
