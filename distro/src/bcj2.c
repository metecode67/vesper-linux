/*
 * bcj2 FILE: undoes the filter that Microsoft's installers put on their archive before they compress it; the tar file goes to
 * the standard output.  For distro/files/usr/bin/webview2.
 *
 * Jumps and calls of x86 programs were taken out of the code and stored in streams of their own, with absolute addresses, which
 * compress better.  FILE has the length of the result, those of the four streams, and the streams: code, calls, jumps, and the
 * bits (range coded) that say which of the places that look like a jump were one.
 */
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

static unsigned char out[1 << 20];
static size_t n_out;
static void put(unsigned char b)
{
	out[n_out++] = b;
	if (n_out == sizeof(out)) {
		size_t o = 0;
		ssize_t n;

		while (o < n_out && (n = write(1, out + o, n_out - o)) > 0)
			o += n;
		if (o < n_out)
			_exit(1);
		n_out = 0;
	}
}
int main(int c, char **v)
{
	int fd = c > 1 ? open(v[1], O_RDONLY) : -1, i;
	struct stat st;
	unsigned char *m, *s[4], *end[4], b, last = 0;
	uint32_t h[5], range = 0xffffffff, code = 0, pos = 0;
	uint16_t p[258], *q;

	if (fd < 0 || fstat(fd, &st) || st.st_size < 20 || (m = mmap(NULL, st.st_size, PROT_READ, MAP_PRIVATE, fd, 0)) == MAP_FAILED)
		return 1;
	memcpy(h, m, 20);
	if ((uint64_t)h[1] + h[2] + h[3] + h[4] + 20 != st.st_size)
		return fprintf(stderr, "bcj2: this is something else\n"), 1;
	for (s[0] = m + 20, i = 0; i < 4; i++) {
		end[i] = s[i] + h[i + 1];
		if (i < 3)
			s[i + 1] = end[i];
	}
	for (i = 0; i < 258; i++)
		p[i] = 1024;
	for (i = 0; i < 5; i++)
		code = code << 8 | *s[3]++;
	while (pos < h[0]) {
		uint32_t bound;

		if (s[0] == end[0])
			return 1;
		b = *s[0]++;
		put(b);
		pos++;
		if ((b & 0xfe) != 0xe8 && !(last == 0x0f && (b & 0xf0) == 0x80)) {
			last = b;
			continue;
		}
		if (pos == h[0])
			break;
		q = p + (b == 0xe8 ? last : b == 0xe9 ? 256 : 257);
		bound = (range >> 11) * *q;
		if (code < bound) {
			range = bound;
			*q += (2048 - *q) >> 5;
			last = b;
		} else {
			unsigned char **t = &s[b == 0xe8 ? 1 : 2];
			uint32_t to;

			range -= bound;
			code -= bound;
			*q -= *q >> 5;
			if (*t + 4 > end[b == 0xe8 ? 1 : 2])
				return 1;
			to = ((uint32_t)(*t)[0] << 24 | (*t)[1] << 16 | (*t)[2] << 8 | (*t)[3]) - (pos + 4);
			*t += 4;
			for (i = 0; i < 4 && pos < h[0]; i++, pos++)
				put(to >> 8 * i);
			last = to >> 24;
		}
		if (range < 1 << 24) {
			range <<= 8;
			code = code << 8 | (s[3] < end[3] ? *s[3]++ : 0);
		}
	}
	for (i = 0; i < n_out;) {
		ssize_t n = write(1, out + i, n_out - i);

		if (n <= 0)
			return 1;
		i += n;
	}
	return 0;
}
