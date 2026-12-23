/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _ASM_WASM_CURRENT_H
#define _ASM_WASM_CURRENT_H
#ifndef __ASSEMBLER__
#include <linux/compiler.h>
struct task_struct;
extern struct task_struct *__current_task;
static __always_inline struct task_struct *get_current(void) { return __current_task; }
#define current get_current()
#endif
#endif
