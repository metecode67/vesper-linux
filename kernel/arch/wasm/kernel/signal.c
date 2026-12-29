// SPDX-License-Identifier: GPL-2.0
/*
 * x86_64 signal frames: struct rt_sigframe with an FXSAVE image, or an XSAVE
 * image for programs that use AVX or were told of it.
 */
#include <linux/sched.h>
#include <linux/sched/signal.h>
#include <linux/freezer.h>
#include <linux/sched/task_stack.h>
#include <linux/signal.h>
#include <linux/syscalls.h>
#include <linux/entry-common.h>
#include <linux/uaccess.h>
#include <linux/ptrace.h>
#include <asm/ia32.h>
#include <asm/ucontext.h>
#include <asm/sigcontext.h>
#include <asm/syscall.h>
#include "../emu/x86cpu.h"

struct rt_sigframe {
	char __user *pretcode;
	struct ucontext uc;
	struct siginfo info;
	/* fp state follows */
};
#define FXSIZE 512
#define SW_BYTES 464		/* in the FXSAVE image: struct _fpx_sw_bytes */
#define FPU ((struct x86_fpu *)&current->thread.fpu)

u32 x86_frame_size(void)
{
	return unlikely(FPU->upper || current->thread.v3) ? X86_FRAME_MAX : FXSIZE;
}
void x86_frame_save(void *buf, u32 size)
{
	if (likely(size == FXSIZE)) {
		x86_fxsave(FPU, buf);
		return;
	}
	memset(buf, 0, X86_FRAME_MAX);
	x86_xsave(FPU, buf, X86_XFEATURES);
	*(struct _fpx_sw_bytes *)(buf + SW_BYTES) = (struct _fpx_sw_bytes) {
		.magic1 = FP_XSTATE_MAGIC1, .extended_size = X86_FRAME_MAX,
		.xfeatures = X86_XFEATURES, .xstate_size = X86_XSAVE_SIZE,
	};
	*(u32 *)(buf + X86_XSAVE_SIZE) = FP_XSTATE_MAGIC2;
}
/* The upper halves come back from there, or are zero if the frame has none. */
void x86_frame_upper(const void *fx, const void __user *from)
{
	const struct _fpx_sw_bytes *sw = fx + SW_BYTES;
	u8 b[X86_FRAME_MAX] __aligned(8);

	if (unlikely(sw->magic1 == FP_XSTATE_MAGIC1 && sw->extended_size == sizeof(b) && sw->xstate_size == X86_XSAVE_SIZE) &&
	    !copy_from_user(b + FXSIZE, from + FXSIZE, sizeof(b) - FXSIZE) && *(u32 *)(b + X86_XSAVE_SIZE) == FP_XSTATE_MAGIC2) {
		memcpy(b + 24, fx + 24, 8);	/* MXCSR goes with them */
		x86_xrstor(FPU, b, 4);
	} else
		x86_upper_zero(FPU);
}

/* flags sigreturn may change */
#define FIX_EFLAGS (FL_AC | FL_OF | FL_DF | FL_TF | FL_SF | FL_ZF | FL_AF | FL_PF | FL_CF | FL_RF)

static int setup_frame(struct ksignal *ksig, struct pt_regs *regs, sigset_t *set)
{
	struct rt_sigframe __user *frame;
	unsigned long sp = regs->sp, fp;
	bool onstack = on_sig_stack(sp), entering = false;
	struct sigcontext_64 sc = { 0 };
	u8 fx[X86_FRAME_MAX] __aligned(8);
	u32 size;

	x86_fpu_sync(current);
	size = x86_frame_size();

	sp -= 128;		/* red zone */
	if ((ksig->ka.sa.sa_flags & SA_ONSTACK) && sas_ss_flags(regs->sp) == 0) {
		sp = current->sas_ss_sp + current->sas_ss_size;
		entering = true;
	}
	fp = round_down(sp - size, 64);
	sp = round_down(fp - sizeof(*frame), 16) - 8;
	if ((onstack || entering) && !__on_sig_stack(sp))
		return -EFAULT;
	frame = (void __user *)sp;
	if (!access_ok(frame, fp + size - sp))
		return -EFAULT;

	x86_frame_save(fx, size);
	if (copy_to_user((void __user *)fp, fx, size))
		return -EFAULT;
	if (!(ksig->ka.sa.sa_flags & SA_RESTORER))
		return -EFAULT;

	sc.r8 = regs->r8; sc.r9 = regs->r9; sc.r10 = regs->r10; sc.r11 = regs->r11;
	sc.r12 = regs->r12; sc.r13 = regs->r13; sc.r14 = regs->r14; sc.r15 = regs->r15;
	sc.di = regs->di; sc.si = regs->si; sc.bp = regs->bp; sc.bx = regs->bx;
	sc.dx = regs->dx; sc.ax = regs->ax; sc.cx = regs->cx; sc.sp = regs->sp;
	sc.ip = regs->ip; sc.flags = regs->flags; sc.cs = regs->cs; sc.ss = regs->ss;
	sc.fs = current->thread.sel[SEG_FS]; sc.gs = current->thread.sel[SEG_GS];
	sc.err = current->thread.error_code; sc.trapno = current->thread.trap_nr;
	sc.oldmask = set->sig[0]; sc.cr2 = current->thread.cr2;
	sc.fpstate = fp;

	if (put_user(ksig->ka.sa.sa_restorer, (__sigrestore_t __user *)&frame->pretcode) ||
	    put_user(UC_SIGCONTEXT_SS | UC_STRICT_RESTORE_SS | (size == FXSIZE ? 0 : UC_FP_XSTATE), &frame->uc.uc_flags) ||
	    put_user(0, (unsigned long __user *)&frame->uc.uc_link) ||
	    __save_altstack(&frame->uc.uc_stack, regs->sp) ||
	    copy_to_user(&frame->uc.uc_mcontext, &sc, sizeof(sc)) ||
	    copy_to_user(&frame->uc.uc_sigmask, set, sizeof(*set)))
		return -EFAULT;
	if ((ksig->ka.sa.sa_flags & SA_SIGINFO) && copy_siginfo_to_user(&frame->info, &ksig->info))
		return -EFAULT;

	regs->di = ksig->sig;
	regs->ax = 0;
	regs->si = (unsigned long)&frame->info;
	regs->dx = (unsigned long)&frame->uc;
	regs->ip = (unsigned long)ksig->ka.sa.sa_handler;
	regs->sp = (unsigned long)frame;
	regs->cs = __USER_CS;
	regs->ss = __USER_DS;
	return 0;
}

static void handle_signal(struct ksignal *ksig, struct pt_regs *regs)
{
	bool stepping;
	int failed;

	if (syscall_get_nr(current, regs) != -1) {
		switch (syscall_get_error(current, regs)) {
		case -ERESTART_RESTARTBLOCK:
		case -ERESTARTNOHAND:
			regs->ax = -EINTR;
			break;
		case -ERESTARTSYS:
			if (!(ksig->ka.sa.sa_flags & SA_RESTART)) {
				regs->ax = -EINTR;
				break;
			}
			fallthrough;
		case -ERESTARTNOINTR:
			regs->ax = regs->orig_ax;
			regs->ip -= 2;
			break;
		}
	}
	stepping = test_thread_flag(TIF_SINGLESTEP);
	if (stepping)
		user_disable_single_step(current);
	rseq_signal_deliver(ksig, regs);
	if (unlikely(ksig->ka.sa.sa_flags & SA_IA32_ABI))
		failed = ia32_setup_frame(ksig, regs, sigmask_to_save());
	else
		failed = setup_frame(ksig, regs, sigmask_to_save());
	if (!failed)
		regs->flags &= ~(FL_DF | FL_RF | FL_TF);
	signal_setup_done(failed, ksig, stepping);
}

void arch_do_signal_or_restart(struct pt_regs *regs)
{
	/* On the way out of the refrigerator nobody was sent a signal, so no system call may tell of one. */
	bool frozen = pm_freezing || current->thread.again;
	struct ksignal ksig;

	current->thread.again = 0;
	if (get_signal(&ksig)) {
		handle_signal(&ksig, regs);
		return;
	}
	if (syscall_get_nr(current, regs) != -1) {
		switch (syscall_get_error(current, regs)) {
		case -EINTR:
			if (!frozen)
				break;
			fallthrough;
		case -ERESTARTNOHAND:
		case -ERESTARTSYS:
		case -ERESTARTNOINTR:
			regs->ax = regs->orig_ax;
			regs->ip -= 2;
			break;
		case -ERESTART_RESTARTBLOCK:
			regs->ax = in_ia32_syscall() ? __NR_ia32_restart_syscall : __NR_restart_syscall;
			regs->ip -= 2;
			break;
		}
	}
	restore_saved_sigmask();
}

SYSCALL_DEFINE0(rt_sigreturn)
{
	struct pt_regs *regs = current_pt_regs();
	struct rt_sigframe __user *frame = (void __user *)(regs->sp - sizeof(long));
	struct sigcontext_64 sc;
	sigset_t set;

	current->restart_block.fn = do_no_restart_syscall;
	if (!access_ok(frame, sizeof(*frame)) ||
	    copy_from_user(&set, &frame->uc.uc_sigmask, sizeof(set)) ||
	    copy_from_user(&sc, &frame->uc.uc_mcontext, sizeof(sc)))
		goto bad;
	set_current_blocked(&set);

	regs->r8 = sc.r8; regs->r9 = sc.r9; regs->r10 = sc.r10; regs->r11 = sc.r11;
	regs->r12 = sc.r12; regs->r13 = sc.r13; regs->r14 = sc.r14; regs->r15 = sc.r15;
	regs->di = sc.di; regs->si = sc.si; regs->bp = sc.bp; regs->bx = sc.bx;
	regs->dx = sc.dx; regs->ax = sc.ax; regs->cx = sc.cx; regs->sp = sc.sp;
	regs->ip = sc.ip;
	regs->cs = (sc.cs | 3) == __USER32_CS ? __USER32_CS : __USER_CS;
	regs->flags = (regs->flags & ~FIX_EFLAGS) | (sc.flags & FIX_EFLAGS);
	regs->orig_ax = -1;

	if (sc.fpstate) {
		u8 fx[FXSIZE] __aligned(8);

		if (copy_from_user(fx, (void __user *)sc.fpstate, FXSIZE))
			goto bad;
		x86_fxrstor(FPU, fx);
		x86_frame_upper(fx, (void __user *)sc.fpstate);
		x86_fpu_reload(current);
	} else {
		x86_fpu_reset(current);
	}
	if (restore_altstack(&frame->uc.uc_stack))
		goto bad;
	return regs->ax;
bad:
	force_sig(SIGSEGV);
	return 0;
}
