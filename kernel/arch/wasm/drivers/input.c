// SPDX-License-Identifier: GPL-2.0
/* Keyboard, relative mouse and absolute pointer, fed by DOM events. */
#include <linux/init.h>
#include <linux/input.h>
#include <linux/interrupt.h>
#include <asm/wasm.h>

#define EVENTS 512
struct in_ev { u16 dev, type, code, pad; s32 value; };
static struct { u32 head, tail; struct in_ev ev[EVENTS]; } ring;
static struct input_dev *devs[3];

u32 WASM_EXPORT(wasm_input_ring)(void);
u32 WASM_EXPORT(wasm_input_ring)(void) { return A32(&ring); }

static irqreturn_t win_irq(int irq, void *d)
{
	while (ring.tail != READ_ONCE(ring.head)) {
		struct in_ev *e = &ring.ev[ring.tail % EVENTS];

		if (e->dev < 3)
			input_event(devs[e->dev], e->type, e->code, e->value);
		WRITE_ONCE(ring.tail, ring.tail + 1);
	}
	return IRQ_HANDLED;
}

static int __init win_init(void)
{
	static const char *const names[3] = { "Vesper keyboard", "Vesper mouse", "Vesper pointer" };
	static const char *const phys[3] = { "wasm/input0", "wasm/input1", "wasm/input2" };
	int i, k, err;

	for (i = 0; i < 3; i++) {
		struct input_dev *d = devs[i] = input_allocate_device();

		if (!d)
			return -ENOMEM;
		d->name = names[i];
		d->phys = phys[i];
		d->id.bustype = BUS_VIRTUAL;
		d->id.vendor = 0x5650;
		d->id.product = i + 1;
		if (i == 0) {
			__set_bit(EV_REP, d->evbit);
			for (k = 1; k < 248; k++)
				input_set_capability(d, EV_KEY, k);
		} else {
			input_set_capability(d, EV_KEY, BTN_LEFT);
			input_set_capability(d, EV_KEY, BTN_RIGHT);
			input_set_capability(d, EV_KEY, BTN_MIDDLE);
			input_set_capability(d, EV_REL, REL_WHEEL);
			if (i == 1) {
				input_set_capability(d, EV_REL, REL_X);
				input_set_capability(d, EV_REL, REL_Y);
			} else {
				input_set_abs_params(d, ABS_X, 0, 32767, 0, 0);
				input_set_abs_params(d, ABS_Y, 0, 32767, 0, 0);
			}
		}
		err = input_register_device(d);
		if (err)
			return err;
	}
	return request_irq(WIRQ_INPUT, win_irq, 0, "input", &ring);
}
device_initcall(win_init);
