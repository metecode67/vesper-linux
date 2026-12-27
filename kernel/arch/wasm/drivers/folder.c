// SPDX-License-Identifier: GPL-2.0
/*
 * Folders of the computer that the page runs on: mount -t hostfolder NAME /mnt/NAME.
 * This is a transport for FUSE, as virtio-fs is one, but without a queue: the page's
 * worker (web/folder.js) is called with a request and mostly has the answer at once, so
 * that a stat() costs no switch to another task.  What takes longer comes with an interrupt.
 */
#include <linux/fs.h>
#include <linux/fs_context.h>
#include <linux/init.h>
#include <linux/interrupt.h>
#include <linux/slab.h>
#include <linux/workqueue.h>
#include <asm/wasm.h>
#include "../../../fs/fuse/fuse_i.h"

#define MOST_PAGES 256
#define LATER (-65536)

struct folder {
	struct list_head entry;		/* in folders */
	struct list_head done;		/* answered, but not where it was asked: see folder_send() */
	struct fuse_iqueue *fiq;
	u32 id;
};
static LIST_HEAD(folders);
static DEFINE_MUTEX(folders_lock);

/*
 * One request, for the host: also in web/folder.js.  It is filled, handed over and read again
 * without anything in between, so one is enough.
 */
static struct {
	u32 id, unique;
	u32 in_len, segs;
	struct { u32 at, len; } seg[MOST_PAGES + 2];	/* pages to read from or to write to */
	u8 in[1024];		/* the header and the arguments */
	u8 out[1024];		/* the answer, without what goes to pages */
} __aligned(8) msg;

static int msg_pages(struct fuse_args *args, u32 len)
{
	struct fuse_args_pages *ap = container_of(args, typeof(*ap), args);
	u32 i, k = 0;

	for (i = 0; i < ap->num_folios && len; i++) {
		u32 at = A32(folio_address(ap->folios[i])) + ap->descs[i].offset, n = min(len, ap->descs[i].length);

		if (k && msg.seg[k - 1].at + msg.seg[k - 1].len == at) {
			msg.seg[k - 1].len += n;
		} else {
			if (k == ARRAY_SIZE(msg.seg))
				return -E2BIG;
			msg.seg[k].at = at;
			msg.seg[k++].len = n;
		}
		len -= n;
	}
	msg.segs = k;
	return 0;
}
static int msg_fill(struct folder *f, struct fuse_req *req)
{
	struct fuse_args *args = req->args;
	u32 i, n = sizeof(req->in.h);

	msg.id = f->id;
	msg.unique = req->in.h.unique;
	memcpy(msg.in, &req->in.h, n);
	for (i = 0; i < args->in_numargs - args->in_pages; i++) {
		if (n + args->in_args[i].size > sizeof(msg.in))
			return -E2BIG;
		memcpy(msg.in + n, args->in_args[i].value, args->in_args[i].size);
		n += args->in_args[i].size;
	}
	msg.in_len = n;
	msg.segs = 0;
	if (args->in_pages)
		return msg_pages(args, args->in_args[args->in_numargs - 1].size);
	if (args->out_pages)
		return msg_pages(args, args->out_args[args->out_numargs - 1].size);
	return 0;
}
static void msg_zero(struct fuse_args *args, u32 len)	/* what a read left over, at the end of a file */
{
	struct fuse_args_pages *ap = container_of(args, typeof(*ap), args);
	u32 i;

	for (i = 0; i < ap->num_folios; i++) {
		u32 n = min(len, ap->descs[i].length);

		if (n < ap->descs[i].length)
			folio_zero_range(ap->folios[i], ap->descs[i].offset + n, ap->descs[i].length - n);
		len -= n;
	}
}
static void msg_answer(struct fuse_req *req, int r)	/* r: how many bytes there are, or an error */
{
	struct fuse_args *args = req->args;
	u32 i, at = 0;

	for (i = 0; r >= 0 && i < args->out_numargs; i++) {
		struct fuse_arg *a = &args->out_args[i];
		bool last = i == args->out_numargs - 1;
		u32 n = last && args->out_argvar ? min_t(u32, r - at, a->size) : a->size;

		if (at + n > r) {
			pr_warn("hostfolder: request %u was answered with %d bytes\n", req->in.h.opcode, r);
			r = -EIO;
			break;
		}
		if (!last || !args->out_pages)
			memcpy(a->value, msg.out + at, n);
		else if (args->page_zeroing)
			msg_zero(args, n);
		if (last && args->out_argvar)
			a->size = n;
		at += n;
	}
	req->out.h.error = min(r, 0);
}

static void folder_done(struct work_struct *w)
{
	struct folder *f;
	u32 id;

	mutex_lock(&folders_lock);
	while ((id = host_folder_next(A32(&msg)))) {
		struct fuse_req *req = NULL, *r;

		list_for_each_entry(f, &folders, entry) {
			if (f->id != id)
				continue;
			spin_lock(&f->fiq->lock);
			list_for_each_entry(r, &f->fiq->pending, list)
				if ((u32)r->in.h.unique == msg.unique) {
					req = r;
					list_del_init(&req->list);
					clear_bit(FR_PENDING, &req->flags);
					break;
				}
			spin_unlock(&f->fiq->lock);
			break;
		}
		if (!req) {				/* whoever asked was killed */
			host_folder_take(0);
			continue;
		}
		msg_fill(f, req);
		msg_answer(req, host_folder_take(A32(&msg)));
		fuse_request_end(req);
	}
	list_for_each_entry(f, &folders, entry)
		while (!list_empty(&f->done)) {
			struct fuse_req *req = list_first_entry(&f->done, struct fuse_req, list);

			list_del_init(&req->list);
			fuse_request_end(req);
		}
	mutex_unlock(&folders_lock);
}
static DECLARE_WORK(folder_work, folder_done);
static irqreturn_t folder_irq(int irq, void *d)
{
	queue_work(system_highpri_wq, &folder_work);
	return IRQ_HANDLED;
}

static void folder_send(struct fuse_iqueue *fiq, struct fuse_req *req)
{
	struct folder *f = fiq->priv;
	int r;

	fuse_request_assign_unique(fiq, req);
	r = fiq->connected ? msg_fill(f, req) : -ENOTCONN;
	if (r == -E2BIG && req->in.h.opcode == FUSE_SYMLINK)	/* there are none, long ones neither */
		r = -EPERM;
	if (!r)
		r = host_folder_ask(A32(&msg));
	if (r == LATER) {
		/* as with /dev/fuse: from this list a task that is killed takes its request back, and umount -f all */
		spin_lock(&fiq->lock);
		list_add_tail(&req->list, &fiq->pending);
		spin_unlock(&fiq->lock);
		return;
	}
	clear_bit(FR_PENDING, &req->flags);
	msg_answer(req, r);
	if (test_bit(FR_BACKGROUND, &req->flags)) {	/* FUSE holds a lock now that the end needs, too */
		list_add_tail(&req->list, &f->done);
		queue_work(system_highpri_wq, &folder_work);
	} else {
		fuse_request_end(req);
	}
}
static void folder_forget(struct fuse_iqueue *fiq, struct fuse_forget_link *link)
{
	struct folder *f = fiq->priv;

	host_folder_forget(f->id, link->forget_one.nodeid, link->forget_one.nlookup);
	kfree(link);
}
static void folder_interrupt(struct fuse_iqueue *fiq, struct fuse_req *req) { }
static void folder_release(struct fuse_iqueue *fiq)
{
	struct folder *f = fiq->priv;

	mutex_lock(&folders_lock);
	list_del(&f->entry);
	mutex_unlock(&folders_lock);
	host_folder_close(f->id);
	kfree(f);
}
static const struct fuse_iqueue_ops folder_ops = {
	.send_forget = folder_forget, .send_interrupt = folder_interrupt, .send_req = folder_send, .release = folder_release,
};

static int folder_fill(struct super_block *sb, struct fs_context *fsc)
{
	struct fuse_fs_context ctx = {
		.rootmode = S_IFDIR, .default_permissions = 1, .allow_other = 1, .max_read = UINT_MAX, .blksize = 512,
		.destroy = true, .no_control = true,
	};
	int err = fuse_fill_super_common(sb, &ctx);

	if (err)
		return err;
	sb->s_bdi->ra_pages = MOST_PAGES;
	return fuse_send_init(get_fuse_mount_super(sb));
}
static int folder_get_tree(struct fs_context *fsc)
{
	struct super_block *sb;
	struct fuse_mount *fm;
	struct fuse_conn *fc;
	struct folder *f;
	int err;

	if (!fsc->source)
		return invalf(fsc, "hostfolder: which folder?");
	f = kzalloc(sizeof(*f), GFP_KERNEL);
	fc = kzalloc(sizeof(*fc), GFP_KERNEL);
	fm = kzalloc(sizeof(*fm), GFP_KERNEL);
	err = -ENOMEM;
	if (!f || !fc || !fm)
		goto out;
	f->id = host_folder_open(A32(fsc->source), strlen(fsc->source));
	err = -ENOTCONN;
	if (!f->id) {
		errorf(fsc, "hostfolder: no folder of this name is connected");
		goto out;
	}
	fuse_conn_init(fc, fm, fsc->user_ns, &folder_ops, f);
	f->fiq = &fc->iq;
	INIT_LIST_HEAD(&f->done);
	mutex_lock(&folders_lock);
	list_add_tail(&f->entry, &folders);
	mutex_unlock(&folders_lock);
	fc->release = fuse_free_conn;
	fc->sync_fs = true;
	fc->no_interrupt = 1;
	fc->no_getxattr = fc->no_setxattr = fc->no_listxattr = fc->no_removexattr = 1;
	fc->use_pages_for_kvec_io = true;
	fc->max_pages_limit = min_t(u32, fc->max_pages_limit, MOST_PAGES);

	fsc->s_fs_info = fm;
	sb = sget_fc(fsc, NULL, set_anon_super_fc);
	if (fsc->s_fs_info)
		fuse_mount_destroy(fm);
	if (IS_ERR(sb))
		return PTR_ERR(sb);
	err = folder_fill(sb, fsc);
	if (err) {
		deactivate_locked_super(sb);
		return err;
	}
	sb->s_flags |= SB_ACTIVE;
	fsc->root = dget(sb->s_root);
	return 0;
out:
	kfree(f);
	kfree(fc);
	kfree(fm);
	return err;
}
static const struct fs_context_operations folder_context_ops = { .get_tree = folder_get_tree };
static int folder_context(struct fs_context *fsc)
{
	fsc->ops = &folder_context_ops;
	return 0;
}
static void folder_kill(struct super_block *sb)
{
	struct fuse_mount *fm = get_fuse_mount_super(sb);

	if (sb->s_root && fuse_mount_remove(fm))
		fuse_conn_destroy(fm);
	kill_anon_super(sb);
	fuse_mount_destroy(fm);
}
static struct file_system_type folder_type = {
	.owner = THIS_MODULE, .name = "hostfolder", .init_fs_context = folder_context, .kill_sb = folder_kill,
};

static int __init folder_init(void)
{
	int err = request_irq(WIRQ_FOLDER, folder_irq, 0, "hostfolder", &folders);

	return err ? err : register_filesystem(&folder_type);
}
late_initcall(folder_init);
