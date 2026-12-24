// SPDX-License-Identifier: GPL-2.0
/* Pixels of Wayland and X11 (blue first, colours multiplied by alpha) -> those of a canvas. */
#include <linux/minmax.h>
#include <linux/types.h>

typedef u64 __attribute__((aligned(4))) two;		/* pixels; there is no SIMD on older processors */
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
	const u64 opaque = 0xff000000ff000000, rb = 0x00ff000000ff0000;
	bool alpha = format & 1, swapped = format & 2;
	u32 k = 0, j;

	for (; k + 2 <= n; k += 2) {
		u64 v = *(const two *)(src + k), a = v & opaque;

		if (!alpha || a == opaque) {
			if (!swapped)
				v = (v & 0xff00ff00ff00ff00) | (v & rb) >> 16 | (v & rb >> 16) << 16;
			*(two *)(dst + k) = v | opaque;
		} else if (!a) {
			*(two *)(dst + k) = 0;
		} else {
			for (j = k; j < k + 2; j++) {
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
