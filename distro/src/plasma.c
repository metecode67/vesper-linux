/* plasma: colours on the framebuffer, as slowly or as fast as the machine can */
#include <fcntl.h>
#include <linux/fb.h>
#include <math.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>

static volatile int stop;
static void end(int s) { stop = 1; }
int main(void)
{
	static uint8_t wave[1024];
	static uint32_t pal[256];
	struct fb_var_screeninfo v;
	struct fb_fix_screeninfo x;
	struct timespec a, b;
	int fd = open("/dev/fb0", O_RDWR), frames = 0;
	uint32_t *fb, *line;

	if (fd < 0 || ioctl(fd, FBIOGET_VSCREENINFO, &v) || ioctl(fd, FBIOGET_FSCREENINFO, &x)) {
		perror("/dev/fb0");
		return 1;
	}
	fb = mmap(NULL, x.smem_len, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
	line = malloc(v.xres * 4);
	signal(SIGINT, end); signal(SIGTERM, end);
	for (int i = 0; i < 1024; i++)
		wave[i] = 128 + 127 * sinf(i * 2 * (float)M_PI / 1024);
	for (int i = 0; i < 256; i++) {		/* from night over rose to amber and back */
		float t = 0.5f - 0.5f * cosf(i * 2 * (float)M_PI / 256);
		int r = 14 + 235 * powf(t, 1.1f), g = 18 + 180 * powf(t, 2.4f), l = 34 + 95 * sinf(t * (float)M_PI) + 50 * t;

		pal[i] = r << 16 | g << 8 | (l > 255 ? 255 : l);
	}
	clock_gettime(CLOCK_MONOTONIC, &a);
	for (int t = 0; !stop; t++, frames++) {
		int w = v.xres / 2, h = v.yres / 2, s = x.line_length / 4;

		for (int y = 0; y < h; y++) {
			int p = wave[(y * 3 + t * 5) & 1023] + wave[(y * 2 - t * 7) & 1023];

			for (int i = 0; i < w; i++)
				line[2 * i] = line[2 * i + 1] = pal[(wave[(i * 2 + t * 4 + p) & 1023] + wave[(i * 3 + y * 2 - t * 3) & 1023] + p) / 2 + t & 255];
			__builtin_memcpy(fb + 2 * y * s, line, w * 8);
			__builtin_memcpy(fb + (2 * y + 1) * s, line, w * 8);
		}
		usleep(4000);
	}
	clock_gettime(CLOCK_MONOTONIC, &b);
	fprintf(stderr, "%.0f frames per second\n", frames / (b.tv_sec - a.tv_sec + (b.tv_nsec - a.tv_nsec) / 1e9));
	return 0;
}
