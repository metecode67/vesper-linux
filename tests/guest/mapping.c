#include <sys/mman.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <signal.h>
#include <setjmp.h>
#include <unistd.h>
#include <sys/wait.h>
/* maps, unmaps, protects and rewrites code and data at the same addresses and checks each access */
#define N 600
static unsigned char *base; static int state[N], val[N]; static sigjmp_buf jb;
static void segv(int s) { siglongjmp(jb, 1); }
static int rd(volatile unsigned *p, unsigned *v) { if (sigsetjmp(jb, 1)) return 0; *v = *p; return 1; }
static int wr(volatile unsigned *p, unsigned v) { if (sigsetjmp(jb, 1)) return 0; *p = v; return 1; }
static int run(void *p, unsigned *v) { if (sigsetjmp(jb, 1)) return 0; *v = ((unsigned (*)(void))p)(); return 1; }
int main(int c, char **a)
{
	unsigned seed = c > 1 ? atoi(a[1]) : 1, n = c > 2 ? atoi(a[2]) : 40000, bad = 0, k;
	signal(SIGSEGV, segv); signal(SIGBUS, segv);
	base = mmap(0, N * 4096, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
	/* 0 none, 1 rw data, 2 ro data, 3 rwx code */
	for (k = 0; k < n; k++) {
		unsigned r = (seed = seed * 1103515245 + 12345) >> 8, i = r % N, len = (r >> 12) % 40 ? 1 + (r >> 10) % 4 : 1 + r % 500, op = (seed = seed * 1103515245 + 12345) >> 9 & 15, j, v;
		if (i + len > N) len = N - i;
		unsigned char *p = base + i * 4096;
		if (op < 2) { mmap(p, len * 4096, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED | MAP_NORESERVE, -1, 0); for (j = 0; j < len; j++) state[i + j] = 0; }
		else if (op < 4) { munmap(p, len * 4096); for (j = 0; j < len; j++) state[i + j] = 0; }
		else if (op < 7) { mmap(p, len * 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0); for (j = 0; j < len; j++) state[i + j] = 1, val[i + j] = k + j, *(unsigned *)(p + j * 4096) = k + j; }
		else if (op < 10) { mmap(p, len * 4096, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0); for (j = 0; j < len; j++) { unsigned char *q = p + j * 4096; state[i + j] = 3; val[i + j] = k + j; q[0] = 0xb8; *(unsigned *)(q + 1) = k + j; q[5] = 0xc3; } }
		else if (op == 10) { for (j = 0; j < len && state[i + j] == 1; j++) state[i + j] = 2; if (j) mprotect(p, j * 4096, PROT_READ); }
		else if (op == 11 && r % 97 == 0) { int st; pid_t f = fork(); if (!f) { for (j = 0; j < N; j++) if (state[j] == 1) *(unsigned *)(base + j * 4096) = 0; else if (state[j] == 3) *(unsigned *)(base + j * 4096 + 1) = 0; _exit(0); } waitpid(f, &st, 0); }
		for (j = 0; j < 12; j++) {
			unsigned t = (seed = seed * 1103515245 + 12345) >> 10; int rep; i = t % N; p = base + i * 4096;
			switch (state[i]) {
			case 0: if (rd((void *)p, &v)) bad++, printf("%u: page %u readable\n", k, i); break;
			case 1: if (!rd((void *)p, &v) || v != val[i]) bad++, printf("%u: rw page %u is %u not %u\n", k, i, v, val[i]); if (!wr((void *)p, ++val[i])) bad++, printf("%u: page %u not writable\n", k, i); break;
			case 2: if (!rd((void *)p, &v) || v != val[i]) bad++, printf("%u: ro page %u is %u not %u\n", k, i, v, val[i]); if (wr((void *)p, 5)) bad++, printf("%u: page %u writable\n", k, i); break;
			case 3: for (rep = t >> 20 & 1 ? 200 : 1; rep--;) if (!run(p, &v) || v != val[i]) { bad++, printf("%u: code page %u gave %u not %u\n", k, i, v, val[i]); break; }
				if (t >> 21 & 1) *(unsigned *)(p + 1) = ++val[i]; break;
			}
			if (bad > 10) return 1;
		}
	}
	printf("memory test: %u steps, %u errors\n", k, bad); return bad != 0;
}
