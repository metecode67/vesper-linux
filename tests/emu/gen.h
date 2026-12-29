/* Random instructions, shared by the testers. */
/* ------------------------------------------------------------ randomness */
static u64 rs[2];
static u64 rnd(void)
{
	u64 a = rs[0], b = rs[1];

	rs[0] = b;
	a ^= a << 23;
	rs[1] = a ^ b ^ (a >> 17) ^ (b >> 26);
	return rs[1] + b;
}
static u32 rn(u32 n) { return (rnd() >> 20) % n; }
static u64 rval(void)
{
	static const u64 edge[] = { 0, 1, 2, 0x7f, 0x80, 0xff, 0x7fff, 0x8000, 0xffff, 0x7fffffff, 0x80000000, 0xffffffff,
		0x7fffffffffffffff, 0x8000000000000000, -1ULL, -2ULL, 0x100000000, 0xffffffff80000000 };
	switch (rn(4)) {
	case 0: return edge[rn(sizeof(edge) / 8)];
	case 1: return rnd() >> rn(64);
	default: return rnd();
	}
}
static u64 rf64(void)
{
	static const u64 e[] = { 0, 1ULL << 63, 0x3ff0000000000000, 0xbff0000000000000, 0x7ff0000000000000, 0xfff0000000000000,
		0x7ff8000000000000, 0xfff8000000000123, 0x7ff0000000000001, 1, 0x000fffffffffffff, 0x0010000000000000, 0x7fefffffffffffff,
		0x3fe0000000000000, 0x4000000000000000, 0x41dfffffffc00000, 0xc1e0000000000000, 0x43e0000000000000, 0xc3e0000000000000 };
	switch (rn(5)) {
	case 0: return e[rn(sizeof(e) / 8)];
	case 1: return rnd();
	case 2: { double d = (double)(s64)rn(100000) - 50000; d /= 1 << rn(8); u64 v; memcpy(&v, &d, 8); return v; }
	default: return (rnd() & ~(0x7ffULL << 52)) | (u64)(1023 - 32 + rn(64)) << 52;
	}
}
static u32 rf32(void)
{
	static const u32 e[] = { 0, 1u << 31, 0x3f800000, 0xbf800000, 0x7f800000, 0xff800000, 0x7fc00000, 0xffc00123, 0x7f800001, 1,
		0x007fffff, 0x00800000, 0x7f7fffff, 0x3f000000, 0x40000000, 0x4effffff, 0xcf000000, 0x5f000000, 0xdf000000 };
	switch (rn(5)) {
	case 0: return e[rn(sizeof(e) / 4)];
	case 1: return rnd();
	case 2: { float d = (float)(s32)rn(100000) - 50000; d /= 1 << rn(8); u32 v; memcpy(&v, &d, 4); return v; }
	default: return ((u32)rnd() & ~(0xffu << 23)) | (127 - 16 + rn(32)) << 23;
	}
}
static void rvec(u8 *p)
{
	int k;
	u64 q[2] = { rnd(), rnd() };

	switch (rn(4)) {
	case 0: q[0] = rf64(); q[1] = rf64(); break;
	case 1: for (k = 0; k < 4; k++) ((u32 *)q)[k] = rf32(); break;
	case 2: for (k = 0; k < 16; k++) ((u8 *)q)[k] = rn(3) ? rn(20) : rnd(); break;
	}
	memcpy(p, q, 16);
}
static struct fp80 rf80(void)
{
	struct fp80 r = { 0 };

	if (rn(3)) {			/* what a program calculates with, mostly: a double */
		u64 v = rn(2) ? rf64() : (rf64() & ~0x1fffffffULL);
		u32 e = v >> 52 & 0x7ff;

		if (e && e != 0x7ff) {
			r.m = 1ULL << 63 | v << 11;
			r.se = (v >> 48 & 0x8000) | (e + 16383 - 1023);
			return r;
		}
	}

	switch (rn(8)) {
	case 0: r.se = rn(2) << 15; break;					/* zero */
	case 1: r.se = rn(2) << 15 | 0x7fff; r.m = 1ULL << 63; break;		/* inf */
	case 2: r.se = rn(2) << 15 | 0x7fff; r.m = 1ULL << 63 | rnd() >> rn(3); break;
	case 3: r.se = rn(2) << 15; r.m = rnd() >> 1 >> rn(63); break;		/* denormal */
	case 4: { s64 v = rval(); int n; if (!v) break; r.se = v < 0 ? 0x8000 : 0; v = v < 0 ? -v : v;
		n = __builtin_clzll(v); r.m = (u64)v << n; r.se |= 16383 + 63 - n; break; }
	case 5: r.m = 1ULL << 63 | rnd(); r.se = rnd() & 0xffff; if ((r.se & 0x7fff) == 0) r.se++; break;
	default: r.m = 1ULL << 63 | rnd(); r.se = rn(2) << 15 | (16383 - 20 + rn(40)); break;
	}
	return r;
}

/* --------------------------------------------------------- generation */
enum { G_INT, G_SSE, G_X87, G_AVX };
static bool m32;		/* 32-bit code: no REX, some other opcodes */
static bool seg_ok;		/* fs and gs prefixes, too */
static bool rex(u32 n) { return !m32 && rn(n); }

static int gen_int(u8 *p)
{
	static const u8 one[] = { 0x63, 0x68, 0x69, 0x6a, 0x6b, 0x80, 0x81, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x8b, 0x8d, 0x8f,
		0x98, 0x99, 0x9c, 0x9d, 0x9e, 0x9f, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xab, 0xac, 0xad, 0xae, 0xaf, 0xc0, 0xc1,
		0xc2, 0xc3, 0xc6, 0xc7, 0xc8, 0xc9, 0xd0, 0xd1, 0xd2, 0xd3, 0xd7, 0xe0, 0xe1, 0xe2, 0xe3, 0xe8, 0xe9, 0xeb, 0xf5, 0xf6, 0xf7,
		0xf6, 0xf7, 0xf8, 0xf9, 0xfc, 0xfd, 0xfe, 0xff, 0xff, 0xc0, 0xc1, 0xd3, 0xf7 };
	static const u8 two[] = { 0xa3, 0xa4, 0xa5, 0xab, 0xac, 0xad, 0xaf, 0xb0, 0xb1, 0xb3, 0xb6, 0xb7, 0xb8, 0xba, 0xbb, 0xbc, 0xbd, 0xbe,
		0xbf, 0xc0, 0xc1, 0xc3, 0xc7, 0xc8, 0xc9, 0xca, 0xcb, 0xcc, 0xcd, 0xce, 0xcf, 0x1f, 0x18, 0x0d, 0x1e };
	static const u8 x32[] = { 0x06, 0x07, 0x0e, 0x16, 0x1e, 0x1f, 0x27, 0x2f, 0x37, 0x3f, 0x60, 0x61, 0x62, 0x63, 0x82, 0xc4, 0xc5, 0xce, 0xd4, 0xd5, 0xd6,
		0x9a, 0xea, 0x8c, 0x8e, 0xa0, 0xa1, 0xa2, 0xa3 };
	static const u8 fars[] = { 0xca, 0xcb, 0xcf };
	int n = 0, k = rn(12);
	bool rep = false;
	u8 op;

	if (seg_ok && !rn(9))
		p[n++] = 0x64 + rn(2);
	if (!rn(5))
		p[n++] = 0x66;
	if (!rn(40))
		p[n++] = 0x67;
	if (k < 7) {
		switch (rn(8)) {
		case 0 ... 2: op = rn(8) << 3 | rn(6); break;
		case 3: op = 0x50 + rn(16); break;
		case 4: op = rn(2) ? 0x70 + rn(16) : 0xb0 + rn(16); break;
		case 5: op = rn(4) ? one[rn(sizeof(one))] : 0x90 + rn(8); break;
		default: op = one[rn(sizeof(one))];
		}
		if (m32 && !rn(4))
			op = rn(3) ? x32[rn(sizeof(x32))] : 0x40 + rn(16);
		if (!rn(40))
			op = fars[rn(3)];
		if ((op >= 0xa4 && op <= 0xaf && op != 0xa8 && op != 0xa9) && rn(3))
			p[n++] = 0xf2 | rn(2), rep = true;
		(void)rep;
		if (rex(3))
			p[n++] = 0x40 | rn(16);
		p[n++] = op;
	} else {
		u8 pf = 0;

		switch (rn(6)) {
		case 0: op = 0x40 + rn(16); break;
		case 1: op = 0x90 + rn(16); break;
		case 2: op = 0x80 + rn(16); break;
		default: op = two[rn(sizeof(two))];
		}
		if (op == 0xb8 || ((op == 0xbd || op == 0xbc) && rn(2)))
			pf = 0xf3;
		if (!rn(12)) {			/* movbe, crc32 */
			if (rn(2))
				p[n++] = 0xf2;
			if (rex(3))
				p[n++] = 0x40 | rn(16);
			p[n++] = 0x0f;
			p[n++] = 0x38;
			p[n++] = 0xf0 | rn(2);
			goto tail;
		}
		if (pf)
			p[n++] = pf;
		if (rex(3))
			p[n++] = 0x40 | rn(16);
		p[n++] = 0x0f;
		p[n++] = op;
	}
tail:
	for (k = n; k < 24; k++)
		p[k] = rnd();
	if (!rn(3))
		p[n] |= 0xc0;
	return n;
}
static int gen_sse(u8 *p)
{
	static const u8 m1[] = { 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x28, 0x29, 0x2a, 0x2b, 0x2c, 0x2d, 0x2e, 0x2f, 0xc2, 0xc4, 0xc5, 0xc6,
		0xd0, 0xd6, 0xd7, 0xe6, 0xe7, 0xf0, 0x7c, 0x7d, 0x6e, 0x7e, 0x6f, 0x7f, 0x70, 0x71, 0x72, 0x73 };
	static const u8 m3[] = { 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x14, 0x15, 0x16, 0x17, 0x20, 0x21, 0x22, 0x40, 0x41, 0x42, 0x44, 0x60, 0x61, 0x62, 0x63 };
	static const u8 pf[] = { 0, 0x66, 0xf3, 0xf2 };
	int n = 0, k;
	u8 q = pf[rn(4)];

	switch (rn(6)) {
	case 0: case 1:
		if (q) p[n++] = q;
		if (rex(2)) p[n++] = 0x40 | rn(16);
		p[n++] = 0x0f;
		p[n++] = 0x50 + rn(16);
		break;
	case 2:
		if (rn(4)) p[n++] = 0x66;
		if (rex(2)) p[n++] = 0x40 | rn(16);
		p[n++] = 0x0f;
		p[n++] = rn(3) ? 0xd0 + rn(48) : 0x60 + rn(32);
		if (p[n - 1] == 0xf7 || p[n - 1] == 0xff || p[n - 1] == 0x78 || p[n - 1] == 0x79) p[n - 1] = 0xfe;
		break;
	case 3:
		if (q) p[n++] = q;
		if (rex(2)) p[n++] = 0x40 | rn(16);
		p[n++] = 0x0f;
		p[n++] = m1[rn(sizeof(m1))];
		break;
	case 4:
		if (rn(5)) p[n++] = 0x66;
		if (rex(2)) p[n++] = 0x40 | rn(16);
		p[n++] = 0x0f;
		p[n++] = 0x38;
		p[n++] = rn(0x42);
		break;
	default:
		if (rn(12)) p[n++] = 0x66;
		if (rex(2)) p[n++] = 0x40 | rn(16);
		p[n++] = 0x0f;
		p[n++] = 0x3a;
		p[n++] = m3[rn(sizeof(m3))];
	}
	for (k = n; k < 24; k++)
		p[k] = rnd();
	if (rn(2))
		p[n] |= 0xc0;
	return n;
}
/* VEX: mostly those that exist; what does not has to be undefined for the processor as well */
static int gen_avx(u8 *p)
{
	static const u8 m1[] = { 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x28, 0x29, 0x2a, 0x2b, 0x2c, 0x2d, 0x2e, 0x2f, 0x50, 0x51, 0x52, 0x53, 0x5a, 0x5b,
		0x6e, 0x6f, 0x70, 0x71, 0x72, 0x73, 0x77, 0x7c, 0x7d, 0x7e, 0x7f, 0xc2, 0xc2, 0xc4, 0xc5, 0xc6, 0xd0, 0xd6, 0xd7, 0xe6, 0xe7, 0xf0 };
	static const u8 m2[] = { 0x0c, 0x0d, 0x0e, 0x0f, 0x13, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1c, 0x1d, 0x1e, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x28, 0x29, 0x2a, 0x2b,
		0x2c, 0x2d, 0x2e, 0x2f, 0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x45, 0x46, 0x47, 0x58, 0x59, 0x5a, 0x78, 0x79, 0x8c, 0x8e, 0x90, 0x91, 0x92, 0x93 };
	static const u8 m3[] = { 0x00, 0x01, 0x02, 0x04, 0x05, 0x06, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1d,
		0x20, 0x21, 0x22, 0x38, 0x39, 0x40, 0x41, 0x42, 0x44, 0x46, 0x4a, 0x4b, 0x4c, 0x60, 0x61, 0x62, 0x63, 0xf0, 0xf0 };
	struct x86_insn i;
	int n, k, tries;

	for (tries = 0; tries < 60; tries++) {
		u32 map, op, l = rn(2), pp = rn(3) ? 1 : rn(4), w = rn(2), v = rn(2) ? 15 : rn(16), rxb = m32 ? 7 : rn(3) ? 7 : rn(8);

		switch (rn(8)) {
		case 0: map = 1; op = 0x50 + rn(16); pp = rn(4); break;
		case 1: map = 1; op = rn(3) ? 0xd1 + rn(46) : 0x60 + rn(16); break;
		case 2: map = 1; op = m1[rn(sizeof(m1))]; pp = rn(4); break;
		case 3: map = 2; op = rn(2) ? rn(0x0c) : 0x37 + rn(11); break;
		case 4: map = 2; op = m2[rn(sizeof(m2))]; break;
		case 5: map = 2; op = 0x96 + rn(3) * 16 + rn(10); break;
		case 6: map = 2; op = 0xf2 + rn(6); pp = rn(4); l = !rn(8); v = rn(16); break;
		default: map = 3; op = m3[rn(sizeof(m3))]; if (op == 0xf0) pp = 3, l = 0; break;
		}
		if ((map == 2 && op == 0xf4) || (map == 3 && op == 0x44 && l) || (map == 1 && op == 0xff))
			continue;		/* those are of extensions that are not here */
		if (map == 1 && rn(2) && (rxb & 3) == 3) {
			p[0] = 0xc5;
			p[1] = (rxb >> 2) << 7 | v << 3 | l << 2 | pp;
			n = 3;
		} else {
			p[0] = 0xc4;
			p[1] = rxb << 5 | map;
			p[2] = w << 7 | v << 3 | l << 2 | pp;
			n = 4;
		}
		p[n - 1] = op;
		for (k = n; k < 24; k++)
			p[k] = rnd();
		if (rn(2))
			p[n] |= 0xc0;
		if (map == 2 && op >= 0x90 && op <= 0x93 && rn(8))
			p[n] = (p[n] & 0x38) | 4 | rn(3) << 6;
		if (!rn(40))
			return n;
		if (x86_decode(p, 15, &i, m32) > 0)
			return n;
	}
	return n;
}
static bool is_gather(const struct x86_insn *i) { return i->op >= V2(0x90) && i->op <= V2(0x93); }
static int gen_x87(u8 *p)
{
	/* opcode, reg field: loads, stores, arithmetic, control */
	static const u8 ld[][2] = { { 0xd9, 0 }, { 0xdd, 0 }, { 0xdb, 0 }, { 0xdf, 0 }, { 0xdf, 5 }, { 0xdb, 5 } };
	static const u8 st[][2] = { { 0xd9, 2 }, { 0xd9, 3 }, { 0xdd, 2 }, { 0xdd, 3 }, { 0xdb, 7 }, { 0xdb, 1 }, { 0xdb, 2 }, { 0xdb, 3 }, { 0xdf, 1 },
		{ 0xdf, 2 }, { 0xdf, 3 }, { 0xdd, 1 }, { 0xdf, 7 }, { 0xd9, 3 }, { 0xdd, 3 }, { 0xdd, 7 }, { 0xd9, 7 } };
	static const u8 one[] = { 0xe0, 0xe1, 0xe4, 0xe8, 0xeb, 0xee, 0xfa, 0xfc, 0xc9, 0xca, 0xc0, 0xc1 };
	int k;

	if (rn(4)) {			/* what compilers make */
		for (k = 1; k < 24; k++)
			p[k] = rnd();
		p[1] &= 0xc7;
		switch (rn(9)) {
		case 0: case 1: k = rn(6); p[0] = ld[k][0]; p[1] |= ld[k][1] << 3; break;
		case 2: k = rn(17); p[0] = st[k][0]; p[1] |= st[k][1] << 3; break;
		case 3: p[0] = 0xd8 | rn(4) << 1; p[1] |= rn(8) << 3; break;
		case 4: p[0] = 0xd8 | (rn(3) ? 0 : 4); p[1] = 0xc0 | (rn(6) + 2 & 7) << 3 | rn(4); break;
		case 5: p[0] = 0xde; p[1] = 0xc0 | (rn(6) + 4 & 7 & ~2) << 3 | 1; break;
		case 6: p[0] = 0xd9; p[1] = one[rn(sizeof(one))]; break;
		case 7:
			switch (rn(6)) {
			case 0: p[0] = 0xdf; p[1] = 0xe0; break;
			case 1: p[0] = 0xdb; p[1] = 0xe8 + rn(16) & 0xfb; break;
			case 2: p[0] = 0xdf; p[1] = 0xe8 + rn(16) & 0xfb; break;
			case 3: p[0] = 0xdd; p[1] = 0xd0 + rn(32) & 0xfb; break;
			case 4: p[0] = 0xda + rn(2); p[1] = 0xc0 + rn(32) & 0xfb; break;
			default: p[0] = rn(2) ? 0xda : 0xde; p[1] = p[0] == 0xda ? 0xe9 : 0xd9;
			}
			break;
		default:
			if (rn(6))
				p[0] = 0xd9, p[1] = 0xc0 + rn(16) & 0xfb;
			else if (rn(2))
				p[0] = 0xd9, p[1] |= 5 << 3;		/* fldcw */
			else
				p[0] = 0xdb, p[1] = 0xe2 + rn(2);
		}
		return 1;
	}

	p[0] = 0xd8 + rn(8);
	for (k = 1; k < 24; k++)
		p[k] = rnd();
	if (rn(3))
		p[1] |= 0xc0;
	if (!rn(3)) {
		p[0] = 0xd9;
		p[1] = 0xe0 + rn(32);
	}
	return 1;
}

/* undefined flags */
static u32 undef_flags(const struct x86_insn *i, u64 rcx)
{
	u32 op = i->op, n = i->modrm >> 3 & 7, cnt, sz = op & 1 ? i->lsz : 0;

	switch (op) {
	case 0x00 ... 0x3f:
		n = op >> 3;
		return n == 1 || n == 4 || n == 6 ? FL_AF : 0;
	case 0x80: case 0x81: case 0x83:
		return n == 1 || n == 4 || n == 6 ? FL_AF : 0;
	case 0x84: case 0x85: case 0xa8: case 0xa9:
		return FL_AF;
	case 0x69: case 0x6b: case M1(0xaf):
		return FL_SF | FL_ZF | FL_AF | FL_PF;
	case 0xf6: case 0xf7:
		return n < 2 ? FL_AF : n < 4 ? 0 : n < 6 ? FL_SF | FL_ZF | FL_AF | FL_PF : FL_ARITH;
	case 0xc0: case 0xc1: case 0xd0 ... 0xd3:
		cnt = (op < 0xd0 ? i->imm : op < 0xd2 ? 1 : rcx) & (sz == 3 ? 63 : 31);
		if (!cnt)
			return 0;
		if (n < 4)
			return cnt == 1 ? 0 : FL_OF;
		return FL_AF | (cnt == 1 ? 0 : FL_OF) | (cnt >= (8u << sz) ? FL_CF : 0);
	case M1(0xa4): case M1(0xa5): case M1(0xac): case M1(0xad):
		cnt = (op & 1 ? rcx : i->imm) & (i->lsz == 3 ? 63 : 31);
		return !cnt ? 0 : cnt > (8u << i->lsz) ? FL_ARITH : FL_AF | (cnt == 1 ? 0 : FL_OF);
	case M1(0xbc): case M1(0xbd):
		return i->pfx & P_F3 ? FL_OF | FL_SF | FL_PF | FL_AF : FL_OF | FL_SF | FL_AF | FL_PF | FL_CF;
	case V2(0xf2): case V2(0xf3): case V2(0xf5):
		return FL_AF | FL_PF;
	case V2(0xf7):
		return i->pfx & (P_66 | P_F3 | P_F2) ? 0 : FL_AF | FL_SF | FL_PF;
	case M4(0x27): case M4(0x2f):
		return FL_OF;
	case M4(0x37): case M4(0x3f):
		return FL_OF | FL_SF | FL_ZF | FL_PF;
	case M4(0xd4): case M4(0xd5):
		return FL_OF | FL_AF | FL_CF;
	case M1(0xa3): case M1(0xab): case M1(0xb3): case M1(0xba): case M1(0xbb):
		return FL_OF | FL_SF | FL_AF | FL_PF;
	}
	return 0;
}

static bool is_far(const struct x86_insn *i)
{
	u32 op = i->op;

	return op == 0xca || op == 0xcb || op == 0xcf || op == M4(0x9a) || op == M4(0xea) || (op == 0xff && ((i->modrm >> 3 & 7) == 3 || (i->modrm >> 3 & 7) == 5));
}
static bool skip(const struct x86_insn *i)
{
	u32 op = i->op, n = i->modrm >> 3 & 7;

	if (op == 0x8c || op == 0x8e)		/* loading fs would cut off the C library; ss delays traps */
		return !m32 || (op == 0x8e && (n == 2 || n == 4 || n == 5));
	if (op >= 0xa0 && op <= 0xa3)
		return true;
	if (m32 && i->seg && !seg_ok)			/* what base fs has is not ours to say */
		return true;

	switch (op) {
	case 0xcc: case 0xcd: case 0xf1: case 0xf4: case 0xfa: case 0xfb:
	case 0x6c ... 0x6f: case 0xe4 ... 0xe7: case 0xec ... 0xef: case M1(0x05): case M1(0xa0) ... M1(0xa2): case M1(0xa8) ... M1(0xa9):
	case 0x9b:
		return true;
	case M4(0x17):
		return true;
	case 0xc6: case 0xc7:
		return n == 7;		/* xabort, xbegin */
	case M1(0xae): case V1(0xae):
		return true;
	case 0xd9:
		return i->mod3 && n == 3;
	case 0xdd:		/* undocumented aliases */
		return i->mod3 && n == 1;
	case M1(0xc7):
		return i->mod3 || n != 1;
	case M1(0x1e): case M1(0x0d): case M1(0x18): case M1(0x1f):
		return i->mod3;
	case 0xf7:	/* imm16 with both 66 and undocumented forms are fine */
		return false;
	}
	if (op < 0x100 && (i->pfx & P_66) && (i->rex & 8) == 0) {
		/* near branches with 66 differ between vendors */
		if ((op >= 0x70 && op < 0x80) || (op >= 0xe0 && op <= 0xe3) || op == 0xe8 || op == 0xe9 || op == 0xeb || op == 0xc2 || op == 0xc3)
			return true;
		if (op == 0xff && (n == 2 || n == 4))
			return true;
		if (op == 0xc8 || op == 0xc9)
			return true;
	}
	if ((op & 0xff0) == M1(0x80) && i->pfx & P_66)
		return true;
	return false;
}
static bool is_branch(const struct x86_insn *i)
{
	u32 op = i->op;

	return (op >= 0x70 && op < 0x80) || (op & 0xff0) == M1(0x80) || (op >= 0xe0 && op <= 0xe3) || op == 0xe8 || op == 0xe9 || op == 0xeb ||
		op == 0xc2 || op == 0xc3 || is_far(i) || (op == 0xff && (i->modrm >> 3 & 7) >= 2 && (i->modrm >> 3 & 7) <= 5);
}
