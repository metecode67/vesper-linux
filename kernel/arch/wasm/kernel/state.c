// SPDX-License-Identifier: GPL-2.0
/*
 * Saving the running machine.
 *
 * Linear memory can be copied, but not the WebAssembly stacks.  So before the
 * host takes the copy, every task has to be where it can start again on an
 * empty one:
 *  - programs are in the refrigerator, on their way back to user mode, where
 *    nothing on the stack matters: they start with that way once more;
 *  - threads of the kernel sleep in their main loop, which is entered again.
 * In a loaded machine a task is new to the host, which calls wasm_task_start()
 * for it as for any other; thread.started tells that it is not.
 */
#include <linux/bitmap.h>
#include <linux/cpu.h>
#include <linux/freezer.h>
#include <linux/gfp.h>
#include <linux/jbd2.h>
#include <linux/kthread.h>
#include <linux/memblock.h>
#include <asm/grow.h>
#include <linux/mm.h>
#include <linux/mmzone.h>
#include <linux/sched/debug.h>
#include <linux/sched/idle.h>
#include <linux/sched/signal.h>
#include <linux/sched/task.h>
#include <linux/sched/task_stack.h>
#include <linux/suspend.h>
#include <linux/syscalls.h>
#include <linux/timekeeping.h>
#include <linux/vmalloc.h>
#include <asm/wasm.h>
#include <../kernel/workqueue_internal.h>
#include "../emu/x86cpu.h"

static struct task_struct *saver_task;
static bool wanted;
static unsigned long *free_map;
static char why[96];

/* ------------------------------------------------- going on after loading */

/* What the old stack holds is still linked from elsewhere: leave it, take a new one. */
static noinline void new_stack(struct task_struct *t)
{
	void *s = (void *)__get_free_pages(GFP_ATOMIC | __GFP_ZERO | __GFP_NOFAIL, THREAD_SIZE_ORDER);

	t->stack = s;
	set_task_stack_end_magic(t);
	t->thread.keep_stack = 0;
}

static noinline void __noreturn again_kernel(struct task_struct *t)
{
	__set_current_state(TASK_RUNNING);
	if (t == kthreadd_task)
		kthreadd(NULL);
	if (!strncmp(t->comm, "jbd2/", 5))		/* will be set up anew */
		timer_delete_sync(&((journal_t *)kthread_data(t))->j_commit_timer);
	kthread_exit(((int (*)(void *))kthread_func(t))(kthread_data(t)));
}

/* A task that was there when the machine was saved gets its first turn.  The stack is empty. */
void __noreturn wasm_task_again(struct task_struct *t, struct task_struct *prev)
{
	int __user *tid = t->set_child_tid;

	t->set_child_tid = NULL;
	schedule_tail(prev);
	t->set_child_tid = tid;
	if (is_idle_task(t)) {
		preempt_disable();
		cpu_startup_entry(CPUHP_ONLINE);
	}
	if (t->flags & PF_KTHREAD) {
		if (t->thread.keep_stack) {
			new_stack(t);
			wasm_set_sp((unsigned long)task_pt_regs(t) - 64);
		}
		again_kernel(t);
	}
	t->thread.again = 1;
	set_thread_flag(TIF_SIGPENDING);		/* back to where it was: arch_do_signal_or_restart() */
	x86_user_loop(true);
}

/* ------------------------------------------------- saving */

/* Is every task where wasm_task_again() can deal with it? */
static bool all_quiet(void)
{
	struct task_struct *g, *p;
	const char *what = NULL;

	if (wasm_disk_busy()) {		/* the answers would not come in the loaded machine */
		snprintf(why, sizeof(why), "the disk is at work");
		return false;
	}
	read_lock(&tasklist_lock);
	for_each_process_thread(g, p) {
		unsigned int st = READ_ONCE(p->__state);

		if (p == current || p->exit_state || (st & TASK_DEAD))
			continue;
		if (p->flags & (PF_IO_WORKER | PF_USER_WORKER)) {
			what = "has input or output under way";
		} else if (!(p->flags & PF_KTHREAD)) {
			if (p->thread.started && !(st & TASK_FROZEN))
				what = "does not stop";
		} else if (!p->thread.started) {
			continue;
		} else if (p->flags & PF_WQ_WORKER) {
			struct worker *w = kthread_data(p);

			if (p->on_rq || st != TASK_IDLE || w->current_work)
				what = "is at work";
		} else {
			if (p->on_rq || (!(st & (TASK_FROZEN | TASK_INTERRUPTIBLE)) && st != TASK_IDLE))
				what = "is at work";
			p->thread.keep_stack = !((st & TASK_FROZEN) && p->saved_state == TASK_RUNNING);
		}
		if (what) {
			snprintf(why, sizeof(why), "%s %s", p->comm, what);
			break;
		}
	}
	read_unlock(&tasklist_lock);
	return !what;
}

/* One bit for every page that nobody uses: their contents do not matter. */
static void mark_free_pages_in(unsigned long *map)
{
	struct zone *zone;
	unsigned int order, t;
	struct page *page;

	for_each_populated_zone(zone)
		for_each_migratetype_order(order, t)
			list_for_each_entry(page, &zone->free_area[order].free_list[t], buddy_list)
				bitmap_set(map, page_to_pfn(page), 1UL << order);
	if (arch_held_pages())
		bitmap_set(map, wasm_held_pfn, arch_held_pages());
}

/* -> 0: the copy was taken (or could not be, which the host knows); else a reason is in why[] */
static int save(void)
{
	unsigned int old = freeze_timeout_msecs;
	int err, i;

	freeze_timeout_msecs = 2000;
	snprintf(why, sizeof(why), "a program does not stop");
	err = freeze_processes();
	freeze_timeout_msecs = old;
	if (err)
		return err;
	ksys_sync();
	err = freeze_kernel_threads();
	free_map = err ? NULL : kvzalloc(BITS_TO_LONGS(max_pfn) * sizeof(long), GFP_KERNEL);
	for (i = 0; !err && !all_quiet(); i++) {
		if (i == 100)
			err = -EBUSY;
		schedule_timeout_uninterruptible(1);
	}
	if (!err) {
		drain_all_pages(NULL);
		local_irq_disable();
		if (free_map)
			mark_free_pages_in(free_map);
		host_save(A32(free_map), max_pfn, 0, 0);
		local_irq_enable();
	}
	kvfree(free_map);
	thaw_processes();
	return err;
}

static int saver(void *unused)
{
	int i, err;

	for (;;) {
		set_current_state(TASK_IDLE);
		if (!wanted) {
			schedule();
			continue;
		}
		__set_current_state(TASK_RUNNING);
		wanted = false;
		for (i = 0; (err = save()) && i < 5; i++)	/* somebody between vfork() and exec(), perhaps */
			schedule_timeout_uninterruptible(HZ / 2);
		if (err)
			host_save(0, 0, A32(why), strlen(why));
	}
	return 0;
}

/* The memory is that of a machine in host_save() above.  We are its saver, on a new WebAssembly stack. */
static noinline void __noreturn loaded(void)
{
	u64 ms = (u64)host_wall_ms();
	struct timespec64 now = { .tv_sec = ms / 1000, .tv_nsec = (ms % 1000) * NSEC_PER_MSEC };

	x86_forget_code(max_pfn);
	x86_ask_simd();
	local_irq_enable();
	kvfree(free_map);
	do_settimeofday64(&now);
	thaw_processes();
	saver(NULL);
	BUG();
}
void WASM_EXPORT(wasm_resume)(void);
void WASM_EXPORT(wasm_resume)(void)
{
	wasm_set_sp((unsigned long)task_pt_regs(current) - 64);
	loaded();
}

void wasm_save_state(void)
{
	wanted = true;
	if (saver_task)
		wake_up_process(saver_task);
}

static int __init saver_init(void)
{
	struct task_struct *t = kthread_run(saver, NULL, "ksaved");

	if (!IS_ERR(t))
		saver_task = t;
	return 0;
}
late_initcall(saver_init);
