// SPDX-License-Identifier: GPL-2.0
/*
 * Disks kept by the host: /dev/vda, /dev/vdb, ...
 * The host answers at once when it has the data at hand.  Otherwise it says so
 * and the machine goes on; WIRQ_DISK comes when the browser has fetched it, or
 * has room again for what is written, or has stored the disk (a flush).
 */
#include <linux/blkdev.h>
#include <linux/bio.h>
#include <linux/bitmap.h>
#include <linux/init.h>
#include <linux/interrupt.h>
#include <linux/sizes.h>
#include <linux/wait.h>
#include <asm/wasm.h>

#define MAX_DISKS 8
#define MAX_ASKED 64
/*
 * What the host has no room for yet it keeps in its own memory: writes go to
 * it in pieces of WRITE_PIECE bytes, and no more of them than MAX_WRITES wait.
 */
#define WRITE_PIECE SZ_1M
#define MAX_WRITES 16

/* What was asked of the host.  A bio has one entry, however many answers it waits for. */
static struct asked {
	struct bio *bio;
	unsigned int parts;
	bool failed;
} asked[MAX_ASKED];
static DECLARE_BITMAP(taken, MAX_ASKED);
static unsigned int writes;		/* that wait */
static DECLARE_WAIT_QUEUE_HEAD(room);	/* for an entry, or for a write */

/* Flushes that wait.  Their data is transferred, so bi_sector is free to hold the ticket. */
static struct bio_list waiting;

bool wasm_disk_busy(void)
{
	return !bitmap_empty(taken, MAX_ASKED) || !bio_list_empty(&waiting);
}

/*
 * The host has the data of this bio.  It stores all changes up to now in one
 * step, never some of them, so one flush behind the data does for the one
 * before it, too.
 */
static void wd_end(struct bio *bio)
{
	u32 disk = (unsigned long)bio->bi_bdev->bd_disk->private_data;

	if (!bio->bi_status && (bio->bi_opf & (REQ_PREFLUSH | REQ_FUA))) {
		u32 ticket = host_disk_flush(disk);

		if (ticket) {
			unsigned long flags;

			bio->bi_iter.bi_sector = ticket;
			local_irq_save(flags);
			bio_list_add(&waiting, bio);
			local_irq_restore(flags);
			return;
		}
	}
	bio_endio(bio);
}

/* One answer less to wait for. */
static void wd_part(struct asked *a, bool failed)
{
	struct bio *bio = a->bio;
	unsigned long flags;
	bool last;

	local_irq_save(flags);
	a->failed |= failed;
	last = !--a->parts;
	if (last) {
		if (a->failed)
			bio->bi_status = BLK_STS_IOERR;
		a->bio = NULL;
		__clear_bit(a - asked, taken);
	}
	local_irq_restore(flags);
	if (waitqueue_active(&room))
		wake_up(&room);
	if (last)
		wd_end(bio);
}

static void wd_answered(struct asked *a, bool failed)
{
	unsigned long flags;

	if (op_is_write(bio_op(a->bio))) {
		local_irq_save(flags);
		writes--;
		local_irq_restore(flags);
	}
	wd_part(a, failed);
}

static irqreturn_t wd_irq(int irq, void *d)
{
	struct bio_list todo;
	unsigned long flags;
	struct bio *bio;
	u32 r;

	while ((r = host_disk_done()))
		wd_answered(&asked[(r >> 1) - 1], r & 1);
	local_irq_save(flags);
	todo = waiting;
	bio_list_init(&waiting);
	local_irq_restore(flags);
	while ((bio = bio_list_pop(&todo))) {
		u32 disk = (unsigned long)bio->bi_bdev->bd_disk->private_data;

		if ((s32)(host_disk_flushed(disk) - (u32)bio->bi_iter.bi_sector) >= 0) {
			bio_endio(bio);
			continue;
		}
		local_irq_save(flags);
		bio_list_add(&waiting, bio);
		local_irq_restore(flags);
	}
	return IRQ_HANDLED;
}

static struct asked *wd_entry(struct bio *bio)
{
	unsigned long flags;
	unsigned int i;

	local_irq_save(flags);
	i = find_first_zero_bit(taken, MAX_ASKED);
	if (i < MAX_ASKED) {
		__set_bit(i, taken);
		asked[i] = (struct asked){ .bio = bio, .parts = 1 };
	}
	local_irq_restore(flags);
	return i < MAX_ASKED ? &asked[i] : NULL;
}

/* One question to the host.  Its answer comes when the browser gets a turn, so never before it is counted here. -> whether to go on */
static bool wd_ask(struct asked *a, u32 disk, double sector, void *p, u32 len)
{
	u32 id = a - asked + 1, r;
	bool write = op_is_write(bio_op(a->bio));
	unsigned long flags;

	if (write)
		wait_event(room, READ_ONCE(writes) < MAX_WRITES);
	local_irq_save(flags);
	r = p ? host_disk_rw(disk, write, sector, A32(p), len, id) : host_disk_discard(disk, sector, len, id);
	if (r == DISK_LATER) {
		a->parts++;
		writes += write;
	} else if (r) {
		a->failed = true;
	}
	local_irq_restore(flags);
	return !READ_ONCE(a->failed);
}

static void wd_submit_bio(struct bio *bio)
{
	u32 disk = (unsigned long)bio->bi_bdev->bd_disk->private_data;
	u64 at = (u64)bio->bi_iter.bi_sector << SECTOR_SHIFT;
	struct asked *a;
	struct bio_vec bv;
	struct bvec_iter it;

	if (!bio_sectors(bio)) {
		wd_end(bio);
		return;
	}
	wait_event(room, (a = wd_entry(bio)));
	if (bio_op(bio) == REQ_OP_READ || bio_op(bio) == REQ_OP_WRITE) {
		bio_for_each_bvec(bv, bio, it) {
			void *p = page_address(bv.bv_page) + bv.bv_offset;
			u32 left = bv.bv_len, n;

			for (; left; left -= n, p += n, at += n) {
				n = left;
				if (bio_op(bio) == REQ_OP_WRITE)
					n = min_t(u32, left, WRITE_PIECE - (at & (WRITE_PIECE - 1)));
				if (!wd_ask(a, disk, at >> SECTOR_SHIFT, p, n))
					goto asked;
			}
		}
	} else if (bio_op(bio) == REQ_OP_DISCARD || bio_op(bio) == REQ_OP_WRITE_ZEROES) {
		wd_ask(a, disk, at >> SECTOR_SHIFT, NULL, bio_sectors(bio));
	}
asked:
	wd_part(a, false);
}

static const struct block_device_operations wd_fops = {
	.owner = THIS_MODULE,
	.submit_bio = wd_submit_bio,
};

static int __init wd_init(void)
{
	int major = register_blkdev(0, "vd"), i, err;

	if (major < 0)
		return major;
	err = request_irq(WIRQ_DISK, wd_irq, 0, "disk", &waiting);	/* add_disk() reads already */
	if (err)
		return err;
	for (i = 0; i < MAX_DISKS; i++) {
		u32 sectors = host_disk_sectors(i);
		struct queue_limits lim = {
			.physical_block_size = PAGE_SIZE,
			.logical_block_size = SECTOR_SIZE,
			.io_min = PAGE_SIZE,
			.io_opt = PAGE_SIZE,
			.features = BLK_FEAT_WRITE_CACHE | BLK_FEAT_FUA,
		};
		struct gendisk *d;

		if (!sectors)
			continue;
		if (!(host_disk_flags(i) & 1)) {
			lim.io_opt = SZ_512K;	/* read twice that ahead: the browser takes nearly as long for a little */
			/* what is discarded reads as zeroes and takes no space on the host */
			lim.max_hw_discard_sectors = UINT_MAX >> SECTOR_SHIFT;
			lim.discard_granularity = PAGE_SIZE;
			lim.max_write_zeroes_sectors = UINT_MAX >> SECTOR_SHIFT;
		}
		d = blk_alloc_disk(&lim, NUMA_NO_NODE);
		if (IS_ERR(d))
			return PTR_ERR(d);
		d->major = major;
		d->first_minor = i * 16;
		d->minors = 16;
		d->fops = &wd_fops;
		d->private_data = (void *)(unsigned long)i;
		snprintf(d->disk_name, sizeof(d->disk_name), "vd%c", 'a' + i);
		set_capacity(d, sectors);
		if (host_disk_flags(i) & 1)
			set_disk_ro(d, 1);
		if (add_disk(d))
			put_disk(d);
		else
			pr_info("vd%c: %u KiB%s\n", 'a' + i, sectors / 2, host_disk_flags(i) & 1 ? ", read-only" : "");
	}
	return 0;
}
device_initcall(wd_init);
