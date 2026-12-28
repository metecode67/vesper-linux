// SPDX-License-Identifier: GPL-2.0
/* MMX, SSE to SSE4.2, PCLMULQDQ, and the FXSAVE family. */
#include "insn.h"
#include "softfp.h"

union vr {
	u8 b[16]; s8 sb[16]; u16 w[8]; s16 sw[8]; u32 d[4]; s32 sd[4]; u64 q[2]; s64 sq[2];
	float ps[4]; double pd[2];
} __attribute__((aligned(16)));

#define F (&c->fpu)
#define XMM(n) ((union vr *)&F->xmm[n])
#define MX_SPECIAL 0xe040	/* rounding control, FTZ, DAZ */
#define MX_FTZ 0x8000
#define MX_DAZ 0x40
#define RC(mx) ((mx) >> 13 & 3)
#define UD() do { c->exc = EXIT_UD; return 1; } while (0)

static __always_inline double f64_of(u64 v) { double d; __builtin_memcpy(&d, &v, 8); return d; }
static __always_inline u64 u64_of(double v) { u64 d; __builtin_memcpy(&d, &v, 8); return d; }
static __always_inline float f32_of(u32 v) { float d; __builtin_memcpy(&d, &v, 4); return d; }
static __always_inline u32 u32_of(float v) { u32 d; __builtin_memcpy(&d, &v, 4); return d; }

/* ------------------------------------------------------- scalar floats */

#define QNAN64 0xfff8000000000000ULL
#define QNAN32 0xffc00000U
static __always_inline bool isnan64(u64 v) { return (v & ~(1ULL << 63)) > 0x7ffULL << 52; }
static __always_inline bool isnan32(u32 v) { return (v & 0x7fffffff) > 0x7f800000; }
#define Q64 (1ULL << 51)
#define Q32 (1U << 22)

/* The result was a NaN: produce the one an x86 would. */
noinline u64 x86_fix_nan64(struct x86_cpu *c, u64 a, u64 b)
{
	if (isnan64(a)) {
		if (!(a & Q64) || (isnan64(b) && !(b & Q64)))
			F->mxcsr |= FE_I;
		return a | Q64;
	}
	if (isnan64(b)) {
		if (!(b & Q64))
			F->mxcsr |= FE_I;
		return b | Q64;
	}
	F->mxcsr |= FE_I;
	return QNAN64;
}
noinline u32 x86_fix_nan32(struct x86_cpu *c, u32 a, u32 b)
{
	if (isnan32(a)) {
		if (!(a & Q32) || (isnan32(b) && !(b & Q32)))
			F->mxcsr |= FE_I;
		return a | Q32;
	}
	if (isnan32(b)) {
		if (!(b & Q32))
			F->mxcsr |= FE_I;
		return b | Q32;
	}
	F->mxcsr |= FE_I;
	return QNAN32;
}

static u64 daz64(u64 v) { return v << 1 >> 53 ? v : v & 1ULL << 63; }
static u32 daz32(u32 v) { return v << 1 >> 24 ? v : v & 1U << 31; }

static struct xf soft_op(u32 op, struct xf a, struct xf b, u32 rc)
{
	switch (op) {
	case 0x51: return b.cls == XF_NORM ? xf_sqrt(b) : b;
	case 0x58: return xf_add(a, b, rc);
	case 0x59: return xf_mul(a, b);
	case 0x5c: return xf_sub(a, b, rc);
	default: return xf_div(a, b);
	}
}
static __always_inline double plain_op(u32 op, double a, double b)
{
	return op == 0x58 ? a + b : op == 0x59 ? a * b : op == 0x5c ? a - b : op == 0x51 ? __builtin_sqrt(b) : a / b;
}
static __always_inline float plain_opf(u32 op, float a, float b)
{
	return op == 0x58 ? a + b : op == 0x59 ? a * b : op == 0x5c ? a - b : op == 0x51 ? __builtin_sqrtf(b) : a / b;
}
/* Any rounding mode; the operands have been checked not to give a NaN. */
static noinline u64 soft64(struct x86_cpu *c, u32 op, u64 a, u64 b)
{
	u32 mx = F->mxcsr, fl = 0;
	bool up;
	u64 r;

	if (mx & MX_DAZ) {
		a = daz64(a);
		b = daz64(b);
	}
	if (likely(!RC(mx)))		/* denormal numbers count as zero, that is all */
		r = u64_of(plain_op(op, f64_of(a), f64_of(b)));
	else
		r = xf_to64(soft_op(op, xf_from64(a), xf_from64(b), RC(mx)), RC(mx), &fl, &up);
	F->mxcsr |= fl;
	return mx & MX_FTZ ? daz64(r) : r;
}
static noinline u32 soft32(struct x86_cpu *c, u32 op, u32 a, u32 b)
{
	u32 mx = F->mxcsr, fl = 0, r;
	bool up;

	if (mx & MX_DAZ) {
		a = daz32(a);
		b = daz32(b);
	}
	if (likely(!RC(mx)))
		r = u32_of(plain_opf(op, f32_of(a), f32_of(b)));
	else
		r = xf_to32(soft_op(op, xf_from32(a), xf_from32(b), RC(mx)), RC(mx), &fl, &up);
	F->mxcsr |= fl;
	return mx & MX_FTZ ? daz32(r) : r;
}

/* sqrt add mul sub min div max: opcodes 51, 58, 59, 5c..5f */
static __always_inline u64 op64(struct x86_cpu *c, u32 op, u64 a, u64 b)
{
	double x = f64_of(a), y = f64_of(b), r;

	switch (op) {
	case 0x51: r = __builtin_sqrt(y); a = b; break;
	case 0x58: r = x + y; break;
	case 0x59: r = x * y; break;
	case 0x5c: r = x - y; break;
	case 0x5e:
		r = x / y;
		if (y == 0 && x == x && !__builtin_isinf(x) && x != 0)
			F->mxcsr |= FE_Z;
		break;
	case 0x5d:
	case 0x5f:
		if (unlikely(F->mxcsr & MX_DAZ))
			x = f64_of(a = daz64(a)), y = f64_of(b = daz64(b));
		if (x != x || y != y)
			F->mxcsr |= FE_I;
		return (op == 0x5d ? x < y : x > y) ? a : b;
	}
	if (unlikely(r != r)) {
		if (F->mxcsr & MX_DAZ) {
			a = daz64(a), b = daz64(b);
			if (op == 0x51 && !(b << 1))
				return b;
		}
		return x86_fix_nan64(c, a, b);
	}
	if (unlikely(F->mxcsr & MX_SPECIAL)) {
		if (F->mxcsr & MX_DAZ) {	/* 0 * inf, 0 / 0 after flushing */
			x = f64_of(a = daz64(a));
			y = f64_of(b = daz64(b));
			r = op == 0x59 ? x * y : op == 0x5e ? x / y : 0;
			if (r != r)
				return x86_fix_nan64(c, a, b);
		}
		return soft64(c, op, a, b);
	}
	return u64_of(r);
}
static __always_inline u32 op32(struct x86_cpu *c, u32 op, u32 a, u32 b)
{
	float x = f32_of(a), y = f32_of(b), r;

	switch (op) {
	case 0x51: r = __builtin_sqrtf(y); a = b; break;
	case 0x58: r = x + y; break;
	case 0x59: r = x * y; break;
	case 0x5c: r = x - y; break;
	case 0x5e:
		r = x / y;
		if (y == 0 && x == x && !__builtin_isinf(x) && x != 0)
			F->mxcsr |= FE_Z;
		break;
	case 0x5d:
	case 0x5f:
		if (unlikely(F->mxcsr & MX_DAZ))
			x = f32_of(a = daz32(a)), y = f32_of(b = daz32(b));
		if (x != x || y != y)
			F->mxcsr |= FE_I;
		return (op == 0x5d ? x < y : x > y) ? a : b;
	}
	if (unlikely(r != r)) {
		if (F->mxcsr & MX_DAZ) {
			a = daz32(a), b = daz32(b);
			if (op == 0x51 && !(b << 1))
				return b;
		}
		return x86_fix_nan32(c, a, b);
	}
	if (unlikely(F->mxcsr & MX_SPECIAL)) {
		if (F->mxcsr & MX_DAZ) {
			x = f32_of(a = daz32(a));
			y = f32_of(b = daz32(b));
			r = op == 0x59 ? x * y : op == 0x5e ? x / y : 0;
			if (r != r)
				return x86_fix_nan32(c, a, b);
		}
		return soft32(c, op, a, b);
	}
	return u32_of(r);
}

/* conversions */
static u64 cvt_ss2sd(struct x86_cpu *c, u32 a)
{
	if (unlikely(isnan32(a))) {
		if (!(a & Q32))
			F->mxcsr |= FE_I;
		return (u64)(a & 0x80000000) << 32 | 0xfffULL << 51 | (u64)(a & 0x7fffff) << 29;
	}
	if (F->mxcsr & MX_DAZ)
		a = daz32(a);
	return u64_of(f32_of(a));
}
static u32 cvt_sd2ss(struct x86_cpu *c, u64 a)
{
	if (unlikely(isnan64(a))) {
		if (!(a & Q64))
			F->mxcsr |= FE_I;
		return (u32)(a >> 32 & 0x80000000) | 0x7fc00000 | (u32)(a >> 29 & 0x7fffff);
	}
	if (unlikely(F->mxcsr & MX_SPECIAL)) {
		u32 fl = 0, r, mx = F->mxcsr;
		bool up;

		if (mx & MX_DAZ)
			a = daz64(a);
		r = RC(mx) ? xf_to32(xf_from64(a), RC(mx), &fl, &up) : u32_of((float)f64_of(a));
		F->mxcsr |= fl;
		return mx & MX_FTZ ? daz32(r) : r;
	}
	return u32_of((float)f64_of(a));
}
static u64 cvt_i2sd(struct x86_cpu *c, s64 v)
{
	if (unlikely(RC(F->mxcsr))) {
		u32 fl = 0;
		bool up;
		u64 r = xf_to64(v ? xf_int(v) : xf_zero(0), RC(F->mxcsr), &fl, &up);

		F->mxcsr |= fl;
		return r;
	}
	return u64_of((double)v);
}
static u32 cvt_i2ss(struct x86_cpu *c, s64 v)
{
	if (unlikely(RC(F->mxcsr))) {
		u32 fl = 0;
		bool up;
		u32 r = xf_to32(v ? xf_int(v) : xf_zero(0), RC(F->mxcsr), &fl, &up);

		F->mxcsr |= fl;
		return r;
	}
	return u32_of((float)v);
}
static __always_inline double round64(double x, u32 rc)
{
	switch (rc) {
	case 0: return __builtin_rint(x);
	case 1: return __builtin_floor(x);
	case 2: return __builtin_ceil(x);
	default: return __builtin_trunc(x);
	}
}
static __always_inline float round32(float x, u32 rc)
{
	switch (rc) {
	case 0: return __builtin_rintf(x);
	case 1: return __builtin_floorf(x);
	case 2: return __builtin_ceilf(x);
	default: return __builtin_truncf(x);
	}
}
static u64 cvt_d2i(struct x86_cpu *c, double x, bool w, u32 rc)
{
	x = round64(x, rc);
	if (w) {
		if (x >= -0x1p63 && x < 0x1p63)
			return (s64)x;
		F->mxcsr |= FE_I;
		return 1ULL << 63;
	}
	if (x >= -0x1p31 && x < 0x1p31)
		return (u32)(s32)x;
	F->mxcsr |= FE_I;
	return 1U << 31;
}

static u64 rnd_sd(struct x86_cpu *c, u64 a, u32 imm)
{
	if (isnan64(a))
		return x86_fix_nan64(c, a, a);
	if (F->mxcsr & MX_DAZ)
		a = daz64(a);
	return u64_of(__builtin_copysign(round64(f64_of(a), imm & 4 ? RC(F->mxcsr) : imm & 3), f64_of(a)));
}
static u32 rnd_ss(struct x86_cpu *c, u32 a, u32 imm)
{
	if (isnan32(a))
		return x86_fix_nan32(c, a, a);
	if (F->mxcsr & MX_DAZ)
		a = daz32(a);
	return u32_of(__builtin_copysignf(round32(f32_of(a), imm & 4 ? RC(F->mxcsr) : imm & 3), f32_of(a)));
}

static __always_inline bool fcmp(double x, double y, u32 pred)
{
	bool r;

	switch (pred & 3) {
	case 0: r = x == y; break;
	case 1: r = x < y; break;
	case 2: r = x <= y; break;
	default: r = x != x || y != y; break;
	}
	return r ^ (pred >> 2 & 1);
}

static void comis(struct x86_cpu *c, double x, double y)
{
	c->cc_op = CC(CC_FLAGS, 0);
	c->cc_src = x != x || y != y ? FL_ZF | FL_PF | FL_CF : x > y ? 0 : x < y ? FL_CF : FL_ZF;
}

/* operands of compares and conversions, with denormals flushed if asked to */
static __always_inline double PD(struct x86_cpu *c, const union vr *v, int k)
{
	return unlikely(F->mxcsr & MX_DAZ) ? f64_of(daz64(v->q[k])) : v->pd[k];
}
static __always_inline float PS(struct x86_cpu *c, const union vr *v, int k)
{
	return unlikely(F->mxcsr & MX_DAZ) ? f32_of(daz32(v->d[k])) : v->ps[k];
}

/* ------------------------------------------------- operands */

static __always_inline bool ldv(struct x86_cpu *c, const struct x86_insn *i, union vr *v, u32 n)
{
	u64 ea;
	void *p;

	if (i->mod3) {
		*v = *XMM(i->rm);
		return true;
	}
	ea = x86_ea(c, i);
	if (n == 16) {
		p = tlb_r_ptr(c, ea, 16);
		if (likely(p)) {
			__builtin_memcpy(v, p, 16);
			return true;
		}
		return x86_rd_buf(c, ea, v, 16);
	}
	v->q[0] = v->q[1] = 0;
	if (n == 8)
		v->q[0] = ld64(c, ea);
	else if (n == 4)
		v->q[0] = ld32(c, ea);
	else
		v->q[0] = ld16(c, ea);
	return !c->exc;
}
static __always_inline bool stv(struct x86_cpu *c, const struct x86_insn *i, const union vr *v)
{
	u64 ea = x86_ea(c, i);
	void *p = tlb_w_ptr(c, ea, 16);

	if (likely(p)) {
		__builtin_memcpy(p, v, 16);
		return true;
	}
	return x86_wr_buf(c, ea, v, 16);
}
static void mmx_plain(struct x86_cpu *c)
{
#ifndef JIT_CHECK
	if (likely(!F->fvs))
		return;
#endif
	x86_fpu_plain(F);
}
static struct fp80 *mmx(struct x86_cpu *c, u32 r)
{
	mmx_plain(c);
	return &F->st[r];
}
static void mmx_enter(struct x86_cpu *c)
{
	mmx_plain(c);
	F->top = 0;
	F->tags = 0xff;
}
static bool ldm(struct x86_cpu *c, const struct x86_insn *i, union vr *v)
{
	v->q[1] = 0;
	v->q[0] = i->mod3 ? mmx(c, i->rm & 7)->m : ld64(c, x86_ea(c, i));
	return !c->exc;
}
static void setm(struct x86_cpu *c, u32 r, u64 v)
{
	mmx_enter(c);
	F->st[r & 7].m = v;
	F->st[r & 7].se = 0xffff;
}

/* ---------------------------------------------------- packed integers */

static __always_inline s32 sat(s32 v, s32 lo, s32 hi) { return v < lo ? lo : v > hi ? hi : v; }

/* r = d op s for the 0F map; false if there is no such operation */
static bool int_op(u32 op, union vr *r, const union vr *d, const union vr *s)
{
	int k;

#define EACH(n, f, expr) do {							\
	for (k = 0; k < (n); k++)						\
		r->f[k] = ({ __typeof__(d->f[0]) A = d->f[k], B = s->f[k]; (void)A; (void)B; (expr); }); \
	return true;								\
} while (0)
#define SHIFT(n, f, bits, expr, big) do {					\
	u64 N = s->q[0];							\
	for (k = 0; k < (n); k++) {						\
		__typeof__(d->f[0]) A = d->f[k];				\
		r->f[k] = N < (bits) ? (expr) : (big);				\
	}									\
	return true;								\
} while (0)

	switch (op) {
	case 0x60:
		for (k = 0; k < 8; k++) {
			r->b[2 * k] = d->b[k];
			r->b[2 * k + 1] = s->b[k];
		}
		return true;
	case 0x61:
		for (k = 0; k < 4; k++) {
			r->w[2 * k] = d->w[k];
			r->w[2 * k + 1] = s->w[k];
		}
		return true;
	case 0x62:
		r->d[0] = d->d[0]; r->d[1] = s->d[0]; r->d[2] = d->d[1]; r->d[3] = s->d[1];
		return true;
	case 0x68:
		for (k = 0; k < 8; k++) {
			r->b[2 * k] = d->b[k + 8];
			r->b[2 * k + 1] = s->b[k + 8];
		}
		return true;
	case 0x69:
		for (k = 0; k < 4; k++) {
			r->w[2 * k] = d->w[k + 4];
			r->w[2 * k + 1] = s->w[k + 4];
		}
		return true;
	case 0x6a:
		r->d[0] = d->d[2]; r->d[1] = s->d[2]; r->d[2] = d->d[3]; r->d[3] = s->d[3];
		return true;
	case 0x6c: r->q[0] = d->q[0]; r->q[1] = s->q[0]; return true;
	case 0x6d: r->q[0] = d->q[1]; r->q[1] = s->q[1]; return true;
	case 0x63:
		for (k = 0; k < 8; k++) {
			r->sb[k] = sat(d->sw[k], -128, 127);
			r->sb[k + 8] = sat(s->sw[k], -128, 127);
		}
		return true;
	case 0x67:
		for (k = 0; k < 8; k++) {
			r->b[k] = sat(d->sw[k], 0, 255);
			r->b[k + 8] = sat(s->sw[k], 0, 255);
		}
		return true;
	case 0x6b:
		for (k = 0; k < 4; k++) {
			r->sw[k] = sat(d->sd[k], -32768, 32767);
			r->sw[k + 4] = sat(s->sd[k], -32768, 32767);
		}
		return true;
	case 0x64: EACH(16, sb, A > B ? -1 : 0);
	case 0x65: EACH(8, sw, A > B ? -1 : 0);
	case 0x66: EACH(4, sd, A > B ? -1 : 0);
	case 0x74: EACH(16, sb, A == B ? -1 : 0);
	case 0x75: EACH(8, sw, A == B ? -1 : 0);
	case 0x76: EACH(4, sd, A == B ? -1 : 0);
	case 0xd1: SHIFT(8, w, 16, A >> N, 0);
	case 0xd2: SHIFT(4, d, 32, A >> N, 0);
	case 0xd3: SHIFT(2, q, 64, A >> N, 0);
	case 0xe1: SHIFT(8, sw, 16, A >> N, A >> 15);
	case 0xe2: SHIFT(4, sd, 32, A >> N, A >> 31);
	case 0xf1: SHIFT(8, w, 16, A << N, 0);
	case 0xf2: SHIFT(4, d, 32, A << N, 0);
	case 0xf3: SHIFT(2, q, 64, A << N, 0);
	case 0xd4: EACH(2, q, A + B);
	case 0xd5: EACH(8, w, (u32)A * B);
	case 0xd8: EACH(16, b, A > B ? A - B : 0);
	case 0xd9: EACH(8, w, A > B ? A - B : 0);
	case 0xda: EACH(16, b, A < B ? A : B);
	case 0xdb: EACH(2, q, A & B);
	case 0xdc: EACH(16, b, A + B > 255 ? 255 : A + B);
	case 0xdd: EACH(8, w, A + B > 65535 ? 65535 : A + B);
	case 0xde: EACH(16, b, A > B ? A : B);
	case 0xdf: EACH(2, q, ~A & B);
	case 0xe0: EACH(16, b, (A + B + 1) >> 1);
	case 0xe3: EACH(8, w, (A + B + 1) >> 1);
	case 0xe4: EACH(8, w, ((u32)A * B) >> 16);
	case 0xe5: EACH(8, sw, (A * B) >> 16);
	case 0xe8: EACH(16, sb, sat(A - B, -128, 127));
	case 0xe9: EACH(8, sw, sat(A - B, -32768, 32767));
	case 0xea: EACH(8, sw, A < B ? A : B);
	case 0xeb: EACH(2, q, A | B);
	case 0xec: EACH(16, sb, sat(A + B, -128, 127));
	case 0xed: EACH(8, sw, sat(A + B, -32768, 32767));
	case 0xee: EACH(8, sw, A > B ? A : B);
	case 0xef: EACH(2, q, A ^ B);
	case 0xf4: EACH(2, q, (u64)(u32)A * (u32)B);
	case 0xf5:
		for (k = 0; k < 4; k++)
			r->d[k] = (u32)(d->sw[2 * k] * s->sw[2 * k]) + (u32)(d->sw[2 * k + 1] * s->sw[2 * k + 1]);
		return true;
	case 0xf6:
		r->q[0] = r->q[1] = 0;
		for (k = 0; k < 16; k++)
			r->q[k >> 3] += d->b[k] > s->b[k] ? d->b[k] - s->b[k] : s->b[k] - d->b[k];
		return true;
	case 0xf8: EACH(16, b, A - B);
	case 0xf9: EACH(8, w, A - B);
	case 0xfa: EACH(4, d, A - B);
	case 0xfb: EACH(2, q, A - B);
	case 0xfc: EACH(16, b, A + B);
	case 0xfd: EACH(8, w, A + B);
	case 0xfe: EACH(4, d, A + B);
	}
	return false;
}

/* 0F38 00-0B, 1C-1E (SSSE3), also available as MMX */
static bool ssse3_op(u32 op, union vr *r, const union vr *d, const union vr *s)
{
	int k;

#define HORIZ(n, f, expr) do {							\
	for (k = 0; k < (n) / 2; k++) {						\
		__typeof__(r->f[0]) A = d->f[2 * k], B = d->f[2 * k + 1];	\
		r->f[k] = (expr);						\
		A = s->f[2 * k]; B = s->f[2 * k + 1];				\
		r->f[k + (n) / 2] = (expr);					\
	}									\
	return true;								\
} while (0)
	switch (op) {
	case 0x00: EACH(16, b, B & 0x80 ? 0 : d->b[B & 15]);
	case 0x01: HORIZ(8, w, A + B);
	case 0x02: HORIZ(4, d, A + B);
	case 0x03: HORIZ(8, sw, sat(A + B, -32768, 32767));
	case 0x04:
		for (k = 0; k < 8; k++)
			r->sw[k] = sat(d->b[2 * k] * s->sb[2 * k] + d->b[2 * k + 1] * s->sb[2 * k + 1], -32768, 32767);
		return true;
	case 0x05: HORIZ(8, w, A - B);
	case 0x06: HORIZ(4, d, A - B);
	case 0x07: HORIZ(8, sw, sat(A - B, -32768, 32767));
	case 0x08: EACH(16, b, (s8)B < 0 ? -A : B ? A : 0);
	case 0x09: EACH(8, w, (s16)B < 0 ? -A : B ? A : 0);
	case 0x0a: EACH(4, d, (s32)B < 0 ? -A : B ? A : 0);
	case 0x0b: EACH(8, sw, (((A * B) >> 14) + 1) >> 1);
	case 0x1c: EACH(16, b, (s8)B < 0 ? -B : B);
	case 0x1d: EACH(8, w, (s16)B < 0 ? -B : B);
	case 0x1e: EACH(4, d, (s32)B < 0 ? -B : B);
	}
	return false;
}

/* ----------------------------------------------- string compare (4.2) */

static void pcmpstr(struct x86_cpu *c, const struct x86_insn *i, const union vr *b)
{
	const union vr *a = XMM(i->reg);
	u32 op = i->op & 3, imm = (u8)i->imm;	/* 0 estrm, 1 estri, 2 istrm, 3 istri */
	int n = imm & 1 ? 8 : 16, la = n, lb = n, k, j;
	u32 res = 0, all = (1u << n) - 1, f;

#define EL(v, k) (imm & 1 ? (imm & 2 ? (s32)(v)->sw[k] : (v)->w[k]) : (imm & 2 ? (s32)(v)->sb[k] : (v)->b[k]))
	if (op & 2) {
		for (la = 0; la < n && EL(a, la); la++) ;
		for (lb = 0; lb < n && EL(b, lb); lb++) ;
	} else {
		s64 x = i->rex & 8 ? (s64)c->r[RAX] : (s32)c->r[RAX];
		s64 y = i->rex & 8 ? (s64)c->r[RDX] : (s32)c->r[RDX];

		x = x < 0 ? -(u64)x : (u64)x;
		y = y < 0 ? -(u64)y : (u64)y;
		if (x >= 0 && x < n)
			la = x;
		if (y >= 0 && y < n)
			lb = y;
	}
	switch (imm >> 2 & 3) {
	case 0:			/* equal any */
		for (j = 0; j < lb; j++)
			for (k = 0; k < la; k++)
				if (EL(a, k) == EL(b, j))
					res |= 1 << j;
		break;
	case 1:			/* ranges */
		for (j = 0; j < lb; j++)
			for (k = 0; k + 1 < la; k += 2)
				if (EL(b, j) >= EL(a, k) && EL(b, j) <= EL(a, k + 1))
					res |= 1 << j;
		break;
	case 2:			/* equal each */
		for (j = 0; j < n; j++)
			if (j < la && j < lb ? EL(a, j) == EL(b, j) : j >= la && j >= lb)
				res |= 1 << j;
		break;
	case 3:			/* equal ordered */
		for (j = 0; j < n; j++) {
			bool ok = true;

			for (k = 0; k < la && j + k < n; k++)
				if (j + k >= lb || EL(a, k) != EL(b, j + k))
					ok = false;
			if (ok)
				res |= 1 << j;
		}
		break;
	}
	if (imm & 0x10)
		res ^= imm & 0x20 ? (1u << lb) - 1 : all;
	f = (res ? FL_CF : 0) | (lb < n ? FL_ZF : 0) | (la < n ? FL_SF : 0) | (res & 1 ? FL_OF : 0);
	if (op & 1) {
		c->r[RCX] = !res ? n : imm & 0x40 ? 31 - __builtin_clz(res) : __builtin_ctz(res);
	} else {
		union vr r = { .q = { 0, 0 } };

		if (imm & 0x40) {
			for (k = 0; k < n; k++)
				if (res >> k & 1) {
					if (imm & 1)
						r.w[k] = 0xffff;
					else
						r.b[k] = 0xff;
				}
		} else {
			r.d[0] = res;
		}
		*XMM(0) = r;
	}
	c->cc_op = CC(CC_FLAGS, 0);
	c->cc_src = f;
}

/* ------------------------------------------------------------- 0F 38 */

static int sse_0f38(struct x86_cpu *c, const struct x86_insn *i, u32 op, u32 pp)
{
	union vr *d = XMM(i->reg), s, r;
	int k;

	if (op <= 0x0b || (op >= 0x1c && op <= 0x1e)) {
		if (pp == 0) {
			union vr m = { .q = { mmx(c, i->reg & 7)->m, 0 } };

			if (!ldm(c, i, &s))
				return 1;
			if (op == 0) {
				s.q[0] &= 0x8787878787878787ULL;
			} else if ((op & 3) && op < 8) {
				m.q[1] = s.q[0];
				s.q[0] = 0;
			}
			ssse3_op(op, &r, &m, &s);
			setm(c, i->reg, r.q[0]);
			return 0;
		}
		if (pp != 1)
			UD();
		if (!ldv(c, i, &s, 16))
			return 1;
		ssse3_op(op, &r, d, &s);
		*d = r;
		return 0;
	}
	if (pp != 1)
		UD();
#define SRC(n) do { if (!ldv(c, i, &s, n)) return 1; } while (0)
#define WIDEN(n, df, sf, bytes) do { SRC(bytes); for (k = 0; k < (n); k++) r.df[k] = s.sf[k]; } while (0)
#define ELEM(n, f, expr) do { SRC(16); for (k = 0; k < (n); k++)			\
	r.f[k] = ({ __typeof__(r.f[0]) A = d->f[k], B = s.f[k]; (expr); }); } while (0)
	switch (op) {
	case 0x10:
		SRC(16);
		for (k = 0; k < 16; k++)
			r.b[k] = XMM(0)->sb[k] < 0 ? s.b[k] : d->b[k];
		break;
	case 0x14:
		SRC(16);
		for (k = 0; k < 4; k++)
			r.d[k] = XMM(0)->sd[k] < 0 ? s.d[k] : d->d[k];
		break;
	case 0x15:
		SRC(16);
		for (k = 0; k < 2; k++)
			r.q[k] = XMM(0)->sq[k] < 0 ? s.q[k] : d->q[k];
		break;
	case 0x17:
		SRC(16);
		c->cc_op = CC(CC_FLAGS, 0);
		c->cc_src = ((d->q[0] & s.q[0]) | (d->q[1] & s.q[1]) ? 0 : FL_ZF) |
			    ((~d->q[0] & s.q[0]) | (~d->q[1] & s.q[1]) ? 0 : FL_CF);
		return 0;
	case 0x20: WIDEN(8, w, sb, 8); break;
	case 0x21: WIDEN(4, d, sb, 4); break;
	case 0x22: WIDEN(2, q, sb, 2); break;
	case 0x23: WIDEN(4, d, sw, 8); break;
	case 0x24: WIDEN(2, q, sw, 4); break;
	case 0x25: WIDEN(2, q, sd, 8); break;
	case 0x30: WIDEN(8, w, b, 8); break;
	case 0x31: WIDEN(4, d, b, 4); break;
	case 0x32: WIDEN(2, q, b, 2); break;
	case 0x33: WIDEN(4, d, w, 8); break;
	case 0x34: WIDEN(2, q, w, 4); break;
	case 0x35: WIDEN(2, q, d, 8); break;
	case 0x28: ELEM(2, q, (u64)((s64)(s32)A * (s32)B)); break;
	case 0x29: ELEM(2, q, A == B ? ~0ULL : 0); break;
	case 0x2a:
		if (i->mod3)
			UD();
		SRC(16);
		r = s;
		break;
	case 0x2b:
		SRC(16);
		for (k = 0; k < 4; k++) {
			r.w[k] = sat(d->sd[k], 0, 65535);
			r.w[k + 4] = sat(s.sd[k], 0, 65535);
		}
		break;
	case 0x37: ELEM(2, sq, A > B ? -1 : 0); break;
	case 0x38: ELEM(16, sb, A < B ? A : B); break;
	case 0x39: ELEM(4, sd, A < B ? A : B); break;
	case 0x3a: ELEM(8, w, A < B ? A : B); break;
	case 0x3b: ELEM(4, d, A < B ? A : B); break;
	case 0x3c: ELEM(16, sb, A > B ? A : B); break;
	case 0x3d: ELEM(4, sd, A > B ? A : B); break;
	case 0x3e: ELEM(8, w, A > B ? A : B); break;
	case 0x3f: ELEM(4, d, A > B ? A : B); break;
	case 0x40: ELEM(4, d, A * B); break;
	case 0x41: {
		u32 best = 0;

		SRC(16);
		for (k = 1; k < 8; k++)
			if (s.w[k] < s.w[best])
				best = k;
		r.q[0] = s.w[best] | best << 16;
		r.q[1] = 0;
		break;
	}
	default:
		UD();
	}
	*d = r;
	return 0;
}

/* ------------------------------------------------------------- 0F 3A */

static int sse_0f3a(struct x86_cpu *c, const struct x86_insn *i, u32 op, u32 pp)
{
	union vr *d = XMM(i->reg), s, r;
	u32 imm = (u8)i->imm;
	int k;

	if (op == 0x0f) {
		u8 t[48];

		__builtin_memset(t, 0, sizeof(t));
		if (pp == 0) {
			if (!ldm(c, i, &s))
				return 1;
			__builtin_memcpy(t, &s, 8);
			__builtin_memcpy(t + 8, &mmx(c, i->reg & 7)->m, 8);
			__builtin_memcpy(&r, t + (imm > 16 ? 16 : imm), 8);
			setm(c, i->reg, r.q[0]);
			return 0;
		}
		SRC(16);
		__builtin_memcpy(t, &s, 16);
		__builtin_memcpy(t + 16, d, 16);
		__builtin_memcpy(d, t + (imm > 32 ? 32 : imm), 16);
		return 0;
	}
	if (pp != 1)
		UD();
	r = *d;
	switch (op) {
	case 0x08:
		SRC(16);
		for (k = 0; k < 4; k++)
			r.d[k] = rnd_ss(c, s.d[k], imm);
		break;
	case 0x09:
		SRC(16);
		for (k = 0; k < 2; k++)
			r.q[k] = rnd_sd(c, s.q[k], imm);
		break;
	case 0x0a:
		SRC(4);
		r.d[0] = rnd_ss(c, s.d[0], imm);
		break;
	case 0x0b:
		SRC(8);
		r.q[0] = rnd_sd(c, s.q[0], imm);
		break;
	case 0x0c:
		SRC(16);
		for (k = 0; k < 4; k++)
			if (imm >> k & 1)
				r.d[k] = s.d[k];
		break;
	case 0x0d:
		SRC(16);
		for (k = 0; k < 2; k++)
			if (imm >> k & 1)
				r.q[k] = s.q[k];
		break;
	case 0x0e:
		SRC(16);
		for (k = 0; k < 8; k++)
			if (imm >> k & 1)
				r.w[k] = s.w[k];
		break;
	case 0x14: case 0x15: case 0x16: case 0x17: {
		u32 lsz = op == 0x14 ? 0 : op == 0x15 ? 1 : op == 0x16 && i->rex & 8 ? 3 : 2;
		u64 v = op == 0x14 ? d->b[imm & 15] : op == 0x15 ? d->w[imm & 7] :
			lsz == 3 ? d->q[imm & 1] : d->d[imm & 3];

		if (i->mod3) {
			c->r[i->rm] = v;
		} else {
			st(c, x86_ea(c, i), v, lsz);
			if (c->exc)
				return 1;
		}
		return 0;
	}
	case 0x20: case 0x22: {
		u32 lsz = op == 0x20 ? 0 : i->rex & 8 ? 3 : 2;
		u64 v = i->mod3 ? c->r[i->rm] : ld(c, x86_ea(c, i), lsz);

		if (c->exc)
			return 1;
		if (op == 0x20)
			r.b[imm & 15] = v;
		else if (lsz == 3)
			r.q[imm & 1] = v;
		else
			r.d[imm & 3] = v;
		break;
	}
	case 0x21:
		SRC(4);
		r.d[imm >> 4 & 3] = i->mod3 ? s.d[imm >> 6] : s.d[0];
		for (k = 0; k < 4; k++)
			if (imm >> k & 1)
				r.d[k] = 0;
		break;
	case 0x40: {
		u32 t[4], x;

		SRC(16);
		for (k = 0; k < 4; k++)
			t[k] = imm >> (4 + k) & 1 ? op32(c, 0x59, d->d[k], s.d[k]) : 0;
		x = op32(c, 0x58, op32(c, 0x58, t[0], t[1]), op32(c, 0x58, t[2], t[3]));
		for (k = 0; k < 4; k++)
			r.d[k] = imm >> k & 1 ? x : 0;
		break;
	}
	case 0x41: {
		u64 t[2], x;

		SRC(16);
		for (k = 0; k < 2; k++)
			t[k] = imm >> (4 + k) & 1 ? op64(c, 0x59, d->q[k], s.q[k]) : 0;
		x = op64(c, 0x58, t[0], t[1]);
		for (k = 0; k < 2; k++)
			r.q[k] = imm >> k & 1 ? x : 0;
		break;
	}
	case 0x42: {
		const u8 *a = d->b + (imm & 4), *b;
		int j;

		SRC(16);
		b = s.b + (imm & 3) * 4;
		for (k = 0; k < 8; k++) {
			u32 sum = 0;

			for (j = 0; j < 4; j++)
				sum += a[k + j] > b[j] ? a[k + j] - b[j] : b[j] - a[k + j];
			r.w[k] = sum;
		}
		break;
	}
	case 0x44: {
		u64 a, b, lo = 0, hi = 0, tl[16], th[16];

		SRC(16);
		a = d->q[imm & 1];
		b = s.q[imm >> 4 & 1];
		tl[0] = th[0] = th[1] = 0;
		tl[1] = a;
		for (k = 2; k < 16; k += 2) {
			tl[k] = tl[k / 2] << 1;
			th[k] = th[k / 2] << 1 | tl[k / 2] >> 63;
			tl[k + 1] = tl[k] ^ a;
			th[k + 1] = th[k];
		}
		for (k = 60; k >= 0; k -= 4) {
			hi = hi << 4 | lo >> 60;
			lo <<= 4;
			lo ^= tl[b >> k & 15];
			hi ^= th[b >> k & 15];
		}
		r.q[0] = lo;
		r.q[1] = hi;
		break;
	}
	case 0x60: case 0x61: case 0x62: case 0x63:
		SRC(16);
		pcmpstr(c, i, &s);
		return 0;
	default:
		UD();
	}
	*d = r;
	return 0;
}

/* ------------------------------------------------------------- 0F AE */

static int grp15(struct x86_cpu *c, const struct x86_insn *i, u32 pp)
{
	u32 n = i->modrm >> 3 & 7;
	u8 buf[X86_XSAVE_SIZE] __attribute__((aligned(8)));
	u64 ea;
	u32 v;

	if (i->mod3) {
		if (pp == 0 && n >= 5)		/* lfence mfence sfence */
			return 0;
		UD();
	}
	ea = x86_ea(c, i);
	switch (n) {
	case 0:
		if (ea & 15) {
			c->exc = EXIT_GP;
			return 1;
		}
		x86_fxsave(F, buf);
		return x86_wr_buf(c, ea, buf, 464) ? 0 : 1;
	case 1:
		if (ea & 15) {
			c->exc = EXIT_GP;
			return 1;
		}
		if (!x86_rd_buf(c, ea, buf, 416))
			return 1;
		__builtin_memcpy(&v, buf + 24, 4);
		if (v & ~0xffffU) {
			c->exc = EXIT_GP;
			return 1;
		}
		x86_fxrstor(F, buf);
		return 0;
	case 2:
		v = ld32(c, ea);
		if (c->exc)
			return 1;
		if (v & ~0xffffU) {
			c->exc = EXIT_GP;
			return 1;
		}
		F->mxcsr = v;
		return 0;
	case 3:
		st32(c, ea, F->mxcsr);
		return c->exc != 0;
	case 4: case 5:		/* xsave, xrstor */
		if (pp)
			UD();
		if (ea & 63) {
			c->exc = EXIT_GP;
			return 1;
		}
		v = c->r[RAX] & X86_XFEATURES;
		if (!x86_rd_buf(c, ea, buf, sizeof(buf)))
			return 1;
		if (n == 4) {
			x86_xsave(F, buf, v);
			return x86_wr_buf(c, ea, buf, sizeof(buf)) ? 0 : 1;
		}
		/* features that are not there, the compact form, bits of mxcsr that do not exist */
		if (*(u64 *)(buf + 512) & ~X86_XFEATURES || *(u64 *)(buf + 520) || *(u64 *)(buf + 528) || (v & 6 && *(u32 *)(buf + 24) & ~0xffffU)) {
			c->exc = EXIT_GP;
			return 1;
		}
		x86_xrstor(F, buf, v);
		return 0;
	case 7:			/* clflush: only checks the address */
		ld8(c, ea);
		return c->exc != 0;
	}
	UD();
}

/* ---------------------------------------------------------------- 0F */

/* which of the prefixes none, 66, F3, F2 (bits 0..3) exist for an opcode */
const u8 x86_pfx_ok[256] = {
	[0x10 ... 0x12] = 15, [0x13 ... 0x15] = 3, [0x16] = 7, [0x17] = 3,
	[0x28 ... 0x29] = 3, [0x2a] = 15, [0x2b] = 3, [0x2c ... 0x2d] = 15, [0x2e ... 0x2f] = 3,
	[0x50] = 3, [0x51] = 15, [0x52 ... 0x53] = 5, [0x54 ... 0x57] = 3, [0x58 ... 0x5a] = 15, [0x5b] = 7, [0x5c ... 0x5f] = 15,
	[0x60 ... 0x6b] = 3, [0x6c ... 0x6d] = 2, [0x6e] = 3, [0x6f] = 7,
	[0x70] = 15, [0x71 ... 0x76] = 3, [0x77] = 1, [0x7c ... 0x7d] = 10, [0x7e ... 0x7f] = 7,
	[0xae] = 15, [0xc2] = 15, [0xc4 ... 0xc6] = 3,
	[0xd0] = 10, [0xd1 ... 0xd5] = 3, [0xd6] = 14, [0xd7 ... 0xe5] = 3, [0xe6] = 14, [0xe7 ... 0xef] = 3,
	[0xf0] = 8, [0xf1 ... 0xfe] = 3,
};

static int sse_0f(struct x86_cpu *c, const struct x86_insn *i, u32 op, u32 pp)
{
	union vr *d = XMM(i->reg), s, r;
	u32 imm = (u8)i->imm;
	u64 v;
	int k;

	if (unlikely(!(x86_pfx_ok[op] >> pp & 1)))
		UD();
	switch (op) {
	case 0x10:
		if (pp < 2) {
			SRC(16);
			*d = s;
		} else if (pp == 2) {
			SRC(4);
			d->d[0] = s.d[0];
			if (!i->mod3)
				d->d[1] = 0, d->q[1] = 0;
		} else {
			SRC(8);
			d->q[0] = s.q[0];
			if (!i->mod3)
				d->q[1] = 0;
		}
		return 0;
	case 0x11:
		if (i->mod3) {
			if (pp < 2)
				*XMM(i->rm) = *d;
			else if (pp == 2)
				XMM(i->rm)->d[0] = d->d[0];
			else
				XMM(i->rm)->q[0] = d->q[0];
			return 0;
		}
		if (pp < 2)
			return !stv(c, i, d);
		if (pp == 2)
			st32(c, x86_ea(c, i), d->d[0]);
		else
			st64(c, x86_ea(c, i), d->q[0]);
		return c->exc != 0;
	case 0x12:
		if (pp == 0 && i->mod3) {
			d->q[0] = XMM(i->rm)->q[1];
		} else if (pp < 2) {
			if (i->mod3)
				UD();
			SRC(8);
			d->q[0] = s.q[0];
		} else if (pp == 2) {
			SRC(16);
			d->d[0] = d->d[1] = s.d[0];
			d->d[2] = d->d[3] = s.d[2];
		} else {
			SRC(8);
			d->q[0] = d->q[1] = s.q[0];
		}
		return 0;
	case 0x13:
	case 0x17:
		if (i->mod3 || pp > 1)
			UD();
		st64(c, x86_ea(c, i), d->q[op == 0x17]);
		return c->exc != 0;
	case 0x14:
	case 0x15:
		SRC(16);
		if (pp == 0)
			int_op(op == 0x14 ? 0x62 : 0x6a, &r, d, &s);
		else if (pp == 1)
			int_op(op == 0x14 ? 0x6c : 0x6d, &r, d, &s);
		else
			UD();
		*d = r;
		return 0;
	case 0x16:
		if (pp == 2) {
			SRC(16);
			d->d[0] = d->d[1] = s.d[1];
			d->d[2] = d->d[3] = s.d[3];
			return 0;
		}
		if (pp > 1 || (pp == 1 && i->mod3))
			UD();
		SRC(8);
		d->q[1] = s.q[0];
		return 0;
	case 0x28:
		SRC(16);
		*d = s;
		return 0;
	case 0x29:
		if (i->mod3) {
			*XMM(i->rm) = *d;
			return 0;
		}
		return !stv(c, i, d);
	case 0x2b:
		if (i->mod3 || pp > 1)
			UD();
		return !stv(c, i, d);
	case 0x2a:
		if (pp < 2) {			/* cvtpi2ps / cvtpi2pd */
			if (!ldm(c, i, &s))
				return 1;
			if (i->mod3)
				mmx_enter(c);
			if (pp == 0) {
				d->d[0] = cvt_i2ss(c, s.sd[0]);
				d->d[1] = cvt_i2ss(c, s.sd[1]);
			} else {
				d->q[0] = cvt_i2sd(c, s.sd[0]);
				d->q[1] = cvt_i2sd(c, s.sd[1]);
			}
			return 0;
		}
		if (i->mod3)
			v = c->r[i->rm];
		else
			v = i->rex & 8 ? ld64(c, x86_ea(c, i)) : ld32(c, x86_ea(c, i));
		if (c->exc)
			return 1;
		if (!(i->rex & 8))
			v = (s64)(s32)v;
		if (pp == 2)
			d->d[0] = cvt_i2ss(c, v);
		else
			d->q[0] = cvt_i2sd(c, v);
		return 0;
	case 0x2c:
	case 0x2d: {
		u32 rc = op == 0x2c ? 3 : RC(F->mxcsr);

		if (pp < 2) {
			SRC(pp ? 16 : 8);
			r.d[0] = cvt_d2i(c, pp ? PD(c, &s, 0) : PS(c, &s, 0), false, rc);
			r.d[1] = cvt_d2i(c, pp ? PD(c, &s, 1) : PS(c, &s, 1), false, rc);
			setm(c, i->reg, r.q[0]);
			return 0;
		}
		SRC(pp == 2 ? 4 : 8);
		c->r[i->reg] = cvt_d2i(c, pp == 2 ? PS(c, &s, 0) : PD(c, &s, 0), i->rex & 8, rc);
		return 0;
	}
	case 0x2e:
	case 0x2f:
		if (pp == 0) {
			SRC(4);
			comis(c, PS(c, d, 0), PS(c, &s, 0));
		} else if (pp == 1) {
			SRC(8);
			comis(c, PD(c, d, 0), PD(c, &s, 0));
		} else {
			UD();
		}
		return 0;
	case 0x50:
		if (!i->mod3 || pp > 1)
			UD();
		SRC(16);
		c->r[i->reg] = pp ? s.q[0] >> 63 | (s.q[1] >> 63) << 1
				  : s.d[0] >> 31 | (s.d[1] >> 31) << 1 | (s.d[2] >> 31) << 2 | (s.d[3] >> 31) << 3;
		return 0;
	case 0x51: case 0x58: case 0x59: case 0x5c: case 0x5d: case 0x5e: case 0x5f:
		switch (pp) {
		case 0:
			SRC(16);
			for (k = 0; k < 4; k++)
				r.d[k] = op32(c, op, d->d[k], s.d[k]);
			*d = r;
			break;
		case 1:
			SRC(16);
			for (k = 0; k < 2; k++)
				r.q[k] = op64(c, op, d->q[k], s.q[k]);
			*d = r;
			break;
		case 2:
			SRC(4);
			d->d[0] = op32(c, op, d->d[0], s.d[0]);
			break;
		default:
			SRC(8);
			d->q[0] = op64(c, op, d->q[0], s.q[0]);
		}
		return 0;
	case 0x52:
	case 0x53:
		if (pp & 1)
			UD();
		SRC(pp ? 4 : 16);
		for (k = 0; k < (pp ? 1 : 4); k++) {
			float x = f32_of(daz32(s.d[k])), y;

			y = 1.0f / (op == 0x52 ? __builtin_sqrtf(x) : x);
			d->d[k] = y != y ? x86_fix_nan32(c, s.d[k], s.d[k]) : u32_of(y);
		}
		return 0;
	case 0x54: case 0x55: case 0x56: case 0x57:
		SRC(16);
		int_op(op == 0x54 ? 0xdb : op == 0x55 ? 0xdf : op == 0x56 ? 0xeb : 0xef, &r, d, &s);
		*d = r;
		return 0;
	case 0x5a:
		switch (pp) {
		case 0:
			SRC(8);
			d->q[1] = cvt_ss2sd(c, s.d[1]);
			d->q[0] = cvt_ss2sd(c, s.d[0]);
			break;
		case 1:
			SRC(16);
			d->d[0] = cvt_sd2ss(c, s.q[0]);
			d->d[1] = cvt_sd2ss(c, s.q[1]);
			d->q[1] = 0;
			break;
		case 2:
			SRC(4);
			d->q[0] = cvt_ss2sd(c, s.d[0]);
			break;
		default:
			SRC(8);
			d->d[0] = cvt_sd2ss(c, s.q[0]);
		}
		return 0;
	case 0x5b:
		SRC(16);
		for (k = 0; k < 4; k++) {
			if (pp == 0)
				d->d[k] = cvt_i2ss(c, s.sd[k]);
			else if (pp == 3)
				UD();
			else
				d->d[k] = cvt_d2i(c, PS(c, &s, k), false, pp == 2 ? 3 : RC(F->mxcsr));
		}
		return 0;
	case 0xe6:
		if (pp == 2) {
			SRC(8);
			d->q[1] = cvt_i2sd(c, s.sd[1]);
			d->q[0] = cvt_i2sd(c, s.sd[0]);
			return 0;
		}
		if (pp == 0)
			UD();
		SRC(16);
		d->d[0] = cvt_d2i(c, PD(c, &s, 0), false, pp == 1 ? 3 : RC(F->mxcsr));
		d->d[1] = cvt_d2i(c, PD(c, &s, 1), false, pp == 1 ? 3 : RC(F->mxcsr));
		d->q[1] = 0;
		return 0;
	case 0x6e:
		if (i->mod3)
			v = c->r[i->rm];
		else
			v = i->rex & 8 ? ld64(c, x86_ea(c, i)) : ld32(c, x86_ea(c, i));
		if (c->exc)
			return 1;
		if (!(i->rex & 8))
			v = (u32)v;
		if (pp == 0) {
			setm(c, i->reg, v);
		} else {
			d->q[0] = v;
			d->q[1] = 0;
		}
		return 0;
	case 0x7e:
		if (pp == 2) {
			SRC(8);
			d->q[0] = s.q[0];
			d->q[1] = 0;
			return 0;
		}
		v = pp == 0 ? mmx(c, i->reg & 7)->m : d->q[0];
		if (i->mod3)
			c->r[i->rm] = i->rex & 8 ? v : (u32)v;
		else if (i->rex & 8)
			st64(c, x86_ea(c, i), v);
		else
			st32(c, x86_ea(c, i), v);
		if (c->exc)
			return 1;
		if (pp == 0)
			mmx_enter(c);
		return 0;
	case 0x6f:
		if (pp == 0) {
			if (!ldm(c, i, &s))
				return 1;
			setm(c, i->reg, s.q[0]);
			return 0;
		}
		SRC(16);
		*d = s;
		return 0;
	case 0x7f:
		if (pp == 0) {
			v = mmx(c, i->reg & 7)->m;
			if (i->mod3) {
				setm(c, i->rm, v);
				return 0;
			}
			st64(c, x86_ea(c, i), v);
			if (c->exc)
				return 1;
			mmx_enter(c);
			return 0;
		}
		if (i->mod3) {
			*XMM(i->rm) = *d;
			return 0;
		}
		return !stv(c, i, d);
	case 0x70:
		if (pp == 0) {
			if (!ldm(c, i, &s))
				return 1;
			for (k = 0; k < 4; k++)
				r.w[k] = s.w[imm >> 2 * k & 3];
			setm(c, i->reg, r.q[0]);
			return 0;
		}
		SRC(16);
		r = s;
		for (k = 0; k < 4; k++) {
			if (pp == 1)
				r.d[k] = s.d[imm >> 2 * k & 3];
			else if (pp == 2)
				r.w[4 + k] = s.w[4 + (imm >> 2 * k & 3)];
			else
				r.w[k] = s.w[imm >> 2 * k & 3];
		}
		*d = r;
		return 0;
	case 0x71: case 0x72: case 0x73: {
		u32 n = i->modrm >> 3 & 7, o;
		static const u8 map[3][8] = {
			{ 0, 0, 0xd1, 0, 0xe1, 0, 0xf1, 0 },
			{ 0, 0, 0xd2, 0, 0xe2, 0, 0xf2, 0 },
			{ 0, 0, 0xd3, 1, 0, 0, 0xf3, 2 },
		};

		if (!i->mod3 || pp > 1)
			UD();
		o = map[op - 0x71][n];
		if (!o || (o < 3 && !pp))
			UD();
		if (o < 3) {			/* psrldq, pslldq */
			unsigned __int128 x;

			d = XMM(i->rm);
			__builtin_memcpy(&x, d, 16);
			x = imm > 15 ? 0 : o == 1 ? x >> 8 * imm : x << 8 * imm;
			__builtin_memcpy(d, &x, 16);
			return 0;
		}
		s.q[0] = imm;
		s.q[1] = 0;
		if (pp) {
			d = XMM(i->rm);
			int_op(o, &r, d, &s);
			*d = r;
		} else {
			union vr m = { .q = { mmx(c, i->rm & 7)->m, 0 } };

			int_op(o, &r, &m, &s);
			setm(c, i->rm, r.q[0]);
		}
		return 0;
	}
	case 0x77:
		F->top = 0;
		F->tags = 0;
		return 0;
	case 0x7c: case 0x7d: {
		u32 o = op == 0x7c ? 0x58 : 0x5c;

		SRC(16);
		if (pp == 1) {
			r.q[0] = op64(c, o, d->q[0], d->q[1]);
			r.q[1] = op64(c, o, s.q[0], s.q[1]);
		} else if (pp == 3) {
			r.d[0] = op32(c, o, d->d[0], d->d[1]);
			r.d[1] = op32(c, o, d->d[2], d->d[3]);
			r.d[2] = op32(c, o, s.d[0], s.d[1]);
			r.d[3] = op32(c, o, s.d[2], s.d[3]);
		} else {
			UD();
		}
		*d = r;
		return 0;
	}
	case 0xd0:
		SRC(16);
		if (pp == 1) {
			r.q[0] = op64(c, 0x5c, d->q[0], s.q[0]);
			r.q[1] = op64(c, 0x58, d->q[1], s.q[1]);
		} else if (pp == 3) {
			for (k = 0; k < 4; k++)
				r.d[k] = op32(c, k & 1 ? 0x58 : 0x5c, d->d[k], s.d[k]);
		} else {
			UD();
		}
		*d = r;
		return 0;
	case 0xae:
		return grp15(c, i, pp);
	case 0xc2:
		if (imm > 7)
			imm &= 7;
		switch (pp) {
		case 0:
			SRC(16);
			for (k = 0; k < 4; k++)
				d->d[k] = fcmp(PS(c, d, k), PS(c, &s, k), imm) ? ~0U : 0;
			break;
		case 1:
			SRC(16);
			for (k = 0; k < 2; k++)
				d->q[k] = fcmp(PD(c, d, k), PD(c, &s, k), imm) ? ~0ULL : 0;
			break;
		case 2:
			SRC(4);
			d->d[0] = fcmp(PS(c, d, 0), PS(c, &s, 0), imm) ? ~0U : 0;
			break;
		default:
			SRC(8);
			d->q[0] = fcmp(PD(c, d, 0), PD(c, &s, 0), imm) ? ~0ULL : 0;
		}
		return 0;
	case 0xc4:
		v = i->mod3 ? c->r[i->rm] : ld16(c, x86_ea(c, i));
		if (c->exc)
			return 1;
		if (pp == 0) {
			s.q[0] = mmx(c, i->reg & 7)->m;
			s.w[imm & 3] = v;
			setm(c, i->reg, s.q[0]);
		} else {
			d->w[imm & 7] = v;
		}
		return 0;
	case 0xc5:
		if (!i->mod3)
			UD();
		if (pp == 0) {
			ldm(c, i, &s);
			c->r[i->reg] = s.w[imm & 3];
			mmx_enter(c);
		} else {
			c->r[i->reg] = XMM(i->rm)->w[imm & 7];
		}
		return 0;
	case 0xc6:
		SRC(16);
		if (pp == 0) {
			r.d[0] = d->d[imm & 3];
			r.d[1] = d->d[imm >> 2 & 3];
			r.d[2] = s.d[imm >> 4 & 3];
			r.d[3] = s.d[imm >> 6];
		} else if (pp == 1) {
			r.q[0] = d->q[imm & 1];
			r.q[1] = s.q[imm >> 1 & 1];
		} else {
			UD();
		}
		*d = r;
		return 0;
	case 0xd6:
		if (pp == 1) {
			if (i->mod3) {
				XMM(i->rm)->q[0] = d->q[0];
				XMM(i->rm)->q[1] = 0;
				return 0;
			}
			st64(c, x86_ea(c, i), d->q[0]);
			return c->exc != 0;
		}
		if (!i->mod3 || pp == 0)
			UD();
		if (pp == 2) {			/* movq2dq */
			d->q[0] = mmx(c, i->rm & 7)->m;
			d->q[1] = 0;
			mmx_enter(c);
		} else {
			setm(c, i->reg, XMM(i->rm)->q[0]);
		}
		return 0;
	case 0xd7:
		if (!i->mod3)
			UD();
		v = 0;
		if (pp == 0) {
			ldm(c, i, &s);
			for (k = 0; k < 8; k++)
				v |= (u32)(s.b[k] >> 7) << k;
			mmx_enter(c);
		} else {
			SRC(16);
			for (k = 0; k < 16; k++)
				v |= (u32)(s.b[k] >> 7) << k;
		}
		c->r[i->reg] = v;
		return 0;
	case 0xe7:
		if (i->mod3)
			UD();
		if (pp == 0) {
			st64(c, x86_ea(c, i), mmx(c, i->reg & 7)->m);
			if (c->exc)
				return 1;
			mmx_enter(c);
			return 0;
		}
		return !stv(c, i, d);
	case 0xf0:
		if (pp != 3 || i->mod3)
			UD();
		SRC(16);
		*d = s;
		return 0;
	case 0xf7: {			/* maskmovq, maskmovdqu */
		u64 ea = c->r[RDI];

		if (!i->mod3)
			UD();
		if (i->pfx & (P_A32 | P_A16))
			ea = i->pfx & P_A16 ? (u16)ea : (u32)ea;
		if (i->seg)
			ea += i->seg == 1 ? c->fs_base : c->gs_base;
		if (i->pfx & P_M32)
			ea = (u32)ea;
		if (pp == 0) {
			ldm(c, i, &s);
			r.q[0] = mmx(c, i->reg & 7)->m;
		} else {
			SRC(16);
			r = *d;
		}
		for (k = 0; k < (pp ? 16 : 8); k++)	/* all or nothing */
			if (s.b[k] & 0x80 && !x86_probe_w(c, ea + k, 1))
				return 1;
		for (k = 0; k < (pp ? 16 : 8); k++)
			if (s.b[k] & 0x80)
				st8(c, ea + k, r.b[k]);
		if (pp == 0)
			mmx_enter(c);
		return 0;
	}
	}

	/* the regular packed integer operations */
	if (pp == 1) {
		SRC(16);
		if (!int_op(op, &r, d, &s))
			UD();
		*d = r;
		return 0;
	}
	if (pp == 0) {
		union vr m = { .q = { mmx(c, i->reg & 7)->m, 0 } };
		bool high = op == 0x68 || op == 0x69 || op == 0x6a;

		if (op == 0x6c || op == 0x6d)
			UD();
		if (!i->mod3 && op >= 0x60 && op <= 0x62)
			s.q[0] = ld32(c, x86_ea(c, i)), s.q[1] = 0;
		else
			ldm(c, i, &s);
		if (c->exc)
			return 1;
		if (op == 0x63 || op == 0x67 || op == 0x6b) {
			m.q[1] = s.q[0];
			s.q[0] = 0;
		}
		if (!int_op(high ? op - 8 : op, &r, &m, &s))
			UD();
		setm(c, i->reg, r.q[high]);
		return 0;
	}
	UD();
}

int x86_exec_sse(struct x86_cpu *c, const struct x86_insn *i)
{
	u32 pp = i->pfx & P_F3 ? 2 : i->pfx & P_F2 ? 3 : i->pfx & P_66 ? 1 : 0;

	switch (i->op >> 8) {
	case 1: return sse_0f(c, i, i->op & 0xff, pp);
	case 2: return sse_0f38(c, i, i->op & 0xff, pp);
	default: return sse_0f3a(c, i, i->op & 0xff, pp);
	}
}
