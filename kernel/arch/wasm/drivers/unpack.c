// SPDX-License-Identifier: GPL-2.0
/*
 * /dev/unpack: the kernel's own decoders for xz and zstd, for programs that
 * unpack a lot.  The kernel is WebAssembly, programs run in an emulated
 * processor: here the same work takes a fraction of the time.  What comes out
 * is hashed on the way (SHA-256), because whoever unpacks wants to check it.
 */
#include <crypto/sha2.h>
#include <linux/fs.h>
#include <linux/init.h>
#include <linux/miscdevice.h>
#include <linux/mm.h>
#include <linux/sched.h>
#include <linux/slab.h>
#include <linux/uaccess.h>
#include <linux/xz.h>
#include <linux/zstd.h>

struct unpack {
	__u64 in, out;			/* pointers */
	__u32 in_len, out_len;
	__u32 in_used, out_used;	/* written */
	__u32 done;			/* written: the end of the packed data */
	__u32 pad;
};
#define UNPACK_START	_IO('U', 1)			/* 'x' or 'z' */
#define UNPACK_RUN	_IOWR('U', 2, struct unpack)
#define UNPACK_SHA256	_IOR('U', 3, __u8[32])

#define IN_SIZE 65536
#define OUT_SIZE 262144
#define MOST_MEMORY (128 << 20)		/* xz -9 needs 64 MB */

struct state {
	struct mutex lock;
	struct xz_dec *xz;
	void *work;
	zstd_dstream *zstd;
	struct sha256_ctx sha;
	bool done;
	u8 *in, *out;
};

static void stop(struct state *s)
{
	if (s->xz)
		xz_dec_end(s->xz);
	kvfree(s->work);
	s->xz = NULL;
	s->work = NULL;
	s->zstd = NULL;
}

static int unpack_open(struct inode *inode, struct file *f)
{
	struct state *s = kzalloc(sizeof(*s), GFP_KERNEL);

	if (!s)
		return -ENOMEM;
	mutex_init(&s->lock);
	s->in = kvmalloc(IN_SIZE, GFP_KERNEL);
	s->out = kvmalloc(OUT_SIZE, GFP_KERNEL);
	f->private_data = s;
	if (s->in && s->out)
		return 0;
	kvfree(s->in);
	kvfree(s->out);
	kfree(s);
	return -ENOMEM;
}
static int unpack_release(struct inode *inode, struct file *f)
{
	struct state *s = f->private_data;

	stop(s);
	kvfree(s->in);
	kvfree(s->out);
	kfree(s);
	return 0;
}

static int start(struct state *s, unsigned long kind)
{
	stop(s);
	s->done = false;
	sha256_init(&s->sha);
	if (kind == 'x') {
		s->xz = xz_dec_init(XZ_DYNALLOC, MOST_MEMORY);
		return s->xz ? 0 : -ENOMEM;
	}
	if (kind == 'z') {
		const size_t window = 1 << 23, need = zstd_dstream_workspace_bound(window);

		s->work = kvmalloc(need, GFP_KERNEL);
		if (!s->work)
			return -ENOMEM;
		s->zstd = zstd_init_dstream(window, s->work, need);
		return s->zstd ? 0 : -EINVAL;
	}
	return -EINVAL;
}

/* one step with the buffers of the kernel */
static int step(struct state *s, size_t in, size_t out, size_t *used, size_t *made)
{
	if (s->xz) {
		struct xz_buf b = { .in = s->in, .in_size = in, .out = s->out, .out_size = out };
		enum xz_ret r = xz_dec_run(s->xz, &b);

		*used = b.in_pos;
		*made = b.out_pos;
		if (r == XZ_STREAM_END)
			s->done = true;
		return r == XZ_OK || r == XZ_STREAM_END || r == XZ_UNSUPPORTED_CHECK ? 0 : r == XZ_MEM_ERROR || r == XZ_MEMLIMIT_ERROR ? -ENOMEM : r == XZ_BUF_ERROR ? -EAGAIN : -EBADMSG;
	} else {
		zstd_in_buffer i = { s->in, in, 0 };
		zstd_out_buffer o = { s->out, out, 0 };
		size_t r = zstd_decompress_stream(s->zstd, &o, &i);

		*used = i.pos;
		*made = o.pos;
		if (zstd_is_error(r))
			switch (zstd_get_error_code(r)) {
			case ZSTD_error_frameParameter_windowTooLarge:
			case ZSTD_error_memory_allocation:
				return -ENOMEM;
			default:
				return -EBADMSG;
			}
		if (!r)
			s->done = true;
		return 0;
	}
}

static long run(struct state *s, struct unpack *u)
{
	u->in_used = u->out_used = 0;
	if (!s->xz && !s->zstd)
		return -EINVAL;
	while (!s->done && u->out_used < u->out_len) {
		size_t in = min_t(size_t, u->in_len - u->in_used, IN_SIZE), out = min_t(size_t, u->out_len - u->out_used, OUT_SIZE), used, made;
		int err;

		if (copy_from_user(s->in, u64_to_user_ptr(u->in) + u->in_used, in))
			return -EFAULT;
		err = step(s, in, out, &used, &made);
		if (err && !(err == -EAGAIN && in == u->in_len - u->in_used))
			return err;
		if (copy_to_user(u64_to_user_ptr(u->out) + u->out_used, s->out, made))
			return -EFAULT;
		sha256_update(&s->sha, s->out, made);
		u->in_used += used;
		u->out_used += made;
		if (!used && !made)		/* needs more */
			break;
		cond_resched();
	}
	u->done = s->done;
	return 0;
}

static long unpack_ioctl(struct file *f, unsigned int cmd, unsigned long arg)
{
	struct state *s = f->private_data;
	struct unpack u;
	u8 hash[SHA256_DIGEST_SIZE];
	long ret;

	if (mutex_lock_interruptible(&s->lock))
		return -ERESTARTSYS;
	switch (cmd) {
	case UNPACK_START:
		ret = start(s, arg);
		break;
	case UNPACK_RUN:
		ret = -EFAULT;
		if (copy_from_user(&u, (void __user *)arg, sizeof(u)))
			break;
		ret = run(s, &u);
		if (!ret && copy_to_user((void __user *)arg, &u, sizeof(u)))
			ret = -EFAULT;
		break;
	case UNPACK_SHA256:
		sha256_final(&s->sha, hash);
		ret = copy_to_user((void __user *)arg, hash, sizeof(hash)) ? -EFAULT : 0;
		break;
	default:
		ret = -ENOTTY;
	}
	mutex_unlock(&s->lock);
	return ret;
}

static const struct file_operations unpack_fops = {
	.owner = THIS_MODULE, .open = unpack_open, .release = unpack_release, .unlocked_ioctl = unpack_ioctl,
};
static struct miscdevice unpack_dev = { .minor = MISC_DYNAMIC_MINOR, .name = "unpack", .fops = &unpack_fops, .mode = 0666 };
static int __init unpack_init(void) { return misc_register(&unpack_dev); }
device_initcall(unpack_init);
