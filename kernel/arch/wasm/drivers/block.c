// SPDX-License-Identifier: GPL-2.0
/* Disks kept by the host: /dev/vda, /dev/vdb, ...  Transfers are synchronous, only
 * flushes take time: they wait until the browser has stored the disk. */
#include <linux/blkdev.h>
#include <linux/bio.h>
#include <linux/init.h>
#include <linux/interrupt.h>
#include <asm/wasm.h>

#define MAX_DISKS 8

/* Flushes that wait.  Their data is transferred, so bi_sector is free to hold the ticket. */
static struct bio_list waiting;

static irqreturn_t wd_irq(int irq, void *d)
{
	struct bio_list todo;
	unsigned long flags;
	struct bio *bio;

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

static void wd_submit_bio(struct bio *bio)
{
	u32 disk = (unsigned long)bio->bi_bdev->bd_disk->private_data;
	double sector = bio->bi_iter.bi_sector;
	struct bio_vec bv;
	struct bvec_iter it;

	if (bio_op(bio) == REQ_OP_READ || bio_op(bio) == REQ_OP_WRITE) {
		bio_for_each_segment(bv, bio, it) {
			if (host_disk_rw(disk, op_is_write(bio_op(bio)), sector,
					 A32(page_address(bv.bv_page) + bv.bv_offset), bv.bv_len)) {
				bio_io_error(bio);
				return;
			}
			sector += bv.bv_len >> SECTOR_SHIFT;
		}
	}
	if (bio_op(bio) == REQ_OP_DISCARD || bio_op(bio) == REQ_OP_WRITE_ZEROES)
		host_disk_discard(disk, sector, bio_sectors(bio));
	/*
	 * The host stores all changes up to now in one step, never some of
	 * them, so one flush behind the data does for the one before it, too.
	 */
	if (bio->bi_opf & (REQ_PREFLUSH | REQ_FUA)) {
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

static const struct block_device_operations wd_fops = {
	.owner = THIS_MODULE,
	.submit_bio = wd_submit_bio,
};

static int __init wd_init(void)
{
	int major = register_blkdev(0, "vd"), i;

	if (major < 0)
		return major;
	for (i = 0; i < MAX_DISKS; i++) {
		u32 sectors = host_disk_sectors(i);
		struct queue_limits lim = {
			.physical_block_size = PAGE_SIZE,
			.logical_block_size = SECTOR_SIZE,
			.io_min = PAGE_SIZE,
			.io_opt = PAGE_SIZE,
			.features = BLK_FEAT_WRITE_CACHE | BLK_FEAT_FUA | BLK_FEAT_SYNCHRONOUS,
		};
		struct gendisk *d;

		if (!sectors)
			continue;
		if (!(host_disk_flags(i) & 1)) {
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
	return request_irq(WIRQ_DISK, wd_irq, 0, "disk", &waiting);
}
device_initcall(wd_init);
