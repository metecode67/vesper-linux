/* SPDX-License-Identifier: GPL-2.0 */
/*
 * Translation of the x87.  Included by jit_insn.c.
 *
 * Within a basic block the registers are f64 locals, L_F0 to L_F7, and what is
 * where on the stack is known while translating: fxch costs nothing, and what
 * is popped again never gets to memory.  The local holds the exact value, or a
 * NaN if that is no double (80 bits, or a NaN): then it is in x86.xext[] under
 * the number of the local.  So every operation that has to be checked anyway
 * for a result out of range goes to a helper for these, too.
 *
 * At the end of a block, registers that have changed go to x86.fpu.fv[],
 * which has the same convention.  An instruction that faults in the middle
 * only says in L_XD what is where; see x86_jh_xflush().
 *
 * With the precision set to 53 bits (Windows) or 24 (Direct3D), operations on
 * doubles are done as such and give exactly what an x87 does; with 64 bits a
 * helper calculates.  Not kept up to date, like the ones of SSE: the flag for
 * inexact results, and C1, which way they were rounded.
 */
#define NONE 8
#define FPU(f) offsetof(struct x86_cpu, fpu.f)
#define FEACH(k) for (k = 0; k < 8; k++)

static u32 fslot(u32 i) { return (J.x.delta + i) & 7; }

static void f64c(double d)
{
	u8 b[8];
	u32 k;

	__builtin_memcpy(b, &d, 8);
	O(0x44);
	FEACH(k)
		O(b[k]);
}
static void ldx16(u32 off) { c32(0); O(I32_LOAD16_U); O(1); ULEB(X86 + off); }
static void is_nan(u32 l) { lget(l); lget(l); O(F64_NE); }
/* pushes the number in memory of a register, counted from the top at the start of the block */
static void fphys(u32 s)
{
	lget(L_FT);
	if (s) {
		c32(s); O(I32_ADD); c32(7); O(I32_AND);
	}
}

static u32 fchanged(void)		/* registers whose tags have changed since the start of the block */
{
	return (J.x.full & J.x.was_empty) | (J.x.empty & J.x.was_full);
}
static bool fdirty(u32 s) { return J.x.map[s] != NONE && J.x.orig[J.x.map[s]] != s; }
/* what has to be done to the state in memory; 0: nothing */
static u64 fstate(void)
{
	u64 w = 0;
	u32 s;

	if (!J.x.on)
		return 0;
	FEACH(s)
		if (fdirty(s))
			w |= (u64)(8 | J.x.map[s]) << 4 * s;
	w |= (u64)(J.x.delta & 7) << 32 | (u64)(J.x.full & J.x.was_empty) << 36 | (u64)(J.x.empty & J.x.was_full) << 44;
	return w;
}
/* before leaving from the middle of a block */
static void fleave(void)
{
	u64 w = fstate();

	if (w) {
		c64(w); lset(L_XD);
	}
}

void j_x87_start(void)
{
	u32 k;

	__builtin_memset(&J.x, 0, sizeof(J.x));
	FEACH(k)
		J.x.map[k] = J.x.orig[k] = NONE;
}
void j_x87_flush(void)
{
	u32 s, ch = fchanged();
	bool any = false;

	if (!J.x.on)
		return;
	FEACH(s) {
		u32 v = J.x.map[s];

		if (!fdirty(s))
			continue;
		fphys(s); c32(3); O(I32_SHL); lget(L_F0 + v); O(F64_STORE); O(3); ULEB(X86 + FPU(fv));
		if (!(J.x.finite >> v & 1)) {
			is_nan(L_F0 + v);
			j_hint(0); IF();
			c32(v); fphys(s); call(H_XSTR);
			END();
		}
		any = true;
	}
	if (any) {
		c32(0); c32(1); O(I32_STORE); O(2); ULEB(X86 + FPU(fvs));
	}
	if (ch) {
		c32(0);
		lget(L_FG); c32(0xff & ~ch); O(I32_AND);
		if (J.x.full & ch) {
			c32(J.x.full & ch); O(I32_OR);
		}
		c32(0x101); O(I32_MUL); c32(8); lget(L_FT); O(I32_SUB); O(I32_SHR_U);
		O(I32_STORE8); O(0); ULEB(X86 + FPU(tags));
	}
	if (J.x.delta & 7) {
		c32(0); fphys(J.x.delta & 7); O(I32_STORE8); O(0); ULEB(X86 + FPU(top));
	}
	j_x87_start();
}

/* First of the block: where the top is, and that no exception is pending. */
static void fstart(void)
{
	if (J.x.on)
		return;
	ldx16(FPU(fsw)); c32(0x80); O(I32_AND); step_if();
	c32(0); O(I32_LOAD8_U); O(0); ULEB(X86 + FPU(top)); lset(L_FT);
	c32(0); O(I32_LOAD8_U); O(0); ULEB(X86 + FPU(tags)); c32(0x101); O(I32_MUL); lget(L_FT); O(I32_SHR_U); lset(L_FG);
	J.x.on = true;
}
/* st(i) must be in use, or free; anything else is left to the interpreter */
static void fneed(u32 i, bool used)
{
	u32 s = fslot(i), b = 1 << s;

	fstart();
	if ((used ? J.x.full : J.x.empty) & b)
		return;
	if ((used ? J.x.empty : J.x.full) & b) {
		c32(1);
	} else {
		lget(L_FG); c32(b); O(I32_AND);
		if (used)
			O(I32_EQZ);
		if (used)
			J.x.full |= b, J.x.was_full |= b;
		else
			J.x.empty |= b, J.x.was_empty |= b;
	}
	step_if();
}
static u32 falloc(void)
{
	u32 v = 0;

	while (J.x.busy >> v & 1)
		v++;
	if (v > 7)
		J.fail = true, v = 0;
	J.x.finite &= ~(1 << v);
	return v;
}
static void fbind(u32 s, u32 v)		/* a register that is new */
{
	if (J.x.map[s] != NONE)
		J.x.busy &= ~(1 << J.x.map[s]);
	J.x.map[s] = v;
	J.x.orig[v] = NONE;
	J.x.busy |= 1 << v;
	J.x.full |= 1 << s;
	J.x.empty &= ~(1 << s);
}
/* the local with st(i) */
static u32 fget(u32 i)
{
	u32 s = fslot(i), v;

	fneed(i, true);
	if (J.x.map[s] != NONE)
		return J.x.map[s];
	v = falloc();
	fphys(s); c32(3); O(I32_SHL); O(F64_LOAD); O(3); ULEB(X86 + FPU(fv)); lset(L_F0 + v);
	is_nan(L_F0 + v);
	j_hint(1); IF();		/* or what comes from the interpreter stays slow */
	fphys(s); c32(v); call(H_XLDR); lset(L_F0 + v);
	END();
	J.x.busy |= 1 << v;
	J.x.map[s] = v;
	J.x.orig[v] = s;
	return v;
}
static void fset(u32 i, u32 l)		/* st(i) = a double or a NaN, from local l; if a NaN, xext[] is ready */
{
	u32 s = fslot(i), v = J.x.map[s];

	lget(l); lset(L_F0 + v);
	J.x.orig[v] = NONE;
	J.x.finite &= ~(1 << v);
}
static void fpush_(u32 v)
{
	J.x.delta = (J.x.delta - 1) & 7;
	fbind(J.x.delta, v);
}
static void fpop_(void)
{
	u32 s = J.x.delta;

	if (J.x.map[s] != NONE)
		J.x.busy &= ~(1 << J.x.map[s]);
	J.x.map[s] = NONE;
	J.x.full &= ~(1 << s);
	J.x.empty |= 1 << s;
	J.x.delta = (s + 1) & 7;
}

/* L_FL: the limit for results if the control word is as expected, else 0, and every operation goes to the helper */
static void fmode(void)
{
	if (J.x.mode)
		return;
	f64c(J.x87pc ? __builtin_inf() : 0x1p128); f64c(0);
	ldx16(FPU(fcw)); c32(0xf20); O(I32_AND); c32(J.x87pc == 1 ? -1 : J.x87pc << 8 | 0x20); O(I32_EQ);
	O(SELECT); lset(L_FL);
	J.x.mode = true;
}
static void fabs_lt(u32 l, u32 lim) { lget(l); O(F64_ABS); lget(lim); O(F64_LT); }
/* L_FR, as it came out of an operation, rounded to float; the condition that this was right */
static void fsingle(void)
{
	lget(L_FR); O(I64_REINT_F64); c64(0x1fffffff); O(I64_AND); c64(0x10000000); O(I64_NE);
	lget(L_FR); O(F32_DEMOTE); O(F64_PROMOTE); lset(L_FR);
	fabs_lt(L_FR, L_FL); O(I32_AND);
	lget(L_FR); O(F64_ABS); f64c(0x1p-126); O(F64_GE); O(I32_AND);
}
/* st(d) = a op b, op as in the instruction; b may be L_FM, a value from memory with the number 8 */
static void farith(u32 op, u32 a, u32 b, u32 d)
{
	static const u8 f[8] = { F64_ADD, F64_MUL, [4] = F64_SUB, F64_SUB, F64_DIV, F64_DIV };
	u32 vd = J.x.map[fslot(d)], x, y, w;

	if (op & 1 && op > 1) {
		x = a;
		a = b;
		b = x;
	}
	x = a == NONE ? L_FM : L_F0 + a;
	y = b == NONE ? L_FM : L_F0 + b;
	w = (op & ~(op > 1)) | a << 4 | b << 8 | vd << 12 | J.x87pc << 16;
	if (J.x87pc == 3) {
		c32(w); lget(x); lget(y); call_exc(W_XA); lset(L_FR);
		fset(d, L_FR);
		return;
	}
	fmode();
	lget(x); lget(y); O(f[op]); lset(L_FR);
	if (J.x87pc == 0) {
		fsingle();
	} else {
		fabs_lt(L_FR, L_FL);
		if (op & 3 && op < 4 || op > 5) {
			lget(L_FR); O(F64_ABS); f64c(0x1p-1022); O(F64_GE); O(I32_AND);
		}
	}
	O(I32_EQZ);
	j_hint(0); IF();
	c32(w); lget(x); lget(y); call_exc(W_XA); lset(L_FR);
	END();
	fset(d, L_FR);
}
/* an operand from memory -> L_FM; for a value to be pushed as v -> L_FR, instead, and a signaling NaN is one no more */
static void fmem(u32 kind, u32 v, bool op)	/* 0 float, 1 int, 2 double, 3 short, as in the opcode; 4 long */
{
	u32 to = op ? L_FM : L_FR;

	ea();
	switch (kind) {
	case 0: mload(2); O(F32_REINT_I32); O(F64_PROMOTE); break;
	case 1: mload(2); O(F64_CVT_I32_S); break;
	case 2: mload(3); O(F64_REINT_I64); break;
	case 3: mload(1); O(I32_EXT16_S); O(F64_CVT_I32_S); break;
	default: mload(3); ltee(L_T); O(F64_CVT_I64_S);
	}
	lset(to);
	if (kind == 1 || kind == 3)
		return;
	if (kind == 4) {
		lget(L_T); c64(1LL << 53); O(I64_ADD); c64(1LL << 54); O(I64_GT_U);
	} else {
		is_nan(to);
	}
	j_hint(0); IF();
	lget(L_VA); c32((kind == 4 ? 3 : kind >> 1) | (op ? 8 | NONE << 4 : v << 4)); call_exc(W_XLD); lset(to);
	END();
}
static void fpush_local(u32 v, u32 from, bool finite)
{
	lget(from); lset(L_F0 + v);
	fpush_(v);
	if (finite)
		J.x.finite |= 1 << v;
}

/* the operands of a comparison -> L_FX, L_FY; what is not a double is replaced by something that compares the same */
static void fcompare(u32 a, u32 b, bool quiet)
{
	u32 x = L_F0 + a, y = b == NONE ? L_FM : L_F0 + b;

	clobber_fcmp();
	lget(x); lset(L_FX); lget(y); lset(L_FY);
	is_nan(x); is_nan(y); O(I32_OR);
	j_hint(0); IF();
	c32(quiet | a << 4 | b << 8); lget(x); lget(y); call_exc(W_XCMP); lset(L_FX);
	f64c(0); lset(L_FY);
	END();
}
/* C0, C2, C3 */
static void fcodes(void)
{
	c32(0);
	ldx16(FPU(fsw)); c32(0xffff & ~0x4700); O(I32_AND);
	c32(0x100);
	c32(0x4000); c32(0x4500);
	lget(L_FX); lget(L_FY); O(F64_EQ); O(SELECT);
	lget(L_FX); lget(L_FY); O(F64_LT); O(SELECT);
	lset(L_T32);
	c32(0); lget(L_T32); lget(L_FX); lget(L_FY); O(F64_GT); O(SELECT);
	O(I32_OR);
	O(I32_STORE16); O(1); ULEB(X86 + FPU(fsw));
}
/* the flags for L_FX and L_FY, as (u)comis sets them */
static void fcmp_flags(bool d)
{
	u32 x = d ? L_FX : L_GX, y = d ? L_FY : L_GY;

	if (!J.live)
		return;
	c32(FL_CF);
	c32(FL_ZF); c32(FL_ZF | FL_PF | FL_CF);
	lget(x); lget(y); O(d ? F64_EQ : F32_EQ); O(SELECT);
	lget(x); lget(y); O(d ? F64_LT : F32_LT); O(SELECT);
	lset(L_T32);
	c32(0); lget(L_T32); lget(x); lget(y); O(d ? F64_GT : F32_GT); O(SELECT);
	flags_word();
	J.kind = d ? K_FCMP64 : K_FCMP32;
}

/* store st(0) at L_VA; what: see x86_jh_xst() */
static void fstore(u32 what)
{
	u32 v = fget(0), x = L_F0 + v;

	ea();
	switch (what) {
	case 0:
		fmode();
		lget(x); O(F32_DEMOTE); O(F64_PROMOTE); lset(L_FR);
		fabs_lt(L_FR, L_FL);
		lget(L_FR); O(F64_ABS); f64c(0x1p-126); O(F64_GE); lget(x); f64c(0); O(F64_EQ); O(I32_OR); O(I32_AND);
		j_hint(1); IF();
		lget(L_FR); O(F32_DEMOTE); O(I32_REINT_F32); lset(L_T32);
		mstore(2, L_T32);
		break;
	case 1:
		if (J.x.finite >> v & 1) {
			lget(x); O(I64_REINT_F64); lset(L_T);
			mstore(3, L_T);
			return;
		}
		lget(x); lget(x); O(F64_EQ);
		j_hint(1); IF();
		lget(x); O(I64_REINT_F64); lset(L_T);
		mstore(3, L_T);
		break;
	case 2:
		lget(L_VA); c32(what | v << 4); lget(x); call_exc(W_XST);
		return;
	default: {
		u32 k = what & 7;

		if (what & 8) {
			lget(x); lset(L_FR);
			c32(1);
		} else {		/* to the nearest, or cut off; the other ways are rare */
			lget(x); O(F64_NEAREST); lget(x);
			ldx16(FPU(fcw)); c32(0xc00); O(I32_AND); ltee(L_A32); O(I32_EQZ); O(SELECT); lset(L_FR);
			lget(L_A32); c32(0x400); O(I32_ADD); c32(0x800); O(I32_AND); O(I32_EQZ);
		}
		lget(L_FR); O(F64_ABS); f64c(k == 3 ? 0x1p15 : k == 4 ? 0x1p31 : 0x1p63); O(F64_LT); O(I32_AND);
		j_hint(1); IF();
		lget(L_FR); O(0xfc); O(k == 5 ? 6 : 2);
		if (k == 5) {
			lset(L_T);
			mstore(3, L_T);
		} else {
			lset(L_T32);
			mstore(k == 3 ? 1 : 2, L_T32);
		}
	}
	}
	ELSE();
	lget(L_VA); c32(what | v << 4); lget(x); call_exc(W_XST);
	END();
}

static void fswap(u32 i)
{
	u32 a = fget(0), b = fget(i);

	J.x.map[fslot(0)] = b;
	J.x.map[fslot(i)] = a;
}
/* one more local with what is in v */
static u32 fcopy(u32 v, u32 what)
{
	u32 n = falloc();

	lget(L_F0 + v); lset(L_F0 + n);
	if (J.x.finite >> v & 1) {
		J.x.finite |= 1 << n;
	} else {
		is_nan(L_F0 + v);
		j_hint(0); IF();
		c32(v | n << 4 | what << 8); call(H_XCP);
		END();
	}
	return n;
}
static void fsign(u32 op, u32 what)	/* fchs, fabs */
{
	u32 v = fget(0), fin;

	if (!(J.x.finite >> v & 1)) {
		is_nan(L_F0 + v);
		j_hint(0); IF();
		c32(v | v << 4 | what << 8); call(H_XCP);
		END();
	}
	fin = J.x.finite;
	lget(L_F0 + v); O(op); lset(L_FR);
	fset(0, L_FR);
	J.x.finite = fin;
}

static bool x87(void)
{
	const struct x86_insn *i = J.i;
	u32 grp = i->op & 7, n = i->modrm >> 3 & 7, k = i->modrm & 7, v, b;

	if (J.x.busy == 0xff)		/* no local for a result; compilers do not go that far */
		j_x87_flush();
	if (!i->mod3) {
		switch (grp << 3 | n) {
		case 000 ... 007: case 020 ... 027: case 040 ... 047: case 060 ... 067:
			v = fget(0);
			fmem(grp >> 1, 0, true);
			if ((n & 6) == 2) {
				fcompare(v, NONE, false);
				fcodes();
				if (n == 3)
					fpop_();
			} else {
				farith(n, v, NONE, 0);
			}
			return true;
		case 010: case 030: case 050: case 070: case 075:
			fneed(7, false);
			v = falloc();
			fmem(n == 5 ? 4 : grp >> 1, v, false);
			fpush_local(v, L_FR, grp == 3 || (grp == 7 && n == 0));
			return true;
		case 035:
			fneed(7, false);
			v = falloc();
			ea();
			lget(L_VA); c32(2 | v << 4); call_exc(W_XLD); lset(L_FR);
			fpush_local(v, L_FR, false);
			return true;
		case 012: case 013: fstore(0); break;
		case 052: case 053: fstore(1); break;
		case 037: fstore(2); n = 3; break;
		case 071: fstore(3 | 8); break;
		case 072: case 073: fstore(3); break;
		case 031: fstore(4 | 8); break;
		case 032: case 033: fstore(4); break;
		case 051: fstore(5 | 8); break;
		case 077: fstore(5); n = 3; break;
		case 015:
			fstart();
			ea();
			mload(1); c32(0x1f3f); O(I32_AND); c32(0x40); O(I32_OR); lset(L_T32);
#ifdef JIT_CHECK
			lget(L_T32); c32(0x20); O(I32_OR); lset(L_T32);
#endif
			ldx16(FPU(fsw)); c32(0x3f); O(I32_AND); lget(L_T32); c32(-1); O(I32_XOR); O(I32_AND); step_if();
			c32(0); lget(L_T32); O(I32_STORE16); O(1); ULEB(X86 + FPU(fcw));
			J.x.mode = false;
			return true;
		case 017:
			ea();
			ldx16(FPU(fcw)); lset(L_T32);
			mstore(1, L_T32);
			return true;
		case 057:
			fstart();
			ea();
			goto status;
		default:
			return false;
		}
		if (n != 2)
			fpop_();
		return true;
	}
	switch (grp << 3 | n) {
	case 000 ... 001: case 004 ... 007:
		v = fget(0); b = fget(k);
		farith(n, v, b, 0);
		return true;
	case 040 ... 041: case 044 ... 047: case 060 ... 061: case 064 ... 067:
		v = fget(0); b = fget(k);
		farith(n, v, b, k);
		if (grp == 6)
			fpop_();
		return true;
	case 002: case 003: case 042: case 043: case 054: case 055:
		v = fget(0); b = fget(k);
		fcompare(v, b, grp == 5);
		fcodes();
		if (n & 1)
			fpop_();
		return true;
	case 063: case 025:
		if (k != 1)
			return false;
		v = fget(0); b = fget(1);
		fcompare(v, b, grp == 2);
		fcodes();
		fpop_(); fpop_();
		return true;
	case 035: case 036: case 075: case 076:
		v = fget(0); b = fget(k);
		fcompare(v, b, n == 5);
		fcmp_flags(true);
		if (grp == 7)
			fpop_();
		return true;
	case 010:
		v = fget(k);
		fneed(7, false);
		fpush_(fcopy(v, 0));
		return true;
	case 011:
		if (k)
			fswap(k);
		else
			fneed(0, true);
		return true;
	case 052:
		v = fget(0);
		if (k) {
			fneed(k, true);
			fbind(fslot(k), fcopy(v, 0));
		}
		return true;
	case 053:
		if (k) {
			v = fget(0); fget(k);
			fswap(k);
		} else {
			fneed(0, true);
		}
		fpop_();
		return true;
	case 020 ... 023: case 030 ... 033: {
		static const u8 cc[4] = { 2, 4, 6, 10 };

		if (!k)
			return false;
		v = fget(0); b = fget(k);
		j_cond(cc[n] | (grp == 3));
		IF();
		lget(L_F0 + b); lset(L_F0 + v);
		is_nan(L_F0 + b);
		j_hint(0); IF();
		c32(b | v << 4); call(H_XCP);
		END();
		END();
		J.x.finite &= ~(1 << v) | (J.x.finite >> b & 1) << v;
		J.x.orig[v] = NONE;
		return true;
	}
	case 034:
		if (k != 2)
			return false;
		c32(0); ldx16(FPU(fsw)); c32(0x7f00); O(I32_AND); O(I32_STORE16); O(1); ULEB(X86 + FPU(fsw));
		return true;
	case 074:
		if (k)
			return false;
		fstart();
status:
		ldx16(FPU(fsw));
#ifdef JIT_CHECK
		c32(~0x220); O(I32_AND);
#endif
		fphys(J.x.delta & 7); c32(11); O(I32_SHL); O(I32_OR);
		if (i->mod3) {
			reg_set(RAX, 1);
		} else {
			lset(L_T32);
			mstore(1, L_T32);
		}
		return true;
	case 014:
		switch (k) {
		case 0: fsign(F64_NEG, 1); return true;
		case 1: fsign(F64_ABS, 2); return true;
		case 4:
			v = fget(0);
			f64c(0); lset(L_FM);
			fcompare(v, NONE, false);
			fcodes();
			return true;
		}
		return false;
	case 015:
		if (k == 7)
			return false;
		fneed(7, false);
		v = falloc();
		if (k == 0 || k == 6) {
			f64c(k ? 0 : 1); lset(L_FR);
		} else {
			c32(8 + k | v << 12); f64c(0); f64c(0); call(W_XA); O(DROP); lset(L_FR);
		}
		fpush_local(v, L_FR, k == 0 || k == 6);
		return true;
	case 017: {
		u32 x;

		if (k != 2 && k != 4)
			return false;
		v = fget(0);
		x = L_F0 + v;
		if (k == 2) {
			if (J.x87pc != 3) {
				fmode();
				lget(x); O(F64_SQRT); lset(L_FR);
				if (J.x87pc)
					fabs_lt(L_FR, L_FL);
				else
					fsingle();
				O(I32_EQZ);
			}
		} else {
			ldx16(FPU(fcw)); c32(0xc00); O(I32_AND); lset(L_A32);
			lget(L_A32); O(I32_EQZ);
			IFT(0x7c);
			lget(x); O(F64_NEAREST);
			ELSE();
			lget(L_A32); c32(0xc00); O(I32_EQ);
			IFT(0x7c);
			lget(x); O(F64_TRUNC);
			ELSE();
			lget(x); O(F64_FLOOR); lget(x); O(F64_CEIL); lget(L_A32); c32(0x400); O(I32_EQ); O(SELECT);
			END();
			END();
			lset(L_FR);
			is_nan(x);
		}
		if (k == 4 || J.x87pc != 3) {
			j_hint(0); IF();
		}
		c32((k == 2 ? 2 : 3) | v << 4 | v << 12 | J.x87pc << 16); lget(x); f64c(0); call_exc(W_XA); lset(L_FR);
		if (k == 4 || J.x87pc != 3)
			END();
		fset(0, L_FR);
		return true;
	}
	}
	return false;
}
#undef NONE
#undef FEACH
