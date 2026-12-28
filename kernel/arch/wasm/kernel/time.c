// SPDX-License-Identifier: GPL-2.0
/* Clocksource and one-shot clock event on top of performance.now(). */
#include <linux/clockchips.h>
#include <linux/clocksource.h>
#include <linux/delay.h>
#include <linux/interrupt.h>
#include <linux/sched_clock.h>
#include <linux/timekeeping.h>
#include <linux/random.h>
#include <asm/wasm.h>

static double next_event = 1e300;
static double last_yield;
/* Give the host's event loop a turn at least this often. */
#define YIELD_MS 8.0
#define YIELD_DISK_MS 2.0

static u64 now_ns(void) { return (u64)(host_now_ms() * 1e6); }

bool wasm_timer_expired(void);
bool wasm_timer_expired(void) { return host_now_ms() >= next_event; }

/* Sleep in the host until the next timer event or any interrupt. */
void wasm_idle_wait(void);
void wasm_idle_wait(void)
{
	double now = host_now_ms();

	if (now < next_event) {
		host_idle(next_event - now);
		now = host_now_ms();
	}
	last_yield = now;
}

/* What the browser fetched for the disk comes only when it gets a turn. */
bool wasm_should_yield(void) { return host_now_ms() - last_yield > (wasm_disk_busy() ? YIELD_DISK_MS : YIELD_MS); }
void wasm_yield(void)
{
	host_idle(0);
	last_yield = host_now_ms();
}

static u64 cs_read(struct clocksource *cs) { return now_ns(); }
static struct clocksource wasm_clocksource = {
	.name = "wasm-host", .rating = 400, .read = cs_read,
	.mask = CLOCKSOURCE_MASK(64), .flags = CLOCK_SOURCE_IS_CONTINUOUS,
};

static int ce_next(unsigned long delta, struct clock_event_device *ce)
{
	next_event = host_now_ms() + (double)delta / 1e6;
	return 0;
}
static int ce_shutdown(struct clock_event_device *ce)
{
	next_event = 1e300;
	return 0;
}
static struct clock_event_device wasm_clockevent = {
	.name = "wasm-timer", .features = CLOCK_EVT_FEAT_ONESHOT, .rating = 400,
	.set_next_event = ce_next, .set_state_shutdown = ce_shutdown,
	.set_state_oneshot_stopped = ce_shutdown,
	.irq = WIRQ_TIMER,
};

static irqreturn_t timer_irq(int irq, void *dev)
{
	next_event = 1e300;
	wasm_clockevent.event_handler(&wasm_clockevent);
	return IRQ_HANDLED;
}

unsigned long long notrace sched_clock(void) { return now_ns(); }
cycles_t get_cycles(void) { return now_ns(); }

void read_persistent_clock64(struct timespec64 *ts)
{
	u64 ms = (u64)host_wall_ms();

	ts->tv_sec = ms / 1000;
	ts->tv_nsec = (ms % 1000) * NSEC_PER_MSEC;
}

void __init time_init(void)
{
	wasm_clockevent.cpumask = cpumask_of(0);
	clocksource_register_hz(&wasm_clocksource, NSEC_PER_SEC);
	if (request_irq(WIRQ_TIMER, timer_irq, IRQF_TIMER | IRQF_NOBALANCING, "timer", NULL))
		panic("no timer interrupt");
	clockevents_config_and_register(&wasm_clockevent, NSEC_PER_SEC, 1000, 0x7fffffffffffUL);
	lpj_fine = 1000000;
}

void __ndelay(unsigned long ns)
{
	double end = host_now_ms() + (double)ns / 1e6;

	while (host_now_ms() < end)
		barrier();
}
void __delay(unsigned long loops) { __ndelay(loops); }

