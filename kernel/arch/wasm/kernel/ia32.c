// SPDX-License-Identifier: GPL-2.0
/*
 * 32-bit Linux programs: what a kernel for x86_64 calls IA32 emulation.  The
 * emulator knows 32-bit code anyway, because Wine needs it within its 64-bit
 * processes; this is what makes processes of it.
 *
 * - The program: fs/compat_binfmt_elf.c loads it.  TIF_ADDR32 limits its
 *   addresses to 4 GiB, TS_COMPAT is set during a system call with int $0x80,
 *   which makes the kernel expect the structures of i386.
 * - The system calls: the table is that of arch/x86.  All handlers read their
 *   arguments from where x86_64 has them, so there is one copy of each and
 *   x86_int80() moves the registers.
 * - Signal frames, thread areas and the registers for ptrace, in the layouts
 *   of i386.
 *
 * There is no vDSO, and so no AT_SYSINFO: C libraries use int $0x80 then.
 */
#include <linux/compat.h>
#include <linux/entry-common.h>
#include <linux/elf.h>
#include <linux/mm.h>
#include <linux/mman.h>
#include <linux/prctl.h>
#include <linux/ptrace.h>
#include <linux/regset.h>
#include <linux/sched/signal.h>
#include <linux/sched/task_stack.h>
#include <linux/syscalls.h>
#include <linux/uaccess.h>
#include <asm/ia32.h>
#include <asm/ldt.h>
#include <asm/prctl.h>
#include <asm/syscall.h>
#include <asm/ucontext.h>
#include <asm/user32.h>
#include "../emu/x86cpu.h"

/* ------------------------------------------------------- starting a program */

void set_personality_64bit(void)
{
	clear_thread_flag(TIF_ADDR32);
	current_thread_info()->status &= ~TS_COMPAT;
	task_pt_regs(current)->orig_ax = __NR_execve;
	current->personality &= ~READ_IMPLIES_EXEC;
}

void set_personality_ia32(void)
{
	set_thread_flag(TIF_ADDR32);
	current_thread_info()->status |= TS_COMPAT;	/* until x86_user_loop() goes to user mode */
	task_pt_regs(current)->orig_ax = __NR_ia32_execve;
}

void compat_start_thread(struct pt_regs *regs, u32 ip, u32 sp)
{
	start_thread(regs, ip, sp);
	regs->cs = __USER32_CS;
	current->thread.sel[SEG_DS] = current->thread.sel[SEG_ES] = __USER_DS;
}

/* ------------------------------------------------------------ thread areas */

/* Segments whose base is changed under them.  A real processor would load them again. */
static void tls_changed(struct thread_struct *t, int n)
{
	if (t->sel[SEG_FS] >> 3 == n + X86_TLS_MIN)
		t->fs_base = t->tls_base[n];
	if (t->sel[SEG_GS] >> 3 == n + X86_TLS_MIN)
		t->gs_base = t->tls_base[n];
}

/* n: the entry of the GDT, or -1 for the one that u names; find: it may ask for a free one with -1, too */
long x86_set_thread_area(struct task_struct *p, int n, struct user_desc __user *u, bool find)
{
	struct thread_struct *t = &p->thread;
	struct user_desc d;

	if (copy_from_user(&d, u, sizeof(d)))
		return -EFAULT;
	if (n == -1)
		n = d.entry_number;
	if (n == -1 && find) {
		n = ffz(t->tls_used);
		if (n > 2)
			return -ESRCH;
		n += X86_TLS_MIN;
		if (put_user(n, &u->entry_number))
			return -EFAULT;
	}
	n -= X86_TLS_MIN;
	if (n < 0 || n > 2)
		return -EINVAL;
	x86_fpu_sync(p);
	if ((!d.base_addr && !d.limit) || d.seg_not_present) {
		t->tls_used &= ~(1 << n);
	} else {
		t->tls_used |= 1 << n;
		t->tls_base[n] = d.base_addr;
		tls_changed(t, n);
	}
	x86_fpu_reload(p);
	return 0;
}

static long get_thread_area(struct task_struct *p, int n, struct user_desc __user *u)
{
	struct user_desc d = { 0 };

	if (n == -1 && get_user(n, &u->entry_number))
		return -EFAULT;
	d.entry_number = n;
	n -= X86_TLS_MIN;
	if (n < 0 || n > 2)
		return -EINVAL;
	if (p->thread.tls_used >> n & 1) {	/* the emulator knows no other kind */
		d.base_addr = p->thread.tls_base[n];
		d.limit = 0xfffff;
		d.seg_32bit = d.limit_in_pages = d.useable = 1;
	} else {
		d.read_exec_only = d.seg_not_present = 1;
	}
	return copy_to_user(u, &d, sizeof(d)) ? -EFAULT : 0;
}

SYSCALL_DEFINE1(set_thread_area, struct user_desc __user *, u)
{
	return x86_set_thread_area(current, -1, u, true);
}
SYSCALL_DEFINE1(get_thread_area, struct user_desc __user *, u)
{
	return get_thread_area(current, -1, u);
}

/* ------------------------------------------------------------ system calls */

COMPAT_SYSCALL_DEFINE2(arch_prctl, int, option, unsigned long, arg2)
{
	return option == ARCH_GET_CPUID ? 1 : -EINVAL;
}

#define __SYSCALL_WITH_COMPAT(nr, native, compat)	__SYSCALL(nr, compat)
#define __SYSCALL_NORETURN				__SYSCALL
#define __SYSCALL_COMPAT_NORETURN			__SYSCALL_WITH_COMPAT
#define __SYSCALL(nr, sym) extern long __x64_##sym(const struct pt_regs *);
#include <asm/syscalls_32.h>
#undef __SYSCALL

/* A 64-bit program that asks with int $0x80 has to get an address that fits into the answer. */
extern long __x64_sys_mmap(const struct pt_regs *);
static long mmap_low(const struct pt_regs *a)
{
	struct pt_regs b = *a;

	if (test_thread_flag(TIF_ADDR32))
		return __x64_sys_mmap_pgoff(a);
	b.r10 |= MAP_32BIT;
	b.r9 <<= PAGE_SHIFT;
	return __x64_sys_mmap(&b);
}

/* the first mmap(), with its arguments in memory */
static long old_mmap(const struct pt_regs *a)
{
	struct pt_regs b;
	u32 v[6];

	if (copy_from_user(v, (void __user *)a->di, sizeof(v)))
		return -EFAULT;
	if (v[5] & ~PAGE_MASK)
		return -EINVAL;
	b.di = v[0]; b.si = v[1]; b.dx = v[2]; b.r10 = v[3]; b.r8 = (int)v[4]; b.r9 = v[5] >> PAGE_SHIFT;
	return mmap_low(&b);
}

#define __SYSCALL(nr, sym) [nr] = __x64_##sym,
static const sys_call_ptr_t ia32_sys_call_table[IA32_NR_syscalls] = {
#include <asm/syscalls_32.h>
	[__NR_ia32_mmap] = old_mmap,
	[__NR_ia32_mmap2] = mmap_low,
	[__NR_ia32_prctl] = wasm_prctl,
};

void x86_int80(struct pt_regs *regs)
{
	struct pt_regs a;
	long nr;

	regs->ip += 2;
	regs->orig_ax = (u32)regs->ax;
	regs->ax = -ENOSYS;
	current_thread_info()->status |= TS_COMPAT;
	nr = syscall_enter_from_user_mode(regs, (int)regs->orig_ax);
	if (likely((u32)nr < IA32_NR_syscalls)) {
		a.di = (u32)regs->bx; a.si = (u32)regs->cx; a.dx = (u32)regs->dx;
		a.r10 = (u32)regs->si; a.r8 = (u32)regs->di; a.r9 = (u32)regs->bp;
		regs->ax = ia32_sys_call_table[nr](&a);
	}
	syscall_exit_to_user_mode(regs);
	current_thread_info()->status &= ~TS_COMPAT;
}

/* ----------------------------------------------------- floating point state */

/*
 * FXSAVE's picture has one bit for each register whether it is in use, FSAVE's
 * two that tell what is in it.
 */
static u32 twd_to_fsave(const struct user32_fxsr_struct *fx)
{
	u32 top = fx->swd >> 11 & 7, tags = 0, i;

	for (i = 0; i < 8; i++) {
		const u32 *st = (const u32 *)&fx->st_space[((i - top) & 7) * 4];
		u32 exp = st[2] & 0x7fff, tag;

		if (!(fx->twd >> i & 1))
			tag = 3;
		else if (exp == 0x7fff || (exp && !(st[1] >> 31)))
			tag = 2;
		else if (exp)
			tag = 0;
		else
			tag = st[0] | st[1] ? 2 : 1;
		tags |= tag << 2 * i;
	}
	return tags;
}

static void fx_to_fsave(struct user_i387_ia32_struct *f, const struct user32_fxsr_struct *fx, u32 cs, u32 ds)
{
	int i;

	f->cwd = fx->cwd | 0xffff0000;
	f->swd = fx->swd | 0xffff0000;
	f->twd = twd_to_fsave(fx) | 0xffff0000;
	f->fip = fx->fip;
	f->fcs = cs | (u32)fx->fop << 16;
	f->foo = fx->foo;
	f->fos = ds | 0xffff0000;
	for (i = 0; i < 8; i++)
		memcpy((u8 *)f->st_space + 10 * i, &fx->st_space[4 * i], 10);
}

static void fsave_to_fx(struct user32_fxsr_struct *fx, const struct user_i387_ia32_struct *f)
{
	int i;

	fx->cwd = f->cwd;
	fx->swd = f->swd;
	fx->twd = 0;
	for (i = 0; i < 8; i++)
		fx->twd |= ((f->twd >> 2 * i & 3) != 3) << i;
	fx->fop = f->fcs >> 16;
	fx->fip = f->fip;
	fx->fcs = 0;
	fx->foo = f->foo;
	fx->fos = 0;
	for (i = 0; i < 8; i++)
		memcpy(&fx->st_space[4 * i], (const u8 *)f->st_space + 10 * i, 10);
}

/* ----------------------------------------------------------------- signals */

struct sigframe_ia32 {
	u32			pretcode;
	int			sig;
	struct sigcontext_32	sc;
	struct _fpstate_32	unused;
	u32			extramask;
	char			retcode[8];
};
struct rt_sigframe_ia32 {
	u32			pretcode;
	int			sig;
	u32			pinfo, puc;
	compat_siginfo_t	info;
	struct ucontext_ia32	uc;
	char			retcode[8];
};
static_assert(sizeof(struct user_i387_ia32_struct) + 4 == offsetof(struct _fpstate_32, _fxsr_env));
static_assert(sizeof(struct user32_fxsr_struct) == 512);
static_assert(offsetof(struct rt_sigframe_ia32, uc) == 16 + 128);

#define FIX_EFLAGS (FL_AC | FL_OF | FL_DF | FL_TF | FL_SF | FL_ZF | FL_AF | FL_PF | FL_CF | FL_RF)

/* handlers that were installed with int $0x80 want a frame of i386 */
void sigaction_compat_abi(struct k_sigaction *act, struct k_sigaction *oact)
{
	if (act && in_ia32_syscall())
		act->sa.sa_flags |= SA_IA32_ABI;
}

/*
 * The way back from a handler without SA_RESTORER, which the C libraries give
 * and an assembler program may not: a page with the code, made when needed.
 */
static const u8 ret_code[] = { 0x58, 0xb8, __NR_ia32_sigreturn, 0, 0, 0, 0xcd, 0x80 };	/* pop %eax; mov $..,%eax; int $0x80 */
static const u8 rt_ret_code[] = { 0xb8, __NR_ia32_rt_sigreturn, 0, 0, 0, 0xcd, 0x80 };
#define RT_RET 32

static unsigned long ret_page(void)
{
	static struct page *pages[2];
	static const struct vm_special_mapping map = { .name = "[sigreturn]", .pages = pages };
	struct mm_struct *mm = current->mm;
	struct vm_area_struct *vma;
	unsigned long va;

	if (mm->context.vdso)
		return mm->context.vdso;
	if (!pages[0]) {
		struct page *p = alloc_page(GFP_KERNEL | __GFP_ZERO);

		if (!p)
			return 0;
		memcpy(page_address(p), ret_code, sizeof(ret_code));
		memcpy(page_address(p) + RT_RET, rt_ret_code, sizeof(rt_ret_code));
		pages[0] = p;
	}
	if (mmap_write_lock_killable(mm))
		return 0;
	va = get_unmapped_area(NULL, 0, PAGE_SIZE, 0, 0);
	if (!IS_ERR_VALUE(va)) {
		vma = _install_special_mapping(mm, va, PAGE_SIZE, VM_READ | VM_EXEC | VM_MAYREAD | VM_MAYEXEC, &map);
		if (!IS_ERR(vma))
			mm->context.vdso = va;
	}
	mmap_write_unlock(mm);
	return mm->context.vdso;
}

int ia32_setup_frame(struct ksignal *ksig, struct pt_regs *regs, sigset_t *set)
{
	struct thread_struct *t = &current->thread;
	bool rt = ksig->ka.sa.sa_flags & SA_SIGINFO, onstack = on_sig_stack(regs->sp), entering = false;
	unsigned long sp = regs->sp, fp, back;
	compat_sigset_t set32 = { { set->sig[0], set->sig[0] >> 32 } };
	struct { struct user_i387_ia32_struct f; u16 status, magic; struct user32_fxsr_struct fx; u8 more[X86_FRAME_MAX - 512]; } s;
	struct sigcontext_32 sc = { 0 };
	u32 size;

	x86_fpu_sync(current);
	size = x86_frame_size();

	if ((ksig->ka.sa.sa_flags & SA_ONSTACK) && sas_ss_flags(sp) == 0) {
		sp = current->sas_ss_sp + current->sas_ss_size;
		entering = true;
	}
	fp = round_down(sp - size, 64) - offsetof(typeof(s), fx);
	size += offsetof(typeof(s), fx);
	sp = fp - (rt ? sizeof(struct rt_sigframe_ia32) : sizeof(struct sigframe_ia32));
	sp = ((sp + 4) & -16) - 4;
	if ((onstack || entering) && !__on_sig_stack(sp))
		return -EFAULT;
	if (!access_ok((void __user *)sp, fp + size - sp))
		return -EFAULT;

	x86_fpu_forget(current);
	memset(&s, 0, size);
	x86_frame_save(&s.fx, size - offsetof(typeof(s), fx));
	fx_to_fsave(&s.f, &s.fx, regs->cs, t->sel[SEG_DS]);
	s.status = s.fx.swd;
	if (copy_to_user((void __user *)fp, &s, size))
		return -EFAULT;

	if (ksig->ka.sa.sa_flags & SA_RESTORER)
		back = (unsigned long)ksig->ka.sa.sa_restorer;
	else if ((back = ret_page()))
		back += rt ? RT_RET : 0;
	else
		return -EFAULT;

	sc.gs = t->sel[SEG_GS]; sc.fs = t->sel[SEG_FS]; sc.es = t->sel[SEG_ES]; sc.ds = t->sel[SEG_DS];
	sc.di = regs->di; sc.si = regs->si; sc.bp = regs->bp; sc.sp = sc.sp_at_signal = regs->sp;
	sc.bx = regs->bx; sc.dx = regs->dx; sc.cx = regs->cx; sc.ax = regs->ax;
	sc.trapno = t->trap_nr; sc.err = t->error_code; sc.cr2 = t->cr2;
	sc.ip = regs->ip; sc.cs = regs->cs; sc.flags = regs->flags; sc.ss = regs->ss;
	sc.fpstate = fp; sc.oldmask = set32.sig[0];

	if (rt) {
		struct rt_sigframe_ia32 __user *f = (void __user *)sp;

		if (put_user((u32)back, &f->pretcode) || put_user(ksig->sig, &f->sig) ||
		    put_user(ptr_to_compat(&f->info), &f->pinfo) || put_user(ptr_to_compat(&f->uc), &f->puc) ||
		    copy_siginfo_to_user32(&f->info, &ksig->info) ||
		    put_user(size < sizeof(s) ? 0 : UC_FP_XSTATE, &f->uc.uc_flags) || put_user(0, &f->uc.uc_link) ||
		    __compat_save_altstack(&f->uc.uc_stack, regs->sp) ||
		    copy_to_user(&f->uc.uc_mcontext, &sc, sizeof(sc)) ||
		    copy_to_user(&f->uc.uc_sigmask, &set32, sizeof(set32)) ||
		    copy_to_user(f->retcode, rt_ret_code, sizeof(rt_ret_code)))	/* debuggers look for it */
			return -EFAULT;
		regs->dx = (u32)ptr_to_compat(&f->info);
		regs->cx = (u32)ptr_to_compat(&f->uc);
	} else {
		struct sigframe_ia32 __user *f = (void __user *)sp;

		if (put_user((u32)back, &f->pretcode) || put_user(ksig->sig, &f->sig) ||
		    copy_to_user(&f->sc, &sc, sizeof(sc)) || put_user(set32.sig[1], &f->extramask) ||
		    copy_to_user(f->retcode, ret_code, sizeof(ret_code)))
			return -EFAULT;
		regs->dx = regs->cx = 0;
	}
	regs->sp = sp;
	regs->ip = (u32)(unsigned long)ksig->ka.sa.sa_handler;
	regs->ax = ksig->sig;			/* for -mregparm=3 */
	regs->cs = __USER32_CS;
	regs->ss = __USER_DS;
	t->sel[SEG_DS] = t->sel[SEG_ES] = __USER_DS;
	return 0;
}

static u64 seg_base(struct thread_struct *t, u16 sel)
{
	int n = (sel >> 3) - X86_TLS_MIN;

	return n >= 0 && n < 3 && (t->tls_used >> n & 1) ? t->tls_base[n] : 0;
}

static bool restore_context(struct pt_regs *regs, struct sigcontext_32 __user *usc)
{
	struct thread_struct *t = &current->thread;
	struct sigcontext_32 sc;

	current->restart_block.fn = do_no_restart_syscall;
	if (copy_from_user(&sc, usc, sizeof(sc)))
		return false;
	regs->bx = sc.bx; regs->cx = sc.cx; regs->dx = sc.dx; regs->si = sc.si; regs->di = sc.di;
	regs->bp = sc.bp; regs->ax = sc.ax; regs->sp = sc.sp; regs->ip = sc.ip;
	regs->cs = (sc.cs | 3) == __USER32_CS ? __USER32_CS : __USER_CS;
	regs->flags = (regs->flags & ~FIX_EFLAGS) | (sc.flags & FIX_EFLAGS);
	regs->orig_ax = -1;

	x86_fpu_sync(current);
	x86_fpu_forget(current);
	if (sc.gs != t->sel[SEG_GS])
		t->gs_base = seg_base(t, sc.gs);
	if (sc.fs != t->sel[SEG_FS])
		t->fs_base = seg_base(t, sc.fs);
	t->sel[SEG_GS] = sc.gs; t->sel[SEG_FS] = sc.fs; t->sel[SEG_DS] = sc.ds; t->sel[SEG_ES] = sc.es;

	if (sc.fpstate) {
		struct { struct user_i387_ia32_struct f; u16 status, magic; struct user32_fxsr_struct fx; } s;
		struct user32_fxsr_struct now;
		void __user *fp = compat_ptr(sc.fpstate);

		if (copy_from_user(&s, fp, offsetof(typeof(s), fx)))
			return false;
		x86_fxsave((struct x86_fpu *)&t->fpu, &now);	/* xmm8 and up are not in the frame */
		if (s.magic == X86_FXSR_MAGIC) {
			if (copy_from_user(&s.fx, fp + offsetof(typeof(s), fx), sizeof(s.fx)))
				return false;
			memcpy(now.xmm_space, s.fx.xmm_space, sizeof(now.xmm_space));
			now.mxcsr = s.fx.mxcsr;
		} else {
			memset(&s.fx, 0, sizeof(s.fx));
		}
		fsave_to_fx(&now, &s.f);
		x86_fxrstor((struct x86_fpu *)&t->fpu, &now);
		x86_frame_upper(&s.fx, fp + offsetof(typeof(s), fx));
	} else {
		x86_fpu_reset(current);
	}
	return true;
}

COMPAT_SYSCALL_DEFINE0(sigreturn)
{
	struct pt_regs *regs = current_pt_regs();
	struct sigframe_ia32 __user *f = (void __user *)(regs->sp - 8);
	compat_sigset_t s;
	sigset_t set;

	if (!access_ok(f, sizeof(*f)) || get_user(s.sig[0], &f->sc.oldmask) || get_user(s.sig[1], &f->extramask))
		goto bad;
	set.sig[0] = s.sig[0] | (u64)s.sig[1] << 32;
	set_current_blocked(&set);
	if (restore_context(regs, &f->sc))
		return regs->ax;
bad:
	force_sig(SIGSEGV);
	return 0;
}

COMPAT_SYSCALL_DEFINE0(rt_sigreturn)
{
	struct pt_regs *regs = current_pt_regs();
	struct rt_sigframe_ia32 __user *f = (void __user *)(regs->sp - 4);
	sigset_t set;

	if (!access_ok(f, sizeof(*f)) || get_compat_sigset(&set, &f->uc.uc_sigmask))
		goto bad;
	set_current_blocked(&set);
	if (restore_context(regs, &f->uc.uc_mcontext) && !compat_restore_altstack(&f->uc.uc_stack))
		return regs->ax;
bad:
	force_sig(SIGSEGV);
	return 0;
}

/* ------------------------------------------------------ ptrace, core dumps */

static void get_regs32(struct task_struct *t, struct user_regs_struct32 *u)
{
	struct pt_regs *r = task_pt_regs(t);
	u16 *sel = t->thread.sel;

	x86_fpu_sync(t);
	*u = (struct user_regs_struct32) {
		.ebx = r->bx, .ecx = r->cx, .edx = r->dx, .esi = r->si, .edi = r->di, .ebp = r->bp, .eax = r->ax,
		.ds = sel[SEG_DS], .es = sel[SEG_ES], .fs = sel[SEG_FS], .gs = sel[SEG_GS],
		.orig_eax = r->orig_ax, .eip = r->ip, .cs = r->cs, .eflags = r->flags, .esp = r->sp, .ss = r->ss,
	};
}

static void set_regs32(struct task_struct *t, const struct user_regs_struct32 *u)
{
	struct pt_regs *r = task_pt_regs(t);
	struct thread_struct *th = &t->thread;

	r->bx = u->ebx; r->cx = u->ecx; r->dx = u->edx; r->si = u->esi; r->di = u->edi; r->bp = u->ebp;
	r->ax = (int)u->eax;		/* may be the error of a system call that is to start again */
	r->orig_ax = u->orig_eax; r->ip = u->eip; r->sp = u->esp;
	r->cs = (u->cs | 3) == __USER32_CS ? __USER32_CS : __USER_CS;
	r->flags = (u->eflags & FL_USER) | FL_IF | 2;
	x86_fpu_sync(t);
	x86_fpu_forget(t);
	if (u->fs != th->sel[SEG_FS])
		th->fs_base = seg_base(th, u->fs);
	if (u->gs != th->sel[SEG_GS])
		th->gs_base = seg_base(th, u->gs);
	th->sel[SEG_DS] = u->ds; th->sel[SEG_ES] = u->es; th->sel[SEG_FS] = u->fs; th->sel[SEG_GS] = u->gs;
}

static int regs32_get(struct task_struct *t, const struct user_regset *rs, struct membuf to)
{
	struct user_regs_struct32 u;

	get_regs32(t, &u);
	return membuf_write(&to, &u, sizeof(u));
}
static int regs32_set(struct task_struct *t, const struct user_regset *rs, unsigned int pos, unsigned int count,
		      const void *kbuf, const void __user *ubuf)
{
	struct user_regs_struct32 u;
	int ret;

	get_regs32(t, &u);
	ret = user_regset_copyin(&pos, &count, &kbuf, &ubuf, &u, 0, -1);
	if (!ret)
		set_regs32(t, &u);
	return ret;
}

static int fx32_get(struct task_struct *t, const struct user_regset *rs, struct membuf to)
{
	struct user32_fxsr_struct fx;

	x86_fpu_sync(t);
	x86_fxsave((struct x86_fpu *)&t->thread.fpu, &fx);
	return membuf_write(&to, &fx, sizeof(fx));
}
static int fx32_set(struct task_struct *t, const struct user_regset *rs, unsigned int pos, unsigned int count,
		    const void *kbuf, const void __user *ubuf)
{
	struct user32_fxsr_struct fx;
	int ret;

	x86_fpu_sync(t);
	x86_fxsave((struct x86_fpu *)&t->thread.fpu, &fx);
	ret = user_regset_copyin(&pos, &count, &kbuf, &ubuf, &fx, 0, -1);
	if (!ret) {
		x86_fpu_forget(t);
		x86_fxrstor((struct x86_fpu *)&t->thread.fpu, &fx);
	}
	return ret;
}

static int fp32_get(struct task_struct *t, const struct user_regset *rs, struct membuf to)
{
	struct user_i387_ia32_struct f;
	struct user32_fxsr_struct fx;

	x86_fpu_sync(t);
	x86_fxsave((struct x86_fpu *)&t->thread.fpu, &fx);
	fx_to_fsave(&f, &fx, task_pt_regs(t)->cs, t->thread.sel[SEG_DS]);
	return membuf_write(&to, &f, sizeof(f));
}
static int fp32_set(struct task_struct *t, const struct user_regset *rs, unsigned int pos, unsigned int count,
		    const void *kbuf, const void __user *ubuf)
{
	struct user_i387_ia32_struct f;
	struct user32_fxsr_struct fx;
	int ret;

	x86_fpu_sync(t);
	x86_fxsave((struct x86_fpu *)&t->thread.fpu, &fx);
	fx_to_fsave(&f, &fx, 0, 0);
	ret = user_regset_copyin(&pos, &count, &kbuf, &ubuf, &f, 0, -1);
	if (!ret) {
		x86_fpu_forget(t);
		fsave_to_fx(&fx, &f);
		x86_fxrstor((struct x86_fpu *)&t->thread.fpu, &fx);
	}
	return ret;
}

static int tls32_get(struct task_struct *t, const struct user_regset *rs, struct membuf to)
{
	int n;

	for (n = 0; n < 3; n++) {
		struct user_desc d = { .entry_number = n + X86_TLS_MIN, .read_exec_only = 1, .seg_not_present = 1 };

		if (t->thread.tls_used >> n & 1)
			d = (struct user_desc) { .entry_number = n + X86_TLS_MIN, .base_addr = t->thread.tls_base[n],
				.limit = 0xfffff, .seg_32bit = 1, .limit_in_pages = 1, .useable = 1 };
		membuf_write(&to, &d, sizeof(d));
	}
	return to.left;
}

static const struct user_regset regsets32[] = {
	{ .core_note_type = NT_PRSTATUS, .core_note_name = "CORE", .n = sizeof(struct user_regs_struct32) / 4, .size = 4, .align = 4,
	  .regset_get = regs32_get, .set = regs32_set },
	{ .core_note_type = NT_PRFPREG, .core_note_name = "CORE", .n = sizeof(struct user_i387_ia32_struct) / 4, .size = 4, .align = 4,
	  .regset_get = fp32_get, .set = fp32_set },
	{ .core_note_type = NT_PRXFPREG, .core_note_name = "LINUX", .n = sizeof(struct user32_fxsr_struct) / 4, .size = 4, .align = 4,
	  .regset_get = fx32_get, .set = fx32_set },
	{ .core_note_type = NT_386_TLS, .core_note_name = "LINUX", .n = 3, .size = sizeof(struct user_desc), .align = sizeof(struct user_desc),
	  .regset_get = tls32_get },
};
const struct user_regset_view ia32_regset_view = {
	.name = "i386", .e_machine = EM_386, .regsets = regsets32, .n = ARRAY_SIZE(regsets32),
};

/* ptrace() by a 32-bit program */
long compat_arch_ptrace(struct task_struct *t, compat_long_t request, compat_ulong_t addr, compat_ulong_t data)
{
	void __user *p = compat_ptr(data);
	struct user_regs_struct32 u;

	switch (request) {
	case PTRACE_PEEKUSR:
	case PTRACE_POKEUSR:
		if (addr & 3 || addr >= sizeof(struct user32))
			return -EIO;
		get_regs32(t, &u);
		if (request == PTRACE_PEEKUSR)
			return put_user(addr < sizeof(u) ? ((u32 *)&u)[addr / 4] : 0, (u32 __user *)p);
		if (addr < sizeof(u)) {
			((u32 *)&u)[addr / 4] = data;
			set_regs32(t, &u);
		}
		return 0;
	case PTRACE_GETREGS:
		return copy_regset_to_user(t, &ia32_regset_view, 0, 0, sizeof(u), p);
	case PTRACE_SETREGS:
		return copy_regset_from_user(t, &ia32_regset_view, 0, 0, sizeof(u), p);
	case PTRACE_GETFPREGS:
		return copy_regset_to_user(t, &ia32_regset_view, 1, 0, sizeof(struct user_i387_ia32_struct), p);
	case PTRACE_SETFPREGS:
		return copy_regset_from_user(t, &ia32_regset_view, 1, 0, sizeof(struct user_i387_ia32_struct), p);
	case PTRACE_GETFPXREGS:
		return copy_regset_to_user(t, &ia32_regset_view, 2, 0, sizeof(struct user32_fxsr_struct), p);
	case PTRACE_SETFPXREGS:
		return copy_regset_from_user(t, &ia32_regset_view, 2, 0, sizeof(struct user32_fxsr_struct), p);
	case PTRACE_GET_THREAD_AREA:
		return (int)addr < 0 ? -EIO : get_thread_area(t, addr, p);
	case PTRACE_SET_THREAD_AREA:
		return (int)addr < 0 ? -EIO : x86_set_thread_area(t, addr, p, false);
	}
	return compat_ptrace_request(t, request, addr, data);
}
