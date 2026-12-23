/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _ASM_WASM_ENTRY_COMMON_H
#define _ASM_WASM_ENTRY_COMMON_H
#include <linux/sched.h>
#include <linux/sched/task_stack.h>
#include <asm/wasm.h>
static __always_inline bool on_thread_stack(void)
{
	return (wasm_get_sp() & ~(THREAD_SIZE - 1)) == (unsigned long)task_stack_page(current);
}
#endif
