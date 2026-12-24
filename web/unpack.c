/*
 * Unpacking in workers of the page (web/unpack.js): xz, by the kernel's own decoder, and the SHA-256 of what comes out.
 * tools/mkhtml.js compiles this to a module of its own.
 */
#include "unpack/xz_config.h"
#define XZ_DEC_ANY_CHECK		/* we have a better one than those it does not know */
typedef uint8_t u8;
typedef uint32_t u32;
typedef uint64_t u64;
#define EXPORT(name) __attribute__((export_name(#name)))

/* memory: everything belongs to one archive, and is free again when the next one starts */
extern u8 __heap_base;
static u8 *heap;
void *get(size_t n)
{
	u8 *p = heap;
	u32 have = __builtin_wasm_memory_size(0), need;

	heap += (n + 15) & ~15;
	need = ((u32)heap + 65535) >> 16;
	return need > have && __builtin_wasm_memory_grow(0, need - have) == -1 ? NULL : p;
}
int memcmp(const void *a, const void *b, size_t n)
{
	const u8 *x = a, *y = b;

	for (; n; n--, x++, y++)
		if (*x != *y)
			return *x - *y;
	return 0;
}
#define STATIC static
#include "xz_crc32.c"
#include "xz_dec_stream.c"
#include "xz_dec_lzma2.c"
#include "xz_dec_bcj.c"

/* SHA-256 (FIPS 180-4) */
static u32 h[8], n_block;
static u64 n_all;
static u8 block[64];
static const u32 K[64] = {
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
	0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
	0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2 };
#define R(x, n) ((x) >> (n) | (x) << (32 - (n)))
static void rounds(const u8 *p)
{
	u32 w[16], a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], k = h[7], t, u;
	int i;

	for (i = 0; i < 64; i++) {
		if (i < 16) {
			w[i] = get_unaligned_be32(p + i * 4);
		} else {
			t = w[(i + 1) & 15];
			u = w[(i + 14) & 15];
			w[i & 15] += (R(t, 7) ^ R(t, 18) ^ t >> 3) + w[(i + 9) & 15] + (R(u, 17) ^ R(u, 19) ^ u >> 10);
		}
		t = k + (R(e, 6) ^ R(e, 11) ^ R(e, 25)) + (g ^ (e & (f ^ g))) + K[i] + w[i & 15];
		u = (R(a, 2) ^ R(a, 13) ^ R(a, 22)) + ((a & b) | (c & (a | b)));
		k = g; g = f; f = e; e = d + t; d = c; c = b; b = a; a = t + u;
	}
	h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += k;
}
static void sha(const u8 *p, u32 n)
{
	n_all += n;
	while (n) {
		u32 k = min(n, 64 - n_block);

		if (k == 64) {
			rounds(p);
		} else {
			memcpy(block + n_block, p, k);
			n_block += k;
			if (n_block == 64) {
				rounds(block);
				n_block = 0;
			}
		}
		p += k;
		n -= k;
	}
}

#define IN 65536
#define OUT (1 << 20)
static u8 in[IN], out[OUT], digest[32];
static struct xz_dec *xz;
static struct xz_buf b;
EXPORT(at) u8 *at(int what) { return what == 0 ? in : what == 1 ? out : digest; }
EXPORT(start) int start(void)
{
	static const u32 first[8] = { 0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19 };

	heap = &__heap_base;
	n_block = n_all = 0;
	memcpy(h, first, sizeof(h));
	xz_crc32_init();
	b = (struct xz_buf){ .in = in, .out = out, .out_size = OUT };
	xz = xz_dec_init(XZ_DYNALLOC, 256 << 20);
	return !!xz;
}
EXPORT(more) void more(u32 n)		/* new bytes are in `in` */
{
	b.in_pos = 0;
	b.in_size = n;
}
/* -> 0: more please, 1: out is full, 2: this was the end, -1: damaged */
EXPORT(run) int run(void)
{
	enum xz_ret r;

	if (b.out_pos == OUT)
		b.out_pos = 0;
	do
		r = xz_dec_run(xz, &b);
	while (r == XZ_UNSUPPORTED_CHECK);
	if (r != XZ_OK && r != XZ_STREAM_END && r != XZ_BUF_ERROR)
		return -1;
	return r == XZ_STREAM_END ? 2 : b.out_pos == OUT ? 1 : 0;
}
EXPORT(made) u32 made(void) { return b.out_pos; }
/* what is in `out` was taken */
EXPORT(taken) void taken(void)
{
	sha(out, b.out_pos);
	b.out_pos = 0;
}
EXPORT(finish) void finish(void)
{
	u64 bits = n_all * 8;
	u8 pad[72] = { 0x80 };
	u32 n = (n_block < 56 ? 56 : 120) - n_block, i;

	for (i = 0; i < 8; i++)
		pad[n + i] = bits >> (56 - i * 8);
	sha(pad, n + 8);
	for (i = 0; i < 8; i++)
		put_unaligned_be32(h[i], digest + i * 4);
}
