// AVX, AVX2, FMA and BMI for programs: what compilers make of ordinary loops, and that the upper halves of the
// registers survive what the kernel does. Compile with -O3 -march=x86-64-v3 -static, run it inside with "v3 ./avx" and on
// a real processor: both must print the same, and no line with "wrong".  "avx watch" only checks its registers, for ever.
#define _GNU_SOURCE
#include <cpuid.h>
#include <elf.h>
#include <immintrin.h>
#include <math.h>
#include <sched.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/ptrace.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <sys/uio.h>
#include <sys/wait.h>
#include <ucontext.h>
#include <unistd.h>

#define N 4096
#define no __attribute__((noinline))
static int wrong;
static void ok(int c, const char *what) { printf("%s: %s\n", what, c ? "ok" : "wrong"); if (!c) wrong++; fflush(stdout); }

/* ------------------------------------------------------- what compilers do */
static float fa[N], fb[N], fc[N];
static double da[N], db[N], dc[N];
static int32_t ia[N], ib[N], ic[N];
static uint8_t ba[N], bb[N], bc[N];
static uint16_t wa[N], wb[N];
static uint64_t qa[N], qb[N];

static uint64_t sum(const void *p, size_t n)
{
	const uint8_t *b = p;
	uint64_t h = 0xcbf29ce484222325ULL;

	while (n--)
		h = (h ^ *b++) * 0x100000001b3ULL;
	return h;
}
static uint64_t rnd(void) { static uint64_t x = 88172645463325252ULL; x ^= x << 13; x ^= x >> 7; return x ^= x << 17; }
static void fill(void)
{
	for (int k = 0; k < N; k++) {
		fa[k] = (int32_t)rnd() / 1e6f; fb[k] = (int32_t)rnd() / 1e5f; da[k] = (int64_t)rnd() / 1e12; db[k] = (int64_t)rnd() / 1e15;
		ia[k] = rnd(); ib[k] = rnd(); ba[k] = rnd(); bb[k] = rnd(); wa[k] = rnd(); wb[k] = rnd(); qa[k] = rnd(); qb[k] = rnd();
	}
}
static no void floats(void)
{
	for (int k = 0; k < N; k++) {
		fc[k] = fa[k] * fb[k] + 1.5f; dc[k] = da[k] * db[k] - da[k] / (db[k] * db[k] + 1);
	}
	for (int k = 0; k < N; k++) {
		fc[k] = fc[k] > 100 ? sqrtf(fc[k]) : fabsf(fa[k]) < 1 ? -fc[k] : fmaxf(fc[k], fb[k]);
		dc[k] = dc[k] < 0 ? floor(dc[k]) : sqrt(dc[k]);
	}
	for (int k = 0; k < N; k++) {
		ic[k] = (int32_t)(fa[k] * 0.5f); da[k] = ia[k] * 0.25; fa[k] = (float)db[k]; db[k] = fb[k];
	}
}
static no void matrix(void)
{
	static double m[48][48], a[48][48], b[48][48];

	for (int i = 0; i < 48; i++)
		for (int j = 0; j < 48; j++)
			a[i][j] = (i * 7 + j) % 13 / 3.0, b[i][j] = (i + 5 * j) % 11 / 7.0, m[i][j] = 0;
	for (int i = 0; i < 48; i++)
		for (int k = 0; k < 48; k++)
			for (int j = 0; j < 48; j++)
				m[i][j] += a[i][k] * b[k][j];
	printf("matrix %016llx\n", (unsigned long long)sum(m, sizeof(m)));
}
static no void ints(void)
{
	int64_t s = 0;
	uint32_t m = 0;

	for (int k = 0; k < N; k++) {
		ic[k] = ia[k] * ib[k] + (ia[k] >> (ib[k] & 31)); bc[k] = (ba[k] + bb[k] + 1) >> 1;
	}
	for (int k = 0; k < N; k++) {
		s += (int64_t)ia[k] * ib[k]; m = m > (uint32_t)ic[k] ? m : (uint32_t)ic[k];
	}
	for (int k = 0; k < N; k++) {
		wa[k] = wa[k] > wb[k] ? wa[k] - wb[k] : 0; qa[k] = qa[k] << (qb[k] & 63) ^ qb[k] >> 7; ba[k] = ba[k] < 'a' ? ba[k] ^ 32 : bb[k];
	}
	for (int k = 0; k < N; k++)
		ib[k] = ia[ic[k] & (N - 1)];			/* gathers */
	for (int k = 0; k < N; k++)
		if (ic[k] & 4)
			ia[k] = ib[k];				/* moves with a mask */
	printf("ints %llx %x\n", (long long)s, m);
}
static no void bits(void)
{
	uint64_t h = 0;

	for (int k = 0; k < N; k++) {
		uint64_t a = qa[k], b = qb[k];

		h = (h >> 7 | h << 57) + _pext_u64(a, b) + _pdep_u64(b, a) + _bzhi_u64(a, b & 127) + _andn_u64(a, b);
		h ^= _blsr_u64(a) + _blsi_u64(b) + _blsmsk_u64(a) + _bextr_u64(b, a & 63, b & 31) + _tzcnt_u64(a) + _lzcnt_u64(b);
		h += (unsigned __int128)a * b >> 64;
	}
	printf("bits %016llx\n", (unsigned long long)h);
}
static no void lanes(void)
{
	__m256i s = _mm256_setzero_si256(), t = s;
	__m256 f = _mm256_setzero_ps();

	for (int k = 0; k + 8 <= N; k += 8) {
		__m256i a = _mm256_loadu_si256((void *)(ia + k)), b = _mm256_loadu_si256((void *)(ib + k));

		s = _mm256_add_epi64(s, _mm256_permute4x64_epi64(_mm256_shuffle_epi8(a, b), 0x39));
		t = _mm256_xor_si256(t, _mm256_permutevar8x32_epi32(_mm256_packs_epi32(a, b), s));
		s = _mm256_alignr_epi8(s, _mm256_unpacklo_epi16(t, a), 5);
		t = _mm256_blend_epi16(_mm256_mulhrs_epi16(t, b), _mm256_permute2x128_si256(s, a, 0x21), 0x5a);
		f = _mm256_fmadd_ps(_mm256_addsub_ps(f, _mm256_set1_ps(0.5f)), _mm256_set1_ps(0.875f), _mm256_cvtepi32_ps(_mm256_srai_epi32(a, 8)));
		f = _mm256_blendv_ps(f, _mm256_cvtph_ps(_mm256_cvtps_ph(f, 0)), _mm256_cmp_ps(f, _mm256_set1_ps(3000), _CMP_LT_OQ));
	}
	printf("lanes %016llx %016llx %016llx\n", (unsigned long long)sum(&s, 32), (unsigned long long)sum(&t, 32), (unsigned long long)sum(&f, 32));
}
static int cmp(const void *a, const void *b) { return *(int32_t *)a < *(int32_t *)b ? -1 : *(int32_t *)a > *(int32_t *)b; }
static no void strings(void)		/* the C library picks what suits the processor */
{
	char *p = mmap(0, 12288, 3, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0) + 4096;
	uint64_t h = 0;

	munmap(p + 4096, 4096);
	for (int n = 0; n < 300; n++) {
		char *s = p + 4096 - n - 1;		/* its end is the end of the page */

		memset(s, 'a' + n % 26, n); s[n] = 0;
		h = h * 31 + strlen(s) + (strchr(s, 'c') ? strchr(s, 'c') - s : -1) + (memchr(s, 0, n + 1) ? 1 : 0);
		memmove(p, s, n + 1); memmove(p + 7, p, n); p[n + 7] = 0;
		h = h * 31 + (strcmp(p + 7, s) < 0) + sum(p, n + 8) + (strrchr(p, 'a') ? 3 : 4) + strspn(p, "abc") + !!memcmp(p, s, n);
	}
	qsort(ic, N, 4, cmp);
	printf("strings %016llx, sorted %016llx\n", (unsigned long long)h, (unsigned long long)sum(ic, sizeof(ic)));
}

/* ---------------------------------------------------------- the registers */
typedef struct { uint64_t v[16][4]; } regs;
#define EACH(X) X(0) X(1) X(2) X(3) X(4) X(5) X(6) X(7) X(8) X(9) X(10) X(11) X(12) X(13) X(14) X(15)
static void pattern(regs *r, uint64_t seed) { for (int k = 0; k < 64; k++) r->v[k / 4][k % 4] = seed * 0x9e3779b97f4a7c15ULL + k * 0x0101010101010101ULL; }
/* puts them into the registers, waits for n rounds, or makes a system call, and reads them back */
static no void hold(const regs *in, regs *out, long n, long call, long arg, long arg2)
{
#define L(k) "vmovdqu " #k "*32(%[in]), %%ymm" #k "\n"
#define S(k) "vmovdqu %%ymm" #k ", " #k "*32(%[out])\n"
	asm volatile(EACH(L) "test %[c], %[c]\njs 1f\nmov %[c], %%rax\nsyscall\n1: dec %[n]\njg 1b\n" EACH(S) "vzeroupper"
		: [n] "+r"(n) : [in] "r"(in), [out] "r"(out), [c] "r"(call), "D"(arg), "S"(arg2)
		: "rax", "rcx", "r11", "memory", "cc", "xmm0", "xmm1", "xmm2", "xmm3", "xmm4", "xmm5", "xmm6", "xmm7", "xmm8", "xmm9", "xmm10", "xmm11", "xmm12", "xmm13", "xmm14", "xmm15");
}
static volatile int hits, seen;
static void clobber(int s)
{
	regs junk, out;

	pattern(&junk, 12345 + hits++);
	hold(&junk, &out, 1, -1, 0, 0);
}
static int watch(uint64_t seed, int rounds, long n)
{
	regs a, b;
	int bad = 0;

	for (int k = 0; k < rounds; k++) {
		pattern(&a, seed + k);
		memset(&b, 0, sizeof(b));
		hold(&a, &b, n, -1, 0, 0);
		bad += !!memcmp(&a, &b, sizeof(a));
	}
	return bad;
}

/* the frame of a signal: struct _fpstate with the header and the upper halves behind it */
static void change(int s, siginfo_t *si, void *ctx)
{
	ucontext_t *u = ctx;
	uint8_t *f = (void *)u->uc_mcontext.fpregs;
	uint32_t *sw = (void *)(f + 464);

	seen = u->uc_flags & 1 && sw[0] == 0x46505853 && *(uint64_t *)(sw + 2) & 4 && *(uint32_t *)(f + sw[1] - 4) == 0x46505845;
	if (seen) {
		*(uint64_t *)(f + 512) |= 4;
		((uint64_t *)(f + 576))[2 * 5] ^= 0xff;		/* ymm5, third quarter */
	}
}
static void timer(int us)
{
	struct itimerval t = { { 0, us }, { 0, us } };

	setitimer(ITIMER_REAL, &t, 0);
}
static void state(void)
{
	regs a, b;
	int st, k, bad;
	pid_t p[3];
	struct sigaction sa = { .sa_sigaction = change, .sa_flags = SA_SIGINFO };

	/* signals whose handler uses the same registers, and other programs that do */
	signal(SIGALRM, clobber);
	for (k = 0; k < 3; k++)
		if (!(p[k] = fork())) {
			timer(1000 + 300 * k);
			_exit(watch(k * 1000 + 1, 60, 200000) > 0 || !hits);
		}
	for (bad = k = 0; k < 3; k++)
		waitpid(p[k], &st, 0), bad += st != 0;
	ok(!bad, "signals and switches");

	pattern(&a, 77);
	hold(&a, &b, 1, SYS_sched_yield, 0, 0);
	ok(!memcmp(&a, &b, sizeof(a)), "system call");

	sigaction(SIGUSR1, &sa, 0);
	hold(&a, &b, 1, SYS_kill, getpid(), SIGUSR1);
	ok(seen, "frame of a signal");
	b.v[5][2] ^= 0xff;
	ok(!memcmp(&a, &b, sizeof(a)), "changed in the frame");

	signal(SIGUSR1, clobber);
	_mm_setcsr(0x7f80);				/* towards zero */
	hold(&a, &b, 1, SYS_kill, getpid(), SIGUSR1);
	k = _mm_getcsr();
	_mm_setcsr(0x1f80);
	ok((k & ~0x3f) == 0x7f80, "rounding after a signal");

	/* nothing in the upper halves before: nothing after */
	signal(SIGUSR1, clobber);
	{
		__m256i v;

		asm volatile("vzeroall\nmov %1, %%eax\nsyscall\nvmovdqa %%ymm3, %0" : "=m"(v) : "i"(SYS_kill), "D"(getpid()), "S"(SIGUSR1) : "rax", "rcx", "r11", "memory");
		asm volatile("vzeroupper");
		ok(_mm256_testz_si256(v, v), "zeros stay");
	}

	/* a child has them, too, and a debugger can read and write them */
	pattern(&a, 99);
	if (!(p[0] = fork())) {
		ptrace(PTRACE_TRACEME, 0, 0, 0);
		hold(&a, &b, 1, SYS_kill, getpid(), SIGSTOP);
		a.v[9][3] = 4242;
		_exit(!!memcmp(&a, &b, sizeof(a)));
	}
	{
		static uint8_t x[16384];
		struct iovec v = { x, sizeof(x) };

		waitpid(p[0], &st, 0);
		ok(WIFSTOPPED(st) && !ptrace(PTRACE_GETREGSET, p[0], (void *)0x202, &v) && *(uint64_t *)(x + 512) & 4 && *(uint64_t *)(x + 576 + 16 * 9 + 8) == a.v[9][3], "read by a debugger");
		*(uint64_t *)(x + 576 + 16 * 9 + 8) = 4242;
		ptrace(PTRACE_SETREGSET, p[0], (void *)0x202, &v);
		ptrace(PTRACE_CONT, p[0], 0, 0);
		waitpid(p[0], &st, 0);
		ok(WIFEXITED(st) && !WEXITSTATUS(st), "written by a debugger");
	}

	/* what a program finds out */
	{
		unsigned a1, b1, c1, d1, lo, hi;
		static uint8_t x[16384] __attribute__((aligned(64)));

		__cpuid(1, a1, b1, c1, d1);
		ok(__builtin_cpu_supports("avx2") && __builtin_cpu_supports("fma") && __builtin_cpu_supports("bmi2") && c1 >> 27 & 1, "CPUID");
		if (c1 >> 27 & 1) {
			asm volatile("xgetbv" : "=a"(lo), "=d"(hi) : "c"(0));
			__cpuid_count(13, 2, a1, b1, c1, d1);
			ok((lo & 7) == 7 && a1 == 256 && b1 == 576, "XGETBV");
			__m256i v = _mm256_set1_epi32(1234567), w = v;
			asm volatile("vmovdqa %1, %%ymm6\nxsave %2\nvpxor %%ymm6, %%ymm6, %%ymm6\nvzeroupper\nxrstor %2\nvmovdqa %%ymm6, %0" : "=m"(w) : "m"(v), "m"(x), "a"(7), "d"(0) : "xmm6");
			asm volatile("vzeroupper");
			ok(!memcmp(&v, &w, 32) && *(uint32_t *)(x + 576 + 16 * 6 + 12) == 1234567, "XSAVE");
			*(uint64_t *)(x + 512) &= 3;
			asm volatile("vmovdqa %1, %%ymm6\nxrstor %2\nvmovdqa %%ymm6, %0" : "=m"(w) : "m"(v), "m"(x), "a"(7), "d"(0) : "xmm6");
			asm volatile("vzeroupper");
			ok(((uint64_t *)&w)[0] && !((uint64_t *)&w)[2], "XRSTOR without them");
		}
	}
}

int main(int argc, char **argv)
{
	if (argc > 1 && !strcmp(argv[1], "watch")) {
		signal(SIGALRM, clobber);
		timer(5000);
		for (int k = 0;; k++) {
			int bad = watch(k * 100, 100, 100000);

			printf("%s %d\n", bad ? "wrong" : "round", k);
			fflush(stdout);
			if (bad)
				return 1;
		}
	}
	for (int k = 0; k < 20; k++) {
		fill(); floats(); ints();
		if (k % 5 == 0)
			matrix(), bits(), lanes(), strings();
		printf("%d %016llx %016llx %016llx %016llx %016llx %016llx\n", k, (unsigned long long)sum(fc, sizeof(fc)), (unsigned long long)sum(dc, sizeof(dc)), (unsigned long long)sum(ic, sizeof(ic)),
			(unsigned long long)sum(ba, sizeof(ba)) + sum(bc, sizeof(bc)), (unsigned long long)sum(wa, sizeof(wa)) + sum(ia, sizeof(ia)), (unsigned long long)sum(qa, sizeof(qa)) + sum(da, sizeof(da)));
	}
	state();
	printf(wrong ? "%d wrong\n" : "all right\n", wrong);
	return wrong != 0;
}
