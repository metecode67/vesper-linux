/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _ASM_WASM_SIGNAL_H
#define _ASM_WASM_SIGNAL_H
#ifndef __ASSEMBLER__
#include <linux/linkage.h>
#include <linux/types.h>
#define _NSIG		64
#define _NSIG_BPW	64
#define _NSIG_WORDS	(_NSIG / _NSIG_BPW)
typedef unsigned long old_sigset_t;
typedef struct { unsigned long sig[_NSIG_WORDS]; } sigset_t;
#endif
#include <uapi/asm/signal.h>
#ifndef __ASSEMBLER__
#define __ARCH_HAS_SA_RESTORER
#include <uapi/asm/sigcontext.h>
#define SA_IA32_ABI	0x02000000u	/* the handler is 32-bit code */
#endif
#endif
