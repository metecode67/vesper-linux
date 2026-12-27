/* Signals of 32-bit programs: frames of both kinds, registers, floating point, other stacks, restarted calls.  gcc -m32 -static -O2 -msse2 */
#define _GNU_SOURCE
#include <errno.h>
#include <setjmp.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <time.h>
#include <ucontext.h>
#include <unistd.h>

#define ok(name, x) (printf("%-32s %s\n", name, (x) ? "ok" : "WRONG"), fflush(stdout))
static volatile int n, last, code, pid, onalt;
static void *volatile addr;
static char alt[65536];
static sigjmp_buf jb;

static void plain(int s) { double d = 1; for (int i = 0; i < 20; i++) d = d * 1.5 + s; n += d > 0; last = s; asm volatile("fldz; fldz; fldz; pcmpeqd %%xmm0, %%xmm0; pcmpeqd %%xmm7, %%xmm7" ::: "xmm0", "xmm7"); }
static void info(int s, siginfo_t *i, void *u)
{
	char here;

	(void)u;
	last = s; code = i->si_code; addr = i->si_addr; pid = i->si_pid; onalt = &here > alt && &here < alt + sizeof(alt); n++;
}
static void jump(int s, siginfo_t *i, void *u) { info(s, i, u); siglongjmp(jb, 1); }
static void change(int s, siginfo_t *i, void *u)	/* step over the instruction, and leave something in the registers */
{
	mcontext_t *m = &((ucontext_t *)u)->uc_mcontext;

	info(s, i, u);
	m->gregs[REG_EIP] += 2;
	m->gregs[REG_EAX] = 0x1234567;
	m->fpregs->cw = (m->fpregs->cw & ~0xc00) | 0x400;	/* round down from now on */
	m->fpregs->_st[0].exponent = 0x4000;			/* 1.x -> 2.x */
	code = m->gregs[REG_TRAPNO] << 8 | (m->gregs[REG_CS] & 0xffff);
}
static void set(int s, void (*f)(int, siginfo_t *, void *), int fl) { struct sigaction a = { .sa_flags = SA_SIGINFO | fl }; a.sa_sigaction = f; sigaction(s, &a, 0); }
static void setp(int s, int fl) { struct sigaction a = { .sa_flags = fl }; a.sa_handler = plain; sigaction(s, &a, 0); }
/* on a stack of its own, without the red zone that 32-bit code does not have */
static int deep(int k) { char b[512]; memset(b, k, sizeof(b)); return k ? deep(k - 1) + b[k] : 0; }

int main(void)
{
	stack_t st = { .ss_sp = alt, .ss_size = sizeof(alt) }, o;
	struct itimerval it = { { 0, 1000 }, { 0, 1000 } }, off = { 0 };
	struct timespec t = { 0, 30000000 }, r;
	struct sigaction a;
	unsigned eax, f1, f2, v[4] = { 1, 2, 3, 4 }, w[4];
	long double x = 1.25L;
	double sum = 0, sum2 = 0;
	sigset_t s, s2;
	int p[2], i, k;
	char c;

	setp(SIGUSR1, 0); raise(SIGUSR1); ok("signal", n == 1 && last == SIGUSR1);
	sigaction(SIGUSR1, 0, &a); ok("sigaction gives it back", a.sa_handler == plain && !(a.sa_flags & 0x02000000));
	set(SIGUSR2, info, 0); kill(getpid(), SIGUSR2); ok("siginfo of kill", last == SIGUSR2 && code == SI_USER && pid == getpid());
	set(SIGSEGV, jump, 0); if (!sigsetjmp(jb, 1)) *(volatile int *)0x1234 = 1;
	ok("siginfo of a wild pointer", last == SIGSEGV && code == SEGV_MAPERR && addr == (void *)0x1234);
	{ char *q = mmap(0, 4096, PROT_READ, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); if (!sigsetjmp(jb, 1)) q[5] = 1; ok("read-only memory", code == SEGV_ACCERR && addr == q + 5); }
	set(SIGFPE, jump, 0); if (!sigsetjmp(jb, 1)) { volatile int z = 0; z = 5 / z; } ok("division by zero", last == SIGFPE && code == FPE_INTDIV);
	set(SIGILL, change, 0);
	asm volatile("fldt %2; mov $7, %%eax; ud2; fstpt %1" : "=a"(eax), "=m"(x) : "m"(x));
	asm volatile("fnstcw %0; fninit" : "=m"(f1));
	ok("registers changed by a handler", eax == 0x1234567 && x == 2.5L && (f1 & 0xc00) == 0x400 && code == (6 << 8 | 0x23));
	asm volatile("movdqu %1, %%xmm7; fld1; fldpi; pushl %3; int $0x80; popl %3; fstpt %2; fstp %%st(0); movdqu %%xmm7, %0" : "=m"(w), "+m"(v), "=m"(x), "+r"(eax) : "a"(SYS_kill), "b"(getpid()), "c"(SIGUSR1) : "xmm7", "memory");
	ok("x87 and SSE survive a handler", !memcmp(v, w, 16) && x > 3.14L && x < 3.15L && last == SIGUSR1);
	asm volatile("stc; pushf; pop %1; int $0x80; pushf; pop %2" : "=a"(eax), "=S"(f1), "=D"(f2) : "0"(SYS_kill), "b"(getpid()), "c"(SIGUSR1) : "memory", "cc");
	ok("and the flags", eax == 0 && f1 == f2);

	sigaltstack(&st, 0); set(SIGUSR2, info, SA_ONSTACK); raise(SIGUSR2); ok("another stack", onalt && !sigaltstack(0, &o) && o.ss_sp == alt && o.ss_flags == 0);
	set(SIGUSR2, info, 0); raise(SIGUSR2); ok("and not", !onalt);

	n = 0; setp(SIGALRM, SA_RESTART); setitimer(ITIMER_REAL, &it, 0);
	for (i = 0; n < 40; i++) for (k = 1; k < 1000; k++) { sum += 1.0 / k; sum2 += 1.0 / k; deep(k & 7); }
	setitimer(ITIMER_REAL, &off, 0); ok("timer signals in calculations", sum == sum2);
	n = 0; pipe(p); it.it_interval.tv_usec = 0; it.it_value.tv_usec = 20000; setitimer(ITIMER_REAL, &it, 0);
	if (!fork()) { setitimer(ITIMER_REAL, &off, 0); nanosleep(&(struct timespec) { 0, 80000000 }, 0); write(p[1], "x", 1); _exit(0); }
	ok("read() goes on", read(p[0], &c, 1) == 1 && c == 'x'); wait(0);
	setp(SIGALRM, 0); setitimer(ITIMER_REAL, &it, 0); ok("or not", read(p[0], &c, 1) == -1 && errno == EINTR);
	it.it_value.tv_usec = 5000; setitimer(ITIMER_REAL, &it, 0); t.tv_sec = 5; ok("nanosleep says what is left", nanosleep(&t, &r) == -1 && errno == EINTR && r.tv_sec == 5);
	i = fork(); if (!i) { t.tv_sec = 0; t.tv_nsec = 100000000; _exit(nanosleep(&t, 0)); }
	nanosleep(&(struct timespec) { 0, 20000000 }, 0); kill(i, SIGSTOP); kill(i, SIGCONT); waitpid(i, &k, 0); ok("sleep, stopped and continued", k == 0);
	sigemptyset(&s); sigaddset(&s, SIGRTMAX); sigprocmask(SIG_BLOCK, &s, 0); n = 0; set(SIGRTMAX, info, 0); raise(SIGRTMAX); ok("blocked, number 64", n == 0);
	sigfillset(&s2); sigdelset(&s2, SIGRTMAX); ok("sigsuspend", sigsuspend(&s2) == -1 && errno == EINTR && n == 1 && last == SIGRTMAX);
	sigprocmask(SIG_BLOCK, 0, &s2); ok("the old mask is back", sigismember(&s2, SIGRTMAX) && !sigismember(&s2, SIGALRM));
	i = fork(); if (!i) { signal(SIGSEGV, SIG_DFL); addr = (void *)8; *(volatile int *)addr = 0; } waitpid(i, &k, 0); ok("a child that crashes", WIFSIGNALED(k) && WTERMSIG(k) == SIGSEGV);
	return 0;
}
