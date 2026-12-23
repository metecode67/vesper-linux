/* SPDX-License-Identifier: GPL-2.0 */
/*
 * User memory is only reachable by walking the page tables in software, so
 * there is no exception table: faults are resolved explicitly.
 */
#ifndef _ASM_WASM_UACCESS_H
#define _ASM_WASM_UACCESS_H
#include <linux/string.h>
#include <linux/unaligned.h>
#include <asm/processor.h>

unsigned long raw_copy_from_user(void *to, const void __user *from, unsigned long n);
unsigned long raw_copy_to_user(void __user *to, const void *from, unsigned long n);
unsigned long __clear_user(void __user *mem, unsigned long len);
int __wasm_get_user(void *to, const void __user *from, unsigned long n);
int __wasm_put_user(void __user *to, const void *from, unsigned long n);
#define __clear_user __clear_user
#define __get_user_fn(sz, u, k)	__wasm_get_user(k, u, sz)
#define __put_user_fn(sz, u, k)	__wasm_put_user(u, k, sz)

#include <asm-generic/uaccess.h>

#define wasm_kaddr_ok(p, sz) \
	((unsigned long)(p) >= PAGE_SIZE && (unsigned long)(p) + (sz) <= wasm_mem_end)
extern unsigned long wasm_mem_end;

#define __get_kernel_nofault(dst, src, type, err_label)			\
do {									\
	if (!wasm_kaddr_ok(src, sizeof(type)))				\
		goto err_label;						\
	*((type *)dst) = get_unaligned((type *)(src));			\
} while (0)

#define __put_kernel_nofault(dst, src, type, err_label)			\
do {									\
	if (!wasm_kaddr_ok(dst, sizeof(type)))				\
		goto err_label;						\
	put_unaligned(*((type *)src), (type *)(dst));			\
} while (0)
#endif
