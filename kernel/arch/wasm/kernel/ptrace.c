// SPDX-License-Identifier: GPL-2.0
/* ptrace and core dumps with x86_64 register layouts. */
#include <linux/elf.h>
#include <linux/ptrace.h>
#include <linux/regset.h>
#include <linux/sched/task_stack.h>
#include <linux/uaccess.h>
#include <asm/ia32.h>
#include <asm/user.h>
#include <asm/prctl.h>
#include "../emu/x86cpu.h"

static void get_gregs(struct task_struct *t, struct user_regs_struct *u)
{
	struct pt_regs *r = task_pt_regs(t);

	x86_fpu_sync(t);
	*u = (struct user_regs_struct) {
		.r15 = r->r15, .r14 = r->r14, .r13 = r->r13, .r12 = r->r12, .bp = r->bp, .bx = r->bx,
		.r11 = r->r11, .r10 = r->r10, .r9 = r->r9, .r8 = r->r8, .ax = r->ax, .cx = r->cx,
		.dx = r->dx, .si = r->si, .di = r->di, .orig_ax = r->orig_ax, .ip = r->ip,
		.cs = r->cs, .ds = t->thread.sel[SEG_DS], .es = t->thread.sel[SEG_ES], .fs = t->thread.sel[SEG_FS], .gs = t->thread.sel[SEG_GS], .flags = r->flags, .sp = r->sp, .ss = __USER_DS,
		.fs_base = t->thread.fs_base, .gs_base = t->thread.gs_base,
	};
}

static int set_gregs(struct task_struct *t, const struct user_regs_struct *u)
{
	struct pt_regs *r = task_pt_regs(t);

	if (u->fs_base >= TASK_SIZE_MAX || u->gs_base >= TASK_SIZE_MAX)
		return -EIO;
	r->r15 = u->r15; r->r14 = u->r14; r->r13 = u->r13; r->r12 = u->r12; r->bp = u->bp; r->bx = u->bx;
	r->r11 = u->r11; r->r10 = u->r10; r->r9 = u->r9; r->r8 = u->r8; r->ax = u->ax; r->cx = u->cx;
	r->dx = u->dx; r->si = u->si; r->di = u->di; r->orig_ax = u->orig_ax; r->ip = u->ip; r->sp = u->sp;
	r->cs = (u->cs | 3) == __USER32_CS ? __USER32_CS : __USER_CS;
	r->flags = (u->flags & FL_USER) | FL_IF | 2;
	t->thread.fs_base = u->fs_base;
	t->thread.gs_base = u->gs_base;
	return 0;
}

static int genregs_get(struct task_struct *t, const struct user_regset *rs, struct membuf to)
{
	struct user_regs_struct u;

	get_gregs(t, &u);
	return membuf_write(&to, &u, sizeof(u));
}
static int genregs_set(struct task_struct *t, const struct user_regset *rs, unsigned int pos,
		       unsigned int count, const void *kbuf, const void __user *ubuf)
{
	struct user_regs_struct u;
	int ret;

	get_gregs(t, &u);
	ret = user_regset_copyin(&pos, &count, &kbuf, &ubuf, &u, 0, -1);
	return ret ?: set_gregs(t, &u);
}
static int fpregs_get(struct task_struct *t, const struct user_regset *rs, struct membuf to)
{
	struct user_i387_struct fx;

	x86_fpu_sync(t);
	x86_fxsave((struct x86_fpu *)&t->thread.fpu, &fx);
	return membuf_write(&to, &fx, sizeof(fx));
}
static int fpregs_set(struct task_struct *t, const struct user_regset *rs, unsigned int pos,
		      unsigned int count, const void *kbuf, const void __user *ubuf)
{
	struct user_i387_struct fx;
	int ret;

	x86_fpu_sync(t);
	x86_fxsave((struct x86_fpu *)&t->thread.fpu, &fx);
	ret = user_regset_copyin(&pos, &count, &kbuf, &ubuf, &fx, 0, -1);
	if (!ret) {
		x86_fxrstor((struct x86_fpu *)&t->thread.fpu, &fx);
		x86_fpu_reload(t);
	}
	return ret;
}

static int xstate_get(struct task_struct *t, const struct user_regset *rs, struct membuf to)
{
	u8 b[X86_XSAVE_SIZE] __aligned(8) = { 0 };

	x86_fpu_sync(t);
	x86_xsave((struct x86_fpu *)&t->thread.fpu, b, X86_XFEATURES);
	*(u64 *)(b + 464) = X86_XFEATURES;	/* gdb looks here for what there is */
	return membuf_write(&to, b, sizeof(b));
}
static int xstate_set(struct task_struct *t, const struct user_regset *rs, unsigned int pos,
		      unsigned int count, const void *kbuf, const void __user *ubuf)
{
	u8 b[X86_XSAVE_SIZE] __aligned(8);
	int ret;

	if (pos || count != sizeof(b))
		return -EFAULT;
	ret = user_regset_copyin(&pos, &count, &kbuf, &ubuf, b, 0, -1);
	if (ret)
		return ret;
	if (*(u64 *)(b + 512) & ~X86_XFEATURES || *(u32 *)(b + 24) & ~0xffffU)
		return -EINVAL;
	x86_fpu_sync(t);
	x86_xrstor((struct x86_fpu *)&t->thread.fpu, b, X86_XFEATURES);
	x86_fpu_reload(t);
	return 0;
}

static const struct user_regset regsets[] = {
	{ .core_note_type = NT_PRSTATUS, .n = ELF_NGREG, .size = 8, .align = 8,
	  .regset_get = genregs_get, .set = genregs_set },
	{ .core_note_type = NT_PRFPREG, .n = sizeof(struct user_i387_struct) / 8, .size = 8, .align = 8,
	  .regset_get = fpregs_get, .set = fpregs_set },
	{ .core_note_type = NT_X86_XSTATE, .core_note_name = "LINUX", .n = X86_XSAVE_SIZE / 8, .size = 8, .align = 8,
	  .regset_get = xstate_get, .set = xstate_set },
};
static const struct user_regset_view view = {
	.name = "x86_64", .e_machine = EM_X86_64, .regsets = regsets, .n = ARRAY_SIZE(regsets),
};
const struct user_regset_view *task_user_regset_view(struct task_struct *task)
{
	return task_pt_regs(task)->cs == __USER32_CS ? &ia32_regset_view : &view;
}

void user_enable_single_step(struct task_struct *t) { set_tsk_thread_flag(t, TIF_SINGLESTEP); }
void user_disable_single_step(struct task_struct *t) { clear_tsk_thread_flag(t, TIF_SINGLESTEP); }
void ptrace_disable(struct task_struct *t) { user_disable_single_step(t); }

long arch_ptrace(struct task_struct *t, long request, unsigned long addr, unsigned long data)
{
	struct user_regs_struct u;

	switch (request) {
	case PTRACE_PEEKUSR:
		if (addr & 7 || addr >= sizeof(struct user))
			return -EIO;
		get_gregs(t, &u);
		return put_user(addr < sizeof(u) ? ((unsigned long *)&u)[addr / 8] : 0,
				(unsigned long __user *)data);
	case PTRACE_POKEUSR:
		if (addr & 7 || addr >= sizeof(struct user))
			return -EIO;
		if (addr >= sizeof(u))
			return 0;
		get_gregs(t, &u);
		((unsigned long *)&u)[addr / 8] = data;
		return set_gregs(t, &u);
	case PTRACE_GETREGS:
		return copy_regset_to_user(t, &view, 0, 0, sizeof(u), (void __user *)data);
	case PTRACE_SETREGS:
		return copy_regset_from_user(t, &view, 0, 0, sizeof(u), (void __user *)data);
	case PTRACE_GETFPREGS:
		return copy_regset_to_user(t, &view, 1, 0, sizeof(struct user_i387_struct), (void __user *)data);
	case PTRACE_SETFPREGS:
		return copy_regset_from_user(t, &view, 1, 0, sizeof(struct user_i387_struct), (void __user *)data);
	case PTRACE_ARCH_PRCTL:
		if (data == ARCH_GET_FS)
			return put_user(t->thread.fs_base, (unsigned long __user *)addr);
		if (data == ARCH_GET_GS)
			return put_user(t->thread.gs_base, (unsigned long __user *)addr);
		return -EIO;
	}
	return ptrace_request(t, request, addr, data);
}
