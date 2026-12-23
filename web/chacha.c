/*
 * ChaCha20-Poly1305 (RFC 8439) for the gateway's side of TLS.  Browsers do not
 * offer it to pages, but for the emulated processor of the guest it is several
 * times faster than AES.  tools/mkhtml.js compiles this to a module of its own.
 */
#include <wasm_simd128.h>
typedef unsigned char u8;
typedef unsigned int u32;
typedef unsigned long long u64;
typedef v128_t v;

#define EXPORT(name) __attribute__((export_name(#name)))
u8 key[32], nonce[12], ad[16], tag[16];
_Alignas(16) u8 text[(1 << 14) + 512];		/* one record */
EXPORT(at) u8 *at(int what) { return what == 0 ? key : what == 1 ? nonce : what == 2 ? ad : what == 3 ? tag : text; }

static u32 le(const u8 *p)
{
	u32 w;

	__builtin_memcpy(&w, p, 4);
	return w;
}

#define ROT(x, n) wasm_v128_or(wasm_i32x4_shl(x, n), wasm_u32x4_shr(x, 32 - (n)))
#define ROT16(x) wasm_i8x16_shuffle(x, x, 2, 3, 0, 1, 6, 7, 4, 5, 10, 11, 8, 9, 14, 15, 12, 13)
#define ROT8(x) wasm_i8x16_shuffle(x, x, 3, 0, 1, 2, 7, 4, 5, 6, 11, 8, 9, 10, 15, 12, 13, 14)
#define QUARTER(a, b, c, d) \
	a = wasm_i32x4_add(a, b); d = ROT16(wasm_v128_xor(d, a)); c = wasm_i32x4_add(c, d); b = ROT(wasm_v128_xor(b, c), 12); \
	a = wasm_i32x4_add(a, b); d = ROT8(wasm_v128_xor(d, a)); c = wasm_i32x4_add(c, d); b = ROT(wasm_v128_xor(b, c), 7)

/* four blocks at once, each word of the state in a vector of its own */
static void blocks(u32 counter, u8 *out, int xor)
{
	v s[16], x[16];
	int i, k;

	s[0] = wasm_i32x4_splat(0x61707865); s[1] = wasm_i32x4_splat(0x3320646e); s[2] = wasm_i32x4_splat(0x79622d32); s[3] = wasm_i32x4_splat(0x6b206574);
	for (i = 0; i < 8; i++)
		s[4 + i] = wasm_i32x4_splat(le(key + i * 4));
	s[12] = wasm_i32x4_add(wasm_i32x4_splat(counter), wasm_i32x4_const(0, 1, 2, 3));
	for (i = 0; i < 3; i++)
		s[13 + i] = wasm_i32x4_splat(le(nonce + i * 4));
	for (i = 0; i < 16; i++)
		x[i] = s[i];
	for (i = 0; i < 10; i++) {
		QUARTER(x[0], x[4], x[8], x[12]); QUARTER(x[1], x[5], x[9], x[13]); QUARTER(x[2], x[6], x[10], x[14]); QUARTER(x[3], x[7], x[11], x[15]);
		QUARTER(x[0], x[5], x[10], x[15]); QUARTER(x[1], x[6], x[11], x[12]); QUARTER(x[2], x[7], x[8], x[13]); QUARTER(x[3], x[4], x[9], x[14]);
	}
	for (i = 0; i < 16; i += 4) {
		v a = wasm_i32x4_add(x[i], s[i]), b = wasm_i32x4_add(x[i + 1], s[i + 1]), c = wasm_i32x4_add(x[i + 2], s[i + 2]), d = wasm_i32x4_add(x[i + 3], s[i + 3]);
		v ab = wasm_i32x4_shuffle(a, b, 0, 4, 1, 5), cd = wasm_i32x4_shuffle(c, d, 0, 4, 1, 5), AB = wasm_i32x4_shuffle(a, b, 2, 6, 3, 7), CD = wasm_i32x4_shuffle(c, d, 2, 6, 3, 7);
		v r[4] = { wasm_i64x2_shuffle(ab, cd, 0, 2), wasm_i64x2_shuffle(ab, cd, 1, 3), wasm_i64x2_shuffle(AB, CD, 0, 2), wasm_i64x2_shuffle(AB, CD, 1, 3) };

		for (k = 0; k < 4; k++) {
			u8 *p = out + k * 64 + i * 4;

			wasm_v128_store(p, xor ? wasm_v128_xor(wasm_v128_load(p), r[k]) : r[k]);
		}
	}
}
static void chacha(int n)
{
	_Alignas(16) u8 last[256];
	u32 counter = 1;
	int i, p;

	for (p = 0; p + 256 <= n; p += 256, counter += 4)
		blocks(counter, text + p, 1);
	if (p < n) {
		blocks(counter, last, 0);
		for (i = 0; p + i < n; i++)
			text[p + i] ^= last[i];
	}
}

/* Poly1305 with five limbs of 26 bits */
static u32 r[5], h[5], pad[4];
static void poly(const u8 *p, int n)		/* n bytes, filled up with zeroes to whole blocks */
{
	u32 r0 = r[0], r1 = r[1], r2 = r[2], r3 = r[3], r4 = r[4], s1 = r1 * 5, s2 = r2 * 5, s3 = r3 * 5, s4 = r4 * 5;
	u32 h0 = h[0], h1 = h[1], h2 = h[2], h3 = h[3], h4 = h[4];
	u8 b[16];

	for (; n > 0; n -= 16, p += 16) {
		const u8 *q = p;
		u64 d0, d1, d2, d3, d4;
		u32 c;

		if (n < 16) {
			for (int i = 0; i < 16; i++)
				b[i] = i < n ? p[i] : 0;
			q = b;
		}
		h0 += le(q) & 0x3ffffff; h1 += le(q + 3) >> 2 & 0x3ffffff; h2 += le(q + 6) >> 4 & 0x3ffffff; h3 += le(q + 9) >> 6; h4 += le(q + 12) >> 8 | 1 << 24;
		d0 = (u64)h0 * r0 + (u64)h1 * s4 + (u64)h2 * s3 + (u64)h3 * s2 + (u64)h4 * s1;
		d1 = (u64)h0 * r1 + (u64)h1 * r0 + (u64)h2 * s4 + (u64)h3 * s3 + (u64)h4 * s2;
		d2 = (u64)h0 * r2 + (u64)h1 * r1 + (u64)h2 * r0 + (u64)h3 * s4 + (u64)h4 * s3;
		d3 = (u64)h0 * r3 + (u64)h1 * r2 + (u64)h2 * r1 + (u64)h3 * r0 + (u64)h4 * s4;
		d4 = (u64)h0 * r4 + (u64)h1 * r3 + (u64)h2 * r2 + (u64)h3 * r1 + (u64)h4 * r0;
		d1 += d0 >> 26; h0 = d0 & 0x3ffffff; d2 += d1 >> 26; h1 = d1 & 0x3ffffff; d3 += d2 >> 26; h2 = d2 & 0x3ffffff; d4 += d3 >> 26; h3 = d3 & 0x3ffffff;
		h0 += (u32)(d4 >> 26) * 5; h4 = d4 & 0x3ffffff; c = h0 >> 26; h0 &= 0x3ffffff; h1 += c;
	}
	h[0] = h0; h[1] = h1; h[2] = h2; h[3] = h3; h[4] = h4;
}
static void mac(int n_ad, int n, u8 *out)
{
	_Alignas(16) u8 first[256];
	u32 g[5], c, mask;
	u64 lens[2] = { n_ad, n }, f;
	int i;

	blocks(0, first, 0);
	r[0] = le(first) & 0x3ffffff; r[1] = le(first + 3) >> 2 & 0x3ffff03; r[2] = le(first + 6) >> 4 & 0x3ffc0ff; r[3] = le(first + 9) >> 6 & 0x3f03fff; r[4] = le(first + 12) >> 8 & 0x00fffff;
	for (i = 0; i < 4; i++)
		pad[i] = le(first + 16 + i * 4);
	for (i = 0; i < 5; i++)
		h[i] = 0;
	poly(ad, n_ad);
	poly(text, n);
	poly((u8 *)lens, 16);
	c = h[1] >> 26; h[1] &= 0x3ffffff; h[2] += c; c = h[2] >> 26; h[2] &= 0x3ffffff; h[3] += c; c = h[3] >> 26; h[3] &= 0x3ffffff; h[4] += c; c = h[4] >> 26; h[4] &= 0x3ffffff; h[0] += c * 5; c = h[0] >> 26; h[0] &= 0x3ffffff; h[1] += c;
	/* h - p, if that is not negative */
	for (c = 5, i = 0; i < 4; i++) {
		g[i] = h[i] + c; c = g[i] >> 26; g[i] &= 0x3ffffff;
	}
	g[4] = h[4] + c - (1 << 26);
	mask = (g[4] >> 31) - 1;
	for (i = 0; i < 5; i++)
		h[i] = (h[i] & ~mask) | (g[i] & mask);
	u32 w[4] = { h[0] | h[1] << 26, h[1] >> 6 | h[2] << 20, h[2] >> 12 | h[3] << 14, h[3] >> 18 | h[4] << 8 };
	for (f = 0, i = 0; i < 4; i++) {
		f = (u64)w[i] + pad[i] + (f >> 32);
		*(u32 *)(out + i * 4) = f;
	}
}

/* text is changed in its place, tag is written or compared */
EXPORT(seal) void seal(int n_ad, int n) { chacha(n); mac(n_ad, n, tag); }
EXPORT(open) int open(int n_ad, int n)
{
	_Alignas(4) u8 t[16];
	u8 bad = 0;

	mac(n_ad, n, t);
	for (int i = 0; i < 16; i++)
		bad |= t[i] ^ tag[i];
	if (bad)
		return 0;
	chacha(n);
	return 1;
}
