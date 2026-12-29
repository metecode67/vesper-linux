// SPDX-License-Identifier: GPL-2.0
/* Translation of single instructions to WebAssembly. */
#include "jit.h"

/* ---------------------------------------------------------- registers */

static void rget(u32 r)
{
	J.used |= 1u << r;
	lget(L_R0 + r);
}
static void rset(u32 r)
{
	J.used |= 1u << r;
	J.written |= 1u << r;
	lset(L_R0 + r);
}
static void yget(u32 r)
{
	J.yused |= 1u << r;
	lget(L_Y0 + r);
}
static void yset(u32 r)
{
	J.yused |= 1u << r;
	J.ywritten |= 1u << r;
	J.yzero &= ~(1u << r);
	lset(L_Y0 + r);
}
static void xget(u32 r)
{
	if (r > 15)			/* AVX borrows what is here for SSE */
		r = J.vget[r - 16];
	if (r >= L_X0) {
		if (r - L_X0 < 16)
			xget(r - L_X0);
		else if (r - L_Y0 < 16)
			yget(r - L_Y0);
		else
			lget(r);
		return;
	}
	J.xused |= 1u << r;
	lget(L_X0 + r);
}
static void xset(u32 r)
{
	if (r > 15) {
		u32 l = J.vset[r - 16];

		J.vget[r - 16] = l;	/* from now on it is that one */
		if (l - L_X0 < 16)
			xset(l - L_X0);
		else if (l - L_Y0 < 16)
			yset(l - L_Y0);
		else
			lset(l);
		return;
	}
	J.xused |= 1u << r;
	J.xwritten |= 1u << r;
	lset(L_X0 + r);
	r = ~(1u << r);
	J.zs &= r;
	J.zd &= r;
	J.zps &= r;
	J.zpd &= r;
}

/* put the carry in its place if inc or dec have left that for later; the epilogue does it last, so the first pass knows that H_COND is used */
static void settle(void)
{
	if (!J.lazy)
		return;
	lget(L_CCOP); c32(LAZY_CF); O(I32_AND);
	j_hint(0); IF();
	lget(L_OOP); lget(L_OD); lget(L_OS); c32(2); call(H_COND); O(I64_EXT_U); lset(L_CCS);
	lget(L_CCOP); c32(LAZY_CF - 1); O(I32_AND); lset(L_CCOP);
	END();
}

/* [address in x86] <-> a vector */
static void vec_store(u32 at, u32 l)
{
	if (x86_simd) {
		c32(0); lget(l); O(0xfd); ULEB(11); O(4); ULEB(X86 + at);
	} else {
		c32(0); half(0x20, l, 0); O(I64_STORE); O(3); ULEB(X86 + at);
		c32(0); half(0x20, l, 1); O(I64_STORE); O(3); ULEB(X86 + at + 8);
	}
}
static void vec_load(u32 at)
{
	if (x86_simd) {
		c32(0); O(0xfd); ULEB(0); O(4); ULEB(X86 + at);
	} else {
		ldx64(at); ldx64(at + 8);
	}
}
/* As long as L_YF is 0, all upper halves are zero, the locals and those in memory. */
static void yspill(void)
{
	u32 k;

	if (!J.yused)
		return;
	lget(L_YF);
	IF();
	for (k = 0; k < 16; k++)
		if (J.ywritten >> k & 1)
			vec_store(offsetof(struct x86_cpu, fpu.ymmh[k]), L_Y0 + k);
	c32(0); c32(1); O(I32_STORE); O(2); ULEB(X86 + offsetof(struct x86_cpu, fpu.upper));
	END();
}
static void yreload(void)
{
	u32 k;

	if (!J.yused)
		return;
	ldx32(offsetof(struct x86_cpu, fpu.upper)); ltee(L_YF);
	IF();
	for (k = 0; k < 16; k++)
		if (J.yused >> k & 1) {
			vec_load(offsetof(struct x86_cpu, fpu.ymmh[k])); lset(L_Y0 + k);
		}
	END();
}

void j_spill(void)
{
	u32 k;

	settle();
	for (k = 0; k < 16; k++)
		if (J.written >> k & 1) {
			c32(0); lget(L_R0 + k); O(I64_STORE); O(3); ULEB(X86 + offsetof(struct x86_cpu, r[k]));
		}
	for (k = 0; k < 16; k++)
		if (J.xwritten >> k & 1) {
			u32 at = X86 + offsetof(struct x86_cpu, fpu.xmm[k]);

			if (x86_simd) {
				c32(0); lget(L_X0 + k); O(0xfd); ULEB(11); O(4); ULEB(at);
			} else {
				c32(0); half(0x20, L_X0 + k, 0); O(I64_STORE); O(3); ULEB(at);
				c32(0); half(0x20, L_X0 + k, 1); O(I64_STORE); O(3); ULEB(at + 8);
			}
		}
	yspill();
	c32(0); lget(L_CCD); O(I64_STORE); O(3); ULEB(X86 + offsetof(struct x86_cpu, cc_dst));
	c32(0); lget(L_CCS); O(I64_STORE); O(3); ULEB(X86 + offsetof(struct x86_cpu, cc_src));
	c32(0); lget(L_CCOP); O(I32_STORE); O(2); ULEB(X86 + offsetof(struct x86_cpu, cc_op));
	c32(0); lget(L_BUD); O(I32_STORE); O(2); ULEB(X86 + offsetof(struct x86_cpu, budget));
}
void j_reload(void)
{
	u32 k;

	for (k = 0; k < 16; k++)
		if (J.used >> k & 1) {
			ldx64(offsetof(struct x86_cpu, r[k])); lset(L_R0 + k);
		}
	for (k = 0; k < 16; k++)
		if (J.xused >> k & 1) {
			u32 at = X86 + offsetof(struct x86_cpu, fpu.xmm[k]);

			if (x86_simd) {
				c32(0); O(0xfd); ULEB(0); O(4); ULEB(at);
			} else {
				c32(0); O(I64_LOAD); O(3); ULEB(at);
				c32(0); O(I64_LOAD); O(3); ULEB(at + 8);
			}
			lset(L_X0 + k);
		}
	yreload();
	ldx64(offsetof(struct x86_cpu, cc_dst)); lset(L_CCD);
	ldx64(offsetof(struct x86_cpu, cc_src)); lset(L_CCS);
	ldx32(offsetof(struct x86_cpu, cc_op)); lset(L_CCOP);
	ldx32(offsetof(struct x86_cpu, budget)); lset(L_BUD);
}

/*
 * Values on the wasm stack: i64 for 64-bit operands, otherwise i32; 8 and
 * 16-bit values are zero-extended unless noted.
 */
static u8 T(u32 lsz) { return lsz == 3 ? TI64 : TI32; }
/* pick the opcode for the operand size; i64 numeric opcodes follow the i32 ones */
static void op_(u32 op32, u32 op64, u32 lsz) { O(lsz == 3 ? op64 : op32); }
#define OP(name, lsz) op_(I32_##name, I64_##name, lsz)
static void cT(s64 v, u32 lsz) { if (lsz == 3) c64(v); else c32((s32)v); }
static void ext(u32 lsz) { if (lsz != 3) O(I64_EXT_U); }	/* to i64 */
static u32 LA(u32 lsz) { return lsz == 3 ? L_A : L_A32; }
static u32 LB(u32 lsz) { return lsz == 3 ? L_B : L_B32; }
static u32 LT(u32 lsz) { return lsz == 3 ? L_T : L_T32; }
static void clean(u32 lsz)
{
	if (lsz == 0) {
		c32(0xff); O(I32_AND);
	} else if (lsz == 1) {
		c32(0xffff); O(I32_AND);
	}
}
/* sign-extend an i32 holding a narrow value; nothing for 32 and 64 bits */
static void sx(u32 lsz)
{
	if (lsz == 0)
		O(I32_EXT8_S);
	else if (lsz == 1)
		O(I32_EXT16_S);
}

static bool hi8(u32 r, u32 lsz) { return lsz == 0 && !J.i->rex && r >= 4 && r < 8; }

static void reg_get(u32 r, u32 lsz)
{
	if (hi8(r, lsz)) {
		rget(r - 4); O(I32_WRAP);
		c32(8); O(I32_SHR_U); c32(0xff); O(I32_AND);
		return;
	}
	rget(r);
	if (lsz != 3) {
		O(I32_WRAP);
		clean(lsz);
	}
}
/* pops a value (upper bits of narrow ones may be garbage) */
static void reg_set(u32 r, u32 lsz)
{
	switch (lsz) {
	case 3:
		rset(r);
		break;
	case 2:
		O(I64_EXT_U);
		rset(r);
		break;
	case 1:
		c32(0xffff); O(I32_AND); O(I64_EXT_U);
		rget(r); c64(~0xffffLL); O(I64_AND); O(I64_OR);
		rset(r);
		break;
	default:
		c32(0xff); O(I32_AND); O(I64_EXT_U);
		if (hi8(r, lsz)) {
			c64(8); O(I64_SHL);
			rget(r - 4); c64(~0xff00LL); O(I64_AND); O(I64_OR);
			rset(r - 4);
		} else {
			rget(r); c64(~0xffLL); O(I64_AND); O(I64_OR);
			rset(r);
		}
	}
}

/* ------------------------------------------------------------- memory */

static void cur_rip(void)
{
	lget(L_PC0); c64(J.off); O(I64_ADD); lset(L_RIP);
}
static void fleave(void);
static u64 fstate(void);
/* leave for good at this instruction; a helper has set exc */
static void leave_here(void)
{
	fleave();
	c32(J.off); lset(L_FO);
	j_br_fault();
}
/* let the interpreter have this instruction (rare or illegal operands) */
static void step_here(void)
{
	c32(0); c32(EXIT_STEP); O(I32_STORE); O(2); ULEB(X86 + offsetof(struct x86_cpu, exc));
	leave_here();
}
static void step_if(void)		/* pops a condition */
{
	IF();
	step_here();
	END();
}
/* a helper that may fault; exc is on top of what it returns */
static void leave_if(void)		/* pops exc; L_FO is set */
{
	if (!fstate()) {
		j_br_if_fault();
		return;
	}
	j_hint(0); IF();
	fleave();
	j_br_fault();
	END();
}
static void call_exc(u32 h)
{
	c32(J.off); lset(L_FO);
	call(h);
	leave_if();
}

static void ea_noseg(void)
{
	const struct x86_insn *i = J.i;
	bool have = true;
	s64 disp = i->disp;

	if (i->base >= 0) {
		rget(i->base);
	} else if (i->base == BASE_RIP) {
		lget(L_PC0);
		disp += J.next;
	} else {
		have = false;
	}
	if (i->index >= 0) {
		rget(i->index);
		if (i->scale) {
			c64(i->scale); O(I64_SHL);
		}
		if (have)
			O(I64_ADD);
		have = true;
	}
	if (!have) {
		c64(disp);
	} else if (disp) {
		c64(disp); O(I64_ADD);
	}
	if (i->pfx & (P_A32 | P_A16)) {
		c64(i->pfx & P_A16 ? 0xffff : 0xffffffffLL); O(I64_AND);
	}
}
static void ea(void)			/* address of the r/m operand -> L_VA */
{
	ea_noseg();
	/* not Java's look at whether there is room for more, 80 KB further down, at the start of each method */
	J.stack = !J.i->seg && J.i->index < 0 && (J.i->base == RSP || (J.i->base == RBP && J.frame)) && J.i->disp > -4096 && J.i->disp < 8192;
	if (J.i->seg) {
		ldx64(J.i->seg == 1 ? offsetof(struct x86_cpu, fs_base) : offsetof(struct x86_cpu, gs_base));
		O(I64_ADD);
		if (J.m32) {
			c64(0xffffffffLL); O(I64_AND);
		}
	}
	lset(L_VA);
}

/* pushes: does the TLB have the page(s) of L_VA .. + size? */
static void tlb(u32 tab, u32 size)
{
	lget(L_VA); lget(L_VA); O(I32_WRAP); c32(8); O(I32_SHR_U); c32((TLB_SIZE - 1) << 4); O(I32_AND); ltee(L_TI);
	O(I64_LOAD); O(3); ULEB(X86 + tab);
	O(I64_SUB); c64(4096 - size); O(I64_LE_U);
}
#define TLB_R offsetof(struct x86_cpu, tlb_r)
#define TLB_W offsetof(struct x86_cpu, tlb_w)
static void host(u32 tab)		/* pushes the host address after a hit */
{
	lget(L_VA); O(I32_WRAP);
	lget(L_TI); O(I32_LOAD); O(2); ULEB(X86 + tab + 8);
	O(I32_ADD);
}
static void raw_load(u32 lsz)
{
	static const u8 op[4] = { I32_LOAD8_U, I32_LOAD16_U, I32_LOAD, I64_LOAD };

	O(op[lsz]); O(0); O(0);
}
static void raw_store(u32 lsz)
{
	static const u8 op[4] = { I32_STORE8, I32_STORE16, I32_STORE, I64_STORE };

	O(op[lsz]); O(0); O(0);
}

/* pushes: is the access within the stack page we know? */
static void on_stack_page(u32 size)
{
	/* L_VA - page <= 4096 - size, unsigned */
	lget(L_VA); lget(L_STAG); O(I64_SUB); c64(4096 - size); O(I64_LE_U);
}
static void stack_host(void)
{
	lget(L_VA); O(I32_WRAP); lget(L_SADD); O(I32_ADD);
}

static void mload(u32 lsz)		/* [L_VA] -> stack */
{
	if (J.stack) {
		on_stack_page(1 << lsz);
		j_hint(1); IFT(T(lsz));
		stack_host();
		raw_load(lsz);
		ELSE();
		lget(L_VA); c32(1 << lsz); call_exc(W_LDS);
		lset(L_SADD); lset(L_STAG);
		if (lsz != 3)
			O(I32_WRAP);
		END();
		return;
	}
	tlb(TLB_R, 1 << lsz);
	j_hint(1); IFT(T(lsz));
	host(TLB_R);
	raw_load(lsz);
	ELSE();
	lget(L_VA); c32(1 << lsz); call_exc(W_LD);
	if (lsz != 3)
		O(I32_WRAP);
	END();
}
static void mstore(u32 lsz, u32 v)	/* local v (of type T) -> [L_VA] */
{
	if (J.stack) {
		on_stack_page(1 << lsz);
		j_hint(1); IF();
		stack_host();
		lget(v);
		raw_store(lsz);
		ELSE();
		lget(L_VA); lget(v); ext(lsz); c32(1 << lsz); call_exc(W_STS);
		lset(L_SADD); lset(L_STAG);
		END();
		return;
	}
	tlb(TLB_W, 1 << lsz);
	j_hint(1); IF();
	host(TLB_W);
	lget(v);
	raw_store(lsz);
	ELSE();
	lget(L_VA); lget(v); ext(lsz); c32(1 << lsz); call_exc(W_ST);
	END();
}
/* host address for read-modify-write -> L_HA */
static void mptr(u32 lsz)
{
	if (J.stack)
		on_stack_page(1 << lsz);
	else
		tlb(TLB_W, 1 << lsz);
	j_hint(1); IFT(TI32);
	if (J.stack)
		stack_host();
	else
		host(TLB_W);
	ELSE();
	c32(J.off); lset(L_FO);
	lget(L_VA); c32(1 << lsz); call(H_WPTR); ltee(L_HA); O(I32_EQZ);
	leave_if();
	lget(L_HA);
	END();
	lset(L_HA);
}

static void rm_get(u32 lsz)		/* r/m operand -> stack */
{
	if (J.i->mod3) {
		reg_get(J.i->rm, lsz);
	} else {
		ea();
		mload(lsz);
	}
}
/* read-modify-write: get, compute, then put from a local */
static void rmw_get(u32 lsz)
{
	if (J.i->mod3) {
		reg_get(J.i->rm, lsz);
	} else {
		ea();
		mptr(lsz);
		lget(L_HA);
		raw_load(lsz);
	}
}
static void rmw_put(u32 lsz, u32 v)
{
	if (J.i->mod3) {
		lget(v);
		reg_set(J.i->rm, lsz);
	} else {
		lget(L_HA);
		lget(v);
		raw_store(lsz);
	}
}

/* rsp or another register + n -> stack */
static void sp_plus(u32 r, s32 n)
{
	rget(r); c64(n); O(I64_ADD);
	if (J.m32) {
		c64(0xffffffffLL); O(I64_AND);
	}
}
static void push(u32 v)			/* 64-bit local, a slot of the mode's size */
{
	sp_plus(RSP, J.m32 ? -4 : -8); lset(L_VA);
	J.stack = true;
	if (J.m32) {
		lget(v); O(I32_WRAP); lset(L_T32);
		mstore(2, L_T32);
	} else {
		mstore(3, v);
	}
	lget(L_VA); rset(RSP);
}
/* the slot at L_VA -> stack, as i64 */
static void slot_load(void)
{
	J.stack = true;
	if (J.m32) {
		mload(2); O(I64_EXT_U);
	} else {
		mload(3);
	}
}
/* what was a code address in memory gets the tag of its mode */
static void code_tag(void)
{
	if (J.m32) {
		c64(X86_M32); O(I64_OR);
	}
}
static void rm_code(void)		/* r/m operand of an indirect jump -> stack */
{
	rm_get(J.m32 ? 2 : 3);
	if (J.m32)
		O(I64_EXT_U);
	code_tag();
}

/* -------------------------------------------------------------- flags */

static void set_kind(u32 kind, u32 lsz)
{
	J.kind = kind;
	J.lsz = lsz;
	c32(CC(kind, lsz)); lset(L_CCOP);
}
/* result and source are in locals of type T */
static void flags(u32 kind, u32 lsz, u32 dst, u32 src)
{
	if (!J.live)
		return;
	lget(dst); ext(lsz); lset(L_CCD);
	if (src) {
		lget(src); ext(lsz); lset(L_CCS);
	}
	set_kind(kind, lsz);
}
/* pops an i32 with the flag bits */
static void flags_word(void)
{
	O(I64_EXT_U); lset(L_CCS);
	set_kind(CC_FLAGS, 0);
}

static void dst_T(u32 lsz)		/* cc_dst as a value of the operand size */
{
	lget(L_CCD);
	if (lsz != 3)
		O(I32_WRAP);
}
static void src_T(u32 lsz, u32 l)
{
	lget(l);
	if (lsz != 3)
		O(I32_WRAP);
}
static void not_(void) { O(I32_EQZ); }

void j_cond(u32 cc)
{
	u32 neg = cc & 1, k = cc >> 1, z = J.lsz;

	switch (J.kind) {
	case CC_SUB:
		if (k == 0 || k == 5)
			break;
		if (k == 2) {
			dst_T(z); OP(EQZ, z);
		} else if (k == 4) {
			dst_T(z); sx(z); cT(0, z); OP(LT_S, z);
		} else {
			src_T(z, L_FA);
			if (k >= 6)
				sx(z);
			src_T(z, L_CCS);
			if (k >= 6)
				sx(z);
			if (k == 1)
				OP(LT_U, z);
			else if (k == 3)
				OP(LE_U, z);
			else if (k == 6)
				OP(LT_S, z);
			else
				OP(LE_S, z);
		}
		goto out;
	case CC_LOGIC:
		if (k == 0 || k == 1) {
			c32(neg);
			return;
		}
		if (k == 2 || k == 3) {
			dst_T(z); OP(EQZ, z);
		} else if (k == 4 || k == 6) {
			dst_T(z); sx(z); cT(0, z); OP(LT_S, z);
		} else if (k == 7) {
			dst_T(z); sx(z); cT(0, z); OP(LE_S, z);
		} else {
			lget(L_CCD); O(I32_WRAP); c32(0xff); O(I32_AND); O(I32_POPCNT); c32(1); O(I32_AND); not_();
		}
		goto out;
	case CC_ADD:
		if (k == 1) {
			dst_T(z); src_T(z, L_CCS); OP(LT_U, z);
			goto out;
		}
		/* fall through */
	case CC_INC: case CC_DEC: case CC_SHL: case CC_SAR:
		if (k == 1 && (J.kind == CC_INC || J.kind == CC_DEC)) {
			settle();
			lget(L_CCS); O(I32_WRAP); c32(1); O(I32_AND);
			goto out;
		}
		if (k == 2) {
			dst_T(z); OP(EQZ, z);
			goto out;
		}
		if (k == 4) {
			dst_T(z); sx(z); cT(0, z); OP(LT_S, z);
			goto out;
		}
		break;
	case CC_FLAGS:
		lget(L_CCS); O(I32_WRAP);
		switch (k) {
		case 0: c32(FL_OF); O(I32_AND); break;
		case 1: c32(FL_CF); O(I32_AND); break;
		case 2: c32(FL_ZF); O(I32_AND); break;
		case 3: c32(FL_CF | FL_ZF); O(I32_AND); break;
		case 4: c32(FL_SF); O(I32_AND); break;
		case 5: c32(FL_PF); O(I32_AND); break;
		default:	/* SF != OF, or ZF */
			ltee(L_T32); c32(4); O(I32_SHR_U); lget(L_T32); O(I32_XOR); c32(FL_SF); O(I32_AND);
			if (k == 7) {
				lget(L_T32); c32(FL_ZF); O(I32_AND); O(I32_OR);
			}
		}
		if (neg)
			not_();
		else
			not_(), not_();
		return;
	case K_FCMP64:
	case K_FCMP32: {
		u32 d = J.kind == K_FCMP64, x = d ? L_FX : L_GX, y = d ? L_FY : L_GY;
#define FC(op) O(d ? F64_##op : F32_##op)
		switch (k) {
		case 1:			/* below or unordered */
			lget(x); lget(y); FC(GE); not_();
			goto out;
		case 3:			/* below, equal or unordered */
			lget(x); lget(y); FC(GT); not_();
			goto out;
		case 2:			/* equal or unordered */
			lget(x); lget(y); FC(LT); lget(x); lget(y); FC(GT); O(I32_OR); not_();
			goto out;
		case 5:
			lget(x); lget(x); FC(NE); lget(y); lget(y); FC(NE); O(I32_OR);
			goto out;
		}
		break;
	}
	}
	settle();
	lget(L_CCOP); lget(L_CCD); lget(L_CCS); c32(cc); call(H_COND);
	return;
out:
	if (neg)
		not_();
}

/* pushes the carry flag as i32 */
static void carry(void) { j_cond(2); }

/* For inc and dec: L_CCOP becomes op, the carry stays what it was. */
static void keep_carry(u32 op)
{
	switch (J.kind) {
	case CC_ADD: case CC_SUB: case CC_LOGIC: case CC_FLAGS: case K_FCMP32: case K_FCMP64:	/* that is quick */
		carry(); O(I64_EXT_U); lset(L_CCS);
		c32(op); lset(L_CCOP);
		return;
	case CC_INC: case CC_DEC:
		break;
	default:
		lget(L_CCOP); c32(LAZY_CF - 1); O(I32_AND); c32(CC(CC_INC, 0)); O(I32_SUB); c32(CC(2, 0)); O(I32_GE_U);
		IF();
		lget(L_CCOP); lset(L_OOP); lget(L_CCD); lset(L_OD); lget(L_CCS); lset(L_OS);
		c32(LAZY_CF); lset(L_CCOP);
		END();
		J.lazy = true;
	}
	lget(L_CCOP); c32(LAZY_CF); O(I32_AND); c32(op); O(I32_OR); lset(L_CCOP);
}
_Static_assert(CC_DEC == CC_INC + 1, "keep_carry()");

/* ------------------------------------------------- integer operations */

/* operands are in LA and LB; leaves the result in LT; n as in the opcode */
static void alu(u32 n, u32 z)
{
	static const u8 op32[8] = { I32_ADD, I32_OR, I32_ADD, I32_SUB, I32_AND, I32_SUB, I32_XOR, I32_SUB };
	static const u8 op64[8] = { I64_ADD, I64_OR, I64_ADD, I64_SUB, I64_AND, I64_SUB, I64_XOR, I64_SUB };

	if (n == 2 || n == 3) {
		carry(); lset(L_TI);
	}
	lget(LA(z)); lget(LB(z)); op_(op32[n], op64[n], z);
	if (n == 2 || n == 3) {
		lget(L_TI);
		if (z == 3)
			O(I64_EXT_U);
		op_(op32[n], op64[n], z);
	}
	clean(z);
	lset(LT(z));
	if (!J.live)
		return;
	switch (n) {
	case 0:
		flags(CC_ADD, z, LT(z), LB(z));
		break;
	case 2:
	case 3:
		flags(n == 2 ? CC_ADD : CC_SUB, z, LT(z), LB(z));
		lget(L_TI); c32(2); O(I32_SHL); c32(CC(n == 2 ? CC_ADD : CC_SUB, z)); O(I32_ADD); lset(L_CCOP);
		J.kind = K_UNKNOWN;
		break;
	case 5:
	case 7:
		lget(LA(z)); ext(z); lset(L_FA);
		flags(CC_SUB, z, LT(z), LB(z));
		break;
	default:
		flags(CC_LOGIC, z, LT(z), 0);
	}
}

/* rare instructions: the interpreter does them on the spot */
static void fallback(void)
{
	J.zs = J.zd = J.zps = J.zpd = 0;
	j_x87_flush();
	cur_rip();
	c32(0); lget(L_RIP); O(I64_STORE); O(3); ULEB(X86 + offsetof(struct x86_cpu, rip));
	j_spill();
	c32(J.insns + (J.i - J.insn0) * sizeof(struct x86_insn)); call(H_EXEC);
	IF();
	O(0x0f);			/* memory holds the state already */
	END();
	j_reload();
	J.kind = K_UNKNOWN;
	J.yzero = 0;
}

static void set_cc_when(u32 cond_local)	/* begins "if (cond)" around flag updates */
{
	lget(cond_local);
	IF();
}

static void shift_op(u32 n, u32 z)
{
	u32 op = J.i->op, mask = z == 3 ? 63 : 31;
	bool cl = op == 0xd2 || op == 0xd3;
	u32 cnt = op < 0xd0 ? J.i->imm & mask : 1;

	if (n == 6)
		n = 4;
	if (n == 2 || n == 3 || (n < 2 && z < 2 && (J.live & (B_CF | B_OF))) || (n < 2 && z == 0) || (n < 2 && z == 1 && cl)) {
		fallback();
		return;
	}
	if (!cl && !cnt) {		/* only zero-extends */
		if (z == 2 && J.i->mod3) {
			reg_get(J.i->rm, 2);
			reg_set(J.i->rm, 2);
		} else if (!J.i->mod3) {
			fallback();
		}
		return;
	}
	rmw_get(z);
	if (n == 7)
		sx(z);
	lset(LA(z));
	if (cl) {
		rget(RCX); O(I32_WRAP); c32(mask); O(I32_AND); lset(L_TI);
	}
#define COUNT(minus) do {							\
	if (cl) {								\
		lget(L_TI);							\
		if (minus) { c32(minus); O(I32_SUB); }				\
		if (z == 3) O(I64_EXT_U);					\
	} else cT(cnt - (minus), z);						\
} while (0)
	if (n < 2) {
		if (z == 1) {
			u32 r = n ? 16 - (cnt & 15) : cnt & 15;

			lget(L_A32); c32(r & 15); O(I32_SHL);
			lget(L_A32); c32((16 - r) & 15); O(I32_SHR_U); O(I32_OR);
			clean(1);
		} else {
			lget(LA(z)); COUNT(0);
			if (n)
				OP(ROTR, z);
			else
				OP(ROTL, z);
		}
		lset(LT(z));
		if (z >= 2 && J.live & (B_CF | B_OF)) {		/* the other flags stay */
			u32 top = z == 3 ? 63 : 31;

			if (cl)
				set_cc_when(L_TI);
			settle();
			lget(L_CCOP); lget(L_CCD); lget(L_CCS); call(H_FLAGS); c32(~(FL_CF | FL_OF)); O(I32_AND);
			if (n) {		/* ror: CF is the top bit, OF whether it differs from the next */
				lget(LT(z)); cT(top, z); OP(SHR_U, z); if (z == 3) O(I32_WRAP);
				O(I32_OR);
				lget(LT(z)); lget(LT(z)); cT(1, z); OP(SHL, z); OP(XOR, z);
			} else {
				lget(LT(z)); if (z == 3) O(I32_WRAP);
				c32(1); O(I32_AND); O(I32_OR);
				lget(LT(z)); lget(LT(z)); cT(top, z); OP(SHL, z); OP(XOR, z);
			}
			cT(top, z); OP(SHR_U, z); if (z == 3) O(I32_WRAP);
			c32(11); O(I32_SHL); O(I32_OR);
			flags_word();
			if (cl) {
				END();
				J.kind = K_UNKNOWN;
			}
		}
		rmw_put(z, LT(z));
		return;
	}
	lget(LA(z)); COUNT(0);
	if (n == 4)
		OP(SHL, z);
	else if (n == 5)
		OP(SHR_U, z);
	else
		OP(SHR_S, z);
	clean(z);
	lset(LT(z));
	if (J.live) {
		if (cl)
			set_cc_when(L_TI);
		lget(LA(z)); COUNT(1);
		if (n == 4)
			OP(SHL, z);
		else if (n == 5)
			OP(SHR_U, z);
		else
			OP(SHR_S, z);
		ext(z); lset(L_CCS);
		flags(n == 4 ? CC_SHL : CC_SAR, z, LT(z), 0);
		if (cl) {
			END();
			J.kind = K_UNKNOWN;
		}
	}
	rmw_put(z, LT(z));
}

/* high half of L_A * L_B -> stack */
static void umulh(void)
{
	c64(0xffffffffLL); lset(L_M3);
	lget(L_A); lget(L_M3); O(I64_AND); lget(L_B); lget(L_M3); O(I64_AND); O(I64_MUL);
	c64(32); O(I64_SHR_U);
	lget(L_A); c64(32); O(I64_SHR_U); lget(L_B); lget(L_M3); O(I64_AND); O(I64_MUL);
	O(I64_ADD); ltee(L_M1);
	lget(L_M3); O(I64_AND);
	lget(L_A); lget(L_M3); O(I64_AND); lget(L_B); c64(32); O(I64_SHR_U); O(I64_MUL);
	O(I64_ADD); lset(L_M2);
	lget(L_A); c64(32); O(I64_SHR_U); lget(L_B); c64(32); O(I64_SHR_U); O(I64_MUL);
	lget(L_M1); c64(32); O(I64_SHR_U); O(I64_ADD);
	lget(L_M2); c64(32); O(I64_SHR_U); O(I64_ADD);
}
static void smulh(void)
{
	umulh();
	lget(L_A); c64(63); O(I64_SHR_S); lget(L_B); O(I64_AND); O(I64_SUB);
	lget(L_B); c64(63); O(I64_SHR_S); lget(L_A); O(I64_AND); O(I64_SUB);
}

/* LA * LB truncated -> LT, with flags; imul with two or three operands */
static void imul_trunc(u32 z)
{
	if (z == 3) {
		lget(L_A); lget(L_B); O(I64_MUL); lset(L_T);
		if (J.live) {
			smulh(); lget(L_T); c64(63); O(I64_SHR_S); O(I64_NE); O(I64_EXT_U); lset(L_CCS);
			flags(CC_MUL, 3, L_T, 0);
		}
	} else {
		lget(LA(z)); sx(z); O(I64_EXT_S); lget(LB(z)); sx(z); O(I64_EXT_S); O(I64_MUL); ltee(L_M1);
		O(I32_WRAP); clean(z); lset(L_T32);
		if (J.live) {
			lget(L_M1); lget(L_M1); O(z == 2 ? I64_EXT32_S : I64_EXT16_S); O(I64_NE); O(I64_EXT_U); lset(L_CCS);
			flags(CC_MUL, z, L_T32, 0);
		}
	}
}

static void group3(u32 z)
{
	u32 n = J.i->modrm >> 3 & 7;

	switch (n) {
	case 0:
	case 1:
		rm_get(z);
		cT(J.i->imm, z); OP(AND, z); clean(z); lset(LT(z));
		flags(CC_LOGIC, z, LT(z), 0);
		return;
	case 2:
		rmw_get(z);
		cT(-1, z); OP(XOR, z); lset(LT(z));
		rmw_put(z, LT(z));
		return;
	case 3:
		rmw_get(z); lset(LB(z));
		cT(0, z); lget(LB(z)); OP(SUB, z); clean(z); lset(LT(z));
		if (J.live) {
			c64(0); lset(L_FA);
			flags(CC_SUB, z, LT(z), LB(z));
		}
		rmw_put(z, LT(z));
		return;
	}
	if (z < 2) {
		fallback();
		return;
	}
	if (n < 6) {
		rm_get(z);
		if (z == 2) {
			O(n == 4 ? I64_EXT_U : I64_EXT_S);
			rget(RAX); O(I32_WRAP); O(n == 4 ? I64_EXT_U : I64_EXT_S);
			O(I64_MUL); ltee(L_T); O(I32_WRAP); ltee(L_T32); O(I64_EXT_U); rset(RAX);
			lget(L_T); c64(32); O(I64_SHR_U); rset(RDX);
			if (J.live) {
				lget(L_T);
				if (n == 4) {
					c64(32); O(I64_SHR_U);
				} else {
					lget(L_T); O(I64_EXT32_S); O(I64_NE); O(I64_EXT_U);
				}
				lset(L_CCS);
				flags(CC_MUL, 2, L_T32, 0);
			}
		} else {
			lset(L_A);
			rget(RAX); lset(L_B);
			if (n == 4)
				umulh();
			else
				smulh();
			rset(RDX);
			lget(L_A); lget(L_B); O(I64_MUL); ltee(L_T); rset(RAX);
			if (J.live) {
				rget(RDX);
				if (n == 5) {
					lget(L_T); c64(63); O(I64_SHR_S); O(I64_NE); O(I64_EXT_U);
				}
				lset(L_CCS);
				flags(CC_MUL, 3, L_T, 0);
			}
		}
		return;
	}
	/* div, idiv: unusual operands are left to the interpreter */
	rm_get(z);
	if (z == 2) {
		O(n == 6 ? I64_EXT_U : I64_EXT_S); ltee(L_B);
		if (n == 6) {
			O(I64_EQZ); step_if();
		} else {	/* 0 or -1 */
			c64(1); O(I64_ADD); c64(2); O(I64_LT_U); step_if();
		}
		rget(RDX); c64(32); O(I64_SHL); rget(RAX); c64(0xffffffffLL); O(I64_AND); O(I64_OR); ltee(L_A);
		lget(L_B); O(n == 6 ? I64_DIV_U : I64_DIV_S); lset(L_T);
		if (n == 6) {
			lget(L_T); c64(32); O(I64_SHR_U); c64(0); O(I64_NE); step_if();
		} else {
			lget(L_T); lget(L_T); O(I64_EXT32_S); O(I64_NE); step_if();
		}
		lget(L_A); lget(L_T); lget(L_B); O(I64_MUL); O(I64_SUB); O(I32_WRAP); O(I64_EXT_U); rset(RDX);
		lget(L_T); O(I32_WRAP); O(I64_EXT_U); rset(RAX);
	} else {
		ltee(L_B);
		if (n == 6) {
			O(I64_EQZ); step_if();
			rget(RDX); c64(0); O(I64_NE); step_if();
			rget(RAX); lget(L_B); O(I64_DIV_U); lset(L_T);
		} else {
			c64(1); O(I64_ADD); c64(2); O(I64_LT_U); step_if();
			rget(RDX); rget(RAX); c64(63); O(I64_SHR_S); O(I64_NE); step_if();
			rget(RAX); lget(L_B); O(I64_DIV_S); lset(L_T);
		}
		rget(RAX); lget(L_T); lget(L_B); O(I64_MUL); O(I64_SUB); rset(RDX);
		lget(L_T); rset(RAX);
	}
	/* the flags are undefined: keep the old ones */
}

/* bt, bts, btr, btc on registers or with an immediate */
static void bit_op(u32 z)
{
	u32 op = J.i->op, n, mask = z == 3 ? 63 : 31;
	bool imm = op == M1(0xba);

	n = imm ? J.i->modrm >> 3 & 7 : (op >> 3 & 3) + 4;
	if (z < 2 || n < 4) {
		fallback();
		return;
	}
	if (J.live & B_ZF) {		/* stays, the others are undefined */
		j_cond(4); lset(L_NEXT);
	}
	if (!imm)
		reg_get(J.i->reg, z), lset(LB(z));
	if (!imm && !J.i->mod3) {	/* a bit string in memory */
		ea();
		lget(L_VA); lget(LB(z));
		if (z == 2)
			O(I64_EXT_S);
		c64(3); O(I64_SHR_S); c64(z == 3 ? -8 : -4); O(I64_AND); O(I64_ADD);
		if (J.i->pfx & P_A32) {
			c64(0xffffffffLL); O(I64_AND);
		}
		lset(L_VA);
		if (n == 4) {
			mload(z);
		} else {
			mptr(z);
			lget(L_HA);
			raw_load(z);
		}
	} else if (n == 4) {
		rm_get(z);
	} else {
		rmw_get(z);
	}
	lset(LA(z));
	if (imm)
		cT(J.i->imm & mask, z);
	else {
		lget(LB(z));
		cT(mask, z); OP(AND, z);
	}
	lset(LB(z));
	if (n != 4) {
		lget(LA(z)); cT(1, z); lget(LB(z)); OP(SHL, z);
		if (n == 6) {
			cT(-1, z); OP(XOR, z); OP(AND, z);
		} else if (n == 5) {
			OP(OR, z);
		} else {
			OP(XOR, z);
		}
		lset(LT(z));
		rmw_put(z, LT(z));
	}
	if (J.live) {
		lget(LA(z)); lget(LB(z)); OP(SHR_U, z);
		if (z == 3)
			O(I32_WRAP);
		c32(1); O(I32_AND);
		if (J.live & B_ZF) {
			lget(L_NEXT); c32(6); O(I32_SHL); O(I32_OR);
		}
		flags_word();
	}
}

void j_loop_cond(void)
{
	u32 op = J.i->op;
	bool a32 = J.i->pfx & P_A32, a16 = J.i->pfx & P_A16;

	if (op != 0xe3) {
		rget(RCX); c64(1); O(I64_SUB);
		if (a32) {
			c64(0xffffffffLL); O(I64_AND);
		} else if (a16) {
			c64(0xffff); O(I64_AND);
			rget(RCX); c64(~0xffffLL); O(I64_AND); O(I64_OR);
		}
		rset(RCX);
	}
	rget(RCX);
	if (a16) {
		c64(0xffff); O(I64_AND); O(I64_EQZ);
	} else if (a32) {
		O(I32_WRAP); O(I32_EQZ);
	} else {
		O(I64_EQZ);
	}
	if (op != 0xe3)
		not_();
	if (op < 0xe2) {
		j_cond(op == 0xe1 ? 4 : 5);
		O(I32_AND);
	}
}

/* ----------------------------------------------------------------- SSE */

/*
 * Older processors have no SIMD for WebAssembly.  There a v128 is two i64, the
 * lower half below the upper one on the stack, and what follows does with them
 * what the SIMD instructions do.  The rare ones are left to the interpreter.
 */
static void pop1(void) { lset(L_S1); lset(L_S0); }
static void pop2(void) { lset(L_S3); lset(L_S2); lset(L_S1); lset(L_S0); }
static void vzero(void)
{
	u32 k;

	if (!x86_simd) {
		c64(0); c64(0);
		return;
	}
	SIMD(12);
	for (k = 0; k < 16; k++)
		O(0);
}
/* two vectors and a condition */
static void vselect(void)
{
	if (!x86_simd) {
		lset(L_SC); pop2();
		lget(L_S0); lget(L_S2); lget(L_SC); O(SELECT);
		lget(L_S1); lget(L_S3); lget(L_SC); O(SELECT);
		return;
	}
	O(SELECT);
}
static u64 lanes(u32 bits, u64 v)	/* v in each lane */
{
	u64 r = 0;
	u32 k;

	for (k = 0; k < 64; k += bits)
		r |= v << k;
	return r;
}
#define TOP(bits) lanes(bits, 1ULL << ((bits) - 1))
#define ONES(bits) ((bits) == 64 ? ~0ULL : (1ULL << (bits)) - 1)
/* lane l of bits; the types are those of extract_lane and replace_lane */
static void low_get(u32 bits, u32 l)
{
	pop1();
	lget(L_S0 + l * bits / 64);
	if (l * bits % 64) {
		c64(l * bits % 64); O(I64_SHR_U);
	}
	if (bits < 64)
		O(I32_WRAP);
	if (bits < 32) {
		c32(ONES(bits)); O(I32_AND);
	}
}
static void low_set(u32 bits, u32 l)
{
	u32 h = l * bits / 64, sh = l * bits % 64, k;

	if (bits < 64)
		O(I64_EXT_U);
	lset(L_S2); pop1();
	for (k = 0; k < 2; k++) {
		if (k != h) {
			lget(L_S0 + k);
			continue;
		}
		if (bits < 64) {
			lget(L_S0 + k); c64(~(ONES(bits) << sh)); O(I64_AND);
		}
		lget(L_S2);
		if (bits < 32) {
			c64(ONES(bits)); O(I64_AND);
		}
		if (sh) {
			c64(sh); O(I64_SHL);
		}
		if (bits < 64)
			O(I64_OR);
	}
}
static void lane(u32 op, u32 l)
{
	if (x86_simd) {
		SIMD(op); O(l);
		return;
	}
	switch (op) {
	case 22: low_get(8, l); break;
	case 23: low_set(8, l); break;
	case 25: low_get(16, l); break;
	case 26: low_set(16, l); break;
	case 27: low_get(32, l); break;
	case 28: low_set(32, l); break;
	case 29: low_get(64, l); break;
	case 30: low_set(64, l); break;
	case 31: low_get(32, l); O(F32_REINT_I32); break;
	case 32: O(I32_REINT_F32); low_set(32, l); break;
	case 33: low_get(64, l); O(F64_REINT_I64); break;
	case 34: O(I64_REINT_F64); low_set(64, l); break;
	default: J.novec = true;
	}
}
static void low_shuffle(const u8 *l)
{
	u32 h, b, k;

	pop2();
	for (h = 0; h < 2; h++, l += 8) {
		u32 done = 0;
		bool first = true;

		for (b = 0; b < 8; b++) {
			s32 sh = (s32)(l[b] & 7) - (s32)b;	/* bytes to the right */
			u64 mask = 0, there;

			if (done >> b & 1)
				continue;
			for (k = b; k < 8; k++)
				if (l[k] >> 3 == l[b] >> 3 && (s32)(l[k] & 7) - (s32)k == sh) {
					done |= 1u << k;
					mask |= 0xffULL << k * 8;
				}
			lget(L_S0 + (l[b] >> 3));
			if (sh > 0) {
				c64(sh * 8); O(I64_SHR_U);
			} else if (sh < 0) {
				c64(-sh * 8); O(I64_SHL);
			}
			there = sh > 0 ? ~0ULL >> sh * 8 : ~0ULL << -sh * 8;
			if (mask != there) {
				c64(mask); O(I64_AND);
			}
			if (!first)
				O(I64_OR);
			first = false;
		}
	}
}
/* x + y, x - y in lanes */
static void low_add(u32 bits, u32 x, u32 y)
{
	u64 top = TOP(bits);

	lget(x);
	if (bits == 64) {
		lget(y); O(I64_ADD);
		return;
	}
	c64(~top); O(I64_AND); lget(y); c64(~top); O(I64_AND); O(I64_ADD);
	lget(x); lget(y); O(I64_XOR); c64(top); O(I64_AND); O(I64_XOR);
}
static void low_sub(u32 bits, u32 x, u32 y)
{
	u64 top = TOP(bits);

	lget(x);
	if (bits == 64) {
		lget(y); O(I64_SUB);
		return;
	}
	c64(top); O(I64_OR); lget(y); c64(~top); O(I64_AND); O(I64_SUB);
	lget(x); lget(y); O(I64_XOR); c64(-1); O(I64_XOR); c64(top); O(I64_AND); O(I64_XOR);
}
/* the top bits of the lanes on the stack -> whole lanes */
static void low_fill(u32 bits) { c64(bits - 1); O(I64_SHR_U); c64(ONES(bits)); O(I64_MUL); }
static void low_bool(void) { O(I64_EXT_U); lset(L_S4); c64(0); lget(L_S4); O(I64_SUB); }		/* 0 or 1 -> 0 or -1 */
static void low_eq(u32 bits, u32 x, u32 y)
{
	u64 top = TOP(bits);

	lget(x); lget(y);
	if (bits == 64) {
		O(I64_EQ); low_bool();
		return;
	}
	O(I64_XOR); ltee(L_S4); c64(~top); O(I64_AND); c64(~top); O(I64_ADD); lget(L_S4); O(I64_OR); c64(~top); O(I64_OR);
	c64(-1); O(I64_XOR); low_fill(bits);
}
static void low_gt(u32 bits, u32 x, u32 y)	/* signed */
{
	u64 top = TOP(bits);

	lget(x);
	if (bits == 64) {
		lget(y); O(I64_GT_S); low_bool();
		return;
	}
	/* is there a borrow in y - x, both moved to unsigned? */
	c64(top); O(I64_XOR); lset(L_S5);
	lget(y); c64(top); O(I64_XOR); lset(L_S6);
	low_sub(bits, L_S6, L_S5); lset(L_S7);
	lget(L_S6); c64(-1); O(I64_XOR); lget(L_S5); O(I64_AND);
	lget(L_S6); lget(L_S5); O(I64_XOR); c64(-1); O(I64_XOR); lget(L_S7); O(I64_AND);
	O(I64_OR); c64(top); O(I64_AND); low_fill(bits);
}
static void low_mul(u32 bits, u32 x, u32 y)
{
	u32 k;

	for (k = 0; k < 64; k += bits) {
		lget(x); c64(k); O(I64_SHR_U); lget(y); c64(k); O(I64_SHR_U); O(I64_MUL); c64(ONES(bits)); O(I64_AND); c64(k); O(I64_SHL);
		if (k)
			O(I64_OR);
	}
}
static void low_shift(u32 bits, u32 kind)	/* vector, count; kind 0: left, 1: arithmetic, 2: logical */
{
	u32 h, k;

	O(I64_EXT_U); lset(L_S7); pop1();
	for (h = 0; h < 2; h++)
		for (k = 0; k < 64; k += bits) {
			u64 m = ONES(bits) << k;
			u32 up = 64 - bits - k;

			lget(L_S0 + h);
			if (kind == 1) {
				c64(up); O(I64_SHL); lget(L_S7); O(I64_SHR_S); c64(up); O(I64_SHR_U);
			} else {
				c64(m); O(I64_AND); lget(L_S7); O(kind ? I64_SHR_U : I64_SHL);
			}
			if (bits < 64) {
				c64(m); O(I64_AND);
			}
			if (k)
				O(I64_OR);
		}
}
static void low_widen(u32 bits, bool sign)	/* the lower lanes, to twice their size */
{
	u32 h, k;

	pop1();
	for (h = 0; h < 2; h++)
		for (k = 0; k < 64; k += bits * 2) {
			lget(L_S0); c64(64 - bits - (h * 32 + k / 2)); O(I64_SHL); c64(64 - bits); O(sign ? I64_SHR_S : I64_SHR_U);
			if (bits < 32) {
				c64(ONES(bits * 2)); O(I64_AND);
			}
			if (k) {
				c64(k); O(I64_SHL); O(I64_OR);
			}
		}
}
/* floats: lane k of a half, as such or as its bits */
static void low_f(bool d, u32 x, u32 k, bool as_bits)
{
	lget(x);
	if (d) {
		if (!as_bits)
			O(F64_REINT_I64);
		return;
	}
	if (k) {
		c64(32); O(I64_SHR_U);
	}
	O(I32_WRAP);
	if (!as_bits)
		O(F32_REINT_I32);
}
/* Without SSE 4.1 browsers round with a function of their own, which hands back signaling NaNs as they are: times 1 makes them quiet. */
static void quiet(bool d)
{
	u32 k;

	if (x86_simd)
		return;
	O(d ? 0x44 : 0x43);
	for (k = 0; k < (d ? 6 : 2); k++)
		O(0);
	O(d ? 0xf0 : 0x80); O(0x3f); O(d ? F64_MUL : F32_MUL);
}
enum { LF_OP, LF_CMP, LF_MIN, LF_MAX, LF_ONE, LF_CVT };
static void low_float(bool d, u32 what, u32 op)
{
	u32 h, k;

	if (what >= LF_ONE)
		pop1();
	else
		pop2();
	for (h = 0; h < 2; h++)
		for (k = 0; k < (d ? 1 : 2); k++) {
			u32 x = L_S0 + h, y = L_S2 + h;

			switch (what) {
			case LF_ONE: low_f(d, x, k, false); O(op); quiet(d); break;
			case LF_CVT: low_f(d, x, k, true); O(op); break;
			case LF_MIN: case LF_MAX:	/* the second if it is smaller (larger), else the first */
				low_f(d, y, k, true); low_f(d, x, k, true);
				low_f(d, y, k, false); low_f(d, x, k, false); O(what == LF_MIN ? (d ? F64_LT : F32_LT) : (d ? F64_GT : F32_GT));
				O(SELECT);
				if (!d)
					O(I64_EXT_U);
				goto put;
			case LF_CMP:
				low_f(d, x, k, false); low_f(d, y, k, false); O(op); low_bool();
				if (!d) {
					c64(0xffffffffLL); O(I64_AND);
				}
				goto put;
			default: low_f(d, x, k, false); low_f(d, y, k, false); O(op);
			}
			O(d ? I64_REINT_F64 : I32_REINT_F32);
			if (!d)
				O(I64_EXT_U);
put:
			if (k) {
				c64(32); O(I64_SHL); O(I64_OR);
			}
		}
}
void j_low(u32 op)
{
	u32 h;

#define EACH for (h = 0; h < 2; h++)
#define X (L_S0 + h)
#define Y (L_S2 + h)
	switch (op) {
	case 35: pop2(); EACH low_eq(8, X, Y); return;
	case 45: pop2(); EACH low_eq(16, X, Y); return;
	case 55: pop2(); EACH low_eq(32, X, Y); return;
	case 214: pop2(); EACH low_eq(64, X, Y); return;
	case 39: pop2(); EACH low_gt(8, X, Y); return;
	case 49: pop2(); EACH low_gt(16, X, Y); return;
	case 59: pop2(); EACH low_gt(32, X, Y); return;
	case 217: pop2(); EACH low_gt(64, X, Y); return;
	case 110: pop2(); EACH low_add(8, X, Y); return;
	case 142: pop2(); EACH low_add(16, X, Y); return;
	case 174: pop2(); EACH low_add(32, X, Y); return;
	case 206: pop2(); EACH low_add(64, X, Y); return;
	case 113: pop2(); EACH low_sub(8, X, Y); return;
	case 145: pop2(); EACH low_sub(16, X, Y); return;
	case 177: pop2(); EACH low_sub(32, X, Y); return;
	case 209: pop2(); EACH low_sub(64, X, Y); return;
	case 149: pop2(); EACH low_mul(16, X, Y); return;
	case 181: pop2(); EACH low_mul(32, X, Y); return;
	case 222:				/* extmul_low_i32x4_u */
		pop2();
		lget(L_S0); c64(0xffffffffLL); O(I64_AND); lget(L_S2); c64(0xffffffffLL); O(I64_AND); O(I64_MUL);
		lget(L_S0); c64(32); O(I64_SHR_U); lget(L_S2); c64(32); O(I64_SHR_U); O(I64_MUL);
		return;
	case 107: case 108: case 109: low_shift(8, op - 107); return;
	case 139: case 140: case 141: low_shift(16, op - 139); return;
	case 171: case 172: case 173: low_shift(32, op - 171); return;
	case 203: case 204: case 205: low_shift(64, op - 203); return;
	case 135: case 137: low_widen(8, op == 135); return;
	case 167: case 169: low_widen(16, op == 167); return;
	case 199: case 201: low_widen(32, op == 199); return;
	case 77: pop1(); EACH { lget(X); c64(-1); O(I64_XOR); } return;
	case 78: pop2(); EACH { lget(X); lget(Y); O(I64_AND); } return;
	case 79: pop2(); EACH { lget(X); lget(Y); c64(-1); O(I64_XOR); O(I64_AND); } return;
	case 80: pop2(); EACH { lget(X); lget(Y); O(I64_OR); } return;
	case 81: pop2(); EACH { lget(X); lget(Y); O(I64_XOR); } return;
	case 82:				/* bitselect: a where the mask is set, else b */
		lset(L_S5); lset(L_S4); pop2();
		EACH { lget(X); lget(Y); O(I64_XOR); lget(L_S4 + h); O(I64_AND); lget(Y); O(I64_XOR); }
		return;
	case 83: O(I64_OR); c64(0); O(I64_NE); return;	/* any_true */
	case 100:				/* bitmask of 8, 32, 64 bits */
		pop1();
		EACH { lget(X); c64(7); O(I64_SHR_U); c64(lanes(8, 1)); O(I64_AND); c64(0x0102040810204080LL); O(I64_MUL); c64(56); O(I64_SHR_U); O(I32_WRAP); }
		c32(8); O(I32_SHL); O(I32_OR);
		return;
	case 164:
		pop1();
		EACH { lget(X); c64(31); O(I64_SHR_U); c64(1); O(I64_AND); lget(X); c64(62); O(I64_SHR_U); c64(2); O(I64_AND); O(I64_OR); O(I32_WRAP); }
		c32(2); O(I32_SHL); O(I32_OR);
		return;
	case 196:
		pop1();
		lget(L_S0); c64(63); O(I64_SHR_U); lget(L_S1); c64(62); O(I64_SHR_U); c64(2); O(I64_AND); O(I64_OR); O(I32_WRAP);
		return;
	case 240: low_float(true, LF_OP, F64_ADD); return;
	case 241: low_float(true, LF_OP, F64_SUB); return;
	case 242: low_float(true, LF_OP, F64_MUL); return;
	case 243: low_float(true, LF_OP, F64_DIV); return;
	case 246: low_float(true, LF_MIN, 0); return;
	case 247: low_float(true, LF_MAX, 0); return;
	case 228: low_float(false, LF_OP, F32_ADD); return;
	case 229: low_float(false, LF_OP, F32_SUB); return;
	case 230: low_float(false, LF_OP, F32_MUL); return;
	case 231: low_float(false, LF_OP, F32_DIV); return;
	case 234: low_float(false, LF_MIN, 0); return;
	case 235: low_float(false, LF_MAX, 0); return;
	case 239: low_float(true, LF_ONE, F64_SQRT); return;
	case 227: low_float(false, LF_ONE, F32_SQRT); return;
	case 116: low_float(true, LF_ONE, F64_CEIL); return;
	case 117: low_float(true, LF_ONE, F64_FLOOR); return;
	case 122: low_float(true, LF_ONE, F64_TRUNC); return;
	case 148: low_float(true, LF_ONE, F64_NEAREST); return;
	case 103: low_float(false, LF_ONE, F32_CEIL); return;
	case 104: low_float(false, LF_ONE, F32_FLOOR); return;
	case 105: low_float(false, LF_ONE, F32_TRUNC); return;
	case 106: low_float(false, LF_ONE, F32_NEAREST); return;
	case 71: low_float(true, LF_CMP, F64_EQ); return;
	case 72: low_float(true, LF_CMP, F64_NE); return;
	case 73: low_float(true, LF_CMP, F64_LT); return;
	case 75: low_float(true, LF_CMP, F64_LE); return;
	case 65: low_float(false, LF_CMP, F32_EQ); return;
	case 66: low_float(false, LF_CMP, F32_NE); return;
	case 67: low_float(false, LF_CMP, F32_LT); return;
	case 69: low_float(false, LF_CMP, F32_LE); return;
	case 250: low_float(false, LF_CVT, F32_CVT_I32_S); return;
	case 254: pop1(); EACH { low_f(false, L_S0, h, true); O(F64_CVT_I32_S); O(I64_REINT_F64); } return;
	case 95: pop1(); EACH { low_f(false, L_S0, h, false); O(F64_PROMOTE); O(I64_REINT_F64); } return;
	case 94:
		pop1();
		EACH { lget(X); O(F64_REINT_I64); O(F32_DEMOTE); O(I32_REINT_F32); O(I64_EXT_U); }
		c64(32); O(I64_SHL); O(I64_OR); c64(0);
		return;
	}
	J.novec = true;
#undef EACH
#undef X
#undef Y
}
#define X64_GET(l) lane(29, l)		/* i64x2.extract_lane */
#define X32_GET(l) lane(27, l)
#define F64_GET(l) lane(33, l)
#define F32_GET(l) lane(31, l)
#define F64_SET(l) lane(34, l)
#define F32_SET(l) lane(32, l)
#define X64_SET(l) lane(30, l)
#define X32_SET(l) lane(28, l)

/* [L_VA] -> v128; 4 and 8 byte loads zero the rest */
static void vload(u32 size)
{
	tlb(TLB_R, size);
	if (!x86_simd) {
		j_hint(1); IF();
		host(TLB_R); lset(L_HA);
		lget(L_HA); O(size == 4 ? I64_LOAD32_U : I64_LOAD); O(0); O(0); lset(L_S0);
		if (size == 16) {
			lget(L_HA); O(I64_LOAD); O(0); O(8);
		} else {
			c64(0);
		}
		lset(L_S1);
		ELSE();
		lget(L_VA); c32(size); call_exc(W_LDV); lset(L_S1); lset(L_S0);
		END();
		lget(L_S0); lget(L_S1);
		return;
	}
	j_hint(1); IFT(TV128);
	host(TLB_R);
	SIMD(size == 16 ? 0 : size == 8 ? 93 : 92); O(0); O(0);
	ELSE();
	lget(L_VA); c32(size); call_exc(W_LDV);
	END();
}
static void vstore(u32 size, u32 v)
{
	tlb(TLB_W, size);
	j_hint(1); IF();
	host(TLB_W);
	if (!x86_simd) {
		lset(L_HA);
		lget(L_HA); half(0x20, v, 0); O(size == 4 ? I64_STORE32 : I64_STORE); O(0); O(0);
		if (size == 16) {
			lget(L_HA); half(0x20, v, 1); O(I64_STORE); O(0); O(8);
		}
	} else {
		lget(v);
		if (size == 16) {
			SIMD(11); O(0); O(0);
		} else {
			SIMD(size == 8 ? 91 : 90); O(0); O(0); O(0);
		}
	}
	ELSE();
	lget(L_VA); c32(size); lget(v); call_exc(W_STV);
	END();
}
static void xrm(u32 size)		/* the source operand; stack */
{
	if (J.i->mod3) {
		xget(J.i->rm);
	} else {
		ea();
		vload(size);
	}
}
static void rmf(bool dbl)		/* scalar float source */
{
	if (J.i->mod3) {
		xget(J.i->rm);
		if (dbl)
			F64_GET(0);
		else
			F32_GET(0);
		return;
	}
	ea();
	mload(dbl ? 3 : 2);
	O(dbl ? F64_REINT_I64 : F32_REINT_I32);
}

/* d = d op s, plain SIMD; swap: the wasm operation wants (s, d) */
static bool vbin(u32 simd, bool swap)
{
	if (swap) {
		xrm(16); xget(J.i->reg);
	} else {
		if (J.i->mod3) {
			xget(J.i->reg); xget(J.i->rm);
		} else {
			xrm(16); lset(L_V);
			xget(J.i->reg); lget(L_V);
		}
	}
	SIMD(simd);
	xset(J.i->reg);
	return true;
}
static void shuffle(const u8 *l)
{
	u32 k;

	if (!x86_simd) {
		low_shuffle(l);
		return;
	}
	SIMD(13);
	for (k = 0; k < 16; k++)
		O(l[k]);
}
/* d = shuffle(d, s) */
static bool vshuf(const u8 *l, u32 size)
{
	xrm(size); lset(L_V);
	xget(J.i->reg); lget(L_V);
	shuffle(l);
	xset(J.i->reg);
	return true;
}
static bool vshuf_e(u32 esz, const u8 *el)	/* elements of esz bytes */
{
	u8 l[16];
	u32 k;

	for (k = 0; k < 16; k++)
		l[k] = el[k / esz] * esz + k % esz;
	return vshuf(l, 16);
}

static void f32s(float v) { c32((s32)(union { float f; u32 i; }){ v }.i); }	/* its bits */
static void f64c(double d)
{
	u8 b[8];
	u32 k;

	__builtin_memcpy(b, &d, 8);
	O(0x44);
	for (k = 0; k < 8; k++)
		O(b[k]);
}
/*
 * Flush to zero.  A region translated for it (J.fz) has the limits in L_ZO and
 * L_ZR (L_YO and L_YR for floats): the smallest normal number, or 0 while the
 * mode is not set, and results are compared with them, as are operands that
 * are not such results.
 */
void j_fz_limits(void)			/* L_TI: mxcsr */
{
	f64c(0x1p-1022); ltee(L_ZR); f64c(0); lget(L_TI); c32(0x40); O(I32_AND); O(SELECT); lset(L_ZO);
	f32s(0x1p-126f); O(F32_REINT_I32); ltee(L_YR); f32s(0); O(F32_REINT_I32); lget(L_TI); c32(0x40); O(I32_AND); O(SELECT); lset(L_YO);
}
static void fz(bool d, u32 l, bool result)	/* a scalar in a local */
{
	if (!J.fz)
		return;
	lget(l); O(d ? F64_ABS : F32_ABS); lget((d ? L_ZO : L_YO) + result); O(d ? F64_LT : F32_LT);
	j_hint(0); IF();
	lget(l);
	if (d)
		f64c(0);
	else
		f32s(0), O(F32_REINT_I32);
	O(d ? F64_MUL : F32_MUL); lset(l);
	END();
}
static void vfz(bool d, u32 v, bool result)	/* a vector */
{
	if (!J.fz)
		return;
	lget(v);
	lget(v); SIMD(d ? 236 : 224); lget((d ? L_ZO : L_YO) + result); SIMD(d ? 20 : 19); SIMD(d ? 73 : 67);
	c32(1); SIMD(d ? 205 : 173);		/* all but the sign */
	SIMD(79); lset(v);
}
#define ZKNOWN(d, packed) (*((packed) ? (d) ? &J.zpd : &J.zps : (d) ? &J.zd : &J.zs))
static bool fz_known(bool d, bool packed, u32 r) { return r < 16 && ZKNOWN(d, packed) >> r & 1; }	/* 16 and up: see jit_avx.h */
static void fz_done(bool d, bool packed, u32 r)	/* r has a result */
{
	if (!J.fz || r > 15)
		return;
	ZKNOWN(d, packed) |= 1u << r;
	if (packed)
		ZKNOWN(d, false) |= 1u << r;
}

/* The operands of the last comis are about to be overwritten. */
static void clobber_fcmp(void)
{
	if (J.kind == K_FCMP32 || J.kind == K_FCMP64)
		J.kind = CC_FLAGS;
}

/* the arithmetic opcodes 51, 58, 59, 5c..5f for scalars */
static bool scalar_arith(u32 op, bool d)
{
	u32 x = d ? L_FX : L_GX, y = d ? L_FY : L_GY, r = d ? L_FR : L_GR, reg = J.i->reg;

	J.uses_fp = true;
	clobber_fcmp();
	rmf(d); lset(y);
	if (!J.i->mod3 || !fz_known(d, false, J.i->rm))
		fz(d, y, false);
	if (op != 0x51) {
		xget(reg);
		if (d)
			F64_GET(0);
		else
			F32_GET(0);
		lset(x);
		if (!fz_known(d, false, reg))
			fz(d, x, false);
	}
	switch (op) {
	case 0x51: lget(y); O(d ? F64_SQRT : F32_SQRT); break;
	case 0x58: lget(x); lget(y); O(d ? F64_ADD : F32_ADD); break;
	case 0x59: lget(x); lget(y); O(d ? F64_MUL : F32_MUL); break;
	case 0x5c: lget(x); lget(y); O(d ? F64_SUB : F32_SUB); break;
	case 0x5e:
		lget(y); c32(0); O(d ? F64_CVT_I32_S : F32_CVT_I32_S); O(d ? F64_EQ : F32_EQ);
		step_if();		/* sets the divide-by-zero flag */
		lget(x); lget(y); O(d ? F64_DIV : F32_DIV);
		break;
	case 0x5d: lget(x); lget(y); lget(x); lget(y); O(d ? F64_LT : F32_LT); O(SELECT); break;
	case 0x5f: lget(x); lget(y); lget(x); lget(y); O(d ? F64_GT : F32_GT); O(SELECT); break;
	}
	if (op != 0x5d && op != 0x5f) {
		/* the sign and payload of NaNs, and the invalid flag */
		ltee(r); lget(r); O(d ? F64_NE : F32_NE);
		IF();
		if (op == 0x51) {
			lget(y); O(d ? I64_REINT_F64 : I32_REINT_F32);
		} else {
			lget(x); O(d ? I64_REINT_F64 : I32_REINT_F32);
		}
		lget(y); O(d ? I64_REINT_F64 : I32_REINT_F32);
		call(d ? H_NAN64 : H_NAN32);
		O(d ? F64_REINT_I64 : F32_REINT_I32); lset(r);
		END();
		if (op != 0x51)
			fz(d, r, true);
		xget(reg); lget(r);
	} else {
		lset(r); xget(reg); lget(r);
	}
	if (d)
		F64_SET(0);
	else
		F32_SET(0);
	xset(reg);
	fz_done(d, false, reg);
	return true;
}

/* the source operand -> L_V, the destination -> L_W, without denormal numbers if the mode says so */
static void fz_operands(bool d)
{
	xrm(16); lset(L_V);
	if (!J.i->mod3 || !fz_known(d, true, J.i->rm))
		vfz(d, L_V, false);
	xget(J.i->reg); lset(L_W);
	if (!fz_known(d, true, J.i->reg))
		vfz(d, L_W, false);
}
static bool packed_arith(u32 op, bool d)
{
	J.uses_fp = true;
	if (J.fz) {
		static const u8 f[] = { [0x51 - 0x51] = 227, [0x58 - 0x51] = 228, [0x59 - 0x51] = 230, [0x5c - 0x51] = 229, [0x5e - 0x51] = 231, [0x5d - 0x51] = 234, [0x5f - 0x51] = 235 };

		fz_operands(d);
		if (op == 0x5d || op == 0x5f) {		/* pmin(s, d) */
			lget(L_V); lget(L_W);
		} else {
			if (op != 0x51)
				lget(L_W);
			lget(L_V);
		}
		SIMD(f[op - 0x51] + (d ? 12 : 0)); lset(L_V);
		if (op != 0x51 && op != 0x5d && op != 0x5f)
			vfz(d, L_V, true);
		lget(L_V); xset(J.i->reg);
		fz_done(d, true, J.i->reg);
		return true;
	}
	switch (op) {
	case 0x51:
		xrm(16); SIMD(d ? 239 : 227); xset(J.i->reg);
		return true;
	case 0x58: return vbin(d ? 240 : 228, false);
	case 0x59: return vbin(d ? 242 : 230, false);
	case 0x5c: return vbin(d ? 241 : 229, false);
	case 0x5e: return vbin(d ? 243 : 231, false);
	case 0x5d: return vbin(d ? 246 : 234, true);	/* pmin(s, d) */
	default:   return vbin(d ? 247 : 235, true);
	}
}

/* float on the stack -> signed integer, 0x80... if out of range */
static void to_int(bool d, bool w)
{
	u32 x = d ? L_FX : L_GX;

	clobber_fcmp();
	ltee(x); O(0xfc); O(d ? (w ? 6 : 2) : (w ? 4 : 0));		/* trunc_sat_s */
	if (w)
		c64(-0x7fffffffffffffffLL - 1);
	else
		c32(-0x7fffffff - 1);
	lget(x); O(d ? F64_ABS : F32_ABS);
	if (d) {
		double lim = w ? 0x1p63 : 0x1p31;
		u8 b[8];
		u32 k;

		__builtin_memcpy(b, &lim, 8);
		O(0x44);
		for (k = 0; k < 8; k++)
			O(b[k]);
		O(F64_LT);
	} else {
		float lim = w ? 0x1p63f : 0x1p31f;
		u8 b[4];
		u32 k;

		__builtin_memcpy(b, &lim, 4);
		O(0x43);
		for (k = 0; k < 4; k++)
			O(b[k]);
		O(F32_LT);
	}
	O(SELECT);
}

#include "jit_x87.h"

/* L_V holds floats: -> signed integers, 0x80... if out of range */
static void vto_int(bool d)
{
	if (!d) {
		lget(L_V); SIMD(248);			/* trunc_sat_f32x4_s */
		c32(-0x7fffffff - 1); SIMD(17);
		lget(L_V); f32s(0x1p31f); SIMD(17); SIMD(67);
		SIMD(82);
		return;
	}
	c32(-0x7fffffff - 1); SIMD(17);
	lget(L_V); SIMD(252);				/* trunc_sat_f64x2_s_zero */
	lget(L_V); f64c(0x1p31); SIMD(20); SIMD(73); SIMD(77);
	vzero();
	shuffle((const u8[]){ 0, 1, 2, 3, 8, 9, 10, 11, 16, 17, 18, 19, 20, 21, 22, 23 });
	SIMD(82);
}
/* the even lanes of d and s next to each other, then the odd ones, and an operation on both */
static bool vhoriz(u32 esz, u32 op)
{
	u8 l[16];
	u32 h, k;

	if (op >= 228)
		fz_operands(esz == 8);
	else
		xrm(16), lset(L_V), xget(J.i->reg), lset(L_W);
	for (h = 0; h < 2; h++) {
		for (k = 0; k < 16; k++)
			l[k] = k / esz * 2 * esz + h * esz + k % esz;
		lget(L_W); lget(L_V); shuffle(l);
	}
	SIMD(op); lset(L_V);
	if (op >= 228)
		vfz(esz == 8, L_V, true);
	lget(L_V); xset(J.i->reg);
	return true;
}
/* subtract in the even lanes, add in the odd ones */
static bool vaddsub(bool d)
{
	fz_operands(d);
	lget(L_W); lget(L_V); SIMD(d ? 241 : 229);
	lget(L_W); lget(L_V); SIMD(d ? 240 : 228);
	shuffle(d ? (const u8[]){ 0, 1, 2, 3, 4, 5, 6, 7, 24, 25, 26, 27, 28, 29, 30, 31 } :
		(const u8[]){ 0, 1, 2, 3, 20, 21, 22, 23, 8, 9, 10, 11, 28, 29, 30, 31 });
	lset(L_V);
	vfz(d, L_V, true);
	lget(L_V); xset(J.i->reg);
	return true;
}
/* the vector on the stack with zeros in the lanes (of esz bytes) whose bit in keep is clear */
static void vkeep(u32 esz, u32 keep)
{
	u8 l[16];
	u32 k;

	for (k = 0; k < 16; k++)
		l[k] = keep >> k / esz & 1 ? k : 16 + k;
	if (!keep) {
		lset(L_V);
		vzero();
		return;
	}
	if ((keep & (1 << 16 / esz) - 1) == (1 << 16 / esz) - 1)
		return;
	vzero();
	shuffle(l);
}

static bool sse_0f(u32 op, u32 pp)
{
	const struct x86_insn *i = J.i;
	u32 imm = (u8)i->imm, k, reg = i->reg;
	bool d = pp == 1 || pp == 3;

	if (!(x86_pfx_ok[op] >> pp & 1))
		return false;
	switch (op) {
	case 0x10:
	case 0x28:
	case 0x6f:
		if (op == 0x10 && pp >= 2) {
			if (i->mod3) {
				xget(reg); xget(i->rm);
				if (d) {
					X64_GET(0); X64_SET(0);
				} else {
					X32_GET(0); X32_SET(0);
				}
			} else {
				ea();
				vload(d ? 8 : 4);
			}
			xset(reg);
			return true;
		}
		if ((op == 0x28 && pp > 1) || (op == 0x6f && (pp == 0 || pp == 3)))
			return false;
		{
			u32 r = i->rm, was = !i->mod3 ? 0 : J.zs >> r & 1 | (J.zd >> r & 1) << 1 | (J.zps >> r & 1) << 2 | (J.zpd >> r & 1) << 3;

			xrm(16); xset(reg);
			J.zs |= (was & 1) << reg;
			J.zd |= (was >> 1 & 1) << reg;
			J.zps |= (was >> 2 & 1) << reg;
			J.zpd |= (was >> 3) << reg;
		}
		return true;
	case 0xf0:
		if (pp != 3 || i->mod3)
			return false;
		xrm(16); xset(reg);
		return true;
	case 0x11:
	case 0x29:
	case 0x2b:
	case 0x7f:
	case 0xe7:
		if (op == 0x11 && pp >= 2) {
			if (i->mod3) {
				xget(i->rm); xget(reg);
				if (d) {
					X64_GET(0); X64_SET(0);
				} else {
					X32_GET(0); X32_SET(0);
				}
				xset(i->rm);
			} else {
				ea();
				xget(reg); lset(L_V);
				vstore(d ? 8 : 4, L_V);
			}
			return true;
		}
		if ((op == 0x7f && (pp == 0 || pp == 3)) || (op == 0xe7 && pp != 1) || (op != 0x7f && pp > 1))
			return false;
		if (i->mod3) {
			if (op == 0x2b || op == 0xe7)
				return false;
			xget(reg); xset(i->rm);
			return true;
		}
		ea();
		xget(reg); lset(L_V);
		vstore(16, L_V);
		return true;
	case 0x12:
		if (pp == 3) {				/* movddup */
			xrm(8); lset(L_V); lget(L_V); lget(L_V);
			shuffle((const u8[]){ 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7 });
			xset(reg);
			return true;
		}
		if (pp == 2)
			return vshuf_e(4, (const u8[]){ 4, 4, 6, 6 });
		if (i->mod3) {
			if (pp)
				return false;
			return vshuf_e(8, (const u8[]){ 3, 1 });
		}
		ea(); mload(3); lset(L_T);
		xget(reg); lget(L_T); X64_SET(0); xset(reg);
		return true;
	case 0x16:
		if (pp == 2)
			return vshuf_e(4, (const u8[]){ 5, 5, 7, 7 });
		if (pp > 1 || (pp && i->mod3))
			return false;
		if (i->mod3)
			return vshuf_e(8, (const u8[]){ 0, 2 });
		ea(); mload(3); lset(L_T);
		xget(reg); lget(L_T); X64_SET(1); xset(reg);
		return true;
	case 0x13:
	case 0x17:
		if (i->mod3 || pp > 1)
			return false;
		ea(); xget(reg); X64_GET(op == 0x17); lset(L_T);
		mstore(3, L_T);
		return true;
	case 0x14:
		return pp == 1 ? vshuf_e(8, (const u8[]){ 0, 2 }) : pp ? false : vshuf_e(4, (const u8[]){ 0, 4, 1, 5 });
	case 0x15:
		return pp == 1 ? vshuf_e(8, (const u8[]){ 1, 3 }) : pp ? false : vshuf_e(4, (const u8[]){ 2, 6, 3, 7 });
	case 0x2a:
		if (pp < 2)
			return false;
		J.uses_fp = true;
		rm_get(i->rex & 8 ? 3 : 2);
		if (d)
			O(i->rex & 8 ? F64_CVT_I64_S : F64_CVT_I32_S), lset(L_FR);
		else
			O(i->rex & 8 ? F32_CVT_I64_S : F32_CVT_I32_S), lset(L_GR);
		xget(reg); lget(d ? L_FR : L_GR);
		if (d)
			F64_SET(0);
		else
			F32_SET(0);
		xset(reg);
		return true;
	case 0x2c:
	case 0x2d:
		if (pp < 2)
			return false;
		J.uses_fp = true;
		rmf(d);
		if (op == 0x2d)
			O(d ? F64_NEAREST : F32_NEAREST);
		to_int(d, i->rex & 8);
		reg_set(reg, i->rex & 8 ? 3 : 2);
		return true;
	case 0x2e:
	case 0x2f:
		if (pp > 1)
			return false;
		J.uses_fp = true;
		rmf(pp); lset(pp ? L_FY : L_GY);
		xget(reg);
		if (pp)
			F64_GET(0), lset(L_FX);
		else
			F32_GET(0), lset(L_GX);
		fz(pp, pp ? L_FY : L_GY, false);
		fz(pp, pp ? L_FX : L_GX, false);
		fcmp_flags(pp);
		return true;
	case 0x50:
		if (!i->mod3 || pp > 1)
			return false;
		xget(i->rm); SIMD(pp ? 196 : 164); reg_set(reg, 2);
		return true;
	case 0x51: case 0x58: case 0x59: case 0x5c: case 0x5d: case 0x5e: case 0x5f:
		return pp >= 2 ? scalar_arith(op, d) : packed_arith(op, d);
	case 0x54: case 0x55: case 0x56: case 0x57:
	case 0xdb: case 0xdf: case 0xeb: case 0xef:
		if (pp > 1 || (op > 0x57 && pp != 1))
			return false;
		if ((op == 0x57 || op == 0xef) && i->mod3 && i->rm == reg) {
			vzero();
			xset(reg);
			return true;
		}
		switch (op) {
		case 0x54: case 0xdb: return vbin(78, false);
		case 0x55: case 0xdf: return vbin(79, true);	/* andnot(s, d) = s & ~d */
		case 0x56: case 0xeb: return vbin(80, false);
		default: return vbin(81, false);
		}
	case 0x5a:
		J.uses_fp = true;
		switch (pp) {
		case 0: xrm(8); lset(L_V); vfz(false, L_V, false); lget(L_V); SIMD(95); xset(reg); return true;	/* promote_low */
		case 1:						/* demote_zero */
			xrm(16); lset(L_V); vfz(true, L_V, false); lget(L_V);
			SIMD(94); lset(L_V); vfz(false, L_V, true); lget(L_V); xset(reg);
			return true;
		case 2:
			rmf(false); lset(L_GR); fz(false, L_GR, false); lget(L_GR);
			O(F64_PROMOTE); lset(L_FR); xget(reg); lget(L_FR); F64_SET(0); xset(reg);
			fz_done(true, false, reg);
			return true;
		default:
			rmf(true); lset(L_FR); fz(true, L_FR, false); lget(L_FR);
			O(F32_DEMOTE); lset(L_GR); fz(false, L_GR, true); xget(reg); lget(L_GR); F32_SET(0); xset(reg);
			fz_done(false, false, reg);
			return true;
		}
	case 0x5b:
		J.uses_fp = true;
		xrm(16);
		if (pp) {
			if (pp == 1)
				SIMD(106);		/* nearest */
			lset(L_V);
			vto_int(false);
		} else {
			SIMD(250);
		}
		xset(reg);
		return true;
	case 0xe6:
		J.uses_fp = true;
		if (pp == 2) {
			xrm(8); SIMD(254);		/* convert_low_i32x4_s */
		} else {
			xrm(16);
			if (pp == 3)
				SIMD(148);
			lset(L_V);
			vto_int(true);
		}
		xset(reg);
		return true;
	case 0x52: case 0x53:		/* the estimates are as good as they can be; denormal numbers count as zero */
		J.uses_fp = true;
		if (pp == 2) {
			rmf(false); lset(L_GR);
			f32s(1); O(F32_REINT_I32);
			lget(L_GR); f32s(0); O(F32_REINT_I32); O(F32_MUL); lget(L_GR);
			lget(L_GR); O(F32_ABS); f32s(0x1p-126f); O(F32_REINT_I32); O(F32_LT); O(SELECT);
			if (op == 0x52)
				O(F32_SQRT);
			O(F32_DIV); lset(L_GR);
			xget(reg); lget(L_GR); F32_SET(0);
		} else {
			xrm(16); lset(L_V);
			f32s(1); SIMD(17);
			lget(L_V); lget(L_V); SIMD(224); f32s(0x1p-126f); SIMD(17); SIMD(67); c32(1); SIMD(173); SIMD(79);
			if (op == 0x52)
				SIMD(227);
			SIMD(231);
		}
		xset(reg);
		return true;
	case 0x7c: J.uses_fp = true; return vhoriz(pp == 1 ? 8 : 4, pp == 1 ? 240 : 228);
	case 0x7d: J.uses_fp = true; return vhoriz(pp == 1 ? 8 : 4, pp == 1 ? 241 : 229);
	case 0xd0: J.uses_fp = true; return vaddsub(pp == 1);
	case 0x6e:
		if (!pp)
			return false;
		if (i->mod3) {
			reg_get(i->rm, i->rex & 8 ? 3 : 2);
			ext(i->rex & 8 ? 3 : 2);
			lset(L_T);
			vzero();
			lget(L_T); X64_SET(0);
		} else {
			ea(); vload(i->rex & 8 ? 8 : 4);
		}
		xset(reg);
		return true;
	case 0x7e:
		if (pp == 2) {
			if (!i->mod3) {
				ea(); vload(8); xset(reg);
				return true;
			}
			vzero();
			xget(i->rm); X64_GET(0); X64_SET(0); xset(reg);
			return true;
		}
		if (pp != 1)
			return false;
		if (i->mod3) {
			xget(reg);
			if (i->rex & 8)
				X64_GET(0);
			else
				X32_GET(0);
			reg_set(i->rm, i->rex & 8 ? 3 : 2);
		} else {
			ea(); xget(reg); lset(L_V);
			vstore(i->rex & 8 ? 8 : 4, L_V);
		}
		return true;
	case 0xd6:
		if (pp != 1)
			return false;
		if (i->mod3) {
			vzero();
			xget(reg); X64_GET(0); X64_SET(0); xset(i->rm);
			return true;
		}
		ea(); xget(reg); lset(L_V);
		vstore(8, L_V);
		return true;
	case 0x70:
		if (pp == 0)
			return false;
		{
			u8 l[16];

			for (k = 0; k < 16; k++) {
				u32 e;

				if (pp == 1) {
					l[k] = (imm >> 2 * (k >> 2) & 3) * 4 + (k & 3);
					continue;
				}
				e = k >> 1;
				if (pp == 3 && e < 4)
					e = imm >> 2 * e & 3;
				else if (pp == 2 && e >= 4)
					e = 4 + (imm >> 2 * (e - 4) & 3);
				l[k] = e * 2 + (k & 1);
			}
			xrm(16); ltee(L_V); lget(L_V);
			shuffle(l);
			xset(reg);
		}
		return true;
	case 0xc6:
		if (pp == 0)
			return vshuf_e(4, (const u8[]){ imm & 3, imm >> 2 & 3, 4 + (imm >> 4 & 3), 4 + (imm >> 6) });
		if (pp == 1)
			return vshuf_e(8, (const u8[]){ imm & 1, 2 + (imm >> 1 & 1) });
		return false;
	case 0xc2: {
		static const u8 c32x[8] = { 65, 67, 69, 0, 66, 67, 69, 0 }, c64x[8] = { 71, 73, 75, 0, 72, 73, 75, 0 };
		u32 p = imm & 7;

		J.uses_fp = true;
		if (pp >= 2) {
			clobber_fcmp();
			rmf(d); lset(d ? L_FY : L_GY);
			xget(reg);
			if (d)
				F64_GET(0), lset(L_FX);
			else
				F32_GET(0), lset(L_GX);
			{
				u32 x = d ? L_FX : L_GX, y = d ? L_FY : L_GY;

				fz(d, x, false);
				fz(d, y, false);
				xget(reg);
				if ((p & 3) == 3) {
					lget(x); lget(x); O(d ? F64_NE : F32_NE);
					lget(y); lget(y); O(d ? F64_NE : F32_NE); O(I32_OR);
				} else {
					lget(x); lget(y);
					O((p & 3) == 0 ? (d ? F64_EQ : F32_EQ) : (p & 3) == 1 ? (d ? F64_LT : F32_LT) : (d ? F64_LE : F32_LE));
				}
				if (p & 4)
					not_();
				if (d) {
					O(I64_EXT_U); lset(L_T); c64(0); lget(L_T); O(I64_SUB); X64_SET(0);
				} else {
					lset(L_T32); c32(0); lget(L_T32); O(I32_SUB); X32_SET(0);
				}
				xset(reg);
			}
			return true;
		}
		fz_operands(d);
		if ((p & 3) == 3) {
			lget(L_W); lget(L_W); SIMD(d ? 72 : 66);
			lget(L_V); lget(L_V); SIMD(d ? 72 : 66); SIMD(80);
		} else {
			lget(L_W); lget(L_V); SIMD(d ? c64x[p & 3] : c32x[p & 3]);
		}
		if (p & 4)
			SIMD(77);
		xset(reg);
		return true;
	}
	case 0x71: case 0x72: case 0x73: {
		u32 n = i->modrm >> 3 & 7;

		if (pp != 1 || !i->mod3)
			return false;
		if (op == 0x73 && (n == 3 || n == 7)) {
			u8 l[16];

			/* shuffle(x, zero) */
			for (k = 0; k < 16; k++) {
				s32 s = n == 3 ? (s32)k + (s32)imm : (s32)k - (s32)imm;

				l[k] = s < 0 || s > 15 ? 16 : s;
			}
			xget(i->rm);
			vzero();
			shuffle(l);
			xset(i->rm);
			return true;
		}
		{
			u32 bits = op == 0x71 ? 16 : op == 0x72 ? 32 : 64, s;

			if (n != 2 && n != 6 && !(n == 4 && op != 0x73))
				return false;
			if (imm >= bits) {
				if (n != 4) {
					vzero();
					xset(i->rm);
					return true;
				}
				imm = bits - 1;
			}
			s = op == 0x71 ? 139 : op == 0x72 ? 171 : 203;	/* shl, shr_s, shr_u */
			s += n == 6 ? 0 : n == 4 ? 1 : 2;
			xget(i->rm); c32(imm); SIMD(s); xset(i->rm);
		}
		return true;
	}
	case 0xc4:
		if (pp != 1)
			return false;
		if (i->mod3)
			reg_get(i->rm, 2);
		else
			ea(), mload(1);
		lset(L_T32);
		xget(reg); lget(L_T32); lane(26, imm & 7); xset(reg);
		return true;
	case 0xc5:
		if (pp != 1 || !i->mod3)
			return false;
		xget(i->rm); lane(25, imm & 7); reg_set(reg, 2);
		return true;
	case 0xd7:
		if (pp != 1 || !i->mod3)
			return false;
		xget(i->rm); SIMD(100); reg_set(reg, 2);
		return true;
	}

	/* packed integers */
	if (pp != 1)
		return false;
	switch (op) {
	case 0x60: return vshuf_e(1, (const u8[]){ 0, 16, 1, 17, 2, 18, 3, 19, 4, 20, 5, 21, 6, 22, 7, 23 });
	case 0x61: return vshuf_e(2, (const u8[]){ 0, 8, 1, 9, 2, 10, 3, 11 });
	case 0x62: return vshuf_e(4, (const u8[]){ 0, 4, 1, 5 });
	case 0x68: return vshuf_e(1, (const u8[]){ 8, 24, 9, 25, 10, 26, 11, 27, 12, 28, 13, 29, 14, 30, 15, 31 });
	case 0x69: return vshuf_e(2, (const u8[]){ 4, 12, 5, 13, 6, 14, 7, 15 });
	case 0x6a: return vshuf_e(4, (const u8[]){ 2, 6, 3, 7 });
	case 0x6c: return vshuf_e(8, (const u8[]){ 0, 2 });
	case 0x6d: return vshuf_e(8, (const u8[]){ 1, 3 });
	case 0x63: return vbin(101, false);
	case 0x67: return vbin(102, false);
	case 0x6b: return vbin(133, false);
	case 0x64: return vbin(39, false);
	case 0x65: return vbin(49, false);
	case 0x66: return vbin(59, false);
	case 0x74: return vbin(35, false);
	case 0x75: return vbin(45, false);
	case 0x76: return vbin(55, false);
	case 0xd4: return vbin(206, false);
	case 0xd5: return vbin(149, false);
	case 0xd8: return vbin(115, false);
	case 0xd9: return vbin(147, false);
	case 0xda: return vbin(119, false);
	case 0xdc: return vbin(112, false);
	case 0xdd: return vbin(144, false);
	case 0xde: return vbin(121, false);
	case 0xe0: return vbin(123, false);
	case 0xe3: return vbin(155, false);
	case 0xe8: return vbin(114, false);
	case 0xe9: return vbin(146, false);
	case 0xea: return vbin(150, false);
	case 0xec: return vbin(111, false);
	case 0xed: return vbin(143, false);
	case 0xee: return vbin(152, false);
	case 0xf5: return vbin(186, false);
	case 0xf6:			/* psadbw */
		xrm(16); lset(L_V);
		xget(reg); lget(L_V); SIMD(115); lget(L_V); xget(reg); SIMD(115); SIMD(80);	/* a - b or b - a, the other is 0 */
		SIMD(125); SIMD(127); lset(L_V);				/* sums of 2, then of 4 */
		lget(L_V); c32(32); SIMD(203); lget(L_V); SIMD(206); c32(32); SIMD(205);
		xset(reg);
		return true;
	case 0xf8: return vbin(113, false);
	case 0xf9: return vbin(145, false);
	case 0xfa: return vbin(177, false);
	case 0xfb: return vbin(209, false);
	case 0xfc: return vbin(110, false);
	case 0xfd: return vbin(142, false);
	case 0xfe: return vbin(174, false);
	case 0xe4:
	case 0xe5: {			/* pmulhuw, pmulhw */
		u32 s = op == 0xe5 ? 156 : 158;

		xrm(16); lset(L_V);
		xget(reg); lget(L_V); SIMD(s + 32); xget(reg); lget(L_V); SIMD(s + 33);
		shuffle((const u8[]){ 2, 3, 6, 7, 10, 11, 14, 15, 18, 19, 22, 23, 26, 27, 30, 31 });
		xset(reg);
		return true;
	}
	case 0xf4: {			/* pmuludq */
		static const u8 l[16] = { 0, 1, 2, 3, 8, 9, 10, 11, 0, 1, 2, 3, 8, 9, 10, 11 };

		xrm(16); lset(L_V);
		xget(reg); xget(reg); shuffle(l);
		lget(L_V); lget(L_V); shuffle(l);
		SIMD(222);
		xset(reg);
		return true;
	}
	case 0xd1: case 0xd2: case 0xd3: case 0xe1: case 0xe2: case 0xf1: case 0xf2: case 0xf3: {
		u32 bits = 8 << (op & 3), s = (op & 3) == 1 ? 139 : (op & 3) == 2 ? 171 : 203;
		bool left = op >= 0xf0, ar = (op & 0xf0) == 0xe0;

		xrm(16); X64_GET(0); lset(L_T);
		lget(L_T); c64(bits); O(I64_LT_U); lset(L_T32);
		if (ar) {
			lget(L_T); c64(bits - 1); lget(L_T32); O(SELECT); lset(L_T);
		}
		xget(reg); lget(L_T); O(I32_WRAP); SIMD(s + (left ? 0 : ar ? 1 : 2));
		if (!ar) {
			vzero();
			lget(L_T32); vselect();
		}
		xset(reg);
		return true;
	}
	}
	return false;
}

static bool sse_0f38(u32 op, u32 pp)
{
	u32 reg = J.i->reg, k;

	if (pp != 1)
		return false;
	switch (op) {
	case 0x01: return vhoriz(2, 142);
	case 0x02: return vhoriz(4, 174);
	case 0x03: return vhoriz(2, 143);
	case 0x05: return vhoriz(2, 145);
	case 0x06: return vhoriz(4, 177);
	case 0x07: return vhoriz(2, 146);
	case 0x04:			/* pmaddubsw: the odd bytes, then the even ones */
		xrm(16); lset(L_V);
		for (k = 0; k < 2; k++) {
			xget(reg);
			if (k) {
				c32(8); SIMD(139);
			}
			c32(8); SIMD(141);
			lget(L_V);
			if (k) {
				c32(8); SIMD(139);
			}
			c32(8); SIMD(140);
			SIMD(149);
		}
		SIMD(143);
		xset(reg);
		return true;
	case 0x08: case 0x09: case 0x0a: {	/* psign: negate, keep or clear */
		u32 z = op & 3, sh = 108 + 32 * z;

		xrm(16); lset(L_V);
		lget(L_V); c32((8 << z) - 1); SIMD(sh); lset(L_W);
		xget(reg); lget(L_W); SIMD(81); lget(L_W); SIMD(113 + 32 * z);
		lget(L_V); vzero(); SIMD(35 + 10 * z); SIMD(79);
		xset(reg);
		return true;
	}
	case 0x0b:			/* pmulhrsw: only -1 * -1 differs */
		xrm(16); lset(L_V);
		xget(reg); lget(L_V); SIMD(130);
		xget(reg); lget(L_V); SIMD(78); xget(reg); lget(L_V); SIMD(45); SIMD(78); c32(-0x8000); SIMD(16); SIMD(45);
		SIMD(81);
		xset(reg);
		return true;
	case 0x28: {			/* pmuldq */
		static const u8 l[16] = { 0, 1, 2, 3, 8, 9, 10, 11, 0, 1, 2, 3, 8, 9, 10, 11 };

		xrm(16); lset(L_V);
		xget(reg); xget(reg); shuffle(l);
		lget(L_V); lget(L_V); shuffle(l);
		SIMD(220);
		xset(reg);
		return true;
	}
	case 0x2a:
		if (J.i->mod3)
			return false;
		xrm(16);
		break;
	case 0x00:
		xrm(16); c32(0x8f); SIMD(15); SIMD(78); lset(L_V);
		xget(reg); lget(L_V); SIMD(14); xset(reg);
		return true;
	case 0x10: case 0x14: case 0x15:
		xrm(16); lset(L_V);
		lget(L_V); xget(reg);
		xget(0); c32(op == 0x10 ? 7 : op == 0x14 ? 31 : 63); SIMD(op == 0x10 ? 108 : op == 0x14 ? 172 : 204);
		SIMD(82); xset(reg);
		return true;
	case 0x17:
		xrm(16); lset(L_V);
		if (J.live) {
			c32(0); c32(FL_ZF); xget(reg); lget(L_V); SIMD(78); SIMD(83); O(SELECT);
			c32(0); c32(FL_CF); lget(L_V); xget(reg); SIMD(79); SIMD(83); O(SELECT);
			O(I32_OR);
			flags_word();
		}
		return true;
	case 0x1c: xrm(16); SIMD(96); break;
	case 0x1d: xrm(16); SIMD(128); break;
	case 0x1e: xrm(16); SIMD(160); break;
	case 0x20: xrm(8); SIMD(135); break;
	case 0x23: xrm(8); SIMD(167); break;
	case 0x25: xrm(8); SIMD(199); break;
	case 0x30: xrm(8); SIMD(137); break;
	case 0x33: xrm(8); SIMD(169); break;
	case 0x35: xrm(8); SIMD(201); break;
	case 0x21: xrm(4); SIMD(135); SIMD(167); break;
	case 0x24: xrm(4); SIMD(167); SIMD(199); break;
	case 0x31: xrm(4); SIMD(137); SIMD(169); break;
	case 0x34: xrm(4); SIMD(169); SIMD(201); break;
	case 0x29: return vbin(214, false);
	case 0x37: return vbin(217, false);
	case 0x2b: return vbin(134, false);
	case 0x38: return vbin(118, false);
	case 0x39: return vbin(182, false);
	case 0x3a: return vbin(151, false);
	case 0x3b: return vbin(183, false);
	case 0x3c: return vbin(120, false);
	case 0x3d: return vbin(184, false);
	case 0x3e: return vbin(153, false);
	case 0x3f: return vbin(185, false);
	case 0x40: return vbin(181, false);
	default:
		return false;
	}
	xset(reg);
	return true;
}

static bool sse_0f3a(u32 op, u32 pp)
{
	const struct x86_insn *i = J.i;
	u32 imm = (u8)i->imm, reg = i->reg, k;
	u8 l[16];

	if (pp != 1)
		return false;
	switch (op) {
	case 0x0f:
		if (imm > 15)
			return false;
		for (k = 0; k < 16; k++)
			l[k] = k + imm;
		xrm(16); xget(reg); shuffle(l); xset(reg);
		return true;
	case 0x0c: case 0x0d: case 0x0e:
		for (k = 0; k < 16; k++)
			l[k] = k + (imm >> (op == 0x0c ? k >> 2 : op == 0x0d ? k >> 3 : k >> 1) & 1) * 16;
		return vshuf(l, 16);
	case 0x0a: case 0x0b: {
		static const u8 r32[4] = { F32_NEAREST, F32_FLOOR, F32_CEIL, F32_TRUNC };
		static const u8 r64[4] = { F64_NEAREST, F64_FLOOR, F64_CEIL, F64_TRUNC };
		u32 rc = imm & 4 ? 0 : imm & 3;		/* the prologue has checked MXCSR */

		J.uses_fp = true;
		rmf(op == 0x0b); lset(op == 0x0b ? L_FR : L_GR);
		fz(op == 0x0b, op == 0x0b ? L_FR : L_GR, false);
		lget(op == 0x0b ? L_FR : L_GR); O(op == 0x0b ? r64[rc] : r32[rc]); quiet(op == 0x0b); lset(op == 0x0b ? L_FR : L_GR);
		xget(reg);
		if (op == 0x0b)
			lget(L_FR), F64_SET(0);
		else
			lget(L_GR), F32_SET(0);
		xset(reg);
		return true;
	}
	case 0x08: case 0x09: {
		static const u8 r32[4] = { 106, 104, 103, 105 }, r64[4] = { 148, 117, 116, 122 };
		u32 rc = imm & 4 ? 0 : imm & 3;

		J.uses_fp = true;
		xrm(16); lset(L_V); vfz(op == 9, L_V, false);
		lget(L_V); SIMD(op == 9 ? r64[rc] : r32[rc]); xset(reg);
		return true;
	}
	case 0x14: case 0x15: case 0x16: case 0x17: {
		u32 z = op == 0x14 ? 0 : op == 0x15 ? 1 : i->rex & 8 && op == 0x16 ? 3 : 2;

		if (!i->mod3)
			ea();
		xget(reg);
		if (z == 0)
			lane(22, imm & 15);
		else if (z == 1)
			lane(25, imm & 7);
		else if (z == 2)
			X32_GET(imm & 3);
		else
			X64_GET(imm & 1);
		if (i->mod3) {
			reg_set(i->rm, z == 3 ? 3 : 2);
		} else {
			lset(LT(z));
			mstore(z, LT(z));
		}
		return true;
	}
	case 0x21: {			/* insertps */
		u32 to = imm >> 4 & 3, from = i->mod3 ? imm >> 6 : 0;

		for (k = 0; k < 16; k++)
			l[k] = k >> 2 == to ? 16 + from * 4 + (k & 3) : k;
		xrm(4); lset(L_V);
		xget(reg); lget(L_V); shuffle(l);
		vkeep(4, ~imm & 15);
		xset(reg);
		return true;
	}
	case 0x40: case 0x41: {		/* dpps, dppd */
		bool d = op == 0x41;
		u32 all = d ? 3 : 15, esz = d ? 8 : 4;

		J.uses_fp = true;
		fz_operands(d);
		lget(L_W); lget(L_V); SIMD(d ? 242 : 230);
		vkeep(d ? 8 : 4, imm >> 4 & all);
		lset(L_V);
		vfz(d, L_V, true);
		for (; esz <= 8; esz *= 2) {	/* neighbours, then halves; every lane in the same order, for the sake of NaNs */
			u32 h;

			for (h = 0; h < 2; h++) {
				for (k = 0; k < 16; k++)
					l[k] = (esz == 8 ? h * 8 : (k & 8) + h * 4) + k % (d ? 8 : 4);
				lget(L_V); lget(L_V); shuffle(l);
			}
			SIMD(d ? 240 : 228); lset(L_V);
			vfz(d, L_V, true);
		}
		lget(L_V);
		vkeep(d ? 8 : 4, imm & all);
		xset(reg);
		return true;
	}
	case 0x20: case 0x22: {
		u32 z = op == 0x20 ? 0 : i->rex & 8 ? 3 : 2;

		if (i->mod3)
			reg_get(i->rm, z == 3 ? 3 : 2);
		else
			ea(), mload(z);
		lset(LT(z));
		xget(reg); lget(LT(z));
		if (z == 0)
			lane(23, imm & 15);
		else if (z == 2)
			X32_SET(imm & 3);
		else
			X64_SET(imm & 1);
		xset(reg);
		return true;
	}
	}
	return false;
}

#include "jit_avx.h"

/* ------------------------------------------------------------ dispatch */

static void leave_indirect(void)	/* pops the new rip */
{
	lset(L_RIP);
	j_indirect(true);
}

/* rep movs, rep stos: whole pages at a time; what is left goes to the interpreter */
static bool rep_string(u32 op, u32 z)
{
	if (J.i->pfx & (P_A16 | P_F2) || J.i->seg || (!J.m32 && J.i->pfx & P_A32))
		return false;
	if (!(J.i->pfx & P_F3)) {		/* just one; musl's memcpy() begins and ends with these */
		ldx32(offsetof(struct x86_cpu, eflags)); c32(FL_DF); O(I32_AND); step_if();
		if (op < 0xa6) {
			rget(RSI); lset(L_VA);
			J.stack = false;
			mload(z); lset(LT(z));
		} else {
			reg_get(RAX, z); lset(LT(z));
		}
		rget(RDI); lset(L_VA);
		J.stack = false;
		mstore(z, LT(z));
		sp_plus(RDI, 1 << z); rset(RDI);
		if (op < 0xa6) {
			sp_plus(RSI, 1 << z); rset(RSI);
		}
		return true;
	}
	rget(RDI); rget(op < 0xa6 ? RSI : RAX); rget(RCX); c32(op << 2 | z); call(H_REP); lset(L_T);
	rget(RCX); lget(L_T); O(I64_SUB); c64(z); O(I64_SHL); lset(L_A);
	rget(RDI); lget(L_A); O(I64_ADD); rset(RDI);
	if (op < 0xa6) {
		rget(RSI); lget(L_A); O(I64_ADD); rset(RSI);
	}
	lget(L_T); rset(RCX);
	lget(L_T); O(I64_EQZ); not_(); step_if();
	return true;
}

void j_insn(void)
{
	const struct x86_insn *i = J.i;
	u32 op = i->op, z = op & 1 ? i->lsz : 0, n = i->modrm >> 3 & 7;

	if (x86_insn_ends_block(i))
		j_x87_flush();
	if (i->pfx & P_A16)		/* nobody uses it */
		goto rare;
	switch (op) {
	case 0xd8 ... 0xdf:
		if (!x87())
			break;
		return;
	case 0x00 ... 0x3f:
		n = op >> 3;
		/* xor r,r and sub r,r */
		if ((op == 0x31 || op == 0x33 || op == 0x29 || op == 0x2b) && i->mod3 && i->reg == i->rm && z >= 2) {
			c64(0); rset(i->rm);
			if (J.live) {
				c64(0); lset(L_CCD);
				set_kind(CC_LOGIC, z);
			}
			return;
		}
		switch (op & 7) {
		case 0:
		case 1:
			if (n == 7)
				rm_get(z);
			else
				rmw_get(z);
			lset(LA(z));
			reg_get(i->reg, z); lset(LB(z));
			alu(n, z);
			if (n != 7)
				rmw_put(z, LT(z));
			return;
		case 2:
		case 3:
			rm_get(z); lset(LB(z));
			reg_get(i->reg, z); lset(LA(z));
			alu(n, z);
			if (n != 7) {
				lget(LT(z)); reg_set(i->reg, z);
			}
			return;
		default:
			rget(RAX);
			if (z != 3) {
				O(I32_WRAP); clean(z);
			}
			lset(LA(z));
			cT(i->imm & x86_szmask[z], z); lset(LB(z));
			alu(n, z);
			if (n != 7) {
				lget(LT(z)); reg_set(RAX, z);
			}
			return;
		}
	case 0x80: case 0x81: case 0x83:
		if (n == 7)
			rm_get(z);
		else
			rmw_get(z);
		lset(LA(z));
		cT(i->imm & x86_szmask[z], z); lset(LB(z));
		alu(n, z);
		if (n != 7)
			rmw_put(z, LT(z));
		return;
	case 0x50 ... 0x57:
		if (i->lsz == 1)
			break;
		rget(i->rm); lset(L_T);
		push(L_T);
		return;
	case 0x58 ... 0x5f:
		if (i->lsz == 1)
			break;
		rget(RSP); lset(L_VA);
		slot_load(); lset(L_T);
		sp_plus(RSP, J.m32 ? 4 : 8); rset(RSP);
		lget(L_T); rset(i->rm);
		return;
	case 0x63:
		if (i->lsz != 3)
			break;
		rm_get(2); O(I64_EXT_S); rset(i->reg);
		return;
	case 0x68:
	case 0x6a:
		if (i->lsz == 1)
			break;
		c64(i->imm); lset(L_T);
		push(L_T);
		return;
	case 0x69:
	case 0x6b:
		z = i->lsz;
		rm_get(z); lset(LA(z));
		cT(i->imm & x86_szmask[z], z); lset(LB(z));
		imul_trunc(z);
		lget(LT(z)); reg_set(i->reg, z);
		return;
	case M1(0xaf):
		z = i->lsz;
		rm_get(z); lset(LB(z));
		reg_get(i->reg, z); lset(LA(z));
		imul_trunc(z);
		lget(LT(z)); reg_set(i->reg, z);
		return;
	case 0x84:
	case 0x85:
		if (!J.live && i->mod3)
			return;
		rm_get(z);
		if (!(i->mod3 && i->rm == i->reg)) {
			reg_get(i->reg, z); OP(AND, z);
		}
		lset(LT(z));
		flags(CC_LOGIC, z, LT(z), 0);
		return;
	case 0xa8:
	case 0xa9:
		rget(RAX);
		if (z != 3)
			O(I32_WRAP);
		cT(i->imm & x86_szmask[z], z); OP(AND, z); lset(LT(z));
		flags(CC_LOGIC, z, LT(z), 0);
		return;
	case 0x86:
	case 0x87:
		rmw_get(z); lset(LA(z));
		reg_get(i->reg, z); lset(LB(z));
		rmw_put(z, LB(z));
		lget(LA(z)); reg_set(i->reg, z);
		return;
	case 0x88:
	case 0x89:
		if (i->mod3) {
			reg_get(i->reg, z); reg_set(i->rm, z);
			return;
		}
		ea();
		reg_get(i->reg, z); lset(LT(z));
		mstore(z, LT(z));
		return;
	case 0x8a:
	case 0x8b:
		rm_get(z); reg_set(i->reg, z);
		return;
	case 0x8d:
		if (i->mod3)
			break;
		ea_noseg();
		if (i->lsz != 3)
			O(I32_WRAP);
		reg_set(i->reg, i->lsz);
		return;
	case 0x90 ... 0x97:
		if (i->rm == 0)
			return;
		z = i->lsz;
		reg_get(RAX, z); lset(LA(z));
		reg_get(i->rm, z); reg_set(RAX, z);
		lget(LA(z)); reg_set(i->rm, z);
		return;
	case 0x98:
		if (i->lsz == 3) {
			rget(RAX); O(I64_EXT32_S); rset(RAX);
		} else if (i->lsz == 2) {
			rget(RAX); O(I32_WRAP); O(I32_EXT16_S); O(I64_EXT_U); rset(RAX);
		} else {
			break;
		}
		return;
	case 0x99:
		if (i->lsz == 3) {
			rget(RAX); c64(63); O(I64_SHR_S); rset(RDX);
		} else if (i->lsz == 2) {
			rget(RAX); O(I32_WRAP); c32(31); O(I32_SHR_S); O(I64_EXT_U); rset(RDX);
		} else {
			break;
		}
		return;
	case 0xa4: case 0xa5: case 0xaa: case 0xab:
		if (rep_string(op, z))
			return;
		break;
	case 0xb0 ... 0xb7:
		c32(i->imm & 0xff); reg_set(i->rm, 0);
		return;
	case 0xb8 ... 0xbf:
		if (i->lsz == 1)
			c32(i->imm), reg_set(i->rm, 1);
		else
			c64(i->imm), rset(i->rm);
		return;
	case 0xc0: case 0xc1: case 0xd0 ... 0xd3:
		shift_op(n, z);
		return;
	case 0xc6:
	case 0xc7:
		if (n)
			break;
		if (i->mod3) {
			if (z == 3)
				c64(i->imm);
			else
				c32(i->imm);
			reg_set(i->rm, z);
			return;
		}
		ea();
		cT(i->imm & x86_szmask[z], z); lset(LT(z));
		mstore(z, LT(z));
		return;
	case 0xc2:
	case 0xc3:
		if (J.m32 && i->lsz == 1)
			break;
		rget(RSP); lset(L_VA);
		slot_load(); lset(L_T);
		sp_plus(RSP, (J.m32 ? 4 : 8) + (op == 0xc2 ? i->imm : 0)); rset(RSP);
		lget(L_T); code_tag(); lset(L_RIP);
		j_return();
		return;
	case 0xc9:
		if (J.m32 && i->lsz == 1)
			break;
		rget(RBP); lset(L_VA);
		slot_load(); lset(L_T);
		sp_plus(RBP, J.m32 ? 4 : 8); rset(RSP);
		lget(L_T); rset(RBP);
		return;
	case 0xe8:
		lget(L_PC0); c64(J.next); O(I64_ADD); lset(L_T);
		push(L_T);
		j_note_call(J.next);
		j_goto(J.next + i->imm);
		return;
	case 0xf6:
	case 0xf7:
		group3(z);
		return;
	case 0xfe:
	case 0xff:
		if (n < 2) {
			rmw_get(z); lset(LA(z));
			if (J.live) {
				if (J.live & B_CF)
					keep_carry(CC(n ? CC_DEC : CC_INC, z));
				else
					c64(0), lset(L_CCS), set_kind(n ? CC_DEC : CC_INC, z);
				J.kind = n ? CC_DEC : CC_INC;
				J.lsz = z;
			}
			lget(LA(z)); cT(1, z);
			if (n)
				OP(SUB, z);
			else
				OP(ADD, z);
			clean(z); lset(LT(z));
			if (J.live) {
				lget(LT(z)); ext(z); lset(L_CCD);
			}
			rmw_put(z, LT(z));
			return;
		}
		if (op == 0xff && n == 2) {
			rm_code(); lset(L_A);
			lget(L_PC0); c64(J.next); O(I64_ADD); lset(L_T);
			push(L_T);
			j_note_call(J.next);
			if (i->pad)
				j_predicted(i->imm);
			lget(L_A);
			leave_indirect();
			return;
		}
		if (op == 0xff && n == 4) {
			rm_code(); lset(L_A);
			if (i->pad)
				j_predicted(i->imm);
			lget(L_A);
			leave_indirect();
			return;
		}
		if (op == 0xff && n == 6 && i->lsz != 1) {
			rm_get(J.m32 ? 2 : 3);
			if (J.m32)
				O(I64_EXT_U);
			lset(L_T);
			push(L_T);
			return;
		}
		break;
	case 0xf4 ... 0xf5: case 0xf8 ... 0xfd:
		break;

	case M1(0x0d): case M1(0x18) ... M1(0x1f):
		return;
	case M1(0x40) ... M1(0x4f):
		z = i->lsz;
		rm_get(z); lset(LA(z));
		reg_get(i->reg, z); lset(LB(z));
		lget(LA(z)); lget(LB(z)); j_cond(op & 15); O(SELECT);
		reg_set(i->reg, z);
		return;
	case M1(0x90) ... M1(0x9f):
		if (i->mod3) {
			j_cond(op & 15); reg_set(i->rm, 0);
			return;
		}
		ea();
		j_cond(op & 15); lset(L_T32);
		mstore(0, L_T32);
		return;
	case M1(0xa3): case M1(0xab): case M1(0xb3): case M1(0xbb): case M1(0xba):
		bit_op(i->lsz);
		return;
	case M1(0xa4): case M1(0xac): {
		u32 cnt = i->imm & (i->lsz == 3 ? 63 : 31), bits = 8 << i->lsz;

		z = i->lsz;
		if (z < 2 || !cnt)
			break;
		rmw_get(z); lset(LA(z));
		reg_get(i->reg, z); lset(LB(z));
		lget(LA(z)); cT(cnt, z);
		if (op == M1(0xa4))
			OP(SHL, z);
		else
			OP(SHR_U, z);
		lget(LB(z)); cT(bits - cnt, z);
		if (op == M1(0xa4))
			OP(SHR_U, z);
		else
			OP(SHL, z);
		OP(OR, z); lset(LT(z));
		if (J.live) {
			lget(LA(z)); cT(cnt - 1, z);
			if (op == M1(0xa4))
				OP(SHL, z);
			else
				OP(SHR_U, z);
			ext(z); lset(L_CCS);
			flags(op == M1(0xa4) ? CC_SHL : CC_SAR, z, LT(z), 0);
		}
		rmw_put(z, LT(z));
		return;
	}
	case M1(0xb0):
	case M1(0xb1):
		if (z < 2)
			break;
		rmw_get(z); lset(LA(z));
		rget(RAX);
		if (z == 2)
			O(I32_WRAP);
		lset(LB(z));
		if (J.live) {
			lget(LB(z)); ext(z); lset(L_FA);
			lget(LB(z)); lget(LA(z)); OP(SUB, z); lset(LT(z));
			flags(CC_SUB, z, LT(z), LA(z));
		}
		lget(LA(z)); lget(LB(z)); OP(EQ, z);
		IF();
		reg_get(i->reg, z); lset(LT(z));
		rmw_put(z, LT(z));
		ELSE();
		lget(LA(z)); reg_set(RAX, z);
		END();
		return;
	case M1(0xc0):
	case M1(0xc1):
		if (i->mod3)
			break;
		rmw_get(z); lset(LA(z));
		reg_get(i->reg, z); lset(LB(z));
		alu(0, z);
		rmw_put(z, LT(z));
		lget(LA(z)); reg_set(i->reg, z);
		return;
	case M1(0xb6):
	case M1(0xb7):
		rm_get(op & 1);
		if (i->lsz == 3)
			O(I64_EXT_U);
		reg_set(i->reg, i->lsz);
		return;
	case M1(0xbe):
	case M1(0xbf):
		rm_get(op & 1); sx(op & 1);
		if (i->lsz == 3)
			O(I64_EXT_S);
		reg_set(i->reg, i->lsz);
		return;
	case M1(0xb8):
	case M1(0xbc):
	case M1(0xbd):
		z = i->lsz;
		if (z < 2)
			break;
		rm_get(z); lset(LA(z));
		if (op == M1(0xb8)) {
			if (!(i->pfx & P_F3))
				break;
			lget(LA(z)); OP(POPCNT, z); reg_set(i->reg, z);
			if (J.live) {
				c32(FL_ZF); c32(0); lget(LA(z)); OP(EQZ, z); O(SELECT);
				flags_word();
			}
			return;
		}
		lget(LA(z));
		if (op == M1(0xbc))
			OP(CTZ, z);
		else
			OP(CLZ, z);
		if (i->pfx & P_F3) {
			ltee(LT(z)); reg_set(i->reg, z);
			if (J.live) {
				lget(LA(z)); OP(EQZ, z);
				lget(LT(z)); OP(EQZ, z); c32(6); O(I32_SHL); O(I32_OR);
				flags_word();
			}
			return;
		}
		if (op == M1(0xbd)) {
			cT((8 << z) - 1, z); OP(XOR, z);
		}
		ext(z);
		rget(i->reg);		/* unchanged, all of it, if the source is zero */
		lget(LA(z)); OP(EQZ, z); O(I32_EQZ); O(SELECT);
		rset(i->reg);
		flags(CC_LOGIC, z, LA(z), 0);
		return;
	case M1(0xc3):
		if (i->mod3 || i->pfx & (P_66 | P_F3 | P_F2))
			break;
		z = i->lsz;
		ea();
		reg_get(i->reg, z); lset(LT(z));
		mstore(z, LT(z));
		return;
	case M1(0xc8) ... M1(0xcf):
		if (i->lsz == 2) {
			rget(i->rm); O(I32_WRAP); ltee(L_A32); c32(8); O(I32_ROTL); c32(0x00ff00ff); O(I32_AND);
			lget(L_A32); c32(8); O(I32_ROTR); c32((s32)0xff00ff00); O(I32_AND); O(I32_OR);
			reg_set(i->rm, 2);
			return;
		}
		if (i->lsz == 3) {
			rget(i->rm); ltee(L_A); c64(8); O(I64_SHR_U); c64(0x00ff00ff00ff00ffLL); O(I64_AND);
			lget(L_A); c64(0x00ff00ff00ff00ffLL); O(I64_AND); c64(8); O(I64_SHL); O(I64_OR); ltee(L_A);
			c64(16); O(I64_SHR_U); c64(0x0000ffff0000ffffLL); O(I64_AND);
			lget(L_A); c64(0x0000ffff0000ffffLL); O(I64_AND); c64(16); O(I64_SHL); O(I64_OR);
			c64(32); O(I64_ROTL);
			rset(i->rm);
			return;
		}
		break;
	default:
		if (op >= V1(0)) {
			struct jctx before = J;
			u32 hints = j_hints();

			J.novec = false;
			if (vex() && !J.novec) {
				J.i = i;
				return;
			}
			J = before;
			j_hints_back(hints);
			break;
		}
		if (op >= 0x100 && op < 0x400) {
			u32 pp = i->pfx & P_F3 ? 2 : i->pfx & P_F2 ? 3 : i->pfx & P_66 ? 1 : 0;
			u32 map = op >> 8, o = op & 0xff;

			struct jctx before = J;
			u32 hints = j_hints();

			J.novec = false;
			if (map == 1 ? sse_0f(o, pp) : map == 2 ? (o < 0xf0 && sse_0f38(o, pp)) : sse_0f3a(o, pp)) {
				if (!J.novec)
					return;
				J = before;		/* as if nothing had been there */
				j_hints_back(hints);
			}
		}
	}
rare:
	fallback();
	/* the interpreter has moved rip on; after a jump we must follow it */
	if (x86_insn_ends_block(i) || op == M1(0xae) || op == V1(0xae)) {
		if (op == M1(0xae) || op == V1(0xae)) {	/* ldmxcsr, fxrstor, xrstor: the FP mode may have changed */
			if ((i->modrm >> 3 & 7) != 2 && (i->modrm >> 3 & 7) != 1 && (i->modrm >> 3 & 7) != 5)
				return;
			if (i->mod3)
				return;
			J.ended = true;
		}
		O(0x0f);
	}
}

/* ------------------------------------------------- helpers called back */

#ifdef __wasm__
#define JH(name) __attribute__((export_name("x86_jh_" #name), used)) x86_jh_##name
#else
#define JH(name) x86_jh_##name
#endif

u64 JH(ld)(u64 va, u32 size);
u64 JH(ld)(u64 va, u32 size)
{
	const void *p = tlb_r_ptr(&x86, va, size);

	if (likely(p))		/* only the page of the stack has changed */
		return size == 8 ? *(const u64_u *)p : size == 4 ? *(const u32_u *)p : size == 2 ? *(const u16_u *)p : *(const u8 *)p;
	return x86_ld_slow(&x86, va, size);
}
void JH(st)(u64 va, u64 v, u32 size);
void JH(st)(u64 va, u64 v, u32 size)
{
	void *p = tlb_w_ptr(&x86, va, size);

	if (likely(p)) {
		__builtin_memcpy(p, &v, size);
	} else {
		u32 drops = x86.drops;

		x86_st_slow(&x86, va, v, size);
		/* That may have been this very code: leave.  The instruction is done once more, which changes nothing. */
		if (unlikely(x86.drops != drops) && !x86.exc)
			x86.exc = EXIT_STEP;
	}
}
/* Host address for a read-modify-write, 0 if there is none (exc is set). */
u32 JH(wptr)(u64 va, u32 size);
u32 JH(wptr)(u64 va, u32 size)
{
	if ((va & 4095) + size > 4096) {
		x86.exc = EXIT_STEP;
		return 0;
	}
	{
		void *p = tlb_w_ptr(&x86, va, size);
		u32 drops = x86.drops;

		if (likely(p))
			return (u32)(unsigned long)p;
		p = x86_walk_w(&x86, va, size);
		if (unlikely(x86.drops != drops) && p) {
			x86.exc = EXIT_STEP;
			return 0;
		}
		return (u32)(unsigned long)p;
	}
}
void JH(ldv)(u64 va, u32 size);
void JH(ldv)(u64 va, u32 size)
{
	x86.scratch[0] = x86.scratch[1] = 0;
	x86_rd_buf(&x86, va, x86.scratch, size);
}
void JH(stv)(u64 va, u32 size);
void JH(stv)(u64 va, u32 size)
{
	u32 drops = x86.drops;

	x86_wr_buf(&x86, va, x86.scratch, size);
	if (unlikely(x86.drops != drops) && !x86.exc)
		x86.exc = EXIT_STEP;
}
u32 JH(exec)(u32 insn);
u32 JH(exec)(u32 insn)
{
	struct x86_insn *i = (void *)(unsigned long)insn;
#ifdef JIT_STATS
	extern u64 x86_stats[];

	x86_stats[1024 + (i->op & 1023)]++;
#endif
	return x86_exec(&x86, i);
}
u32 JH(cond)(u32 op, u64 dst, u64 src, u32 cc);
u32 JH(cond)(u32 op, u64 dst, u64 src, u32 cc)
{
	x86.cc_op = op;
	x86.cc_dst = dst;
	x86.cc_src = src;
	return x86_cond(&x86, cc);
}
u32 JH(flags)(u32 op, u64 dst, u64 src);
u32 JH(flags)(u32 op, u64 dst, u64 src)
{
	x86.cc_op = op;
	x86.cc_dst = dst;
	x86.cc_src = src;
	return x86_get_arith_flags(&x86);
}
u64 JH(nan64)(u64 a, u64 b);
u64 JH(nan64)(u64 a, u64 b) { return x86_fix_nan64(&x86, a, b); }
u32 JH(nan32)(u32 a, u32 b);
u32 JH(nan32)(u32 a, u32 b) { return x86_fix_nan32(&x86, a, b); }
/* rep movs (0xa4, 0xa5) and stos of cnt elements; returns how many are left, because of a fault or something unusual */
u64 JH(rep)(u64 di, u64 si, u64 cnt, u32 what);
u64 JH(rep)(u64 di, u64 si, u64 cnt, u32 what)
{
	u32 lsz = what & 3, drops = x86.drops, total = 0;
	bool movs = what >> 2 < 0xa6, same = !((si ^ (si & 0xff) * 0x0101010101010101ULL) & x86_szmask[lsz]);

	if (x86.eflags & FL_DF)
		return cnt;
	while (cnt && total < 1 << 17) {
		u32 n = 4096 - (di & 4095), k;
		void *d, *s = NULL;

		if (movs && n > 4096 - (si & 4095))
			n = 4096 - (si & 4095);
		if ((u64)n > cnt << lsz)
			n = cnt << lsz;
		n &= ~((1u << lsz) - 1);
		if (!n)
			break;
		if (movs && !(s = tlb_r_ptr(&x86, si, 1)) && !(s = x86_walk(&x86, si, 0)))
			break;
		d = tlb_w_ptr(&x86, di, 1);
		if (!d && (!(d = x86_walk_w(&x86, di, n)) || x86.drops != drops))
			break;
		if (movs) {
			if ((u64)d - (u64)s < n)	/* the copy sees what it wrote */
				break;
			__builtin_memmove(d, s, n);
			si += n;
		} else if (same) {
			__builtin_memset(d, (u8)si, n);
		} else {
			for (k = 0; k < n; k += 1 << lsz)
				__builtin_memcpy((u8 *)d + k, &si, 1 << lsz);
		}
		di += n;
		cnt -= n >> lsz;
		total += n;
	}
	x86.exc = 0;
	return cnt;
}
u64 JH(fma64)(u64 a, u64 b, u64 z, u32 neg);
u64 JH(fma64)(u64 a, u64 b, u64 z, u32 neg) { return x86_fma64(&x86, a, b, z, neg); }
u32 JH(fma32)(u32 a, u32 b, u32 z, u32 neg);
u32 JH(fma32)(u32 a, u32 b, u32 z, u32 neg) { return x86_fma32(&x86, a, b, z, neg); }
u64 JH(bits)(u64 v, u64 mask, u32 what);
u64 JH(bits)(u64 v, u64 mask, u32 what) { return what ? x86_pext(v, mask) : x86_pdep(v, mask); }
