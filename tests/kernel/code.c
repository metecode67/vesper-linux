/*
 * Code that changes in every way there is: through another view of the same memory, by read() and write(), in a child, by a
 * debugger, by process_vm_writev() and /proc/self/mem, with new rights, moved, thrown away, half of it on the next page.  Each
 * function has to return what was written last, however often it ran before.  code [SECONDS [x: say how many rounds]]
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <setjmp.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/ptrace.h>
#include <sys/syscall.h>
#include <sys/uio.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#define P 4096
typedef int (*fn)(int);
static int bad; static long steps; static unsigned r = 12345;
static unsigned rnd(void) { r ^= r << 13; r ^= r >> 17; r ^= r << 5; return r; }
#define FAIL(...) do { if (bad++ < 40) { printf("FAIL line %d: ", __LINE__); printf(__VA_ARGS__); puts(""); fflush(stdout); } } while (0)
/* a loop of 10 rounds, then eax = v + edi */
static int gen(uint8_t *b, int v)
{
	static const uint8_t t[] = { 0xb9, 10, 0, 0, 0, 0xff, 0xc9, 0x75, 0xfc, 0xb8, 0, 0, 0, 0, 0x01, 0xf8, 0xc3 };
	memcpy(b, t, sizeof(t)); memcpy(b + 10, &v, 4); return sizeof(t);
}
static int often(void) { static const int n[] = { 1, 3, 40, 400, 900 }; return n[rnd() % 5]; }
static void check(int line, uint8_t *at, int v, int n) { while (n--) { int g = ((fn)at)(n); if (g != v + n) { if (bad++ < 40) printf("FAIL line %d: %d, not %d\n", line, g - n, v), fflush(stdout); return; } } }
#define CHECK(at, v) check(__LINE__, at, v, often())
static sigjmp_buf jb; static volatile uintptr_t where; static volatile int code_;
static void segv(int s, siginfo_t *si, void *u) { where = (uintptr_t)si->si_addr; code_ = si->si_code; siglongjmp(jb, 1); }
static int faults(uint8_t *at, uintptr_t want) { if (!sigsetjmp(jb, 1)) { ((fn)at)(0); return 0; } return where == want; }

int main(int c, char **a)
{
	int secs = c > 1 ? atoi(a[1]) : 10; time_t end = time(0) + secs; uint8_t b[64]; stack_t ss = { .ss_sp = malloc(65536), .ss_size = 65536 };
	struct sigaction sa = { .sa_sigaction = segv, .sa_flags = SA_SIGINFO | SA_ONSTACK }; sigaltstack(&ss, 0); sigaction(SIGSEGV, &sa, 0); sigaction(SIGBUS, &sa, 0);
	int fd = syscall(SYS_memfd_create, "code", 0); if (fd < 0 || ftruncate(fd, 8 * P)) return perror("memfd"), 1;
	uint8_t *w = mmap(0, 8 * P, 3, MAP_SHARED, fd, 0), *x = mmap(0, 8 * P, 5, MAP_SHARED, fd, 0), *y = mmap(0, 8 * P, 5, MAP_PRIVATE, fd, 0);
	uint8_t *p = mmap(0, 16 * P, 7, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	if (w == MAP_FAILED || x == MAP_FAILED || p == MAP_FAILED) return perror("mmap"), 1;
	while (time(0) < end) {
		int off = rnd() % (7 * P), v = rnd(), n = gen(b, v), v2 = rnd(), i; steps++;
		if (rnd() % 3 == 0) off = (off & ~(P - 1)) + P - 1 - rnd() % n;		/* across two pages */
		/* another view of the same memory */
		memcpy(w + off, b, n); CHECK(x + off, v); CHECK(y + off, v);
		*(volatile int *)(w + off + 10) = v2; CHECK(x + off, v2);
		/* the kernel writes */
		gen(b, v); if (pwrite(fd, b, n, off) != n) FAIL("pwrite"); CHECK(x + off, v); CHECK(y + off, v);
		/* private memory */
		memcpy(p + off, b, n); CHECK(p + off, v);
		*(volatile int *)(p + off + 10) = v2; CHECK(p + off, v2);
		if (pread(fd, p + off, n, off) != n) FAIL("pread"); CHECK(p + off, v);
		/* a child has its own */
		if (rnd() % 4 == 0) {
			int st; pid_t q; fflush(stdout);
			if (!(q = fork())) { bad = 0; CHECK(p + off, v); *(volatile int *)(p + off + 10) = v2; CHECK(p + off, v2); for (i = 0; i < 16; i++) p[i * P + 77] ^= 1; CHECK(x + off, v); _exit(bad != 0); }
			if (rnd() & 1) { CHECK(p + off, v); *(volatile int *)(p + off + 10) = v + 5; CHECK(p + off, v + 5); *(volatile int *)(p + off + 10) = v; }
			CHECK(p + off, v); if (waitpid(q, &st, 0) != q || st) FAIL("child %x", st); CHECK(p + off, v);
		}
		/* somebody else writes: ptrace, process_vm_writev */
		if (rnd() % 8 == 0) {
			int st, to[2], from[2]; char ch; pid_t q; if (pipe(to) || pipe(from)) return 1; fflush(stdout);
			if (!(q = fork())) { bad = 0; ptrace(PTRACE_TRACEME, 0, 0, 0); CHECK(p + off, v); raise(SIGSTOP); CHECK(p + off, v2); if (write(from[1], "x", 1) != 1 || read(to[0], &ch, 1) != 1) _exit(9); CHECK(p + off, v + 7); _exit(bad != 0); }
			waitpid(q, &st, 0); uint8_t k[8]; long l = ptrace(PTRACE_PEEKTEXT, q, p + off + 8, 0); memcpy(k, &l, 8); memcpy(k + 2, &v2, 4); memcpy(&l, k, 8);
			if (ptrace(PTRACE_POKETEXT, q, p + off + 8, l)) FAIL("poke"); ptrace(PTRACE_CONT, q, 0, 0); if (read(from[0], &ch, 1) != 1) FAIL("pipe");
			int v3 = v + 7; struct iovec li = { &v3, 4 }, ri = { p + off + 10, 4 }; if (process_vm_writev(q, &li, 1, &ri, 1, 0) != 4) FAIL("process_vm_writev %d", errno);
			if (write(to[1], "x", 1) != 1) FAIL("pipe"); waitpid(q, &st, 0); if (st) FAIL("traced child %x", st); close(to[0]); close(to[1]); close(from[0]); close(from[1]); CHECK(p + off, v);
		}
		/* rights and places change */
		int pg = off & ~(P - 1);
		switch (rnd() % 7) {
		case 0: mprotect(p + pg, 2 * P, 3); if (!faults(p + off, (uintptr_t)p + off) || code_ != SEGV_ACCERR) FAIL("no execute: %lx %lx", where, (long)p + off); mprotect(p + pg, 2 * P, 7); CHECK(p + off, v); break;
		case 1: mprotect(p + pg, P, 5); if (!sigsetjmp(jb, 1)) { *(volatile int *)(p + off + 10) = v2; if (off + 10 < pg + P) FAIL("written"); *(volatile int *)(p + off + 10) = v; } else if (where != (uintptr_t)p + off + 10) FAIL("where"); mprotect(p + pg, P, 7); CHECK(p + off, v); break;
		case 2: madvise(p + pg, 2 * P, MADV_DONTNEED); if (p[off] && p[off] != w[off]) FAIL("not zero"); memcpy(p + off, b, n); CHECK(p + off, v); break;
		case 3: { uint8_t *q = mmap(0, 2 * P, 0, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); if (mremap(p + pg, 2 * P, 2 * P, MREMAP_MAYMOVE | MREMAP_FIXED, q) != q) FAIL("mremap");
			CHECK(q + (off - pg), v); if (!faults(p + off, (uintptr_t)p + off)) FAIL("still there"); if (mmap(p + pg, 2 * P, 7, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0) == MAP_FAILED) FAIL("mmap");
			gen(p + off, v2); CHECK(p + off, v2); CHECK(q + (off - pg), v); munmap(q, 2 * P); break; }
		case 4: gen(b, v2); if (pwrite(fd, b, n, off) != n) FAIL("pwrite"); if (mmap(p + pg, 2 * P, 7, MAP_PRIVATE | MAP_FIXED, fd, pg) == MAP_FAILED) FAIL("mmap"); CHECK(p + off, v2); gen(p + off, v); CHECK(p + off, v); CHECK(x + off, v2); break;
		case 5: { p[off + 14] = 0x29; if (((fn)(p + off))(3) != v - 3) FAIL("sub"); p[off + 14] = 1; CHECK(p + off, v); break; }
		case 6: { char path[40]; int f; sprintf(path, "/proc/self/mem"); if ((f = open(path, O_RDWR)) >= 0) { if (pwrite(f, &v2, 4, (off_t)(uintptr_t)p + off + 10) != 4) FAIL("mem"); CHECK(p + off, v2); close(f); } break; }
		}
	}
	printf("%d faults%s\n", bad, bad ? "" : ": all good"); if (c > 2) printf("%ld rounds\n", steps); return bad != 0;
}
