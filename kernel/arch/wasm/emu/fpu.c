// SPDX-License-Identifier: GPL-2.0
/* The x87: 80-bit arithmetic, transcendental functions, FXSAVE images. */
#include "insn.h"
#include "softfp.h"

#define XF_PI  xf_c(0xc90fdaa22168c234ULL, 0xc4c6628b80dc1cd1ULL, 1)
#define XF_PI66 xf_c(0xc90fdaa22168c234ULL, 0xc000000000000000ULL, 1)	/* what the hardware reduces by */
#define XF_LN2 xf_c(0xb17217f7d1cf79abULL, 0xc9e3b39803f2f6afULL, -1)
#define XF_L2E xf_c(0xb8aa3b295c17f0bbULL, 0xbe87fed0691d3e89ULL, 0)
#define XF_L2T xf_c(0xd49a784bcd1b8afeULL, 0x492bf6ff4dafdb4dULL, 1)
#define XF_LG2 xf_c(0x9a209a84fbcff798ULL, 0x8f8959ac0b7c9178ULL, -2)

#define SW_SF 0x40
#define SW_ES 0x80
#define SW_C0 0x100
#define SW_C1 0x200
#define SW_C2 0x400
#define SW_C3 0x4000
#define SW_B  0x8000
#define SW_CC (SW_C0 | SW_C1 | SW_C2 | SW_C3)

/* ------------------------------------------------- wide multiply etc. */

static inline void mul64(u64 a, u64 b, u64 *hi, u64 *lo)
{
	u64 al = (u32)a, ah = a >> 32, bl = (u32)b, bh = b >> 32;
	u64 ll = al * bl, lh = al * bh, hl = ah * bl, mid = (ll >> 32) + (u32)lh + (u32)hl;

	*lo = mid << 32 | (u32)ll;
	*hi = ah * bh + (lh >> 32) + (hl >> 32) + (mid >> 32);
}
struct xf xf_mul_slow(struct xf a, struct xf b)
{
	u64 ah = a.m >> 64, al = a.m, bh = b.m >> 64, bl = b.m, h, l, h1, l1, h2, l2, h3, l3;

	mul64(ah, bh, &h, &l);
	mul64(ah, bl, &h1, &l1);
	mul64(al, bh, &h2, &l2);
	mul64(al, bl, &h3, &l3);
	l1 += l2;
	{
		u128 mid = (u128)h3 + l1 + ((u128)(l1 < l2) << 64);

		a.m = ((u128)h << 64 | l) + h1 + h2 + (u64)(mid >> 64);
		if ((u64)mid | l3)
			a.m |= 1;
	}
	a.e += b.e + 1;
	xf_norm(&a);
	return a;
}

/* 32 bits of the quotient r / b, r < b; r becomes the rest */
static __always_inline u64 div_digit(u128 *r, u128 b)
{
	u64 rh = *r >> 64, hi = rh >> 32, q = rh / (u64)(b >> 96), t;
	u128 lo = *r << 32, p;

	if (q >> 32)
		q = 0xffffffff;
	p = (u128)(q * (u32)b) + ((u128)(q * (u32)(b >> 32)) << 32) + ((u128)(q * (u32)(b >> 64)) << 64);
	hi -= lo < p;
	lo -= p;
	t = q * (u64)(b >> 96);
	p = (u128)(t << 32) << 64;
	hi -= (t >> 32) + (lo < p);
	lo -= p;
	while ((s64)hi < 0) {		/* twice at most */
		q--;
		lo += b;
		hi += lo < b;
	}
	*r = lo;
	return q;
}
struct xf xf_div_slow(struct xf a, struct xf b)
{
	u128 r = a.m;
	bool one = r >= b.m;
	u64 h, l;

	if (one)
		r -= b.m;
	h = div_digit(&r, b.m) << 32;
	h |= div_digit(&r, b.m);
	l = div_digit(&r, b.m) << 32;
	l |= div_digit(&r, b.m);
	a.m = (u128)h << 64 | l;
	a.e -= b.e;
	if (one)
		a.m = (u128)1 << 127 | a.m >> 1 | (l & 1);
	else
		a.e--;
	a.m |= r != 0;
	a.cls = XF_NORM;
	return a;
}

struct xf xf_sqrt(struct xf a)
{
	u128 rem = 0, root = 0, m = a.m;
	s32 e = a.e;
	int k;

	/* value = m/2^127 * 2^e; make the exponent even with m in [1/4, 1) */
	if (e & 1) {
		e += 1;			/* m / 2^128 * 2^(e+1) */
	} else {
		e += 2;
		m >>= 1;		/* low bits are zero for 64-bit inputs */
	}
	for (k = 0; k < 72; k++) {
		rem = rem << 2 | (u32)(m >> 126);
		m <<= 2;
		root <<= 1;
		if (rem >= (root << 1 | 1)) {
			rem -= root << 1 | 1;
			root |= 1;
		}
	}
	a.m = root << 56 | (rem != 0);
	a.e = e / 2 - 1;
	a.s = 0;
	xf_norm(&a);
	return a;
}

static struct xf xf_neg(struct xf a) { a.s ^= 1; return a; }
static struct xf xf_scale(struct xf a, s32 n) { a.e += n; return a; }
static int xf_cmpmag(struct xf a, struct xf b)
{
	if (a.e != b.e)
		return a.e < b.e ? -1 : 1;
	return a.m < b.m ? -1 : a.m > b.m;
}

/*
 * The series are sums in fixed point: 64 bits are enough for the last factor,
 * 1 and a little more or less, with which the argument is multiplied.
 */
static __always_inline u64 mulhi(u64 a, u64 b)
{
	u64 h, l;

	mul64(a, b, &h, &l);
	return h;
}
static u64 fixed(struct xf a)			/* |a| < 1, 64 bits behind the point */
{
	return a.cls != XF_NORM || a.e < -64 ? 0 : a.e >= 0 ? ~0ULL : (u64)(a.m >> 64) >> (-1 - a.e);
}
static struct xf unfixed(u64 v, s32 e)		/* v * 2^(e - 64) */
{
	struct xf r = { (u128)v << 64, e - 1, 0, XF_NORM };

	xf_norm(&r);
	return r;
}
/* c[0] + w * (c[1] + w * (c[2] + ... c[n])), or with every other sign changed */
static __always_inline u64 horner(const u64 *c, u32 n, u64 w, bool alternate)
{
	u64 p = c[n];

	while (n--)
		p = alternate ? c[n] - mulhi(w, p) : c[n] + mulhi(w, p);
	return p;
}
#define F6 6ULL
#define F12 479001600ULL
#define F20 2432902008176640000ULL
#define C(k, n) (u64)(((u128)1 << (64 + (k))) / (n))

static struct xf xf_expm1(struct xf y)		/* |y| < 1 */
{
	/* 4 / n! from 3 on */
	static const u64 c[] = { C(2, F6), C(2, F6 * 4), C(2, F6 * 20), C(2, F6 * 120), C(2, F6 * 840), C(2, F6 * 6720), C(2, F6 * 60480),
		C(2, F6 * 604800), C(2, F6 * 6652800), C(2, F12), C(2, F12 * 13), C(2, F12 * 182), C(2, F12 * 2730), C(2, F12 * 43680),
		C(2, F12 * 742560), C(2, F12 * 13366080), C(2, F20 / 20), C(2, F20) };
	u64 w = fixed(y);
	struct xf sum;

	if (y.cls != XF_NORM)
		return y;
	if (y.e < -33)
		return xf_add(y, xf_scale(xf_mul(y, y), -1), 0);
	sum = xf_add(xf_int(1), xf_scale(y, -1), 0);
	sum = xf_add(sum, unfixed(mulhi(mulhi(w, w), horner(c, 17, w, y.s)), -2), 0);
	return xf_mul(y, sum);
}
/* z + sg z^3/3 + z^5/5 + sg z^7/7 ..., |z| < 0.415 */
static struct xf xf_arctan_series(struct xf z, bool alternate)
{
	static const u64 c[] = { C(1, 3), C(1, 5), C(1, 7), C(1, 9), C(1, 11), C(1, 13), C(1, 15), C(1, 17), C(1, 19), C(1, 21), C(1, 23), C(1, 25), C(1, 27),
		C(1, 29), C(1, 31), C(1, 33), C(1, 35), C(1, 37), C(1, 39), C(1, 41), C(1, 43), C(1, 45), C(1, 47), C(1, 49), C(1, 51) };
	struct xf z2 = xf_mul(z, z), t;
	u32 n;

	if (z.cls != XF_NORM)
		return z;
	if (z.e < -33) {
		t = xf_scale(xf_mul(xf_mul(z, z2), xf_c(0xaaaaaaaaaaaaaaaaULL, 0, 0)), -2);
	} else {
		u64 w = fixed(z2);

		n = 64 / (-1 - z2.e) + 1;
		t = xf_mul(z, unfixed(mulhi(w, horner(c, n < 24 ? n : 24, w, alternate)), -1));
	}
	return alternate ? xf_sub(z, t, 0) : xf_add(z, t, 0);
}
static struct xf xf_log2(struct xf x)		/* x > 0 */
{
	struct xf f = x, one = xf_int(1), l;
	s32 e = x.e;

	f.e = 0;
	if ((u32)(f.m >> 96) > 0xb504f333) {	/* sqrt(2) */
		f.e = -1;
		e++;
	}
	l = xf_sub(f, one, 0);
	if (l.cls == XF_NORM)
		l = xf_scale(xf_mul(xf_arctan_series(xf_div(l, xf_add(f, one, 0)), false), XF_L2E), 1);
	return e ? xf_add(xf_int(e), l, 0) : l;
}
static struct xf xf_atan(struct xf t)		/* 0 <= t <= 1 */
{
	struct xf one = xf_int(1);

	if (t.cls == XF_NORM && (t.e == 0 || (t.e >= -2 && xf_cmpmag(t, xf_c(0xd413cccfe7799211ULL, 0, -2)) > 0))) {
		struct xf u = xf_div(xf_sub(t, one, 0), xf_add(t, one, 0));

		return xf_add(xf_scale(XF_PI, -2), xf_arctan_series(u, true), 0);
	}
	return xf_arctan_series(t, true);
}
/* sin or cos of |r| <= pi/4 */
static struct xf xf_sincos(struct xf r, bool cos)
{
	static const u64 s[] = { C(2, F6), C(2, F6 * 20), C(2, F6 * 840), C(2, F6 * 60480), C(2, F6 * 6652800), C(2, F12 * 13), C(2, F12 * 2730),
		C(2, F12 * 742560), C(2, F20 / 20), C(2, (u128)F20 * 21) };
	static const u64 co[] = { C(4, F6 * 4), C(4, F6 * 120), C(4, F6 * 6720), C(4, F6 * 604800), C(4, F12), C(4, F12 * 182), C(4, F12 * 43680),
		C(4, F12 * 13366080), C(4, F20) };
	struct xf r2 = xf_mul(r, r), t;
	u64 w = fixed(r2);

	if (cos) {
		if (r.cls != XF_NORM)
			return xf_int(1);
		t = xf_sub(xf_int(1), xf_scale(r2, -1), 0);
		return xf_add(t, unfixed(mulhi(mulhi(w, w), horner(co, 8, w, true)), -4), 0);
	}
	if (r.cls != XF_NORM)
		return r;
	t = r.e < -33 ? xf_scale(xf_mul(r2, xf_c(0xaaaaaaaaaaaaaaaaULL, 0, 0)), -3) : unfixed(mulhi(w, horner(s, 9, w, true)), -2);
	return xf_sub(r, xf_mul(r, t), 0);
}
#undef C
/* reduce x modulo pi/2; returns the quadrant */
static u32 xf_reduce(struct xf *x)
{
	static struct xf inv;
	struct xf p2 = xf_scale(XF_PI66, -1), n;
	u32 fl = 0, q;
	bool up;

	if (x->cls != XF_NORM || x->e < -1)
		return 0;
	if (inv.cls != XF_NORM)
		inv = xf_div(xf_int(1), p2);
	n = xf_rint(xf_mul(*x, inv), 0, &fl, &up);
	if (n.cls != XF_NORM)
		return 0;
	q = n.e < 127 ? (u32)(n.m >> (127 - n.e)) & 3 : 0;
	if (x->s)
		q = -q & 3;
	*x = xf_sub(*x, xf_mul(n, p2), 0);
	return q;
}

/* ------------------------------------------------------- register stack */

#define F (&c->fpu)
static __always_inline u32 phys(struct x86_cpu *c, u32 i) { return (F->top + i) & 7; }

static const struct fp80 fp80_ind = { 3ULL << 62, 0xffff };

static void raise(struct x86_cpu *c, u32 fl)
{
	F->fsw |= fl & 0x7f;
	if (fl & 0x3f & ~F->fcw)
		F->fsw |= SW_ES | SW_B;
}
static void set_c1(struct x86_cpu *c, bool v)
{
	F->fsw = (F->fsw & ~SW_C1) | (v ? SW_C1 : 0);
}
/*
 * Translated code keeps the registers as doubles where that is exact: see jit_x87.h.
 * What is in fv[] counts unless it is a NaN, which stands for "look into st[]".
 */
static struct fp80 to80(double d)		/* no NaN */
{
	struct fp80 r = { 0 };
	u64 v;
	u32 e;

	__builtin_memcpy(&v, &d, 8);
	e = v >> 52 & 0x7ff;
	r.se = v >> 48 & 0x8000;
	if (likely(e && e != 0x7ff)) {
		r.m = 1ULL << 63 | v << 11;
		r.se |= e + 16383 - 1023;
	} else if (e) {
		r.m = 1ULL << 63;
		r.se |= 0x7fff;
	} else if (v << 1) {
		u32 n = __builtin_clzll(v << 1) + 1;

		r.m = v << n;
		r.se |= 16383 - 1022 + 12 - n - 1;
	}
	return r;
}
/* The same value as a double, or a NaN if there is none. */
static double from80(struct fp80 v)
{
	u32 e = (v.se & 0x7fff) - (16383 - 1023);
	double d;
	u64 r;

	if (likely(e - 1 < 0x7fe && !(v.m & 0x7ff) && v.m >> 63))
		r = (u64)e << 52 | v.m << 1 >> 12;
	else if (!(v.se & 0x7fff) && !v.m)
		r = 0;
	else if ((v.se & 0x7fff) == 0x7fff && v.m == 1ULL << 63)
		r = 0x7ffULL << 52;
	else
		r = 0x7ff8ULL << 48;
	r |= (u64)(v.se >> 15) << 63;
	__builtin_memcpy(&d, &r, 8);
	return d;
}
void x86_fpu_plain(struct x86_fpu *f)
{
	static const u64 nan = 0x7ff8ULL << 48;
	u32 k;

	for (k = 0; k < 8; k++) {
		if (f->fv[k] == f->fv[k])
			f->st[k] = to80(f->fv[k]);
		__builtin_memcpy(&f->fv[k], &nan, 8);
#ifdef JIT_CHECK			/* what is in empty registers does not count */
		if (!(f->tags >> k & 1))
			f->st[k].m = f->st[k].se = 0;
#endif
	}
	f->fvs = 0;
}
static __always_inline struct fp80 reg(struct x86_cpu *c, u32 p)
{
	return F->fvs && F->fv[p] == F->fv[p] ? to80(F->fv[p]) : F->st[p];
}
static struct fp80 getst(struct x86_cpu *c, u32 i)
{
	u32 p = phys(c, i);

	if (unlikely(!(F->tags >> p & 1))) {
		raise(c, FE_I | SW_SF);
		set_c1(c, false);
		return fp80_ind;
	}
	return reg(c, p);
}
static void setst(struct x86_cpu *c, u32 i, struct fp80 v)
{
	u32 p = phys(c, i);

	F->st[p].m = v.m;
	F->st[p].se = v.se;
	F->fv[p] = __builtin_nan("");
	F->tags |= 1 << p;
}
static void fpush(struct x86_cpu *c, struct fp80 v)
{
	F->top = (F->top - 1) & 7;
	if (unlikely(F->tags >> F->top & 1)) {
		raise(c, FE_I | SW_SF);
		set_c1(c, true);
		v = fp80_ind;
	} else {
		set_c1(c, false);
	}
	setst(c, 0, v);
}
/* for instructions that replace st0 and push; a full stack spoils both */
static bool push_blocked(struct x86_cpu *c)
{
	if (likely(!(F->tags >> ((F->top - 1) & 7) & 1)))
		return false;
	fpush(c, fp80_ind);
	setst(c, 1, fp80_ind);
	return true;
}
static void fpop(struct x86_cpu *c)
{
	F->tags &= ~(1 << F->top);
	F->top = (F->top + 1) & 7;
}

/* round according to the control word */
static u32 rc_of(struct x86_cpu *c) { return F->fcw >> 10 & 3; }
static struct fp80 pack(struct x86_cpu *c, struct xf x, bool use_pc)
{
	static const u8 prec[4] = { 24, 24, 53, 64 };
	struct fp80 r;
	u32 fl = 0;
	bool up;

	if (x.cls == XF_BAD)
		fl = FE_I;
	r = xf_to80(x, use_pc ? prec[F->fcw >> 8 & 3] : 64, rc_of(c), &fl, &up);
	set_c1(c, up);
	raise(c, fl);
	return r;
}
static struct xf xf_bad(void)
{
	struct xf r = { 0, 0, 1, XF_BAD };
	return r;
}
/* an operand of an arithmetic instruction; an empty register spoils the result */
static struct xf getx(struct x86_cpu *c, u32 i)
{
	if (unlikely(!(F->tags >> phys(c, i) & 1))) {
		getst(c, i);
		return xf_bad();
	}
	return xf_from80(reg(c, phys(c, i)));
}
static bool is_snan(struct xf a) { return a.cls == XF_NAN && !(a.m >> 126 & 1); }

/* result of an operation with at least one NaN (or bad encoding) operand */
static struct xf nan2(struct x86_cpu *c, struct xf a, struct xf b)
{
	struct xf r;

	if (a.cls == XF_BAD || b.cls == XF_BAD)
		return xf_bad();
	if (is_snan(a) || is_snan(b))
		raise(c, FE_I);
	if (a.cls != XF_NAN)
		r = b;
	else if (b.cls != XF_NAN)
		r = a;
	else if (is_snan(a) != is_snan(b))
		r = is_snan(a) ? b : a;
	else if (a.m != b.m)
		r = a.m > b.m ? a : b;
	else
		r = a.s ? b : a;
	r.m |= (u128)1 << 126;
	return r;
}
static bool nanish(struct xf a) { return a.cls >= XF_NAN; }

/* fadd fmul - - fsub fsubr fdiv fdivr */
static struct fp80 arith(struct x86_cpu *c, u32 op, struct xf a, struct xf b)
{
	struct xf r;

	if (op == 5 || op == 7) {
		r = a;
		a = b;
		b = r;
		op--;
	}
	if (unlikely(nanish(a) || nanish(b))) {
		r = nan2(c, a, b);
	} else {
		switch (op) {
		case 4:
			b.s ^= 1;
			/* fall through */
		case 0:
			if (a.cls == XF_INF && b.cls == XF_INF && a.s != b.s)
				r = xf_bad();
			else
				r = xf_add(a, b, rc_of(c));
			break;
		case 1:
			if ((a.cls == XF_INF && b.cls == XF_ZERO) || (a.cls == XF_ZERO && b.cls == XF_INF))
				r = xf_bad();
			else
				r = xf_mul(a, b);
			break;
		default:
			if ((a.cls == XF_INF && b.cls == XF_INF) || (a.cls == XF_ZERO && b.cls == XF_ZERO)) {
				r = xf_bad();
				break;
			}
			if (b.cls == XF_ZERO && a.cls == XF_NORM)
				raise(c, FE_Z);
			r = xf_div(a, b);
		}
	}
	return pack(c, r, true);
}

/* -1, 0, 1 or 2 for unordered */
static int compare(struct xf a, struct xf b)
{
	int r;

	if (nanish(a) || nanish(b))
		return 2;
	if (a.cls == XF_ZERO && b.cls == XF_ZERO)
		return 0;
	if (a.cls == XF_ZERO)
		return b.s ? 1 : -1;
	if (b.cls == XF_ZERO || a.s != b.s)
		return a.s ? -1 : 1;
	if (a.cls == XF_INF || b.cls == XF_INF)
		r = a.cls == b.cls ? 0 : a.cls == XF_INF ? 1 : -1;
	else
		r = xf_cmpmag(a, b);
	return a.s ? -r : r;
}
static int do_cmp(struct x86_cpu *c, struct xf a, struct xf b, bool quiet)
{
	int r = compare(a, b);

	if (r == 2 && (!quiet || is_snan(a) || is_snan(b) || a.cls == XF_BAD || b.cls == XF_BAD))
		raise(c, FE_I);
	return r;
}
static void fcom(struct x86_cpu *c, struct xf a, struct xf b, bool quiet)
{
	int r = do_cmp(c, a, b, quiet);

	F->fsw &= ~SW_CC;
	F->fsw |= r == 0 ? SW_C3 : r < 0 ? SW_C0 : r == 2 ? SW_C0 | SW_C2 | SW_C3 : 0;
}
static void fcomi(struct x86_cpu *c, struct xf a, struct xf b, bool quiet)
{
	int r = do_cmp(c, a, b, quiet);

	set_c1(c, false);
	c->cc_op = CC(CC_FLAGS, 0);
	c->cc_src = r == 0 ? FL_ZF : r < 0 ? FL_CF : r == 2 ? FL_ZF | FL_PF | FL_CF : 0;
}

/* ------------------------------------------------------------ functions */

static void fprem(struct x86_cpu *c, bool ieee)
{
	struct xf a = getx(c, 0), b = getx(c, 1);
	u128 r, d;
	s32 diff, k, n;
	u64 q = 0;

	F->fsw &= ~(SW_C1 | SW_C2);
	if (nanish(a) || nanish(b)) {
		setst(c, 0, pack(c, nan2(c, a, b), false));
		return;
	}
	if (a.cls == XF_INF || b.cls == XF_ZERO) {
		setst(c, 0, pack(c, xf_bad(), false));
		return;
	}
	F->fsw &= ~SW_CC;
	if (a.cls == XF_ZERO || b.cls == XF_INF)
		return;
	diff = a.e - b.e;
	if (diff < (ieee ? -1 : 0))
		return;
	r = a.m >> 64;
	d = b.m >> 64;
	n = diff;
	if (diff < 0) {
		d <<= 1;
		n = 0;
		b.e = a.e;
	} else if (diff >= 64) {
		n = 32 + diff % 32;		/* partial: reduce the exponent by n */
	}
	for (k = n; k >= 0; k--) {
		if (diff >= 64 && k == 0)
			break;
		q <<= 1;
		if (r >= d) {
			r -= d;
			q |= 1;
		}
		if (k)
			r <<= 1;
	}
	if (diff >= 64) {
		F->fsw |= SW_C2;
		b.e += diff - n;
	} else {
		if (ieee && (r << 1 > d || (r << 1 == d && (q & 1)))) {
			r = d - r;
			a.s ^= 1;
			q++;
		}
		F->fsw |= (q & 4 ? SW_C0 : 0) | (q & 2 ? SW_C3 : 0) | (q & 1 ? SW_C1 : 0);
	}
	k = a.s;
	if (!r)
		k = getx(c, 0).s;
	a.m = r << 63;
	a.e = b.e + 1;
	a.cls = XF_NORM;
	xf_norm(&a);
	a.s = k;
	{
		u32 fl = 0;
		bool up;

		setst(c, 0, xf_to80(a, 64, 0, &fl, &up));
	}
}

/* fsin fcos fsincos fptan */
static void trig(struct x86_cpu *c, u32 what)
{
	struct xf x = getx(c, 0), s, co;
	u32 q;

	F->fsw &= ~SW_C2;
	if (what >= 2 && push_blocked(c))
		return;
	if (nanish(x) || x.cls == XF_INF) {
		struct fp80 r = pack(c, x.cls == XF_INF ? xf_bad() : nan2(c, x, x), false);

		setst(c, 0, r);
		if (what >= 2)
			fpush(c, r);
		return;
	}
	if (x.cls == XF_NORM && x.e >= 63) {
		F->fsw |= SW_C2;
		return;
	}
	if (what == 3 && x.cls == XF_ZERO) {
		set_c1(c, false);
		fpush(c, (struct fp80){ 1ULL << 63, 0x3fff });
		return;
	}
	q = xf_reduce(&x);
	if (what != 1)
		s = xf_sincos(x, q & 1);
	if (what)
		co = xf_sincos(x, !(q & 1));
	if (q & 2)
		s.s ^= 1;
	if ((q + 1) & 2)
		co.s ^= 1;
	switch (what) {
	case 0:
		setst(c, 0, pack(c, s, false));
		break;
	case 1:
		setst(c, 0, pack(c, co, false));
		break;
	case 2:
		setst(c, 0, pack(c, s, false));
		fpush(c, pack(c, co, false));
		break;
	case 3:
		setst(c, 0, pack(c, xf_div(s, co), false));
		fpush(c, (struct fp80){ 1ULL << 63, 0x3fff });
		break;
	}
}

static void fpatan(struct x86_cpu *c)
{
	struct xf x = getx(c, 0), y = getx(c, 1), r;
	u8 sy = y.s, sx = x.s;

	if (nanish(x) || nanish(y)) {
		r = nan2(c, x, y);
	} else {
		bool x0 = x.cls == XF_ZERO, y0 = y.cls == XF_ZERO, xi = x.cls == XF_INF, yi = y.cls == XF_INF;

		x.s = y.s = 0;
		if (y0 || (xi && !yi)) {
			r = sx ? XF_PI : xf_zero(0);
		} else if (x0 || (yi && !xi)) {
			r = xf_scale(XF_PI, -1);
		} else if (xi && yi) {
			r = xf_scale(XF_PI, -2);
			if (sx)
				r = xf_sub(XF_PI, r, 0);
		} else {
			if (xf_cmpmag(y, x) <= 0)
				r = xf_atan(xf_div(y, x));
			else
				r = xf_sub(xf_scale(XF_PI, -1), xf_atan(xf_div(x, y)), 0);
			if (sx)
				r = xf_sub(XF_PI, r, 0);
		}
		r.s = sy;
	}
	setst(c, 1, pack(c, r, false));
	fpop(c);
}

static void fyl2x(struct x86_cpu *c, bool p1)
{
	struct xf x = getx(c, 0), y = getx(c, 1), r, l;

	if (nanish(x) || nanish(y)) {
		r = nan2(c, x, y);
	} else if (p1) {
		if (x.cls == XF_ZERO) {
			r = y.cls == XF_INF ? xf_bad() : xf_zero(x.s ^ y.s);
		} else if (x.cls == XF_INF) {
			r = x.s || y.cls == XF_ZERO ? xf_bad() : y;
			if (r.cls == XF_NORM)
				r.cls = XF_INF;
		} else if (x.e < 0 || !x.s) {
			struct xf two = xf_int(2);

			if (x.e >= -1)
				l = xf_log2(xf_add(x, xf_int(1), 0));
			else
				l = xf_scale(xf_mul(xf_arctan_series(xf_div(x, xf_add(x, two, 0)), false), XF_L2E), 1);
			if (y.cls == XF_INF)
				r = y, r.s = y.s ^ l.s;
			else
				r = xf_mul(y, l);
		} else {
			r = xf_bad();
		}
	} else if (x.cls == XF_ZERO) {
		if (y.cls == XF_ZERO) {
			r = xf_bad();
		} else {
			if (y.cls != XF_INF)
				raise(c, FE_Z);
			r = y;
			r.cls = XF_INF;
			r.s ^= 1;
		}
	} else if (x.s) {
		r = xf_bad();
	} else if (x.cls == XF_INF) {
		r = y;
		if (y.cls == XF_ZERO)
			r = xf_bad();
		else
			r.cls = XF_INF;
	} else {
		l = xf_log2(x);
		if (y.cls == XF_INF) {
			r = y;
			r.s ^= l.s;
			if (l.cls == XF_ZERO)
				r = xf_bad();
		} else {
			r = xf_mul(y, l);
		}
	}
	setst(c, 1, pack(c, r, false));
	fpop(c);
}

static void f2xm1(struct x86_cpu *c)
{
	struct xf x = getx(c, 0);

	if (nanish(x)) {
		x = nan2(c, x, x);
	} else if (x.cls == XF_INF) {
		if (x.s) {
			x = xf_int(-1);
		}
	} else if (x.cls == XF_NORM && x.e < 1) {
		if (x.e == 0 && x.m << 1 == 0)
			x = x.s ? xf_scale(xf_int(-1), -1) : xf_int(1);
		else if (x.e < 0)
			x = xf_expm1(xf_mul(x, XF_LN2));
	}
	setst(c, 0, pack(c, x, false));
}

static void fscale(struct x86_cpu *c)
{
	struct xf a = getx(c, 0), b = getx(c, 1);
	u32 fl = 0;
	bool up;

	if (nanish(a) || nanish(b)) {
		a = nan2(c, a, b);
	} else if (b.cls == XF_INF) {
		if (b.s ? a.cls == XF_INF : a.cls == XF_ZERO)
			a = xf_bad();
		else
			a.cls = b.s ? XF_ZERO : XF_INF;
	} else if (a.cls == XF_NORM && b.cls == XF_NORM) {
		s32 n;

		b = xf_rint(b, 3, &fl, &up);
		if (b.cls == XF_NORM) {
			n = b.e > 17 ? 1 << 17 : (s32)(u32)(b.m >> (127 - b.e));
			a.e += b.s ? -n : n;
		}
	}
	setst(c, 0, pack(c, a, false));
}

static void fxtract(struct x86_cpu *c)
{
	struct xf a = getx(c, 0), e;

	if (push_blocked(c))
		return;
	if (nanish(a)) {
		a = nan2(c, a, a);
		setst(c, 0, pack(c, a, false));
		fpush(c, pack(c, a, false));
		return;
	}
	if (a.cls == XF_ZERO) {
		raise(c, FE_Z);
		e = xf_zero(1);
		e.cls = XF_INF;
	} else if (a.cls == XF_INF) {
		e = a;
		e.s = 0;
	} else {
		e = xf_int(a.e);
		a.e = 0;
	}
	setst(c, 0, pack(c, e, false));
	fpush(c, pack(c, a, false));
}

static void fxam(struct x86_cpu *c)
{
	u32 p = phys(c, 0), f;
	struct fp80 v = reg(c, p);
	struct xf a = xf_from80(v);

	F->fsw &= ~SW_CC;
	if (!(F->tags >> p & 1)) {
		f = SW_C3 | SW_C0;
	} else {
		switch (a.cls) {
		case XF_ZERO: f = SW_C3; break;
		case XF_NORM: f = v.se & 0x7fff ? SW_C2 : SW_C2 | SW_C3; break;
		case XF_INF: f = SW_C2 | SW_C0; break;
		case XF_NAN: f = SW_C0; break;
		default: f = 0;
		}
	}
	F->fsw |= f | (v.se >> 15 ? SW_C1 : 0);
}

/* ---------------------------------------------------- state load / store */

#ifdef JIT_CHECK
#define SW_LOOSE (FE_P | SW_C1)		/* translated code does not say whether, and how, something was rounded */
#else
#define SW_LOOSE 0
#endif
#define FCW(v) (((v) & 0x1f3f) | 0x40 | (SW_LOOSE & FE_P))
static u32 fsw_with_top(struct x86_fpu *f) { return (f->fsw & ~(0x3800 | SW_LOOSE)) | f->top << 11; }
static void set_fsw(struct x86_fpu *f, u32 v)
{
	f->top = v >> 11 & 7;
	f->fsw = v & ~(0x3800 | SW_ES | SW_B);
	if (v & 0x3f & ~f->fcw)
		f->fsw |= SW_ES | SW_B;
}
static u32 full_tags(struct x86_fpu *f)
{
	u32 k, t = 0;

	x86_fpu_plain(f);
	for (k = 0; k < 8; k++) {
		u32 e = f->st[k].se & 0x7fff, v;

		if (!(f->tags >> k & 1))
			v = 3;
		else if (e == 0 && !f->st[k].m)
			v = 1;
		else if (e == 0 || e == 0x7fff || !(f->st[k].m >> 63))
			v = 2;
		else
			v = 0;
		t |= v << 2 * k;
	}
	return t;
}
static void make_env(struct x86_fpu *f, u32 *e)
{
	e[0] = f->fcw | 0xffff0000;
	e[1] = fsw_with_top(f) | 0xffff0000;
	e[2] = full_tags(f) | 0xffff0000;
	e[3] = f->fip;
	e[4] = (f->fop & 0x7ff) << 16;
	e[5] = f->fdp;
	e[6] = 0xffff0000;
}
static void load_env(struct x86_fpu *f, const u32 *e)
{
	u32 k;

	x86_fpu_plain(f);
	f->fcw = FCW(e[0]);
	set_fsw(f, e[1]);
	f->tags = 0;
	for (k = 0; k < 8; k++)
		if ((e[2] >> 2 * k & 3) != 3)
			f->tags |= 1 << k;
	f->fip = e[3];
	f->fop = e[4] >> 16 & 0x7ff;
	f->fdp = e[5];
}

void x86_fpu_init_state(struct x86_fpu *f)
{
	__builtin_memset(f, 0, sizeof(*f));
	x86_fpu_plain(f);
	f->fcw = 0x37f;
	f->mxcsr = 0x1f80;
}
static void fninit(struct x86_fpu *f)
{
	f->fcw = 0x37f;
	f->fsw = 0;
	f->top = 0;
	f->tags = 0;
	f->fip = f->fdp = 0;
	f->fop = 0;
}

void x86_fxsave(struct x86_fpu *f, void *buf512)
{
	u8 *b = buf512;
	u32 k;

	__builtin_memset(b, 0, 512);
	x86_fpu_plain(f);
	*(u16 *)(b + 0) = f->fcw;
	*(u16 *)(b + 2) = fsw_with_top(f);
	b[4] = f->tags;
	*(u16 *)(b + 6) = f->fop;
	__builtin_memcpy(b + 8, &f->fip, 8);
	__builtin_memcpy(b + 16, &f->fdp, 8);
	*(u32 *)(b + 24) = f->mxcsr;
	*(u32 *)(b + 28) = 0xffff;
	for (k = 0; k < 8; k++)
		__builtin_memcpy(b + 32 + 16 * k, &f->st[(f->top + k) & 7], 10);
	__builtin_memcpy(b + 160, f->xmm, 256);
}

void x86_fxrstor(struct x86_fpu *f, const void *buf512)
{
	const u8 *b = buf512;
	u32 k;

	f->fcw = FCW(*(const u16 *)(b + 0));
	set_fsw(f, *(const u16 *)(b + 2));
	f->tags = b[4];
	f->fop = *(const u16 *)(b + 6);
	__builtin_memcpy(&f->fip, b + 8, 8);
	__builtin_memcpy(&f->fdp, b + 16, 8);
	f->mxcsr = *(const u32 *)(b + 24) & 0xffff;
	x86_fpu_plain(f);
	for (k = 0; k < 8; k++)
		__builtin_memcpy(&f->st[(f->top + k) & 7], b + 32 + 16 * k, 10);
	__builtin_memcpy(f->xmm, b + 160, 256);
}

/* what: a bit for each of the x87, SSE and AVX.  In the image of a task that is not running, no "upper" means zeros. */
void x86_xsave(struct x86_fpu *f, void *buf832, u32 what)
{
	u8 *b = buf832, fx[512] __attribute__((aligned(8)));

	x86_fxsave(f, fx);
	if (what & 1) {
		__builtin_memcpy(b, fx, 24);
		__builtin_memcpy(b + 32, fx + 32, 128);
	}
	if (what & 6)
		__builtin_memcpy(b + 24, fx + 24, 8);
	if (what & 2)
		__builtin_memcpy(b + 160, fx + 160, 256);
	if (what & 4) {
		if (f->upper)
			__builtin_memcpy(b + 576, f->ymmh, 256);
		else
			__builtin_memset(b + 576, 0, 256);
	}
	*(u64 *)(b + 512) = (*(u64 *)(b + 512) & ~(u64)what) | (what & (f->upper ? 7 : 3));
}

void x86_xrstor(struct x86_fpu *f, const void *buf832, u32 what)
{
	u8 fx[512] __attribute__((aligned(8)));
	const u8 *b = buf832;
	u32 there = *(const u64 *)(b + 512) & what, k;

	x86_fxsave(f, fx);
	if (what & 1) {
		__builtin_memset(fx, 0, 24);
		__builtin_memset(fx + 32, 0, 128);
		*(u16 *)fx = 0x37f;
	}
	if (there & 1) {
		__builtin_memcpy(fx, b, 24);
		__builtin_memcpy(fx + 32, b + 32, 128);
	}
	if (what & 6)
		__builtin_memcpy(fx + 24, b + 24, 4);
	if (there & 2)
		__builtin_memcpy(fx + 160, b + 160, 256);
	else if (what & 2)
		__builtin_memset(fx + 160, 0, 256);
	x86_fxrstor(f, fx);
	if (!(what & 4))
		return;
	for (k = 0; there & 4 && k < 32; k++)
		if (((const u64 *)(b + 576))[k]) {
			__builtin_memcpy(f->ymmh, b + 576, 256);
			f->upper = 1;
			return;
		}
	x86_upper_zero(f);
}

/* ------------------------------------------------------------- dispatch */

static struct xf quiet_load(struct x86_cpu *c, struct xf x)
{
	if (unlikely(is_snan(x))) {
		raise(c, FE_I);
		x.m |= (u128)1 << 126;
	}
	return x;
}

/* store st0 as an integer; bits 16, 32, 64 */
static int fist(struct x86_cpu *c, u64 ea, u32 bits, u32 rc)
{
	struct xf x = getx(c, 0);
	u32 fl = 0;
	bool up;
	s64 v = xf_to_int(x, bits, rc, &fl, &up);

	if (bits == 16)
		st16(c, ea, v);
	else if (bits == 32)
		st32(c, ea, v);
	else
		st64(c, ea, v);
	if (c->exc)
		return 1;
	set_c1(c, up);
	raise(c, fl);
	return 0;
}

int x86_exec_x87(struct x86_cpu *c, const struct x86_insn *i)
{
	u32 grp = i->op & 7, n = i->modrm >> 3 & 7, k = i->modrm & 7, fl = 0;
	struct fp80 v;
	struct xf a, b;
	u64 ea, t;
	u32 fsw = F->fsw;
	bool up;

	/* pending unmasked exception: everything but the no-wait forms */
	if (unlikely(F->fsw & SW_ES)) {
		bool nowait = i->mod3 ? (grp == 3 && n == 4) || (grp == 7 && n == 4)
				      : (grp == 1 && n >= 6) || (grp == 5 && n >= 6);

		if (!nowait) {
			c->exc = EXIT_MF;
			return 1;
		}
	}
	if (!i->mod3) {
		ea = x86_ea(c, i);
#define LD(expr) do { expr; if (unlikely(c->exc)) return 1; } while (0)
		switch (grp << 3 | n) {
		case 000 ... 007: LD(b = xf_from32(ld32(c, ea))); goto arith_m;
		case 020 ... 027: LD(b = xf_int((s32)ld32(c, ea))); goto arith_m;
		case 040 ... 047: LD(b = xf_from64(ld64(c, ea))); goto arith_m;
		case 060 ... 067: LD(b = xf_int((s16)ld16(c, ea)));
arith_m:
			a = getx(c, 0);
			if ((n & 6) == 2) {
				fcom(c, a, b, false);
				if (n == 3)
					fpop(c);
			} else {
				setst(c, 0, arith(c, n, a, b));
			}
			return 0;
		case 010:
			LD(b = xf_from32(ld32(c, ea)));
			goto push_m;
		case 050:
			LD(b = xf_from64(ld64(c, ea)));
push_m:
			fpush(c, xf_to80(quiet_load(c, b), 64, 0, &fl, &up));
			return 0;
		case 030: LD(b = xf_int((s32)ld32(c, ea))); goto push_m;
		case 070: LD(b = xf_int((s16)ld16(c, ea))); goto push_m;
		case 075: LD(b = xf_int(ld64(c, ea))); goto push_m;
		case 012:
		case 013: {
			u32 w;

			a = quiet_load(c, getx(c, 0));
			if (a.cls == XF_BAD)
				raise(c, FE_I);
			w = xf_to32(a, rc_of(c), &fl, &up);
			st32(c, ea, w);
			if (unlikely(c->exc))
				goto undo;
			set_c1(c, up);
			raise(c, fl);
			if (n == 3)
				fpop(c);
			return 0;
		}
		case 052:
		case 053:
			a = quiet_load(c, getx(c, 0));
			if (a.cls == XF_BAD)
				raise(c, FE_I);
			t = xf_to64(a, rc_of(c), &fl, &up);
			st64(c, ea, t);
			if (unlikely(c->exc)) {
undo:
				F->fsw = fsw;
				return 1;
			}
			set_c1(c, up);
			raise(c, fl);
			if (n == 3)
				fpop(c);
			return 0;
		case 031: case 032: case 033:
			if (fist(c, ea, 32, n == 1 ? 3 : rc_of(c)))
				return 1;
			goto ist_pop;
		case 071: case 072: case 073:
			if (fist(c, ea, 16, n == 1 ? 3 : rc_of(c)))
				return 1;
			goto ist_pop;
		case 051:
			if (fist(c, ea, 64, 3))
				return 1;
			goto ist_pop;
		case 077:
			if (fist(c, ea, 64, rc_of(c)))
				return 1;
ist_pop:
			if (n != 2)
				fpop(c);
			return 0;
		case 035:
			v = (struct fp80){ 0 };
			if (!x86_rd_buf(c, ea, &v, 10))
				return 1;
			fpush(c, v);
			return 0;
		case 037:
			v = getst(c, 0);
			if (!x86_wr_buf(c, ea, &v, 10))
				return 1;
			set_c1(c, false);
			fpop(c);
			return 0;
		case 015:
			LD(t = ld16(c, ea));
			F->fcw = FCW(t);
			F->fsw &= ~(SW_ES | SW_B);
			raise(c, F->fsw & 0x3f);
			return 0;
		case 017:
			LD(st16(c, ea, F->fcw));
			return 0;
		case 014: {
			u32 e[7];

			if (!x86_rd_buf(c, ea, e, 28))
				return 1;
			load_env(F, e);
			return 0;
		}
		case 016: {
			u32 e[7];

			make_env(F, e);
			if (!x86_wr_buf(c, ea, e, 28))
				return 1;
			F->fcw |= 0x3f;
			F->fsw &= ~(SW_ES | SW_B);
			return 0;
		}
		case 054: {
			u8 buf[108];

			if (!x86_rd_buf(c, ea, buf, 108))
				return 1;
			load_env(F, (u32 *)buf);
			x86_fpu_plain(F);
			for (k = 0; k < 8; k++)
				__builtin_memcpy(&F->st[phys(c, k)], buf + 28 + 10 * k, 10);
			return 0;
		}
		case 056: {
			u8 buf[108];

			make_env(F, (u32 *)buf);
			for (k = 0; k < 8; k++)
				__builtin_memcpy(buf + 28 + 10 * k, &F->st[phys(c, k)], 10);
			if (!x86_wr_buf(c, ea, buf, 108))
				return 1;
			fninit(F);
			return 0;
		}
		case 057:
			LD(st16(c, ea, fsw_with_top(F)));
			return 0;
		case 074: {		/* fbld */
			u8 d[10];
			u64 x = 0;

			if (!x86_rd_buf(c, ea, d, 10))
				return 1;
			for (k = 9; k-- > 0;)
				x = x * 100 + (d[k] >> 4) * 10 + (d[k] & 15);
			a = xf_int(x);
			a.s = d[9] >> 7;
			fpush(c, xf_to80(a, 64, 0, &fl, &up));
			return 0;
		}
		case 076: {		/* fbstp */
			u8 d[10];
			s64 x;

			a = getx(c, 0);
			x = xf_to_int(a, 64, rc_of(c), &fl, &up);
			if (fl & FE_I || x > 999999999999999999LL || x < -999999999999999999LL) {
				static const u8 ind[10] = { 0, 0, 0, 0, 0, 0, 0, 0xc0, 0xff, 0xff };

				__builtin_memcpy(d, ind, 10);
				fl = FE_I;
			} else {
				u64 y = x < 0 ? -x : x;

				d[9] = a.s << 7;
				for (k = 0; k < 9; k++, y /= 100)
					d[k] = y % 10 | (y / 10 % 10) << 4;
			}
			if (!x86_wr_buf(c, ea, d, 10))
				return 1;
			set_c1(c, up);
			raise(c, fl);
			fpop(c);
			return 0;
		}
		}
		c->exc = EXIT_UD;
		return 1;
	}

	switch (grp << 3 | n) {
	case 000 ... 001:
	case 004 ... 007:
		a = getx(c, 0);
		b = getx(c, k);
		setst(c, 0, arith(c, n, a, b));
		return 0;
	case 040 ... 041:
	case 044 ... 047:
	case 060 ... 061:
	case 064 ... 067:
		a = getx(c, 0);
		b = getx(c, k);
		setst(c, k, arith(c, n, a, b));
		if (grp == 6)
			fpop(c);
		return 0;
	case 002: case 003: case 042: case 043: case 062:
		fcom(c, getx(c, 0), getx(c, k), false);
		if (n == 3 || grp == 6)
			fpop(c);
		return 0;
	case 063:
		if (k != 1)
			break;
		fcom(c, getx(c, 0), getx(c, 1), false);
		fpop(c);
		fpop(c);
		return 0;
	case 025:
		if (k != 1)
			break;
		fcom(c, getx(c, 0), getx(c, 1), true);
		fpop(c);
		fpop(c);
		return 0;
	case 054: case 055:
		fcom(c, getx(c, 0), getx(c, k), true);
		if (n == 5)
			fpop(c);
		return 0;
	case 035: case 036: case 075: case 076:
		fcomi(c, getx(c, 0), getx(c, k), n == 5);
		if (grp == 7)
			fpop(c);
		return 0;
	case 010:
		v = getst(c, k);
		fpush(c, v);
		return 0;
	case 011: case 071:
		v = getst(c, 0);
		setst(c, 0, getst(c, k));
		setst(c, k, v);
		set_c1(c, false);
		return 0;
	case 013: case 053: case 072: case 073:
		setst(c, k, getst(c, 0));
		set_c1(c, false);
		fpop(c);
		return 0;
	case 052:
		setst(c, k, getst(c, 0));
		set_c1(c, false);
		return 0;
	case 050:
		F->tags &= ~(1 << phys(c, k));
		return 0;
	case 070:			/* ffreep */
		F->tags &= ~(1 << phys(c, k));
		fpop(c);
		return 0;
	case 020 ... 023:
	case 030 ... 033: {
		static const u8 cc[4] = { 2, 4, 6, 10 };

		v = getst(c, k);
		if (!(F->tags >> phys(c, k) & F->tags >> phys(c, 0) & 1)) {
			getst(c, 0);
			setst(c, 0, fp80_ind);
		} else if (x86_cond(c, cc[n] | (grp == 3))) {
			setst(c, 0, v);
		}
		return 0;
	}
	case 034:
		if (k == 2)
			F->fsw &= ~(0xff | SW_B);
		else if (k == 3)
			fninit(F);
		else if (k != 0 && k != 1 && k != 4)
			break;
		return 0;
	case 074:
		if (k)
			break;
		c->r[RAX] = (c->r[RAX] & ~0xffffULL) | fsw_with_top(F);
		return 0;
	case 012:
		if (k)
			break;
		return 0;
	case 014:
		switch (k) {
		case 0:
			v = getst(c, 0);
			if (!(F->tags >> F->top & 1))
				v.se = 0x7fff;
			v.se ^= 0x8000;
			setst(c, 0, v);
			set_c1(c, false);
			return 0;
		case 1:
			v = getst(c, 0);
			if (F->tags >> F->top & 1)
				v.se &= 0x7fff;
			setst(c, 0, v);
			set_c1(c, false);
			return 0;
		case 4:
			fcom(c, getx(c, 0), xf_zero(0), false);
			return 0;
		case 5:
			fxam(c);
			return 0;
		}
		break;
	case 015: {
		struct xf con;

		switch (k) {
		case 0: con = xf_int(1); break;
		case 1: con = XF_L2T; break;
		case 2: con = XF_L2E; break;
		case 3: con = XF_PI; break;
		case 4: con = XF_LG2; break;
		case 5: con = XF_LN2; break;
		case 6: con = xf_zero(0); break;
		default: goto ud;
		}
		fpush(c, xf_to80(con, 64, rc_of(c), &fl, &up));
		return 0;
	}
	case 016:
		switch (k) {
		case 0: f2xm1(c); return 0;
		case 1: fyl2x(c, false); return 0;
		case 2: trig(c, 3); return 0;
		case 3: fpatan(c); return 0;
		case 4: fxtract(c); return 0;
		case 5: fprem(c, true); return 0;
		case 6: F->top = (F->top - 1) & 7; set_c1(c, false); return 0;
		case 7: F->top = (F->top + 1) & 7; set_c1(c, false); return 0;
		}
		break;
	case 017:
		switch (k) {
		case 0: fprem(c, false); return 0;
		case 1: fyl2x(c, true); return 0;
		case 2:
			a = getx(c, 0);
			if (nanish(a))
				a = nan2(c, a, a);
			else if (a.cls != XF_ZERO && a.s)
				a = xf_bad();
			else if (a.cls == XF_NORM)
				a = xf_sqrt(a);
			setst(c, 0, pack(c, a, true));
			return 0;
		case 3: trig(c, 2); return 0;
		case 4:
			a = getx(c, 0);
			if (nanish(a))
				a = nan2(c, a, a);
			a = xf_rint(a, rc_of(c), &fl, &up);
			v = pack(c, a, false);
			setst(c, 0, v);
			set_c1(c, up);
			raise(c, fl);
			return 0;
		case 5: fscale(c); return 0;
		case 6: trig(c, 0); return 0;
		case 7: trig(c, 1); return 0;
		}
		break;
	}
ud:
	c->exc = EXIT_UD;
	return 1;
}

/* ------------------------------------- what translated code cannot do itself */

/*
 * jit_x87.h describes how translated code keeps the registers.  A NaN as an
 * operand means that the value is in xext[], and that is where results go
 * that are no double, with a NaN returned.
 */
#ifdef __wasm__
#define JH(name) __attribute__((export_name("x86_jh_" #name), used)) x86_jh_##name
#else
#define JH(name) x86_jh_##name
#endif
#define X x86.xext

static struct fp80 xarg(u32 v, double d)
{
	return d == d ? to80(d) : X[v];
}
static double xres(u32 v, struct fp80 r)
{
	double d = from80(r);

	if (d != d)
		X[v] = r;
	return d;
}
/*
 * An exception that the program wants to hear about: nothing has happened
 * yet, and the interpreter does the instruction once more.
 */
static bool wanted(u32 before)
{
	if (likely(!(x86.fpu.fsw & SW_ES)))
		return false;
	x86.fpu.fsw = before;
	x86.exc = EXIT_STEP;
	return true;
}

/* Round to nearest: m and what is behind it, with the lowest bit set for anything behind that. */
static inline bool round80(struct fp80 *r, u32 s, s32 e, u64 m, u64 rest)
{
	m += rest >> 63 & (rest << 1 != 0 | m);
	if (unlikely(!m)) {
		m = 1ULL << 63;
		e++;
	}
	if (unlikely((u32)e - 1 >= 0x7ffe))
		return false;
	r->m = m;
	r->se = s << 15 | e;
	return true;
}
/* The four operations with all 64 bits, for normal numbers and results; false: the long way. */
static bool quick80(u32 op, struct fp80 a, struct fp80 b, struct fp80 *r)
{
	s32 ea = a.se & 0x7fff, eb = b.se & 0x7fff, d;
	u32 sa = a.se >> 15, sb = b.se >> 15;
	u64 m, rest;

	if (!((a.m & b.m) >> 63) || ea == 0x7fff || eb == 0x7fff || !ea || !eb)
		return false;
	switch (op) {
	case 4:
		sb ^= 1;
		/* fall through */
	case 0:
		if (ea < eb || (ea == eb && a.m < b.m)) {
			struct fp80 t = a;
			u32 st = sa;

			a = b; b = t;
			sa = sb; sb = st;
			d = eb - ea;
			ea = eb;
		} else {
			d = ea - eb;
		}
		if (!d)
			m = b.m, rest = 0;
		else if (d < 64)
			m = b.m >> d, rest = b.m << (64 - d);
		else			/* a bit that is lost only counts as one more behind the others */
			m = 0, rest = d == 64 ? b.m : d == 65 ? b.m >> 1 | (b.m & 1) : 1;
		if (sa == sb) {
			m += a.m;
			if (m < a.m) {
				rest = m << 63 | rest >> 1 | (rest & 1);
				m = m >> 1 | 1ULL << 63;
				ea++;
			}
			return round80(r, sa, ea, m, rest);
		}
		m = a.m - m - (rest != 0);
		rest = -rest;
		if (!m) {
			if (!rest) {
				*r = (struct fp80){ 0 };
				return true;
			}
			m = rest;
			rest = 0;
			ea -= 64;
		}
		d = __builtin_clzll(m);
		if (d) {
			m = m << d | rest >> (64 - d);
			rest <<= d;
		}
		return round80(r, sa, ea - d, m, rest);
	case 1:
		mul64(a.m, b.m, &m, &rest);
		ea += eb - 16382;
		if (!(m >> 63)) {
			m = m << 1 | rest >> 63;
			rest <<= 1;
			ea--;
		}
		return round80(r, sa ^ sb, ea, m, rest);
	case 6: {
		u64 dh = b.m >> 32, dl = (u32)b.m, n, q1, q0, t;

		/* a / b with 64 bits and the rest, a < b; two steps of 32 bits */
		ea += 16383 - eb;
		n = a.m;
		rest = 0;
		if (n >= b.m) {
			rest = n << 63;
			n >>= 1;
		} else {
			ea--;
		}
		q1 = n / dh;
		t = n - q1 * dh;
		while (q1 >> 32 || q1 * dl > (t << 32 | rest >> 32)) {
			q1--;
			t += dh;
			if (t >> 32)
				break;
		}
		n = (n << 32 | rest >> 32) - q1 * b.m;
		q0 = n / dh;
		t = n - q0 * dh;
		while (q0 >> 32 || q0 * dl > t << 32) {
			q0--;
			t += dh;
			if (t >> 32)
				break;
		}
		n = (n << 32) - q0 * b.m;
		m = q1 << 32 | q0;
		/* the rest against half of b */
		rest = !n ? 0 : n > b.m - n ? ~0ULL : n < b.m - n ? 1 : 1ULL << 63;
		return round80(r, sa ^ sb, ea, m, rest);
	}
	}
	return false;
}

/* The square root of a normal number, with all 64 bits. */
static bool quick_sqrt(struct fp80 a, struct fp80 *r)
{
	s32 e = (a.se & 0x7fff) - 16383;
	u32 odd = e & 1;
	u128 n = (u128)a.m << 63 + odd;
	s64 q, d, m;
	double x;
	__int128 rest;

	if (!(a.m >> 63) || a.se >> 15 || e == -16383 || e == 16384)
		return false;
	x = __builtin_sqrt((double)a.m) * (odd ? 0x1p32 : 0x1.6a09e667f3bcdp31);
	q = x < 0x1p64 ? (u64)x : ~0ULL;
	rest = n - (u128)(u64)q * (u64)q;
	/* that was good for some 52 bits */
	d = (s64)(((double)(s64)(rest >> 64) * 0x1p64 + (double)(u64)rest) / ((double)(u64)q * 2));
	m = (u64)q + d;
	if (d > 0 && (u64)m < (u64)q)
		m = -1;
	rest = n - (u128)(u64)m * (u64)m;
	while (rest < 0) {
		m--;
		rest += (u128)(u64)m * 2 + 1;
	}
	while (rest > (__int128)((u128)(u64)m * 2)) {
		rest -= (u128)(u64)m * 2 + 1;
		m++;
	}
	return round80(r, 0, (e - (s32)odd) / 2 + 16383, m, rest > (__int128)(u64)m ? ~0ULL : 0);
}

/*
 * What ^ va << 4 ^ vb << 8 ^ vd << 12 ^ precision when translated << 16.  What: as in arith(), but never reversed;
 * 2: square root, 3: round to an integer, 8 to 14: the constants.
 */
double JH(xa)(u32 what, double x, double y, u32 region);
double JH(xa)(u32 what, double x, double y, u32 region)
{
	struct x86_cpu *c = &x86;
	u32 op = what & 15, va = what >> 4 & 15, vb = what >> 8 & 15, vd = what >> 12 & 15, fsw = F->fsw, fl = 0;
	u32 mode = F->fcw >> 8 & 15;
	struct fp80 a, b, r;
	bool up;
	double d;

	if (op >= 8) {
		const struct xf k[7] = { xf_int(1), XF_L2T, XF_L2E, XF_PI, XF_LG2, XF_LN2, xf_zero(0) };

		return xres(vd, xf_to80(k[op - 8], 64, rc_of(c), &fl, &up));
	}
#ifdef __wasm__
	if (unlikely((mode & 3) != what >> 16))
		x86_jit_fpu_mode(c, region);
#endif
	if (mode < 3 && F->fcw & FE_P && x == x && y == y && op != 3) {
		d = op == 2 ? __builtin_sqrt(x) : op == 0 ? x + y : op == 1 ? x * y : op == 4 ? x - y : x / y;
		if (mode == 2) {
			double m = __builtin_fabs(d);

			if (likely(m < __builtin_inf() && (m >= 0x1p-1022 || (op == 1 ? !x || !y : op == 6 ? !x : true)) && (op != 6 || y)))
				return d;
		} else if (mode == 0) {
			double s = (float)d, m = __builtin_fabs(s);
			u64 v;

			__builtin_memcpy(&v, &d, 8);
			if (likely(m < __builtin_inf() && (v & 0x1fffffff) != 0x10000000 && (m >= 0x1p-126 || (!d && (op == 1 ? !x || !y : op == 6 ? !x : true))) && (op != 6 || y)))
				return s;
		}
	}
	a = xarg(va, x);
	if (op == 2 || op == 3) {
		struct xf t = xf_from80(a);

		if (op == 2 && mode == 3 && F->fcw & FE_P && quick_sqrt(a, &r))
			return xres(vd, r);
		if (nanish(t))
			t = nan2(c, t, t);
		else if (op == 3)
			t = xf_rint(t, rc_of(c), &fl, &up);
		else if (t.cls != XF_ZERO && t.s)
			t = xf_bad();
		else if (t.cls == XF_NORM)
			t = xf_sqrt(t);
		r = pack(c, t, op == 2);
		raise(c, fl);
	} else {
		b = xarg(vb, y);
		if (mode == 3 && F->fcw & FE_P && likely(quick80(op, a, b, &r)))
			return xres(vd, r);
		r = arith(c, op, xf_from80(a), xf_from80(b));
	}
	return wanted(fsw) ? 0 : xres(vd, r);
}
/* a register as translated code finds it */
double JH(xldr)(u32 p, u32 v);
double JH(xldr)(u32 p, u32 v) { return xres(v, x86.fpu.st[p]); }
void JH(xstr)(u32 v, u32 p);
void JH(xstr)(u32 v, u32 p)
{
	x86.fpu.st[p] = X[v];
	x86.fpu.fv[p] = __builtin_nan("");
}
/* v ^ to << 4 ^ what << 8; what: 0 copy, 1 change the sign, 2 clear it */
void JH(xcp)(u32 w);
void JH(xcp)(u32 w)
{
	struct fp80 r = X[w & 15];

	if (w >> 8 == 1)
		r.se ^= 0x8000;
	else if (w >> 8)
		r.se &= 0x7fff;
	X[w >> 4 & 15] = r;
}
/* load; what: 0 float, 1 double, 2 80 bits, 3 64-bit integer; 8 for an operand, nothing is pushed; ^ v << 4 */
double JH(xld)(u64 va, u32 w);
double JH(xld)(u64 va, u32 w)
{
	struct x86_cpu *c = &x86;
	struct fp80 r = { 0 };
	struct xf x;
	u32 fsw = F->fsw, fl = 0, v = w >> 4;
	bool up;

	switch (w & 7) {
	case 0: x = xf_from32(ld32(c, va)); break;
	case 1: x = xf_from64(ld64(c, va)); break;
	case 2:
		if (!x86_rd_buf(c, va, &r, 10))
			return 0;
		return xres(v, r);
	default: x = xf_int(ld64(c, va)); break;
	}
	if (c->exc)
		return 0;
	if (w & 8) {			/* signaling NaNs stay what they are, for arith() to see */
		u32 s = is_snan(x);

		r = xf_to80(x, 64, 0, &fl, &up);
		if (s)
			r.m &= ~(1ULL << 62);
		return xres(v, r);
	}
	x = quiet_load(c, x);
	return wanted(fsw) ? 0 : xres(v, xf_to80(x, 64, 0, &fl, &up));
}
/* store; what: 0 float, 1 double, 2 80 bits, 3 to 5 integers of 16, 32, 64 bits, 8 for these: cut off; ^ v << 4 */
void JH(xst)(u64 va, u32 w, double x);
void JH(xst)(u64 va, u32 w, double x)
{
	struct x86_cpu *c = &x86;
	struct fp80 r = xarg(w >> 4, x);
	u32 fsw = F->fsw, fl = 0, drops = c->drops;
	u64 v = 0;
	bool up;

	if ((w & 7) == 2) {
		x86_wr_buf(c, va, &r, 10);
	} else {
		struct xf a = xf_from80(r);

		if ((w & 7) >= 3) {
			v = xf_to_int(a, 16 << (w & 7) - 3, w & 8 ? 3 : rc_of(c), &fl, &up);
		} else {
			a = quiet_load(c, a);
			if (a.cls == XF_BAD)
				raise(c, FE_I);
			v = w & 7 ? xf_to64(a, rc_of(c), &fl, &up) : xf_to32(a, rc_of(c), &fl, &up);
		}
		raise(c, fl);
		if (wanted(fsw))
			return;
		switch (w & 7) {
		case 0: case 4: st32(c, va, v); break;
		case 3: st16(c, va, v); break;
		default: st64(c, va, v);
		}
		if (c->exc)
			F->fsw = fsw;
	}
	if (unlikely(c->drops != drops) && !c->exc)
		c->exc = EXIT_STEP;
}
/* compare; ^ va << 4 ^ vb << 8, 1: quietly.  The result is less than, equal to, greater than or unordered to 0. */
double JH(xcmp)(u32 w, double x, double y);
double JH(xcmp)(u32 w, double x, double y)
{
	struct x86_cpu *c = &x86;
	u32 fsw = F->fsw;
	int r = do_cmp(c, xf_from80(xarg(w >> 4 & 15, x)), xf_from80(xarg(w >> 8 & 15, y)), w & 1);

	return wanted(fsw) || r == 2 ? __builtin_nan("") : r;
}
/* Translated code is left in the middle: its registers go where they belong. */
void JH(xflush)(u64 w, u32 top);
void JH(xflush)(u64 w, u32 top)
{
	struct x86_fpu *f = &x86.fpu;
	u32 k;

	for (k = 0; k < 8; k++) {
		u32 v = w >> 4 * k & 15, p = (top + k) & 7;

		if (!(v & 8))
			continue;
		f->fv[p] = x86.xv[v & 7];
		if (f->fv[p] != f->fv[p])
			f->st[p] = X[v & 7];
	}
	f->fvs = 1;
	for (k = 0; k < 8; k++) {
		u32 p = 1 << (top + k & 7);

		if (w >> 36 + k & 1)
			f->tags |= p;
		if (w >> 44 + k & 1)
			f->tags &= ~p;
	}
	f->top = (top + (w >> 32)) & 7;
}
