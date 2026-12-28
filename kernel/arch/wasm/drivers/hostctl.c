// SPDX-License-Identifier: GPL-2.0
/*
 * Message pipes between daemons and the page around the machine: hostctl
 * (terminals, transfers, clipboard), hostwin (the windows of the desktop) and
 * hostfiles (the file manager).  hostwin also takes pictures: it copies them
 * out of a buffer of the program, for the page to draw.
 */
#include <linux/fs.h>
#include <linux/init.h>
#include <linux/interrupt.h>
#include <linux/miscdevice.h>
#include <linux/poll.h>
#include <linux/slab.h>
#include <linux/uaccess.h>
#include <linux/wait.h>
#include <asm/wasm.h>

#define RING 131072	/* power of two */
#define MAX_MSG 65536

/* messages: u32 length, data, padded to 4; written by the host, which sets `full` when it waits for room */
struct ctl_ring { u32 head, tail, open, full; u8 buf[RING]; };
#define CHANNELS 3
static struct channel {
	struct ctl_ring *ring;
	wait_queue_head_t wq;
	struct mutex lock;
	struct miscdevice dev;
} chan[CHANNELS];
static struct channel *chan_of(struct file *f) { return container_of(f->private_data, struct channel, dev); }

u32 WASM_EXPORT(wasm_ctl_ring)(u32 channel);
u32 WASM_EXPORT(wasm_ctl_ring)(u32 channel) { return A32(chan[channel % CHANNELS].ring); }

static irqreturn_t ctl_irq(int irq, void *d)
{
	int k;

	for (k = 0; k < CHANNELS; k++)
		if (READ_ONCE(chan[k].ring->head) != chan[k].ring->tail)
			wake_up_interruptible(&chan[k].wq);
	return IRQ_HANDLED;
}

static ssize_t ctl_read(struct file *f, char __user *ubuf, size_t n, loff_t *pos)
{
	struct channel *c = chan_of(f);
	struct ctl_ring *ring = c->ring;
	u32 len, off, part;
	ssize_t ret;

	if (!n)
		return 0;
	if (READ_ONCE(ring->head) == ring->tail) {
		if (f->f_flags & O_NONBLOCK)
			return -EAGAIN;
		if (wait_event_interruptible(c->wq, READ_ONCE(ring->head) != ring->tail))
			return -ERESTARTSYS;
	}
	if (mutex_lock_interruptible(&c->lock))
		return -ERESTARTSYS;
	ret = -EAGAIN;
	if (ring->head == ring->tail)
		goto out;
	len = *(u32 *)(ring->buf + ring->tail % RING);
	ret = -EMSGSIZE;
	if (len > n) {			/* lost: if it stayed, nobody would ever get to those behind it */
		WRITE_ONCE(ring->tail, ring->tail + 4 + ALIGN(len, 4));
		goto more;
	}
	off = (ring->tail + 4) % RING;
	part = min_t(u32, len, RING - off);
	ret = -EFAULT;
	if (copy_to_user(ubuf, ring->buf + off, part) || copy_to_user(ubuf + part, ring->buf, len - part))
		goto out;
	WRITE_ONCE(ring->tail, ring->tail + 4 + ALIGN(len, 4));
	ret = len;
more:
	if (READ_ONCE(ring->full)) {
		WRITE_ONCE(ring->full, 0);
		host_ctl(c - chan, 0, 0);	/* it may go on */
	}
out:
	mutex_unlock(&c->lock);
	return ret;
}

static ssize_t ctl_write(struct file *f, const char __user *ubuf, size_t n, loff_t *pos)
{
	void *b;

	if (n > MAX_MSG)
		return -EMSGSIZE;
	b = memdup_user(ubuf, n);
	if (IS_ERR(b))
		return PTR_ERR(b);
	host_ctl(chan_of(f) - chan, A32(b), n);
	kfree(b);
	return n;
}

static __poll_t ctl_poll(struct file *f, poll_table *pt)
{
	struct channel *c = chan_of(f);

	poll_wait(f, &c->wq, pt);
	return EPOLLOUT | EPOLLWRNORM | (READ_ONCE(c->ring->head) != c->ring->tail ? EPOLLIN | EPOLLRDNORM : 0);
}
static int ctl_open(struct inode *i, struct file *f) { chan_of(f)->ring->open++; return nonseekable_open(i, f); }
static int ctl_release(struct inode *i, struct file *f) { chan_of(f)->ring->open--; return 0; }

/* also in distro/src/shell/host.h */
struct win_put {
	u32 surface, format, stride;	/* format: 0 XRGB, 1 ARGB premultiplied, 2 and 3 the same with red and blue swapped */
	s32 x, y;
	u32 w, h;
	u32 pad;
	u64 pixels;			/* of the pixel at x, y */
};
struct win_size { u32 surface, w, h; };
#define HOSTWIN_PUT _IOW('V', 1, struct win_put)
#define HOSTWIN_SIZE _IOW('V', 2, struct win_size)
struct win_res { u32 surface, resource, opaque; };
#define HOSTWIN_RES _IOW('V', 3, struct win_res)
#define HOSTCTL_SAVE _IO('V', 4)	/* save the running machine, soon */
void win_convert(u32 *dst, const u32 *src, u32 n, u32 format);

#define STAGE (1 << 20)
static long win_ioctl(struct file *f, unsigned int cmd, unsigned long arg)
{
	static u32 *stage, *line;
	struct win_size z;
	struct win_res c;
	struct win_put p;
	u32 rows, y, k;
	long ret = 0;

	if (cmd == HOSTCTL_SAVE && chan_of(f) == &chan[0]) {
		wasm_save_state();
		return 0;
	}
	if (chan_of(f) != &chan[1])
		return -ENOTTY;
	if (cmd == HOSTWIN_SIZE) {
		if (copy_from_user(&z, (void __user *)arg, sizeof(z)))
			return -EFAULT;
		host_win_size(z.surface, z.w, z.h);
		return 0;
	}
	if (cmd == HOSTWIN_RES) {
		if (copy_from_user(&c, (void __user *)arg, sizeof(c)))
			return -EFAULT;
		host_win_res(c.surface, c.resource, c.opaque);
		return 0;
	}
	if (cmd != HOSTWIN_PUT)
		return -ENOTTY;
	if (copy_from_user(&p, (void __user *)arg, sizeof(p)))
		return -EFAULT;
	if (!p.w || !p.h)
		return 0;
	if (p.w > 16384 || p.h > 16384 || p.format > 3)
		return -EINVAL;
	mutex_lock(&chan[1].lock);
	if (!stage) {
		stage = kvmalloc(STAGE, GFP_KERNEL);
		line = kvmalloc(16384 * 4, GFP_KERNEL);
	}
	if (!stage || !line)
		ret = -ENOMEM;
	rows = STAGE / 4 / p.w;
	for (y = 0; y < p.h && !ret; y += rows) {
		rows = min(rows, p.h - y);
		for (k = 0; k < rows; k++) {
			if (copy_from_user(line, (void __user *)(p.pixels + (u64)(y + k) * p.stride), p.w * 4)) {
				ret = -EFAULT;
				break;
			}
			win_convert(stage + k * p.w, line, p.w, p.format);
		}
		if (k)
			host_win_put(p.surface, p.x, p.y + y, p.w, k, A32(stage));
	}
	mutex_unlock(&chan[1].lock);
	return ret;
}

static const struct file_operations ctl_fops = {
	.owner = THIS_MODULE, .read = ctl_read, .write = ctl_write, .poll = ctl_poll,
	.open = ctl_open, .release = ctl_release, .unlocked_ioctl = win_ioctl,
};

static int __init ctl_init(void)
{
	static const char *const names[CHANNELS] = { "hostctl", "hostwin", "hostfiles" };
	int k, err;

	for (k = 0; k < CHANNELS; k++) {
		struct channel *c = &chan[k];

		c->ring = kzalloc(sizeof(*c->ring), GFP_KERNEL);
		if (!c->ring)
			return -ENOMEM;
		init_waitqueue_head(&c->wq);
		mutex_init(&c->lock);
		c->dev = (struct miscdevice){ .minor = MISC_DYNAMIC_MINOR, .name = names[k], .fops = &ctl_fops, .mode = 0600 };
	}
	if (request_irq(WIRQ_CTL, ctl_irq, 0, "hostctl", chan))
		pr_err("hostctl: no interrupt\n");
	for (k = err = 0; k < CHANNELS && !err; k++)
		err = misc_register(&chan[k].dev);
	return err;
}
device_initcall(ctl_init);
