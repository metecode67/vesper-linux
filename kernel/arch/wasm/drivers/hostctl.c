// SPDX-License-Identifier: GPL-2.0
/*
 * /dev/hostctl: a message pipe between a guest daemon and the page around
 * the machine (file transfer, clipboard, display size).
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

/* messages: u32 length, data, padded to 4; written by the host */
struct ctl_ring { u32 head, tail, open, pad; u8 buf[RING]; };
static struct ctl_ring *ring;
static DECLARE_WAIT_QUEUE_HEAD(ctl_wq);
static DEFINE_MUTEX(ctl_lock);

u32 WASM_EXPORT(wasm_ctl_ring)(void);
u32 WASM_EXPORT(wasm_ctl_ring)(void) { return A32(ring); }

static irqreturn_t ctl_irq(int irq, void *d)
{
	wake_up_interruptible(&ctl_wq);
	return IRQ_HANDLED;
}

static ssize_t ctl_read(struct file *f, char __user *ubuf, size_t n, loff_t *pos)
{
	u32 len, off, part;
	ssize_t ret;

	if (READ_ONCE(ring->head) == ring->tail) {
		if (f->f_flags & O_NONBLOCK)
			return -EAGAIN;
		if (wait_event_interruptible(ctl_wq, READ_ONCE(ring->head) != ring->tail))
			return -ERESTARTSYS;
	}
	if (mutex_lock_interruptible(&ctl_lock))
		return -ERESTARTSYS;
	ret = -EAGAIN;
	if (ring->head == ring->tail)
		goto out;
	len = *(u32 *)(ring->buf + ring->tail % RING);
	ret = -EMSGSIZE;
	if (len > n)
		goto out;
	off = (ring->tail + 4) % RING;
	part = min_t(u32, len, RING - off);
	ret = -EFAULT;
	if (copy_to_user(ubuf, ring->buf + off, part) || copy_to_user(ubuf + part, ring->buf, len - part))
		goto out;
	WRITE_ONCE(ring->tail, ring->tail + 4 + ALIGN(len, 4));
	ret = len;
out:
	mutex_unlock(&ctl_lock);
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
	host_ctl(A32(b), n);
	kfree(b);
	return n;
}

static __poll_t ctl_poll(struct file *f, poll_table *pt)
{
	poll_wait(f, &ctl_wq, pt);
	return EPOLLOUT | EPOLLWRNORM | (READ_ONCE(ring->head) != ring->tail ? EPOLLIN | EPOLLRDNORM : 0);
}
static int ctl_open(struct inode *i, struct file *f) { ring->open++; return nonseekable_open(i, f); }
static int ctl_release(struct inode *i, struct file *f) { ring->open--; return 0; }

static const struct file_operations ctl_fops = {
	.owner = THIS_MODULE, .read = ctl_read, .write = ctl_write, .poll = ctl_poll,
	.open = ctl_open, .release = ctl_release,
};
static struct miscdevice ctl_dev = { .minor = MISC_DYNAMIC_MINOR, .name = "hostctl", .fops = &ctl_fops, .mode = 0600 };

static int __init ctl_init(void)
{
	ring = kzalloc(sizeof(*ring), GFP_KERNEL);
	if (!ring)
		return -ENOMEM;
	if (request_irq(WIRQ_CTL, ctl_irq, 0, "hostctl", ring))
		pr_err("hostctl: no interrupt\n");
	return misc_register(&ctl_dev);
}
device_initcall(ctl_init);
