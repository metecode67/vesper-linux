// SPDX-License-Identifier: GPL-2.0
/* x86 instruction decoder: 64-bit and 32-bit code. */
#include "insn.h"

/* immediates */
enum { I_NONE, I_B, I_W, I_Z, I_V, I_J, I_MOFFS, I_ENTER, I_FAR, I_BAD };

#define X16(a) a,a,a,a,a,a,a,a,a,a,a,a,a,a,a,a
#define X8(a) a,a,a,a,a,a,a,a
#define X4(a) a,a,a,a
#define N 0
#define M 0x80			/* has modrm */
#define B I_B
#define Z I_Z
#define U I_BAD
#define ALU M,M,M,M,B,Z

static const u8 map0[256] = {
/*0*/	ALU,U,U, ALU,U,U,
/*1*/	ALU,U,U, ALU,U,U,
/*2*/	ALU,N,U, ALU,N,U,
/*3*/	ALU,N,U, ALU,N,U,
/*4*/	X16(N),
/*5*/	X16(N),
/*6*/	U,U,U,M, N,N,N,N, Z,M|Z,B,M|B, N,N,N,N,
/*7*/	X16(B),
/*8*/	M|B,M|Z,U,M|B, X4(M), X4(M), X4(M),
/*9*/	X8(N), N,N,U,N,N,N,N,N,
/*a*/	X4(I_MOFFS), X4(N), B,Z, N,N,N,N,N,N,
/*b*/	X8(B), X8(I_V),
/*c*/	M|B,M|B,I_W,N,U,U,M|B,M|Z, I_ENTER,N,I_W,N,N,B,U,N,
/*d*/	X4(M), U,U,U,N, X8(M),
/*e*/	X4(B), X4(B), I_J,I_J,U,B, X4(N),
/*f*/	N,N,N,N,N,N,M,M, N,N,N,N,N,N,M,M,
};
static const u8 map0_32[256] = {
/*0*/	ALU,N,N, ALU,N,U,
/*1*/	ALU,N,N, ALU,N,N,
/*2*/	ALU,N,N, ALU,N,N,
/*3*/	ALU,N,N, ALU,N,N,
/*4*/	X16(N),
/*5*/	X16(N),
/*6*/	N,N,M,M, N,N,N,N, Z,M|Z,B,M|B, N,N,N,N,
/*7*/	X16(B),
/*8*/	M|B,M|Z,M|B,M|B, X4(M), X4(M), X4(M),
/*9*/	X8(N), N,N,I_FAR,N,N,N,N,N,
/*a*/	X4(I_MOFFS), X4(N), B,Z, N,N,N,N,N,N,
/*b*/	X8(B), X8(I_V),
/*c*/	M|B,M|B,I_W,N,M,M,M|B,M|Z, I_ENTER,N,I_W,N,N,B,N,N,
/*d*/	X4(M), B,B,N,N, X8(M),
/*e*/	X4(B), X4(B), I_J,I_J,I_FAR,B, X4(N),
/*f*/	N,N,N,N,N,N,M,M, N,N,N,N,N,N,M,M,
};
static const u8 map1[256] = {
/*0*/	M,M,M,M,U,N,N,N, N,N,U,N,U,M,U,U,
/*1*/	X16(M),
/*2*/	X4(M), U,U,U,U, X8(M),
/*3*/	X8(N), U,U,U,U,U,U,U,U,
/*4*/	X16(M),
/*5*/	X16(M),
/*6*/	X16(M),
/*7*/	X4(M|B), M,M,M,N, M,M,U,U,X4(M),
/*8*/	X16(I_J),
/*9*/	X16(M),
/*a*/	N,N,N,M,M|B,M,U,U, N,N,N,M,M|B,M,M,M,
/*b*/	X8(M), M,M,M|B,M,M,M,M,M,
/*c*/	M,M,M|B,M,M|B,M|B,M|B,M, X8(N),
/*d*/	X16(M),
/*e*/	X16(M),
/*f*/	X16(M),
};
#undef N
#undef M
#undef B
#undef Z
#undef U

/* one byte opcodes that mean something else in 64-bit code, or nothing */
static bool only32(u8 op)
{
	switch (op) {
	case 0x06: case 0x07: case 0x0e: case 0x16: case 0x17: case 0x1e: case 0x1f:
	case 0x27: case 0x2f: case 0x37: case 0x3f: case 0x60 ... 0x63: case 0x9a:
	case 0xc4: case 0xc5: case 0xce: case 0xd4 ... 0xd6: case 0xea:
		return true;
	}
	return false;
}

int x86_decode(const u8 *p, int avail, struct x86_insn *i, bool m32)
{
	const u8 *s = p, *e = p + (avail > 15 ? 15 : avail);
	int short_ret = avail < 15 ? -1 : 0;
	u8 rex = 0, pfx = 0, seg = 0, vex = 0, b, info;
	u16 op;

#define NEED(n) do { if (p + (n) > e) return short_ret; } while (0)
	for (;;) {
		NEED(1);
		b = *p++;
		switch (b) {
		case 0x66: pfx |= P_66; rex = 0; continue;
		case 0x67: pfx |= P_A32; rex = 0; continue;
		case 0xf0: pfx |= P_LOCK; rex = 0; continue;
		case 0xf2: pfx = (pfx & ~P_F3) | P_F2; rex = 0; continue;
		case 0xf3: pfx = (pfx & ~P_F2) | P_F3; rex = 0; continue;
		case 0x64: seg = 1; rex = 0; continue;
		case 0x65: seg = 2; rex = 0; continue;
		case 0x26: case 0x2e: case 0x36: case 0x3e: seg = m32 ? 0 : seg; rex = 0; continue;
		case 0x40 ... 0x4f:
			if (m32)
				break;
			rex = b;
			continue;
		}
		break;
	}
	op = b;
	if (b == 0x0f) {
		NEED(1);
		b = *p++;
		if (b == 0x38) {
			NEED(1);
			op = 0x200 | *p++;
			info = 0x80;
		} else if (b == 0x3a) {
			NEED(1);
			op = 0x300 | *p++;
			info = 0x80 | I_B;
		} else {
			op = 0x100 | b;
			info = map1[b];
		}
	} else if ((b & 0xfe) == 0xc4 && (!m32 || (p < e && *p >= 0xc0))) {
		static const u8 of_pp[4] = { 0, P_66, P_F3, P_F2 };
		u32 map = 1;

		if (rex || pfx & (P_66 | P_F3 | P_F2 | P_LOCK))
			return 0;
		NEED(b == 0xc4 ? 3 : 2);
		b == 0xc4 ? (map = *p & 31, rex = (u8)~*p++ >> 5, rex |= *p >> 4 & 8) : (rex = (u8)~*p >> 5 & 4);
		vex = *p++;
		pfx |= of_pp[vex & 3];
		vex = (~vex >> 3 & 15) | (vex << 2 & 16);
		if (m32)
			rex &= 8;
		if (map < 1 || map > 3)
			return 0;
		b = *p++;
		op = VEX_LEGACY + map * 0x100 + b;
		info = map == 1 ? map1[b] : map == 2 ? 0x80 : 0x80 | I_B;
		/* 32-bit code has no use for the wide forms of what general registers take part in */
		if (m32 && (map == 1 ? b == 0x2a || b == 0x2c || b == 0x2d || b == 0x6e || b == 0x7e : map == 2 ? b >= 0xf0 : b == 0x16 || b == 0x22 || b == 0x60 || b == 0x61 || b == 0xf0))
			rex = 0;
	} else {
		info = m32 ? map0_32[b] : map0[b];
	}
	if ((info & 0x7f) == I_BAD)
		return 0;

	if (m32) {
		/* memory operands and counters are 32 bits wide, or 16 with a prefix */
		pfx = (pfx & ~P_A32) | P_M32 | (pfx & P_A32 ? P_A16 : P_A32);
		if (op < 0x100 && only32(op))
			op = M4(op);
		else if (op == 0x82)
			op = 0x80;
	}
	i->op = op;
	i->rex = rex;
	i->pfx = pfx;
	i->seg = seg;
	i->lsz = (rex & 8) ? 3 : (pfx & P_66) ? 1 : 2;
	i->mod3 = 1;
	i->base = i->index = BASE_NONE;
	i->scale = 0;
	i->disp = 0;
	i->imm = 0;
	i->modrm = 0;
	i->reg = 0;
	i->rm = (op & 7) | ((rex & 1) << 3);	/* opcode-embedded register */
	i->aux = 0;
	i->fb = i->fx = i->pad = 0;
	i->fsub = vex;
	if (op >= V1(0)) {
		if ((info & 0x7f) == I_J)
			return 0;
		i->lsz = rex & 8 ? 3 : 2;
	}

	if (info & 0x80) {
		u8 modrm, mod, rm;

		NEED(1);
		modrm = *p++;
		mod = modrm >> 6;
		rm = modrm & 7;
		i->modrm = modrm;
		i->reg = ((modrm >> 3) & 7) | ((rex & 4) << 1);
		i->rm = rm | ((rex & 1) << 3);
		if (mod != 3 && pfx & P_A16) {
			static const s8 b16[8] = { RBX, RBX, RBP, RBP, RSI, RDI, RBP, RBX };
			static const s8 x16[8] = { RSI, RDI, RSI, RDI, BASE_NONE, BASE_NONE, BASE_NONE, BASE_NONE };

			i->mod3 = 0;
			i->base = b16[rm];
			i->index = x16[rm];
			if (mod == 0 && rm == 6) {
				i->base = BASE_NONE;
				mod = 2;
			}
			if (mod == 1) {
				NEED(1);
				i->disp = (s8)*p++;
			} else if (mod == 2) {
				u16 v;

				NEED(2);
				__builtin_memcpy(&v, p, 2);
				i->disp = v;
				p += 2;
			}
		} else if (mod != 3) {
			i->mod3 = 0;
			if (rm == 4) {
				u8 sib;

				NEED(1);
				sib = *p++;
				i->scale = sib >> 6;
				i->index = ((sib >> 3) & 7) | ((rex & 2) << 2);
				if (i->index == 4)
					i->index = BASE_NONE;
				i->base = (sib & 7) | ((rex & 1) << 3);
				if ((sib & 7) == 5 && mod == 0) {
					i->base = BASE_NONE;
					mod = 2;
				}
			} else if (rm == 5 && mod == 0) {
				i->base = m32 ? BASE_NONE : BASE_RIP;
				mod = 2;
			} else {
				i->base = i->rm;
			}
			if (mod == 1) {
				NEED(1);
				i->disp = (s8)*p++;
			} else if (mod == 2) {
				NEED(4);
				__builtin_memcpy(&i->disp, p, 4);
				p += 4;
			}
		}
		/* group 3: only TEST has an immediate */
		if (op == 0xf6 && !(modrm & 0x30))
			info |= I_B;
		else if (op == 0xf7 && !(modrm & 0x30))
			info |= I_Z;
	}
	switch (info & 0x7f) {
	case I_B:
		NEED(1);
		i->imm = (s8)*p++;
		break;
	case I_W: {
		u16 v;

		NEED(2);
		__builtin_memcpy(&v, p, 2);
		p += 2;
		i->imm = v;
		break;
	}
	case I_Z:
		if (i->lsz == 1) {
			s16 v;

			NEED(2);
			__builtin_memcpy(&v, p, 2);
			p += 2;
			i->imm = v;
			break;
		}
		/* fall through */
	case I_J: {
		s32 v;

		if (m32 && (info & 0x7f) == I_J && pfx & P_66)
			return 0;	/* cuts the address to 16 bits: nothing that anybody wants */
		NEED(4);
		__builtin_memcpy(&v, p, 4);
		p += 4;
		i->imm = v;
		break;
	}
	case I_V: {
		int n = 1 << i->lsz;

		NEED(n);
		if (n == 8) {
			__builtin_memcpy(&i->imm, p, 8);
		} else {
			u32 v = 0;

			__builtin_memcpy(&v, p, n);
			i->imm = v;
		}
		p += n;
		break;
	}
	case I_MOFFS:
		if (pfx & P_A16) {
			u16 v;

			NEED(2);
			__builtin_memcpy(&v, p, 2);
			i->imm = v;
			p += 2;
		} else if (pfx & P_A32) {
			u32 v;

			NEED(4);
			__builtin_memcpy(&v, p, 4);
			i->imm = v;
			p += 4;
		} else {
			NEED(8);
			__builtin_memcpy(&i->imm, p, 8);
			p += 8;
		}
		break;
	case I_FAR: {
		u32 v;
		u16 sel, v16;

		if (i->lsz == 1) {
			NEED(2);
			__builtin_memcpy(&v16, p, 2);
			v = v16;
			p += 2;
		} else {
			NEED(4);
			__builtin_memcpy(&v, p, 4);
			p += 4;
		}
		NEED(2);
		__builtin_memcpy(&sel, p, 2);
		p += 2;
		i->imm = (u64)sel << 32 | v;
		break;
	}
	case I_ENTER: {
		u16 v;

		NEED(3);
		__builtin_memcpy(&v, p, 2);
		i->imm = v | (p[2] & 31) << 16;
		p += 3;
		break;
	}
	}
	i->len = p - s;
	if (m32 && op < 0x100) {
		if (op >= 0x40 && op <= 0x4f) {		/* the short inc and dec become the long ones */
			i->modrm = 0xc0 | (op & 15);
			i->op = 0xff;
			i->reg = op >> 3 & 1;
		} else if (op >= 0xa0 && op <= 0xa3) {	/* and so does mov with an address, 32-bit code is full of it */
			i->op = (op & 2 ? 0x88 : 0x8a) | (op & 1);
			i->mod3 = 0;
			i->modrm = 5;
			i->disp = i->imm;
		}
	} else if (i->mod3 && op == M4(0x62)) {
		return 0;				/* EVEX */
	} else if (op >= V1(0)) {
		if (!x86_vex_ok(i))
			return 0;
		if (m32)
			i->fsub &= ~8;		/* there are only eight registers, but none has to be written as such */
	}
	return i->len;
}

bool x86_insn_ends_block(const struct x86_insn *i)
{
	switch (i->op) {
	case 0x70 ... 0x7f:
	case 0xc2: case 0xc3: case 0xca: case 0xcb: case 0xcc: case 0xcd: case 0xcf:
	case M4(0x9a): case M4(0xea): case M4(0xce):
	case 0xe0 ... 0xe3:
	case 0xe8: case 0xe9: case 0xeb: case 0xf4: case 0xf1:
	case M1(0x05): case M1(0x0b):
	case M1(0x80) ... M1(0x8f):
		return true;
	case 0xff:
		return ((i->modrm >> 3) & 7) >= 2 && ((i->modrm >> 3) & 7) <= 5;
	}
	return false;
}
