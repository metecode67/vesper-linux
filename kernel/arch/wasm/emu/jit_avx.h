/* SPDX-License-Identifier: GPL-2.0 */
/*
 * Translation of AVX, AVX2, FMA and BMI; part of jit_insn.c.
 *
 * A 256-bit register is two vectors: the one that SSE knows, and one for the
 * upper half (L_Y0 and up).  What works in each half as an instruction of SSE
 * does is translated by the functions for SSE, once per half.  They see
 * register 16 as destination and first operand and 17 as the second; which
 * locals those are is in J.vget and J.vset.
 */
static u32 half_of(u32 r, u32 h) { return (h ? L_Y0 : L_X0) + r; }
/* any local that holds a vector, also those of registers */
static void vget(u32 l)
{
	J.vget[0] = l;
	xget(16);
}
static void vset(u32 l)
{
	J.vset[0] = l;
	xset(16);
}

/* A write of 128 bits: the rest of the register becomes zero. */
static void upper_zero(u32 r)
{
	if (J.yzero >> r & 1)
		return;
	vzero(); yset(r);
	J.yzero |= 1u << r;
}
static void upper_used(void) { c32(1); lset(L_YF); }

static bool sse_any(u32 op, u32 pp)
{
	return op >> 8 == 1 ? sse_0f(op & 0xff, pp) : op >> 8 == 2 ? (op & 0xff) < 0xf0 && sse_0f38(op & 0xff, pp) : sse_0f3a(op & 0xff, pp);
}

/* [L_VA] -> L_U0, L_U1 */
static void vload2(void)
{
	tlb(TLB_R, 32);
	j_hint(1); IF();
	host(TLB_R); lset(L_HA);
	if (x86_simd) {
		lget(L_HA); SIMD(0); O(0); O(0); lset(L_U0);
		lget(L_HA); SIMD(0); O(0); O(16); lset(L_U1);
	} else {
		lget(L_HA); O(I64_LOAD); O(0); O(0); lget(L_HA); O(I64_LOAD); O(0); O(8); lset(L_U0);
		lget(L_HA); O(I64_LOAD); O(0); O(16); lget(L_HA); O(I64_LOAD); O(0); O(24); lset(L_U1);
	}
	ELSE();
	lget(L_VA); c32(32); call_exc(W_LDV); lset(L_U0);
	vec_load(offsetof(struct x86_cpu, scratch[2])); lset(L_U1);
	END();
}
/* two locals -> [L_VA] */
static void vstore2(u32 lo, u32 hi)
{
	tlb(TLB_W, 32);
	j_hint(1); IF();
	host(TLB_W); lset(L_HA);
	if (x86_simd) {
		lget(L_HA); lget(lo); SIMD(11); O(0); O(0);
		lget(L_HA); lget(hi); SIMD(11); O(0); O(16);
	} else {
		lget(L_HA); half(0x20, lo, 0); O(I64_STORE); O(0); O(0);
		lget(L_HA); half(0x20, lo, 1); O(I64_STORE); O(0); O(8);
		lget(L_HA); half(0x20, hi, 0); O(I64_STORE); O(0); O(16);
		lget(L_HA); half(0x20, hi, 1); O(I64_STORE); O(0); O(24);
	}
	ELSE();
	vec_store(offsetof(struct x86_cpu, scratch[2]), hi);
	lget(L_VA); c32(32); lget(lo); call_exc(W_STV);
	END();
}
/* The r/m operand in both halves: s[] says in which locals. */
static void rm2(u32 *s)
{
	if (J.i->mod3) {
		s[0] = half_of(J.i->rm, 0);
		s[1] = half_of(J.i->rm, 1);
	} else {
		ea();
		vload2();
		s[0] = L_U0;
		s[1] = L_U1;
	}
}

static void vconst(u64 lo, u64 hi)
{
	u32 k;

	if (!x86_simd) {
		c64(lo); c64(hi);
		return;
	}
	SIMD(12);
	for (k = 0; k < 8; k++)
		O((u8)(lo >> 8 * k));
	for (k = 0; k < 8; k++)
		O((u8)(hi >> 8 * k));
}
static void vconst2(u64 v) { vconst(v, v); }
/* shuffle elements of esz bytes of the two vectors on the stack */
static void vshuf2(u32 esz, const u8 *el)
{
	u8 l[16];
	u32 k;

	for (k = 0; k < 16; k++)
		l[k] = el[k / esz] * esz + k % esz;
	shuffle(l);
}

/* flush to zero: another local instead, without denormal numbers */
static void fz_copy(bool d, u32 to, u32 *l)
{
	if (!J.fz)
		return;
	vget(*l); lset(to);
	vfz(d, to, false);
	*l = to;
}
/* one of the 32 predicates; operands in locals, the result stays on the stack */
static void vcmp(bool d, u32 pred, u32 a, u32 b)
{
	u32 eq = d ? 71 : 65, lt = d ? 73 : 67, le = d ? 75 : 69;
	static const u8 inv = 0x80;
	/* what to do, by predicate: 0 eq, 1 lt, 2 le, 3 unordered, 4 less or greater, 5 nothing; swapped with 0x40 */
	static const u8 how[16] = { 0, 1, 2, 3, 0 | inv, 1 | inv, 2 | inv, 3 | inv, 4 | inv, 2 | 0x40 | inv, 1 | 0x40 | inv, 5, 4, 2 | 0x40, 1 | 0x40, 5 | inv };
	u32 h = how[pred & 15], x, y;

	fz_copy(d, L_V, &a);
	fz_copy(d, L_W, &b);
	x = h & 0x40 ? b : a;
	y = h & 0x40 ? a : b;
	switch (h & 7) {
	case 0: vget(x); vget(y); SIMD(eq); break;
	case 1: vget(x); vget(y); SIMD(lt); break;
	case 2: vget(x); vget(y); SIMD(le); break;
	case 3: vget(x); vget(x); SIMD(eq + 1); vget(y); vget(y); SIMD(eq + 1); SIMD(80); break;
	case 4: vget(x); vget(y); SIMD(lt); vget(y); vget(x); SIMD(lt); SIMD(80); break;
	default: vzero();
	}
	if (h & inv)
		SIMD(77);
}

/* a lane of a vector shifted by the count that is in the same lane of another one; counts can be too large */
static void lane_shift(u32 op, u32 z, u32 v, u32 n)
{
	u32 k, bits = 8 << z, r = L_W;

	vget(v); lset(r);
	for (k = 0; k < (z == 3 ? 2 : 4); k++) {
		vget(n); lane(z == 3 ? 29 : 27, k); lset(LB(z));
		lget(r);
		vget(v); lane(z == 3 ? 29 : 27, k);
		if (op == 0x46) {
			lget(LB(z)); cT(31, z); lget(LB(z)); cT(bits, z); OP(LT_U, z); O(SELECT); OP(SHR_S, z);
		} else {
			lget(LB(z)); op_(op == 0x47 ? I32_SHL : I32_SHR_U, op == 0x47 ? I64_SHL : I64_SHR_U, z);
			cT(0, z); lget(LB(z)); cT(bits, z); OP(LT_U, z); O(SELECT);
		}
		lane(z == 3 ? 30 : 28, k); lset(r);
	}
	lget(r);
}

/* ---------------------------------------------------------------- FMA */

#ifdef JIT_CHECK
#define NAN_CHECK 1
#else
#define NAN_CHECK 0
#endif
/* a, b and what is added are in locals; the result stays on the stack.  neg: 1 the product, 2 what is added, 4 and 8 only its even or odd lanes */
static void madd(bool d, u32 a, u32 b, u32 z, u32 neg)
{
	u64 sign = d ? 1ULL << 63 : 0x8000000080000000ULL;
	u32 k, A = a, B = b, Z = z;

	if (x86_fused && x86_simd) {
		fz_copy(d, L_V, &A);
		fz_copy(d, L_W, &B);
		fz_copy(d, L_U2, &Z);
		vget(A); vget(B); vget(Z);
		if (neg & ~1) {			/* a NaN keeps its sign */
			vget(Z); vget(Z); SIMD(d ? 71 : 65);
			if (neg & 2)
				vconst2(sign);
			else
				d ? vconst(neg & 4 ? sign : 0, neg & 8 ? sign : 0) : vconst2(neg & 4 ? 0x80000000ULL : 1ULL << 63);
			SIMD(78); SIMD(81);
		}
		SIMD((d ? 0x107 : 0x105) + (neg & 1));		/* relaxed_madd, relaxed_nmadd */
		if (J.fz)
			lset(L_V), vfz(d, L_V, true), lget(L_V);
		if (!NAN_CHECK)
			return;
		/* which of two NaNs wins is up to the browser; the tester would see that everywhere */
		lset(L_V); lget(L_V); lget(L_V); SIMD(d ? 72 : 66); SIMD(83);
		IF();
	}
	/* once per lane, in C */
	vget(a);
	for (k = 0; k < (d ? 2 : 4); k++) {
		vget(a); lane(d ? 29 : 27, k);
		vget(b); lane(d ? 29 : 27, k);
		vget(z); lane(d ? 29 : 27, k);
		c32((neg & 3) | (neg & (k & 1 ? 8 : 4) ? 2 : 0));
		call(d ? H_FMA64 : H_FMA32);
		lane(d ? 30 : 28, k);
	}
	if (x86_fused && x86_simd) {
		lset(L_V);
		END();
		lget(L_V);
	}
}
static bool fma(u32 op)
{
	const struct x86_insn *i = J.i;
	u32 form = op >> 4, o = op & 15, l = VEX_L(i), reg = i->reg, v = VEX_V(i), h, s[2];
	bool d = i->rex & 8, scalar = o > 8 && o & 1;
	u32 neg = o == 6 ? 4 : o == 7 ? 8 : (o >> 2 & 1) | (o & 2);

	J.uses_fp = true;
	if (scalar || !l) {
		if (i->mod3) {
			s[0] = half_of(i->rm, 0);
		} else {
			ea(); vload(scalar ? (d ? 8 : 4) : 16); lset(L_U0);
			s[0] = L_U0;
		}
		l = 0;
	} else {
		rm2(s);
	}
	for (h = 0; h <= l; h++) {
		u32 D = half_of(reg, h), V = half_of(v, h), S = s[h];
		u32 a = form == 9 ? D : V, b = form == 10 ? D : S, z = form == 9 ? V : form == 10 ? S : D;

		if (!scalar) {
			madd(d, a, b, z, neg);
			vset(D);
			continue;
		}
		if (x86_fused && x86_simd) {
			madd(d, a, b, z, neg);
			lane(d ? 33 : 31, 0); ltee(d ? L_FR : L_GR); lget(d ? L_FR : L_GR); O(d ? F64_NE : F32_NE);
			IF();			/* the sign and payload of NaNs */
		}
		vget(a); lane(d ? 29 : 27, 0); vget(b); lane(d ? 29 : 27, 0); vget(z); lane(d ? 29 : 27, 0);
		c32(neg); call(d ? H_FMA64 : H_FMA32); O(d ? F64_REINT_I64 : F32_REINT_I32); lset(d ? L_FR : L_GR);
		if (x86_fused && x86_simd)
			END();
		vget(D); lget(d ? L_FR : L_GR); lane(d ? 34 : 32, 0); vset(D);
	}
	if (l)
		upper_used();
	else
		upper_zero(reg);
	return true;
}

/* ---------------------------------------------------- general registers */

static void ext_to(u32 z) { if (z == 3) O(I64_EXT_U); }		/* an i32 as an operand of that size */
/* pushes a mask for as many bits as L_T32 says, all if those are too many */
static void low_mask(u32 z)
{
	cT(-1, z); lget(L_T32); ext_to(z); OP(SHL, z); cT(-1, z); OP(XOR, z);
	cT(-1, z); lget(L_T32); c32(8 << z); O(I32_LT_U); O(SELECT);
}

static bool bmi(void)
{
	const struct x86_insn *i = J.i;
	u32 z = i->lsz, n = i->modrm >> 3 & 7, bits = 8 << z, v = VEX_V(i);
	u32 pp = i->pfx & P_F3 ? 2 : i->pfx & P_F2 ? 3 : i->pfx & P_66 ? 1 : 0;

	switch (i->op) {
	case V3(0xf0):				/* rorx */
		rm_get(z); cT(i->imm & (bits - 1), z); OP(ROTR, z); reg_set(i->reg, z);
		return true;
	case V2(0xf7):
		if (pp) {			/* shlx, sarx, shrx: WebAssembly takes the count modulo the size, too */
			rm_get(z); reg_get(v, z);
			op_(pp == 1 ? I32_SHL : pp == 2 ? I32_SHR_S : I32_SHR_U, pp == 1 ? I64_SHL : pp == 2 ? I64_SHR_S : I64_SHR_U, z);
			reg_set(i->reg, z);
			return true;
		}
		rm_get(z); lset(LA(z));		/* bextr */
		rget(v); O(I32_WRAP); ltee(L_TI); c32(0xff); O(I32_AND); lset(L_T32);
		lget(LA(z)); lget(L_T32); ext_to(z); OP(SHR_U, z); cT(0, z); lget(L_T32); c32(bits); O(I32_LT_U); O(SELECT);
		lget(L_TI); c32(8); O(I32_SHR_U); c32(0xff); O(I32_AND); lset(L_T32);
		low_mask(z);
		OP(AND, z); lset(LT(z));
		flags(CC_LOGIC, z, LT(z), 0);
		lget(LT(z)); reg_set(i->reg, z);
		return true;
	case V2(0xf6):				/* mulx */
		if (z == 2) {
			rm_get(2); O(I64_EXT_U); rget(RDX); c64(0xffffffffLL); O(I64_AND); O(I64_MUL); ltee(L_T);
			c64(0xffffffffLL); O(I64_AND); rset(v);
			lget(L_T); c64(32); O(I64_SHR_U); rset(i->reg);
			return true;
		}
		rm_get(3); lset(L_A);
		rget(RDX); lset(L_B);
		umulh(); lset(L_T);
		lget(L_A); lget(L_B); O(I64_MUL); rset(v);
		lget(L_T); rset(i->reg);
		return true;
	case V2(0xf5):
		if (pp) {			/* pext, pdep */
			reg_get(v, z); ext(z); rm_get(z); ext(z); c32(pp == 2); call(H_BITS); rset(i->reg);
			return true;
		}
		rm_get(z); lset(LA(z));		/* bzhi */
		rget(v); O(I32_WRAP); c32(0xff); O(I32_AND); lset(L_T32);
		if (J.live & (B_CF | B_OF)) {
			lget(L_T32); c32(bits); O(I32_GE_U); lset(L_TI);
		}
		lget(LA(z)); low_mask(z); OP(AND, z); lset(LT(z));
		n = i->reg;
		break;
	case V2(0xf2):				/* andn */
		rm_get(z); reg_get(v, z); cT(-1, z); OP(XOR, z); OP(AND, z); lset(LT(z));
		flags(CC_LOGIC, z, LT(z), 0);
		lget(LT(z)); reg_set(i->reg, z);
		return true;
	default:				/* blsr, blsmsk, blsi */
		rm_get(z); lset(LA(z));
		if (n == 3)
			cT(0, z), lget(LA(z)), OP(SUB, z);
		else
			lget(LA(z)), cT(-1, z), OP(ADD, z);
		lget(LA(z));
		if (n == 2)
			OP(XOR, z);
		else
			OP(AND, z);
		lset(LT(z));
		if (J.live & (B_CF | B_OF)) {
			lget(LA(z)); OP(EQZ, z);
			if (n == 3)
				not_();
			lset(L_TI);
		}
		n = v;
	}
	/* carry is in L_TI: see bmi() in avx.c */
	if (J.live & (B_CF | B_OF)) {
		lget(LT(z)); ext(z); c64(-2); O(I64_AND); lget(L_TI); O(I64_EXT_U); O(I64_OR); lset(L_CCS);
		flags(CC_SAR, z, LT(z), 0);
	} else {
		flags(CC_LOGIC, z, LT(z), 0);
	}
	lget(LT(z)); reg_set(n, z);
	return true;
}

/* --------------------------------------------------------- everything */

/* mask on the stack: the top bit of each lane in all of it */
static void sign_mask(u32 l, u32 bytes) { vget(l); c32(bytes * 8 - 1); SIMD(bytes == 8 ? 204 : bytes == 4 ? 172 : 108); }

static bool mask_move(u32 bytes, bool store)
{
	const struct x86_insn *i = J.i;
	u32 l = VEX_L(i), h, tab = store ? TLB_W : TLB_R;

	/* all of it may be touched if the page is there; if not, some of it may have to stay alone */
	ea();
	tlb(tab, 16 << l); O(I32_EQZ); step_if();
	host(tab); lset(L_HA);
	for (h = 0; h <= l; h++) {
		if (store)
			lget(L_HA), vget(half_of(i->reg, h));
		lget(L_HA);
		if (x86_simd) {
			SIMD(0); O(0); O(16 * h);
		} else {
			O(I64_LOAD); O(0); O(16 * h); lget(L_HA); O(I64_LOAD); O(0); O(16 * h + 8);
		}
		sign_mask(half_of(VEX_V(i), h), bytes);
		if (!store) {
			SIMD(78); lset(h ? L_U1 : L_U0);
			continue;
		}
		SIMD(82);
		if (x86_simd) {
			SIMD(11); O(0); O(16 * h);
		} else {
			lset(L_U0); O(DROP);
			lget(L_HA); half(0x20, L_U0, 0); O(I64_STORE); O(0); O(16 * h);
			lget(L_HA); half(0x20, L_U0, 1); O(I64_STORE); O(0); O(16 * h + 8);
		}
	}
	if (store)
		return true;
	lget(L_U0); xset(i->reg);
	if (l)
		lget(L_U1), yset(i->reg), upper_used();
	else
		upper_zero(i->reg);
	return true;
}

static bool gather(void)
{
	const struct x86_insn *i = J.i;
	u32 l = VEX_L(i), z = i->lsz, xz = i->op & 1 ? 3 : 2, n = (16 << l) >> (z > xz ? z : xz), k, x = i->index < 0 ? 4 : i->index, v = VEX_V(i), reg = i->reg;
	struct x86_insn t = *i;

	if (i->seg)
		return false;
	t.index = BASE_NONE;
	J.i = &t;
	ea_noseg(); lset(L_A);
	J.i = i;
	xget(reg); lset(L_U0);
	if (l)
		yget(reg), lset(L_U1);
	for (k = 0; k < n; k++) {
		u32 per = 16 >> z, d = k >= per ? L_U1 : L_U0;

		vget(half_of(v, k >= per)); lane(z == 3 ? 29 : 27, k % per); cT(0, z); OP(LT_S, z);
		IF();
		lget(L_A);
		vget(half_of(x, k >= 16u >> xz)); lane(xz == 3 ? 29 : 27, k % (16 >> xz));
		if (xz == 2)
			O(I64_EXT_S);
		if (i->scale) {
			c64(i->scale); O(I64_SHL);
		}
		O(I64_ADD);
		if (i->pfx & P_A32) {
			c64(0xffffffffLL); O(I64_AND);
		}
		lset(L_VA);
		/* what faults has to say how far it got: that is for the interpreter */
		tlb(TLB_R, 1 << z); O(I32_EQZ); step_if();
		lget(d); host(TLB_R); raw_load(z); lane(z == 3 ? 30 : 28, k % per); lset(d);
		END();
	}
	if (n << z < 16) {
		lget(L_U0); vzero(); vshuf2(8, (const u8[]){ 0, 2 }); lset(L_U0);
	}
	vzero(); xset(v); upper_zero(v);
	lget(L_U0); xset(reg);
	if (l && n << z > 16)
		lget(L_U1), yset(reg), upper_used();
	else
		upper_zero(reg);
	return true;
}

static bool vex(void)
{
	const struct x86_insn *i = J.i;
	u32 op = i->op, l = VEX_L(i), reg = i->reg, v = VEX_V(i), imm = (u8)i->imm, h, k, n, s[2];
	u32 pp = i->pfx & P_F3 ? 2 : i->pfx & P_F2 ? 3 : i->pfx & P_66 ? 1 : 0;
	static struct x86_insn t;		/* what sse_0f() and so on get to see */
	bool mem = !i->mod3;

	t = *i;
	t.op -= VEX_LEGACY;
	switch (op) {
	case V2(0xf2) ... V2(0xf7):
	case V3(0xf0):
		return bmi();
	case V2(0x96) ... V2(0x9f): case V2(0xa6) ... V2(0xaf): case V2(0xb6) ... V2(0xbf):
		return fma(op & 0xff);
	case V2(0x90) ... V2(0x93):
		return gather();
	case V2(0x2c): case V2(0x2d):
		return mask_move(op & 1 ? 8 : 4, false);
	case V2(0x2e): case V2(0x2f):
		return mask_move(op & 1 ? 8 : 4, true);
	case V2(0x8c): case V2(0x8e):
		return mask_move(i->rex & 8 ? 8 : 4, op & 2);

	case V1(0x77):
		if (l)
			for (k = 0; k < (J.m32 ? 8 : 16); k++)
				vzero(), xset(k);
		if (J.m32)
			return false;
		lget(L_YF);
		IF();
		for (k = 0; k < 16; k++)	/* those that this code uses; the others are in memory */
			if (J.yused >> k & 1)
				vzero(), yset(k);
		ldx32(offsetof(struct x86_cpu, fpu.upper));
		IF();
		c32(X86 + offsetof(struct x86_cpu, fpu.ymmh)); c32(0); c32(256); O(0xfc); O(11); O(0);
		c32(0); c32(0); O(I32_STORE); O(2); ULEB(X86 + offsetof(struct x86_cpu, fpu.upper));
		END();
		c32(0); lset(L_YF);
		END();
		if (!J.yused)			/* so that L_YF is looked after */
			J.yused = j_local_used[L_Y0] = 1;
		J.yzero = 0xffff;
		return true;

	/* moves */
	case V1(0x10): case V1(0x28): case V1(0x6f): case V1(0xf0): case V2(0x2a):
		if (op == V1(0x10) && pp > 1)
			break;
		if (!l) {
			xrm(16); xset(reg); upper_zero(reg);
			return true;
		}
		rm2(s);
		for (h = 0; h < 2; h++)
			vget(s[h]), vset(half_of(reg, h));
		upper_used();
		return true;
	case V1(0x11): case V1(0x29): case V1(0x2b): case V1(0x7f): case V1(0xe7):
		if (op == V1(0x11) && pp > 1) {
			J.i = &t;
			if (mem)
				return sse_0f(0x11, pp);
			/* the destination is in r/m */
			J.vget[0] = L_X0 + v;
			J.vset[0] = L_X0 + i->rm;
			t.reg = 16;
			t.rm = reg;
			if (!sse_0f(0x10, pp))
				return false;
			upper_zero(i->rm);
			return true;
		}
		if (!mem) {
			xget(reg); xset(i->rm);
			if (l)
				yget(reg), yset(i->rm), upper_used();
			else
				upper_zero(i->rm);
			return true;
		}
		ea();
		if (l) {
			J.xused |= 1u << reg;
			J.yused |= 1u << reg;
			vstore2(L_X0 + reg, L_Y0 + reg);
		} else {
			J.xused |= 1u << reg;
			vstore(16, L_X0 + reg);
		}
		return true;
	case V1(0xd6):
		J.i = &t;
		if (!sse_0f(0xd6, 1))
			return false;
		if (!mem)
			upper_zero(i->rm);
		return true;
	case V1(0x7e):
		if (pp == 2)
			break;
		/* fall through */
	case V1(0x13): case V1(0x17): case V1(0x2c) ... V1(0x2f): case V1(0xc5):
	case V3(0x14) ... V3(0x17): case V3(0x61): case V3(0x63):
		J.i = &t;			/* no vector is written */
		return sse_any(t.op, pp);
	case V1(0xae): case V1(0xf7): case V2(0x13): case V3(0x1d): case V3(0x60): case V3(0x62):
		return false;

	case V1(0x50):
	case V1(0xd7):
		k = op == V1(0xd7) ? 100 : pp ? 196 : 164;
		xget(i->rm); SIMD(k);
		if (l) {
			yget(i->rm); SIMD(k); c32(op == V1(0xd7) ? 16 : pp ? 2 : 4); O(I32_SHL); O(I32_OR);
		}
		reg_set(reg, 2);
		return true;

	case V1(0x71): case V1(0x72): case V1(0x73):
		t.rm = 16;
		for (h = 0; h <= l; h++) {
			J.i = &t;
			J.vget[0] = half_of(i->rm, h);
			J.vset[0] = half_of(v, h);
			if (!sse_0f(op & 0xff, 1))
				return false;
		}
		reg = v;
		goto done;

	case V1(0xd1): case V1(0xd2): case V1(0xd3): case V1(0xe1): case V1(0xe2): case V1(0xf1): case V1(0xf2): case V1(0xf3):
		xrm(16); lset(L_U0);		/* one count for both halves */
		s[0] = s[1] = L_U0;
		goto each;

	case V1(0x5a):
	case V1(0xe6):
		if (!l || (op == V1(0x5a) && pp > 1))
			break;
		if (op == V1(0x5a) ? pp : pp != 2) {		/* to half the size */
			rm2(s);
			for (h = 0; h < 2; h++) {
				t.reg = 16; t.rm = 17; t.mod3 = 1;
				J.i = &t;
				J.vget[0] = J.vset[0] = L_U0 + h;
				J.vget[1] = s[h];
				if (!sse_0f(op & 0xff, pp))
					return false;
			}
			lget(L_U0); lget(L_U1); vshuf2(8, (const u8[]){ 0, 2 }); xset(reg);
			upper_zero(reg);
			return true;
		}
		n = 8;
		goto widen;
	case V2(0x20) ... V2(0x25): case V2(0x30) ... V2(0x35): {
		static const u8 part[6] = { 8, 4, 2, 8, 4, 8 };		/* bytes for one half */

		n = part[op & 7];
		if (!l)
			break;
widen:
		xrm(n * 2); lset(L_U0);
		lget(L_U0); lget(L_U0);
		{
			u8 b[16];

			for (k = 0; k < 16; k++)
				b[k] = (k + n) & 15;
			shuffle(b);
		}
		lset(L_U1);
		s[0] = L_U0;
		s[1] = L_U1;
		goto each;
	}

	case V1(0xc2):
		J.uses_fp = true;
		if (pp < 2 && l) {
			rm2(s);
		} else if (mem) {
			ea(); vload(pp < 2 ? 16 : pp == 2 ? 4 : 8); lset(L_U0);
			s[0] = L_U0;
		} else {
			s[0] = L_X0 + i->rm;
		}
		if (pp > 1) {
			xget(v); vcmp(pp == 3, imm, L_X0 + v, s[0]);
			if (pp == 3)
				lane(29, 0), lane(30, 0);
			else
				lane(27, 0), lane(28, 0);
			xset(reg);
			upper_zero(reg);
			return true;
		}
		for (h = 0; h <= l; h++)
			vcmp(pp, imm, half_of(v, h), s[h]), vset(half_of(reg, h));
		goto done;

	case V2(0x0c): case V2(0x0d):
		if (l)
			rm2(s);
		else
			xrm(16), lset(L_U0), s[0] = L_U0;
		for (h = 0; h <= l; h++) {	/* the indices become those of bytes */
			vget(half_of(v, h));
			vget(s[h]);
			if (op == V2(0x0c)) {
				vconst2(0x0000000300000003ULL); SIMD(78);
				vconst2(0x0404040404040404ULL); SIMD(181);
				vconst2(0x0302010003020100ULL); SIMD(174);
			} else {
				c32(1); SIMD(205); vconst2(1); SIMD(78);
				vconst2(0x0808080808080808ULL); SIMD(213);
				vconst2(0x0706050403020100ULL); SIMD(206);
			}
			SIMD(14);
			vset(half_of(reg, h));
		}
		goto done;
	case V2(0x0e): case V2(0x0f): case V2(0x17):
		if (l)
			rm2(s);
		else
			xrm(16), lset(L_U0), s[0] = L_U0;
		if (!J.live)
			return true;
		for (k = 0; k < 2; k++) {	/* ZF, then CF */
			c32(0); c32(k ? FL_CF : FL_ZF);
			for (h = 0; h <= l; h++) {
				vget(s[h]); vget(half_of(reg, h)); SIMD(k ? 79 : 78);
				if (h)
					SIMD(80);
			}
			if (op != V2(0x17))
				vconst2(op == V2(0x0e) ? 0x8000000080000000ULL : 1ULL << 63), SIMD(78);
			SIMD(83); O(SELECT);
		}
		O(I32_OR);
		flags_word();
		return true;
	case V2(0x16): case V2(0x36):
		rm2(s);
		for (h = 0; h < 2; h++) {
			vget(half_of(v, h));
			vconst2(0x0000000700000007ULL); SIMD(78);
			vconst2(0x0404040404040404ULL); SIMD(181);
			vconst2(0x0302010003020100ULL); SIMD(174); lset(L_V);
			vget(s[0]); lget(L_V); SIMD(14);	/* 0 for bytes that are not in this half */
			vget(s[1]); lget(L_V); vconst2(0x1010101010101010ULL); SIMD(113); SIMD(14);
			SIMD(80);
			if (!h)
				lset(L_U2);
		}
		yset(reg);
		lget(L_U2); xset(reg);
		goto done;
	case V2(0x18): case V2(0x19): case V2(0x58): case V2(0x59): case V2(0x78): case V2(0x79):
		k = op == V2(0x78) ? 0 : op == V2(0x79) ? 1 : op == V2(0x18) || op == V2(0x58) ? 2 : 3;
		if (!mem) {
			static const u8 zero[16];

			xget(i->rm); lset(L_V); lget(L_V); lget(L_V); vshuf2(1 << k, zero);
		} else {
			ea(); mload(k);
			if (x86_simd) {
				SIMD(15 + k);		/* splat */
			} else {
				ext(k);
				if (k < 3) {
					c64(lanes(8 << k, 1)); O(I64_MUL);
				}
				ltee(L_T); lget(L_T);
			}
		}
		ltee(L_V); xset(reg);
		if (l)
			lget(L_V), yset(reg);
		goto done;
	case V2(0x1a): case V2(0x5a):
		ea(); vload(16); lset(L_V);
		lget(L_V); xset(reg); lget(L_V); yset(reg);
		goto done;
	case V2(0x45): case V2(0x46): case V2(0x47):
		if (l)
			rm2(s);
		else
			xrm(16), lset(L_U0), s[0] = L_U0;
		for (h = 0; h <= l; h++)
			lane_shift(op & 0xff, i->lsz, half_of(v, h), s[h]), vset(half_of(reg, h));
		goto done;

	case V3(0x00): case V3(0x01):
		rm2(s);
		for (h = 0; h < 2; h++, imm >>= 4) {
			vget(s[0]); vget(s[1]); vshuf2(8, (const u8[]){ imm & 3, imm >> 2 & 3 });
			if (!h)
				lset(L_U2);
		}
		yset(reg);
		lget(L_U2); xset(reg);
		goto done;
	case V3(0x02): case V3(0x04): case V3(0x05):
		if (l)
			rm2(s);
		else
			xrm(16), lset(L_U0), s[0] = L_U0;
		for (h = 0; h <= l; h++) {
			vget(op == V3(0x02) ? half_of(v, h) : s[h]); vget(s[h]);
			if (op == V3(0x02))
				k = imm >> 4 * h, vshuf2(4, (const u8[]){ k & 1 ? 4 : 0, k & 2 ? 5 : 1, k & 4 ? 6 : 2, k & 8 ? 7 : 3 });
			else if (op == V3(0x04))
				vshuf2(4, (const u8[]){ imm & 3, imm >> 2 & 3, imm >> 4 & 3, imm >> 6 });
			else
				k = imm >> 2 * h, vshuf2(8, (const u8[]){ k & 1, k >> 1 & 1 });
			vset(half_of(reg, h));
		}
		goto done;
	case V3(0x06): case V3(0x46):
		rm2(s);
		for (h = 0; h < 2; h++, imm >>= 4) {
			if (imm & 8)
				vzero();
			else
				vget(imm & 2 ? s[imm & 1] : half_of(v, imm & 1));
			if (!h)
				lset(L_U2);
		}
		yset(reg);
		lget(L_U2); xset(reg);
		goto done;
	case V3(0x18): case V3(0x38):
		xrm(16); lset(L_V);
		for (h = 0; h < 2; h++)
			vget((imm & 1) == h ? L_V : half_of(v, h)), vset(half_of(reg, h));
		goto done;
	case V3(0x19): case V3(0x39):
		if (mem) {
			ea(); vget(half_of(reg, imm & 1)); lset(L_V); vstore(16, L_V);
			return true;
		}
		vget(half_of(reg, imm & 1)); xset(i->rm);
		upper_zero(i->rm);
		return true;
	case V3(0x4a): case V3(0x4b): case V3(0x4c):
		if (l)
			rm2(s);
		else
			xrm(16), lset(L_U0), s[0] = L_U0;
		n = imm >> 4 & (J.m32 ? 7 : 15);
		for (h = 0; h <= l; h++) {
			vget(s[h]); vget(half_of(v, h)); sign_mask(half_of(n, h), op == V3(0x4a) ? 4 : op == V3(0x4b) ? 8 : 1); SIMD(82);
			vset(half_of(reg, h));
		}
		goto done;

	case V1(0x57): case V1(0xef):
		if (!mem && i->rm == v) {
			vzero(); xset(reg);
			upper_zero(reg);
			return true;
		}
		break;
	}

	/* scalars do not care about L */
	if ((op >= V1(0x51) && op <= V1(0x5f) && pp > 1 && op != V1(0x5b)) || op == V1(0x10) || op == V1(0x2a) || op == V3(0x0a) || op == V3(0x0b))
		l = 0;
	if (!l) {
		J.vget[0] = L_X0 + v;
		J.vset[0] = L_X0 + reg;
		t.reg = 16;
		J.i = &t;
		if (!sse_any(t.op, pp))
			return false;
		goto done;
	}
	rm2(s);
each:
	t.reg = 16;
	t.rm = 17;
	t.mod3 = 1;
	for (h = 0; h <= l; h++) {
		J.i = &t;
		J.vget[0] = half_of(v, h);
		J.vset[0] = half_of(reg, h);
		J.vget[1] = s[h];
		if (h) {
			/* immediates that have bits for each half */
			if (op == V3(0x0c))
				t.imm = imm >> 4;
			else if (op == V3(0x0d) || (op == V1(0xc6) && pp == 1))
				t.imm = imm >> 2;
			else if (op == V3(0x42))
				t.imm = imm >> 3;
		}
		if (!sse_any(t.op, pp))
			return false;
	}
done:
	if (l)
		upper_used();
	else
		upper_zero(reg);
	return true;
}
