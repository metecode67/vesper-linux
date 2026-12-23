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
	F_MOVX_LD, F_MOVX_ST, F_MOVX_RR, F_NR
};

static __always_inline u64 fast_ea(struct x86_cpu *c, const struct x86_insn *i)
{
	const u64 *R = (const u64 *)c;

	u64 a = R[i->fb] + (R[i->fx] << i->scale) + i->disp;

	return i->pfx & P_A32 ? (u32)a : a;
}

static void prep_fast(struct x86_insn *i)
{
	static const u8 alu_of[8] = { A_ADD, A_OR, 0xff, 0xff, A_AND, A_SUB, A_XOR, A_CMP };
	u32 op = i->op, z = i->lsz, n = i->modrm >> 3 & 7, w = z == 3, f = F_SLOW, a;
	bool m32 = i->pfx & P_M32, mem = !i->mod3, plain8 = i->rex || (i->reg < 4 && (mem || i->rm < 4)), rm8 = i->rex || i->rm < 4;

	i->aux = F_SLOW;
	if ((z < 2 && op != M1(0x28) && op != M1(0x29) && op != M1(0x10) && op != M1(0x11) && op != M1(0x6f) && op != M1(0x7f)) ||
	    i->pfx & (P_A16 | P_LOCK) || (i->seg && op != 0x8d))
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
		break;
	case 0x88: if (mem && plain8) f = F_ST8; break;
	case 0x89: f = mem ? F_ST32 + w : F_MOV_RR32 + w; break;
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
		break;
	case 0xc1:
	case 0xd1:
		if (op == 0xd1)
			i->imm = 1;
		if (!mem && (i->imm & (w ? 63 : 31))) {
			i->imm &= w ? 63 : 31;
			f = n == 4 ? F_SHL32 + w : n == 5 ? F_SHR32 + w : n == 7 ? F_SAR32 + w : F_SLOW;
		}
		break;
	case 0x90: if (i->rm == 0 && !(i->pfx & P_F3)) f = F_NOP; break;
	case M1(0x1e): case M1(0x1f): f = F_NOP; break;
	case M1(0x40) ... M1(0x4f): if (!mem) f = F_CMOV32 + w; break;
	case M1(0x90) ... M1(0x9f): if (!mem && rm8) f = F_SETCC; break;
	case M1(0xb6): f = mem ? F_LDZX8 : rm8 ? F_ZX8 : F_SLOW; break;
	case M1(0xb7): f = mem ? F_LDZX16 : F_ZX16; break;
	case M1(0xbe): f = mem ? F_LDSX8 : rm8 ? F_SX8 : F_SLOW; break;
	case M1(0xbf): f = mem ? F_LDSX16 : F_SX16; break;
	case M1(0x10): case M1(0x28): case M1(0x6f):
		if (op == M1(0x10) ? i->pfx & (P_F3 | P_F2) : op == M1(0x28) ? i->pfx & (P_F3 | P_F2) : !(i->pfx & (P_66 | P_F3)) || i->pfx & P_F2)
			break;
		f = mem ? F_MOVX_LD : F_MOVX_RR;
		break;
	case M1(0x11): case M1(0x29): case M1(0x7f):
		if (op == M1(0x7f) ? !(i->pfx & (P_66 | P_F3)) || i->pfx & P_F2 : i->pfx & (P_F3 | P_F2))
			break;
		if (mem)
			f = F_MOVX_ST;
		break;
	}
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
	}
	i->aux = f;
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
