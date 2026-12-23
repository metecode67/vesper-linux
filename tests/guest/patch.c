/*
 * Code that changes while it is in use, as compilers inside programs do it:
 * constants and call targets are patched, functions are written next to others
 * that run, data lives between them.  Prints the same on every x86_64.
 */
#define _GNU_SOURCE
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <unistd.h>

typedef int (*fn)(int);
static uint8_t *area;
#define N 400
static uint32_t rnd = 1;
static uint32_t next(void) { return rnd = rnd * 1103515245 + 12345, rnd >> 8; }

/* lea eax, [rdi + imm]; add dword [rip + counter], 1; ret, with the counter right behind */
static void make(uint8_t *p, int imm)
{
	static const uint8_t c[] = { 0x8d, 0x87, 0, 0, 0, 0, 0x83, 0x05, 1, 0, 0, 0, 1, 0xc3 };

	memcpy(p, c, sizeof(c));
	memcpy(p + 2, &imm, 4);
	memset(p + 14, 0, 4);
}
/* mov ebx, imm; loop: call f; dec ebx; jnz loop, in a frame */
static void caller(uint8_t *p, uint8_t *f, int n)
{
	static const uint8_t c[] = { 0x53, 0x89, 0xf8, 0xbb, 0, 0, 0, 0, 0x89, 0xc7, 0xe8, 0, 0, 0, 0, 0xff, 0xcb, 0x75, 0xf5, 0x5b, 0xc3 };
	int32_t d = f - (p + 15);

	memcpy(p, c, sizeof(c));
	memcpy(p + 4, &n, 4);
	memcpy(p + 11, &d, 4);
}
static void work(const char *who)
{
	uint8_t *f[N], *c = area + 60000;
	uint64_t sum = 0;
	int imm[N], i, k, r;

	for (i = 0; i < N; i++) {
		f[i] = area + i * 32 + (i % 7);
		make(f[i], imm[i] = i);
	}
	caller(c, f[0], 200);
	for (r = 0; r < 30000; r++) {
		i = next() % N;
		k = next() % 100;
		if (k < 8) {				/* another constant */
			imm[i] = next() & 0xffff;
			memcpy(f[i] + 2, &imm[i], 4);
		} else if (k < 11) {			/* all of it, somewhere in the gap */
			make(f[i], imm[i]);
		} else if (k < 14) {			/* another target for the call in the loop */
			int32_t d = f[i] - (c + 15);

			memcpy(c + 11, &d, 4);
		} else if (k < 20) {
			sum += ((fn)c)(r);
		} else {
			int got = ((fn)f[i])(r);

			if (got != r + imm[i]) {
				printf("%s: round %d: %d instead of %d\n", who, r, got, r + imm[i]);
				exit(1);
			}
			sum += got;
		}
		sum = sum * 31 + r;
	}
	for (i = 0; i < N; i++)
		sum = sum * 31 + *(uint32_t *)(f[i] + 14);
	printf("%s %016llx\n", who, (unsigned long long)sum);
	fflush(stdout);
}
int main(void)
{
	uint8_t *self;
	int k, n = 0;

	area = mmap(0, 1 << 17, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	work("one");
	for (k = 0; k < 3; k++)			/* copies of the same pages, changed separately */
		if (!fork()) {
			rnd = k + 7;
			work(k == 0 ? "first" : k == 1 ? "second" : "third");
			_exit(0);
		} else {
			wait(NULL);
		}
	/* a function that changes its own next instruction: mov byte [rip + 1], imm8; mov eax, imm32; ret */
	self = area + 80000;
	memcpy(self, "\xc6\x05\x01\x00\x00\x00\x05\xb8\x00\x00\x00\x00\xc3", 13);
	for (k = 0; k < 5000; k++) {
		self[6] = k;
		n += ((int (*)(void))self)() == (k & 255);
	}
	printf("own %d\n", n);
	return 0;
}
