// SPDX-License-Identifier: GPL-2.0
/*
 * AVX, AVX2, FMA, F16C and BMI: which instructions with a VEX prefix there
 * are, and what they do.  Most of them do in each half of their registers
 * what an instruction of SSE does, with a destination of its own.  Those are
 * left to sse.c, which finds the operands in xmm16 and xmm17: registers that
 * no program can name.
 */
#include "insn.h"
#include "softfp.h"

union vr {
	u8 b[16]; s8 sb[16]; u16 w[8]; s16 sw[8]; u32 d[4]; s32 sd[4]; u64 q[2]; s64 sq[2];
	float ps[4]; double pd[2];
} __attribute__((aligned(16)));
union yr {
	union vr h[2];
	u8 b[32]; s8 sb[32]; u16 w[16]; s16 sw[16]; u32 d[8]; s32 sd[8]; u64 q[4]; s64 sq[4];
	float ps[8]; double pd[4];
};

#define F (&c->fpu)
#define XMM(n) ((union vr *)&F->xmm[n])
#define YMMH(n) ((union vr *)F->ymmh[n])
#define PP(i) ((i)->pfx & P_F3 ? 2 : (i)->pfx & P_F2 ? 3 : (i)->pfx & P_66 ? 1 : 0)

/* ------------------------------------------------------ what there is */

/* The rest is undefined, and that has to be so: programs try. */
bool x86_vex_ok(const struct x86_insn *i)
{
	u32 pp = PP(i), l = VEX_L(i), n = i->modrm >> 3 & 7, w = i->rex >> 3 & 1;
	bool v0 = !VEX_V(i), mem = !i->mod3;

#define ANY	return true		/* vvvv is an operand */
#define UNARY	return v0
#define IS(c)	do { if (!(c)) return false; } while (0)
	switch (i->op) {
	case V1(0x10): case V1(0x11):
		return pp < 2 || mem ? v0 : true;
	case V1(0x12):
		if (pp > 1)
			UNARY;
		return !l && (!pp || mem);
	case V1(0x16):
		IS(pp != 3);
		if (pp == 2)
			UNARY;
		return !l && (!pp || mem);
	case V1(0x13): case V1(0x17):
		return pp < 2 && !l && mem && v0;
	case V1(0x14): case V1(0x15): case V1(0x54) ... V1(0x57): case V1(0xc6):
		return pp < 2;
	case V1(0x28): case V1(0x29):
		return pp < 2 && v0;
	case V1(0x2b):
		return pp < 2 && v0 && mem;
	case V1(0x2a):
		return pp > 1;
	case V1(0x2c): case V1(0x2d):
		return pp > 1 && v0;
	case V1(0x2e): case V1(0x2f):
		return pp < 2 && v0;
	case V1(0x50):
		return pp < 2 && v0 && !mem;
	case V1(0x51): case V1(0x5a):
		return pp > 1 || v0;
	case V1(0x52): case V1(0x53):
		return pp == 2 || (!pp && v0);
	case V1(0x58): case V1(0x59): case V1(0x5c) ... V1(0x5f): case V1(0xc2):
		ANY;
	case V1(0x5b):
		return pp < 3 && v0;
	case V1(0x60) ... V1(0x6d): case V1(0x74) ... V1(0x76):
	case V1(0xd1) ... V1(0xd5): case V1(0xd8) ... V1(0xe5): case V1(0xe8) ... V1(0xef):
	case V1(0xf1) ... V1(0xf6): case V1(0xf8) ... V1(0xfe):
		return pp == 1;
	case V1(0x6e): case V1(0xd6):
		return pp == 1 && !l && v0;
	case V1(0x7e):
		return (pp == 1 || pp == 2) && !l && v0;
	case V1(0x6f): case V1(0x7f):
		return (pp == 1 || pp == 2) && v0;
	case V1(0x70):
		return pp && v0;
	case V1(0x71): case V1(0x72):
		return pp == 1 && !mem && (n == 2 || n == 4 || n == 6);
	case V1(0x73):
		return pp == 1 && !mem && (n == 2 || n == 3 || n == 6 || n == 7);
	case V1(0x77):
		return !pp && v0;
	case V1(0x7c): case V1(0x7d): case V1(0xd0):
		return pp & 1;
	case V1(0xae):
		return !pp && !l && v0 && mem && (n == 2 || n == 3);
	case V1(0xc4):
		return pp == 1 && !l;
	case V1(0xc5):
		return pp == 1 && !l && v0 && !mem;
	case V1(0xd7):
		return pp == 1 && v0 && !mem;
	case V1(0xe6):
		return pp && v0;
	case V1(0xe7):
		return pp == 1 && v0 && mem;
	case V1(0xf0):
		return pp == 3 && v0 && mem;
	case V1(0xf7):
		return pp == 1 && v0 && !mem && !l;

	case V2(0x00) ... V2(0x0b): case V2(0x28): case V2(0x29): case V2(0x2b): case V2(0x37) ... V2(0x40):
	case V2(0x45): case V2(0x47):
		return pp == 1;
	case V2(0x0c): case V2(0x0d): case V2(0x46):
		return pp == 1 && !w;
	case V2(0x0e): case V2(0x0f): case V2(0x13): case V2(0x18): case V2(0x58): case V2(0x59): case V2(0x78): case V2(0x79):
		return pp == 1 && !w && v0;
	case V2(0x16): case V2(0x36):
		return pp == 1 && !w && l;
	case V2(0x17): case V2(0x1c) ... V2(0x1e): case V2(0x20) ... V2(0x25): case V2(0x30) ... V2(0x35):
		return pp == 1 && v0;
	case V2(0x19):
		return pp == 1 && !w && v0 && l;
	case V2(0x1a): case V2(0x5a):
		return pp == 1 && !w && v0 && l && mem;
	case V2(0x2a):
		return pp == 1 && v0 && mem;
	case V2(0x2c) ... V2(0x2f):
		return pp == 1 && !w && mem;
	case V2(0x41):
		return pp == 1 && v0 && !l;
	case V2(0x8c): case V2(0x8e):
		return pp == 1 && mem;
	case V2(0x90) ... V2(0x93): {
		u32 x = i->index < 0 ? 4 : i->index, v = i->pfx & P_M32 ? 7 : 15;	/* here it is a vector */

		return pp == 1 && mem && (i->modrm & 7) == 4 && !(i->pfx & P_A16) && x != i->reg && x != (VEX_V(i) & v) && i->reg != (VEX_V(i) & v);
	}
	case V2(0x96) ... V2(0x9f): case V2(0xa6) ... V2(0xaf): case V2(0xb6) ... V2(0xbf):
		return pp == 1;
	case V2(0xf2):
		return !pp && !l;
	case V2(0xf3):
		return !pp && !l && n >= 1 && n <= 3;
	case V2(0xf5):
		return pp != 1 && !l;
	case V2(0xf6):
		return pp == 3 && !l;
	case V2(0xf7):
		return !l;

	case V3(0x00): case V3(0x01):
		return pp == 1 && w && l && v0;
	case V3(0x02): case V3(0x4a) ... V3(0x4c):
		return pp == 1 && !w && (i->op == V3(0x02) || !(i->pfx & P_M32) || true);
	case V3(0x04): case V3(0x05): case V3(0x1d):
		return pp == 1 && !w && v0;
	case V3(0x06): case V3(0x18): case V3(0x38): case V3(0x46):
		return pp == 1 && !w && l;
	case V3(0x08): case V3(0x09):
		return pp == 1 && v0;
	case V3(0x0a) ... V3(0x0f): case V3(0x40): case V3(0x42):
		return pp == 1;
	case V3(0x14) ... V3(0x17):
		return pp == 1 && v0 && !l;
	case V3(0x19): case V3(0x39):
		return pp == 1 && !w && v0 && l;
	case V3(0x20) ... V3(0x22): case V3(0x41): case V3(0x44):
		return pp == 1 && !l;
	case V3(0x60) ... V3(0x63):
		return pp == 1 && !l && v0;
	case V3(0xf0):
		return pp == 3 && !l && v0;
	}
	return false;
#undef ANY
#undef UNARY
#undef IS
}

/* ---------------------------------------------------------- operands */

static __always_inline void get(struct x86_cpu *c, u32 r, union yr *v)
{
	v->h[0] = *XMM(r);
	v->h[1] = *YMMH(r);
}
static __always_inline void put(struct x86_cpu *c, u32 r, const union yr *v, u32 l)
{
	*XMM(r) = v->h[0];
	if (l) {
		*YMMH(r) = v->h[1];
		F->upper = 1;
	} else if (F->upper) {
		F->ymmh[r][0] = F->ymmh[r][1] = 0;
	}
}
/* the r/m operand: n bytes of memory, the rest is zero */
static bool src(struct x86_cpu *c, const struct x86_insn *i, union yr *v, u32 n)
{
	if (i->mod3) {
		get(c, i->rm, v);
		return true;
	}
	if (n < 32)
		__builtin_memset(v, 0, sizeof(*v));
	return x86_rd_buf(c, x86_ea(c, i), v, n);
}
#define SRC(n) do { if (!src(c, i, &s, n)) return 1; } while (0)

static void flags(struct x86_cpu *c, u32 f)
{
	c->cc_op = CC(CC_FLAGS, 0);
	c->cc_src = f;
}

/* ------------------------------------------------------------- floats */

#define MX_FTZ 0x8000
#define MX_DAZ 0x40
#define RC(mx) ((mx) >> 13 & 3)

static bool isnan64(u64 v) { return (v & ~(1ULL << 63)) > 0x7ffULL << 52; }
static bool isnan32(u32 v) { return (v & 0x7fffffff) > 0x7f800000; }
static u64 daz64(u64 v) { return v << 1 >> 53 ? v : v & 1ULL << 63; }
static u32 daz32(u32 v) { return v << 1 >> 24 ? v : v & 1U << 31; }

/* a * b + c, rounded once; the caller has looked at the NaNs */
static struct xf fma_x(struct x86_cpu *c, struct xf x, struct xf y, struct xf z, bool *bad)
{
	struct xf p;

	*bad = true;
	if ((x.cls == XF_INF && y.cls == XF_ZERO) || (x.cls == XF_ZERO && y.cls == XF_INF))
		return x;
	p = xf_mul(x, y);
	if (p.cls == XF_INF && z.cls == XF_INF && p.s != z.s)
		return x;
	*bad = false;
	return xf_add(p, z, RC(F->mxcsr));
}
/* neg: 1 changes the sign of the product, 2 that of what is added */
u64 x86_fma64(struct x86_cpu *c, u64 a, u64 b, u64 z, u32 neg)
{
	u32 fl = 0, mx = F->mxcsr;
	struct xf r, p, q;
	bool up, bad;
	u64 v;

	if (isnan64(a) || isnan64(b) || isnan64(z)) {
		if ((isnan64(a) && !(a >> 51 & 1)) || (isnan64(b) && !(b >> 51 & 1)) || (isnan64(z) && !(z >> 51 & 1)))
			F->mxcsr |= FE_I;
		return (isnan64(a) ? a : isnan64(b) ? b : z) | 1ULL << 51;
	}
	if (mx & MX_DAZ)
		a = daz64(a), b = daz64(b), z = daz64(z);
	p = xf_from64(a);
	q = xf_from64(z);
	p.s ^= neg & 1;
	q.s ^= neg >> 1 & 1;
	r = fma_x(c, p, xf_from64(b), q, &bad);
	if (bad) {
		F->mxcsr |= FE_I;
		return 0xfff8000000000000ULL;
	}
	v = xf_to64(r, RC(mx), &fl, &up);
	F->mxcsr |= fl;
	if (mx & MX_FTZ)		/* also what was tiny and has been rounded up to a normal number */
		return fl & FE_U ? v & 1ULL << 63 : daz64(v);
	return v;
}
u32 x86_fma32(struct x86_cpu *c, u32 a, u32 b, u32 z, u32 neg)
{
	u32 fl = 0, mx = F->mxcsr, v;
	struct xf r, p, q;
	bool up, bad;

	if (isnan32(a) || isnan32(b) || isnan32(z)) {
		if ((isnan32(a) && !(a >> 22 & 1)) || (isnan32(b) && !(b >> 22 & 1)) || (isnan32(z) && !(z >> 22 & 1)))
			F->mxcsr |= FE_I;
		return (isnan32(a) ? a : isnan32(b) ? b : z) | 1U << 22;
	}
	if (mx & MX_DAZ)
		a = daz32(a), b = daz32(b), z = daz32(z);
	p = xf_from32(a);
	q = xf_from32(z);
	p.s ^= neg & 1;
	q.s ^= neg >> 1 & 1;
	r = fma_x(c, p, xf_from32(b), q, &bad);
	if (bad) {
		F->mxcsr |= FE_I;
		return 0xffc00000U;
	}
	v = xf_to32(r, RC(mx), &fl, &up);
	F->mxcsr |= fl;
	if (mx & MX_FTZ)
		return fl & FE_U ? v & 1U << 31 : daz32(v);
	return v;
}

static int fma(struct x86_cpu *c, const struct x86_insn *i)
{
	u32 op = i->op & 15, form = i->op >> 4 & 15, reg = i->reg, l = VEX_L(i), k;
	bool dbl = i->rex & 8, scalar = op >= 8 && op & 1;
	u32 n = scalar ? 1 : (dbl ? 2 : 4) << l;
	union yr d, v, s, *a, *b, *z;

	SRC(scalar ? (dbl ? 8 : 4) : 16 << l);
	get(c, reg, &d);
	get(c, VEX_V(i), &v);
	/* 132: d * s + v, 213: v * d + s, 231: v * s + d */
	a = form == 9 ? &d : &v;
	b = form == 10 ? &d : &s;
	z = form == 9 ? &v : form == 10 ? &s : &d;
	if (scalar)
		l = 0;
	{
		union yr r = d;

		for (k = 0; k < n; k++) {
			/* add, subtract; negated product; and in turns */
			u32 neg = op < 8 ? ((k & 1) == (op & 1)) << 1 : (op >> 2 & 1) | (op & 2);

			if (dbl)
				r.q[k] = x86_fma64(c, a->q[k], b->q[k], z->q[k], neg);
			else
				r.d[k] = x86_fma32(c, a->d[k], b->d[k], z->d[k], neg);
		}
		put(c, reg, &r, l);
	}
	return 0;
}

/* the 32 predicates; only the comparisons themselves differ, not what they think of quiet NaNs */
static bool vcmp(double x, double y, u32 pred)
{
	bool un = x != x || y != y, r;

	switch (pred & 7) {
	case 0: r = x == y; break;
	case 1: r = x < y; break;
	case 2: r = x <= y; break;
	case 3: r = un; break;
	case 4: r = x != y; break;
	case 5: r = !(x < y); break;
	case 6: r = !(x <= y); break;
	default: r = !un; break;
	}
	if (pred & 8)
		switch (pred & 7) {
		case 0: r = x == y || un; break;
		case 1: r = !(x >= y); break;
		case 2: r = !(x > y); break;
		case 3: r = false; break;
		case 4: r = x < y || x > y; break;
		case 5: r = x >= y; break;
		case 6: r = x > y; break;
		default: r = true;
		}
	return r;
}

static u32 half_to_f32(struct x86_cpu *c, u32 h)
{
	u32 s = (h & 0x8000) << 16, e = h >> 10 & 31, m = h & 0x3ff;

	if (e == 31) {
		if (m && !(m & 0x200))
			F->mxcsr |= FE_I;
		return s | 0x7f800000 | m << 13 | (m ? 1U << 22 : 0);
	}
	if (!e) {
		if (!m)
			return s;
		e = __builtin_clz(m) - 21;		/* a denormal half is a normal float */
		return s | (113 - e) << 23 | (m << e & 0x3ff) << 13;
	}
	return s | (e + 112) << 23 | m << 13;
}
static u32 f32_to_half(struct x86_cpu *c, u32 v, u32 rc)
{
	u32 s = v >> 16 & 0x8000, e = v >> 23 & 255, m = v & 0x7fffff, sh, r, rest, half;

	if (e == 255) {
		if (m && !(m >> 22))
			F->mxcsr |= FE_I;
		return s | 0x7c00 | (m ? 0x200 | m >> 13 : 0);
	}
	if (F->mxcsr & MX_DAZ && !e)
		return s;
	if (!e && !m)
		return s;
	if (e)
		m |= 0x800000;
	else
		e = 1;
	/* m * 2^(e - 150); the last place of a half is 2^(max(e - 127, -14) - 10) */
	sh = e >= 113 ? 13 : 113 - e + 13;
	if (sh > 31)
		sh = 31;
	r = m >> sh;
	rest = m & ((1U << sh) - 1);
	half = 1U << (sh - 1);
	if (e >= 113)
		r += (e - 113) << 10;		/* the leading one adds the last of the exponent */
	if (rest) {
		F->mxcsr |= FE_P;
		if (rc == 0 ? rest > half || (rest == half && r & 1) : rc == 1 ? s != 0 : rc == 2 ? !s : false)
			r++;
	}
	if (r >= 0x7c00) {
		F->mxcsr |= FE_O | FE_P;
		return s | (rc == 0 || (rc == 1 && s) || (rc == 2 && !s) ? 0x7c00 : 0x7bff);
	}
	return s | r;
}

/* ---------------------------------------------------- general registers */

u64 x86_pdep(u64 v, u64 mask)
{
	u64 r = 0;

	for (; mask; mask &= mask - 1, v >>= 1)
		if (v & 1)
			r |= mask & -mask;
	return r;
}
u64 x86_pext(u64 v, u64 mask)
{
	u64 r = 0, bit = 1;

	for (; mask; mask &= mask - 1, bit <<= 1)
		if (v & mask & -mask)
			r |= bit;
	return r;
}

static int bmi(struct x86_cpu *c, const struct x86_insn *i)
{
	u32 lsz = i->lsz, bits = 8 << lsz, pp = PP(i), cf = 0, kind = CC_SAR, n;
	u64 m = x86_szmask[lsz], a, b = c->r[VEX_V(i)] & m, r;

	if (i->mod3)
		a = c->r[i->rm] & m;
	else
		a = ld(c, x86_ea(c, i), lsz);
	if (c->exc)
		return 1;
	switch (i->op) {
	case V3(0xf0):				/* rorx */
		n = i->imm & (bits - 1);
		c->r[i->reg] = n ? (a >> n | a << (bits - n)) & m : a;
		return 0;
	case V2(0xf6): {			/* mulx */
		unsigned __int128 p = (unsigned __int128)a * (c->r[RDX] & m);

		c->r[VEX_V(i)] = (u64)p & m;
		c->r[i->reg] = (u64)(p >> bits) & m;
		return 0;
	}
	case V2(0xf5):
		if (pp) {
			c->r[i->reg] = pp == 3 ? x86_pdep(b, a) : x86_pext(b, a);
			return 0;
		}
		n = b & 255;			/* bzhi */
		r = n < bits ? a & ((1ULL << n) - 1) : a;
		cf = n >= bits;
		break;
	case V2(0xf7):
		n = b & (bits - 1);
		if (pp) {			/* shlx, sarx, shrx */
			c->r[i->reg] = (pp == 1 ? a << n : pp == 3 ? a >> n : (u64)(lsz == 3 ? (s64)a >> n : (s32)a >> n)) & m;
			return 0;
		}
		n = b & 255;			/* bextr */
		r = n < bits ? a >> n : 0;
		n = b >> 8 & 255;
		if (n < bits)
			r &= (1ULL << n) - 1;
		kind = CC_LOGIC;
		break;
	case V2(0xf2):				/* andn */
		r = ~b & a;
		kind = CC_LOGIC;
		break;
	default:				/* blsr, blsmsk, blsi */
		switch (i->modrm >> 3 & 7) {
		case 1: r = a & (a - 1); cf = !a; break;
		case 2: r = (a ^ (a - 1)) & m; cf = !a; break;
		default: r = a & -a; cf = !!a; break;
		}
		c->r[VEX_V(i)] = r;
		goto out;
	}
	c->r[i->reg] = r;
out:
	/* as after a shift to the right that moved cf out, with a source of the same sign: no overflow */
	c->cc_op = CC(kind, lsz);
	c->cc_dst = r;
	c->cc_src = kind == CC_SAR ? (r & ~1ULL) | cf : 0;
	return 0;
}

/* --------------------------------------------------- moves with a mask */

static int mask_load(struct x86_cpu *c, const struct x86_insn *i, u32 bytes)
{
	u64 ea = x86_ea(c, i);
	union yr m, r = { .q = { 0 } };
	u32 k, l = VEX_L(i);

	get(c, VEX_V(i), &m);
	for (k = 0; k < (16u << l) / bytes; k++) {
		if (m.sb[(k + 1) * bytes - 1] >= 0)
			continue;
		if (bytes == 8)
			r.q[k] = ld64(c, ea + 8 * k);
		else
			r.d[k] = ld32(c, ea + 4 * k);
		if (c->exc)
			return 1;
	}
	put(c, i->reg, &r, l);
	return 0;
}
static int mask_store(struct x86_cpu *c, const struct x86_insn *i, u32 bytes)
{
	u64 ea = x86_ea(c, i);
	union yr m, v;
	u32 k, pass;

	get(c, VEX_V(i), &m);
	get(c, i->reg, &v);
	for (pass = 0; pass < 2; pass++)
		for (k = 0; k < (16u << VEX_L(i)) / bytes; k++) {
			if (m.sb[(k + 1) * bytes - 1] >= 0)
				continue;
			if (!pass)
				x86_probe_w(c, ea + bytes * k, bytes);
			else if (bytes == 8)
				st64(c, ea + 8 * k, v.q[k]);
			else
				st32(c, ea + 4 * k, v.d[k]);
			if (c->exc)
				return 1;
		}
	return 0;
}
static int gather(struct x86_cpu *c, const struct x86_insn *i)
{
	u32 l = VEX_L(i), k, j, n, reg = i->reg, bytes = i->rex & 8 ? 8 : 4, xb = i->op & 1 ? 8 : 4, vb = 16 << l;
	struct x86_insn t = *i;
	bool any = false;
	union yr m, d, x;

	get(c, VEX_V(i), &m);
	get(c, reg, &d);
	get(c, i->index < 0 ? 4 : i->index, &x);
	t.index = BASE_NONE;
	n = vb / (bytes > xb ? bytes : xb);
	for (k = 0; k < vb / bytes; k++)		/* only the top bit of the mask counts */
		for (j = 0; j < bytes; j++)
			m.b[k * bytes + j] = m.sb[(k + 1) * bytes - 1] >> 7;
	for (k = 0; k < n; k++) {
		s64 at = xb == 8 ? x.sq[k] : x.sd[k];
		u64 ea, v;

		if (m.b[k * bytes]) {
			/* the address is cut to its size before the segment comes in */
			t.disp = 0;
			t.seg = 0;
			ea = x86_ea(c, &t) + i->disp + ((u64)at << i->scale);
			if (i->pfx & P_A32)
				ea = (u32)ea;
			if (i->seg)
				ea += i->seg == 1 ? c->fs_base : c->gs_base;
			if (i->pfx & P_M32)
				ea = (u32)ea;
			v = bytes == 8 ? ld64(c, ea) : ld32(c, ea);
			if (c->exc) {		/* what is done is done */
				put(c, VEX_V(i), &m, l);
				if (any)
					put(c, reg, &d, l);
				return 1;
			}
			if (bytes == 8)
				d.q[k] = v;
			else
				d.d[k] = v;
			any = true;
		}
		for (j = 0; j < bytes; j++)
			m.b[k * bytes + j] = 0;
	}
	if (n * bytes < 16)
		d.q[1] = 0;
	__builtin_memset(&m, 0, sizeof(m));
	put(c, VEX_V(i), &m, 0);
	put(c, reg, &d, l && n * bytes > 16);
	return 0;
}

/* ------------------------------------------------------------- the rest */

/* what sse.c does, in registers 16 and 17 */
static int legacy(struct x86_cpu *c, struct x86_insn *t, const union vr *a, const union vr *b, union vr *r)
{
	t->reg = 16;
	t->rm = 17;
	t->mod3 = 1;
	*XMM(16) = *a;
	*XMM(17) = *b;
	if (x86_exec_sse(c, t))
		return 1;
	*r = *XMM(16);
	return 0;
}

int x86_exec_vex(struct x86_cpu *c, const struct x86_insn *i)
{
	u32 op = i->op, l = VEX_L(i), pp = PP(i), imm = (u8)i->imm, reg = i->reg, k, n;
	struct x86_insn t = *i;
	union yr s, v, r;

	t.op -= VEX_LEGACY;
	t.fsub = 0;
	switch (op) {
	case V2(0xf2) ... V2(0xf7):
	case V3(0xf0):
		return bmi(c, i);
	case V2(0x96) ... V2(0x9f): case V2(0xa6) ... V2(0xaf): case V2(0xb6) ... V2(0xbf):
		return fma(c, i);
	case V2(0x90) ... V2(0x93):
		return gather(c, i);
	case V2(0x2c): case V2(0x2d):
		return mask_load(c, i, op & 1 ? 8 : 4);
	case V2(0x2e): case V2(0x2f):
		return mask_store(c, i, op & 1 ? 8 : 4);
	case V2(0x8c): return mask_load(c, i, i->rex & 8 ? 8 : 4);
	case V2(0x8e): return mask_store(c, i, i->rex & 8 ? 8 : 4);

	case V1(0x77):
		if (l)
			__builtin_memset(F->xmm, 0, (i->pfx & P_M32 ? 8 : 16) * 16);
		if (!(i->pfx & P_M32))
			x86_upper_zero(F);
		else if (F->upper)
			__builtin_memset(F->ymmh, 0, 8 * 16);
		return 0;

	/* these read their register operand, or do not write one */
	case V1(0x10): case V1(0x28): case V1(0x6f): case V1(0xf0): case V2(0x2a):
		if (op == V1(0x10) && pp > 1)
			break;
		SRC(16 << l);
		put(c, reg, &s, l);
		return 0;
	case V1(0x11): case V1(0x29): case V1(0x2b): case V1(0x7f): case V1(0xe7):
		if (op == V1(0x11) && pp > 1) {
			if (!i->mod3)
				return x86_exec_sse(c, &t);
			/* like the other form, with the operands the other way round */
			get(c, VEX_V(i), &r);
			if (pp == 2)
				r.d[0] = XMM(reg)->d[0];
			else
				r.q[0] = XMM(reg)->q[0];
			put(c, i->rm, &r, 0);
			return 0;
		}
		get(c, reg, &r);
		if (i->mod3) {
			put(c, i->rm, &r, l);
			return 0;
		}
		return !x86_wr_buf(c, x86_ea(c, i), &r, 16 << l);
	case V1(0xd6):
		if (i->mod3) {
			get(c, reg, &r);
			r.q[1] = 0;
			put(c, i->rm, &r, 0);
			return 0;
		}
		return x86_exec_sse(c, &t);
	case V1(0x7e):
		if (pp == 2)
			break;
		return x86_exec_sse(c, &t);
	case V1(0x13): case V1(0x17): case V1(0x2c) ... V1(0x2f): case V1(0xae): case V1(0xc5): case V1(0xf7):
	case V3(0x14) ... V3(0x17):
		return x86_exec_sse(c, &t);
	case V3(0x60) ... V3(0x63):
		if (x86_exec_sse(c, &t))
			return 1;
		if (!(op & 1) && F->upper)		/* the result was a mask in xmm0 */
			F->ymmh[0][0] = F->ymmh[0][1] = 0;
		return 0;

	case V1(0x50):
	case V1(0xd7):
		SRC(0);
		n = op == V1(0x50) ? (pp ? 8 : 4) : 1;
		c->r[reg] = 0;
		for (k = 0; k < (16u << l) / n; k++)
			c->r[reg] |= (u64)(s.b[(k + 1) * n - 1] >> 7) << k;
		return 0;

	case V1(0x71): case V1(0x72): case V1(0x73):	/* the destination is in vvvv */
		SRC(0);
		for (k = 0; k <= l; k++) {
			*XMM(16) = s.h[k];
			t.rm = 16;
			if (x86_exec_sse(c, &t))
				return 1;
			r.h[k] = *XMM(16);
		}
		put(c, VEX_V(i), &r, l);
		return 0;

	case V1(0xd1): case V1(0xd2): case V1(0xd3): case V1(0xe1): case V1(0xe2): case V1(0xf1): case V1(0xf2): case V1(0xf3):
		SRC(16);				/* one count for both halves */
		get(c, VEX_V(i), &v);
		for (k = 0; k <= l; k++)
			if (legacy(c, &t, &v.h[k], &s.h[0], &r.h[k]))
				return 1;
		put(c, reg, &r, l);
		return 0;

	case V1(0x5a):
		if (pp > 1 || !l)
			break;
		SRC(pp ? 32 : 16);
		if (pp) {				/* pd -> ps */
			if (legacy(c, &t, &s.h[0], &s.h[0], &r.h[0]) || legacy(c, &t, &s.h[1], &s.h[1], &r.h[1]))
				return 1;
			r.q[1] = r.q[2];
			put(c, reg, &r, 0);
			return 0;
		}
		goto widen;
	case V1(0xe6):
		if (!l)
			break;
		SRC(pp == 2 ? 16 : 32);
		if (pp != 2) {
			if (legacy(c, &t, &s.h[0], &s.h[0], &r.h[0]) || legacy(c, &t, &s.h[1], &s.h[1], &r.h[1]))
				return 1;
			r.q[1] = r.q[2];
			put(c, reg, &r, 0);
			return 0;
		}
widen:
		s.q[2] = s.q[1];
		if (legacy(c, &t, &s.h[0], &s.h[0], &r.h[0]) || legacy(c, &t, &s.h[1], &s.h[1], &r.h[1]))
			return 1;
		put(c, reg, &r, l);
		return 0;

	case V1(0xc2):
		n = pp < 2 ? 16 << l : pp == 2 ? 4 : 8;
		SRC(n);
		get(c, VEX_V(i), &v);
		r = v;
		if (pp & 1) {
			for (k = 0; k < n / 8; k++) {
				if (F->mxcsr & MX_DAZ)
					v.q[k] = daz64(v.q[k]), s.q[k] = daz64(s.q[k]);
				r.q[k] = vcmp(v.pd[k], s.pd[k], imm) ? ~0ULL : 0;
			}
		} else {
			for (k = 0; k < n / 4; k++) {
				if (F->mxcsr & MX_DAZ)
					v.d[k] = daz32(v.d[k]), s.d[k] = daz32(s.d[k]);
				r.d[k] = vcmp(v.ps[k], s.ps[k], imm) ? ~0U : 0;
			}
		}
		put(c, reg, &r, pp < 2 ? l : 0);
		return 0;

	case V2(0x0c):
		SRC(16 << l);
		get(c, VEX_V(i), &v);
		for (k = 0; k < 8; k++)
			r.d[k] = v.d[(k & 4) + (s.d[k] & 3)];
		goto store;
	case V2(0x0d):
		SRC(16 << l);
		get(c, VEX_V(i), &v);
		for (k = 0; k < 4; k++)
			r.q[k] = v.q[(k & 2) + (s.q[k] >> 1 & 1)];
		goto store;
	case V2(0x0e): case V2(0x0f): case V2(0x17): {
		u64 sign = op == V2(0x0e) ? 0x8000000080000000ULL : op == V2(0x0f) ? 1ULL << 63 : ~0ULL, z = 0, y = 0;

		SRC(16 << l);
		get(c, reg, &v);
		for (k = 0; k < 2u << l; k++) {
			z |= v.q[k] & s.q[k] & sign;
			y |= ~v.q[k] & s.q[k] & sign;
		}
		flags(c, (z ? 0 : FL_ZF) | (y ? 0 : FL_CF));
		return 0;
	}
	case V2(0x13):
		SRC(8 << l);
		for (k = 0; k < 4u << l; k++)
			r.d[k] = half_to_f32(c, s.w[k]);
		goto store;
	case V3(0x1d):
		get(c, reg, &v);
		n = imm & 4 ? RC(F->mxcsr) : imm & 3;
		__builtin_memset(&r, 0, sizeof(r));
		for (k = 0; k < 4u << l; k++)
			r.w[k] = f32_to_half(c, v.d[k], n);
		if (i->mod3) {
			put(c, i->rm, &r, 0);
			return 0;
		}
		return !x86_wr_buf(c, x86_ea(c, i), &r, 8 << l);
	case V2(0x16): case V2(0x36):
		SRC(32);
		get(c, VEX_V(i), &v);
		for (k = 0; k < 8; k++)
			r.d[k] = s.d[v.d[k] & 7];
		goto store;
	case V2(0x18): case V2(0x58):
		SRC(4);
		for (k = 0; k < 8; k++)
			r.d[k] = s.d[0];
		goto store;
	case V2(0x19): case V2(0x59):
		SRC(8);
		for (k = 0; k < 4; k++)
			r.q[k] = s.q[0];
		goto store;
	case V2(0x1a): case V2(0x5a):
		SRC(16);
		r.h[0] = r.h[1] = s.h[0];
		goto store;
	case V2(0x78):
		SRC(1);
		__builtin_memset(&r, s.b[0], 32);
		goto store;
	case V2(0x79):
		SRC(2);
		for (k = 0; k < 16; k++)
			r.w[k] = s.w[0];
		goto store;
	case V2(0x20) ... V2(0x25): case V2(0x30) ... V2(0x35): {
		static const u8 part[6] = { 8, 4, 2, 8, 4, 8 };	/* bytes for one half */

		n = part[op & 7];
		SRC(n << l);
		if (l) {
			union vr h = { .q = { 0, 0 } };

			__builtin_memcpy(&h, s.b + n, n);
			s.h[1] = h;
		}
		for (k = 0; k <= l; k++)
			if (legacy(c, &t, &s.h[k], &s.h[k], &r.h[k]))
				return 1;
		put(c, reg, &r, l);
		return 0;
	}
	case V2(0x45): case V2(0x46): case V2(0x47):
		SRC(16 << l);
		get(c, VEX_V(i), &v);
		if (i->rex & 8)
			for (k = 0; k < 4; k++)
				r.q[k] = s.q[k] > 63 ? 0 : op == V2(0x45) ? v.q[k] >> s.q[k] : v.q[k] << s.q[k];
		else
			for (k = 0; k < 8; k++)
				r.d[k] = op == V2(0x46) ? (u32)(v.sd[k] >> (s.d[k] > 31 ? 31 : s.d[k])) :
					 s.d[k] > 31 ? 0 : op == V2(0x45) ? v.d[k] >> s.d[k] : v.d[k] << s.d[k];
		goto store;

	case V3(0x00): case V3(0x01):
		SRC(32);
		for (k = 0; k < 4; k++)
			r.q[k] = s.q[imm >> 2 * k & 3];
		goto store;
	case V3(0x02):
		SRC(16 << l);
		get(c, VEX_V(i), &v);
		for (k = 0; k < 8; k++)
			r.d[k] = imm >> k & 1 ? s.d[k] : v.d[k];
		goto store;
	case V3(0x04):
		SRC(16 << l);
		for (k = 0; k < 8; k++)
			r.d[k] = s.d[(k & 4) + (imm >> 2 * (k & 3) & 3)];
		goto store;
	case V3(0x05):
		SRC(16 << l);
		for (k = 0; k < 4; k++)
			r.q[k] = s.q[(k & 2) + (imm >> k & 1)];
		goto store;
	case V3(0x06): case V3(0x46):
		SRC(32);
		get(c, VEX_V(i), &v);
		for (k = 0; k < 2; k++, imm >>= 4) {
			if (imm & 8)
				r.q[2 * k] = r.q[2 * k + 1] = 0;
			else
				r.h[k] = imm & 2 ? s.h[imm & 1] : v.h[imm & 1];
		}
		goto store;
	case V3(0x18): case V3(0x38):
		SRC(16);
		get(c, VEX_V(i), &r);
		r.h[imm & 1] = s.h[0];
		goto store;
	case V3(0x19): case V3(0x39):
		get(c, reg, &v);
		if (!i->mod3)
			return !x86_wr_buf(c, x86_ea(c, i), &v.h[imm & 1], 16);
		r.h[0] = v.h[imm & 1];
		put(c, i->rm, &r, 0);
		return 0;
	case V3(0x4a): case V3(0x4b): case V3(0x4c): {
		union yr m;

		n = op == V3(0x4a) ? 4 : op == V3(0x4b) ? 8 : 1;
		SRC(16 << l);
		get(c, VEX_V(i), &v);
		get(c, imm >> 4 & (i->pfx & P_M32 ? 7 : 15), &m);
		for (k = 0; k < 32; k++)
			r.b[k] = m.sb[k | (n - 1)] < 0 ? s.b[k] : v.b[k];
		goto store;
	}
	}
	/* the regular ones: d = v op s in each half */
	if ((op >= V1(0x51) && op <= V1(0x5f) && pp > 1 && op != V1(0x5b)) || op == V1(0x10) || op == V1(0x2a) || op == V3(0x0a) || op == V3(0x0b))
		l = 0;				/* scalars do not care about L */
	if (!l) {
		*XMM(16) = *XMM(VEX_V(i));
		t.reg = 16;
		if (x86_exec_sse(c, &t))
			return 1;
		r.h[0] = *XMM(16);
		put(c, reg, &r, 0);
		return 0;
	}
	SRC(32);
	get(c, VEX_V(i), &v);
	if (legacy(c, &t, &v.h[0], &s.h[0], &r.h[0]))
		return 1;
	/* immediates that have bits for each half */
	if (op == V3(0x0c))
		t.imm = imm >> 4;
	else if (op == V3(0x0d) || (op == V1(0xc6) && pp == 1))
		t.imm = imm >> 2;
	else if (op == V3(0x42))
		t.imm = imm >> 3;
	if (legacy(c, &t, &v.h[1], &s.h[1], &r.h[1]))
		return 1;
store:
	put(c, reg, &r, l);
	return 0;
}
