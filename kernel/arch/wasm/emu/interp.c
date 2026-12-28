// SPDX-License-Identifier: GPL-2.0
/*
 * x86_64 interpreter: the integer instruction set and the dispatcher.
 *
 * Instructions either complete or leave the architectural state untouched
 * and set c->exc, so faults are precise.
 */
#include "insn.h"

unsigned long x86_code_pages;
#ifndef JIT_THRESHOLD		/* translating an instruction costs as much as interpreting it that often */
#define JIT_THRESHOLD 3000
#endif
struct x86_itarget x86_itargets[8192];
unsigned int x86_jit_enabled = 1, x86_jit_threshold = JIT_THRESHOLD, x86_jit_warm = JIT_THRESHOLD / 10 + 1;

/* ------------------------------------------------------------------ flags */

u32 x86_get_arith_flags(struct x86_cpu *c)
{
	u32 kind = c->cc_op >> 2, lsz = c->cc_op & 3, f = 0;
	u32 sh = (8 << lsz) - 1;
	u64 mask = x86_szmask[lsz], d = c->cc_dst & mask, s = c->cc_src & mask, a;

	if (kind == CC_FLAGS)
		return c->cc_src;
	switch (kind) {
	case CC_ADD:
	case CC_ADC:
		a = (d - s - (kind == CC_ADC)) & mask;
		f = kind == CC_ADC ? d <= s : d < s;
		f |= (a ^ s ^ d) & FL_AF;
		f |= (((a ^ d) & (s ^ d)) >> sh & 1) << 11;
		break;
	case CC_SUB:
	case CC_SBB:
		a = (d + s + (kind == CC_SBB)) & mask;
		f = kind == CC_SBB ? a <= s : a < s;
		f |= (a ^ s ^ d) & FL_AF;
		f |= (((a ^ s) & (a ^ d)) >> sh & 1) << 11;
		break;
	case CC_LOGIC:
		break;
	case CC_INC:
		f = (c->cc_src & 1) | ((d == 1ULL << sh) ? FL_OF : 0) | ((d & 15) == 0 ? FL_AF : 0);
		break;
	case CC_DEC:
		f = (c->cc_src & 1) | ((d == (1ULL << sh) - 1) ? FL_OF : 0) | ((d & 15) == 15 ? FL_AF : 0);
		break;
	case CC_SHL:
		f = (s >> sh & 1) | ((s ^ d) >> sh & 1) << 11;
		break;
	case CC_SAR:
		f = (s & 1) | ((s ^ d) >> sh & 1) << 11;
		break;
	case CC_MUL:
		f = c->cc_src ? FL_CF | FL_OF : 0;
		break;
	}
	if (!d)
		f |= FL_ZF;
	f |= (d >> sh & 1) << 7;
	if (!(__builtin_popcount(d & 0xff) & 1))
		f |= FL_PF;
	return f;
}

static __always_inline void set_cc(struct x86_cpu *c, u32 kind, u32 lsz, u64 dst, u64 src)
{
	c->cc_op = CC(kind, lsz);
	c->cc_dst = dst;
	c->cc_src = src;
}
static __always_inline void set_flags(struct x86_cpu *c, u32 f)
{
	c->cc_op = CC(CC_FLAGS, 0);
	c->cc_src = f;
}
static u32 get_cf(struct x86_cpu *c)
{
	u64 m = x86_szmask[c->cc_op & 3];

	switch (c->cc_op >> 2) {
	case CC_ADD: return (c->cc_dst & m) < (c->cc_src & m);
	case CC_SUB: return ((c->cc_dst + c->cc_src) & m) < (c->cc_src & m);
	case CC_LOGIC: return 0;
	case CC_INC: case CC_DEC: return c->cc_src & 1;
	}
	return x86_get_arith_flags(c) & FL_CF;
}

u32 x86_cond(struct x86_cpu *c, u32 cc)
{
	u32 f, r, kind = c->cc_op >> 2, lsz = c->cc_op & 3;

	if (kind == CC_SUB) {		/* cmp + jcc, by far the most common */
		u32 sh = 64 - (8 << lsz);
		u64 b = c->cc_src << sh, a = (c->cc_dst + c->cc_src) << sh;

		switch (cc >> 1) {
		case 1: return (a < b) ^ (cc & 1);
		case 2: return (a == b) ^ (cc & 1);
		case 3: return (a <= b) ^ (cc & 1);
		case 4: return ((s64)(a - b) < 0) ^ (cc & 1);
		case 6: return ((s64)a < (s64)b) ^ (cc & 1);
		case 7: return ((s64)a <= (s64)b) ^ (cc & 1);
		}
	} else if (kind != CC_FLAGS && (cc >> 1) == 2) {
		return !(c->cc_dst & x86_szmask[lsz]) ^ (cc & 1);
	}
	f = x86_get_arith_flags(c);
	switch (cc >> 1) {
	case 0: r = f >> 11; break;
	case 1: r = f; break;
	case 2: r = f >> 6; break;
	case 3: r = f | f >> 6; break;
	case 4: r = f >> 7; break;
	case 5: r = f >> 2; break;
	case 6: r = f >> 7 ^ f >> 11; break;
	default: r = (f >> 7 ^ f >> 11) | f >> 6; break;
	}
	return (r ^ cc) & 1;
}

/* ----------------------------------------------------------------- memory */

void *x86_mem_slow_ptr(struct x86_cpu *c, u64 va, u32 acc) { return x86_walk(c, va, acc); }

u64 x86_ld_slow(struct x86_cpu *c, u64 va, u32 size)
{
	u64 v = 0;

	if ((va & 4095) + size <= 4096) {
		void *p = x86_walk(c, va, 0);

		if (p)
			__builtin_memcpy(&v, p, size);
		return v;
	}
	x86_rd_buf(c, va, &v, size);
	return v;
}

bool x86_rd_buf(struct x86_cpu *c, u64 va, void *buf, u32 n)
{
	while (n) {
		u32 len = 4096 - (va & 4095);
		void *p = tlb_r_ptr(c, va, 1);

		if (len > n)
			len = n;
		if (!p && !(p = x86_walk(c, va, 0)))
			return false;
		__builtin_memcpy(buf, p, len);
		buf = (u8 *)buf + len;
		va += len;
		n -= len;
	}
	return true;
}

/* Make sure [va, va + size) is writable; size <= 4096. */
bool x86_probe_w(struct x86_cpu *c, u64 va, u32 size)
{
	u64 last = va + size - 1;

	u32 here = 4096 - (va & 4095);

	if (!tlb_w_ptr(c, va, 1) && !x86_walk_w(c, va, size < here ? size : here))
		return false;
	if ((va ^ last) & PG_MASK) {
		last &= PG_MASK;
		if (!tlb_w_ptr(c, last, 1) && !x86_walk_w(c, last, size - here))
			return false;
	}
	return true;
}

bool x86_wr_buf(struct x86_cpu *c, u64 va, const void *buf, u32 n)
{
	if (!x86_probe_w(c, va, n))
		return false;
	while (n) {
		u32 len = 4096 - (va & 4095);
		void *p = tlb_w_ptr(c, va, 1);

		if (len > n)
			len = n;
		/* the two pages of a split access may compete for one TLB slot */
		if (!p && !(p = x86_walk_w(c, va, len)))
			return false;
		__builtin_memcpy(p, buf, len);
		buf = (const u8 *)buf + len;
		va += len;
		n -= len;
	}
	return true;
}

void x86_st_slow(struct x86_cpu *c, u64 va, u64 v, u32 size)
{
	if ((va & 4095) + size <= 4096) {
		void *p = x86_walk_w(c, va, size);

		if (p)
			__builtin_memcpy(p, &v, size);
		return;
	}
	x86_wr_buf(c, va, &v, size);
}

/* -------------------------------------------------------------- registers */

static __always_inline u64 rget(struct x86_cpu *c, u32 r, u32 lsz, u32 rex)
{
	if (lsz == 0) {
		if (!rex && r >= 4 && r < 8)
			return (c->r[r - 4] >> 8) & 0xff;
		return c->r[r] & 0xff;
	}
	return c->r[r] & x86_szmask[lsz];
}

static __always_inline void rset(struct x86_cpu *c, u32 r, u32 lsz, u32 rex, u64 v)
{
	switch (lsz) {
	case 0:
		if (!rex && r >= 4 && r < 8)
			c->r[r - 4] = (c->r[r - 4] & ~0xff00ULL) | (v & 0xff) << 8;
		else
			c->r[r] = (c->r[r] & ~0xffULL) | (v & 0xff);
		break;
	case 1:
		c->r[r] = (c->r[r] & ~0xffffULL) | (v & 0xffff);
		break;
	case 2:
		c->r[r] = (u32)v;
		break;
	default:
		c->r[r] = v;
	}
}

static __always_inline s64 sext(u64 v, u32 lsz)
{
	u32 sh = 64 - (8 << lsz);

	return (s64)(v << sh) >> sh;
}

#define EXC(why) do { c->exc = (why); return 1; } while (0)
#define CHK() do { if (unlikely(c->exc)) return 1; } while (0)

/* add or adc sbb and sub xor cmp */
static __always_inline u64 alu(struct x86_cpu *c, u32 op, u64 a, u64 b, u32 lsz)
{
	u64 m = x86_szmask[lsz], r;
	u32 cf;

	a &= m;
	b &= m;
	switch (op) {
	case 0: r = (a + b) & m; set_cc(c, CC_ADD, lsz, r, b); return r;
	case 1: r = a | b; set_cc(c, CC_LOGIC, lsz, r, 0); return r;
	case 2: cf = get_cf(c); r = (a + b + cf) & m; set_cc(c, cf ? CC_ADC : CC_ADD, lsz, r, b); return r;
	case 3: cf = get_cf(c); r = (a - b - cf) & m; set_cc(c, cf ? CC_SBB : CC_SUB, lsz, r, b); return r;
	case 4: r = a & b; set_cc(c, CC_LOGIC, lsz, r, 0); return r;
	case 5:
	case 7: r = (a - b) & m; set_cc(c, CC_SUB, lsz, r, b); return r;
	default: r = a ^ b; set_cc(c, CC_LOGIC, lsz, r, 0); return r;
	}
}

/* rol ror rcl rcr shl shr sal sar */
static u64 shift(struct x86_cpu *c, u32 op, u64 a, u32 n, u32 lsz)
{
	u32 bits = 8 << lsz, f, cf;
	u64 m = x86_szmask[lsz], r;

	a &= m;
	n &= lsz == 3 ? 63 : 31;
	switch (op) {
	case 0:
	case 1:
		if (!n)
			return a;
		if (op == 1)
			n = bits - (n & (bits - 1));
		n &= bits - 1;
		r = n ? ((a << n) | (a >> (bits - n))) & m : a;
		cf = op ? r >> (bits - 1) & 1 : r & 1;
		f = x86_get_arith_flags(c) & ~(FL_CF | FL_OF);
		f |= cf;
		if (op)
			f |= ((r >> (bits - 1) ^ r >> (bits - 2)) & 1) << 11;
		else
			f |= ((r >> (bits - 1) ^ cf) & 1) << 11;
		set_flags(c, f);
		return r;
	case 2:
	case 3:
		n %= bits + 1;
		if (!n)
			return a;
		f = x86_get_arith_flags(c);
		cf = f & 1;
		r = a;
		if (op == 2) {
			u64 hi = n > 1 ? a >> (bits + 1 - n) : 0;

			r = ((n < 64 ? a << n : 0) | (u64)cf << (n - 1) | hi) & m;
			cf = a >> (bits - n) & 1;
			f = (f & ~(FL_CF | FL_OF)) | cf | ((r >> (bits - 1) ^ cf) & 1) << 11;
		} else {
			u64 lo = n < 64 ? a >> n : 0, hi = n > 1 ? a << (bits + 1 - n) : 0;

			r = (lo | (u64)cf << (bits - n) | hi) & m;
			cf = a >> (n - 1) & 1;
			f = (f & ~(FL_CF | FL_OF)) | cf | ((r >> (bits - 1) ^ r >> (bits - 2)) & 1) << 11;
		}
		set_flags(c, f);
		return r;
	case 4:
	case 6:
		if (!n)
			return a;
		r = (a << n) & m;
		set_cc(c, CC_SHL, lsz, r, (a << (n - 1)) & m);
		return r;
	case 5:
		if (!n)
			return a;
		r = a >> n;
		set_cc(c, CC_SAR, lsz, r, a >> (n - 1));
		return r;
	default:
		if (!n)
			return a;
		r = (sext(a, lsz) >> n) & m;
		set_cc(c, CC_SAR, lsz, r, (sext(a, lsz) >> (n - 1)) & m);
		return r;
	}
}

static __always_inline u64 mul64hi(u64 a, u64 b)
{
	return (unsigned __int128)a * b >> 64;
}
static __always_inline s64 imul64hi(s64 a, s64 b)
{
	return (__int128)a * b >> 64;
}

static u64 imul_trunc(struct x86_cpu *c, u64 a, u64 b, u32 lsz)
{
	s64 x = sext(a, lsz), y = sext(b, lsz);
	u64 r = (u64)x * (u64)y;
	bool ov;

	if (lsz == 3)
		ov = imul64hi(x, y) != ((s64)r >> 63);
	else
		ov = (s64)r != sext(r, lsz);
	r &= x86_szmask[lsz];
	set_cc(c, CC_MUL, lsz, r, ov);
	return r;
}

/* log2 of the size of stack slots, and stack pointer arithmetic */
static __always_inline u32 slot_size(const struct x86_insn *i)
{
	return i->lsz == 1 ? 1 : i->pfx & P_M32 ? 2 : 3;
}
static __always_inline u64 sp_plus(const struct x86_insn *i, u64 sp, s64 n)
{
	return i->pfx & P_M32 ? (u32)(sp + n) : sp + n;
}
static bool push_z(struct x86_cpu *c, const struct x86_insn *i, u64 v, u32 lsz)
{
	u64 sp = sp_plus(i, c->r[RSP], -(1 << lsz));

	st(c, sp, v, lsz);
	if (unlikely(c->exc))
		return false;
	c->r[RSP] = sp;
	return true;
}
static bool push(struct x86_cpu *c, const struct x86_insn *i, u64 v) { return push_z(c, i, v, slot_size(i)); }
/* selectors are stored as 16 bits, whatever the size of the slot */
static bool push_sel(struct x86_cpu *c, const struct x86_insn *i, u32 sel)
{
	u64 sp = sp_plus(i, c->r[RSP], -(1 << slot_size(i)));

	st16(c, sp, sel);
	if (unlikely(c->exc))
		return false;
	c->r[RSP] = sp;
	return true;
}
/* a near code address as it goes to memory, and back */
static __always_inline u64 code_addr(const struct x86_insn *i, u64 a) { return i->pfx & P_M32 ? X86_M32 | (u32)a : a; }

/* ------------------------------------------------------------- segments */

static u32 cs_of(struct x86_cpu *c) { return x86_is32(c->rip) ? X86_CS32 : X86_CS64; }

/* Only flat segments exist, and the few of set_thread_area(). */
static bool load_sel(struct x86_cpu *c, u32 n, u32 sel)
{
	u32 e = (sel >> 3) - X86_TLS_MIN;
	u64 base = 0;

	sel &= 0xffff;
	if (sel > 3) {
		if (sel >> 3 >= X86_TLS_MIN && e < 3 && !(sel & 4) && c->tls_used >> e & 1) {
			base = c->tls_base[e];
		} else if ((sel | 3) != X86_DS && ((sel | 3) != X86_CS32 && (sel | 3) != X86_CS64 || n == SEG_SS)) {
			c->gp_err = sel & ~3;
			return false;
		}
	} else if (n == SEG_SS && x86_is32(c->rip)) {
		c->gp_err = 0;
		return false;
	}
	c->sel[n] = sel;
	if (n == SEG_FS)
		c->fs_base = base;
	else if (n == SEG_GS)
		c->gs_base = base;
	return true;
}
/* Transfer to another code segment, and so maybe to the other mode. */
static bool far_jump(struct x86_cpu *c, u32 sel, u64 ip)
{
	int k;

	switch (sel | 3) {
	case X86_CS64:
		c->rip = ip;
		return true;
	case X86_CS32:
		c->rip = X86_M32 | (u32)ip;
		for (k = 0; k < 8; k++)
			c->r[k] = (u32)c->r[k];
		return true;
	}
	c->gp_err = sel & 0xfffc;
	return false;
}
static bool far_return(struct x86_cpu *c, u32 sel, u64 ip)	/* not to more privilege */
{
	return far_jump(c, (sel & 3) == 3 ? sel : 0, ip);
}

/* div/idiv; returns false on #DE */
static bool do_div(struct x86_cpu *c, u64 d, u32 lsz, bool sgn, u32 rex)
{
	if (lsz == 3) {
		unsigned __int128 n = (unsigned __int128)c->r[RDX] << 64 | c->r[RAX];

		if (!d)
			return false;
		if (!sgn) {
			if (c->r[RDX] >= d)
				return false;
			if (!c->r[RDX]) {
				u64 a = c->r[RAX];

				c->r[RAX] = a / d;
				c->r[RDX] = a % d;
				return true;
			}
			c->r[RAX] = n / d;
			c->r[RDX] = n % d;
		} else {
			bool nn = (s64)c->r[RDX] < 0, nd = (s64)d < 0;
			unsigned __int128 un = nn ? -n : n, q;
			u64 ud = nd ? -d : d, r;

			if ((u64)(un >> 64) >= ud)
				return false;
			if (!(un >> 64)) {
				q = (u64)un / ud;
				r = (u64)un % ud;
			} else {
				q = un / ud;
				r = un % ud;
			}
			if (nn != nd ? q > 1ULL << 63 : q >= 1ULL << 63)
				return false;
			c->r[RAX] = nn != nd ? -(u64)q : (u64)q;
			c->r[RDX] = nn ? -r : r;
		}
		return true;
	}
	if (lsz == 2) {
		u64 n = (u64)(u32)c->r[RDX] << 32 | (u32)c->r[RAX];

		if (!sgn) {
			u64 q;

			if (!(u32)d)
				return false;
			q = n / (u32)d;
			if (q >> 32)
				return false;
			c->r[RDX] = (u32)(n % (u32)d);
			c->r[RAX] = q;
		} else {
			s64 q, sd = (s32)d, sn = n;

			if (!sd || (sn == (s64)(1ULL << 63) && sd == -1))
				return false;
			q = sn / sd;
			if (q != (s32)q)
				return false;
			c->r[RDX] = (u32)(sn % sd);
			c->r[RAX] = (u32)q;
		}
		return true;
	}
	{
		u32 b = 8 << lsz;
		u32 n = lsz ? (u32)(u16)c->r[RDX] << 16 | (u16)c->r[RAX] : (u16)c->r[RAX];
		s32 q, r;

		if (!(d & x86_szmask[lsz]))
			return false;
		if (!sgn) {
			u32 ud = d & x86_szmask[lsz];

			if ((n / ud) >> b)
				return false;
			q = n / ud;
			r = n % ud;
		} else {
			s32 sd = sext(d, lsz), sn = lsz ? (s32)n : (s16)n;

			if (sn == (s32)0x80000000 && sd == -1)
				return false;
			q = sn / sd;
			r = sn % sd;
			if (q != sext(q, lsz))
				return false;
		}
		if (lsz) {
			rset(c, RAX, 1, 1, q);
			rset(c, RDX, 1, 1, r);
		} else {
			rset(c, RAX, 1, 1, (q & 0xff) | (r & 0xff) << 8);
		}
	}
	return true;
}

/* --------------------------------------------------------- string ops */

static int string_op(struct x86_cpu *c, const struct x86_insn *i, u32 op, u32 lsz)
{
	u32 rep = i->pfx & (P_F3 | P_F2);
	u64 amask = i->pfx & P_A32 ? 0xffffffffULL : i->pfx & P_A16 ? 0xffffULL : ~0ULL;
	s64 step = c->eflags & FL_DF ? -(s64)(1 << lsz) : 1 << lsz;
	u64 segb = i->seg == 1 ? c->fs_base : i->seg == 2 ? c->gs_base : 0;
	u64 cnt = rep ? c->r[RCX] & amask : 1;
	int spins = 0;

#define SETR(R, v) (c->r[R] = amask == ~0ULL ? (v) : amask == 0xffffULL ? (c->r[R] & ~0xffffULL) | (u16)(v) : (u32)(v))
	while (cnt) {
		u64 si = (c->r[RSI] & amask) + segb, di = c->r[RDI] & amask, a, b;

		if (i->pfx & P_M32)
			si = (u32)si;
		/* whole pages at a time where that is equivalent */
		if (rep && step > 0 && cnt > 4 && amask != 0xffffULL && (op == 0xa4 || op == 0xaa)) {
			u32 n = 4096 - (di & 4095);
			void *d, *s = NULL;

			if (op == 0xa4 && n > 4096 - (si & 4095))
				n = 4096 - (si & 4095);
			if ((u64)n > cnt << lsz)
				n = cnt << lsz;
			n &= ~((1u << lsz) - 1);
			if (n) {
				if (op == 0xa4) {
					s = tlb_r_ptr(c, si, 1);
					if (!s && !(s = x86_walk(c, si, 0)))
						return 1;
				}
				d = tlb_w_ptr(c, di, 1);
				if (!d && !(d = x86_walk_w(c, di, n)))
					return 1;
				if (op == 0xa4) {
					/* overlapping forward copy replicates */
					if ((u64)d - (u64)s < n) {
						u32 k, dist = (u64)d - (u64)s;

						if (dist < 1u << lsz) {
							goto single;
						}
						for (k = 0; k < n; k += 1 << lsz)
							__builtin_memmove((u8 *)d + k, (u8 *)s + k, 1 << lsz);
					} else {
						__builtin_memmove(d, s, n);
					}
					SETR(RSI, c->r[RSI] + n);
				} else if (lsz == 0) {
					__builtin_memset(d, (u8)c->r[RAX], n);
				} else {
					u32 k;
					u64 v = c->r[RAX];

					for (k = 0; k < n; k += 1 << lsz)
						__builtin_memcpy((u8 *)d + k, &v, 1 << lsz);
				}
				SETR(RDI, c->r[RDI] + n);
				cnt -= n >> lsz;
				SETR(RCX, cnt);
				c->budget -= n >> 5;
				if (c->budget < 0 && cnt)
					goto interrupted;
				continue;
			}
		}
single:
		switch (op) {
		case 0xa4:
			a = ld(c, si, lsz);
			CHK();
			st(c, di, a, lsz);
			CHK();
			SETR(RSI, c->r[RSI] + step);
			SETR(RDI, c->r[RDI] + step);
			break;
		case 0xa6:
			a = ld(c, si, lsz);
			CHK();
			b = ld(c, di, lsz);
			CHK();
			alu(c, 7, a, b, lsz);
			SETR(RSI, c->r[RSI] + step);
			SETR(RDI, c->r[RDI] + step);
			break;
		case 0xaa:
			st(c, di, c->r[RAX], lsz);
			CHK();
			SETR(RDI, c->r[RDI] + step);
			break;
		case 0xac:
			a = ld(c, si, lsz);
			CHK();
			rset(c, RAX, lsz, 1, a);
			SETR(RSI, c->r[RSI] + step);
			break;
		case 0xae:
			b = ld(c, di, lsz);
			CHK();
			alu(c, 7, c->r[RAX], b, lsz);
			SETR(RDI, c->r[RDI] + step);
			break;
		}
		if (!rep)
			break;
		cnt--;
		SETR(RCX, cnt);
		if (op == 0xa6 || op == 0xae) {
			bool eq = c->cc_dst == 0;

			if (eq != !!(rep & P_F3))
				break;
		}
		if (++spins >= 256) {
			spins = 0;
			c->budget -= 256;
			if (c->budget < 0 && cnt)
				goto interrupted;
		}
	}
	c->rip += i->len;
	return 0;
interrupted:			/* registers are consistent: resume later */
	EXC(EXIT_BUDGET);
}

/* ---------------------------------------------------------------- cpuid */

static const char brand[48] = "Vesper Virtual CPU (x86-64 on WebAssembly)";

/* fpu de tsc msr cx8 sep pge cmov clfsh mmx fxsr sse sse2 */
#define CPUID_1_EDX (1 | 1 << 2 | 1 << 4 | 1 << 5 | 1 << 8 | 1 << 11 | 1 << 13 | 1 << 15 | 1 << 19 | 1 << 23 | 1 << 24 | 1 << 25 | 1 << 26)

/*
 * AVX works for everyone, but a program is only told of it on demand.  What
 * decides by CPUID has code for SSE as well; whether its code for AVX is any
 * faster here depends: SHA-512 of OpenSSL is, three times, SHA-256 is not.
 */
#ifndef __KERNEL__
bool x86_v3(void) { return true; }
#endif

static void cpuid(struct x86_cpu *c)
{
	bool v3 = x86_v3();
	u32 leaf = c->r[RAX], sub = c->r[RCX], a = 0, b = 0, cx = 0, d = 0;

	switch (leaf) {
	case 0:
		a = 0x0d; b = 0x756e6547; d = 0x49656e69; cx = 0x6c65746e;
		break;
	case 1:
		a = 0x000306a9;
		b = 1 << 16 | 8 << 8;
		/* sse3 pclmul ssse3 cx16 sse4.1 sse4.2 movbe popcnt rdrand */
		cx = 1 | 1 << 1 | 1 << 9 | 1 << 13 | 1 << 19 | 1 << 20 | 1 << 22 | 1 << 23 | 1u << 30 | 1u << 31;
		d = CPUID_1_EDX;
		if (v3)				/* fma xsave osxsave avx f16c */
			cx |= 1 << 12 | 1 << 26 | 1 << 27 | 1 << 28 | 1 << 29;
		break;
	case 4:			/* cache geometry; libc sizes its copies by it */
		switch (sub) {
		case 0: a = 0x04000121; b = 0x01c0003f; cx = 63; break;
		case 1: a = 0x04000122; b = 0x01c0003f; cx = 63; break;
		case 2: a = 0x04000143; b = 0x01c0003f; cx = 511; break;
		case 3: a = 0x04000163; b = 0x03c0003f; cx = 8191; break;
		}
		break;
	case 7:
		if (sub == 0)
			b = 1 | 1 << 9 | 1 << 18 | (v3 ? 1 << 3 | 1 << 5 | 1 << 8 : 0), d = 1 << 4;	/* fsgsbase erms rdseed (bmi1 avx2 bmi2) fsrm */
		break;
	case 0xd:		/* the XSAVE image */
		if (v3 && sub == 0)
			a = X86_XFEATURES, b = cx = X86_XSAVE_SIZE;
		if (v3 && sub == 2)
			a = 256, b = 576;
		break;
	case 0x80000000:
		a = 0x80000008;
		break;
	case 0x80000001:
		cx = 1 | 1 << 5;				/* lahf lzcnt */
		d = 1 << 11 | 1 << 20 | 1 << 27 | 1 << 29;	/* syscall nx rdtscp lm */
		break;
	case 0x80000002 ... 0x80000004: {
		const char *p = brand + (leaf - 0x80000002) * 16;

		__builtin_memcpy(&a, p, 4);
		__builtin_memcpy(&b, p + 4, 4);
		__builtin_memcpy(&cx, p + 8, 4);
		__builtin_memcpy(&d, p + 12, 4);
		break;
	}
	case 0x80000006:
		cx = 0x02006040;
		break;
	case 0x80000007:
		d = 1 << 8;
		break;
	case 0x80000008:
		a = 0x3028;
		break;
	}
	c->r[RAX] = a;
	c->r[RBX] = b;
	c->r[RCX] = cx;
	c->r[RDX] = d;
}

/* --------------------------------------------------------- main switch */

#define LSZB(op) ((op) & 1 ? i->lsz : 0)

/* read the r/m operand */
#define RM(v, lsz) do {							\
	if (i->mod3)							\
		(v) = rget(c, i->rm, lsz, i->rex);			\
	else {								\
		ea = x86_ea(c, i);					\
		(v) = ld(c, ea, lsz);					\
		CHK();							\
	}								\
} while (0)
/* same, for operands that will be written: write access is checked first */
#define RMW(v, lsz) do {						\
	if (i->mod3)							\
		(v) = rget(c, i->rm, lsz, i->rex);			\
	else {								\
		ea = x86_ea(c, i);					\
		if (!tlb_w_ptr(c, ea, 1 << (lsz)) && !x86_probe_w(c, ea, 1 << (lsz))) \
			return 1;					\
		(v) = ld(c, ea, lsz);					\
		CHK();							\
	}								\
} while (0)
/* write back; cannot fault after RMW() */
#define WB(v, lsz) do {							\
	if (i->mod3)							\
		rset(c, i->rm, lsz, i->rex, v);				\
	else								\
		st(c, ea, v, lsz);					\
} while (0)

int x86_exec(struct x86_cpu *c, const struct x86_insn *i)
{
	u32 op = i->op, lsz, n;
	u64 ea = 0, a, b, r;

	switch (op) {
	case 0x00 ... 0x3f:
		lsz = LSZB(op);
		n = op >> 3 & 7;
		switch (op & 7) {
		case 0:
		case 1:
			b = rget(c, i->reg, lsz, i->rex);
			if (n == 7) {
				RM(a, lsz);
				alu(c, 7, a, b, lsz);
				break;
			}
			RMW(a, lsz);
			r = alu(c, n, a, b, lsz);
			WB(r, lsz);
			break;
		case 2:
		case 3:
			RM(b, lsz);
			a = rget(c, i->reg, lsz, i->rex);
			r = alu(c, n, a, b, lsz);
			if (n != 7)
				rset(c, i->reg, lsz, i->rex, r);
			break;
		default:
			r = alu(c, n, c->r[RAX], i->imm, lsz);
			if (n != 7)
				rset(c, RAX, lsz, 1, r);
			break;
		}
		break;
	case 0x50 ... 0x57:
		if (!push(c, i, c->r[i->rm]))
			return 1;
		break;
	case 0x58 ... 0x5f:
		lsz = slot_size(i);
		a = ld(c, c->r[RSP], lsz);
		CHK();
		c->r[RSP] = sp_plus(i, c->r[RSP], 1 << lsz);
		rset(c, i->rm, lsz, 1, a);
		break;
	case 0x63:
		RM(a, i->lsz == 1 ? 1 : 2);
		rset(c, i->reg, i->lsz, 1, i->lsz == 1 ? a : (u64)(s64)(s32)a);
		break;
	case 0x68:
	case 0x6a:
		if (!push(c, i, i->imm))
			return 1;
		break;
	case 0x69:
	case 0x6b:
		RM(a, i->lsz);
		rset(c, i->reg, i->lsz, 1, imul_trunc(c, a, i->imm, i->lsz));
		break;
	case 0x6c ... 0x6f:
		EXC(EXIT_GP);
	case 0x70 ... 0x7f:
	case M1(0x80) ... M1(0x8f):
		if (x86_cond(c, op & 15))
			c->rip += i->imm;
		break;
	case 0x80:
	case 0x81:
	case 0x83:
		lsz = LSZB(op);
		n = i->modrm >> 3 & 7;
		if (n == 7) {
			RM(a, lsz);
			alu(c, 7, a, i->imm, lsz);
			break;
		}
		RMW(a, lsz);
		r = alu(c, n, a, i->imm, lsz);
		WB(r, lsz);
		break;
	case 0x84:
	case 0x85:
		lsz = LSZB(op);
		RM(a, lsz);
		set_cc(c, CC_LOGIC, lsz, a & rget(c, i->reg, lsz, i->rex), 0);
		break;
	case 0x86:
	case 0x87:
		lsz = LSZB(op);
		RMW(a, lsz);
		b = rget(c, i->reg, lsz, i->rex);
		WB(b, lsz);
		rset(c, i->reg, lsz, i->rex, a);
		break;
	case 0x88:
	case 0x89:
		lsz = LSZB(op);
		a = rget(c, i->reg, lsz, i->rex);
		if (i->mod3)
			rset(c, i->rm, lsz, i->rex, a);
		else {
			st(c, x86_ea(c, i), a, lsz);
			CHK();
		}
		break;
	case 0x8a:
	case 0x8b:
		lsz = LSZB(op);
		RM(a, lsz);
		rset(c, i->reg, lsz, i->rex, a);
		break;
	case 0x8c:			/* mov r/m, sreg */
		n = i->modrm >> 3 & 7;
		if (n > SEG_GS)
			EXC(EXIT_UD);
		a = n == SEG_CS ? cs_of(c) : c->sel[n];
		if (i->mod3)
			rset(c, i->rm, i->lsz, 1, a);
		else {
			st16(c, x86_ea(c, i), a);
			CHK();
		}
		break;
	case 0x8d:
		if (i->mod3)
			EXC(EXIT_UD);
		a = i->disp;
		if (i->base >= 0)
			a += c->r[i->base];
		else if (i->base == BASE_RIPN)
			a += c->rip - i->pad;
		else if (i->base == BASE_RIP)
			a += c->rip + i->len;
		if (i->index >= 0)
			a += c->r[i->index] << i->scale;
		if (i->pfx & (P_A32 | P_A16))
			a = i->pfx & P_A16 ? (u16)a : (u32)a;
		rset(c, i->reg, i->lsz, 1, a);
		break;
	case 0x8e:			/* mov sreg, r/m */
		n = i->modrm >> 3 & 7;
		if (n == SEG_CS || n > SEG_GS)
			EXC(EXIT_UD);
		RM(a, 1);
		if (!load_sel(c, n, a))
			EXC(EXIT_GP);
		break;
	case 0x8f:
		if (i->modrm >> 3 & 7)
			EXC(EXIT_UD);
		lsz = slot_size(i);
		a = ld(c, c->r[RSP], lsz);
		CHK();
		r = c->r[RSP];
		c->r[RSP] = sp_plus(i, r, 1 << lsz);	/* the address uses the new rsp */
		if (i->mod3)
			rset(c, i->rm, lsz, 1, a);
		else {
			st(c, x86_ea(c, i), a, lsz);
			if (unlikely(c->exc)) {
				c->r[RSP] = r;
				return 1;
			}
		}
		break;
	case 0x90 ... 0x97:
		if (i->rm == 0)
			break;		/* nop, pause */
		a = rget(c, RAX, i->lsz, 1);
		b = rget(c, i->rm, i->lsz, 1);
		rset(c, RAX, i->lsz, 1, b);
		rset(c, i->rm, i->lsz, 1, a);
		break;
	case 0x98:
		rset(c, RAX, i->lsz, 1, sext(c->r[RAX], i->lsz - 1));
		break;
	case 0x99:
		rset(c, RDX, i->lsz, 1, sext(c->r[RAX], i->lsz) >> 63);
		break;
	case 0x9b:
		break;
	case 0x9c:
		if (!push(c, i, x86_get_eflags(c) & ~(u64)FL_RF))
			return 1;
		break;
	case 0x9d:
		lsz = slot_size(i);
		a = ld(c, c->r[RSP], lsz);
		CHK();
		c->r[RSP] = sp_plus(i, c->r[RSP], 1 << lsz);
		if (lsz == 1)
			a = (a & 0xffff) | (x86_get_eflags(c) & ~0xffffULL);
		x86_set_eflags(c, a);
		break;
	case 0x9e: {
		u32 keep = x86_get_arith_flags(c) & FL_OF;

		set_flags(c, keep | (c->r[RAX] >> 8 & (FL_ARITH & ~FL_OF)));
		break;
	}
	case 0x9f:
		a = (x86_get_arith_flags(c) & 0xff) | 2;
		c->r[RAX] = (c->r[RAX] & ~0xff00ULL) | a << 8;
		break;
	case 0xa0:
	case 0xa1:
		lsz = LSZB(op);
		ea = i->imm + (i->seg == 1 ? c->fs_base : i->seg == 2 ? c->gs_base : 0);
		if (i->pfx & P_M32)
			ea = (u32)ea;
		a = ld(c, ea, lsz);
		CHK();
		rset(c, RAX, lsz, 1, a);
		break;
	case 0xa2:
	case 0xa3:
		lsz = LSZB(op);
		ea = i->imm + (i->seg == 1 ? c->fs_base : i->seg == 2 ? c->gs_base : 0);
		if (i->pfx & P_M32)
			ea = (u32)ea;
		st(c, ea, c->r[RAX], lsz);
		CHK();
		break;
	case 0xa4 ... 0xa7:
	case 0xaa ... 0xaf:
		return string_op(c, i, op & ~1, LSZB(op));
	case 0xa8:
	case 0xa9:
		lsz = LSZB(op);
		set_cc(c, CC_LOGIC, lsz, c->r[RAX] & i->imm & x86_szmask[lsz], 0);
		break;
	case 0xb0 ... 0xb7:
		rset(c, i->rm, 0, i->rex, i->imm);
		break;
	case 0xb8 ... 0xbf:
		rset(c, i->rm, i->lsz, 1, i->imm);
		break;
	case 0xc0:
	case 0xc1:
	case 0xd0 ... 0xd3:
		lsz = LSZB(op);
		n = op < 0xd0 ? i->imm : op < 0xd2 ? 1 : c->r[RCX];
		RMW(a, lsz);
		r = shift(c, i->modrm >> 3 & 7, a, n & 0xff, lsz);
		WB(r, lsz);
		break;
	case 0xc2:
	case 0xc3:
		lsz = i->pfx & P_M32 ? slot_size(i) : 3;
		a = ld(c, c->r[RSP], lsz);
		CHK();
		c->r[RSP] = sp_plus(i, c->r[RSP], (1 << lsz) + (op == 0xc2 ? i->imm : 0));
		c->rip = code_addr(i, a);
		return 0;
	case 0xca:			/* far return */
	case 0xcb: {
		u64 sp = c->r[RSP];

		lsz = i->lsz;
		a = ld(c, sp, lsz);
		CHK();
		b = ld16(c, sp_plus(i, sp, 1 << lsz));
		CHK();
		if (!far_return(c, b, a))
			EXC(EXIT_GP);
		c->r[RSP] = sp_plus(i, sp, (2 << lsz) + (op == 0xca ? i->imm : 0));
		return 0;
	}
	case 0xc6:
	case 0xc7:
		if (i->modrm >> 3 & 7)
			EXC(EXIT_UD);
		lsz = LSZB(op);
		if (i->mod3)
			rset(c, i->rm, lsz, i->rex, i->imm);
		else {
			st(c, x86_ea(c, i), i->imm, lsz);
			CHK();
		}
		break;
	case 0xc8: {
		u32 level = i->imm >> 16;
		s32 z;
		u64 sp, fp, bp = c->r[RBP];

		lsz = i->pfx & P_M32 ? slot_size(i) : 3;
		z = 1 << lsz;
		sp = fp = sp_plus(i, c->r[RSP], -z);
		st(c, sp, bp, lsz);
		CHK();
		if (level) {
			while (--level) {
				bp = sp_plus(i, bp, -z);
				a = ld(c, bp, lsz);
				CHK();
				sp = sp_plus(i, sp, -z);
				st(c, sp, a, lsz);
				CHK();
			}
			sp = sp_plus(i, sp, -z);
			st(c, sp, fp, lsz);
			CHK();
		}
		sp = sp_plus(i, sp, -(s64)(i->imm & 0xffff));
		if (!x86_probe_w(c, sp, 1))
			return 1;
		rset(c, RBP, lsz, 1, fp);
		c->r[RSP] = sp;
		break;
	}
	case 0xc9:
		lsz = i->pfx & P_M32 ? slot_size(i) : 3;
		a = ld(c, c->r[RBP], lsz);
		CHK();
		c->r[RSP] = sp_plus(i, c->r[RBP], 1 << lsz);
		rset(c, RBP, lsz, 1, a);
		break;
	case 0xcc:
		c->rip += i->len;	/* a trap: reported after the instruction */
		EXC(EXIT_BP);
	case 0xcd:
		if ((u8)i->imm == 3) {
			c->rip += i->len;
			EXC(EXIT_BP);
		}
		c->gp_err = (u8)i->imm << 3 | 2;
		EXC((u8)i->imm == 0x80 ? EXIT_INT80 : EXIT_GP);
	case 0xcf: {			/* iret to the same privilege level */
		u64 sp = c->r[RSP], fl, ss = 0;
		u32 cs;

		c->gp_err = 0;
		if (c->eflags & FL_NT)
			EXC(EXIT_GP);
		lsz = i->lsz;
		a = ld(c, sp, lsz);
		CHK();
		cs = ld16(c, sp_plus(i, sp, 1 << lsz));
		CHK();
		fl = ld(c, sp_plus(i, sp, 2 << lsz), lsz);
		CHK();
		b = sp_plus(i, sp, 3 << lsz);
		if (!(i->pfx & P_M32)) {	/* 64-bit code always gets a stack */
			ss = ld16(c, sp + (4 << lsz));
			CHK();
			b = ld(c, sp + (3 << lsz), lsz);
			CHK();
		}
		if (!far_return(c, cs, a))
			EXC(EXIT_GP);
		if (lsz == 1)
			fl = (fl & 0xffff) | (x86_get_eflags(c) & ~0xffffULL);
		x86_set_eflags(c, fl);
		c->r[RSP] = x86_is32(c->rip) ? (u32)b : b;
		if (!(i->pfx & P_M32))
			c->sel[SEG_SS] = ss;
		return 0;
	}
	case 0xd7:
		a = c->r[RBX] + (c->r[RAX] & 0xff);
		if (i->pfx & (P_A32 | P_A16))
			a = i->pfx & P_A16 ? (u16)a : (u32)a;
		a += i->seg == 1 ? c->fs_base : i->seg == 2 ? c->gs_base : 0;
		a = ld8(c, i->pfx & P_M32 ? (u32)a : a);
		CHK();
		rset(c, RAX, 0, 1, a);
		break;
	case 0xd8 ... 0xdf:
		if (x86_exec_x87(c, i))
			return 1;
		break;
	case 0xe0 ... 0xe2:
		if (i->pfx & P_A32)
			a = c->r[RCX] = (u32)(c->r[RCX] - 1);
		else if (i->pfx & P_A16) {
			a = (u16)(c->r[RCX] - 1);
			rset(c, RCX, 1, 1, a);
		} else
			a = --c->r[RCX];
		if (a && (op == 0xe2 || x86_cond(c, op == 0xe1 ? 4 : 5)))
			c->rip += i->imm;
		break;
	case 0xe3:
		if (!(i->pfx & P_A32 ? (u32)c->r[RCX] : i->pfx & P_A16 ? (u16)c->r[RCX] : c->r[RCX]))
			c->rip += i->imm;
		break;
	case 0xe8:
		if (!push_z(c, i, c->rip + i->len, i->pfx & P_M32 ? 2 : 3))
			return 1;
		c->rip += i->imm;
		break;
	case 0xe9:
	case 0xeb:
		c->rip += i->imm;
		break;
	case 0xe4 ... 0xe7:
	case 0xec ... 0xef:
	case 0xf4:
	case 0xfa:
	case 0xfb:
		EXC(EXIT_GP);
	case 0xf1:
		c->rip += i->len;
		EXC(EXIT_DB);
	case 0xf5:
		set_flags(c, x86_get_arith_flags(c) ^ FL_CF);
		break;
	case 0xf6:
	case 0xf7:
		lsz = LSZB(op);
		n = i->modrm >> 3 & 7;
		if (n == 2 || n == 3) {
			RMW(a, lsz);
			if (n == 2)
				r = ~a;
			else {
				r = -a & x86_szmask[lsz];
				set_cc(c, CC_SUB, lsz, r, a);
			}
			WB(r, lsz);
			break;
		}
		RM(a, lsz);
		switch (n) {
		case 0:
		case 1:
			set_cc(c, CC_LOGIC, lsz, a & i->imm & x86_szmask[lsz], 0);
			break;
		case 4:
		case 5:
			if (lsz == 3) {
				b = c->r[RAX];
				c->r[RAX] = r = a * b;
				if (n == 4) {
					c->r[RDX] = mul64hi(a, b);
					b = c->r[RDX] != 0;
				} else {
					c->r[RDX] = imul64hi(a, b);
					b = c->r[RDX] != (u64)((s64)r >> 63);
				}
				set_cc(c, CC_MUL, 3, r, b);
			} else {
				u32 bits = 8 << lsz;

				b = c->r[RAX] & x86_szmask[lsz];
				if (n == 4) {
					r = a * b;
					b = (r >> bits) != 0;
				} else {
					r = sext(a, lsz) * sext(b, lsz);
					b = (s64)r != sext(r, lsz);
				}
				if (lsz == 0)
					rset(c, RAX, 1, 1, r);
				else {
					rset(c, RAX, lsz, 1, r);
					rset(c, RDX, lsz, 1, r >> bits);
				}
				set_cc(c, CC_MUL, lsz, r & x86_szmask[lsz], b);
			}
			break;
		default:
			if (!do_div(c, a, lsz, n == 7, i->rex))
				EXC(EXIT_DE);
			break;
		}
		break;
	case 0xf8:
		set_flags(c, x86_get_arith_flags(c) & ~FL_CF);
		break;
	case 0xf9:
		set_flags(c, x86_get_arith_flags(c) | FL_CF);
		break;
	case 0xfc:
		c->eflags &= ~(u64)FL_DF;
		break;
	case 0xfd:
		c->eflags |= FL_DF;
		break;
	case 0xfe:
	case 0xff:
		lsz = LSZB(op);
		n = i->modrm >> 3 & 7;
		if (n < 2) {
			u32 cf;

			RMW(a, lsz);
			cf = get_cf(c);
			r = (n ? a - 1 : a + 1) & x86_szmask[lsz];
			set_cc(c, n ? CC_DEC : CC_INC, lsz, r, cf);
			WB(r, lsz);
			break;
		}
		if (op == 0xfe)
			EXC(EXIT_UD);
		switch (n) {
		case 2:
			lsz = i->pfx & P_M32 ? 2 : 3;
			RM(a, lsz);
			if (!push_z(c, i, c->rip + i->len, lsz))
				return 1;
			a = code_addr(i, a);
			x86_note_target(c->rip, a);
			c->rip = a;
			return 0;
		case 4:
			RM(a, i->pfx & P_M32 ? 2 : 3);
			a = code_addr(i, a);
			x86_note_target(c->rip, a);
			c->rip = a;
			return 0;
		case 3:				/* far, through memory */
		case 5:
			if (i->mod3)
				EXC(EXIT_UD);
			lsz = i->lsz;
			ea = x86_ea(c, i);
			a = ld(c, ea, lsz);
			CHK();
			b = ld16(c, ea + (1 << lsz));
			CHK();
far:
			if (n == 3) {
				u64 sp = c->r[RSP], ret = x86_rip_va(c->rip) + i->len;
				u32 cs = cs_of(c);

				if ((b | 3) != X86_CS64 && (b | 3) != X86_CS32) {
					c->gp_err = b & 0xfffc;
					EXC(EXIT_GP);
				}
				if ((b | 3) == X86_CS32)	/* the mode it goes to is what counts */
					sp = (u32)sp;
				if (!x86_probe_w(c, sp_plus(i, sp, -(2 << lsz)), 2 << lsz))
					return 1;
				st(c, sp_plus(i, sp, -(1 << lsz)), cs, lsz);
				st(c, sp_plus(i, sp, -(2 << lsz)), ret, lsz);
				CHK();
				c->r[RSP] = sp_plus(i, sp, -(2 << lsz));
			}
			if (!far_jump(c, b, a))
				EXC(EXIT_GP);
			return 0;
		case 6:
			RM(a, slot_size(i));
			if (!push(c, i, a))
				return 1;
			break;
		default:
			EXC(EXIT_UD);
		}
		break;

	/* ------------------------------------------------------- 0F xx */
	case M1(0x01):
		if (i->modrm == 0xf9) {		/* rdtscp */
			a = x86_rdtsc();
			c->r[RAX] = (u32)a;
			c->r[RDX] = a >> 32;
			c->r[RCX] = 0;
			break;
		}
		if (i->modrm == 0xd0 && !(i->pfx & (P_66 | P_F3 | P_F2))) {	/* xgetbv */
			if ((u32)c->r[RCX])
				EXC(EXIT_GP);
			c->r[RAX] = X86_XFEATURES;
			c->r[RDX] = 0;
			break;
		}
		if (i->modrm == 0xd0)
			EXC(EXIT_UD);
		EXC(i->mod3 && i->modrm >= 0xc0 ? EXIT_UD : EXIT_GP);
	case M1(0x05):
		if (i->pfx & P_M32)
			EXC(EXIT_UD);
		c->rip += i->len;
		c->r[RCX] = c->rip;
		c->r[R11] = x86_get_eflags(c);
		EXC(EXIT_SYSCALL);
	case M1(0x0b):
		EXC(EXIT_UD);
	case M1(0x0d):
	case M1(0x18) ... M1(0x1f):
		break;				/* prefetch, endbr64, long nops */
	case M1(0x31):
		a = x86_rdtsc();
		c->r[RAX] = (u32)a;
		c->r[RDX] = a >> 32;
		break;
	case M1(0x40) ... M1(0x4f):
		RM(a, i->lsz);
		if (x86_cond(c, op & 15))
			rset(c, i->reg, i->lsz, 1, a);
		else if (i->lsz == 2)
			c->r[i->reg] = (u32)c->r[i->reg];
		break;
	case M1(0x90) ... M1(0x9f):
		a = x86_cond(c, op & 15);
		if (i->mod3)
			rset(c, i->rm, 0, i->rex, a);
		else {
			st8(c, x86_ea(c, i), a);
			CHK();
		}
		break;
	case M1(0xa0):			/* push and pop of segment registers */
	case M1(0xa8):
		if (!push_sel(c, i, c->sel[op == M1(0xa0) ? SEG_FS : SEG_GS]))
			return 1;
		break;
	case M4(0x06): case M4(0x0e): case M4(0x16): case M4(0x1e):
		n = op >> 3 & 3;
		if (!push_sel(c, i, n == SEG_CS ? cs_of(c) : c->sel[n]))
			return 1;
		break;
	case M1(0xa1): case M1(0xa9):
	case M4(0x07): case M4(0x17): case M4(0x1f):
		n = op == M1(0xa1) ? SEG_FS : op == M1(0xa9) ? SEG_GS : op >> 3 & 3;
		a = ld16(c, c->r[RSP]);
		CHK();
		if (!load_sel(c, n, a))
			EXC(EXIT_GP);
		c->r[RSP] = sp_plus(i, c->r[RSP], 1 << slot_size(i));
		break;

	/* ----------------------------------- what 64-bit code does not have */
	case M4(0x27): case M4(0x2f): {		/* daa, das */
		u32 f = x86_get_arith_flags(c), al = (u8)c->r[RAX], v = al, k = f & FL_AF, cf = f & FL_CF;

		if ((al & 15) > 9 || k) {
			v += op == M4(0x27) ? 6 : -6;
			cf |= op == M4(0x2f) && al < 6;
			k = FL_AF;
		}
		if (al > 0x99 || f & FL_CF) {
			v += op == M4(0x27) ? 0x60 : -0x60;
			cf = FL_CF;
		}
		rset(c, RAX, 0, 1, v);
		set_cc(c, CC_LOGIC, 0, (u8)v, 0);
		set_flags(c, (x86_get_arith_flags(c) & ~(FL_AF | FL_CF)) | k | cf);
		break;
	}
	case M4(0x37): case M4(0x3f): {		/* aaa, aas */
		u32 f = x86_get_arith_flags(c), ax = (u16)c->r[RAX];

		if ((ax & 15) > 9 || f & FL_AF) {
			ax += op == M4(0x37) ? 0x106 : -0x106;
			f |= FL_AF | FL_CF;
		} else {
			f &= ~(FL_AF | FL_CF);
		}
		rset(c, RAX, 1, 1, ax & 0xff0f);
		set_flags(c, f);
		break;
	}
	case M4(0xd4):				/* aam */
		n = (u8)i->imm;
		if (!n)
			EXC(EXIT_DE);
		a = (u8)c->r[RAX];
		rset(c, RAX, 1, 1, (a / n) << 8 | a % n);
		set_cc(c, CC_LOGIC, 0, a % n, 0);
		break;
	case M4(0xd5):				/* aad */
		a = (u8)(c->r[RAX] + (c->r[RAX] >> 8 & 0xff) * (u8)i->imm);
		rset(c, RAX, 1, 1, a);
		set_cc(c, CC_LOGIC, 0, a, 0);
		break;
	case M4(0xd6):				/* salc */
		rset(c, RAX, 0, 1, -(u64)get_cf(c));
		break;
	case M4(0x60): {			/* pusha */
		u64 sp = c->r[RSP];

		lsz = i->lsz;
		if (!x86_probe_w(c, sp_plus(i, sp, -(8 << lsz)), 8 << lsz))
			return 1;
		for (n = 0; n < 8; n++) {
			st(c, sp_plus(i, sp, -(s64)(n + 1 << lsz)), c->r[n], lsz);
			CHK();
		}
		c->r[RSP] = sp_plus(i, sp, -(8 << lsz));
		break;
	}
	case M4(0x61): {			/* popa */
		u64 v[8], sp = c->r[RSP];

		lsz = i->lsz;
		for (n = 0; n < 8; n++) {
			v[n] = ld(c, sp_plus(i, sp, n << lsz), lsz);
			CHK();
		}
		for (n = 0; n < 8; n++)
			if (n != 3)
				rset(c, 7 - n, lsz, 1, v[n]);
		c->r[RSP] = sp_plus(i, sp, 8 << lsz);
		break;
	}
	case M4(0x62): {			/* bound */
		s64 v, lo, hi;

		lsz = i->lsz;
		ea = x86_ea(c, i);
		lo = sext(ld(c, ea, lsz), lsz);
		CHK();
		hi = sext(ld(c, ea + (1 << lsz), lsz), lsz);
		CHK();
		v = sext(c->r[i->reg], lsz);
		if (v < lo || v > hi)
			EXC(EXIT_GP);
		break;
	}
	case M4(0x63):				/* arpl */
		RMW(a, 1);
		b = c->r[i->reg] & 3;
		n = (a & 3) < b;
		if (n)
			WB((a & ~3ULL) | b, 1);
		set_flags(c, (x86_get_arith_flags(c) & ~FL_ZF) | (n ? FL_ZF : 0));
		break;
	case M4(0xc4):				/* les, lds */
	case M4(0xc5):
		lsz = i->lsz;
		ea = x86_ea(c, i);
		a = ld(c, ea, lsz);
		CHK();
		b = ld16(c, ea + (1 << lsz));
		CHK();
		if (!load_sel(c, op == M4(0xc4) ? SEG_ES : SEG_DS, b))
			EXC(EXIT_GP);
		rset(c, i->reg, lsz, 1, a);
		break;
	case M4(0xce):				/* into */
		if (x86_get_arith_flags(c) & FL_OF) {
			c->rip += i->len;
			EXC(EXIT_OF);
		}
		break;
	case M4(0x9a):				/* far call and jump */
	case M4(0xea):
		lsz = i->lsz;
		n = op == M4(0x9a) ? 3 : 5;
		a = (u32)i->imm;
		b = (u64)i->imm >> 32;
		goto far;

	case M1(0xae):
		if (i->mod3 && i->pfx & P_F3 && !(i->pfx & P_M32) && i->modrm < 0xe0) {	/* rdfsbase and friends */
			u64 *base = i->modrm & 8 ? &c->gs_base : &c->fs_base;

			if (i->modrm < 0xd0) {
				rset(c, i->rm, i->lsz, 1, *base);
				break;
			}
			a = rget(c, i->rm, i->lsz, 1);
			if (a >> 47)
				EXC(EXIT_GP);
			*base = a;
			break;
		}
		if (x86_exec_sse(c, i))
			return 1;
		break;
	case M1(0xa2):
		cpuid(c);
		break;
	case M1(0xa3): case M1(0xab): case M1(0xb3): case M1(0xbb): case M1(0xba): {
		u32 bits = 8 << i->lsz;
		s64 off;

		lsz = i->lsz;
		if (op == M1(0xba)) {
			n = i->modrm >> 3 & 7;
			if (n < 4)
				EXC(EXIT_UD);
			n -= 4;
			off = (u8)i->imm & (bits - 1);
		} else {
			n = op >> 3 & 3;
			off = sext(c->r[i->reg], lsz);
		}
		if (i->mod3) {
			a = rget(c, i->rm, lsz, 1);
		} else {
			ea = x86_ea(c, i);
			ea += (off >> (3 + lsz)) << lsz;
			if (i->pfx & (P_A32 | P_A16))	/* segments do not matter: their bases are small */
				ea = i->pfx & P_A16 ? (u16)ea : (u32)ea;
			if (n && !x86_probe_w(c, ea, 1 << lsz))
				return 1;
			a = ld(c, ea, lsz);
			CHK();
		}
		b = 1ULL << (off & (bits - 1));
		set_flags(c, (x86_get_arith_flags(c) & FL_ZF) | !!(a & b));	/* the rest is undefined */
		if (!n)
			break;
		r = n == 1 ? a | b : n == 2 ? a & ~b : a ^ b;
		WB(r, lsz);
		break;
	}
	case M1(0xa4): case M1(0xa5): case M1(0xac): case M1(0xad): {
		u32 bits = 8 << i->lsz;

		lsz = i->lsz;
		n = (op & 1 ? c->r[RCX] : i->imm) & (lsz == 3 ? 63 : 31);
		RMW(a, lsz);
		b = rget(c, i->reg, lsz, 1);
		if (!n) {
			WB(a, lsz);
			break;
		}
		if (op < M1(0xa8)) {
			if (n > bits) {		/* 16-bit only, undefined on hardware */
				a = b;
				n -= bits;
			}
			r = ((a << n) | b >> (bits - n)) & x86_szmask[lsz];
			set_cc(c, CC_SHL, lsz, r, (a << (n - 1)) & x86_szmask[lsz]);
		} else {
			if (n > bits) {
				a = b;
				n -= bits;
			}
			r = ((n < 64 ? a >> n : 0) | b << (bits - n)) & x86_szmask[lsz];
			set_cc(c, CC_SAR, lsz, r, a >> (n - 1));
		}
		WB(r, lsz);
		break;
	}
	case M1(0xaf):
		RM(a, i->lsz);
		b = rget(c, i->reg, i->lsz, 1);
		rset(c, i->reg, i->lsz, 1, imul_trunc(c, b, a, i->lsz));
		break;
	case M1(0xb0):
	case M1(0xb1):
		lsz = LSZB(op);
		RMW(a, lsz);
		b = rget(c, RAX, lsz, 1);
		r = (b - a) & x86_szmask[lsz];
		set_cc(c, CC_SUB, lsz, r, a);
		if (!r) {
			b = rget(c, i->reg, lsz, i->rex);
			WB(b, lsz);
		} else {
			rset(c, RAX, lsz, 1, a);
		}
		break;
	case M1(0xb6):
		RM(a, 0);
		rset(c, i->reg, i->lsz, 1, a);
		break;
	case M1(0xb7):
		RM(a, 1);
		rset(c, i->reg, i->lsz, 1, a);
		break;
	case M1(0xbe):
		RM(a, 0);
		rset(c, i->reg, i->lsz, 1, (s8)a);
		break;
	case M1(0xbf):
		RM(a, 1);
		rset(c, i->reg, i->lsz, 1, (s16)a);
		break;
	case M1(0xb8):
		if (!(i->pfx & P_F3))
			EXC(EXIT_UD);
		RM(a, i->lsz);
		r = __builtin_popcountll(a);
		set_flags(c, a ? 0 : FL_ZF);
		rset(c, i->reg, i->lsz, 1, r);
		break;
	case M1(0xbc):			/* bsf; F3: executes as bsf too (no BMI) */
		RM(a, i->lsz);
		if (i->pfx & P_F3) {
			r = a ? __builtin_ctzll(a) : 8 << i->lsz;
			set_flags(c, (a ? 0 : FL_CF) | (r ? 0 : FL_ZF));
			rset(c, i->reg, i->lsz, 1, r);
			break;
		}
		if (a)
			rset(c, i->reg, i->lsz, 1, __builtin_ctzll(a));
		set_cc(c, CC_LOGIC, i->lsz, a, 0);
		break;
	case M1(0xbd):
		RM(a, i->lsz);
		if (i->pfx & P_F3) {
			r = a ? __builtin_clzll(a) - (64 - (8 << i->lsz)) : 8 << i->lsz;
			set_flags(c, (a ? 0 : FL_CF) | (r ? 0 : FL_ZF));
			rset(c, i->reg, i->lsz, 1, r);
			break;
		}
		if (a)
			rset(c, i->reg, i->lsz, 1, 63 - __builtin_clzll(a));
		set_cc(c, CC_LOGIC, i->lsz, a, 0);
		break;
	case M1(0xc0):
	case M1(0xc1):
		lsz = LSZB(op);
		RMW(a, lsz);
		b = rget(c, i->reg, lsz, i->rex);
		r = alu(c, 0, a, b, lsz);
		if (i->mod3) {
			rset(c, i->reg, lsz, i->rex, a);
			rset(c, i->rm, lsz, i->rex, r);
		} else {
			WB(r, lsz);
			rset(c, i->reg, lsz, i->rex, a);
		}
		break;
	case M1(0xc3):
		if (i->mod3 || i->pfx & (P_66 | P_F3 | P_F2))
			EXC(EXIT_UD);
		st(c, x86_ea(c, i), c->r[i->reg], i->lsz);
		CHK();
		break;
	case M1(0xc7):
		n = i->modrm >> 3 & 7;
		if (n == 1 && !i->mod3) {
			ea = x86_ea(c, i);
			if (i->lsz == 3) {
				u64 lo, hi;
				u32 f;

				if (ea & 15)
					EXC(EXIT_GP);
				if (!x86_probe_w(c, ea, 16))
					return 1;
				lo = ld64(c, ea);
				hi = ld64(c, ea + 8);
				CHK();
				f = x86_get_arith_flags(c) & ~FL_ZF;
				if (lo == c->r[RAX] && hi == c->r[RDX]) {
					st64(c, ea, c->r[RBX]);
					st64(c, ea + 8, c->r[RCX]);
					f |= FL_ZF;
				} else {
					c->r[RAX] = lo;
					c->r[RDX] = hi;
				}
				set_flags(c, f);
			} else {
				u32 f;

				if (!x86_probe_w(c, ea, 8))
					return 1;
				a = ld64(c, ea);
				CHK();
				f = x86_get_arith_flags(c) & ~FL_ZF;
				if (a == ((u64)(u32)c->r[RDX] << 32 | (u32)c->r[RAX])) {
					st64(c, ea, (u64)(u32)c->r[RCX] << 32 | (u32)c->r[RBX]);
					f |= FL_ZF;
				} else {
					c->r[RAX] = (u32)a;
					c->r[RDX] = a >> 32;
				}
				set_flags(c, f);
			}
			break;
		}
		if (i->mod3 && (n == 6 || n == 7)) {	/* rdrand, rdseed */
			rset(c, i->rm, i->lsz, 1, x86_random());
			set_flags(c, FL_CF);
			break;
		}
		EXC(EXIT_UD);
	case M1(0xc8) ... M1(0xcf):
		if (i->lsz == 3)
			c->r[i->rm] = __builtin_bswap64(c->r[i->rm]);
		else if (i->lsz == 2)
			c->r[i->rm] = __builtin_bswap32(c->r[i->rm]);
		else
			rset(c, i->rm, 1, 1, 0);
		break;
	case M1(0x06) ... M1(0x09):
	case M1(0x00):
	case M1(0x20) ... M1(0x23):
	case M1(0x30):
	case M1(0x32) ... M1(0x35):
		EXC(EXIT_GP);
	case M2(0xf0):
	case M2(0xf1):
		if (!(i->pfx & P_F2)) {		/* movbe */
			if (i->mod3)
				EXC(EXIT_UD);
			ea = x86_ea(c, i);
			if (op == M2(0xf0)) {
				a = ld(c, ea, i->lsz);
				CHK();
				a = __builtin_bswap64(a) >> (64 - (8 << i->lsz));
				rset(c, i->reg, i->lsz, 1, a);
			} else {
				a = __builtin_bswap64(c->r[i->reg]) >> (64 - (8 << i->lsz));
				st(c, ea, a, i->lsz);
				CHK();
			}
		} else {			/* crc32c */
			u32 crc = c->r[i->reg], k;

			lsz = op == M2(0xf0) ? 0 : i->lsz;
			RM(a, lsz);
			for (n = 0; n < 1u << lsz; n++, a >>= 8) {
				crc ^= a & 0xff;
				for (k = 0; k < 8; k++)
					crc = crc >> 1 ^ (crc & 1 ? 0x82f63b78 : 0);
			}
			c->r[i->reg] = crc;
		}
		break;
	default:
		if (op >= 0x100 && op < 0x400) {
			if (x86_exec_sse(c, i))
				return 1;
			break;
		}
		if (op >= V1(0)) {
			if (x86_exec_vex(c, i))
				return 1;
			break;
		}
		EXC(EXIT_UD);
	}
	c->rip += i->len;
	return 0;
}

#ifdef JIT_STATS
u64 x86_stats[4096];		/* 0: dispatches, 1: slow ones, 2: interpreted, 3: uncached, 6: flushes for all, 7: code moved, 8: other address space,
				   9: new to it, 10: pages of code found, 11: and thrown away; 1024: helper calls by opcode */
u32 x86_entries[1 << 20];	/* region entries by low bits of rip */
u32 x86_edges[1 << 18], x86_last;	/* transitions between regions, by slot */
u32 x86_interp[1 << 20];	/* interpreted blocks */
u32 x86_slow[1 << 20];		/* slow lookups */
__attribute__((export_name("x86_stats_ptr"), used)) u32 x86_stats_ptr(void);
u32 x86_stats_ptr(void) { x86_stats[1023] = (unsigned long)x86_entries; x86_stats[1020] = (unsigned long)x86_edges; x86_stats[1022] = (unsigned long)x86_interp; x86_stats[1021] = (unsigned long)x86_slow; return (u32)(unsigned long)x86_stats; }
#define STAT(n) (x86_stats[n]++)
#define STAT_AT(a, rip) ((a)[(rip) & 0xfffff]++)
#else
#define STAT(n) ((void)0)
#define STAT_AT(a, rip) ((void)0)
#endif

/* -------------------------------------------------- translation blocks */

static struct x86_codepage lru;	/* list head, most recent first */
unsigned long x86_max_code_pages;	/* a page of code takes some 9 KB */
unsigned long x86_live_bytes;	/* of translated code */
#define MAX_LIVE_BYTES (96u << 20)
#define MAX_TB_INSNS 48

static void lru_unlink(struct x86_codepage *p)
{
	p->lru_next->lru_prev = p->lru_prev;
	p->lru_prev->lru_next = p->lru_next;
}
static void lru_front(struct x86_codepage *p)
{
	p->lru_next = lru.lru_next;
	p->lru_prev = &lru;
	lru.lru_next->lru_prev = p;
	lru.lru_next = p;
}

/*
 * A store can throw away the very code that is executing it, so memory of
 * dead translations stays around until the dispatcher is in charge again.
 */
struct dead { struct dead *next; u32 size; };
static struct dead *graveyard;

void x86_defer_free(void *p, u32 size)
{
	struct dead *d = p;

	d->next = graveyard;
	d->size = size;
	graveyard = d;
}
static noinline void bury(void)
{
	while (graveyard) {
		struct dead *d = graveyard;

		graveyard = d->next;
		x86_free(d, d->size);
	}
}

static struct x86_ctx ctxs[X86_CTXS];
static u32 last_gen, ctx_stamp;

/* The jump cache is indexed by virtual address; start a new generation for this address space. */
static void jc_new_gen(struct x86_cpu *c)
{
	int k;

	if (++last_gen == JC_TB) {		/* all numbers are used up */
		__builtin_memset(c->jc, 0, sizeof(c->jc));
		for (k = 0; k < X86_CTXS; k++)
			ctxs[k].jc_gen = 0;
		last_gen = 1;
	}
	c->jc_gen = last_gen;
}
void x86_jc_flush(struct x86_cpu *c)
{
	int k;
	STAT(6);
	for (k = 0; k < X86_CTXS; k++)
		ctxs[k].jc_gen = 0;
	jc_new_gen(c);
}

static void ctx_forget_code(struct x86_ctx *t)
{
	u64 b;
	int k;

	for (k = 0; k < XPAGES / 64; k++) {
		for (b = t->xsum[k]; b; b &= b - 1)
			t->xpages[k * 64 + __builtin_ctzll(b)] = 0;
		t->xsum[k] = 0;
	}
}
/* Empty the entries of a context from word k on, up to word n; c is NULL if it is not loaded. */
static void ctx_drop_tlb(struct x86_cpu *c, struct x86_ctx *t, int k, int n)
{
	u64 b;

	for (; k < n; k++) {
		for (b = t->used[k]; b; b &= b - 1) {
			u32 i = k * 64 + __builtin_ctzll(b);

			t->tlb[i].tag = TLB_INVALID;
			if (c)
				c->tlb_r[i].tag = TLB_INVALID;
		}
		t->used[k] = 0;
	}
}

/* Load another address space.  *slot is where its owner remembers the context, 0 for none. */
void x86_ctx_switch(struct x86_cpu *c, const void *owner, u8 *slot)
{
	struct x86_ctx *t, *from = c->ctx;
	int k;
	STAT(8);
	_Static_assert(offsetof(struct x86_cpu, tlb_x) + sizeof(c->tlb_x) - offsetof(struct x86_cpu, tlb_r) == sizeof(t->tlb), "TLB layout");
	from->jc_gen = c->jc_gen;
	if (*slot && ctxs[*slot - 1].owner == owner) {
		t = &ctxs[*slot - 1];
	} else {
		struct x86_ctx *old = NULL;

		for (k = 0; k < X86_CTXS; k++)
			if (&ctxs[k] != c->ctx && (!old || !ctxs[k].owner || (old->owner && ctxs[k].stamp < old->stamp)))
				old = &ctxs[k];
		t = old;
	STAT(9);
		t->owner = owner;
		t->jc_gen = 0;
		ctx_drop_tlb(NULL, t, 0, TLB_ALL / 64);
		ctx_forget_code(t);
		*slot = t - ctxs + 1;
	}
	c->ctx = t;
	t->stamp = ++ctx_stamp;
	for (k = 0; k < TLB_ALL / 64; k++) {
		struct x86_tlbe *to = c->tlb_r + k * 64;
		const struct x86_tlbe *tlb = t->tlb + k * 64;
		u64 b = t->used[k], gone = from->used[k] & ~b;

		if (__builtin_popcountll(b | gone) > 24) {
			__builtin_memcpy(to, tlb, 64 * sizeof(*to));
			continue;
		}
		for (; b; b &= b - 1)
			to[__builtin_ctzll(b)] = tlb[__builtin_ctzll(b)];
		for (; gone; gone &= gone - 1)
			to[__builtin_ctzll(gone)].tag = TLB_INVALID;
	}
	if (t->jc_gen)
		c->jc_gen = t->jc_gen;
	else
		jc_new_gen(c);
}
void x86_ctx_forget(struct x86_cpu *c, const void *owner, u8 slot)
{
	struct x86_ctx *t = &ctxs[slot - 1];

	if (!slot || t->owner != owner || t == c->ctx)
		return;
	t->jc_gen = 0;
	ctx_drop_tlb(NULL, t, 0, TLB_ALL / 64);
	ctx_forget_code(t);
}

/*
 * Jump caches, also those of other address spaces, may still know code that
 * was thrown away: a call ends in x86_retired(), blocks are marked.  Now and
 * then all jump caches start afresh and the memory and the slots are free.
 */
#define WARD 12000
static struct { void *p; u32 size, slot; } ward[WARD];
static u32 n_ward, epoch = 1;		/* blocks known in another epoch may be gone */
static struct x86_tb *link_from;	/* has just ended in a jump to somewhere else */
static u32 link_way;
static u64 link_rip, link_to;
static noinline void clear_ward(void)
{
	x86_jc_flush(&x86);
	epoch++;
	link_from = NULL;
	while (n_ward) {
		if (ward[--n_ward].p)
			x86_defer_free(ward[n_ward].p, ward[n_ward].size);
		if (ward[n_ward].slot)
			x86_jit_uninstall(ward[n_ward].slot);
	}
}
void x86_ward(void *p, u32 size, u32 slot)
{
	if (n_ward == WARD)
		clear_ward();
	if (slot)
		x86_jit_retire(slot);
	ward[n_ward].p = p;
	ward[n_ward].size = size;
	ward[n_ward++].slot = slot;
}
void x86_ward_tb(struct x86_tb *t)
{
	t->flags |= TBF_DEAD;
	x86_ward(t, TB_SIZE(t->n, t->n_slow), 0);
}
struct x86_tb *x86_new_tb(u32 n, u32 slow, u32 off)
{
	struct x86_tb *t = x86_alloc(TB_SIZE(n, slow));

	if (!t)
		return NULL;
	__builtin_memset(t, 0, sizeof(*t));
	t->n = n;
	t->n_slow = slow;
	t->off = off;
	return t;
}
void x86_jc_drop(struct x86_cpu *c, u64 rip, u32 fn)
{
	struct x86_jc *j = &c->jc[x86_jc_index(rip)];
	int k;

	for (k = 0; k < 2; k++, j = &c->jc[x86_jc_index(rip) ^ 1])
		if (j->rip == rip && j->fn == fn) {
			j->rip = 0;
			j->gen = 0;
		}
}
#ifdef __wasm__
__attribute__((export_name("x86_retired"), used))
#endif
void x86_retired(u32 entry, u32 self)
{
	x86_jc_drop(&x86, x86.rip, self);
}

void x86_jc_replace(struct x86_cpu *c, u64 rip, u32 fn, u32 entry)
{
	struct x86_jc *j = &c->jc[x86_jc_index(rip)];

	if (j->rip != rip)
		j = &c->jc[x86_jc_index(rip) ^ 1];
	if (j->rip == rip) {
		j->fn = fn;
		j->entry = entry;
		j->gen = c->jc_gen;
	}
}

/* Throw all translations away: a loaded machine has none of them. */
void x86_forget_code(u32 pages)
{
	u32 k;

	for (k = 0; k < pages; k++)
		if (x86_code_map[k])
			x86_code_flush_page(k);
}

void x86_code_flush_page(u64 pfn)
{
	struct x86_codepage *cp = (void *)(unsigned long)x86_code_map[pfn];
	int b;

	if (!cp)
		return;
	STAT(11);
	x86.drops++;
	x86_jit_drop(cp);
	x86_code_map[pfn] = 0;
	x86_code_pages--;
	for (b = 0; b < CP_BUCKETS; b++) {
		struct x86_tb *t = (struct x86_tb *)(unsigned long)cp->bucket[b], *n;

		for (; t; t = n) {
			n = TB_NEXT(t);
			x86_ward_tb(t);
		}
	}
	lru_unlink(cp);
	x86_defer_free(cp, sizeof(*cp));
}

/*
 * A write to a page with code.  Programs with a compiler inside put new code
 * and data next to code that is in use, and change single instructions: only
 * what was made of these very bytes has to go.
 */
bool x86_code_write(struct x86_cpu *c, u64 pfn, u32 off)
{
	struct x86_codepage *cp = (void *)(unsigned long)x86_code_map[pfn];
	u32 map[CHUNKS / 32] = { 0 }, hit = 0, k, b, end = off + c->wlen;

	if (!c->wlen || ++cp->writes > 20000) {		/* not known, or it is mostly data */
		x86_code_flush_page(pfn);
		return false;
	}
	x86_map_add(map, off, end);
	for (k = 0; k < CHUNKS / 32; k++)
		hit |= map[k] & cp->map[k];
	if (!hit)
		return true;
	STAT(12);
	c->drops++;
	for (k = off; k < end; k++) {
		cp->hot[k / 32] &= ~(1u << k % 32);
	}
	x86_jit_drop_range(cp, map);
	__builtin_memset(cp->map, 0, sizeof(cp->map));
	for (b = 0; b < CP_BUCKETS; b++) {
		u32 *p = &cp->bucket[b];
		struct x86_tb *t;

		while ((t = (struct x86_tb *)(unsigned long)*p)) {
			u32 at = t->off & 4095, last = t->bytes ? at + t->bytes : at + 1;

			if (t->n && at / CHUNK * CHUNK < end && last > off / CHUNK * CHUNK) {
				*p = t->next;
				cp->ntb--;
				x86_ward_tb(t);
				continue;
			}
			if (t->n)
				x86_map_add(cp->map, at, last);
			p = &t->next;
		}
	}
	x86_jit_map(cp);
	return true;
}

/* Make room: those go first that were not looked up lately. */
static noinline void evict(unsigned long pages, unsigned long bytes)
{
	unsigned long look = x86_code_pages * 2;

	while (x86_code_pages > 1 && look-- && (x86_code_pages > pages || x86_live_bytes > bytes)) {
		struct x86_codepage *p = lru.lru_prev;

		if (p->used) {
			p->used = false;
			lru_unlink(p);
			lru_front(p);
		} else {
			x86_code_flush_page(p->pfn);
		}
	}
}

/* Memory is short; nothing runs translated code just now. */
void x86_code_trim(void)
{
	evict(x86_code_pages / 4 * 3, x86_live_bytes / 4 * 3);
	clear_ward();
	bury();
}

struct x86_codepage *x86_get_codepage(struct x86_cpu *c, u32 pfn)
{
	struct x86_codepage *cp = (void *)(unsigned long)x86_code_map[pfn];
	int k, n;
	u64 b;

	if (likely(cp)) {
		cp->used = true;
		return cp;
	}
	cp = x86_alloc(sizeof(*cp));
	if (!cp)
		return NULL;
	__builtin_memset(cp, 0, sizeof(*cp));
	cp->pfn = pfn;
	STAT(10);
	x86_code_map[pfn] = (u32)(unsigned long)cp;
	x86_code_pages++;
	lru_front(cp);
	/* writes to this page must be seen from now on */
	for (n = 0; n < X86_CTXS; n++)
		for (k = TLB_SIZE / 64; k < TLB_SIZE * 2 / 64; k++)
			for (b = ctxs[n].used[k]; b; b &= b - 1) {
				u32 i = k * 64 + __builtin_ctzll(b);
				struct x86_tlbe *w = &ctxs[n].tlb[i];

				if (likely(w->tag + w->add != (u64)pfn << 12))
					continue;
				w->tag = TLB_INVALID;
				if (&ctxs[n] == c->ctx)
					c->tlb_r[i].tag = TLB_INVALID;
			}
	return cp;
}

struct x86_tb *x86_find_tb(struct x86_codepage *cp, u32 off)
{
	struct x86_tb *t = (struct x86_tb *)(unsigned long)cp->bucket[(off ^ off >> 6) & (CP_BUCKETS - 1)];

	while (t && t->off != off)
		t = TB_NEXT(t);
	return t;
}

static void link_tb(struct x86_codepage *cp, struct x86_tb *t)
{
	u32 *p = &cp->bucket[(t->off ^ t->off >> 6) & (CP_BUCKETS - 1)];

	t->next = *p;
	*p = (u32)(unsigned long)t;
}

static void unlink_tb(struct x86_codepage *cp, struct x86_tb *t)
{
	u32 *p = &cp->bucket[(t->off ^ t->off >> 6) & (CP_BUCKETS - 1)];

	while (*p != (u32)(unsigned long)t)
		p = &((struct x86_tb *)(unsigned long)*p)->next;
	*p = t->next;
	x86_ward_tb(t);
}

#include "fast.h"

/* Decode a block; NULL if not even one instruction fits into the page. */
struct x86_tb *x86_make_tb(struct x86_codepage *cp, u32 off, const u8 *page)
{
	struct x86_insn buf[MAX_TB_INSNS];
	struct x86_fast f[MAX_TB_INSNS];
	struct x86_tb *t;
	u32 slow = 0, n = 0, o = off & 4095, start = o;
	int len;

	while (n < MAX_TB_INSNS && o < 4096 && o - start < 240) {
		len = x86_decode(page + o, 4096 - o, &buf[n], off >> 12);

		if (len <= 0) {
			if (len < 0 || n)
				break;
			/* undefined opcode: make a block that raises #UD */
			__builtin_memset(&buf[0], 0, sizeof(buf[0]));
			buf[0].op = M1(0x0b);
			buf[0].len = 2;
			n = 1;
			o += 2;
			break;
		}
		o += len;
		if (x86_insn_ends_block(&buf[n++]))
			break;
	}
	if (!n)
		return NULL;
	x86_map_add(cp->map, start, o);
	len = o - start;
	for (o = 0; o < n; o++)
		prep_fast(&buf[o]);
	prep_block(buf, n);
	for (o = 0; o < n; o++) {
		pack(&f[o], &buf[o]);
		if (f[o].aux == F_SLOW)
			f[o].imm = slow++;
	}
	t = x86_new_tb(n, slow, off);
	if (!t)
		return NULL;
	t->bytes = len;
	t->page = (u32)(unsigned long)page;
	__builtin_memcpy(t->f, f, n * sizeof(f[0]));
	for (o = 0; o < n; o++)
		if (f[o].aux == F_SLOW)
			TB_SLOW(t)[f[o].imm] = buf[o];
	link_tb(cp, t);
	cp->ntb++;
	return t;
}

/* One instruction, decoded from scratch: page-crossing code, single step. */
static int exec_uncached(struct x86_cpu *c)
{
	struct x86_insn i;
	u8 buf[16];
	const u8 *p;
	u32 off = c->rip & 4095, avail = 4096 - off;
	bool m32 = x86_is32(c->rip);
	int len;

	p = x86_walk_code(c, c->rip);
	if (!p)
		return 1;
	if (avail < 15) {
		__builtin_memcpy(buf, p, avail);
		len = x86_decode(buf, avail, &i, m32);
		if (len < 0) {
			p = x86_walk_code(c, (c->rip | 4095) + 1);
			if (!p)
				return 1;
			__builtin_memcpy(buf + avail, p, 15 - avail);
			len = x86_decode(buf, 15, &i, m32);
		}
	} else {
		len = x86_decode(p, 15, &i, m32);
	}
	if (len <= 0) {
		c->exc = EXIT_UD;
		return 1;
	}
	c->budget--;
	return x86_exec(c, &i);
}

typedef void (*x86_fn)(u32 entry, u32 self);
#ifdef JIT_CHECK		/* the tester looks at each call */
void x86_check_fn(u32 fn, u32 entry);
#define CALL_FN(fn, entry) x86_check_fn(fn, entry)
#else
#define CALL_FN(fn, entry) ((x86_fn)(unsigned long)(fn))(entry, fn)
#endif

static __always_inline const u8 *code_ptr(struct x86_cpu *c, u64 rip)
{
	struct x86_tlbe *t = &c->tlb_x[(rip >> 12) & (TLB_SIZE / 4 - 1)];

	rip = x86_rip_va(rip);
	if (likely(t->tag == (rip & PG_MASK)))
		return (const u8 *)(rip + t->add);
	return x86_walk(c, rip, PF_INSTR);
}

static __always_inline bool cond_z(struct x86_cpu *c)
{
	return likely(c->cc_op >> 2 != CC_FLAGS) ? !(c->cc_dst & x86_szmask[c->cc_op & 3]) : c->cc_src >> 6 & 1;
}

/*
 * An instruction of a block that has no fast form, or has to look for its
 * memory: that is rare enough to decode it again, and most of the memory that
 * is spent on code would go to keep it.  True: the block ends here.
 */
static noinline bool run_slow(struct x86_cpu *c, const struct x86_tb *t, const struct x86_fast *f, u64 rip, u32 drops)
{
	struct x86_insn tmp;
	const struct x86_insn *i = &tmp;
	u32 o = (t->off & 4095) + f->pad, len;

	if (f->aux == F_SLOW)
		i = &TB_SLOW(t)[f->imm];
	else if (unlikely(x86_decode((const u8 *)(unsigned long)t->page + o, 4096 - o, &tmp, t->off >> 12) <= 0))
		return true;		/* it is no longer there */
	STAT(2048 + (i->op & 1023));
	c->rip = rip;
	len = i->len;
	if (unlikely(x86_exec(c, i)))
		return true;
	/* a jump; or a store may have thrown this very block away */
	return c->rip != rip + len || c->drops != drops;
}

/*
 * Runs a block, and those it leads to on the same page.  rip stays at the
 * start of the block while it runs; i->pad says how far an instruction is.
 */
static __always_inline void run_tb(struct x86_cpu *c, struct x86_tb *t)
{
	const struct x86_fast *i, *e;
	struct x86_tb *n;
	u32 drops = c->drops, way;
	u64 *r = c->r, a, b, v, rip0;
	void *p;

again:
	i = t->f;
	e = i + t->n;
	rip0 = c->rip;
	for (; i < e; i++) {
		STAT(2);
		switch (i->aux) {
#define JUMP(cond) do { way = (cond); c->rip = rip0 + i->disp + (way ? i->imm : 0); goto link; } while (0)
#define RPTR(size) do { p = tlb_r_ptr(c, fast_ea(c, i), size); if (unlikely(!p)) goto slow; } while (0)
#define WPTR(size) do { p = tlb_w_ptr(c, fast_ea(c, i), size); if (unlikely(!p)) goto slow; } while (0)
#define ALU(n)										\
		case F_##n##_RR32: v = alu_do(c, A_##n, 2, (u32)r[i->rm], (u32)r[i->reg]);	\
			if (A_##n < A_CMP) r[i->rm] = v; break;				\
		case F_##n##_RR64: v = alu_do(c, A_##n, 3, r[i->rm], r[i->reg]);		\
			if (A_##n < A_CMP) r[i->rm] = v; break;				\
		case F_##n##_RI32: v = alu_do(c, A_##n, 2, (u32)r[i->rm], (u32)i->imm);	\
			if (A_##n < A_CMP) r[i->rm] = v; break;				\
		case F_##n##_RI64: v = alu_do(c, A_##n, 3, r[i->rm], i->imm);		\
			if (A_##n < A_CMP) r[i->rm] = v; break;				\
		case F_##n##_RM32: RPTR(4); v = alu_do(c, A_##n, 2, (u32)r[i->reg], *(u32_u *)p);	\
			if (A_##n < A_CMP) r[i->reg] = v; break;				\
		case F_##n##_RM64: RPTR(8); v = alu_do(c, A_##n, 3, r[i->reg], *(u64_u *)p);	\
			if (A_##n < A_CMP) r[i->reg] = v; break;
		FAST_ALU(ALU)
#define EAM(size) do { p = tlb_w_ptr(c, fast_ea(c, i), size); if (unlikely(!p)) goto slow; } while (0)
#define ALUM(T, lsz, sub, src) do { switch (sub) {				\
			case A_ADD: *(T *)p = alu_do(c, A_ADD, lsz, *(T *)p, src); break;	\
			case A_OR: *(T *)p = alu_do(c, A_OR, lsz, *(T *)p, src); break;	\
			case A_AND: *(T *)p = alu_do(c, A_AND, lsz, *(T *)p, src); break;	\
			case A_SUB: *(T *)p = alu_do(c, A_SUB, lsz, *(T *)p, src); break;	\
			default: *(T *)p = alu_do(c, A_XOR, lsz, *(T *)p, src); break; } } while (0)
		case F_ALU_MR32: EAM(4); ALUM(u32_u, 2, i->imm, (u32)r[i->reg]); break;
		case F_ALU_MR64: EAM(8); ALUM(u64_u, 3, i->imm, r[i->reg]); break;
		case F_ALU_MI32: EAM(4); ALUM(u32_u, 2, i->reg, (u32)i->imm); break;
		case F_ALU_MI64: EAM(8); ALUM(u64_u, 3, i->reg, i->imm); break;
		case F_CMP_MR32: RPTR(4); alu_do(c, A_CMP, 2, *(u32_u *)p, (u32)r[i->reg]); break;
		case F_CMP_MR64: RPTR(8); alu_do(c, A_CMP, 3, *(u64_u *)p, r[i->reg]); break;
		case F_CMP_MI32: RPTR(4); alu_do(c, A_CMP, 2, *(u32_u *)p, (u32)i->imm); break;
		case F_CMP_MI64: RPTR(8); alu_do(c, A_CMP, 3, *(u64_u *)p, i->imm); break;
#define CMP8(x, y) do { a = (u8)(x); b = (u8)(y); set_cc(c, CC_SUB, 0, (u8)(a - b), b); } while (0)
		case F_CMP_MI8: RPTR(1); CMP8(*(u8 *)p, i->imm); break;
		case F_CMP_RM8: RPTR(1); CMP8(r[i->reg], *(u8 *)p); break;
		case F_CMP_RI8: CMP8(r[i->rm], i->imm); break;
		case F_CMP_RR8: CMP8(r[i->rm], r[i->reg]); break;
		case F_TEST_RR8: set_cc(c, CC_LOGIC, 0, (u8)(r[i->rm] & r[i->reg]), 0); break;
		case F_TEST_RI8: set_cc(c, CC_LOGIC, 0, (u8)(r[i->rm] & i->imm), 0); break;
		case F_TEST_MI8: RPTR(1); set_cc(c, CC_LOGIC, 0, (u8)(*(u8 *)p & i->imm), 0); break;
		case F_MOV_RR32: r[i->rm] = (u32)r[i->reg]; break;
		case F_MOV_RR64: r[i->rm] = r[i->reg]; break;
		case F_LD32: RPTR(4); r[i->reg] = *(u32_u *)p; break;
		case F_LD64: RPTR(8); r[i->reg] = *(u64_u *)p; break;
		case F_LD8: RPTR(1); r[i->reg] = (r[i->reg] & ~0xffULL) | *(u8 *)p; break;
		case F_ST32: WPTR(4); *(u32_u *)p = r[i->reg]; break;
		case F_ST64: WPTR(8); *(u64_u *)p = r[i->reg]; break;
		case F_ST8: WPTR(1); *(u8 *)p = r[i->reg]; break;
		case F_STI32: WPTR(4); *(u32_u *)p = i->imm; break;
		case F_STI64: WPTR(8); *(u64_u *)p = i->imm; break;
		case F_STI8: WPTR(1); *(u8 *)p = i->imm; break;
		case F_MOV_RI32: r[i->rm] = (u32)i->imm; break;
		case F_MOV_RI64: r[i->rm] = (u32)i->imm | (u64)i->disp << 32; break;
		case F_ZERO: r[i->rm] = 0; set_cc(c, CC_LOGIC, FX_LSZ(i), 0, 0); break;
		case F_LEA32: r[i->reg] = (u32)fast_ea(c, i); break;
		case F_LEA64: r[i->reg] = fast_ea(c, i); break;
		case F_LDZX8: RPTR(1); r[i->reg] = *(u8 *)p; break;
		case F_LDZX16: RPTR(2); r[i->reg] = *(u16_u *)p; break;
		case F_ZX8: r[i->reg] = (u8)r[i->rm]; break;
		case F_ZX16: r[i->reg] = (u16)r[i->rm]; break;
		case F_LDSX8: RPTR(1); v = (s64)*(s8 *)p; r[i->reg] = FX_LSZ(i) == 3 ? v : (u32)v; break;
		case F_LDSX16: RPTR(2); v = (s64)(s16)*(u16_u *)p; r[i->reg] = FX_LSZ(i) == 3 ? v : (u32)v; break;
		case F_SX8: v = (s64)(s8)r[i->rm]; r[i->reg] = FX_LSZ(i) == 3 ? v : (u32)v; break;
		case F_SX16: v = (s64)(s16)r[i->rm]; r[i->reg] = FX_LSZ(i) == 3 ? v : (u32)v; break;
		case F_SXD: r[i->reg] = (s64)(s32)r[i->rm]; break;
		case F_LDSXD: RPTR(4); r[i->reg] = (s64)(s32)*(u32_u *)p; break;
		case F_PUSH: a = r[i->rm]; v = r[RSP] - 8; p = tlb_w_ptr(c, v, 8); if (unlikely(!p)) goto slow; *(u64_u *)p = a; r[RSP] = v; break;
		case F_POP: p = tlb_r_ptr(c, r[RSP], 8); if (unlikely(!p)) goto slow; r[RSP] += 8; r[i->rm] = *(u64_u *)p; break;
		case F_CALL: v = r[RSP] - 8; p = tlb_w_ptr(c, v, 8); if (unlikely(!p)) goto slow; a = rip0 + i->disp; *(u64_u *)p = a; r[RSP] = v; c->rip = a + i->imm; way = 1; goto link;
		case F_RET: p = tlb_r_ptr(c, r[RSP], 8); if (unlikely(!p)) goto slow; r[RSP] += 8; c->rip = *(u64_u *)p; return;
		case F_PUSH32: a = r[i->rm]; v = (u32)(r[RSP] - 4); p = tlb_w_ptr(c, v, 4); if (unlikely(!p)) goto slow; *(u32_u *)p = a; r[RSP] = v; break;
		case F_POP32: p = tlb_r_ptr(c, r[RSP], 4); if (unlikely(!p)) goto slow; r[RSP] = (u32)(r[RSP] + 4); r[i->rm] = *(u32_u *)p; break;
		case F_CALL32: v = (u32)(r[RSP] - 4); p = tlb_w_ptr(c, v, 4); if (unlikely(!p)) goto slow; a = rip0 + i->disp; *(u32_u *)p = a; r[RSP] = v; c->rip = a + i->imm; way = 1; goto link;
		case F_RET32: p = tlb_r_ptr(c, r[RSP], 4); if (unlikely(!p)) goto slow; r[RSP] = (u32)(r[RSP] + 4); c->rip = X86_M32 | *(u32_u *)p; return;
		case F_JMPR32: a = X86_M32 | (u32)r[i->rm]; x86_note_target(rip0 + i->pad, a); c->rip = a; return;
		case F_JMPM32: RPTR(4); a = X86_M32 | *(u32_u *)p; x86_note_target(rip0 + i->pad, a); c->rip = a; return;
		case F_CALLM32: RPTR(4); b = X86_M32 | *(u32_u *)p; v = (u32)(r[RSP] - 4); p = tlb_w_ptr(c, v, 4); if (unlikely(!p)) goto slow; *(u32_u *)p = rip0 + i->imm; r[RSP] = v; x86_note_target(rip0 + i->pad, b); c->rip = b; return;
		case F_JMP: way = 1; c->rip = rip0 + i->disp + i->imm; goto link;
		case F_JCC: JUMP(x86_cond(c, i->reg));
		case F_JZ: JUMP(cond_z(c));
		case F_JNZ: JUMP(!cond_z(c));
#define JSUBS(z, U, S)									\
		case F_JB_##z: JUMP((U)(c->cc_dst + c->cc_src) < (U)c->cc_src);		\
		case F_JAE_##z: JUMP((U)(c->cc_dst + c->cc_src) >= (U)c->cc_src);	\
		case F_JBE_##z: JUMP((U)(c->cc_dst + c->cc_src) <= (U)c->cc_src);	\
		case F_JA_##z: JUMP((U)(c->cc_dst + c->cc_src) > (U)c->cc_src);		\
		case F_JL_##z: JUMP((S)(c->cc_dst + c->cc_src) < (S)c->cc_src);		\
		case F_JGE_##z: JUMP((S)(c->cc_dst + c->cc_src) >= (S)c->cc_src);	\
		case F_JLE_##z: JUMP((S)(c->cc_dst + c->cc_src) <= (S)c->cc_src);	\
		case F_JG_##z: JUMP((S)(c->cc_dst + c->cc_src) > (S)c->cc_src);		\
		case F_JZ_##z: JUMP(!(U)c->cc_dst);					\
		case F_JNZ_##z: JUMP(!!(U)c->cc_dst);					\
		case F_JS_##z: JUMP((S)c->cc_dst < 0);					\
		case F_JNS_##z: JUMP((S)c->cc_dst >= 0);				\
		case F_JLE0_##z: JUMP((S)c->cc_dst <= 0);				\
		case F_JG0_##z: JUMP((S)c->cc_dst > 0);
		JSUBS(8, u8, s8) JSUBS(32, u32, s32) JSUBS(64, u64, s64)
		case F_JMPR: a = r[i->rm]; x86_note_target(rip0 + i->pad, a); c->rip = a; return;
		case F_JMPM: RPTR(8); a = *(u64_u *)p; x86_note_target(rip0 + i->pad, a); c->rip = a; return;
		case F_CALLM: RPTR(8); b = *(u64_u *)p; v = r[RSP] - 8; p = tlb_w_ptr(c, v, 8); if (unlikely(!p)) goto slow; *(u64_u *)p = rip0 + i->imm; r[RSP] = v; x86_note_target(rip0 + i->pad, b); c->rip = b; return;
		case F_CMOV32: r[i->reg] = (u32)(x86_cond(c, i->imm) ? r[i->rm] : r[i->reg]); break;
		case F_CMOV64: if (x86_cond(c, i->imm)) r[i->reg] = r[i->rm]; break;
		case F_SETCC: r[i->rm] = (r[i->rm] & ~0xffULL) | x86_cond(c, i->reg); break;
		case F_INC32: a = get_cf(c); r[i->rm] = v = (u32)(r[i->rm] + 1); set_cc(c, CC_INC, 2, v, a); break;
		case F_INC64: a = get_cf(c); v = ++r[i->rm]; set_cc(c, CC_INC, 3, v, a); break;
		case F_DEC32: a = get_cf(c); r[i->rm] = v = (u32)(r[i->rm] - 1); set_cc(c, CC_DEC, 2, v, a); break;
		case F_DEC64: a = get_cf(c); v = --r[i->rm]; set_cc(c, CC_DEC, 3, v, a); break;
		case F_SHL32: a = (u32)r[i->rm]; r[i->rm] = v = (u32)(a << i->imm); set_cc(c, CC_SHL, 2, v, (u32)(a << (i->imm - 1))); break;
		case F_SHL64: a = r[i->rm]; r[i->rm] = v = a << i->imm; set_cc(c, CC_SHL, 3, v, a << (i->imm - 1)); break;
		case F_SHR32: a = (u32)r[i->rm]; r[i->rm] = v = a >> i->imm; set_cc(c, CC_SAR, 2, v, a >> (i->imm - 1)); break;
		case F_SHR64: a = r[i->rm]; r[i->rm] = v = a >> i->imm; set_cc(c, CC_SAR, 3, v, a >> (i->imm - 1)); break;
		case F_SAR32: a = (u32)r[i->rm]; r[i->rm] = v = (u32)((s32)a >> i->imm); set_cc(c, CC_SAR, 2, v, (u32)((s32)a >> (i->imm - 1))); break;
		case F_SAR64: a = r[i->rm]; r[i->rm] = v = (s64)a >> i->imm; set_cc(c, CC_SAR, 3, v, (s64)a >> (i->imm - 1)); break;
		case F_NOP: break;
		case F_MOVX_RR: c->fpu.xmm[i->reg] = c->fpu.xmm[i->rm]; break;
		case F_MOVS: v = 1 << i->reg; p = tlb_r_ptr(c, r[RSI], v); if (unlikely(!p || c->eflags & FL_DF)) goto slow; a = v == 1 ? *(u8 *)p : v == 4 ? *(u32_u *)p : *(u64_u *)p; p = tlb_w_ptr(c, r[RDI], v); if (unlikely(!p)) goto slow;
			if (v == 1) *(u8 *)p = a; else if (v == 4) *(u32_u *)p = a; else *(u64_u *)p = a; r[RSI] += v; r[RDI] += v; break;
		case F_CMP_RI16: a = (u16)r[i->rm]; b = (u16)i->imm; set_cc(c, CC_SUB, 1, (u16)(a - b), b); break;
		case F_CMP_MI16: RPTR(2); a = *(u16_u *)p; b = (u16)i->imm; set_cc(c, CC_SUB, 1, (u16)(a - b), b); break;
		case F_TEST_RR16: set_cc(c, CC_LOGIC, 1, (u16)(r[i->rm] & r[i->reg]), 0); break;
		case F_LD16: RPTR(2); r[i->reg] = (r[i->reg] & ~0xffffULL) | *(u16_u *)p; break;
		case F_ZXH: r[i->reg] = (u8)(r[i->rm - 4] >> 8); break;
		case F_ST16: WPTR(2); *(u16_u *)p = r[i->reg]; break;
		case F_CALLR: b = r[i->rm]; v = r[RSP] - 8; p = tlb_w_ptr(c, v, 8); if (unlikely(!p)) goto slow; *(u64_u *)p = rip0 + i->disp; r[RSP] = v; x86_note_target(rip0 + i->pad, b); c->rip = b; return;
		case F_PUSHM: RPTR(8); a = *(u64_u *)p; v = r[RSP] - 8; p = tlb_w_ptr(c, v, 8); if (unlikely(!p)) goto slow; *(u64_u *)p = a; r[RSP] = v; break;
		case F_LEAVE: p = tlb_r_ptr(c, r[RBP], 8); if (unlikely(!p)) goto slow; r[RSP] = r[RBP] + 8; r[RBP] = *(u64_u *)p; break;
		case F_CDQE: r[RAX] = (s64)(s32)r[RAX]; break;
		case F_CWDE: r[RAX] = (u32)(s32)(s16)r[RAX]; break;
		case F_CQO: r[RDX] = (s64)r[RAX] >> 63; break;
		case F_CDQ: r[RDX] = (u32)((s32)r[RAX] >> 31); break;
		case F_NOT32: r[i->rm] = (u32)~r[i->rm]; break;
		case F_NOT64: r[i->rm] = ~r[i->rm]; break;
		case F_NEG32: b = (u32)r[i->rm]; r[i->rm] = v = (u32)-b; set_cc(c, CC_SUB, 2, v, b); break;
		case F_NEG64: b = r[i->rm]; r[i->rm] = v = -b; set_cc(c, CC_SUB, 3, v, b); break;
		case F_BSWAP32: r[i->rm] = __builtin_bswap32(r[i->rm]); break;
		case F_BSWAP64: r[i->rm] = __builtin_bswap64(r[i->rm]); break;
		case F_CMPXCHG32: WPTR(4); a = *(u32_u *)p; v = (u32)(r[RAX] - a); set_cc(c, CC_SUB, 2, v, a); if (!v) *(u32_u *)p = r[i->reg]; else r[RAX] = a; break;
		case F_CMPXCHG64: WPTR(8); a = *(u64_u *)p; v = r[RAX] - a; set_cc(c, CC_SUB, 3, v, a); if (!v) *(u64_u *)p = r[i->reg]; else r[RAX] = a; break;
		case F_XADD32: WPTR(4); a = *(u32_u *)p; *(u32_u *)p = alu_do(c, A_ADD, 2, a, (u32)r[i->reg]); r[i->reg] = a; break;
		case F_XADD64: WPTR(8); a = *(u64_u *)p; *(u64_u *)p = alu_do(c, A_ADD, 3, a, r[i->reg]); r[i->reg] = a; break;
		case F_IMUL32: r[i->reg] = imul_trunc(c, r[i->reg], r[i->rm], 2); break;
		case F_IMUL64: r[i->reg] = imul_trunc(c, r[i->reg], r[i->rm], 3); break;
		case F_IMULM32: RPTR(4); r[i->reg] = imul_trunc(c, r[i->reg], *(u32_u *)p, 2); break;
		case F_IMULM64: RPTR(8); r[i->reg] = imul_trunc(c, r[i->reg], *(u64_u *)p, 3); break;
		case F_IMULI32: r[i->reg] = imul_trunc(c, r[i->rm], i->imm, 2); break;
		case F_IMULI64: r[i->reg] = imul_trunc(c, r[i->rm], i->imm, 3); break;
		case F_BT32: case F_BT64:
			a = i->reg == 255 ? i->imm : r[i->reg];
			set_flags(c, (x86_get_arith_flags(c) & FL_ZF) | (r[i->rm] >> (a & (FX_LSZ(i) == 3 ? 63 : 31)) & 1));
			break;
		case F_SHIFTCL: r[i->rm] = shift(c, i->reg, r[i->rm], r[RCX], FX_LSZ(i)); break;
		case F_ROT: r[i->rm] = shift(c, i->reg, r[i->rm], i->imm, FX_LSZ(i)); break;
		case F_ALU_MI8: WPTR(1); *(u8 *)p = alu(c, i->reg, *(u8 *)p, i->imm, 0); break;
		case F_MOVQ_LD: RPTR(8); c->fpu.xmm[i->reg].q[0] = *(u64_u *)p; c->fpu.xmm[i->reg].q[1] = 0; break;
		case F_MOVD_LD: RPTR(4); c->fpu.xmm[i->reg].q[0] = *(u32_u *)p; c->fpu.xmm[i->reg].q[1] = 0; break;
		case F_MOVQ_ST: WPTR(8); *(u64_u *)p = c->fpu.xmm[i->reg].q[0]; break;
		case F_MOVD_ST: WPTR(4); *(u32_u *)p = c->fpu.xmm[i->reg].d[0]; break;
		case F_MOVQ_RR: c->fpu.xmm[i->reg].q[0] = c->fpu.xmm[i->rm].q[0]; c->fpu.xmm[i->reg].q[1] = 0; break;
		case F_MOVSD_RR: c->fpu.xmm[i->reg].q[0] = c->fpu.xmm[i->rm].q[0]; break;
		case F_MOVD_XR: c->fpu.xmm[i->reg].q[0] = (u32)r[i->rm]; c->fpu.xmm[i->reg].q[1] = 0; break;
		case F_MOVQ_XR: c->fpu.xmm[i->reg].q[0] = r[i->rm]; c->fpu.xmm[i->reg].q[1] = 0; break;
		case F_MOVD_RX: r[i->rm] = c->fpu.xmm[i->reg].d[0]; break;
		case F_MOVQ_RX: r[i->rm] = c->fpu.xmm[i->reg].q[0]; break;
		case F_PXOR_RR: c->fpu.xmm[i->reg].q[0] ^= c->fpu.xmm[i->rm].q[0]; c->fpu.xmm[i->reg].q[1] ^= c->fpu.xmm[i->rm].q[1]; break;
		case F_PXOR_RM: RPTR(16); c->fpu.xmm[i->reg].q[0] ^= ((u64_u *)p)[0]; c->fpu.xmm[i->reg].q[1] ^= ((u64_u *)p)[1]; break;
		case F_PUNPCKLQDQ: c->fpu.xmm[i->reg].q[1] = c->fpu.xmm[i->rm].q[0]; break;
		case F_MOVX_LD: RPTR(16); __builtin_memcpy(&c->fpu.xmm[i->reg], p, 16); break;
		case F_MOVX_ST: WPTR(16); __builtin_memcpy(p, &c->fpu.xmm[i->reg], 16); break;
		default:
slow:
			c->rip = rip0 + i->pad;
			if (unlikely(run_slow(c, t, i, rip0 + i->pad, drops)))
				return;
			c->rip = rip0;
		}
	}
	c->rip = rip0 + t->bytes;
	way = 0;
link:
	n = (struct x86_tb *)(unsigned long)t->link[way];
	if (likely(n) && likely(t->epoch == epoch) && !n->fn && !(n->flags & TBF_DEAD) && c->budget > 0 &&
	    (n->hits + 1 < x86_jit_threshold && n->hits + 1 != x86_jit_warm)) {
		n->hits++;
		c->budget -= n->n;
		t = n;
		goto again;
	}
	link_from = t;
	link_way = way;
	link_rip = rip0;
	link_to = c->rip;
}

int x86_run(struct x86_cpu *c)
{
	c->exc = 0;
	link_from = NULL;
	if (unlikely(c->step)) {
		if (exec_uncached(c))
			return c->exc;
		return EXIT_DB;
	}
	for (;;) {
		u64 rip = c->rip;
		struct x86_jc *j = &c->jc[x86_jc_index(rip)];
		struct x86_codepage *cp;
		struct x86_tb *t;
		const u8 *p;
		u32 pfn;

		STAT(0);
		if (unlikely(j->rip != rip)) {
			/* second way: swap, translated code only looks at the first */
			struct x86_jc *w = &c->jc[x86_jc_index(rip) ^ 1], v = *w;

			if (v.rip != rip)
				goto lookup;
			*w = *j;
			*j = v;
		}
		if (likely(j->gen == c->jc_gen)) {
			CALL_FN(j->fn, j->entry);
			goto next;
		}
		if (likely(j->gen == (c->jc_gen | JC_TB))) {
			t = (struct x86_tb *)(unsigned long)j->fn;
			if (unlikely(t->flags & TBF_DEAD))
				goto lookup;
			if (unlikely(++t->hits == x86_jit_warm || t->hits >= x86_jit_threshold) && x86_jit_enabled)
				goto lookup;
			goto interpret;
		}
lookup:
		STAT(1);
		STAT_AT(x86_slow, rip);
		if (unlikely(graveyard))
			bury();
		if (unlikely(x86_code_pages >= x86_max_code_pages || x86_live_bytes > MAX_LIVE_BYTES))
			evict(x86_max_code_pages / 4 * 3, MAX_LIVE_BYTES / 4 * 3);
		if (unlikely(rip + (1ULL << 33) - X86_M32 < 1ULL << 34 && !x86_is32(rip))) {
			/* 32-bit code has jumped across the end of its address space */
			c->rip = X86_M32 | (u32)rip;
			continue;
		}
		p = code_ptr(c, rip);
		if (unlikely(!p))
			return c->exc;
		pfn = (unsigned long)p >> 12;
		cp = x86_get_codepage(c, pfn);
		if (unlikely(!cp))
			goto uncached;
		t = x86_find_tb(cp, x86_rip_off(rip));
		if (t && t->fn && unlikely(!x86_jit_check(c, t, rip))) {
			if (c->exc)
				return c->exc;
			t = x86_find_tb(cp, x86_rip_off(rip));
		}
		if (t && t->fn) {
			x86_set_hot(cp, t->off);
run_fn:
			if (j->rip && j->rip != rip)
				c->jc[x86_jc_index(rip) ^ 1] = *j;
			j->rip = rip;
			j->fn = t->fn;
			j->entry = t->entry;
			j->gen = c->jc_gen;
			CALL_FN(t->fn, t->entry);
			goto next;
		}
		if (!t || !t->n) {
			struct x86_tb *full = x86_make_tb(cp, x86_rip_off(rip), (const u8 *)((unsigned long)p & PG_MASK));

			if (!full) {
				/* the first instruction ends on the next page: no block, but a region can begin here */
				if (!t && x86_jit_enabled && (t = x86_new_tb(0, 0, x86_rip_off(rip))))
					link_tb(cp, t);
				if (t && ++t->hits == x86_jit_warm)
					x86_set_hot(cp, t->off);
				if (t && t->hits >= x86_jit_threshold) {
					if (!(t->flags & TBF_NOJIT))
						x86_jit_compile(c, cp, t, rip);
					if (t->fn)
						goto run_fn;
					t->hits = x86_jit_warm + 1;
				}
uncached:
				c->budget--;
				exec_uncached(c);
				goto next;
			}
			if (t) {	/* a mere region entry: becomes a real block */
				full->fn = t->fn;
				full->entry = t->entry;
				full->region = t->region;
				unlink_tb(cp, t);
			}
			t = full;
		}
		if (x86_jit_enabled) {
			t->hits++;
			if (t->hits >= x86_jit_warm)
				x86_set_hot(cp, t->off);
			if (t->hits >= x86_jit_threshold && !t->fn && !(t->flags & TBF_NOJIT)) {
				x86_jit_compile(c, cp, t, rip);
				if (t->fn)
					goto run_fn;
			}
			if (t->hits >= x86_jit_threshold)	/* it cannot be translated: look here again after as many turns */
				t->hits = x86_jit_warm + 1;
		}
		if (j->rip && j->rip != rip)
			c->jc[x86_jc_index(rip) ^ 1] = *j;
		j->rip = rip;
		j->fn = (unsigned long)t;
		j->entry = 0;
		j->gen = c->jc_gen | JC_TB;
interpret:
		STAT_AT(x86_interp, rip);
		if (link_from) {
			if (rip == link_to && (link_rip ^ rip) >> 12 == 0) {
				if (link_from->epoch != epoch) {
					link_from->epoch = epoch;
					link_from->link[0] = link_from->link[1] = 0;
				}
				link_from->link[link_way] = (u32)(unsigned long)t;
			}
			link_from = NULL;
		}
		c->budget -= t->n;
		run_tb(c, t);
next:
		if (unlikely(c->reopt)) {
			if (unlikely(graveyard))
				bury();
			x86_jit_reopt(c);
		}
		if (unlikely(c->exc)) {
			if (c->exc != EXIT_STEP)
				return c->exc;
			c->exc = 0;
			c->budget -= 4;
			if (exec_uncached(c))
				return c->exc;
		}
		if (unlikely(c->budget <= 0))
			return EXIT_BUDGET;
	}
}

void x86_code_moved(struct x86_cpu *c)
{
	STAT(7);
	ctx_drop_tlb(c, c->ctx, TLB_SIZE * 2 / 64, TLB_ALL / 64);
	ctx_forget_code(c->ctx);
	jc_new_gen(c);
}

void x86_tlb_clear(struct x86_cpu *c)
{
	ctx_drop_tlb(c, c->ctx, 0, TLB_SIZE * 2 / 64);
	x86_code_moved(c);
}

void x86_tlb_clear_w(struct x86_cpu *c)
{
	ctx_drop_tlb(c, c->ctx, TLB_SIZE / 64, TLB_SIZE * 2 / 64);
}

void x86_tlb_flush_range(struct x86_cpu *c, u64 start, u64 end)
{
	u64 n = (end - start) >> 12, va;
	int k;

	if (n < TLB_SIZE / 4) {
		for (va = start; va < end; va += 4096) {
			k = va >> 12 & (TLB_SIZE - 1);
			if (c->tlb_r[k].tag == va)
				x86_tlb_drop(c, &c->tlb_r[k]);
			if (c->tlb_w[k].tag == va)
				x86_tlb_drop(c, &c->tlb_w[k]);
		}
	} else {
		for (k = 0; k < TLB_SIZE * 2 / 64; k++) {
			u64 b;

			for (b = c->ctx->used[k]; b; b &= b - 1) {
				struct x86_tlbe *t = &c->tlb_r[k * 64 + __builtin_ctzll(b)];

				if (t->tag - start < end - start)
					x86_tlb_drop(c, t);
			}
		}
	}
	/* what is known about code only has to go if there was some */
	if (n >= XPAGES * 64) {
		x86_code_moved(c);
		return;
	}
	for (va = start; va < end; va = (va | 0x3ffff) + 1) {
		u64 w = c->ctx->xpages[va >> 18 & (XPAGES - 1)] >> (va >> 12 & 63);
		u64 left = (end - va) >> 12, room = 64 - (va >> 12 & 63);

		if (left < room)
			w &= (1ULL << left) - 1;
		if (w) {
			x86_code_moved(c);
			return;
		}
	}
}

void x86_cpu_reset(struct x86_cpu *c)
{
	int k;

	__builtin_memset(c, 0, sizeof(*c));
	c->ctx = &ctxs[0];
	x86_fpu_init_state(&c->fpu);
	x86_set_eflags(c, 0);
	c->sel[SEG_SS] = X86_DS;
	for (k = 0; k < TLB_ALL; k++)
		c->tlb_r[k].tag = TLB_INVALID;
	x86_tlb_clear(c);
}

#ifdef __KERNEL__
extern unsigned int x86_elf_hwcap;
#endif
void x86_init(void)
{
	int k, n;

	lru.lru_next = lru.lru_prev = &lru;
	for (n = 0; n < X86_CTXS; n++)		/* an entry that is not in use never fits */
		for (k = 0; k < TLB_ALL; k++)
			ctxs[n].tlb[k].tag = TLB_INVALID;
	x86_cpu_reset(&x86);
#ifdef __KERNEL__
	x86_elf_hwcap = CPUID_1_EDX;
#endif
}

#ifdef __KERNEL__
#include <linux/seq_file.h>
void x86_show_cpuinfo(struct seq_file *m)
{
	seq_printf(m, "processor\t: 0\nvendor_id\t: GenuineIntel\ncpu family\t: 6\nmodel\t\t: 58\n"
		"model name\t: %s\nstepping\t: 9\ncpu MHz\t\t: 1000.000\ncache size\t: 8192 KB\n"
		"physical id\t: 0\nsiblings\t: 1\ncore id\t\t: 0\ncpu cores\t: 1\nfpu\t\t: yes\n"
		"fpu_exception\t: yes\ncpuid level\t: 13\nwp\t\t: yes\n"
		"flags\t\t: fpu de tsc msr cx8 sep pge cmov clflush mmx fxsr sse sse2 syscall nx rdtscp lm "
		"constant_tsc nopl pni pclmulqdq ssse3 cx16 sse4_1 sse4_2 movbe popcnt rdrand hypervisor lahf_lm abm erms rdseed fsrm fsgsbase%s\n"
		"bugs\t\t:\nbogomips\t: 2000.00\nclflush size\t: 64\ncache_alignment\t: 64\n"
		"address sizes\t: 40 bits physical, 48 bits virtual\npower management:\n\n", brand,
		x86_v3() ? " fma xsave avx f16c bmi1 avx2 bmi2" : "");
}
#endif

#ifdef X86_TEST
/* one instruction through the fast lane */
void x86_test_fast(struct x86_cpu *c, const struct x86_insn *i)
{
	static struct x86_tb *t;
	struct x86_insn full = *i;

	if (!t)
		t = x86_new_tb(1, 1, 0);
	t->bytes = i->len;
	t->off = (c->rip & 4095) | x86_is32(c->rip) << 12;
	t->page = (u32)(unsigned long)x86_walk_code(c, c->rip) & ~4095u;
	prep_fast(&full);
	prep_block(&full, 1);
	pack(&t->f[0], &full);
	if (t->f[0].aux == F_SLOW) {
		t->f[0].imm = 0;
		*TB_SLOW(t) = full;
	}
	run_tb(c, t);
}
#endif
