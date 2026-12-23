/* SPDX-License-Identifier: GPL-2.0 */
/*
 * WebAssembly code can never be interrupted, so "interrupts" are delivered
 * synchronously: whenever they get (re-)enabled, when idle, and between
 * slices of user mode.
 */
#ifndef _ASM_WASM_IRQFLAGS_H
#define _ASM_WASM_IRQFLAGS_H
#ifndef __ASSEMBLER__
extern unsigned long wasm_irq_enabled;
extern int wasm_poll_credit;
void wasm_poll(void);

#define ARCH_IRQ_DISABLED	0
#define ARCH_IRQ_ENABLED	1

static __always_inline unsigned long arch_local_save_flags(void)
{
	return wasm_irq_enabled;
}
#define arch_local_save_flags arch_local_save_flags

static __always_inline void arch_local_irq_restore(unsigned long flags)
{
	wasm_irq_enabled = flags;
	if (flags && __builtin_expect(--wasm_poll_credit < 0, 0))
		wasm_poll();
}
#define arch_local_irq_restore arch_local_irq_restore

static __always_inline unsigned long arch_local_irq_save(void)
{
	unsigned long f = wasm_irq_enabled;

	wasm_irq_enabled = 0;
	return f;
}
#define arch_local_irq_save arch_local_irq_save
static __always_inline void arch_local_irq_disable(void)
{
	wasm_irq_enabled = 0;
}
#define arch_local_irq_disable arch_local_irq_disable
static __always_inline void arch_local_irq_enable(void)
{
	arch_local_irq_restore(1);
}
#define arch_local_irq_enable arch_local_irq_enable
#include <asm-generic/irqflags.h>
#endif
#endif
