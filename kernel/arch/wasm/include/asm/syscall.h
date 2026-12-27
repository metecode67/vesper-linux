/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _ASM_WASM_SYSCALL_H
#define _ASM_WASM_SYSCALL_H
#include <uapi/linux/audit.h>
#include <linux/sched.h>
#include <linux/err.h>
#include <asm/ptrace.h>
#include <asm/thread_info.h>
#include <asm/unistd.h>

typedef long (*sys_call_ptr_t)(const struct pt_regs *);
extern const sys_call_ptr_t sys_call_table[];
long wasm_prctl(const struct pt_regs *regs);

static inline int syscall_get_nr(struct task_struct *t, struct pt_regs *r) { return r->orig_ax; }
static inline void syscall_set_nr(struct task_struct *t, struct pt_regs *r, int nr) { r->orig_ax = nr; }
static inline void syscall_rollback(struct task_struct *t, struct pt_regs *r) { r->ax = r->orig_ax; }
static inline long syscall_get_error(struct task_struct *t, struct pt_regs *r)
{
	long e = t->thread_info.status & TS_COMPAT ? (int)r->ax : r->ax;

	return IS_ERR_VALUE(e) ? e : 0;
}
static inline long syscall_get_return_value(struct task_struct *t, struct pt_regs *r) { return r->ax; }
static inline void syscall_set_return_value(struct task_struct *t, struct pt_regs *r, int error, long val)
{ r->ax = (long)error ?: val; }
static inline void syscall_get_arguments(struct task_struct *t, struct pt_regs *r, unsigned long *a)
{
	if (t->thread_info.status & TS_COMPAT) {
		a[0] = (u32)r->bx; a[1] = (u32)r->cx; a[2] = (u32)r->dx; a[3] = (u32)r->si; a[4] = (u32)r->di; a[5] = (u32)r->bp;
	} else {
		a[0] = r->di; a[1] = r->si; a[2] = r->dx; a[3] = r->r10; a[4] = r->r8; a[5] = r->r9;
	}
}
static inline void syscall_set_arguments(struct task_struct *t, struct pt_regs *r, const unsigned long *a)
{
	if (t->thread_info.status & TS_COMPAT) {
		r->bx = a[0]; r->cx = a[1]; r->dx = a[2]; r->si = a[3]; r->di = a[4]; r->bp = a[5];
	} else {
		r->di = a[0]; r->si = a[1]; r->dx = a[2]; r->r10 = a[3]; r->r8 = a[4]; r->r9 = a[5];
	}
}
static inline int syscall_get_arch(struct task_struct *t)
{ return t->thread_info.status & TS_COMPAT ? AUDIT_ARCH_I386 : AUDIT_ARCH_X86_64; }
#endif
