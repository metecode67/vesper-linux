/* SPDX-License-Identifier: GPL-2.0 */
/*
 * The interpreter's fast lane: the most frequent instruction forms, decided
 * upon once when a block is decoded.  Everything here is free of faults; a
 * TLB miss sends the instruction to x86_exec() instead.
 */
#define FAST_ALU(X) X(ADD) X(OR) X(AND) X(SUB) X(XOR) X(CMP) X(TEST)
enum { A_ADD, A_OR, A_AND, A_SUB, A_XOR, A_CMP, A_TEST };
#define E3(n) F_##n##_RR32, F_##n##_RR64, F_##n##_RI32, F_##n##_RI64, F_##n##_RM32, F_##n##_RM64,
enum {
	F_SLOW,
	FAST_ALU(E3)
	F_ALU_MR32, F_ALU_MR64, F_ALU_MI32, F_ALU_MI64,	/* operation in fsub */
	F_CMP_MR32, F_CMP_MR64, F_CMP_MI32, F_CMP_MI64, F_CMP_MI8, F_CMP_RI8, F_CMP_RR8, F_CMP_RM8, F_TEST_RR8, F_TEST_RI8, F_TEST_MI8,
	F_MOV_RR32, F_MOV_RR64, F_LD32, F_LD64, F_ST32, F_ST64, F_ST8, F_MOV_RI32, F_MOV_RI64, F_STI32, F_STI64, F_STI8, F_ZERO,
	F_LEA32, F_LEA64, F_LDZX8, F_LDZX16, F_ZX8, F_ZX16, F_LDSX8, F_LDSX16, F_SX8, F_SX16, F_SXD, F_LDSXD, F_LD8,
	F_PUSH, F_POP, F_CALL, F_RET, F_JMP, F_JCC, F_JZ, F_JNZ, F_JMPR, F_CALLM, F_JMPM,
	F_PUSH32, F_POP32, F_CALL32, F_RET32, F_JMPR32, F_CALLM32, F_JMPM32, F_CMOV32, F_CMOV64,
	F_INC32, F_INC64, F_DEC32, F_DEC64, F_SHL32, F_SHL64, F_SHR32, F_SHR64, F_SAR32, F_SAR64, F_NOP, F_SETCC,
	F_MOVX_LD, F_MOVX_ST, F_MOVX_RR,
	F_MOVS, F_ST16, F_CALLR, F_PUSHM, F_LEAVE, F_CDQE, F_CWDE, F_CQO, F_CDQ, F_NOT32, F_NOT64, F_BSWAP32, F_BSWAP64,
	F_MOVQ_LD, F_MOVQ_ST, F_MOVQ_RR, F_MOVD_LD, F_MOVD_ST, F_MOVD_XR, F_MOVQ_XR, F_MOVD_RX, F_MOVQ_RX, F_MOVSD_RR, F_PXOR_RR, F_PXOR_RM, F_PUNPCKLQDQ,
	F_NEG32, F_NEG64, F_CMPXCHG32, F_CMPXCHG64,	/* these leave CC_SUB */
	F_XADD32, F_XADD64,
	F_CMP_RI16, F_CMP_MI16, F_TEST_RR16, F_LD16, F_ZXH,
	F_IMUL32, F_IMUL64, F_IMULM32, F_IMULM64, F_IMULI32, F_IMULI64, F_BT32, F_BT64, F_SHIFTCL, F_ROT, F_ALU_MI8,	/* these something else */
	/* conditional jumps behind a comparison of 8, 32 or 64 bits, or a logical operation; and those that only look for zero */
#define JSUB(z) F_JB_##z, F_JAE_##z, F_JBE_##z, F_JA_##z, F_JL_##z, F_JGE_##z, F_JLE_##z, F_JG_##z,
#define JDST(z) F_JZ_##z, F_JNZ_##z, F_JS_##z, F_JNS_##z, F_JLE0_##z, F_JG0_##z,
	JSUB(8) JSUB(32) JSUB(64) JDST(8) JDST(32) JDST(64)
	F_NR
};

static __always_inline u64 fast_ea(struct x86_cpu *c, const struct x86_fast *i)
{
	const u64 *R = (const u64 *)c;

	u64 a = R[i->fb] + (R[i->fx] << (i->x & 3)) + i->disp;

	return i->x & FX_A32 ? (u32)a : a;
}

static void prep_fast(struct x86_insn *i)
{
	static const u8 alu_of[8] = { A_ADD, A_OR, 0xff, 0xff, A_AND, A_SUB, A_XOR, A_CMP };
	u32 op = i->op, z = i->lsz, n = i->modrm >> 3 & 7, w = z == 3, f = F_SLOW, a;
	bool m32 = i->pfx & P_M32, mem = !i->mod3, plain8 = i->rex || (i->reg < 4 && (mem || i->rm < 4)), rm8 = i->rex || i->rm < 4;

	i->aux = F_SLOW;
	if (op == 0x90 && i->rm == 0 && !(i->pfx & (P_F3 | P_LOCK))) {
		i->aux = F_NOP;
		return;
	}
	if ((op == 0xa4 || (op == 0xa5 && z > 1)) && !(i->pfx & (P_F3 | P_F2 | P_LOCK | P_A32 | P_A16 | P_M32)) && !i->seg) {
		i->aux = F_MOVS;
		i->fsub = op == 0xa4 ? 0 : z;
		return;
	}
	/* what is locked only has to happen at once here, and that it does anyway */
	if (i->pfx & P_LOCK && !(mem && (op == M1(0xb1) || op == M1(0xc1) || op == 0x83 || op == 0x81 || (op < 0x40 && (op & 7) == 1)) && (n != 7 || op > 0x83)))
		return;
	if (z < 2 && !i->seg && !(i->pfx & (P_A16 | P_LOCK))) {
		if ((op == 0x83 || op == 0x81) && n == 7)
			f = mem ? F_CMP_MI16 : F_CMP_RI16;
		else if (op == 0x85 && !mem)
			f = F_TEST_RR16;
		else if (op == 0x8b && mem)
			f = F_LD16;
		if (f != F_SLOW)
			goto out;
	}
	if ((z < 2 && op != 0x89 && op != 0x80 && op != M1(0x6e) && op != M1(0x7e) && op != M1(0xd6) && op != M1(0xef) && op != M1(0x57) && op != M1(0x6c) && op != M1(0x28) && op != M1(0x29) && op != M1(0x10) && op != M1(0x11) && op != M1(0x6f) && op != M1(0x7f)) ||
	    i->pfx & P_A16 || (i->seg && op != 0x8d && (!mem || (i->base != BASE_NONE && i->index >= 0))))
		return;
	switch (op) {
	case 0x00 ... 0x3f:
		a = alu_of[op >> 3];
		if (a == 0xff)
			return;
		switch (op & 7) {
		case 1:
			if (mem) {
				f = a == A_CMP ? F_CMP_MR32 + w : F_ALU_MR32 + w;
				i->fsub = a;
			} else if (i->reg == i->rm && (a == A_XOR || a == A_SUB)) {
				f = F_ZERO;
			} else {
				f = F_ADD_RR32 + a * 6 + w;
			}
			break;
		case 3:
			if (mem) {
				f = F_ADD_RM32 + a * 6 + w;
			} else if (i->reg == i->rm && (a == A_XOR || a == A_SUB)) {
				f = F_ZERO;
			} else {
				u8 t = i->reg;

				i->reg = i->rm;
				i->rm = t;
				f = F_ADD_RR32 + a * 6 + w;
			}
			break;
		case 5:
			i->rm = RAX;
			f = F_ADD_RI32 + a * 6 + w;
			break;
		case 0:
			if (a == A_CMP && !mem && plain8)
				f = F_CMP_RR8;
			break;
		case 2:
			if (a == A_CMP && mem && plain8)
				f = F_CMP_RM8;
			break;
		case 4:
			if (a == A_CMP)
				i->rm = RAX, f = F_CMP_RI8;
			break;
		}
		break;
	case 0x80:
		if (n == 7)
			f = mem ? F_CMP_MI8 : rm8 ? F_CMP_RI8 : F_SLOW;
		else if (mem)
			f = F_ALU_MI8, i->fsub = n;
		break;
	case 0x81:
	case 0x83:
		a = alu_of[n];
		if (a == 0xff)
			return;
		if (!mem)
			f = F_ADD_RI32 + a * 6 + w;
		else if (a == A_CMP)
			f = F_CMP_MI32 + w;
		else
			f = F_ALU_MI32 + w, i->fsub = a;
		break;
	case 0x84:
		if (!mem && plain8)
			f = F_TEST_RR8;
		break;
	case 0x85:
		if (!mem)
			f = F_TEST_RR32 + w;
		else
			f = F_TEST_RM32 + w;
		break;
	case 0xa8:
		i->rm = RAX;
		f = F_TEST_RI8;
		break;
	case 0xf6:
		if (n < 2)
			f = mem ? F_TEST_MI8 : rm8 ? F_TEST_RI8 : F_SLOW;
		break;
	case 0xf7:
		if (n < 2 && !mem)
			f = F_TEST_RI32 + w;
		else if (n < 4 && !mem)
			f = (n == 2 ? F_NOT32 : F_NEG32) + w;
		break;
	case 0x69: case 0x6b: if (!mem) f = F_IMULI32 + w; break;
	case M1(0xaf): f = (mem ? F_IMULM32 : F_IMUL32) + w; break;
	case 0x98: f = w ? F_CDQE : F_CWDE; break;
	case 0x99: f = w ? F_CQO : F_CDQ; break;
	case 0xc9: if (!m32) f = F_LEAVE; break;
	case 0xd3: if (!mem && (n == 4 || n == 5 || n == 7)) f = F_SHIFTCL, i->fsub = n; break;
	case M1(0xb1): if (mem) f = F_CMPXCHG32 + w; break;
	case M1(0xc1): if (mem) f = F_XADD32 + w; break;
	case M1(0xc8) ... M1(0xcf): f = F_BSWAP32 + w; break;
	case M1(0xa3): if (!mem) f = F_BT32 + w; break;
	case M1(0xba): if (!mem && n == 4) f = F_BT32 + w; break;
	case 0x88: if (mem && plain8) f = F_ST8; break;
	case 0x89:
		if (z == 1)
			f = mem ? F_ST16 : F_SLOW;
		else
			f = mem ? F_ST32 + w : F_MOV_RR32 + w;
		break;
	case 0x8a: if (mem && plain8) f = F_LD8; break;
	case 0x8b:
		f = mem ? F_LD32 + w : F_MOV_RR32 + w;
		if (!mem) {
			u8 t = i->reg;

			i->reg = i->rm;
			i->rm = t;
		}
		break;
	case 0x8d: if (mem) f = F_LEA32 + w; break;
	case 0x63: if (w) f = mem ? F_LDSXD : F_SXD; break;
	case 0xb8 ... 0xbf: f = F_MOV_RI32 + w; break;
	case 0xc6: if (!n && mem) f = F_STI8; break;
	case 0xc7: if (!n) f = mem ? F_STI32 + w : F_MOV_RI32 + w; break;
	case 0x50 ... 0x57: f = m32 ? F_PUSH32 : F_PUSH; break;
	case 0x58 ... 0x5f: f = m32 ? F_POP32 : F_POP; break;
	case 0xe8: f = m32 ? F_CALL32 : F_CALL; break;
	case 0xc3: f = m32 ? F_RET32 : F_RET; break;
	case 0xe9: case 0xeb: f = F_JMP; break;
	case 0x70 ... 0x7f:
	case M1(0x80) ... M1(0x8f):
		f = (op & 15) == 4 ? F_JZ : (op & 15) == 5 ? F_JNZ : F_JCC;
		break;
	case 0xff:
		if (n < 2 && !mem)
			f = (n ? F_DEC32 : F_INC32) + w;
		else if (n == 4)
			f = m32 ? (mem ? F_JMPM32 : F_JMPR32) : mem ? F_JMPM : F_JMPR;
		else if (n == 2 && mem)
			f = m32 ? F_CALLM32 : F_CALLM;
		else if (n == 2 && !m32)
			f = F_CALLR;
		else if (n == 6 && mem && !m32)
			f = F_PUSHM;
		break;
	case 0xc1:
	case 0xd1:
		if (op == 0xd1)
			i->imm = 1;
		if (!mem && (i->imm & (w ? 63 : 31))) {
			i->imm &= w ? 63 : 31;
			f = n == 4 ? F_SHL32 + w : n == 5 ? F_SHR32 + w : n == 7 ? F_SAR32 + w : n < 2 ? F_ROT : F_SLOW;
			i->fsub = n;
		}
		break;
	case 0x90: if (i->rm == 0 && !(i->pfx & P_F3)) f = F_NOP; break;
	case M1(0x1e): case M1(0x1f): f = F_NOP; break;
	case M1(0x40) ... M1(0x4f): if (!mem) f = F_CMOV32 + w; break;
	case M1(0x90) ... M1(0x9f): if (!mem && rm8) f = F_SETCC; break;
	case M1(0xb6): f = mem ? F_LDZX8 : rm8 ? F_ZX8 : F_ZXH; break;
	case M1(0xb7): f = mem ? F_LDZX16 : F_ZX16; break;
	case M1(0xbe): f = mem ? F_LDSX8 : rm8 ? F_SX8 : F_SLOW; break;
	case M1(0xbf): f = mem ? F_LDSX16 : F_SX16; break;
	case M1(0x6e): if (i->pfx & P_66 && !(i->pfx & (P_F3 | P_F2))) { w = i->rex >> 3 & 1; f = mem ? (w ? F_MOVQ_LD : F_MOVD_LD) : F_MOVD_XR + w; } break;
	case M1(0x7e):
		w = i->rex >> 3 & 1;
		if (i->pfx & P_F3)
			f = mem ? F_MOVQ_LD : F_MOVQ_RR;
		else if (i->pfx & P_66 && !(i->pfx & P_F2))
			f = mem ? (w ? F_MOVQ_ST : F_MOVD_ST) : F_MOVD_RX + w;
		break;
	case M1(0xd6): if (mem && i->pfx & P_66 && !(i->pfx & (P_F3 | P_F2))) f = F_MOVQ_ST; break;
	case M1(0xef): if (i->pfx & P_66 && !(i->pfx & (P_F3 | P_F2))) f = mem ? F_PXOR_RM : F_PXOR_RR; break;
	case M1(0x57): if (!(i->pfx & (P_F3 | P_F2))) f = mem ? F_PXOR_RM : F_PXOR_RR; break;
	case M1(0x6c): if (!mem && i->pfx & P_66 && !(i->pfx & (P_F3 | P_F2))) f = F_PUNPCKLQDQ; break;
	case M1(0x10): case M1(0x28): case M1(0x6f):
		if (op == M1(0x10) && (i->pfx & (P_F3 | P_F2)) && (i->pfx & (P_F3 | P_F2)) != (P_F3 | P_F2)) {
			f = i->pfx & P_F2 ? (mem ? F_MOVQ_LD : F_MOVSD_RR) : mem ? F_MOVD_LD : F_SLOW;
			break;
		}
		if (op == M1(0x10) ? i->pfx & (P_F3 | P_F2) : op == M1(0x28) ? i->pfx & (P_F3 | P_F2) : !(i->pfx & (P_66 | P_F3)) || i->pfx & P_F2)
			break;
		f = mem ? F_MOVX_LD : F_MOVX_RR;
		break;
	case M1(0x11): case M1(0x29): case M1(0x7f):
		if (op == M1(0x11) && mem && (i->pfx & (P_F3 | P_F2)) && (i->pfx & (P_F3 | P_F2)) != (P_F3 | P_F2)) {
			f = i->pfx & P_F2 ? F_MOVQ_ST : F_MOVD_ST;
			break;
		}
		if (op == M1(0x7f) ? !(i->pfx & (P_66 | P_F3)) || i->pfx & P_F2 : i->pfx & (P_F3 | P_F2))
			break;
		if (mem)
			f = F_MOVX_ST;
		break;
	}
out:
	if (mem && f != F_SLOW) {
		if (i->base == BASE_RIP) {
			s32 d;

			if (__builtin_add_overflow(i->disp, i->len, &d))
				return;
			i->disp = d;
			i->base = BASE_RIPN;
		}
		i->fb = i->base == BASE_RIPN ? 16 : i->base < 0 ? 17 : i->base;
		i->fx = i->index < 0 ? 17 : i->index;
#define R_FS (offsetof(struct x86_cpu, fs_base) / 8)
		if (i->seg && op != 0x8d) {		/* the base of the segment takes a place that is free */
			if (i->base < 0 && i->base != BASE_RIPN)
				i->fb = R_FS + i->seg - 1;
			else if (i->index < 0)
				i->fx = R_FS + i->seg - 1, i->scale = 0;
			else
				return;
		}
	}
	i->aux = f;
}

/* What the fast form of an instruction leaves in the flags: SUB + size, LOGIC + size, OTHER + size (at least zero and sign follow from cc_dst). */
enum { FF_NONE, FF_SUB, FF_LOGIC = 5, FF_OTHER = 9, FF_UNKNOWN = 99 };
static u32 fast_flags(const struct x86_insn *i)
{
	u32 f = i->aux, a = f < F_ALU_MR32 ? (f - F_ADD_RR32) / 6 : i->fsub, w = 2 + (f - F_ADD_RR32) % 2;

	if (f == F_SLOW)
		return FF_UNKNOWN;
	if (f <= F_ALU_MI64)
		return (a == A_SUB || a == A_CMP ? FF_SUB : a == A_ADD ? FF_OTHER : FF_LOGIC) + w;
	if (f <= F_CMP_MI64)
		return FF_SUB + 2 + (f - F_CMP_MR32) % 2;
	if (f <= F_CMP_RM8)
		return FF_SUB;
	if (f <= F_TEST_MI8)
		return FF_LOGIC;
	if (f == F_ZERO)
		return FF_LOGIC + i->lsz;
	if (f >= F_INC32 && f <= F_SAR64)
		return FF_OTHER + 2 + (f - F_INC32) % 2;
	if (f >= F_NEG32 && f <= F_CMPXCHG64)
		return FF_SUB + 2 + (f - F_NEG32) % 2;
	if (f >= F_XADD32 && f <= F_XADD64)
		return FF_OTHER + 2 + (f - F_XADD32) % 2;
	if (f == F_CMP_RI16 || f == F_CMP_MI16)
		return FF_SUB + 1;
	if (f == F_TEST_RR16)
		return FF_LOGIC + 1;
	if (f >= F_IMUL32 && f <= F_ALU_MI8)
		return FF_UNKNOWN;
	return FF_NONE;
}
/* the whole block is known: jumps get their distances, conditional ones the form for the flags they look at */
static void prep_block(struct x86_insn *in, u32 n)
{
	static const u8 sub[16] = { [2] = 1, 2, [6] = 3, 4, [12] = 5, 6, 7, 8 }, dst[16] = { [4] = 1, 2, [8] = 3, 4 }, logic[16] = { [4] = 1, 2, 1, 2, 3, 4, [12] = 3, 4, 5, 6 };
	u32 k, pos = 0, ff = FF_UNKNOWN, cc, w;

	for (k = 0; k < n; k++) {
		struct x86_insn *i = &in[k];
		u32 f = i->aux;

		i->pad = pos;
		if (i->base == BASE_RIPN)
			i->disp += pos;		/* like its own length already: seen from the start of the block */
		pos += i->len;
		if (f == F_JMP || f == F_JCC || f == F_JZ || f == F_JNZ) {
			i->disp = pos;
			w = ff == FF_UNKNOWN ? 1 : (ff - 1) & 3;	/* 0, 2, 3: 8, 32, 64 bits */
			cc = i->op & 15;
			if (f == F_JMP || w == 1)
				continue;
			w = w ? w - 1 : 0;
			if (ff < FF_LOGIC && sub[cc])
				i->aux = F_JB_8 + w * 8 + sub[cc] - 1;
			else if (ff >= FF_LOGIC && ff < FF_OTHER && logic[cc])
				i->aux = F_JZ_8 + w * 6 + logic[cc] - 1;
			else if (dst[cc])
				i->aux = F_JZ_8 + w * 6 + dst[cc] - 1;
		} else {
			w = fast_flags(i);
			if (w != FF_NONE)
				ff = w;
		}
	}
}

/* What the fast lane needs of an instruction.  Fields that a form does not use hold what else it has to know. */
static void pack(struct x86_fast *f, struct x86_insn *i)
{
	f->reg = i->reg;
	f->rm = i->rm;
	f->fb = i->fb;
	f->fx = i->fx;
	f->x = i->scale | (i->pfx & P_A32 ? FX_A32 : 0) | i->lsz << 4;
	f->pad = i->pad;
	f->disp = i->disp;
	f->imm = i->imm;
	switch (i->aux) {
	case F_MOV_RI64:
		f->disp = i->imm >> 32;
		break;
	case F_ALU_MR32: case F_ALU_MR64:
		f->imm = i->fsub;
		break;
	case F_ALU_MI32: case F_ALU_MI64: case F_ALU_MI8: case F_SHIFTCL: case F_ROT: case F_MOVS:
		f->reg = i->fsub;
		break;
	case F_CALL: case F_CALLR: case F_CALL32:
		f->disp = i->pad + i->len;
		break;
	case F_CALLM: case F_CALLM32:
		f->imm = i->pad + i->len;
		break;
	case F_JCC: case F_SETCC:
		f->reg = i->op & 15;
		break;
	case F_CMOV32: case F_CMOV64:
		f->imm = i->op & 15;
		break;
	case F_BT32: case F_BT64:
		if (i->op == M1(0xba))
			f->reg = 255;
		break;
	default:
		if (i->lsz == 3 && f->imm != i->imm)
			i->aux = F_SLOW;
	}
	f->aux = i->aux;
}

static __always_inline u64 alu_do(struct x86_cpu *c, u32 op, u32 lsz, u64 a, u64 b)
{
	u64 r = 0, m = lsz == 3 ? ~0ULL : 0xffffffffULL;

	switch (op) {
	case A_ADD: r = a + b & m; set_cc(c, CC_ADD, lsz, r, b); break;
	case A_OR: r = a | b; set_cc(c, CC_LOGIC, lsz, r, 0); break;
	case A_AND: case A_TEST: r = a & b; set_cc(c, CC_LOGIC, lsz, r, 0); break;
	case A_SUB: case A_CMP: r = a - b & m; set_cc(c, CC_SUB, lsz, r, b); break;
	case A_XOR: r = a ^ b; set_cc(c, CC_LOGIC, lsz, r, 0); break;
	}
	return r;
}
