/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _ASM_WASM_PREEMPT_H
#define _ASM_WASM_PREEMPT_H

#include <asm/irqflags.h>

/*
 * Interrupts are only looked for when something enables them.  A loop that
 * calls nothing but cond_resched() until somebody else is done (such as
 * shrink_dcache_parent(), when two programs end at once) would never see the
 * tick that wants another task to run, and go on for ever.  So look here, too.
 */
#define should_resched generic_should_resched
#include <asm-generic/preempt.h>
#undef should_resched

static __always_inline bool should_resched(int preempt_offset)
{
	if (preempt_count() != preempt_offset)
		return false;
	if (wasm_irq_enabled && __builtin_expect(--wasm_poll_credit < 0, 0))
		wasm_poll();
	return tif_need_resched();
}

#endif
