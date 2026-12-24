// SPDX-License-Identifier: GPL-2.0
/*
 * Memory on demand.  "memstart=512M" on the command line: of all memory only that much is given to the allocator at first.  More
 * follows, in pieces, when what programs use leaves too little; the page cache alone is no reason, it gives way.  Browsers back
 * a page of WebAssembly memory with a real one only when it is touched for the first time, so what is held back here costs the
 * computer nothing.  Programs see all of it as free (mm/show_mem.c): they may count on it.
 *
 * And what the emulator remembers of the programs' code is given back when memory gets really tight.
 */
#include <linux/init.h>
#include <linux/memblock.h>
#include <linux/mm.h>
#include <linux/oom.h>
#include <linux/shrinker.h>
#include <linux/swap.h>
#include <linux/vmstat.h>
#include <asm/grow.h>

void setup_per_zone_wmarks(void);		/* mm/internal.h */

#define PIECE	(64UL << (20 - PAGE_SHIFT))

static DEFINE_SPINLOCK(lock);
static unsigned long start_bytes __initdata;
unsigned long wasm_held_pfn, wasm_held_end;

static int __init early_memstart(char *p)
{
	start_bytes = memparse(p, &p) & PAGE_MASK;
	return 0;
}
early_param("memstart", early_memstart);

/* before anything else is allocated: the boot allocator takes from the top */
void __init wasm_hold_memory(unsigned long end)
{
	if (!start_bytes || start_bytes >= end)
		return;
	wasm_held_pfn = start_bytes >> PAGE_SHIFT;
	wasm_held_end = end >> PAGE_SHIFT;
	memblock_reserve(start_bytes, end - start_bytes);
}

static unsigned long give(unsigned long n)
{
	unsigned long pfn, flags;

	spin_lock_irqsave(&lock, flags);
	pfn = wasm_held_pfn;
	n = min(n, wasm_held_end - pfn);
	wasm_held_pfn += n;
	spin_unlock_irqrestore(&lock, flags);
	if (!n)
		return 0;
	for (unsigned long i = 0; i < n; i++)
		free_reserved_page(pfn_to_page(pfn + i));
	setup_per_zone_wmarks();
	return n;
}

void x86_code_trim(void);		/* emu/interp.c */

static bool tight(unsigned long part)
{
	unsigned long total = totalram_pages(), spare = global_zone_page_state(NR_FREE_PAGES) + global_node_page_state(NR_INACTIVE_FILE) +
		global_node_page_state(NR_ACTIVE_FILE) + global_node_page_state(NR_SLAB_RECLAIMABLE_B);

	return spare < total / part;
}
static unsigned long grow_count(struct shrinker *s, struct shrink_control *c) { return wasm_held_pfn < wasm_held_end ? wasm_held_end - wasm_held_pfn : SHRINK_EMPTY; }
static unsigned long grow_scan(struct shrinker *s, struct shrink_control *c) { return tight(3) ? give(PIECE) ?: SHRINK_STOP : SHRINK_STOP; }

static unsigned long code_count(struct shrinker *s, struct shrink_control *c) { return x86_code_pages > 1000 ? x86_code_pages * 4 : SHRINK_EMPTY; }
static unsigned long code_scan(struct shrinker *s, struct shrink_control *c)
{
	unsigned long n = x86_code_pages;

	if (wasm_held_pfn < wasm_held_end || !tight(8))
		return SHRINK_STOP;
	x86_code_trim();
	return (n - x86_code_pages) * 4 ?: SHRINK_STOP;
}

static int grow_oom(struct notifier_block *nb, unsigned long unused, void *freed)
{
	*(unsigned long *)freed += give(PIECE);
	return NOTIFY_OK;
}
static struct notifier_block grow_oom_nb = { .notifier_call = grow_oom };

static int __init grow_init(void)
{
	struct shrinker *s;

	s = shrinker_alloc(0, "x86-code");
	if (s) {
		s->count_objects = code_count;
		s->scan_objects = code_scan;
		s->seeks = 8;
		s->batch = 1024;
		shrinker_register(s);
	}
	if (wasm_held_pfn == wasm_held_end)
		return 0;
	s = shrinker_alloc(0, "wasm-grow");
	if (s) {
		s->count_objects = grow_count;
		s->scan_objects = grow_scan;
		s->seeks = 1;
		shrinker_register(s);
	}
	return register_oom_notifier(&grow_oom_nb);
}
core_initcall(grow_init);
