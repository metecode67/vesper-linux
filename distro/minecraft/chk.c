/* LWJGL was made for glibc; these two are all that musl does not have of what it wants */
#include <stdio.h>
#include <stdarg.h>
int __vfprintf_chk(FILE *f, int flag, const char *fmt, va_list ap) { return vfprintf(f, fmt, ap); }
int __vsnprintf_chk(char *s, size_t n, int flag, size_t len, const char *fmt, va_list ap) { return vsnprintf(s, n, fmt, ap); }
