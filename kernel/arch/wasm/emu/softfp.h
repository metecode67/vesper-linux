/* SPDX-License-Identifier: GPL-2.0 */
/*
 * Software floating point with a 128-bit significand.  Used for all of the
 * x87 and for SSE arithmetic in rounding modes WebAssembly does not have.
 */
#ifndef _X86_SOFTFP_H
#define _X86_SOFTFP_H
#include "x86cpu.h"

typedef unsigned __int128 u128;

/* exception flags, same bits in the x87 status word and in MXCSR */
#define FE_I 1
#define FE_D 2
#define FE_Z 4
#define FE_O 8
#define FE_U 16
#define FE_P 32

enum { XF_ZERO, XF_NORM, XF_INF, XF_NAN, XF_BAD };

/* value = m / 2^127 * 2^e; normalised: bit 127 of m is set */
struct xf {
	u128 m;
	s32 e;
	u8 s, cls;
};

static inline int clz128(u128 v)
{
	u64 h = v >> 64;

	return h ? __builtin_clzll(h) : 64 + __builtin_clzll((u64)v | 1);
}
static inline u128 shr_jam(u128 v, u32 n)
{
	if (!n)
		return v;
	if (n > 127)
		return v != 0;
	return v >> n | ((v << (128 - n)) != 0);
}
static inline void xf_norm(struct xf *x)
{
	int n;

	if (!x->m) {
		x->cls = XF_ZERO;
		return;
	}
	n = clz128(x->m);
	x->m <<= n;
	x->e -= n;
}
static inline struct xf xf_zero(u8 s)
{
	struct xf r = { 0, 0, s, XF_ZERO };
	return r;
}
static inline struct xf xf_int(s64 v)
{
	struct xf r = { 0, 127, v < 0, XF_NORM };

	r.m = v < 0 ? -(u64)v : (u64)v;
	xf_norm(&r);
	return r;
}
static inline struct xf xf_c(u64 hi, u64 lo, s32 e)
{
	struct xf r = { (u128)hi << 64 | lo, e, 0, XF_NORM };
	return r;
}

static inline struct xf xf_from80(struct fp80 v)
{
	struct xf r;
	u32 e = v.se & 0x7fff;

	r.s = v.se >> 15;
	r.m = (u128)v.m << 64;
	r.e = (s32)e - 16383;
	r.cls = XF_NORM;
	if (e == 0x7fff) {
		if (!(v.m >> 63))
			r.cls = XF_BAD;
		else
			r.cls = v.m << 1 ? XF_NAN : XF_INF;
	} else if (e == 0) {
		r.e = -16382;
		xf_norm(&r);
	} else if (!(v.m >> 63)) {
		r.cls = XF_BAD;
	}
	return r;
}
static inline struct xf xf_from64(u64 v)
{
	struct xf r;
	u32 e = v >> 52 & 0x7ff;
	u64 f = v << 12;

	r.s = v >> 63;
	r.e = (s32)e - 1023;
	r.cls = XF_NORM;
	if (e == 0x7ff) {
		r.cls = f ? XF_NAN : XF_INF;
		r.m = (u128)(f >> 1 | 1ULL << 63) << 64;
		return r;
	}
	if (!e) {
		r.e = -1022;
		r.m = (u128)(f >> 1) << 64;
		xf_norm(&r);
	} else {
		r.m = (u128)(f >> 1 | 1ULL << 63) << 64;
	}
	return r;
}
static inline struct xf xf_from32(u32 v)
{
	struct xf r;
	u32 e = v >> 23 & 0xff;
	u64 f = (u64)v << 41;

	r.s = v >> 31;
	r.e = (s32)e - 127;
	r.cls = XF_NORM;
	if (e == 0xff) {
		r.cls = f ? XF_NAN : XF_INF;
		r.m = (u128)(f >> 1 | 1ULL << 63) << 64;
		return r;
	}
	if (!e) {
		r.e = -126;
		r.m = (u128)(f >> 1) << 64;
		xf_norm(&r);
	} else {
		r.m = (u128)(f >> 1 | 1ULL << 63) << 64;
	}
	return r;
}

/* Round m to its top prec bits.  *up: magnitude increased. */
static inline u128 xf_round_m(u128 m, u32 prec, u32 rc, u8 s, bool *inexact, bool *up, bool *carry)
{
	u128 unit = (u128)1 << (128 - prec), rest = m & (unit - 1), r = m - rest;
	bool inc;

	*carry = *up = false;
	*inexact = rest != 0;
	if (!rest)
		return r;
	switch (rc) {
	case 0:
		inc = rest > unit >> 1 || (rest == unit >> 1 && (r & unit));
		break;
	case 1:
		inc = s;
		break;
	case 2:
		inc = !s;
		break;
	default:
		inc = false;
	}
	if (inc) {
		*up = true;
		r += unit;
		*carry = r == 0;
	}
	return r;
}

/*
 * Round to a format with prec bits and exponent range [emin, emax].  The
 * biased exponent comes back in x->e (0 = denormal), the significand in the
 * top bits of x->m.  Overflow yields cls XF_INF or the largest number.
 */
static inline void xf_round(struct xf *x, u32 prec, u32 rc, s32 emin, s32 emax, u32 *fl, bool *up)
{
	bool inexact, carry, tiny = false;

	*up = false;
	if (x->cls != XF_NORM)
		return;
	if (x->e < emin) {
		bool i2, u2, c2;

		/* tininess is detected after rounding */
		xf_round_m(x->m, prec, rc, x->s, &i2, &u2, &c2);
		tiny = !(x->e == emin - 1 && c2);
		x->m = shr_jam(x->m, emin - x->e);
		x->e = 0;
	} else {
		x->e += 1 - emin;
	}
	x->m = xf_round_m(x->m, prec, rc, x->s, &inexact, up, &carry);
	if (carry) {
		x->m = (u128)1 << 127;
		x->e++;
	} else if (x->e == 0 && x->m >> 127) {
		x->e = 1;
	}
	if (inexact)
		*fl |= FE_P | (tiny ? FE_U : 0);
	if (x->e > emax - emin + 1) {
		*fl |= FE_O | FE_P;
		if (rc == 0 || (rc == 1 && x->s) || (rc == 2 && !x->s)) {
			x->cls = XF_INF;
			*up = true;
		} else {
			x->e = emax - emin + 1;
			x->m = ~(u128)0 << (128 - prec);
			*up = false;
		}
	}
}

static inline struct fp80 xf_to80(struct xf x, u32 prec, u32 rc, u32 *fl, bool *up)
{
	struct fp80 r = { 0 };

	*up = false;
	switch (x.cls) {
	case XF_ZERO:
		r.se = x.s << 15;
		return r;
	case XF_NORM:
		xf_round(&x, prec, rc, -16382, 16383, fl, up);
		if (x.cls == XF_NORM) {
			r.m = x.m >> 64;
			r.se = x.s << 15 | x.e;
			return r;
		}
		/* fall through */
	case XF_INF:
		r.m = 1ULL << 63;
		break;
	case XF_NAN:
		r.m = (u64)(x.m >> 64) | 3ULL << 62;
		break;
	default:
		r.m = 3ULL << 62;
		x.s = 1;
	}
	r.se = x.s << 15 | 0x7fff;
	return r;
}
static inline u64 xf_to64(struct xf x, u32 rc, u32 *fl, bool *up)
{
	u64 s = (u64)x.s << 63;

	*up = false;
	switch (x.cls) {
	case XF_ZERO:
		return s;
	case XF_NORM:
		xf_round(&x, 53, rc, -1022, 1023, fl, up);
		if (x.cls == XF_NORM)
			return s | (u64)x.e << 52 | ((u64)(x.m >> 75) & ((1ULL << 52) - 1));
		/* fall through */
	case XF_INF:
		return s | 0x7ffULL << 52;
	case XF_NAN:
		return s | 0xfffULL << 51 | ((u64)(x.m >> 75) & ((1ULL << 52) - 1));
	}
	return 0xfffULL << 51 | 1ULL << 63;
}
static inline u32 xf_to32(struct xf x, u32 rc, u32 *fl, bool *up)
{
	u32 s = (u32)x.s << 31;

	*up = false;
	switch (x.cls) {
	case XF_ZERO:
		return s;
	case XF_NORM:
		xf_round(&x, 24, rc, -126, 127, fl, up);
		if (x.cls == XF_NORM)
			return s | (u32)x.e << 23 | ((u32)(x.m >> 104) & 0x7fffff);
		/* fall through */
	case XF_INF:
		return s | 0x7f800000;
	case XF_NAN:
		return s | 0x7fc00000 | ((u32)(x.m >> 104) & 0x7fffff);
	}
	return 0xffc00000;
}

/* Round to an integral value, still as xf. */
static inline struct xf xf_rint(struct xf x, u32 rc, u32 *fl, bool *up)
{
	bool inexact, carry;

	*up = false;
	if (x.cls != XF_NORM || x.e >= 127)
		return x;
	if (x.e < 0) {
		bool inc;

		*fl |= FE_P;
		switch (rc) {
		case 0: inc = x.e == -1 && x.m << 1; break;
		case 1: inc = x.s; break;
		case 2: inc = !x.s; break;
		default: inc = false;
		}
		*up = inc;
		if (!inc)
			return xf_zero(x.s);
		x.m = (u128)1 << 127;
		x.e = 0;
		return x;
	}
	x.m = xf_round_m(x.m, x.e + 1, rc, x.s, &inexact, up, &carry);
	if (carry) {
		x.m = (u128)1 << 127;
		x.e++;
	}
	if (inexact)
		*fl |= FE_P;
	return x;
}
/* To a signed integer of the given width; indefinite on overflow. */
static inline s64 xf_to_int(struct xf x, u32 bits, u32 rc, u32 *fl, bool *up)
{
	u32 f = 0;
	u64 v, lim = 1ULL << (bits - 1);

	x = xf_rint(x, rc, &f, up);
	if (x.cls == XF_ZERO) {
		*fl |= f;
		return 0;
	}
	if (x.cls == XF_NORM && x.e < 64) {
		v = x.m >> (127 - x.e);
		if (v < lim || (v == lim && x.s)) {
			*fl |= f;
			return x.s ? -v : v;
		}
	}
	*up = false;
	*fl |= FE_I;
	return -lim;
}

/* finite, non-zero magnitudes */
static inline struct xf xf_addmag(struct xf a, struct xf b)
{
	if (a.e < b.e) {
		struct xf t = a;

		a = b;
		b = t;
	}
	a.m = shr_jam(a.m, 1) + shr_jam(b.m, a.e - b.e + 1);
	a.e++;
	xf_norm(&a);
	return a;
}
static inline struct xf xf_submag(struct xf a, struct xf b)	/* |a| - |b|, sign of a */
{
	if (a.e < b.e || (a.e == b.e && a.m < b.m)) {
		struct xf t = a;

		a = b;
		b = t;
		a.s = !b.s;
	}
	a.m -= shr_jam(b.m, a.e - b.e);
	xf_norm(&a);
	return a;
}
/* a + b for anything but NaNs and inf - inf; rc only matters for exact zero */
static inline struct xf xf_add(struct xf a, struct xf b, u32 rc)
{
	struct xf r;

	if (a.cls == XF_INF)
		return a;
	if (b.cls == XF_INF)
		return b;
	if (a.cls == XF_ZERO && b.cls == XF_ZERO)
		return xf_zero(a.s == b.s ? a.s : rc == 1);
	if (a.cls == XF_ZERO)
		return b;
	if (b.cls == XF_ZERO)
		return a;
	if (a.s == b.s)
		return xf_addmag(a, b);
	r = xf_submag(a, b);
	if (r.cls == XF_ZERO)
		r.s = rc == 1;
	return r;
}
static inline struct xf xf_sub(struct xf a, struct xf b, u32 rc)
{
	b.s = !b.s;
	return xf_add(a, b, rc);
}

struct xf xf_mul_slow(struct xf a, struct xf b);
struct xf xf_div_slow(struct xf a, struct xf b);

/* no NaN, no inf * 0 */
static inline struct xf xf_mul(struct xf a, struct xf b)
{
	u8 s = a.s ^ b.s;

	if (a.cls == XF_INF || b.cls == XF_INF) {
		a.cls = XF_INF;
	} else if (a.cls == XF_ZERO || b.cls == XF_ZERO) {
		a.cls = XF_ZERO;
	} else if (!((u64)a.m | (u64)b.m)) {
		a.m = (u128)(u64)(a.m >> 64) * (u64)(b.m >> 64);
		a.e += b.e + 1;
		xf_norm(&a);
	} else {
		a = xf_mul_slow(a, b);
	}
	a.s = s;
	return a;
}
/* no NaN, 0/0, inf/inf; x/0 gives inf */
static inline struct xf xf_div(struct xf a, struct xf b)
{
	u8 s = a.s ^ b.s;

	if (a.cls == XF_INF || b.cls == XF_ZERO)
		a.cls = XF_INF;
	else if (a.cls == XF_ZERO || b.cls == XF_INF)
		a.cls = XF_ZERO;
	else
		a = xf_div_slow(a, b);
	a.s = s;
	return a;
}
struct xf xf_sqrt(struct xf a);		/* positive, finite */
#endif
