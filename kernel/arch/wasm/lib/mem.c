// SPDX-License-Identifier: GPL-2.0
/* Out-of-line versions for calls the compiler did not turn into bulk ops. */
#include <linux/types.h>
#include <linux/export.h>
#undef memcpy
#undef memmove
#undef memset
void *memcpy(void *d, const void *s, __kernel_size_t n)  { return __builtin_memmove(d, s, n); }
void *memmove(void *d, const void *s, __kernel_size_t n) { return __builtin_memmove(d, s, n); }
void *memset(void *d, int c, __kernel_size_t n)          { return __builtin_memset(d, c, n); }
