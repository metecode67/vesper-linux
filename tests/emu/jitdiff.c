/*
 * The translator against the interpreter: random programs with branches and
 * loops, run twice in the same wasm instance.  After every fault the "fault
 * handler" below skips the instruction, so both must agree on the state at
 * each fault, too.
 */
#include "insn.h"
#define memcpy __builtin_memcpy
#define memset __builtin_memset
#include "gen.h"

#define EXPORT(n) __attribute__((export_name(#n), used)) n
#define CODE 0x10000000UL
#define NCODE 4
#define DATA 0x20000000UL
#define DSIZE 8192
#define CNT  0x10010000UL	/* loop counters */

extern void js_log(const char *p, u32 n) __attribute__((import_module("env"), import_name("log")));
extern u32 js_jit(const u8 *p, u32 n) __attribute__((import_module("env"), import_name("jit")));
extern void js_unjit(u32 slot) __attribute__((import_module("env"), import_name("unjit")));
extern void js_retire(u32 slot) __attribute__((import_module("env"), import_name("retire")));

void *memcpy_(void *d, const void *s, u32 n) __asm__("memcpy");
void *memcpy_(void *d, const void *s, u32 n) { u8 *a = d; const u8 *b = s; while (n--) *a++ = *b++; return d; }
void *memset_(void *d, int c, u32 n) __asm__("memset");
void *memset_(void *d, int c, u32 n) { u8 *a = d; while (n--) *a++ = c; return d; }

u32 strlen_(const char *s) __asm__("strlen");
u32 strlen_(const char *s) { u32 n = 0; while (s[n]) n++; return n; }
int memcmp_(const void *a, const void *b, u32 n) __asm__("memcmp");
int memcmp_(const void *a, const void *b, u32 n) { const u8 *x = a, *y = b; for (; n--; x++, y++) if (*x != *y) return *x - *y; return 0; }

struct x86_cpu x86;
static u32 cmap[0x10000];
u32 *x86_code_map = cmap;
static u8 cpages[NCODE * 4096] __attribute__((aligned(4096)));
static u8 data[DSIZE] __attribute__((aligned(4096)));
static u8 cnt[4096] __attribute__((aligned(4096)));
static u8 init_data[DSIZE], init_cnt[4096];

static bool calls;		/* programs of gen_calls(): they write into their code */
static u8 code0[NCODE * 4096];

void *x86_walk(struct x86_cpu *c, u64 va, u32 acc)
{
	u64 pg = va & PG_MASK;
	struct x86_tlbe *t;
	u8 *h = 0;

	if (pg >= DATA && pg < DATA + DSIZE)
		h = data + (pg - DATA);
	else if (pg == CNT)
		h = cnt;
	else if (pg >= CODE && pg < CODE + NCODE * 4096 && (!(acc & PF_WRITE) || calls))
		h = cpages + (pg - CODE);
	if (!h) {
		c->cr2 = va;
		c->err = acc;
		c->exc = va + 0x800000000000ULL >> 48 ? EXIT_GP : EXIT_PF;
		return 0;
	}
	if (acc & PF_WRITE && x86_code_map[(u32)h >> 12] && x86_code_write(c, (u32)h >> 12, va & 4095))
		return h + (va & 4095);
	t = acc & PF_INSTR ? &c->tlb_x[(va >> 12) & (TLB_SIZE / 4 - 1)] :
	    acc & PF_WRITE ? &c->tlb_w[(va >> 12) & (TLB_SIZE - 1)] : &c->tlb_r[(va >> 12) & (TLB_SIZE - 1)];
	if (acc & PF_INSTR)
		x86_note_code(c, va);
	x86_tlb_set(c, t, pg, (u32)h);
	return h + (va & 4095);
}

/* size-class allocator */
static u8 heap[48 << 20] __attribute__((aligned(16)));
static u32 brk_;
static void *freel[32];
static u32 live_bytes;
static u32 cls(u32 n) { return n <= 16 ? 4 : 32 - __builtin_clz(n - 1); }
void *x86_alloc(u32 n)
{
	u32 k = cls(n);
	void *p = freel[k];

	live_bytes += 1u << k;
	if (p) {
		freel[k] = *(void **)p;
		return p;
	}
	if (brk_ + (1u << k) > sizeof(heap))
		return 0;
	p = heap + brk_;
	brk_ += 1u << k;
	return p;
}
void x86_free(void *p, u32 n)
{
	u32 k = cls(n);

	live_bytes -= 1u << k;
	memset(p, 0xee, n);
	*(void **)p = freel[k];
	freel[k] = p;
}
bool x86_same_image(u32 a, u32 b) { return (a ^ b) & 1 ? false : true; }
u64 x86_rdtsc(void) { return 0; }
u64 x86_random(void) { return 0; }
static u32 njit, jitbytes;
u32 x86_jit_install(const u8 *code, u32 len) { njit++; jitbytes += len; return js_jit(code, len); }
void x86_jit_uninstall(u32 s) { js_unjit(s); }
void x86_jit_retire(u32 s) { js_retire(s); }

/* output */
static char out[16384];
static u32 on;
static void s_(const char *s) { while (*s && on < sizeof(out)) out[on++] = *s++; }
static void x_(u64 v) { char b[17]; int k = 16; b[16] = 0; do b[--k] = "0123456789abcdef"[v & 15]; while (v >>= 4); s_(b + k); }
static void flush(void) { js_log(out, on); on = 0; }

struct ev {
	u64 rip, r[16], q[32], y[32];
	u32 exc, fl, mxcsr, fpu;
	u64 cr2, st;
	struct fp80 f[8];
};
#define MAXEV 600
static struct ev ev[2][MAXEV];
static u8 mem_after[2][DSIZE], cnt_after[4096];
static u32 nev[2];
static bool gave_up;
static u32 opseen[0x800];

static u8 sysc[2] = { 0x0f, 0x05 };
static u64 good(u32 k) { return DATA + 512 + k * 416 + (k & 3) * 8; }
static struct { u64 r[16]; struct x86_fpu f; u32 fl; u64 start; } st0;

static void run(int w, u32 jit)
{
	u32 n = 0, turns = 0, k;

	/* programs may have jumped into their data; what changes memory from outside has to say so */
	for (k = 0; k < DSIZE / 4096; k++)
		x86_code_flush_page((u32)data / 4096 + k);
	x86_code_flush_page((u32)cnt / 4096);
	if (calls) {
		for (k = 0; k < NCODE; k++)
			x86_code_flush_page((u32)cpages / 4096 + k);
		memcpy(cpages, code0, sizeof(cpages));
	}
	memcpy(data, init_data, DSIZE);
	memcpy(cnt, init_cnt, 4096);
	x86_tlb_clear(&x86);
	x86_jit_enabled = jit;
	memcpy(x86.r, st0.r, sizeof(x86.r));
	x86.fpu = st0.f;
	x86.rip = st0.start | (m32 ? X86_M32 : 0);
	x86.fs_base = DATA + 64;
	x86.gs_base = m32 ? 0xfffff000 : 0x7000;
	x86.tls_used = 0;
	for (k = 0; k < 6; k++)
		x86.sel[k] = m32 || k == SEG_SS ? X86_DS : 0;
	x86_set_eflags(&x86, st0.fl);
	while (n < MAXEV) {
		int e;
		struct x86_insn i;
		struct ev *v = &ev[w][n];
		u32 off;

		x86.budget = 3000;
		e = x86_run(&x86);
		if (e == EXIT_BUDGET) {
			if (++turns > (calls ? jit ? 400 : 40 : 12)) {
				gave_up = true;
				break;
			}
			continue;
		}
		v->exc = e;
		v->rip = x86_rip_va(x86.rip);
		v->fl = x86_get_eflags(&x86);
		v->cr2 = e == EXIT_PF ? x86.cr2 : 0;
		v->mxcsr = x86.fpu.mxcsr;
		/* not compared: whether, and how, the x87 has rounded, and what is in empty registers */
		v->fpu = (x86.fpu.fsw & ~0x220) | x86.fpu.top << 16 | x86.fpu.tags << 24;
		v->st = x86.fpu.fcw;
		if (n % 3 || jit == 0)
			x86_fpu_plain(&x86.fpu);
		{
			struct x86_fpu f = x86.fpu;

			x86_fpu_plain(&f);
			for (k = 0; k < 8; k++)
				if (f.tags >> k & 1)
					v->st = v->st * 31 + f.st[k].m * 7 + f.st[k].se;
			memcpy(v->f, f.st, sizeof(v->f));
		}
		memcpy(v->r, x86.r, sizeof(v->r));
		memcpy(v->q, x86.fpu.xmm, sizeof(v->q));
		memcpy(v->y, x86.fpu.ymmh, sizeof(v->y));
		n++;
		if (v->rip < CODE || v->rip >= CODE + NCODE * 4096 || x86_is32(x86.rip) != m32)
			break;
		off = v->rip - CODE;
		if (off + 16 > NCODE * 4096 || cpages[off] == 0xf4)
			break;		/* hlt: the end */
		if (e == EXIT_INT80) {
			e = v->exc = EXIT_SYSCALL;
			x86.rip += 2;
		} else if (e != EXIT_SYSCALL) {
			int l = x86_decode(cpages + off, 15, &i, m32);

			x86.rip += l > 0 ? l : 1;
		}
		if ((n & 3) == 0 || e != EXIT_SYSCALL)
			for (k = 0; k < 16; k++)
				if ((k + n) % 3 || k == RSP)
					x86.r[k] = good(k);
		x86.r[RCX] = n * 7;
		x86_set_eflags(&x86, n * 0x45 & FL_ARITH);
		if (x86.fpu.mxcsr & 0xe040 && n % 5 == 0)
			x86.fpu.mxcsr = 0x1f80;
	}
	nev[w] = n;
	memcpy(mem_after[w], data, DSIZE);
}

static u8 prog[4096];
static u32 plen;
static u16 insn_at[4096];
static u32 blocks[64], nblocks;

static void put(const u8 *p, u32 n) { memcpy(prog + plen, p, n); plen += n; }

static void gen_prog(u32 what)
{
	u32 b, k, j;
	struct { u32 pos, target; } fix[128];
	u32 nfix = 0, ncnt = 0;

	plen = 0;
	nblocks = 2 + rn(14);
	for (b = 0; b < nblocks; b++) {
		u32 n = 1 + rn(12);

		blocks[b] = plen;
		for (k = 0; k < n; k++) {
			u8 c[32];
			struct x86_insn i;
			int l;
			u32 g = what == 1 ? 0 : what == 2 ? 1 : what == 3 ? (rn(3) ? 2 : 0) : what == 4 ? (rn(8) ? 3 : rn(2)) : rn(8) < 5 ? 0 : rn(12) ? rn(4) ? 1 : 3 : 2;

			if (g == 0)
				gen_int(c);
			else if (g == 1)
				gen_sse(c);
			else if (g == 3)
				gen_avx(c);
			else
				gen_x87(c);
			l = x86_decode(c, 15, &i, m32);
			if (l <= 0 || skip(&i) || is_branch(&i) || i.op == M1(0x05) || i.op == 0xc8)
				continue;
			if (i.op >= 0xa4 && i.op <= 0xaf && i.op != 0xa8 && i.op != 0xa9 && i.pfx & 6 && rn(4))
				continue;
			if (!i.mod3 && (i.op < 0x400 || i.op >= V1(0)) && rn(8)) {
				/* mostly sane addresses: base + small displacement */
				if (i.pfx & P_A32 || i.base == BASE_NONE || i.base == BASE_RIP || i.index >= 0) {
					if (rn(6))
						continue;
				}
				if ((c[l - 1] ^ c[l - 2]) & 1 && i.disp > 4000)
					continue;
			}
			opseen[i.op]++;
			put(c, l);
		}
		/* how the block ends */
		switch (rn(9)) {
		case 0 ... 3: {		/* jcc somewhere */
			u8 c[6] = { 0x0f, 0x80 + rn(16) };
			u32 t = rn(nblocks);

			if (t <= b) {	/* backwards: with a counter; dec dword [abs]; jg */
				u8 d[8] = { 0xff, 0x0c, 0x25 };
				u32 a = CNT + 4 * ncnt++;

				memcpy(d + 3, &a, 4);
				if (rn(2)) {	/* counter first, then a random condition as well */
					put(d, 7);
					c[1] = 0x8f;
				} else {
					u8 s[2] = { 0x70 + rn(16), 0 };
					u32 at = plen;

					put(s, 2);
					put(d, 7);
					prog[at + 1] = 7 + 6;
					c[1] = 0x8f;
				}
			}
			fix[nfix].pos = plen + 2;
			fix[nfix++].target = t;
			put(c, 6);
			break;
		}
		case 4: {
			u8 c[5] = { 0xe9 };
			u32 t = b + 1 + rn(nblocks - b);

			fix[nfix].pos = plen + 1;
			fix[nfix++].target = t;
			put(c, 5);
			break;
		}
		case 5: {
			u8 c[5] = { 0xe8 };
			u32 t = b + 1 + rn(nblocks - b);

			fix[nfix].pos = plen + 1;
			fix[nfix++].target = t;
			put(c, 5);
			break;
		}
		case 6: {
			put(sysc, 2);
			break;
		}
		case 7:
			if (rn(3) == 0) {
				u8 c = 0xc3;

				put(&c, 1);
			}
			break;
		}
		if (plen > 3000) {
			nblocks = b + 1;
			break;
		}
	}
	/* outer loop: dec dword [abs]; jg start; syscall; hlt */
	{
		u8 d[8] = { 0xff, 0x0c, 0x25 }, e[6] = { 0x0f, 0x8f }, f[3] = { sysc[0], sysc[1], 0xf4 };
		u32 a = CNT + 4 * ncnt++;
		s32 rel;

		blocks[nblocks] = plen;
		memcpy(d + 3, &a, 4);
		put(d, 7);
		put(e, 6);
		rel = -(s32)plen;
		memcpy(prog + plen - 4, &rel, 4);
		put(f, 3);
	}
	for (k = 0; k < nfix; k++) {
		u32 t = fix[k].target > nblocks ? nblocks : fix[k].target;
		s32 rel = (s32)blocks[t] - (s32)(fix[k].pos + 4);

		memcpy(prog + fix[k].pos, &rel, 4);
	}
	for (j = 0; j < 1024; j++) {
		u32 v = rn(8) ? 1 + rn(12) : 100;

		memcpy(init_cnt + 4 * j, &v, 4);
	}
}

/* an instruction without rsp and without faults; many leave some of the flags as they are */
static void gen_safe(void)
{
	static const u8 two[] = { 0x01, 0x03, 0x09, 0x0b, 0x11, 0x13, 0x19, 0x1b, 0x21, 0x23, 0x29, 0x2b, 0x31, 0x33, 0x39, 0x3b, 0x85, 0x87, 0x89 };
	static const u8 regs[] = { 0, 1, 2, 3, 5, 6, 7 }, shifts[] = { 0, 1, 2, 3, 4, 5, 7 };
	u8 c[12];
	u32 n = 0, r = regs[rn(7)], m = 0xc0 | regs[rn(7)];

	if (!m32 && rn(2))
		c[n++] = 0x48;
	switch (rn(10)) {
	case 0: case 1:
		c[n++] = two[rn(sizeof(two))]; c[n++] = m | r << 3;
		break;
	case 2: case 3:			/* inc, dec */
		c[n++] = 0xff; c[n++] = m | rn(2) << 3;
		break;
	case 4:
		c[n++] = rn(2) ? 0xc1 : 0xd3; c[n++] = m | shifts[rn(7)] << 3;
		if (c[n - 2] == 0xc1)
			c[n++] = rn(66);
		break;
	case 5:
		c[n++] = 0x0f; c[n++] = 0x90 + rn(16); c[n++] = m & ~4;
		break;
	case 6:
		c[n++] = 0x0f; c[n++] = 0x40 + rn(16); c[n++] = m | r << 3;
		break;
	case 7:
		c[n++] = 0x83; c[n++] = m | rn(8) << 3; c[n++] = rnd();
		break;
	case 8:
		c[n++] = 0x0f; c[n++] = rn(2) ? 0xaf : 0xa3; c[n++] = m | r << 3;
		break;
	default: {
		static const u8 op[] = { 0x01, 0x03, 0x13, 0x29, 0x39, 0x89, 0x8b, 0xff };
		u32 a = DATA + (rn(DSIZE - 1024) & ~7);

		c[n++] = op[rn(8)];
		c[n] = 0x04 | (c[n - 1] == 0xff ? rn(2) : r) << 3; n++;
		c[n++] = 0x25;
		memcpy(c + n, &a, 4);
		n += 4;
	}
	}
	put(c, n);
}

/*
 * Functions that call others behind them and return, with translations so small that they call each other.
 * Some write into the code of the others, while these wait for them to return or not.
 */
static void gen_calls(u32 start)
{
	u32 nf = 2 + rn(6), f, k, nfix = 0, npatch = 0, ncnt = 0, top;
	struct { u32 pos, target; bool abs; } fix[256];
	u32 at[9], patch[64], uses[64], nuses = 0;

	plen = 0;
#define B(...) do { u8 c_[] = { __VA_ARGS__ }; put(c_, sizeof(c_)); } while (0)
#define W(v) do { u32 v_ = v; put((u8 *)&v_, 4); } while (0)
#define TO(f, a) do { fix[nfix].pos = plen; fix[nfix].target = f; fix[nfix++].abs = a; W(0); } while (0)
	B(0xbc); W(DATA + DSIZE - 64);		/* the first function: the main loop */
	for (f = 0; f < nf; f++) {
		u32 n = 2 + rn(7);

		at[f] = plen;
		top = plen;
		for (k = 0; k < n && plen < 3300; k++) {
			u32 to = f + 1 + rn(nf - f), more = f + 1 < nf && to < nf;

			switch (rn(9)) {
			case 0: case 1:
				if (more)
					{ B(0xe8); TO(to, false); }
				break;
			case 2:
				if (more)
					{ B(0xb8); TO(to, true); B(0xff, 0xd0); }
				break;
			case 3:
				if (more)
					{ B(0x70 + rn(16), 5, 0xe8); TO(to, false); }
				break;
			case 4:			/* a constant that may be changed */
				B(0xb9 + rn(3)); patch[npatch++ & 63] = plen; W(rnd());
				break;
			case 5:
				if (nuses < 64 && rn(3) == 0) {
					B(0xc6, 0x04, 0x25); uses[nuses++] = plen; W(0); B(rnd());
				}
				break;
			}
			gen_safe();
			if (rn(2))
				gen_safe();
		}
		if (!f || !rn(4)) {		/* a loop */
			B(0xff, 0x0c, 0x25); W(CNT + 4 * ncnt++);
			B(0x0f, 0x8f); W(top - (plen + 4));
		}
		if (!f) {
			put(sysc, 2);
			B(0xf4);
		} else if (f + 1 < nf && !rn(5)) {	/* others return for this one */
			if (rn(2))
				{ B(0xe9); TO(f + 1 + rn(nf - f - 1), false); }
			else
				{ B(0x68); TO(f + 1 + rn(nf - f - 1), true); B(0xc3); }
		} else {
			B(0xc3);
		}
		if (plen < 2400 && rn(2))
			for (k = rn(600); k--;)
				B(0xcc);
		if (plen > 3300)
			nf = f + 1;
	}
	for (k = 0; k < nfix; k++) {
		u32 t = at[fix[k].target < nf ? fix[k].target : nf - 1], v = fix[k].abs ? CODE + start + t : t - (fix[k].pos + 4);

		memcpy(prog + fix[k].pos, &v, 4);
	}
	for (k = 0; k < nuses; k++) {
		u32 v = npatch ? CODE + start + patch[rn(npatch < 64 ? npatch : 64)] + rn(4) : DATA;

		memcpy(prog + uses[k], &v, 4);
	}
	for (k = 0; k < 1024; k++) {
		u32 v = k ? 1 + rn(4) : 30 + rn(60);

		memcpy(init_cnt + 4 * k, &v, 4);
	}
#undef B
#undef W
#undef TO
}

static void dump(u32 off, u32 n)
{
	u32 k;

	for (k = 0; k < n && off + k < sizeof(cpages); k++) {
		if (cpages[off + k] < 16)
			s_("0");
		x_(cpages[off + k]);
		s_(" ");
	}
}

/* Are two registers both NaNs per element? their payloads may differ in packed operations. */
static bool same_x(const u64 *a, const u64 *b)
{
	u32 k;

	if (a[0] == b[0] && a[1] == b[1])
		return true;
	for (k = 0; k < 4; k++) {
		u32 x, y, xh, yh;

		memcpy(&x, (u8 *)a + 4 * k, 4);
		memcpy(&y, (u8 *)b + 4 * k, 4);
		memcpy(&xh, (u8 *)a + 4 * (k | 1), 4);
		memcpy(&yh, (u8 *)b + 4 * (k | 1), 4);
		if (x == y || ((x & 0x7fc00000) == 0x7fc00000 && (y & 0x7fc00000) == 0x7fc00000) || ((xh & 0x7ff80000) == 0x7ff80000 && (yh & 0x7ff80000) == 0x7ff80000))
			continue;
		return false;
	}
	return true;
}

static bool compare(u32 t, u32 start)
{
	u32 n, k;

	for (n = 0; n < nev[0] && n < nev[1]; n++) {
		struct ev *a = &ev[0][n], *b = &ev[1][n];

		on = 0;
		if (a->rip != b->rip || a->exc != b->exc) {
			s_("rip "); x_(b->rip); s_(" exc "); x_(b->exc); s_(", interp "); x_(a->rip); s_(" exc "); x_(a->exc);
		} else if (a->cr2 != b->cr2) {
			s_("cr2 "); x_(b->cr2); s_(", interp "); x_(a->cr2);
		} else if (a->exc == EXIT_SYSCALL && a->fl != b->fl) {
			s_("flags "); x_(b->fl); s_(", interp "); x_(a->fl);
		} else if ((a->mxcsr ^ b->mxcsr) & ~0x3f || a->fpu != b->fpu || a->st != b->st) {
			s_("fpu "); x_(b->mxcsr); s_("/"); x_(b->fpu); s_(", interp "); x_(a->mxcsr); s_("/"); x_(a->fpu);
			for (k = 0; k < 8; k++)
				if (a->fpu >> 24 + k & 1 && (a->f[k].m != b->f[k].m || a->f[k].se != b->f[k].se)) {
					s_(" st"); x_(k); s_(" "); x_(b->f[k].se); s_(":"); x_(b->f[k].m); s_(", interp "); x_(a->f[k].se); s_(":"); x_(a->f[k].m);
				}
		} else {
			for (k = 0; k < 16 && !on; k++)
				if (a->r[k] != b->r[k]) {
					s_("r"); x_(k); s_(" = "); x_(b->r[k]); s_(", interp "); x_(a->r[k]);
				}
			for (k = 0; k < 16 && !on; k++)
				if (!same_x(a->q + 2 * k, b->q + 2 * k)) {
					s_("xmm"); x_(k); s_(" = "); x_(b->q[2 * k + 1]); s_(":"); x_(b->q[2 * k]); s_(", interp "); x_(a->q[2 * k + 1]); s_(":"); x_(a->q[2 * k]);
				}
			for (k = 0; k < 16 && !on; k++)
				if (!same_x(a->y + 2 * k, b->y + 2 * k)) {
					s_("upper ymm"); x_(k); s_(" = "); x_(b->y[2 * k + 1]); s_(":"); x_(b->y[2 * k]); s_(", interp "); x_(a->y[2 * k + 1]); s_(":"); x_(a->y[2 * k]);
				}
		}
		if (on) {
			u64 from = n ? ev[0][n - 1].rip : CODE + start;

			s_("\n   program "); x_(t); s_(", event "); x_(n); s_(" at "); x_(a->rip - CODE); s_(" (exc "); x_(a->exc); s_(" fl "); x_(n ? ev[0][n - 1].fl : st0.fl); s_("), previous at "); x_(from - CODE);
			flush();
			return false;
		}
	}
	if (nev[0] != nev[1]) {
		s_("number of events "); x_(nev[1]); s_(", interp "); x_(nev[0]);
	} else {
		bool nan = false;

		for (k = 0; k < DSIZE && !on; k += 8) {
			u64 x, y;

			memcpy(&x, mem_after[0] + k, 8);
			memcpy(&y, mem_after[1] + k, 8);
			if (x != y && !((x ^ y) << 1 == 0) && ((x ^ y) & ~0x8007ffff8007ffffULL)) {
				s_("mem +"); x_(k); s_(" "); x_(y); s_(", interp "); x_(x);
			} else if (x != y) {
				nan = true;
			}
		}
		(void)nan;
	}
	if (on) {
		s_("\n   program "); x_(t);
		flush();
		return false;
	}
	return true;
}

static bool same_x87(const struct x86_fpu *a, const struct x86_fpu *b)
{
	static struct x86_fpu f, g;
	u32 k;

	f = *a;
	g = *b;
	x86_fpu_plain(&f);
	x86_fpu_plain(&g);
	if ((f.fsw ^ g.fsw) & ~0x220 || f.top != g.top || f.tags != g.tags || f.fcw != g.fcw)
		return false;
	for (k = 0; k < 8; k++)
		if (f.tags >> k & 1 && (f.st[k].m != g.st[k].m || f.st[k].se != g.st[k].se))
			return false;
	return true;
}

/* With a single program: check every call of translated code by itself. */
static bool checking;
void x86_check_fn(u32 fn, u32 entry)
{
	static struct x86_cpu pre, post;
	static u8 dpre[DSIZE], dpost[DSIZE], cpre[4096], cpost[4096];
	static u64 trace[4000];
	u32 n, k;
	bool last = false;

	if (!checking) {
		((void (*)(u32, u32))fn)(entry, fn);
		return;
	}
	pre = x86;
	memcpy(dpre, data, DSIZE);
	memcpy(cpre, cnt, 4096);
	((void (*)(u32, u32))fn)(entry, fn);
	post = x86;
	memcpy(dpost, data, DSIZE);
	memcpy(cpost, cnt, 4096);
	x86 = pre;
	memcpy(data, dpre, DSIZE);
	memcpy(cnt, cpre, 4096);
	x86.step = 1;
	for (n = 0; n < 4000; n++) {
		u32 r;

		trace[n] = x86.rip;
		if (x86.rip == post.rip && !memcmp_(x86.r, post.r, 128) && (post.exc || x86_get_arith_flags(&x86) == x86_get_arith_flags(&post)) &&
		    !memcmp_(data, dpost, DSIZE) && !memcmp_(cnt, cpost, 4096)) {
			for (k = 0; k < 16; k++)
				if (!same_x(x86.fpu.xmm[k].q, post.fpu.xmm[k].q) || !same_x(x86.fpu.ymmh[k], post.fpu.ymmh[k]))
					break;
			if (k == 16 && same_x87(&x86.fpu, &post.fpu))
				goto same;
		}
		if (last)
			break;
		r = x86_run(&x86);
		last = r != EXIT_DB;
	}
	on = 0;
	s_("regs"); for (k = 0; k < 16; k++) { s_(" "); x_(pre.r[k]); } s_(" fl "); x_(x86_get_arith_flags(&pre)); s_(" cc "); x_(pre.cc_op); s_(" "); x_(pre.cc_dst); s_(" "); x_(pre.cc_src); s_(" -> "); x_(post.cc_op); s_(" "); x_(post.cc_dst); s_(" "); x_(post.cc_src); s_("\n");
	s_("translated code: entry "); x_(pre.rip - CODE); s_(" exit "); x_(post.rip - CODE); s_(" exc "); x_(post.exc); s_(" fl "); x_(x86_get_arith_flags(&post)); s_("; path");
	x86.step = 0;
	x86 = pre;
	x86.step = 1;
	memcpy(data, dpre, DSIZE);
	memcpy(cnt, cpre, 4096);
	for (k = 0; k <= n && k < 60; k++) {
		u32 j;

		s_(" "); x_(x86.rip - CODE);
		if (x86.rip == post.rip) {
			s_("[");
			for (j = 0; j < 16; j++)
				if (x86.r[j] != post.r[j]) {
					s_(" r"); x_(j); s_(" "); x_(x86.r[j]); s_(" not "); x_(post.r[j]);
				}
			for (j = 0; j < 16; j++)
				if (!same_x(x86.fpu.xmm[j].q, post.fpu.xmm[j].q)) {
					s_(" x"); x_(j); s_(" "); x_(x86.fpu.xmm[j].q[1]); s_(":"); x_(x86.fpu.xmm[j].q[0]); s_(" not "); x_(post.fpu.xmm[j].q[1]); s_(":"); x_(post.fpu.xmm[j].q[0]);
				}
			for (j = 0; j < 16; j++)
				if (!same_x(x86.fpu.ymmh[j], post.fpu.ymmh[j])) {
					s_(" y"); x_(j); s_(" "); x_(x86.fpu.ymmh[j][1]); s_(":"); x_(x86.fpu.ymmh[j][0]); s_(" not "); x_(post.fpu.ymmh[j][1]); s_(":"); x_(post.fpu.ymmh[j][0]);
				}
			if (!same_x87(&x86.fpu, &post.fpu))
				s_(" x87");
			s_(" fl "); x_(x86_get_arith_flags(&x86)); s_("]");
		}
		x86_run(&x86);
	}
	flush();
	checking = false;
same:
	x86 = post;
	x86.step = 0;
	x86_tlb_clear(&x86);
	memcpy(data, dpost, DSIZE);
	memcpy(cnt, cpost, 4096);
}

u32 EXPORT(test)(u32 seed, u32 count, u32 what, u32 only);
/* floats or doubles that are denormal, or soon will be */
static void small(void *v)
{
	u32 k;

	if (rn(2)) {
		for (k = 0; k < 4; k++)
			((u32 *)v)[k] = rnd() & 0x807fffff | (rn(3) ? rn(3) ? 62 + rn(4) : rn(3) : 127) << 23;
		return;
	}
	for (k = 0; k < 2; k++)
		((u64 *)v)[k] = rnd() & 0x800fffffffffffffULL | (u64)(rn(3) ? rn(3) ? 510 + rn(4) : rn(3) : 1023) << 52;
}

u32 EXPORT(test)(u32 seed, u32 count, u32 what, u32 only)
{
	u32 t, k, bad = 0, quit = 0, events = 0;
	static bool inited;
	extern unsigned int x86_jit_insns;
	u32 insns = x86_jit_insns;

	calls = what >= 100;
	m32 = calls ? what & 1 : what >= 5;	/* the same five kinds once more */
	what = calls ? 0 : what % 5;
	sysc[0] = m32 ? 0xcd : 0x0f;	/* int 0x80, syscall */
	sysc[1] = m32 ? 0x80 : 0x05;
	seg_ok = true;
	if (!inited) {
		x86_init();
		inited = true;
	}
	for (t = only != ~0u ? only : 0; t < count; t++) {
		u32 start;

		if (only != ~0u && t > only)
			break;
		rs[0] = (seed * 1000003ULL + t) * 0x9e3779b97f4a7c15ULL + 1;
		rs[1] = t ^ 0xdeadbeefcafef00dULL;
		for (k = 0; k < 20; k++)
			rnd();
		for (k = 0; k < DSIZE; k += 8) {
			u64 v = k & 64 ? rf64() : rn(4) ? rval() : DATA + rn(DSIZE - 64);

			memcpy(init_data + k, &v, 8);
		}
		if (!calls)
			gen_prog(what);
		for (k = 0; k < NCODE; k++)
			x86_code_flush_page((u32)cpages / 4096 + k);
		memset(cpages, 0xcc, sizeof(cpages));
		start = 4096 - rn(rn(2) ? 64 : 3000);
		if (calls) {
			gen_calls(start);
			x86_jit_insns = 6 + rn(rn(2) ? 20 : 120);
		}
		memcpy(cpages + start, prog, plen);
		memcpy(code0, cpages, sizeof(cpages));
		st0.start = CODE + start;
		for (k = 0; k < 16; k++)
			st0.r[k] = rn(3) || k == RSP ? good(k) : m32 && k < 8 ? (u32)rval() : rval();
		st0.fl = rnd() & FL_ARITH;
		x86_fpu_init_state(&st0.f);
		for (k = 0; k < 16; k++)
			rvec(st0.f.xmm[k].b);
		if (what == 4 ? rn(3) : !rn(4))
			for (k = 0, st0.f.upper = 1; k < 16; k++)
				rvec((u8 *)st0.f.ymmh[k]);
		if (!rn(8))
			st0.f.mxcsr = 0x1f80 | rn(4) << 13 | rn(2) << 15 | rn(2) << 6;
		else if (!rn(6))		/* flush to zero */
			st0.f.mxcsr = rn(4) ? 0x9fc0 : 0x9f80;
		if (st0.f.mxcsr & 0x8040) {
			for (k = 0; k < 16; k++)
				if (rn(3))
					small(st0.f.xmm[k].q);
			for (k = 0; k < DSIZE; k += 16)
				if (rn(2))
					small(init_data + k);
		}
		st0.f.top = rn(8);
		st0.f.tags = rn(4) ? ((1 << rn(7)) - 1) * 0x101 >> (8 - st0.f.top) : rnd();	/* in order, or not */
		if (rn(3))
			st0.f.fcw = (const u16[]){ 0x27f, 0x07f, 0x37f, 0x127f, 0x1332, 0x27f, 0x07f, 0x37f, 0x60 }[rn(9)] | (rn(4) ? 0 : rn(4) << 10);
		for (k = 0; k < 8; k++)
			st0.f.st[k] = rf80();
		gave_up = false;
		run(0, 0);
		if (gave_up) {
			quit++;
			continue;
		}
		checking = only != ~0u;
		run(1, 1);
		checking = false;
		if (gave_up) {
			s_("only the translated program does not finish\n   program "); x_(t); flush();
			bad++;
			continue;
		}
		events += nev[0];
		if (!compare(t, start)) {
			if (++bad < 6 || only != ~0u) {
				if (only != ~0u) {
					s_("start "); x_(start); flush();
					dump(start, plen);
					flush();
				}
			}
			if (bad > 12)
				break;
		}
	}
	x86_jit_insns = insns;
	s_("ran "); x_(t); s_(" programs (hex), gave up on "); x_(quit); s_(", events "); x_(events); s_(", modules "); x_(njit); s_(", bytes "); x_(jitbytes); s_(", differ "); x_(bad); s_(", live "); x_(live_bytes);
	flush();
	return bad;
}
