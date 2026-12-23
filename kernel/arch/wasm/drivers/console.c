// SPDX-License-Identifier: GPL-2.0
/* Terminals: hvc0..hvc7 are the tabs of the host's terminal emulator. */
#include <linux/console.h>
#include <linux/init.h>
#include <linux/interrupt.h>
#include <linux/tty.h>
#include <asm/wasm.h>
#include "../../../drivers/tty/hvc/hvc_console.h"

#define PORTS 8
#define RING 4096

/* Written by the host; layout known to web/machine.js. */
struct con_ring {
	u32 head;		/* advanced by the host */
	u32 tail;		/* advanced by us */
	u32 cols, rows, resize;
	u8 buf[RING];
};
static struct con_ring rings[PORTS];
static struct hvc_struct *hps[PORTS];

u32 WASM_EXPORT(wasm_console_ring)(u32 port);
u32 WASM_EXPORT(wasm_console_ring)(u32 port) { return A32(&rings[port]); }

static ssize_t con_get(uint32_t port, u8 *buf, size_t count)
{
	struct con_ring *r = &rings[port];
	size_t n = 0;

	while (n < count && r->tail != READ_ONCE(r->head)) {
		buf[n++] = r->buf[r->tail % RING];
		WRITE_ONCE(r->tail, r->tail + 1);
	}
	return n;
}

static ssize_t con_put(uint32_t port, const u8 *buf, size_t count)
{
	host_console_write(port, A32(buf), count);
	return count;
}

static irqreturn_t con_irq(int irq, void *d)
{
	int i, ret = 0;

	for (i = 0; i < PORTS; i++) {
		if (!hps[i])
			continue;
		if (rings[i].resize) {
			struct winsize ws = { .ws_row = rings[i].rows, .ws_col = rings[i].cols };

			rings[i].resize = 0;
			hvc_resize(hps[i], ws);
		}
		if (rings[i].tail != READ_ONCE(rings[i].head))
			ret |= hvc_poll(hps[i]);
	}
	if (ret)
		hvc_kick();
	return IRQ_HANDLED;
}

static int con_open(struct hvc_struct *hp, int data) { hp->irq_requested = 1; return 0; }
static void con_close(struct hvc_struct *hp, int data) { hp->irq_requested = 0; }

static const struct hv_ops con_ops = {
	.get_chars = con_get,
	.put_chars = con_put,
	.notifier_add = con_open,
	.notifier_del = con_close,
	.notifier_hangup = con_close,
};

static int __init con_console_init(void)
{
	return hvc_instantiate(0, 0, &con_ops);
}
console_initcall(con_console_init);

static int __init con_init(void)
{
	int i;

	for (i = 0; i < PORTS; i++) {
		hps[i] = hvc_alloc(i, WIRQ_CONSOLE, &con_ops, 2048);
		if (IS_ERR(hps[i])) {
			hps[i] = NULL;
			continue;
		}
		if (rings[i].cols) {
			struct winsize ws = { .ws_row = rings[i].rows, .ws_col = rings[i].cols };

			hvc_resize(hps[i], ws);
		}
	}
	return request_irq(WIRQ_CONSOLE, con_irq, 0, "terminal", rings);
}
device_initcall(con_init);
