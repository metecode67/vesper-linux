/* SPDX-License-Identifier: GPL-2.0 */
/* We run x86_64 ELF binaries. */
#ifndef _ASM_WASM_ELF_H
#define _ASM_WASM_ELF_H
#include <linux/thread_info.h>
#include <asm/ptrace.h>
#include <asm/user.h>
#include <asm/auxvec.h>

typedef unsigned long elf_greg_t;
#define ELF_NGREG (sizeof(struct user_regs_struct) / sizeof(elf_greg_t))
typedef elf_greg_t elf_gregset_t[ELF_NGREG];
typedef struct user_i387_struct elf_fpregset_t;

#define ELF_CLASS	ELFCLASS64
#define ELF_DATA	ELFDATA2LSB
#define ELF_ARCH	EM_X86_64
#define elf_check_arch(x) ((x)->e_machine == EM_X86_64)
#define ELF_EXEC_PAGESIZE	4096
#define ELF_ET_DYN_BASE		(TASK_SIZE / 3 * 2)
#define ELF_PLATFORM		"x86_64"
extern unsigned int x86_elf_hwcap;
#define ELF_HWCAP		(x86_elf_hwcap)
#define ELF_HWCAP2		2	/* rdfsbase and wrfsbase may be used */
#define ELF_PLAT_INIT(_r, load_addr) do { } while (0)
#define CORE_DUMP_USE_REGSET

#define STACK_RND_MASK		0x3fffff

struct linux_binprm;
static inline bool arch_syscall_is_vdso_sigreturn(struct pt_regs *regs) { return false; }
#define ARCH_HAS_SETUP_ADDITIONAL_PAGES 1
extern int arch_setup_additional_pages(struct linux_binprm *bprm, int uses_interp);
#define ARCH_DLINFO							\
do {									\
	if (current->mm->context.vdso)					\
		NEW_AUX_ENT(AT_SYSINFO_EHDR, current->mm->context.vdso); \
	NEW_AUX_ENT(AT_MINSIGSTKSZ, 1024 + 512);			\
} while (0)
#endif
