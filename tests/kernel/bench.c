// What system calls, switches and processes cost, in the manner of lmbench: bench [MS] [NAME...], to be run in the machine and on a real processor.
// Prints nanoseconds for one operation: the best of five rounds, because the first ones pay for translated code.
#define _GNU_SOURCE
#include <fcntl.h>
#include <linux/futex.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/eventfd.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/timerfd.h>
#include <sys/uio.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define N(x) (sizeof(x) / sizeof(*(x)))
extern char **environ;
static char *self;
static char buf[1 << 20], buf2[1 << 20];
static int P[2], Q[2], S[2], ep, zero, null_, file, child;

static double now(void)
{
	struct timespec t;

	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec * 1e9 + t.tv_nsec;
}
#define LOOP for (long i = 0; i < n; i++)
static void die(const char *s) { perror(s); exit(1); }
#define ok(x) do { if ((long)(x) < 0) die(#x); } while (0)

static void null(long n) { LOOP syscall(SYS_getppid); }
static void user(long n) { volatile long x = 0; LOOP x += i; }
static void clock_(long n) { struct timespec t; LOOP syscall(SYS_clock_gettime, CLOCK_MONOTONIC, &t); }
static void read1(long n) { LOOP ok(read(zero, buf, 1)); }
static void write1(long n) { LOOP ok(write(null_, buf, 1)); }
static void read4k(long n) { LOOP ok(pread(file, buf, 4096, 0)); }
static void read64k(long n) { LOOP ok(pread(file, buf, 65536, 0)); }
static void stat_(long n) { struct stat s; LOOP ok(stat("/usr/bin", &s)); }
static void fstat_(long n) { struct stat s; LOOP ok(fstat(file, &s)); }
static void open_(long n) { LOOP { int f; ok(f = open("/usr/bin", O_RDONLY)); close(f); } }
static void openat_(long n) { LOOP access("/usr/lib/nothing/here", R_OK); }
static void create(long n) { LOOP { int f; ok(f = open("/tmp/bench.new", O_RDWR | O_CREAT, 0600)); ok(write(f, buf, 100)); close(f); unlink("/tmp/bench.new"); } }

static void pipe1(long n) { LOOP { ok(write(P[1], buf, 1)); ok(read(P[0], buf2, 1)); } }
static void pipe64k(long n) { LOOP { ok(write(P[1], buf, 65536)); for (long k = 0, r; k < 65536; k += r) ok(r = read(P[0], buf2, 65536)); } }
static void sock(long n, int size) { LOOP { ok(write(S[1], buf, size)); ok(read(S[0], buf2, size)); } }
static void sock32(long n) { sock(n, 32); }		/* an X11 request */
static void sock4k(long n) { sock(n, 4096); }
static void sockmsg(long n)				/* what a Wayland client does: sendmsg with a descriptor, recvmsg */
{
	LOOP {
		union { char b[CMSG_SPACE(sizeof(int))]; struct cmsghdr h; } c = { 0 };
		struct iovec v = { buf, 128 };
		struct msghdr m = { .msg_iov = &v, .msg_iovlen = 1, .msg_control = &c, .msg_controllen = sizeof(c) };
		struct cmsghdr *h = CMSG_FIRSTHDR(&m);

		h->cmsg_len = CMSG_LEN(sizeof(int)); h->cmsg_level = SOL_SOCKET; h->cmsg_type = SCM_RIGHTS;
		memcpy(CMSG_DATA(h), &null_, sizeof(int));
		ok(sendmsg(S[1], &m, MSG_NOSIGNAL));
		m.msg_controllen = sizeof(c);
		ok(recvmsg(S[0], &m, MSG_CMSG_CLOEXEC));
		close(*(int *)CMSG_DATA(CMSG_FIRSTHDR(&m)));
	}
}

/* a partner in another process or thread: with(f, g, ...) runs g there until it is killed */
static void echo_pipe(void) { char b[16]; while (read(P[0], b, 1) == 1) if (write(Q[1], b, 1) != 1) break; }
static void ping(long n) { LOOP { ok(write(P[1], buf, 1)); ok(read(Q[0], buf2, 1)); } }
static void echo_sock(void) { static char b[65536]; long r; while ((r = read(S[0], b, sizeof(b))) > 0) if (write(S[0], b, r) != r) break; }
static void sping(long n, int size) { LOOP { ok(write(S[1], buf, size)); for (long k = 0, r; k < size; k += r) ok(r = read(S[1], buf2, size)); } }
static void sping32(long n) { sping(n, 32); }
static void sping4k(long n) { sping(n, 4096); }
static void echo_epoll(void)				/* a server: epoll_wait, read, write */
{
	struct epoll_event e;
	int q = epoll_create1(0);

	e.events = EPOLLIN; e.data.fd = S[0]; epoll_ctl(q, EPOLL_CTL_ADD, S[0], &e);
	for (;;) if (epoll_wait(q, &e, 1, -1) == 1) { long r = read(S[0], buf, 65536); if (r <= 0 || write(S[0], buf, r) != r) break; }
}
static void spoll32(long n)				/* an X11 client: poll, read */
{
	LOOP {
		struct pollfd p = { S[1], POLLIN };

		ok(write(S[1], buf, 32)); ok(poll(&p, 1, -1)); ok(read(S[1], buf2, 32));
	}
}
static void yielder(void) { for (;;) sched_yield(); }
static void yield(long n) { LOOP sched_yield(); }

static volatile int *word;
static void fwait(int v) { while (*word != v) syscall(SYS_futex, word, FUTEX_WAIT, !v, 0, 0, 0); }
static void fset(int v) { *word = v; syscall(SYS_futex, word, FUTEX_WAKE, 1, 0, 0, 0); }
static void futexer(void) { for (;;) { fwait(1); fset(0); } }
static void futex_(long n) { LOOP { fset(1); fwait(0); } }
static void futexwake(long n) { static int w; LOOP syscall(SYS_futex, &w, FUTEX_WAKE_PRIVATE, 1, 0, 0, 0); }

static void fork_(long n) { LOOP { int p = fork(); if (!p) _exit(0); ok(p); waitpid(p, 0, 0); } }
static void vfork_(long n) { LOOP { int p = vfork(); if (!p) _exit(0); ok(p); waitpid(p, 0, 0); } }
static void run(long n, char *const *a, int v) { LOOP { int p = v ? vfork() : fork(); if (!p) { execv(a[0], a); _exit(1); } ok(p); int s; waitpid(p, &s, 0); if (s) die(a[0]); } }
static void exec_static(long n) { char *a[] = { self, "exit", 0 }; run(n, a, 1); }
static void exec_true(long n) { char *a[] = { "/bin/true", 0 }; run(n, a, 0); }
static void exec_sh(long n) { char *a[] = { "/bin/sh", "-c", ":", 0 }; run(n, a, 0); }
static void *nothing(void *a) { return a; }
static void thread(long n) { LOOP { pthread_t t; if (pthread_create(&t, 0, nothing, 0)) die("pthread_create"); pthread_join(t, 0); } }

#define PAGES 256
static void fault(long n)				/* per page */
{
	for (long i = 0; i < n; i += PAGES) {
		char *p = mmap(0, PAGES * 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
		for (int k = 0; k < PAGES; k++) p[k * 4096] = 1;
		munmap(p, PAGES * 4096);
	}
}
static void filefault(long n)
{
	for (long i = 0; i < n; i += PAGES) {
		volatile char *p = mmap(0, PAGES * 4096, PROT_READ, MAP_PRIVATE, file, 0);
		if (p == MAP_FAILED) die("mmap");
		for (int k = 0; k < PAGES; k++) (void)p[k * 4096];
		munmap((void *)p, PAGES * 4096);
	}
}
static void cow(long n)
{
	for (long i = 0; i < n; i += PAGES) {
		volatile char *p = mmap(0, PAGES * 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE, file, 0);
		for (int k = 0; k < PAGES; k++) p[k * 4096] = 1;
		munmap((void *)p, PAGES * 4096);
	}
}
static void mmap_(long n) { LOOP { char *p = mmap(0, 65536, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); p[0] = 1; munmap(p, 65536); } }
static void mprot(long n) { static char *p; if (!p) { p = mmap(0, 65536, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); memset(p, 1, 65536); } LOOP { mprotect(p + 4096, 4096, PROT_READ); mprotect(p + 4096, 4096, PROT_READ | PROT_WRITE); } }
static void brk_(long n) { long b = syscall(SYS_brk, 0); LOOP { if (syscall(SYS_brk, b + 65536) != b + 65536) die("brk"); syscall(SYS_brk, b); } }	/* musl has no brk() */

static void epoll100(long n) { struct epoll_event e[8]; LOOP ok(epoll_wait(ep, e, 8, 0)); }
static struct pollfd many[100];
static void poll100(long n) { LOOP ok(poll(many, 100, 0)); }
static void event(long n) { static int f; long v = 1; if (!f) f = eventfd(0, 0); LOOP { ok(write(f, &v, 8)); ok(read(f, &v, 8)); } }

static volatile long hits;
static void on(int s) { hits++; }
static void sigact(long n) { struct sigaction a = { .sa_handler = on }; LOOP sigaction(SIGUSR2, &a, 0); }
static void sigblock_(long n) { sigset_t s, o; sigemptyset(&s); sigaddset(&s, SIGUSR2); LOOP { sigprocmask(SIG_BLOCK, &s, &o); sigprocmask(SIG_SETMASK, &o, 0); } }
static void sigsend(long n) { int p = getpid(); signal(SIGUSR1, on); LOOP kill(p, SIGUSR1); }
static void sigsegv_(int s, siginfo_t *i, void *c) { mprotect((void *)((long)i->si_addr & ~4095), 4096, PROT_READ | PROT_WRITE); }
static void sigfault(long n)				/* as garbage collectors and Wine do */
{
	static char *p;
	struct sigaction a = { .sa_sigaction = sigsegv_, .sa_flags = SA_SIGINFO };

	if (!p) p = mmap(0, 4096, PROT_READ, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	sigaction(SIGSEGV, &a, 0);
	LOOP { mprotect(p, 4096, PROT_READ); *(volatile char *)p = 1; }
}
static void timerset(long n) { static int f; struct itimerspec t = { .it_value = { 100, 0 } }; if (!f) f = timerfd_create(CLOCK_MONOTONIC, 0); LOOP { t.it_value.tv_nsec = i % 1000; ok(timerfd_settime(f, 0, &t, 0)); } }
static void sleep1(long n) { struct timespec t = { 0, 1000 }; LOOP nanosleep(&t, 0); }
static void polltime(long n) { static int f[2]; if (!f[1]) ok(pipe(f)); struct pollfd p = { f[0], POLLIN }; LOOP poll(&p, 1, 1); }	/* 1 ms */

static const struct { const char *name; void (*f)(long); void (*with)(void); char what; const char *text; } tests[] = {
	{ "user", user, 0, 0, "a loop of 4 instructions" },
	{ "null", null, 0, 0, "getppid()" },
	{ "clock", clock_, 0, 0, "clock_gettime()" },
	{ "read1", read1, 0, 0, "read 1 byte of /dev/zero" },
	{ "write1", write1, 0, 0, "write 1 byte to /dev/null" },
	{ "read4k", read4k, 0, 0, "read 4 KB of a file" },
	{ "read64k", read64k, 0, 0, "read 64 KB of a file" },
	{ "stat", stat_, 0, 0, "stat()" },
	{ "fstat", fstat_, 0, 0, "fstat()" },
	{ "open", open_, 0, 0, "open(), close()" },
	{ "noent", openat_, 0, 0, "access() of a file that is not there" },
	{ "create", create, 0, 0, "make, write, close, delete a file" },
	{ "pipe1", pipe1, 0, 0, "1 byte through a pipe, one process" },
	{ "pipe64k", pipe64k, 0, 0, "64 KB through a pipe, one process" },
	{ "sock32", sock32, 0, 0, "32 bytes through a Unix socket" },
	{ "sock4k", sock4k, 0, 0, "4 KB through a Unix socket" },
	{ "sockmsg", sockmsg, 0, 0, "128 bytes and a descriptor with sendmsg()" },
	{ "event", event, 0, 0, "eventfd: write, read" },
	{ "ping", ping, echo_pipe, 'p', "1 byte there and back, two processes, pipes" },
	{ "tping", ping, echo_pipe, 't', "the same between threads" },
	{ "sping32", sping32, echo_sock, 'p', "32 bytes there and back, socket" },
	{ "sping4k", sping4k, echo_sock, 'p', "4 KB there and back, socket" },
	{ "spoll32", spoll32, echo_epoll, 'p', "32 bytes, poll() here and epoll_wait() there" },
	{ "yield", yield, yielder, 'p', "sched_yield(), two processes" },
	{ "futex", futex_, futexer, 't', "futex handed over and back, threads" },
	{ "fwake", futexwake, 0, 0, "futex wake, nobody waits" },
	{ "fork", fork_, 0, 0, "fork(), exit, wait" },
	{ "vfork", vfork_, 0, 0, "vfork(), exit, wait" },
	{ "thread", thread, 0, 0, "pthread_create(), join" },
	{ "execst", exec_static, 0, 0, "vfork(), exec of a static program" },
	{ "exec", exec_true, 0, 0, "fork(), exec /bin/true" },
	{ "sh", exec_sh, 0, 0, "fork(), sh -c :" },
	{ "fault", fault, 0, 0, "a page of new memory" },
	{ "ffault", filefault, 0, 0, "a page of a mapped file" },
	{ "cow", cow, 0, 0, "a private copy of a page of a file" },
	{ "mmap", mmap_, 0, 0, "mmap(), one page, munmap()" },
	{ "mprot", mprot, 0, 0, "mprotect() twice" },
	{ "brk", brk_, 0, 0, "brk() twice" },
	{ "epoll", epoll100, 0, 0, "epoll_wait(), 100 pipes, one ready" },
	{ "poll", poll100, 0, 0, "poll(), 100 pipes" },
	{ "sigact", sigact, 0, 0, "sigaction()" },
	{ "sigmask", sigblock_, 0, 0, "sigprocmask() twice" },
	{ "signal", sigsend, 0, 0, "a signal to itself, handled" },
	{ "sigsegv", sigfault, 0, 0, "write to a protected page, handled" },
	{ "timer", timerset, 0, 0, "timerfd_settime()" },
	{ "sleep", sleep1, 0, 0, "nanosleep() of 1 us" },
	{ "poll1ms", polltime, 0, 0, "poll() for 1 ms" },
};

static void *partner(void *f) { ((void (*)(void))f)(); return 0; }

int main(int argc, char **argv)
{
	double ms = 100;
	int a = 1, k;

	self = argv[0];
	if (argc > 1 && !strcmp(argv[1], "exit"))
		return 0;
	if (argc > 1 && atof(argv[1]) > 0)
		ms = atof(argv[a++]);
	zero = open("/dev/zero", O_RDONLY); null_ = open("/dev/null", O_WRONLY);
	ok(file = open("/tmp/bench.file", O_RDWR | O_CREAT | O_TRUNC, 0600));
	memset(buf, 1, sizeof(buf)); memset(buf2, 1, sizeof(buf2)); ok(write(file, buf, sizeof(buf))); unlink("/tmp/bench.file");
	ep = epoll_create1(EPOLL_CLOEXEC);
	word = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
	for (k = 0; k < 100; k++) {
		struct epoll_event e = { .events = EPOLLIN };
		int f[2];

		ok(pipe2(f, O_CLOEXEC)); ok(epoll_ctl(ep, EPOLL_CTL_ADD, f[0], &e)); many[k] = (struct pollfd){ f[0], POLLIN };
		if (k == 50) ok(write(f[1], "x", 1));
	}
	for (int t = 0; t < N(tests); t++) {
		double best = 1e30, d;
		long n = 1;

		for (k = a; k < argc && strcmp(argv[k], tests[t].name); k++) ;
		if (a < argc && k == argc)
			continue;
		ok(pipe2(P, O_CLOEXEC)); ok(pipe2(Q, O_CLOEXEC)); ok(socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, S));
		*word = 0; child = 0;
		fflush(stdout);
		if (tests[t].what == 'p') {
			child = fork();
			if (!child) { partner(tests[t].with); _exit(0); }
		} else if (tests[t].what == 't') {
			pthread_t th;
			pthread_create(&th, 0, partner, tests[t].with);
		}
		for (;;) {			/* warm up, and find out how many */
			double b = now();
			tests[t].f(n); d = now() - b;
			if (d > ms * 1e5) break;
			n *= 2;
		}
		n = n * (ms * 1e6 / 5) / d + 1;
		for (k = 0; k < 5; k++) {
			double b = now();
			tests[t].f(n); d = (now() - b) / n;
			if (strcmp(tests[t].name, "fault") == 0 || strcmp(tests[t].name, "ffault") == 0 || strcmp(tests[t].name, "cow") == 0) d = d * n / ((n + PAGES - 1) / PAGES * PAGES);
			if (d < best) best = d;
		}
		printf("%-8s %9.0f ns  %s\n", tests[t].name, best, tests[t].text);
		if (child) { kill(child, SIGKILL); waitpid(child, 0, 0); }
		if (tests[t].what != 't') for (k = 0; k < 2; k++) { close(P[k]); close(Q[k]); close(S[k]); }
	}
	fflush(stdout);
	_exit(0);
}
