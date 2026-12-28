/*
 * What translated code calls to calculate with the x87 (x86_jh_xa() in fpu.c: short ways for the usual numbers), against the
 * real one: all operations and precisions, with operands close to each other and results that lie almost between two numbers.
 */
double x86_jh_xa(u32 what, double x, double y, u32 region);

static struct fp80 some80(struct fp80 of)
{
	struct fp80 r = { rnd(), 0x3fff - 70 + rn(140) };

	switch (rn(12)) {
	case 0: r.m = 0; break;
	case 1: r.m = -1; break;
	case 2: r.m = rn(4); break;
	case 3: r.m = -rn(8); break;
	case 4: r.m &= -1ULL << rn(64); break;
	case 5: r.m |= -1ULL >> rn(64); break;
	case 6: r.m = 1ULL << rn(64); break;
	case 7: r.m &= ~0x7ffULL; break;
	case 8: return rf80();
	}
	r.m |= 1ULL << 63;
	if (rn(4))
		r.se = (of.se + rn(150) - 75) & 0x7fff;
	r.se |= rn(2) << 15;
	return r;
}
static bool x87_helpers(u64 n)
{
	static const u8 ops[] = { 0, 1, 2, 3, 4, 6 };
	u64 t, bad = 0;

	for (t = 0; t < n; t++) {
		struct fp80 a = some80((struct fp80){ 0, 0x3fff }), b = some80(a), r = { 0 };
		u32 op = ops[rn(6)], sw, was;
		u16 cw = 0x7f | (const u16[]){ 3, 3, 2, 0 }[rn(4)] << 8 | (rn(4) ? 0 : rn(4) << 10), rsw;
		double d[2];
		int k;

		x86.fpu.fcw = cw;
		x86.fpu.fsw = x86.exc = 0;
		for (k = 0; k < 2; k++) {	/* a double, if it is one */
			struct fp80 v = k ? b : a, back;
			long double l;

			memcpy(&l, &v, 10);
			d[k] = l;
			l = d[k];
			memset(&back, 0, sizeof(back));
			memcpy(&back, &l, 10);
			if (back.m != v.m || back.se != v.se)
				d[k] = __builtin_nan("");
			x86.xext[k] = v;
		}
		d[0] = x86_jh_xa(op | 0 << 4 | 1 << 8 | 2 << 12 | (cw >> 8 & 3) << 16, d[0], d[1], 0);
		if (d[0] == d[0]) {
			long double l = d[0];

			memset(&x86.xext[2], 0, sizeof(r));
			memcpy(&x86.xext[2], &l, 10);
		}
		__asm__ volatile("fninit; fldcw %0" : : "m"(cw));
#define OP(s) __asm__ volatile("fldt %2; fldt %3; fnclex; " s "; fnstsw %1; fstpt %0; fninit" : "=m"(r), "=m"(rsw) : "m"(b), "m"(a) : "st", "st(1)", "memory")
		switch (op) {
		case 0: OP("fadd %%st(1), %%st"); break;
		case 1: OP("fmul %%st(1), %%st"); break;
		case 2: OP("fsqrt"); break;
		case 3: OP("frndint"); break;
		case 4: OP("fsub %%st(1), %%st"); break;
		case 6: OP("fdiv %%st(1), %%st"); break;
		}
		sw = rsw & 0x1d;		/* denormal operands are not reported */
		was = x86.fpu.fsw & 0x1d;
		if (r.m != x86.xext[2].m || r.se != x86.xext[2].se || sw != was)
			if (bad++ < 5)
				printf("x87 helper %u, control %x: %04x:%016llx, %04x:%016llx: real %04x:%016llx flags %x, emulated %04x:%016llx flags %x\n", op, cw, a.se,
				       (long long)a.m, b.se, (long long)b.m, r.se, (long long)r.m, sw, x86.xext[2].se, (long long)x86.xext[2].m, was);
	}
	if (bad)
		printf("x87 helpers: %llu of %llu differ\n", (long long)bad, (long long)n);
	return !bad;
}
