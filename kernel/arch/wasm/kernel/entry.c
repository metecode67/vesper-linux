// SPDX-License-Identifier: GPL-2.0
/*
 * The user/kernel boundary.  "Returning to user mode" is calling the x86
 * emulator; it comes back with an exit reason which plays the role of the
 * exception vector.
 */
#include <linux/entry-common.h>
#include <linux/sched/signal.h>
#include <linux/sched/task_stack.h>
#include <linux/syscalls.h>
#include <linux/perf_event.h>
#include <linux/binfmts.h>
#include <asm/syscall.h>
#include <asm/wasm.h>
#include <asm/signal.h>
#include <asm/ldt.h>
#include "../emu/x86cpu.h"
#include "../mm/fault.h"

struct x86_cpu x86 __aligned(16);
static struct task_struct *fpu_owner;	/* whose FP state is live in x86.fpu */
unsigned int x86_elf_hwcap;
static int slice = 200000;		/* instructions per emulator slice */

static_assert(sizeof(struct x86_fpu) <= sizeof(struct x86_fpu_state));
static_assert(offsetof(struct pt_regs, ip) == offsetof(struct x86_cpu, rip));

/* The upper halves of the 256-bit registers are only copied when there is something in them. */
static __always_inline void save_owner(struct task_struct *t)
{
	memcpy(&t->thread.fpu, &x86.fpu, offsetof(struct x86_fpu, ymmh));
	if (unlikely(x86.fpu.upper))
		memcpy(((struct x86_fpu *)&t->thread.fpu)->ymmh, x86.fpu.ymmh, sizeof(x86.fpu.ymmh));
	memcpy(t->thread.sel, x86.sel, sizeof(x86.sel));
}
static __always_inline void load_fpu(const struct x86_fpu *f)
{
	if (unlikely(f->upper))
		memcpy(x86.fpu.ymmh, f->ymmh, sizeof(f->ymmh));
	else
		x86_upper_zero(&x86.fpu);
	memcpy(&x86.fpu, f, offsetof(struct x86_fpu, ymmh));
}
/* FP registers and segment selectors -> thread_struct */
void x86_fpu_sync(struct task_struct *t)
{
	if (fpu_owner == t)
		save_owner(t);
}
void x86_fpu_forget(struct task_struct *t)
{
	if (fpu_owner == t) {
		memcpy(t->thread.sel, x86.sel, sizeof(x86.sel));	/* only the FP state is to go */
		fpu_owner = NULL;
	}
}
/* a base that is set directly belongs to no selector any more */
void x86_clear_sel(int seg)
{
	current->thread.sel[seg] = 0;
	if (fpu_owner == current)
		x86.sel[seg] = 0;
}
void x86_fpu_reload(struct task_struct *t) { x86_fpu_forget(t); }
void x86_fpu_reset(struct task_struct *t)
{
	x86_fpu_forget(t);
	x86_fpu_init_state((struct x86_fpu *)&t->thread.fpu);
}

static void user_trap(struct pt_regs *regs, int sig, int code, unsigned long addr, int nr, long err)
{
	current->thread.trap_nr = nr;
	current->thread.error_code = err;
	if (print_fatal_signals && unhandled_signal(current, sig) && printk_ratelimit())
		pr_info("%s[%d] trap %d ip:%lx sp:%lx error:%lx\n", current->comm,
			task_pid_nr(current), nr, regs->ip, regs->sp, err);
	force_sig_fault(sig, code, (void __user *)addr);
}

static __always_inline void do_syscall(struct pt_regs *regs)
{
	long nr = regs->orig_ax = regs->ax;

	regs->ax = -ENOSYS;
	nr = syscall_enter_from_user_mode(regs, nr);
	if (likely((unsigned long)nr < NR_syscalls))
		regs->ax = sys_call_table[nr](regs);
	else if ((int)nr != -1)
		regs->ax = __x64_sys_ni_syscall(regs);
	syscall_exit_to_user_mode(regs);
}

/* set_thread_area(): the segments that 32-bit code finds its thread data with */
static long set_thread_area(struct user_desc __user *u)
{
	struct thread_struct *t = &current->thread;
	struct user_desc d;
	int n;

	if (copy_from_user(&d, u, sizeof(d)))
		return -EFAULT;
	n = d.entry_number - X86_TLS_MIN;
	if (d.entry_number == -1u) {
		n = ffz(t->tls_used);
		if (n > 2)
			return -ESRCH;
		if (put_user(n + X86_TLS_MIN, &u->entry_number))
			return -EFAULT;
	}
	if (n < 0 || n > 2)
		return -EINVAL;
	x86_fpu_sync(current);
	if ((!d.base_addr && !d.limit) || d.seg_not_present) {
		t->tls_used &= ~(1 << n);
	} else {
		t->tls_used |= 1 << n;
		t->tls_base[n] = d.base_addr;
		if (t->sel[SEG_FS] >> 3 == n + X86_TLS_MIN)
			t->fs_base = d.base_addr;
		if (t->sel[SEG_GS] >> 3 == n + X86_TLS_MIN)
			t->gs_base = d.base_addr;
	}
	x86_fpu_reload(current);
	return 0;
}

/*
 * int $0x80, the system calls of 32-bit Linux.  There are no 32-bit Linux
 * processes, but Wine needs set_thread_area(), and examples of assembly
 * language tend to use the simple ones.
 */
static long do_int80(struct pt_regs *regs)
{
	static const s16 same[][2] = {
		{ 1, __NR_exit }, { 3, __NR_read }, { 4, __NR_write }, { 5, __NR_open }, { 6, __NR_close }, { 20, __NR_getpid },
		{ 24, __NR_getuid }, { 33, __NR_access }, { 37, __NR_kill }, { 45, __NR_brk }, { 252, __NR_exit_group },
	};
	struct pt_regs a = *regs;
	int k;

	if ((u32)regs->ax == 243)
		return set_thread_area((void __user *)(unsigned long)(u32)regs->bx);
	a.di = (u32)regs->bx; a.si = (u32)regs->cx; a.dx = (u32)regs->dx;
	a.r10 = (u32)regs->si; a.r8 = (u32)regs->di; a.r9 = (u32)regs->bp;
	for (k = 0; k < ARRAY_SIZE(same); k++)
		if ((u32)regs->ax == same[k][0])
			return sys_call_table[same[k][1]](&a);
	return -ENOSYS;
}

static void do_exception(struct pt_regs *regs, int why)
{
	regs->orig_ax = -1;
	irqentry_enter_from_user_mode(regs);
	local_irq_enable();
	switch (why) {
	case EXIT_BUDGET:
		break;
	case EXIT_PF:
		current->thread.cr2 = x86.cr2;
		current->thread.error_code = x86.err;
		wasm_user_fault(regs, x86.cr2, x86.err);
		break;
	case EXIT_PREFAULT:
		if (wasm_prefault_code(regs, x86.cr2))
			x86.no_prefault = 1;
		break;
	case EXIT_UD:
		if (print_fatal_signals && printk_ratelimit()) {
			u8 b[12] = { 0 };

			if (copy_from_user(b, (void __user *)regs->ip, sizeof(b))) { }
			pr_info("%s[%d] invalid opcode at %lx: %*ph\n", current->comm,
				task_pid_nr(current), regs->ip, 12, b);
		}
		user_trap(regs, SIGILL, ILL_ILLOPN, regs->ip, 6, 0);
		break;
	case EXIT_DE:
		user_trap(regs, SIGFPE, FPE_INTDIV, regs->ip, 0, 0);
		break;
	case EXIT_BP:
		user_trap(regs, SIGTRAP, SI_KERNEL, 0, 3, 0);
		break;
	case EXIT_DB:
		if (test_thread_flag(TIF_SINGLESTEP) || (regs->flags & FL_TF))
			user_trap(regs, SIGTRAP, TRAP_TRACE, regs->ip, 1, 0);
		break;
	case EXIT_MF:
	case EXIT_XM:
		user_trap(regs, SIGFPE, FPE_FLTINV, regs->ip, why == EXIT_MF ? 16 : 19, 0);
		break;
	case EXIT_AC:
		user_trap(regs, SIGBUS, BUS_ADRALN, regs->ip, 17, 0);
		break;
	case EXIT_INT80:
		x86.gp_err = 0;
		regs->ip += 2;
		regs->ax = do_int80(regs);
		break;
	default:	/* GP, SS, into */
		current->thread.trap_nr = why == EXIT_OF ? 4 : 13;
		current->thread.error_code = x86.gp_err;
		x86.gp_err = 0;
		if (print_fatal_signals && unhandled_signal(current, SIGSEGV) && printk_ratelimit())
			pr_info("%s[%d] general protection ip:%lx sp:%lx\n", current->comm,
				task_pid_nr(current), regs->ip, regs->sp);
		force_sig(SIGSEGV);
		break;
	}
	local_irq_disable();
	irqentry_exit_to_user_mode(regs);
}

static __always_inline int run_user(struct pt_regs *regs)
{
	struct task_struct *t = current;
	int why;

	if (unlikely(fpu_owner != t)) {
		if (fpu_owner)
			save_owner(fpu_owner);
		load_fpu((struct x86_fpu *)&t->thread.fpu);
		memcpy(x86.sel, t->thread.sel, sizeof(x86.sel));
		memcpy(x86.tls_base, t->thread.tls_base, sizeof(x86.tls_base));
		x86.tls_used = t->thread.tls_used;
		fpu_owner = t;
	}
	memcpy(x86.r, regs, 17 * 8);
	if (unlikely(regs->cs == __USER32_CS)) {
		x86.rip = X86_M32 | (u32)regs->ip;
		for (why = 0; why < 8; why++)
			x86.r[why] = (u32)x86.r[why];
	}
	x86_set_eflags(&x86, regs->flags);
	x86.fs_base = t->thread.fs_base;
	x86.gs_base = t->thread.gs_base;
	x86.step = test_thread_flag(TIF_SINGLESTEP) || (regs->flags & FL_TF);

	wasm_irq_enabled = 1;
	why = x86_run(&x86);
	wasm_irq_enabled = 0;

	memcpy(regs, x86.r, 17 * 8);
	regs->cs = __USER_CS;
	if (unlikely(x86_is32(x86.rip))) {
		regs->ip = (u32)x86.rip;
		regs->cs = __USER32_CS;
	}
	regs->flags = x86_get_eflags(&x86);
	t->thread.fs_base = x86.fs_base;	/* there are instructions to change them */
	t->thread.gs_base = x86.gs_base;
	return why;
}

void __noreturn x86_user_loop(bool from_fork)
{
	struct pt_regs *regs = current_pt_regs();
	int why;

	/* finish the syscall (clone, execve) this thread is born from */
	syscall_exit_to_user_mode(regs);

	for (;;) {
		if (x86.budget <= 0) {
			/* Slice over: let time pass, hand the thread back now and then. */
			static double t0;
			double t = host_now_ms();

			if (t - t0 > 2.0 && slice > 20000)
				slice -= slice >> 3;
			else if (t - t0 < 1.0 && slice < 4000000)
				slice += slice >> 3;
			if (wasm_should_yield()) {
				wasm_yield();
				t = host_now_ms();
			}
			t0 = t;
			x86.budget = slice;
			wasm_do_pending_irqs_entry(regs);
			if (read_thread_flags() & EXIT_TO_USER_MODE_WORK) {
				do_exception(regs, EXIT_BUDGET);
				continue;
			}
		}
		why = run_user(regs);
		if (likely(why == EXIT_SYSCALL)) {
			x86.budget -= 200;
			do_syscall(regs);
		} else if (why != EXIT_BUDGET) {
			x86.budget -= 200;
			do_exception(regs, why);
		}
	}
}

/* Device interrupts that arrive while in user mode. */
void wasm_do_pending_irqs_entry(struct pt_regs *regs)
{
	irqentry_state_t st = irqentry_enter(regs);

	wasm_do_pending_irqs();
	irqentry_exit(regs, st);
}

/* No vDSO: a system call is cheap here because it is only a function call. */
int arch_setup_additional_pages(struct linux_binprm *bprm, int uses_interp)
{
	return 0;
}
