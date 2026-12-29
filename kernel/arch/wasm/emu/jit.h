/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _X86_JIT_H
#define _X86_JIT_H
#include "insn.h"

/* wasm locals */
enum {
	L_ENTRY, L_SELF,		/* parameters: where to start, table index of this function */
	/* i64 */
	L_R0, L_PC0 = L_R0 + 16, L_RIP, L_CCD, L_CCS, L_FA, L_VA, L_A, L_B, L_T, L_M1, L_M2, L_M3,
	L_STAG, L_RA,			/* page of the stack; where the last call returns to */
	L_OD, L_OS,			/* cc_dst and cc_src before inc and dec, see LAZY_CF */
	L_S0, L_S1, L_S2, L_S3, L_S4, L_S5, L_S6, L_S7,		/* halves of vectors, without SIMD */
	L_XD,				/* x87: what is where, when leaving from the middle of a block */
	/* i32 */
	L_CCOP, L_NEXT, L_TI, L_HA, L_A32, L_B32, L_T32,
	L_BUD, L_FO,			/* x86.budget; where to leave: an offset */
	L_SADD, L_RN,			/* host address - guest address there; dispatch index of L_RA */
	L_SC,
	L_OOP,				/* cc_op before inc and dec */
	L_YF,				/* may any upper half of a 256-bit register be other than zero? */
	L_FT, L_FG,			/* x87: top and tags at the start of the block */
	/* v128; without SIMD each is two i64 */
	L_X0, L_V = L_X0 + 16, L_W,
	L_Y0, L_U0 = L_Y0 + 16, L_U1, L_U2,	/* upper halves of the 256-bit registers; for AVX what L_V is for SSE */
	/* f64 */
	L_FX, L_FY, L_FR,
	L_ZO, L_ZR,			/* operands and results below this count as 0: see fz() */
	L_F0, L_FM = L_F0 + 8, L_FL,	/* x87: registers, operand from memory, limit for results; see jit_x87.h */
	/* f32 */
	L_GX, L_GY, L_GR,
	L_YO, L_YR,			/* L_ZO, L_ZR for floats */
	N_LOCALS
};

/* imported helpers; function index = value */
enum {
	H_LD, H_ST, H_WPTR, H_LDV, H_STV, H_EXEC, H_COND, H_FLAGS, H_NAN64, H_NAN32, H_REP,
	H_FMA64, H_FMA32, H_BITS,
	H_XA, H_XLDR, H_XSTR, H_XCP, H_XLD, H_XST, H_XCMP, H_XFLUSH, H_FPMODE, H_NR,
	/* functions of the module itself: the helpers for when the TLB does not know, with exc behind the result */
	W_LD = H_NR, W_ST, W_LDV, W_STV,
	W_LDS, W_STS, W_STACK,		/* and the page of the stack looked up again */
	W_XA, W_XLD, W_XST, W_XCMP,	/* x87 */
	F_NR
};

enum {
	I32_LOAD = 0x28, I64_LOAD, F32_LOAD, F64_LOAD, I32_LOAD8_S, I32_LOAD8_U, I32_LOAD16_S, I32_LOAD16_U,
	I64_LOAD8_S, I64_LOAD8_U, I64_LOAD16_S, I64_LOAD16_U, I64_LOAD32_S, I64_LOAD32_U,
	I32_STORE, I64_STORE, F32_STORE, F64_STORE, I32_STORE8, I32_STORE16, I64_STORE8, I64_STORE16, I64_STORE32,
	I32_EQZ = 0x45, I32_EQ, I32_NE, I32_LT_S, I32_LT_U, I32_GT_S, I32_GT_U, I32_LE_S, I32_LE_U, I32_GE_S, I32_GE_U,
	I64_EQZ, I64_EQ, I64_NE, I64_LT_S, I64_LT_U, I64_GT_S, I64_GT_U, I64_LE_S, I64_LE_U, I64_GE_S, I64_GE_U,
	F32_EQ, F32_NE, F32_LT, F32_GT, F32_LE, F32_GE, F64_EQ, F64_NE, F64_LT, F64_GT, F64_LE, F64_GE,
	I32_CLZ, I32_CTZ, I32_POPCNT, I32_ADD, I32_SUB, I32_MUL, I32_DIV_S, I32_DIV_U, I32_REM_S, I32_REM_U,
	I32_AND, I32_OR, I32_XOR, I32_SHL, I32_SHR_S, I32_SHR_U, I32_ROTL, I32_ROTR,
	I64_CLZ, I64_CTZ, I64_POPCNT, I64_ADD, I64_SUB, I64_MUL, I64_DIV_S, I64_DIV_U, I64_REM_S, I64_REM_U,
	I64_AND, I64_OR, I64_XOR, I64_SHL, I64_SHR_S, I64_SHR_U, I64_ROTL, I64_ROTR,
	F32_ABS, F32_NEG, F32_CEIL, F32_FLOOR, F32_TRUNC, F32_NEAREST, F32_SQRT, F32_ADD, F32_SUB, F32_MUL, F32_DIV, F32_MIN, F32_MAX, F32_COPYSIGN,
	F64_ABS, F64_NEG, F64_CEIL, F64_FLOOR, F64_TRUNC, F64_NEAREST, F64_SQRT, F64_ADD, F64_SUB, F64_MUL, F64_DIV, F64_MIN, F64_MAX, F64_COPYSIGN,
	I32_WRAP, I32_TRUNC_F32_S, I32_TRUNC_F32_U, I32_TRUNC_F64_S, I32_TRUNC_F64_U, I64_EXT_S, I64_EXT_U,
	I64_TRUNC_F32_S, I64_TRUNC_F32_U, I64_TRUNC_F64_S, I64_TRUNC_F64_U,
	F32_CVT_I32_S, F32_CVT_I32_U, F32_CVT_I64_S, F32_CVT_I64_U, F32_DEMOTE,
	F64_CVT_I32_S, F64_CVT_I32_U, F64_CVT_I64_S, F64_CVT_I64_U, F64_PROMOTE,
	I32_REINT_F32, I64_REINT_F64, F32_REINT_I32, F64_REINT_I64,
	I32_EXT8_S, I32_EXT16_S, I64_EXT8_S, I64_EXT16_S, I64_EXT32_S,
	SELECT = 0x1b, DROP = 0x1a,
};
_Static_assert(I64_EXT32_S == 0xc4 && F64_REINT_I64 == 0xbf && I32_ADD == 0x6a && I64_ADD == 0x7c && F64_ADD == 0xa0, "opcodes");

/* compile-time flag state besides enum cc_kind */
enum { K_UNKNOWN = -1, K_FCMP32 = CC_NR, K_FCMP64 };

/*
 * inc and dec leave the carry alone.  Hardly anybody asks for it, but often
 * nothing says that nobody will.  With this bit in L_CCOP it is not in L_CCS
 * yet, but has to be found out from L_OOP, L_OD and L_OS.  Memory never sees it.
 */
#define LAZY_CF 64
_Static_assert(CC(CC_NR, 0) <= LAZY_CF, "cc_op");

/* translation context */
struct jctx {
	u8 *p, *end;
	const struct x86_insn *i;	/* current instruction */
	s32 off, next;			/* its offset, that of the next one */
	u32 live;			/* flags needed after it */
	s32 kind, lsz;			/* what the cc locals hold, if known */
	u32 used, written, xused, xwritten;
	u32 yused, ywritten;
	u32 yzero;			/* upper halves that are zero here in any case */
	u8 vget[2], vset[2];		/* the locals behind registers 16 and 17, see jit_avx.h */
	bool uses_fp, fail, ended;
	bool lazy;			/* L_CCOP may have LAZY_CF */
	bool novec;			/* without SIMD there is no translation for this instruction */
	bool stack;			/* L_VA is most likely on the stack */
	bool frame;			/* the code uses rbp as a frame pointer */
	int depth;
	bool m32;			/* 32-bit code */
	bool fz;			/* denormal numbers may count as 0 (flush to zero): checked at every operation */
	u32 zs, zd, zps, zpd;		/* then, registers known to have none: the lowest float, double, or all of them */
	u32 x87pc;			/* how the x87 rounded when this was translated: 0 to 24 bits, 2 to 53, 3 to 64 */
	struct {			/* the x87 within a block: see jit_x87.h */
		bool on;		/* L_FT and L_FG are set */
		bool mode;		/* L_FL is, too */
		u8 delta;		/* how far the top has moved */
		u8 map[8], orig[8];	/* register, counted from L_FT -> local; and where that came from, if it has not changed */
		u8 full, empty;		/* known about the registers now, */
		u8 was_full, was_empty;	/* and at the start of the block */
		u8 busy, finite;	/* locals in use; those that are no NaN */
	} x;
	const struct x86_insn *insn0;	/* work copy and final address of the instructions */
	u32 insns;
};
extern struct jctx J;

#define B_CF 1		/* compact flag sets: CF PF AF ZF SF OF */
#define B_PF 2
#define B_AF 4
#define B_ZF 8
#define B_SF 16
#define B_OF 32
#define B_ALL 63

#define X86 ((u32)(unsigned long)&x86)

static inline void O(u32 b) { *J.p++ = b; }
static inline void ULEB(u32 v)
{
	while (v > 127) {
		O((v & 127) | 128);
		v >>= 7;
	}
	O(v);
}
static inline void SLEB(s64 v)
{
	while (v < -64 || v > 63) {
		O((v & 127) | 128);
		v >>= 7;
	}
	O(v & 127);
}
static inline void c32(s32 v) { O(0x41); SLEB(v); }
static inline void c64(s64 v) { O(0x42); SLEB(v); }
/* only the locals that are used get declared; see emit_module() */
extern u8 j_local[N_LOCALS], j_local_used[N_LOCALS];
static inline void local(u32 op, u32 l)
{
	j_local_used[l] = 1;
	O(op);
	ULEB(j_local[l]);
}
extern u32 x86_simd;			/* can the browser do it on this processor? */
extern u32 x86_fused;			/* and multiply and add at once? */
static inline bool halves(u32 l) { return l >= L_X0 && l < L_FX && !x86_simd; }
static inline void half(u32 op, u32 l, u32 h) { j_local_used[l] = 1; O(op); ULEB(j_local[l] + h); }
static inline void lget(u32 l)
{
	if (halves(l))
		half(0x20, l, 0), half(0x20, l, 1);
	else
		local(0x20, l);
}
static inline void lset(u32 l)
{
	if (halves(l))
		half(0x21, l, 1), half(0x21, l, 0);
	else
		local(0x21, l);
}
static inline void ltee(u32 l)
{
	if (halves(l))
		lset(l), lget(l);
	else
		local(0x22, l);
}
extern u8 j_fn[F_NR], j_fn_used[F_NR];		/* those that are used, too */
static inline void call(u32 h) { j_fn_used[h] = 1; O(0x10); ULEB(j_fn[h]); }
void j_low(u32 op);
static inline void SIMD(u32 op)		/* those without immediates */
{
	if (x86_simd) {
		O(0xfd); ULEB(op);
	} else {
		j_low(op);
	}
}
static inline void ldx32(u32 off) { c32(0); O(I32_LOAD); O(2); ULEB(X86 + off); }
static inline void ldx64(u32 off) { c32(0); O(I64_LOAD); O(3); ULEB(X86 + off); }
static inline void stx64_begin(void) { c32(0); }
static inline void stx64_end(u32 off) { O(I64_STORE); O(3); ULEB(X86 + off); }

void j_open(u8 op, u8 blocktype);
void j_hint(u32 likely);
u32 j_hints(void);
void j_hints_back(u32 n);
void j_end(void);
#define IF() j_open(0x04, 0x40)
#define IFT(t) j_open(0x04, t)
#define ELSE() O(0x05)
#define END() j_end()
#define TI32 0x7f
#define TI64 0x7e
#define TV128 0x7b

void j_br_exit(void);
void j_br_fault(void);			/* exc is set; the address is home + L_T32 */
void j_exit_to(s32 off);
void j_goto(s32 off);
void j_predicted(s32 off);			/* direct jump, inside the region if possible */
void j_indirect(bool note);		/* note: remember the target for the next translation */			/* to the address in L_RIP */
void j_return(void);			/* the same, but probably to where the last call came from */
void j_note_call(s32 ret);		/* a call that returns to ret */
void j_stack_page(u32 addr);		/* look up the page of a local in the write TLB for L_STAG, L_SADD */
void j_br_if_fault(void);		/* pops exc */

/* jit_insn.c */
void j_insn(void);
void j_cond(u32 cc);			/* pushes 0 or 1 */
void j_loop_cond(void);			/* loop, loopz, loopnz, jrcxz */
void j_spill(void);
void j_reload(void);
void j_x87_start(void);			/* of a block */
void j_fz_limits(void);
void j_x87_flush(void);			/* at its end: the registers go to memory */
#endif
