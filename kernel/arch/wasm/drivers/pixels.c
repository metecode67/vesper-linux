// SPDX-License-Identifier: GPL-2.0
/* Pixels of Wayland and X11 (blue first, colours multiplied by alpha) -> those of a canvas. */
#include <linux/minmax.h>
#include <linux/types.h>

typedef u32 v4 __attribute__((vector_size(16)));
typedef u8 b16 __attribute__((vector_size(16)));
typedef int __i32x4 __attribute__((vector_size(16)));
typedef signed char __i8x16 __attribute__((vector_size(16)));
typedef u32 v4_u __attribute__((vector_size(16), aligned(4)));
void win_convert(u32 *dst, const u32 *src, u32 n, u32 format);

static u32 one(u32 p, bool alpha)		/* blue first -> red first */
{
	u32 a = p >> 24, r = p >> 16 & 255, g = p >> 8 & 255, b = p & 255;

	if (alpha && a != 255) {
		if (!a)
			return 0;
		r = min(r * 255 / a, 255U);
		g = min(g * 255 / a, 255U);
		b = min(b * 255 / a, 255U);
	} else {
		a = 255;
	}
	return a << 24 | b << 16 | g << 8 | r;
}

void win_convert(u32 *dst, const u32 *src, u32 n, u32 format)
{
	const v4 opaque = { 0xff000000, 0xff000000, 0xff000000, 0xff000000 };
	bool alpha = format & 1, swapped = format & 2;
	u32 k = 0, j;

	for (; k + 4 <= n; k += 4) {
		v4 v = *(const v4_u *)(src + k), a = v & opaque;

		if (!swapped)
			v = (v4)__builtin_shufflevector((b16)v, (b16)v, 2, 1, 0, 3, 6, 5, 4, 7, 10, 9, 8, 11, 14, 13, 12, 15);
		if (!alpha || __builtin_wasm_all_true_i32x4((__i32x4)(a == opaque))) {
			*(v4_u *)(dst + k) = v | opaque;
		} else if (!__builtin_wasm_any_true_v128((__i8x16)a)) {
			*(v4_u *)(dst + k) = (v4){ 0 };
		} else {
			for (j = k; j < k + 4; j++) {
				u32 p = src[j];

				dst[j] = one(swapped ? (p & 0xff00ff00) | (p >> 16 & 255) | (p & 255) << 16 : p, true);
			}
		}
	}
	for (; k < n; k++) {
		u32 p = src[k];

		dst[k] = one(swapped ? (p & 0xff00ff00) | (p >> 16 & 255) | (p & 255) << 16 : p, alpha);
	}
}
