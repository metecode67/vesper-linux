// SPDX-License-Identifier: GPL-2.0
/* compiler-rt helpers clang emits for 128-bit arithmetic */
#include <linux/types.h>
#include <linux/math64.h>

typedef unsigned __int128 tu;
typedef __int128 ti;
union u { tu v; struct { u64 lo, hi; }; };

ti __multi3(ti a, ti b);
ti __multi3(ti a, ti b)
{
	union u x = { .v = a }, y = { .v = b }, r;
	u64 a0 = (u32)x.lo, a1 = x.lo >> 32, b0 = (u32)y.lo, b1 = y.lo >> 32;
	u64 p00 = a0 * b0, p01 = a0 * b1, p10 = a1 * b0, p11 = a1 * b1;
	u64 mid = (p00 >> 32) + (u32)p01 + (u32)p10;

	r.lo = (u32)p00 | (mid << 32);
	r.hi = p11 + (p01 >> 32) + (p10 >> 32) + (mid >> 32);
	r.hi += x.lo * y.hi + x.hi * y.lo;
	return r.v;
}

ti __ashlti3(ti a, int n);
ti __ashlti3(ti a, int n)
{
	union u x = { .v = a }, r;

	if (n & 64) {
		r.lo = 0;
		r.hi = x.lo << (n & 63);
	} else if (n) {
		r.lo = x.lo << n;
		r.hi = (x.hi << n) | (x.lo >> (64 - n));
	} else
		return a;
	return r.v;
}

ti __lshrti3(ti a, int n);
ti __lshrti3(ti a, int n)
{
	union u x = { .v = a }, r;

	if (n & 64) {
		r.hi = 0;
		r.lo = x.hi >> (n & 63);
	} else if (n) {
		r.hi = x.hi >> n;
		r.lo = (x.lo >> n) | (x.hi << (64 - n));
	} else
		return a;
	return r.v;
}

ti __ashrti3(ti a, int n);
ti __ashrti3(ti a, int n)
{
	union u x = { .v = a }, r;

	if (n & 64) {
		r.hi = (s64)x.hi >> 63;
		r.lo = (s64)x.hi >> (n & 63);
	} else if (n) {
		r.hi = (s64)x.hi >> n;
		r.lo = (x.lo >> n) | (x.hi << (64 - n));
	} else
		return a;
	return r.v;
}

static tu udivmod(tu n, tu d, tu *rem)
{
	tu q = 0, r = 0;
	int i;

	if (!(n >> 64) && !(d >> 64)) {
		*rem = (u64)n % (u64)d;
		return (u64)n / (u64)d;
	}
	for (i = 127; i >= 0; i--) {
		r = (r << 1) | ((n >> i) & 1);
		if (r >= d) {
			r -= d;
			q |= (tu)1 << i;
		}
	}
	*rem = r;
	return q;
}
tu __udivti3(tu a, tu b);
tu __udivti3(tu a, tu b) { tu r; return udivmod(a, b, &r); }
tu __umodti3(tu a, tu b);
tu __umodti3(tu a, tu b) { tu r; udivmod(a, b, &r); return r; }
