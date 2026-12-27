// SPDX-License-Identifier: GPL-2.0
/*
 * Tasks.  Every kernel thread of control is a separate WebAssembly stack:
 * host_switch() suspends the calling one (JavaScript Promise Integration)
 * and resumes or starts the next.  We only have to look after `current` and
 * the shadow stack pointer.
 */
#include <linux/sched.h>
#include <linux/sched/debug.h>
#include <linux/sched/task.h>
#include <linux/sched/task_stack.h>
#include <linux/entry-common.h>
#include <linux/ptrace.h>
#include <linux/slab.h>
#include <linux/personality.h>
#include <asm/wasm.h>
#include <asm/ia32.h>
#include <asm/processor.h>
#include <asm/mmu_context.h>
#include "../emu/x86cpu.h"

struct task_struct *__current_task = &init_task;
static struct task_struct *switch_last;

struct task_struct *__switch_to(struct task_struct *prev, struct task_struct *next);
struct task_struct *__switch_to(struct task_struct *prev, struct task_struct *next)
{
	prev->thread.sp = wasm_get_sp();
	switch_last = prev;
	__current_task = next;
	host_switch(A32(prev), A32(next));
	/* somebody switched back to us */
	wasm_set_sp(current->thread.sp);
	return switch_last;
}

/* First code run on a brand new wasm stack. */
void WASM_EXPORT(wasm_task_start)(void);
void WASM_EXPORT(wasm_task_start)(void)
{
	struct task_struct *t = current;

	wasm_set_sp((unsigned long)task_pt_regs(t) - 64);
	if (unlikely(t->thread.started))
		wasm_task_again(t, switch_last);
	t->thread.started = 1;
	schedule_tail(switch_last);
	if (t->thread.kfn) {
		int (*fn)(void *) = t->thread.kfn;

		t->thread.kfn = NULL;
		fn(t->thread.karg);
		/* returns only after a successful kernel_execve() */
	}
	x86_user_loop(true);
}

int copy_thread(struct task_struct *p, const struct kernel_clone_args *args)
{
	struct pt_regs *childregs = task_pt_regs(p);

	p->thread.sp = 0;
	p->thread.started = p->thread.again = p->thread.keep_stack = 0;
	if (args->fn) {
		memset(childregs, 0, sizeof(*childregs));
		p->thread.kfn = args->fn;
		p->thread.karg = args->fn_arg;
		return 0;
	}
	p->thread.kfn = NULL;
	*childregs = *current_pt_regs();
	childregs->ax = 0;
	if (args->stack)
		childregs->sp = args->stack;
	if ((args->flags & CLONE_SETTLS) && in_ia32_syscall())
		return x86_set_thread_area(p, -1, (void __user *)args->tls, false);
	if (args->flags & CLONE_SETTLS) {
		p->thread.fs_base = args->tls;
		p->thread.sel[SEG_FS] = 0;
	}
	return 0;
}

int arch_dup_task_struct(struct task_struct *dst, struct task_struct *src)
{
	x86_fpu_sync(src);
	*dst = *src;
	return 0;
}

void arch_release_task_struct(struct task_struct *tsk)
{
	x86_fpu_forget(tsk);
	host_task_free(A32(tsk));
}

void flush_thread(void)
{
	x86_fpu_reset(current);
	current->thread.fs_base = current->thread.gs_base = 0;
	memset(current->thread.sel, 0, sizeof(current->thread.sel));
	current->thread.sel[SEG_SS] = __USER_DS;
	current->thread.tls_used = 0;
}

void start_thread(struct pt_regs *regs, unsigned long ip, unsigned long sp)
{
	memset(regs, 0, sizeof(*regs));
	regs->ip = ip;
	regs->sp = sp;
	regs->cs = __USER_CS;
	regs->ss = __USER_DS;
	regs->flags = X86_EFLAGS_IF | X86_EFLAGS_FIXED;
	regs->orig_ax = -1;
}

void show_regs(struct pt_regs *r)
{
	show_regs_print_info(KERN_DEFAULT);
	pr_cont("RIP: %016lx RSP: %016lx EFLAGS: %08lx ORIG_RAX: %016lx\n", r->ip, r->sp, r->flags, r->orig_ax);
	printk("RAX: %016lx RBX: %016lx RCX: %016lx\n", r->ax, r->bx, r->cx);
	printk("RDX: %016lx RSI: %016lx RDI: %016lx\n", r->dx, r->si, r->di);
	printk("RBP: %016lx R08: %016lx R09: %016lx\n", r->bp, r->r8, r->r9);
	printk("R10: %016lx R11: %016lx R12: %016lx\n", r->r10, r->r11, r->r12);
	printk("R13: %016lx R14: %016lx R15: %016lx\n", r->r13, r->r14, r->r15);
}

void show_stack(struct task_struct *task, unsigned long *sp, const char *loglvl)
{
	static char buf[4096];
	char *p = buf, *l;
	u32 n;

	if (task && task != current)
		return;
	n = host_backtrace(A32(buf), sizeof(buf) - 1);
	buf[n] = 0;
	printk("%sWasm stack:\n", loglvl);
	while ((l = strsep(&p, "\n")))
		if (*l)
			printk("%s %s\n", loglvl, l);
}

unsigned long arch_align_stack(unsigned long sp)
{
	if (!(current->personality & ADDR_NO_RANDOMIZE) && randomize_va_space)
		sp -= get_random_u32_below(8192);
	return sp & ~0xf;
}
