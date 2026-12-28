// SPDX-License-Identifier: GPL-2.0
/*
 * Terminals: each of /dev/hvc0, hvc1, ... is a tab of a terminal window in the page, the first one also the console.
 *
 * What the page sends lies in a ring until the line discipline has room for it, so a paste of any length arrives as it is.  What programs write is
 * gathered up to the end of a write() and handed over in one piece.  The page says how much of it was drawn; a program that is WINDOW bytes ahead waits.
 */
#include <linux/console.h>
#include <linux/init.h>
#include <linux/interrupt.h>
#include <linux/tty.h>
#include <linux/tty_driver.h>
#include <linux/tty_flip.h>
#include <linux/workqueue.h>
#include <asm/wasm.h>

#define PORTS 32
#define RING 4096
#define OUT 4096
#define WINDOW (256 * 1024)

/* Shared with the host; layout known to web/machine.js. */
struct con_ring {
	u32 head;		/* advanced by the host */
	u32 tail;		/* advanced by us */
	u32 cols, rows, resize;
	u32 sent;		/* bytes given to the host */
	u32 seen;		/* bytes that the page has drawn, never more than sent */
	u8 buf[RING];
};
static struct con_ring rings[PORTS];

struct con {
	struct tty_port port;
	struct con_ring *r;
	spinlock_t lock;
	struct work_struct resize;
	u32 n;			/* bytes in out[] */
	u32 window;		/* WINDOW, for a moment more after Ctrl+C */
	bool throttled, waiting;
	u8 out[OUT];
};
static struct con cons[PORTS];
static struct tty_driver *con_driver;

u32 WASM_EXPORT(wasm_console_ring)(u32 port);
u32 WASM_EXPORT(wasm_console_ring)(u32 port) { return port < PORTS ? A32(&rings[port]) : 0; }

static void con_give(struct con *c, const u8 *buf, u32 n)
{
	c->r->sent += n;
	host_console_write(c - cons, A32(buf), n);
}
static void con_flush(struct con *c)
{
	u32 n = c->n;

	c->n = 0;
	if (n)
		con_give(c, c->out, n);
}

/* ---- in */
static void con_pump(struct con *c)
{
	struct con_ring *r = c->r;
	bool some = false;
	unsigned long flags;

	if (!tty_port_initialized(&c->port))
		return;
	spin_lock_irqsave(&c->lock, flags);
	while (!c->throttled && r->tail != READ_ONCE(r->head)) {
		u32 at = r->tail % RING, n = min_t(u32, READ_ONCE(r->head) - r->tail, RING - at);

		n = tty_insert_flip_string(&c->port, r->buf + at, n);
		if (!n)
			break;		/* the host asks again */
		WRITE_ONCE(r->tail, r->tail + n);
		some = true;
	}
	spin_unlock_irqrestore(&c->lock, flags);
	if (some)
		tty_flip_buffer_push(&c->port);
}
static void con_throttle(struct tty_struct *tty) { ((struct con *)tty->driver_data)->throttled = true; }
static void con_unthrottle(struct tty_struct *tty)
{
	struct con *c = tty->driver_data;

	c->throttled = false;
	con_pump(c);
}

/* ---- out */
static u32 con_ahead(struct con *c) { return c->r->sent - READ_ONCE(c->r->seen) + c->n; }

static unsigned int con_write_room(struct tty_struct *tty)
{
	struct con *c = tty->driver_data;
	u32 n = con_ahead(c);

	if (tty->flow.stopped)		/* Ctrl+S; start_tty() wakes the writer */
		return 0;
	/* never just a few: the line discipline needs two for a newline and eight for a tab, and would sleep without a word to us */
	if (n <= WINDOW / 2)
		c->window = WINDOW;
	if (n + 16 <= c->window)
		return c->window - n;
	c->waiting = true;
	return 0;
}
static ssize_t con_write(struct tty_struct *tty, const u8 *buf, size_t count)
{
	struct con *c = tty->driver_data;
	unsigned long flags;

	spin_lock_irqsave(&c->lock, flags);
	count = min_t(size_t, count, con_write_room(tty));
	if (c->n + count > OUT)
		con_flush(c);
	if (count > OUT)
		con_give(c, buf, count);
	else {
		memcpy(c->out + c->n, buf, count);
		c->n += count;
		if (!O_OPOST(tty))	/* only with OPOST does flush_chars() follow */
			con_flush(c);
	}
	spin_unlock_irqrestore(&c->lock, flags);
	return count;
}
static void con_flush_chars(struct tty_struct *tty)
{
	struct con *c = tty->driver_data;
	unsigned long flags;

	spin_lock_irqsave(&c->lock, flags);
	con_flush(c);
	spin_unlock_irqrestore(&c->lock, flags);
}
/* Ctrl+C: what comes next, ^C and a prompt, does not wait for what the program had written.  The ^C would come after the prompt then */
static void con_flush_buffer(struct tty_struct *tty)
{
	struct con *c = tty->driver_data;

	c->n = 0;
	c->window = max_t(u32, WINDOW, con_ahead(c) + 1024);
	tty_wakeup(tty);
}
static void con_send_xchar(struct tty_struct *tty, u8 ch) { con_give(tty->driver_data, &ch, 1); }
static unsigned int con_chars(struct tty_struct *tty) { return ((struct con *)tty->driver_data)->n; }

/* ---- */
static void con_resize(struct work_struct *w)
{
	struct con *c = container_of(w, struct con, resize);
	struct winsize ws = { .ws_row = c->r->rows, .ws_col = c->r->cols };
	struct tty_struct *tty = tty_port_tty_get(&c->port);

	if (tty)
		tty_do_resize(tty, &ws);
	tty_kref_put(tty);
}
static irqreturn_t con_irq(int irq, void *d)
{
	struct con *c;

	for (c = cons; c < cons + PORTS; c++) {
		struct con_ring *r = c->r;

		if (r->resize) {
			r->resize = 0;
			schedule_work(&c->resize);
		}
		if (r->tail != READ_ONCE(r->head))
			con_pump(c);
		if (c->waiting && con_ahead(c) <= WINDOW / 2) {
			c->waiting = false;
			tty_port_tty_wakeup(&c->port);
		}
	}
	return IRQ_HANDLED;
}

static int con_activate(struct tty_port *port, struct tty_struct *tty)
{
	struct con *c = container_of(port, struct con, port);

	c->throttled = c->waiting = false;
	c->window = WINDOW;
	if (c->r->cols) {
		tty->winsize.ws_col = c->r->cols;
		tty->winsize.ws_row = c->r->rows;
	}
	return 0;
}
/* the last program has gone: what was typed for it is not for the next one */
static void con_shutdown(struct tty_port *port)
{
	struct con_ring *r = container_of(port, struct con, port)->r;

	WRITE_ONCE(r->tail, READ_ONCE(r->head));
}
static const struct tty_port_operations con_port_ops = { .activate = con_activate, .shutdown = con_shutdown };

static int con_install(struct tty_driver *driver, struct tty_struct *tty)
{
	tty->driver_data = &cons[tty->index];
	return tty_port_install(&cons[tty->index].port, driver, tty);
}
static int con_open(struct tty_struct *tty, struct file *f)
{
	struct con *c = tty->driver_data;
	int r = tty_port_open(&c->port, tty, f);

	if (!r)
		con_pump(c);
	return r;
}
static void con_close(struct tty_struct *tty, struct file *f)
{
	struct con *c = tty->driver_data;

	tty_port_close(&c->port, tty, f);
}
static void con_hangup(struct tty_struct *tty) { tty_port_hangup(&((struct con *)tty->driver_data)->port); }

static const struct tty_operations con_ops = {
	.install = con_install,
	.open = con_open,
	.close = con_close,
	.hangup = con_hangup,
	.write = con_write,
	.flush_chars = con_flush_chars,
	.write_room = con_write_room,
	.chars_in_buffer = con_chars,
	.flush_buffer = con_flush_buffer,
	.send_xchar = con_send_xchar,
	.throttle = con_throttle,
	.unthrottle = con_unthrottle,
};

/* ---- the kernel's own messages */
static void con_print(struct console *co, const char *s, unsigned int n)
{
	while (n) {
		const char *nl = memchr(s, '\n', n);
		unsigned int part = nl ? nl - s : n;

		if (part)
			con_give(&cons[0], s, part);
		if (!nl)
			break;
		con_give(&cons[0], "\r\n", 2);
		s += part + 1;
		n -= part + 1;
	}
}
static struct tty_driver *con_device(struct console *co, int *index)
{
	*index = co->index;
	return con_driver;
}
static int con_setup(struct console *co, char *options) { return co->index <= 0 ? 0 : -ENODEV; }
static struct console con_console = {
	.name = "hvc",
	.write = con_print,
	.device = con_device,
	.setup = con_setup,
	.flags = CON_PRINTBUFFER,
	.index = -1,
};
static int __init con_console_init(void)
{
	int i;

	for (i = 0; i < PORTS; i++)
		cons[i].r = &rings[i];
	register_console(&con_console);
	return 0;
}
console_initcall(con_console_init);

static int __init con_init(void)
{
	struct tty_driver *d = tty_alloc_driver(PORTS, TTY_DRIVER_REAL_RAW | TTY_DRIVER_RESET_TERMIOS);
	int i, r;

	if (IS_ERR(d))
		return PTR_ERR(d);
	d->driver_name = "terminal";
	d->name = "hvc";
	d->major = 229;		/* hvc */
	d->type = TTY_DRIVER_TYPE_SYSTEM;
	d->init_termios = tty_std_termios;
	d->init_termios.c_cflag |= CLOCAL;
	d->init_termios.c_iflag |= IUTF8 | IXANY;	/* after Ctrl+S any key goes on */
	tty_set_operations(d, &con_ops);
	for (i = 0; i < PORTS; i++) {
		tty_port_init(&cons[i].port);
		cons[i].port.ops = &con_port_ops;
		spin_lock_init(&cons[i].lock);
		INIT_WORK(&cons[i].resize, con_resize);
		tty_port_link_device(&cons[i].port, d, i);
	}
	r = tty_register_driver(d);
	if (r) {
		tty_driver_kref_put(d);
		return r;
	}
	con_driver = d;
	return request_irq(WIRQ_CONSOLE, con_irq, 0, "terminal", rings);
}
device_initcall(con_init);
