// SPDX-License-Identifier: GPL-2.0
#include <linux/mm.h>
#include <linux/uaccess.h>
#include <linux/export.h>
#include <asm/tlbflush.h>
#include "../emu/x86cpu.h"
#include "fault.h"

/* Same TLB as user mode uses, so hot user buffers cost one compare. */
static __always_inline void *user_ptr(unsigned long va, bool write)
{
	struct x86_tlbe *t = &(write ? x86.tlb_w : x86.tlb_r)[(va >> PAGE_SHIFT) & (TLB_SIZE - 1)];
	void *p;

	if (likely(t->tag == (va & PAGE_MASK)))
		return (void *)(va + t->add);
	for (;;) {
		u32 exc = x86.exc;
		u64 cr2 = x86.cr2;
		u32 err = x86.err;

		p = x86_walk(&x86, va, write ? PF_WRITE : 0);
		x86.exc = exc;
		x86.cr2 = cr2;
		x86.err = err;
		if (p)
			return p;
		if (wasm_fault_in(va, write))
			return NULL;
	}
}

#define FOR_EACH_CHUNK(va, n, write)					\
	for (; n; ) {							\
		unsigned long __len = min(n, PAGE_SIZE - ((va) & ~PAGE_MASK)); \
		u8 *__p = user_ptr(va, write);				\
		if (!__p)						\
			return n;

#define END_CHUNK(va, n)						\
		va += __len; n -= __len;				\
	}

unsigned long raw_copy_from_user(void *to, const void __user *from, unsigned long n)
{
	unsigned long va = (unsigned long)from;

	FOR_EACH_CHUNK(va, n, false)
		memcpy(to, __p, __len);
		to += __len;
	END_CHUNK(va, n)
	return 0;
}

unsigned long raw_copy_to_user(void __user *to, const void *from, unsigned long n)
{
	unsigned long va = (unsigned long)to;

	FOR_EACH_CHUNK(va, n, true)
		memcpy(__p, from, __len);
		from += __len;
	END_CHUNK(va, n)
	return 0;
}

unsigned long __clear_user(void __user *mem, unsigned long n)
{
	unsigned long va = (unsigned long)mem;

	FOR_EACH_CHUNK(va, n, true)
		memset(__p, 0, __len);
	END_CHUNK(va, n)
	return 0;
}

int __wasm_get_user(void *to, const void __user *from, unsigned long n)
{
	if (raw_copy_from_user(to, from, n)) {
		memset(to, 0, n);
		return -EFAULT;
	}
	return 0;
}

int __wasm_put_user(void __user *to, const void *from, unsigned long n)
{
	return raw_copy_to_user(to, from, n) ? -EFAULT : 0;
}

long strncpy_from_user(char *dst, const char __user *src, long count)
{
	unsigned long va = (unsigned long)src, n = count;
	long done = 0;

	if (count <= 0)
		return 0;
	if (!access_ok(src, 1))
		return -EFAULT;
	while (n) {
		unsigned long len = min(n, PAGE_SIZE - (va & ~PAGE_MASK)), i;
		const u8 *p;

		if (va >= TASK_SIZE_MAX || !(p = user_ptr(va, false)))
			return -EFAULT;
		for (i = 0; i < len; i++)
			if (!(dst[done + i] = p[i]))
				return done + i;
		done += len;
		va += len;
		n -= len;
	}
	return done;
}

long strnlen_user(const char __user *str, long count)
{
	unsigned long va = (unsigned long)str, n = count;
	long done = 0;

	if (!access_ok(str, 1))
		return 0;
	while (n) {
		unsigned long len = min(n, PAGE_SIZE - (va & ~PAGE_MASK)), i;
		const u8 *p;

		if (va >= TASK_SIZE_MAX || !(p = user_ptr(va, false)))
			return 0;
		for (i = 0; i < len; i++)
			if (!p[i])
				return done + i + 1;
		done += len;
		va += len;
		n -= len;
	}
	return count + 1;
}
