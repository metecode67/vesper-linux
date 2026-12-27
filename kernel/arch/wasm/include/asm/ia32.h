/* SPDX-License-Identifier: GPL-2.0 */
/*
 * 32-bit Linux programs: what kernel/ia32.c has for the rest of the port, and
 * the structures of i386 that signals, stat64() and ptrace() need.
 */
#ifndef _ASM_WASM_IA32_H
#define _ASM_WASM_IA32_H
#include <linux/compat.h>
#include <uapi/asm/sigcontext.h>

struct ksignal;
struct user_desc;
struct user_regset_view;

void x86_int80(struct pt_regs *regs);
long x86_set_thread_area(struct task_struct *p, int n, struct user_desc __user *u, bool find);
int ia32_setup_frame(struct ksignal *ksig, struct pt_regs *regs, sigset_t *set);
extern const struct user_regset_view ia32_regset_view;

struct ucontext_ia32 {
	unsigned int		uc_flags;
	unsigned int		uc_link;
	compat_stack_t		uc_stack;
	struct sigcontext_32	uc_mcontext;
	compat_sigset_t		uc_sigmask;
};

/* as glibc 2.2 has it */
struct stat64 {
	unsigned long long	st_dev;
	unsigned char		__pad0[4];
	unsigned int		__st_ino;
	unsigned int		st_mode;
	unsigned int		st_nlink;
	unsigned int		st_uid;
	unsigned int		st_gid;
	unsigned long long	st_rdev;
	unsigned char		__pad3[4];
	long long		st_size;
	unsigned int		st_blksize;
	long long		st_blocks;
	unsigned int		st_atime;
	unsigned int		st_atime_nsec;
	unsigned int		st_mtime;
	unsigned int		st_mtime_nsec;
	unsigned int		st_ctime;
	unsigned int		st_ctime_nsec;
	unsigned long long	st_ino;
} __packed;
#endif
