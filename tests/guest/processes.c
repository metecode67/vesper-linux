/* several processes that share files, fork, map, write code and talk through pipes: address spaces must stay apart */
#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <unistd.h>
static unsigned rs; static unsigned rn(unsigned n) { rs = rs * 1103515245 + 12345; return (rs >> 8) % n; }
int main(int c, char **v)
{
	int np = 9, k, rounds = c > 1 ? atoi(v[1]) : 4000, bad = 0, st; int p[16][2]; unsigned *sh = mmap(0, 65536, 3, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
	for (k = 0; k < np; k++) pipe(p[k]);
	for (k = 0; k < np; k++) if (!fork()) {
		unsigned char *m = mmap((void *)0x30000000, 1 << 20, 7, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0); unsigned t, val[256] = {0}; int r, e = 0, code = 0; rs = k * 7919 + 1;
		int (*f)(void) = (void *)(m + 0x80000);
		for (r = 0; r < rounds; r++) {
			unsigned i = rn(256); if (val[i] != *(unsigned *)(m + i * 2048)) { e++; if (e < 4) printf("proc %d round %d slot %u: %x, want %x\n", k, r, i, *(unsigned *)(m + i * 2048), val[i]); }
			val[i] = rs ^ k << 28; *(unsigned *)(m + i * 2048) = val[i];
			if (r % 7 == 0) { code = rs & 0xffffff; unsigned char b[6] = { 0xb8, code, code >> 8, code >> 16, 0, 0xc3 }; memcpy((void *)f, b, 6); }
			if (code && f() != code) { e++; if (e < 4) printf("proc %d round %d: code returns %x, want %x\n", k, r, f(), code); }
			if (r % 41 == 0) { i = rn(200); munmap(m + (i & ~1) * 2048, 4096); mmap(m + (i & ~1) * 2048, 4096, 7, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0); val[i & ~1] = val[i | 1] = 0; }
			if (r % 97 == 0) { pid_t q = fork(); if (!q) { for (t = 0; t < 256; t++) { if (*(unsigned *)(m + t * 2048) != val[t]) _exit(1); *(unsigned *)(m + t * 2048) = 0xdead; } _exit(0); } waitpid(q, &st, 0); if (st) { e++; if (e < 4) printf("proc %d: child saw something else\n", k); } }
			__atomic_add_fetch(&sh[k * 64], 1, __ATOMIC_SEQ_CST);
			write(p[(k + 1) % np][1], "x", 1); read(p[k][0], &t, 1);
		}
		_exit(e != 0);
	}
	for (k = 0; k < np; k++) { wait(&st); bad += st != 0; }
	for (k = 0; k < np; k++) bad += sh[k * 64] != (unsigned)rounds;
	printf("address spaces: %d bad of %d processes, %d rounds\n", bad, np, rounds); return bad;
}
