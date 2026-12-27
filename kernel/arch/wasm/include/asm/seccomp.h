/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _ASM_WASM_SECCOMP_H
#define _ASM_WASM_SECCOMP_H
#include <asm/unistd.h>
#define SECCOMP_ARCH_NATIVE		AUDIT_ARCH_X86_64
#define SECCOMP_ARCH_NATIVE_NR		NR_syscalls
#define SECCOMP_ARCH_NATIVE_NAME	"x86_64"
#define SECCOMP_ARCH_COMPAT		AUDIT_ARCH_I386
#define SECCOMP_ARCH_COMPAT_NR		IA32_NR_syscalls
#define SECCOMP_ARCH_COMPAT_NAME	"ia32"
#define __NR_seccomp_read_32		__NR_ia32_read
#define __NR_seccomp_write_32		__NR_ia32_write
#define __NR_seccomp_exit_32		__NR_ia32_exit
#define __NR_seccomp_sigreturn_32	__NR_ia32_sigreturn
#include <asm-generic/seccomp.h>
#endif
