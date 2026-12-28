// Differential test: random instructions on the real CPU and in the emulator.
// Usage: diff [seed] [count] [filter: int|sse|x87|all, avx; or 32int|32sse|... for 32-bit code]
#define _GNU_SOURCE
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <ucontext.h>
#include <unistd.h>
#include "insn.h"

#define CODE 0x10000000UL
#define DATA 0x20000000UL
#define DSIZE 8192

struct x86_cpu x86;
u32 *x86_code_map;
static u8 *shadow;		/* the emulator's data pages */
static u8 *ecode;

void *x86_walk(struct x86_cpu *c, u64 va, u32 acc)
{
	u64 pg = va & PG_MASK;
	struct x86_tlbe *t;
	u8 *h = 0;

	if (pg >= DATA && pg < DATA + DSIZE)
		h = shadow + (pg - DATA);
	else if (pg == CODE && !(acc & PF_WRITE))
		h = ecode;
	if (!h) {
		c->cr2 = va;
		c->err = acc;
		c->exc = va + 0x800000000000ULL >> 48 ? EXIT_GP : EXIT_PF;
		return 0;
	}
	t = acc & PF_INSTR ? &c->tlb_x[(va >> 12) & (TLB_SIZE / 4 - 1)] :
	    acc & PF_WRITE ? &c->tlb_w[(va >> 12) & (TLB_SIZE - 1)] : &c->tlb_r[(va >> 12) & (TLB_SIZE - 1)];
	x86_tlb_set(c, t, pg, (u64)h);
	return h + (va & 4095);
}
void *x86_alloc(u32 size)		/* addresses of 32 bits, never given back */
{
	static u8 *p, *end;

	size = (size + 15) & ~15;
	if (p + size > end) {
		p = mmap(NULL, 1 << 16, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_32BIT, -1, 0);
		end = p + (1 << 16);
	}
	p += size;
	return p - size;
}
void x86_free(void *p, u32 size) {}
u64 x86_rdtsc(void) { return 0; }
u64 x86_random(void) { return 0; }
void x86_jit_compile(struct x86_cpu *c, struct x86_codepage *cp, struct x86_tb *tb, u64 rip) {}
bool x86_jit_check(struct x86_cpu *c, struct x86_tb *tb, u64 rip) { return true; }
void x86_jit_drop(struct x86_codepage *cp) {}
void x86_jit_uninstall(u32 slot) {}
void x86_jit_drop_range(struct x86_codepage *cp, const u32 *map) {}
void x86_jit_map(struct x86_codepage *cp) {}
void x86_jit_retire(u32 slot) {}
void x86_jit_reopt(struct x86_cpu *c) { }

void x86_test_fast(struct x86_cpu *c, const struct x86_insn *i);
#include "gen.h"

/* ------------------------------------------------------------ real CPU */
static struct { u64 r[16], rip, fl, cs, err, trap; struct _libc_fpstate fp; int sig; u64 addr; u64 hi[16][2]; } in, out;
static ucontext_t host;
static struct _libc_fpstate host_fp;
static volatile int phase;
static bool avx;			/* has this processor AVX? */
static const int gmap[16] = { REG_RAX, REG_RCX, REG_RDX, REG_RBX, REG_RSP, REG_RBP, REG_RSI, REG_RDI,
	REG_R8, REG_R9, REG_R10, REG_R11, REG_R12, REG_R13, REG_R14, REG_R15 };
extern char enter_insn[], after_insn[];

static void handler(int sig, siginfo_t *si, void *uc)
{
	ucontext_t *u = uc;
	greg_t *g = u->uc_mcontext.gregs;
	struct _libc_fpstate *fp = u->uc_mcontext.fpregs;
	int k;

	/* popf may have switched alignment checks on, and memcpy() here does not always stay aligned */
	asm volatile("sub $128, %%rsp; pushfq; andq $~0x40000, (%%rsp); popfq; add $128, %%rsp" ::: "cc", "memory");
	if (!phase) {
		if (g[REG_RIP] != (greg_t)enter_insn) {
			signal(sig, SIG_DFL);
			return;
		}
		memcpy(&host.uc_mcontext.gregs, g, sizeof(u->uc_mcontext.gregs));
		memcpy(&host_fp, fp, 416);
		for (k = 0; k < 16; k++)
			g[gmap[k]] = in.r[k];
		g[REG_RIP] = in.rip;
		if (m32)
			((u16 *)&g[REG_CSGSFS])[0] = X86_CS32;
		g[REG_EFL] = in.fl;
		memcpy(fp, &in.fp, 416);
		if (avx) {			/* the XSAVE area: header, upper halves */
			*(u64 *)((u8 *)fp + 512) |= 7;
			memcpy((u8 *)fp + 576, in.hi, 256);
		}
		phase = 1;
		return;
	}
	for (k = 0; k < 16; k++)
		out.r[k] = g[gmap[k]];
	out.rip = g[REG_RIP];
	out.cs = ((u16 *)&g[REG_CSGSFS])[0];
	out.fl = g[REG_EFL];
	memcpy(&out.fp, fp, 416);
	if (avx) {
		if (*(u64 *)((u8 *)fp + 512) & 4)
			memcpy(out.hi, (u8 *)fp + 576, 256);
		else
			memset(out.hi, 0, 256);
	}
	out.sig = sig;
	out.addr = (u64)si->si_addr;
	out.err = g[REG_ERR]; out.trap = g[REG_TRAPNO];
	memcpy(g, &host.uc_mcontext.gregs, sizeof(u->uc_mcontext.gregs));
	g[REG_RIP] = (greg_t)after_insn;
	memcpy(fp, &host_fp, 416);
	phase = 0;
}
static noinline void run_real(void)
{
	asm volatile("sub $128, %%rsp; pushfq; andq $~0x4000, (%%rsp); popfq; add $128, %%rsp" ::: "cc", "memory");	/* NT outlives sigreturn */
	if (m32)		/* 64-bit code does not care, and has zeros in there */
		asm volatile("mov %0, %%ds; mov %0, %%es" :: "r"(X86_DS));
	asm volatile(".globl enter_insn, after_insn\nenter_insn: ud2\nafter_insn:\n" ::: "memory", "cc");
}

/* Is there anything at this address in the tester itself?  Its memory lies somewhere else in each run. */
static bool mapped(u64 va)
{
	unsigned char v;

	return !mincore((void *)(va & PG_MASK), 4096, &v);
}

static u8 code[32];
static int codelen;
static struct x86_insn ins;

static bool uses_stack(const struct x86_insn *i)
{
	u32 op = i->op;

	return (op >= 0x50 && op < 0x60) || op == 0x68 || op == 0x6a || is_far(i) || op >= 0x400 || op == 0x8f || op == 0x9c || op == 0x9d || op == 0xc2 || op == 0xc3 ||
		op == 0xc8 || op == 0xe8 || op == 0xff;
}

/* AMD has movntss and movntsd (SSE4A), and its movsxd reads four bytes also where two are wanted; we do as Intel */
static bool amd_own(const struct x86_insn *i)
{
	static int amd = -1;

	if (amd < 0)
		amd = __builtin_cpu_is("amd");
	return amd && ((i->op == M1(0x2b) && i->pfx & (P_F3 | P_F2)) || (!m32 && i->op == 0x63 && i->pfx & P_66));
}

static bool near80(const u8 *a, const u8 *b, u64 tol)
{
	u64 x, y;
	u16 ex, ey;

	memcpy(&x, a, 8); memcpy(&y, b, 8); memcpy(&ex, a + 8, 2); memcpy(&ey, b + 8, 2);
	if (ex != ey) {
		if ((u16)(ex - ey + 1) > 2)
			return false;
		return (x >> 62 == 2 || y >> 62 == 2) && (x > ~tol || y > ~tol);
	}
	return x - y + tol <= 2 * tol;
}

/* AMD takes vpermq and vpermpd without the W bit as well, and a 128-bit gather that faults leaves the upper half of its mask alone */
static bool amd_avx(const u8 *p, const struct x86_insn *i, bool fault)
{
	if (!__builtin_cpu_is("amd"))
		return false;
	if (i)
		return fault && is_gather(i);
	while (*p == 0x67 || *p == 0x64 || *p == 0x65 || *p == 0x2e || *p == 0x36 || *p == 0x3e || *p == 0x26)
		p++;
	return p[0] == 0xc4 && (p[1] & 31) == 3 && !(p[2] & 0x80) && p[3] < 2;
}

/* rsqrtps and rcpps are approximations */
static bool close_enough(const float *a, const float *b)
{
	int j;

	for (j = 0; j < 4; j++)
		if (!(a[j] == b[j] || (a[j] != a[j] && b[j] != b[j]) || __builtin_fabsf(a[j] / b[j] - 1) < 0.001f || __builtin_isinf(a[j]) || __builtin_fabsf(b[j]) < 1e-36f))
			return false;
	return true;
}
static bool same_nans(const u32 *a, const u32 *b)
{
	int j;

	for (j = 0; j < 4; j++)
		if (a[j] != b[j] && !((a[j] & 0x7fc00000) == 0x7fc00000 && (b[j] & 0x7fc00000) == 0x7fc00000) &&
		    !((a[j | 1] & 0x7ff80000) == 0x7ff80000 && (b[j | 1] & 0x7ff80000) == 0x7ff80000))
			return false;
	return true;
}

#include "x87.h"
int main(int argc, char **argv)
{
	u64 seed = argc > 1 ? strtoull(argv[1], 0, 0) : 1, count = argc > 2 ? strtoull(argv[2], 0, 0) : 1000000, t, bad = 0, ran = 0, faults = 0, ill = 0;
	const char *what = argc > 3 ? argv[3] : "all";
	bool verbose = getenv("V") != 0;
	stack_t ss = { .ss_sp = malloc(1 << 20), .ss_size = 1 << 20 };
	struct sigaction sa = { .sa_sigaction = handler, .sa_flags = SA_SIGINFO | SA_ONSTACK | SA_NODEFER };
	u8 *data = mmap((void *)DATA, DSIZE, 3, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED_NOREPLACE, -1, 0);
	u8 *cpage = mmap((void *)CODE, 4096, 7, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED_NOREPLACE, -1, 0);
	static u8 init[DSIZE], seen[0x800 * 4];
	static u32 badop[0x800 * 4];
	int k;

	if (!strncmp(what, "32", 2))
		m32 = true, what += 2;
	avx = __builtin_cpu_supports("avx");
	bool v3 = avx && __builtin_cpu_supports("avx2") && __builtin_cpu_supports("fma") && __builtin_cpu_supports("bmi2");
	if (what[0] == 'a' && what[1] == 'v' && !v3) {
		printf("%s: this processor has no AVX2\n", what);
		return 0;
	}
	setlinebuf(stdout);
	shadow = mmap(0, DSIZE, 3, MAP_PRIVATE | MAP_ANONYMOUS | MAP_32BIT, -1, 0);
	ecode = mmap(0, 4096, 3, MAP_PRIVATE | MAP_ANONYMOUS | MAP_32BIT, -1, 0);
	x86_code_map = calloc(1 << 20, 4);
	sigaltstack(&ss, 0);
	sigaction(SIGILL, &sa, 0); sigaction(SIGTRAP, &sa, 0); sigaction(SIGSEGV, &sa, 0);
	sigaction(SIGFPE, &sa, 0); sigaction(SIGBUS, &sa, 0);
	x86_init();
	rs[0] = seed * 0x9e3779b97f4a7c15ULL + 1; rs[1] = seed ^ 0xdeadbeefcafef00dULL;
	for (k = 0; k < 20; k++)
		rnd();
	for (k = 0; k < DSIZE; k += 8)
		*(u64 *)(init + k) = k & 64 ? rf64() : rval();

	if (!m32 && (what[0] == 'a' || what[0] == 'x') && !x87_helpers(count))
		bad++;
	for (t = 0; t < count; t++) {
		int kind = what[0] == 'i' ? G_INT : what[0] == 's' ? G_SSE : what[0] == 'x' ? G_X87 : what[0] == 'a' && what[1] == 'v' ? G_AVX : rn(3 + v3), len, esig, csig, n;
		u32 ecs;
		struct x86_fpu f;
		u32 op, pp, uf, off;
		u64 target, ef;
		static u8 farm[64];
		u64 far_at;
		u32 far_n;
		bool br, strop, fbad = false, tr;
		char why[200] = "";
		u8 em[512] __attribute__((aligned(16)));

		n = kind == G_INT ? gen_int(code) : kind == G_SSE ? gen_sse(code) : kind == G_AVX ? gen_avx(code) : gen_x87(code);
		if (m32 && kind != G_AVX) {		/* AVX, and jumps with 16-bit addresses */
			int q = 0, w = 0;

			while (code[q] == 0x66 || code[q] == 0x67 || (code[q] & 0xfe) == 0xf2 || (code[q] & 0xfe) == 0x64)
				w |= code[q++] == 0x66;
			if (((code[q] & 0xfe) == 0xc4 || code[q] == 0x62) && code[q + 1] >= 0xc0)
				continue;
			if (w && ((code[q] & 0xfe) == 0xe8 || (code[q] == 0x0f && (code[q + 1] & 0xf0) == 0x80)))
				continue;
		}
		len = x86_decode(code, 15, &ins, m32);
		for (k = 0; k < 16; k++)
			in.r[k] = m32 && k < 8 ? (u32)rval() : rval();
		off = rn(4) ? 4096 - 40 + rn(80) : rn(2) ? DSIZE - 24 + rn(40) : rn(DSIZE);
		if (kind == G_SSE && rn(8))
			off &= ~15;
		target = DATA + off;
		x86_fpu_init_state(&f);
		for (k = 0; k < 16; k++) {
			rvec(f.xmm[k].b);
			rvec((u8 *)f.ymmh[k]);
		}
		f.upper = avx;
		if (len > 0) {
			if (skip(&ins) || amd_own(&ins))
				continue;
			codelen = len;
			if (is_gather(&ins)) {		/* the index is a vector: near each other, mostly */
				u32 x = ins.index < 0 ? 4 : ins.index;

				for (k = 0; k < 8; k++) {
					u32 *d = k < 4 ? &f.xmm[x].d[k] : (u32 *)f.ymmh[x] + k - 4;

					if (rn(30))
						*d = ins.op & 1 && k & 1 ? 0 : rn(4) ? rn(64) : ins.op & 1 ? 0 : -rn(64);
				}
				ins.index = BASE_NONE;
				if (ins.base == BASE_NONE)
					continue;
			}
			if (!ins.mod3 && ins.pfx & P_A16) {
				/* always faults, but where? */
			} else if (!ins.mod3) {
				if (ins.base == BASE_RIP || (ins.base == BASE_NONE)) {
					/* patch the displacement */
					u32 pos = 0, q = 0;
					s64 d = target - (ins.base == BASE_RIP ? CODE + len : 0);

					if (ins.index >= 0) {
						in.r[ins.index] = rn(64);
						d -= in.r[ins.index] << ins.scale;
					}
					for (q = 0; q + 4 <= (u32)len; q++) {
						s32 v;

						memcpy(&v, code + q, 4);
						if (v == ins.disp)
							pos = q;
					}
					if (!pos)
						continue;
					ins.disp = d;
					memcpy(code + pos, &ins.disp, 4);
					len = x86_decode(code, 15, &ins, m32);
				} else if (ins.base != ins.index) {
					u64 idx = ins.index >= 0 ? in.r[ins.index] << ins.scale : 0;

					if (ins.pfx & P_A32 && ins.index >= 0) {
						in.r[ins.index] = rn(100);
						idx = in.r[ins.index] << ins.scale;
					}
					in.r[ins.base] = target - ins.disp - idx;
				} else {
					continue;
				}
			}
		} else {
			if (amd_avx(code, NULL, false))
				continue;
			codelen = 15;
		}
		if (len > 0 && is_gather(&ins))
			x86_decode(code, 15, &ins, m32);
		op = ins.op;
		if (len > 0 && op == V1(0xf7))
			in.r[RDI] = target;
		strop = len > 0 && op >= 0xa4 && op <= 0xaf && op != 0xa8 && op != 0xa9;
		if (strop) {
			in.r[RSI] = DATA + rn(DSIZE);
			in.r[RDI] = rn(3) ? DATA + rn(DSIZE) : in.r[RSI] + rn(32) - 16;
			in.r[RCX] = rn(3) ? rn(40) : rn(5000);
		}
		if (len > 0 && op == 0xd7)
			in.r[RBX] = target;
		if (len > 0 && (op == M1(0xa3) || op == M1(0xab) || op == M1(0xb3) || op == M1(0xbb)) && !ins.mod3) {
			if (ins.reg == ins.base || ins.reg == ins.index)
				continue;
			in.r[ins.reg] = (s64)rn(2000) - 1000;
		}
		if (len > 0 && uses_stack(&ins) && !(!ins.mod3 && ins.base == RSP))
			in.r[RSP] = DATA + (rn(8) ? 256 + rn(DSIZE - 512) : rn(DSIZE + 32) - 16);
		if (len > 0 && op == 0xc9)
			in.r[RBP] = DATA + rn(DSIZE);
		if (len > 0 && op == 0xc8) {
			in.r[RBP] = DATA + 1024 + rn(2048);
			in.r[RSP] = DATA + 2048 + rn(4096);
		}
		if (len > 0 && (op == M1(0xb0) || op == M1(0xb1)) && rn(2)) {
			u64 v = 0;

			if (ins.mod3)
				v = in.r[ins.rm];
			else if (off < DSIZE - 8)
				memcpy(&v, init + off, 8);
			if (ins.mod3 || (ins.base != RAX && ins.index != RAX))
				in.r[RAX] = v;
		}
		if (len > 0 && op == 0x8e && ins.mod3 && rn(4))
			in.r[ins.rm] = (in.r[ins.rm] & ~0xffffULL) | rn(8) << 3 | 3;
		if (m32)
			for (k = 0; k < 8; k++)
				in.r[k] = (u32)in.r[k];
		/* where a far transfer goes: selector and address, flags and stack for iret */
		far_at = 0;
		if (len > 0 && is_far(&ins)) {
			static const u16 sel[] = { X86_CS64, X86_CS32, X86_CS32, X86_CS64, 0x30, 0x2b, 0, 0x37 };
			u32 z = 1 << ins.lsz, cs = sel[rn(8)], ip = CODE + 24 + rn(16);
			u64 fl = FL_IF | 2 | FL_TF | (rnd() & FL_ARITH), sp = DATA + 1024 + rn(4096), ss = X86_DS;

			if (op >= 0x400) {
				memcpy(code + len - 2, &cs, 2);
				memcpy(code + len - 2 - (z == 2 ? 2 : 4), &ip, z == 2 ? 2 : 4);
				len = x86_decode(code, 15, &ins, m32);
			} else {
				far_at = op == 0xff ? target : in.r[RSP];
				if (op == 0xff && z == 8)
					continue;	/* only Intel has it, and this may be none */
				memset(farm, 0, sizeof(farm));
				memcpy(farm, &ip, z == 2 ? 2 : 4); memcpy(farm + z, &cs, 2);
				far_n = z + 2;
				if (op == 0xcf) {
					memcpy(farm + 2 * z, &fl, z); memcpy(farm + 3 * z, &sp, z); memcpy(farm + 4 * z, &ss, 2);
					far_n = m32 ? 3 * z : 4 * z + 2;
				}
				if (getenv("FAR"))
					printf("%lu: op %x m32 %d z %d cs %x ip %x fl %lx at %lx\n", t, op, m32, z, cs, ip, fl, far_at);
				if (far_at < DATA || far_at + far_n > DATA + DSIZE)
					far_at = 0;
			}
		}
		br = len > 0 && is_branch(&ins);
		tr = br;
		in.rip = CODE;
		in.fl = (rnd() & (FL_ARITH | (rn(4) ? 0 : FL_DF))) | FL_IF | 2 | (tr ? FL_TF : 0);

		/* floating point state */
		{
			/* the lengths of the strings; not where the address needs these registers: that would lead anywhere, now and then to memory of the tester */
			if (len > 0 && op >= M3(0x60) && op <= M3(0x63) && rn(4))
				for (k = RAX; k <= RDX; k += RDX - RAX)
					if (ins.mod3 || (ins.base != k && ins.index != k))
						in.r[k] = (s64)rn(36) - 18;
			if (!rn(3))
				f.mxcsr = 0x1f80 | rn(4) << 13 | (rn(4) ? 0 : 0x8000) | (rn(4) ? 0 : 0x40);
			f.top = rnd() & 7;
			f.tags = rn(4) ? 0xff : rnd();
			if (kind == G_X87)
				f.tags &= rn(2) ? 0xff : ~(1 << ((f.top - 1) & 7));
			for (k = 0; k < 8; k++)
				f.st[k] = rf80();
			f.fcw = 0x37f;
			if (!rn(3))
				f.fcw = 0x7f | rn(4) << 10 | (rn(4) ? 3 : rn(2) * 2) << 8;
			f.fsw = rnd() & 0x4700;
			x86_fxsave(&f, em);
			memcpy(&in.fp, em, 416);
			memcpy(in.hi, f.ymmh, 256);
			x86.fpu = f;
		}

		if (getenv("T")) {
			fprintf(stderr, "%lu:", t);
			for (k = 0; k < codelen; k++)
				fprintf(stderr, " %02x", code[k]);
			fprintf(stderr, " rcx %lx\n", in.r[RCX]);
		}
		/* real */
		memcpy(data, init, DSIZE);
		if (far_at)
			memcpy(data + (far_at - DATA), farm, far_n);
		memset(cpage, 0xcc, 64);
		memcpy(cpage, code, codelen);
		run_real();

		/* emulated */
		memcpy(shadow, init, DSIZE);
		if (far_at)
			memcpy(shadow + (far_at - DATA), farm, far_n);
		memset(ecode, 0xcc, 64);
		memcpy(ecode, code, codelen);
		x86_tlb_clear(&x86);
		x86_fxrstor(&x86.fpu, &in.fp);
		memcpy(x86.r, in.r, sizeof(in.r));
		x86.rip = in.rip | (m32 ? X86_M32 : 0);
		x86.sel[SEG_DS] = x86.sel[SEG_ES] = m32 ? X86_DS : 0;
		x86.sel[SEG_FS] = x86.sel[SEG_GS] = 0;
		x86.sel[SEG_SS] = X86_DS;
		x86_set_eflags(&x86, in.fl);
		if (rn(2)) {			/* equivalent lazy flags must not matter */
			x86.exc = 0;
		}
		x86.exc = 0;
		x86.budget = 1 << 30;
		if (len <= 0)
			x86.exc = EXIT_UD;
		else
			if (n & 1) {		/* the fast lane works on TLB hits */
				int k;

				if (n & 6)
					for (k = 0; k < 4; k++)
						x86_walk(&x86, DATA + (k & 1) * 4096, k & 2 ? PF_WRITE : 0);
				x86_test_fast(&x86, &ins);
			} else
				x86_exec(&x86, &ins);
		ran++;
		if (x86.rip + (1ULL << 33) - X86_M32 < 1ULL << 34)
			x86.rip = X86_M32 | (u32)x86.rip;		/* as x86_run() does */
		ecs = x86_is32(x86.rip) ? X86_CS32 : X86_CS64;
		x86.rip = x86_rip_va(x86.rip);

		esig = x86.exc == 0 ? SIGTRAP : x86.exc == EXIT_UD ? SIGILL : x86.exc == EXIT_DE || x86.exc == EXIT_MF ? SIGFPE : SIGSEGV;
		csig = out.sig == SIGBUS ? SIGSEGV : out.sig;
		if (csig == SIGSEGV && esig == SIGTRAP && (kind == G_SSE || kind == G_AVX) && !ins.mod3 && (off & 31)) {
			continue;		/* alignment checks are not modelled */
		}
		if (x86.exc == EXIT_PF && mapped(x86.cr2))
			continue;		/* an address that leads out of the test met memory of the tester */
		if (len > 0 && amd_avx(code, &ins, csig == SIGSEGV && esig == SIGSEGV))
			continue;
		if (csig == SIGSEGV && esig == SIGTRAP && op == V1(0xf7))
			continue;		/* bytes that the mask leaves out may or may not count */
		if (csig == SIGSEGV && esig == SIGTRAP && br && x86.rip + 0x800000000000ULL >> 48)
			continue;		/* jump to a non-canonical address: reported one step later */
		if (len > 0 && (op == M1(0xa4) || op == M1(0xa5) || op == M1(0xac) || op == M1(0xad)) && ins.lsz == 1 && ((op & 1 ? in.r[RCX] : ins.imm) & 31) > 16)
			continue;		/* undefined */
		if (csig == SIGSEGV)
			faults++;
		if (csig == SIGILL)
			ill++;
		if (csig == SIGTRAP && !tr)
			out.rip--;		/* behind the int3 */
		if (kind == G_X87 && op == 0xd9 && ins.mod3) {
			u16 se = ((u16 *)&in.fp)[20];

			if (ins.modrm == 0xf9 && (se & 0x7fff) >= 0x3fff && se >> 15)
				continue;	/* fyl2xp1 below -1: undefined */
			if ((ins.modrm == 0xf2 || ins.modrm == 0xfb || ins.modrm >= 0xfe) && (se & 0x7fff) >= 0x3fff + 58 && (se & 0x7fff) < 0x3fff + 64)
				continue;	/* reduction runs out of bits */
			if (ins.modrm == 0xf0 && (se & 0x7fff) >= 0x3fff)
				continue;
		}
		if (kind == G_X87 && op == 0xd9 && ins.mod3 && (ins.modrm == 0xf5 || ins.modrm == 0xf8) && out.fp.swd & x86.fpu.fsw & 0x400)
			continue;		/* partial remainder: how partial is up to the implementation */
		if (csig == SIGFPE && esig == SIGTRAP && kind == G_X87)
			continue;
		if (esig != csig)
			sprintf(why, "signal %d (exit %d at %lx), real %d (trap %lu error %lx at %lx, rip %lx cs %lx)", esig, x86.exc, x86.cr2, csig, out.trap, out.err, out.addr, out.rip, out.cs), fbad = true;
		if (!fbad && ecs != out.cs)
			sprintf(why, "cs %x, real %lx", ecs, out.cs), fbad = true;
		if (!fbad && !ins.mod3 && ins.pfx & P_A16 && csig == SIGSEGV && x86.exc == EXIT_PF && x86.cr2 != out.addr)
			sprintf(why, "faults at %lx, real %lx", x86.cr2, out.addr), fbad = true;
		if (!fbad && x86.rip != out.rip)
			sprintf(why, "rip %lx, real %lx", x86.rip, out.rip), fbad = true;
		if (csig == SIGSEGV && esig == SIGSEGV && op == M4(0x61))
			continue;		/* the hardware has loaded some registers already */
		if (!m32 && ecs == X86_CS32)	/* the upper halves do not survive, or do they? */
			for (k = 0; k < 8; k++)
				out.r[k] = (u32)out.r[k];
		if (csig == SIGTRAP && esig == SIGSEGV && (op == M4(0x07) || op == M4(0x1f) || op == M4(0xc4) || op == M4(0xc5) || op == 0x8e))
			continue;		/* the kernel has some more segments that can be loaded */
		for (k = 0; k < 16 && !fbad; k++)
			if (x86.r[k] != out.r[k])
				sprintf(why, "r%d %lx, real %lx (was %lx)", k, x86.r[k], out.r[k], in.r[k]), fbad = true;
		uf = len > 0 ? undef_flags(&ins, in.r[RCX]) : 0;
		if (csig == SIGFPE || (strop && csig == SIGSEGV))
			uf = FL_ARITH;
		ef = x86_get_eflags(&x86);
		if (len > 0 && op == 0x9c)
			uf |= 0;
		if (!fbad && (ef ^ out.fl) & (FL_ARITH | FL_DF) & ~uf)
			sprintf(why, "flags %lx, real %lx (was %lx)", ef & 0xcd5, out.fl & 0xcd5, in.fl & 0xcd5), fbad = true;
		if (!fbad && memcmp(data, shadow, DSIZE)) {
			for (k = 0; data[k] == shadow[k]; k++) ;
			if (kind == G_X87 && (op == 0xd9 || op == 0xdd) && ((ins.modrm >> 3 & 7) == 6)) {
				/* environment images hold instruction pointers */
			} else if (csig == SIGSEGV && (op == 0xdb || op == 0xdf)) {
				/* the hardware stores part of the 80-bit value before it faults */
			} else if (csig == SIGSEGV && (op == M4(0x60) || is_far(&ins) || op == 0xc8)) {
			} else if (len > 0 && op == 0x9c) {
			} else {
				k = k > DSIZE - 8 ? DSIZE - 8 : k, sprintf(why, "mem +%x: %016lx, real %016lx", k, *(u64 *)(shadow + k), *(u64 *)(data + k)), fbad = true;
			}
		}
		if (!fbad && avx && memcmp(x86.fpu.ymmh, out.hi, 256)) {
			bool ok = false;

			for (k = 0; k < 32 && ((u64 *)x86.fpu.ymmh)[k] == ((u64 *)out.hi)[k]; k++) ;
			if (op == V1(0x52) || op == V1(0x53))
				ok = close_enough((float *)x86.fpu.ymmh[ins.reg], (float *)out.hi[ins.reg]);
			if (op == V3(0x40))
				ok = same_nans((u32 *)x86.fpu.ymmh[ins.reg], (u32 *)out.hi[ins.reg]);
			if (!ok)
				sprintf(why, "ymm%d upper %016lx, real %016lx (was %016lx)", k >> 1, ((u64 *)x86.fpu.ymmh)[k], ((u64 *)out.hi)[k], ((u64 *)in.hi)[k]), fbad = true;
		}
		x86_fxsave(&x86.fpu, em);
		pp = ins.pfx & P_F3 ? 2 : ins.pfx & P_F2 ? 3 : ins.pfx & P_66 ? 1 : 0;
		if (!fbad && memcmp(em + 160, (u8 *)&out.fp + 160, 256)) {
			bool ok = false;

			for (k = 0; k < 64 && !memcmp(em + 160 + 4 * k, (u8 *)&out.fp + 160 + 4 * k, 4); k++) ;
			if (op == M1(0x52) || op == M1(0x53) || op == V1(0x52) || op == V1(0x53))
				ok = close_enough((float *)(em + 160 + 16 * ins.reg), (float *)((u8 *)&out.fp + 160 + 16 * ins.reg));
			if (op == M3(0x40) || op == M3(0x41) || op == V3(0x40) || op == V3(0x41))	/* which of several NaNs wins is not defined */
				ok = same_nans((u32 *)(em + 160 + 16 * ins.reg), (u32 *)((u8 *)&out.fp + 160 + 16 * ins.reg));
			if (!ok)
				sprintf(why, "xmm%d.%d %08x, real %08x (was %08x; mxcsr %x)", k >> 2, k & 3, *(u32 *)(em + 160 + 4 * k), ((u32 *)&out.fp)[40 + k],
					((u32 *)&in.fp)[40 + k], in.fp.mxcsr), fbad = true;
		}
		if (!fbad && csig == SIGTRAP && ((*(u16 *)em ^ *(u16 *)&out.fp) || em[4] != ((u8 *)&out.fp)[4]))
			sprintf(why, "fcw %x tags %x, real %x %x", *(u16 *)em, em[4], *(u16 *)&out.fp, ((u8 *)&out.fp)[4]), fbad = true;
		if (!fbad && csig == SIGTRAP) {
			u16 a = *(u16 *)(em + 2), b = ((u16 *)&out.fp)[1], w = in.fp.swd;
			/* DE is not modelled; condition codes are often undefined */
			u32 m = 0x3800 | 0x7d;
			u8 mr = ins.modrm;

			if (kind == G_X87 && len > 0) {
				if (op == 0xd9 && ins.mod3 && (mr == 0xf8 || mr == 0xf5))
					m |= *(u16 *)&em[2] & 0x400 ? 0x400 : 0x4700;
				else if (op == 0xd9 && ins.mod3 && mr == 0xe5)
					m |= 0x4700;
				else if ((ins.mod3 && (op == 0xd8 || op == 0xda || op == 0xdd || op == 0xde) && ((mr >> 3 & 6) == 2 || op == 0xdd)) || (!ins.mod3 && !(op & 1) && op != 0xdf && (mr >> 3 & 6) == 2))
					m |= mr >= 0xc0 && mr < 0xe0 && op == 0xdd ? 0 : 0x4500;
				/* inexact/underflow of the transcendentals */
				if (op == 0xd9 && ins.mod3 && mr >= 0xf0)
					m &= ~0x30;
			}
			if (b & 0x40)
				m &= 0x3841;	/* after a stack fault */
			if ((a ^ b) & m)
				sprintf(why, "fsw %04x, real %04x (was %04x)", a, b, w), fbad = true;
		}
		for (k = 0; k < 8 && !fbad && csig == SIGTRAP; k++) {
			u8 *a = em + 32 + 16 * k, *b = (u8 *)&out.fp + 32 + 16 * k;
			u64 tol = 0;

			if (op == 0xd9 && ins.mod3 && ((ins.modrm >= 0xf0 && ins.modrm <= 0xf3) || ins.modrm == 0xf9 || ins.modrm == 0xfb || ins.modrm >= 0xfe))
				tol = 2;
			if (!(em[4] >> ((x86.fpu.top + k) & 7) & 1))
				continue;	/* empty registers */
			if (memcmp(a, b, 10) && !(tol && near80(a, b, tol)))
				sprintf(why, "st%d %04x:%016lx, real %04x:%016lx (st0 %04x:%016lx st1 %04x:%016lx fcw %x)", k, *(u16 *)(a + 8), *(u64 *)a, *(u16 *)(b + 8), *(u64 *)b,
					((u16 *)&in.fp)[20], ((u64 *)&in.fp)[4], ((u16 *)&in.fp)[28], ((u64 *)&in.fp)[6], in.fp.cwd), fbad = true;
		}
		if (len > 0)
			seen[op | pp << 11] = 1;
		if (fbad) {
			u32 key = (op == 0xd9 && ins.mod3 ? 0 : op) | pp << 11;

			bad++;
			if (badop[key]++ < (verbose ? 1000 : 2)) {
				printf("%lu: ", t);
				for (k = 0; k < codelen; k++)
					printf("%02x ", code[k]);
				printf("| op %x/%d lsz %d: %s\n", op, ins.modrm >> 3 & 7, ins.lsz, why);
			}
		}
	}
	for (k = 0, t = 0; k < 0x2000; k++)
		t += seen[k];
	printf("%s: seed %lu: %lu run, %lu differ, %lu page faults, %lu undefined, %lu opcodes\n", what, seed, ran, bad, faults, ill, t);
	return bad != 0;
}
