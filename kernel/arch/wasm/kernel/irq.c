// SPDX-License-Identifier: GPL-2.0
/*
 * Interrupt lines are bits in wasm_irq_pending.  The host sets them from its
 * event loop, i.e. only while every wasm stack is suspended; the timer is
 * derived from the clock whenever we poll.
 */
#include <linux/interrupt.h>
#include <linux/irq.h>
#include <linux/irqchip.h>
#include <linux/hardirq.h>
#include <linux/cpu.h>
#include <linux/sched.h>
#include <linux/sched/task_stack.h>
#include <asm/irq_regs.h>
#include <asm/wasm.h>

unsigned long wasm_irq_enabled;
unsigned int wasm_irq_pending;
int wasm_poll_credit;
static bool polling;
static unsigned int irq_masked;

#define POLL_INTERVAL 256

extern bool wasm_timer_expired(void);

u32 WASM_EXPORT(wasm_irq_pending_ptr)(void);
u32 WASM_EXPORT(wasm_irq_pending_ptr)(void) { return A32(&wasm_irq_pending); }

void wasm_do_pending_irqs(void)
{
	struct pt_regs *old;
	unsigned int p;

	if (wasm_timer_expired())
		wasm_irq_pending |= 1u << WIRQ_TIMER;
	p = wasm_irq_pending & ~irq_masked;
	if (!p)
		return;
	old = set_irq_regs(task_pt_regs(current));
	irq_enter();
	while ((p = wasm_irq_pending & ~irq_masked)) {
		unsigned int n = __ffs(p);

		wasm_irq_pending &= ~(1u << n);
		generic_handle_irq(n);
	}
	irq_exit();
	set_irq_regs(old);
}

/* Interrupts have just been enabled and the poll credit is used up. */
void wasm_poll(void)
{
	wasm_poll_credit = POLL_INTERVAL;
	if (polling)
		return;
	polling = true;
	wasm_irq_enabled = 0;
	wasm_do_pending_irqs();
	wasm_irq_enabled = 1;
	polling = false;
}

void cpu_relax(void)
{
	barrier();
	if (wasm_irq_enabled)
		wasm_poll();
}

void arch_cpu_idle(void)
{
	extern void wasm_idle_wait(void);

	if (!(wasm_irq_pending & ~irq_masked))
		wasm_idle_wait();
	wasm_poll_credit = 0;		/* deliver on the coming local_irq_enable() */
}

static void wirq_mask(struct irq_data *d) { irq_masked |= 1u << d->irq; }
static void wirq_unmask(struct irq_data *d) { irq_masked &= ~(1u << d->irq); wasm_poll_credit = 0; }
static struct irq_chip wirq_chip = {
	.name = "wasm", .irq_mask = wirq_mask, .irq_unmask = wirq_unmask, .irq_ack = wirq_mask,
	.irq_disable = wirq_mask, .irq_enable = wirq_unmask,
};

void __init init_IRQ(void)
{
	int i;

	for (i = 1; i < WIRQ_NR; i++) {
		irq_set_chip_and_handler(i, &wirq_chip, handle_simple_irq);
		irq_clear_status_flags(i, IRQ_NOREQUEST);
	}
}
