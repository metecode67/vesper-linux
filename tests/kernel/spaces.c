// Many processes use the same addresses for different things, and look whether each still sees its own memory: spaces SECONDS.
// The emulator keeps what it knows about an address space while others run (x86_ctx_switch()), so every change by the
// process itself, by fork() and by other processes has to reach that, too.  Runs on a real processor as well.
#define _GNU_SOURCE
#include <fcntl.h>
#include <sched.h>
#include <setjmp.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/uio.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define PROCS 18			/* more than the emulator remembers */
#define PAGES 2600			/* more than its TLB has entries */
#define AT ((char *)0x200000000)
#define CODE ((char *)0x210000000)
#define SHARED ((char *)0x220000000)
enum { NONE, RO, RW };
static unsigned want[PAGES], seed;
static char mode[PAGES];
static int me;
static sigjmp_buf out;

static unsigned rnd(unsigned n) { seed = seed * 1103515245 + 12345; return (seed >> 8) % n; }
static void bad(const char *what, long page, unsigned is, unsigned should)
{
	char s[200];

	(void)!write(1, s, snprintf(s, sizeof(s), "FAIL process %d, %s: page %ld has %x, not %x\n", me, what, page, is, should));
	_exit(1);
}
static void segv(int s) { siglongjmp(out, s); }
#define ok(x) do { if ((long)(x) == -1) { perror(#x); _exit(1); } } while (0)
static unsigned *word(int p) { return (unsigned *)(AT + p * 4096L + (p * 68 & 4092)); }

static void look(const char *what, int p)
{
	volatile unsigned *w = word(p);

	if (sigsetjmp(out, 1)) {
		if (mode[p] != NONE) bad(what, p, 0xdead, want[p]);
		return;
	}
	if (*w != want[p] || mode[p] == NONE) bad(what, p, *w, want[p]);
}
static void set(const char *what, int p)
{
	unsigned v = rnd(1 << 24) << 8 | me;

	if (sigsetjmp(out, 1)) {
		if (mode[p] == RW) bad(what, p, 0xdead, v);
		return;
	}
	*(volatile unsigned *)word(p) = v;
	if (mode[p] != RW) bad("write to a protected page", p, v, want[p]);
	want[p] = v;
}
static void look_all(const char *what) { for (int p = 0; p < PAGES; p++) look(what, p); }
static void tell(int f) { ok(write(f, "x", 1)); }
static void hear(int f) { char c; if (read(f, &c, 1) != 1) _exit(1); }

/* the child must see what was there at fork(), the parent only its own writes */
static void forks(void)
{
	int a[2], b[2], p, s;
	unsigned v = rnd(1 << 30), old;

	for (int k = 0; k < 40; k++) set("before fork", rnd(PAGES));
	ok(pipe(a)); ok(pipe(b));
	ok(p = fork());
	if (!p) {
		int k = rnd(PAGES);

		hear(a[0]);
		look_all("child after fork");
		for (int i = 0; i < 40; i++) set("child", rnd(PAGES));
		look_all("child's own");
		mode[k] = RW; ok(mmap(AT + k * 4096L, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0));
		want[k] = 0; look("new page of child", k);
		ok(write(b[1], &k, sizeof(k)));
		hear(a[0]);				/* now the parent has written to it */
		want[k] = v; look("written by the parent", k);
		_exit(0);
	}
	for (int k = 0; k < 60; k++) set("parent", rnd(PAGES));
	tell(a[1]);
	if (read(b[0], &s, sizeof(s)) != sizeof(s)) bad("child gone", 0, 0, 0);
	look_all("parent after fork");
	{
		struct iovec l = { &v, 4 }, r = { word(s), 4 };

		old = want[s];
		if (process_vm_writev(p, &l, 1, &r, 1, 0) != 4) { perror("process_vm_writev"); _exit(1); }
		if (mode[s] != NONE) { want[s] = old; look("parent", s); }
	}
	tell(a[1]);
	ok(waitpid(p, &s, 0));
	if (s) bad("child", 0, s, 0);
	close(a[0]); close(a[1]); close(b[0]); close(b[1]);
}

static void put(char *at, unsigned v) { char c[6] = { 0xb8, v, v >> 8, v >> 16, v >> 24, 0xc3 }; memcpy(at, c, 6); }
/* one process writes the code that another runs, and takes the file away that both have mapped */
static void share(void)
{
	int f = memfd_create("s", 0), a[2], b[2], p, s, n = 3 + rnd(60);

	ok(f); ok(ftruncate(f, 65536)); ok(pipe(a)); ok(pipe(b));
	ok(mmap(SHARED, 65536, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_SHARED | MAP_FIXED, f, 0));
	ok(p = fork());
	for (int k = 0; k < n; k++) {
		char *at = SHARED + k % 16 * 4096;

		if (p) {
			put(at + 64, k * 77 + me); put(CODE, k);
			tell(a[1]); hear(b[0]);
			if (*(unsigned *)(at + 128) != k + 5) bad("written by the child", k % 16, *(unsigned *)(at + 128), k + 5);
		} else {
			unsigned is;

			hear(a[0]);
			is = ((unsigned (*)(void))(at + 64))();
			if (is != k * 77 + me) bad("code of another process", k, is, k * 77 + me);
			*(unsigned *)(at + 128) = k + 5;
			tell(b[1]);
		}
		if (k % 8 == 7) {
			if (p) { ok(ftruncate(f, 0)); ok(ftruncate(f, 65536)); tell(a[1]); hear(b[0]); }
			else { hear(a[0]); for (int i = 0; i < 16; i++) if (*(unsigned *)(SHARED + i * 4096 + 128)) bad("file is gone", i, *(unsigned *)(SHARED + i * 4096 + 128), 0); tell(b[1]); }
		}
	}
	if (!p) _exit(0);
	ok(waitpid(p, &s, 0));
	if (s) bad("child", 1, s, 0);
	close(f); close(a[0]); close(a[1]); close(b[0]); close(b[1]);
}

static void process(time_t end)
{
	long round = 0;

	seed = me * 7919 + 1;
	signal(SIGSEGV, segv); signal(SIGBUS, segv);
	ok(mmap(AT, PAGES * 4096L, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0));
	ok(mmap(CODE, 8192, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0));
	memset(mode, RW, sizeof(mode));
	for (int p = 0; p < PAGES; p++) set("first", p);
	while (time(0) < end) {
		int p = rnd(PAGES), n = 1 + rnd(rnd(4) ? 8 : 600), k;
		char *at = AT + p * 4096L;

		if (n > PAGES - p) n = PAGES - p;
		switch (rnd(12)) {
		case 0: ok(mprotect(at, n * 4096L, PROT_READ)); for (k = p; k < p + n; k++) mode[k] = RO; break;
		case 1: case 2: ok(mprotect(at, n * 4096L, PROT_READ | PROT_WRITE)); for (k = p; k < p + n; k++) mode[k] = RW; break;
		case 3: ok(mprotect(at, n * 4096L, PROT_NONE)); for (k = p; k < p + n; k++) mode[k] = NONE; break;
		case 4:
			ok(munmap(at, n * 4096L));
			ok(mmap(at, n * 4096L, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0));
			for (k = p; k < p + n; k++) mode[k] = RW, want[k] = 0;
			break;
		case 5: ok(madvise(at, n * 4096L, MADV_DONTNEED)); for (k = p; k < p + n; k++) want[k] = 0; break;
		case 6: {
			if (n > 200) n = 200;
			if (p + 2 * n >= PAGES) break;
			ok(mprotect(at, 2 * n * 4096L, PROT_READ | PROT_WRITE)); for (k = p; k < p + 2 * n; k++) mode[k] = RW;
			ok(mremap(at, n * 4096L, n * 4096L, MREMAP_MAYMOVE | MREMAP_FIXED, at + n * 4096L));
			ok(mmap(at, n * 4096L, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0));
			for (k = p; k < p + n; k++) {		/* the word is at another place of each page */
				unsigned was = *(unsigned *)((char *)word(k) + n * 4096L);

				if (was != want[k]) bad("moved", k, was, want[k]);
				want[k] = 0; want[k + n] = *word(k + n);
			}
			break;
		}
		case 7: if (!rnd(6)) forks(); break;
		case 8: if (!rnd(4)) share(); break;
		case 9: {
			unsigned v = rnd(1 << 30), is;

			for (k = 0; k < 5; k++) {
				put(CODE + 4090, v + k); is = ((unsigned (*)(void))(CODE + 4090))();	/* across two pages */
				if (is != v + k) bad("code", 0, is, v + k);
				sched_yield();
			}
			break;
		}
		default: sched_yield(); break;
		}
		for (k = p; k < p + n && k < PAGES; k += 1 + rnd(9)) { look("after a change", k); if (rnd(2)) set("after a change", k); look("just written", k); }
		if (++round % 64 == 0) look_all("all");
		if (round % 3 == 0) sched_yield();
	}
	look_all("the end");
	_exit(0);
}
int main(int argc, char **argv)
{
	time_t end = time(0) + (argc > 1 ? atoi(argv[1]) : 10);
	int s, bad = 0;

	for (me = 1; me <= PROCS; me++)
		if (!fork()) process(end);
	while (wait(&s) > 0) bad += !!s;
	puts(bad ? "memory is mixed up" : "all good");
	return !!bad;
}
