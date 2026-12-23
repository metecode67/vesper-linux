/* DOOM on Vesper: picture to /dev/fb0, keys and mouse from /dev/input. */
#include <fcntl.h>
#include <linux/fb.h>
#include <linux/input.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>
#include "d_event.h"
#include "doomgeneric.h"
#include "doomkeys.h"

#define W 320
#define H 200
static unsigned char *fb;
static struct fb_var_screeninfo var;
static struct fb_fix_screeninfo fix;
static int out_w, out_h, off_x, off_y, *col, keys[3] = { -1, -1, -1 };
static struct { unsigned char key, down; } queue[64];
static unsigned head, tail;
static int buttons;

static const unsigned char map[256] = {
	[KEY_ESC] = KEY_ESCAPE, [KEY_ENTER] = KEY_ENTER_, [KEY_KPENTER] = KEY_ENTER_, [KEY_TAB] = KEY_TAB_, [KEY_SPACE] = KEY_USE, [KEY_BACKSPACE] = KEY_BACKSPACE_,
	[KEY_UP] = KEY_UPARROW, [KEY_DOWN] = KEY_DOWNARROW, [KEY_LEFT] = KEY_LEFTARROW, [KEY_RIGHT] = KEY_RIGHTARROW,
	[KEY_W] = KEY_UPARROW, [KEY_S] = KEY_DOWNARROW, [KEY_A] = KEY_STRAFE_L, [KEY_D] = KEY_STRAFE_R, [KEY_E] = KEY_USE,
	[KEY_COMMA] = KEY_STRAFE_L, [KEY_DOT] = KEY_STRAFE_R, [KEY_LEFTCTRL] = KEY_FIRE, [KEY_RIGHTCTRL] = KEY_FIRE,
	[KEY_LEFTSHIFT] = KEY_RSHIFT, [KEY_RIGHTSHIFT] = KEY_RSHIFT, [KEY_LEFTALT] = KEY_LALT, [KEY_RIGHTALT] = KEY_LALT,
	[KEY_F1] = KEY_F1_, [KEY_F2] = KEY_F2_, [KEY_F3] = KEY_F3_, [KEY_F4] = KEY_F4_, [KEY_F5] = KEY_F5_, [KEY_F6] = KEY_F6_, [KEY_F7] = KEY_F7_, [KEY_F8] = KEY_F8_, [KEY_F9] = KEY_F9_, [KEY_F10] = KEY_F10_, [KEY_F11] = KEY_F11_,
	[KEY_MINUS] = KEY_MINUS_, [KEY_EQUAL] = KEY_EQUALS, [KEY_PAUSE] = KEY_PAUSE_,
	[KEY_1] = '1', [KEY_2] = '2', [KEY_3] = '3', [KEY_4] = '4', [KEY_5] = '5', [KEY_6] = '6', [KEY_7] = '7', [KEY_8] = '8', [KEY_9] = '9', [KEY_0] = '0',
	[KEY_Q] = 'q', [KEY_R] = 'r', [KEY_T] = 't', [KEY_Y] = 'y', [KEY_U] = 'u', [KEY_I] = 'i', [KEY_O] = 'o', [KEY_P] = 'p', [KEY_F] = 'f', [KEY_G] = 'g', [KEY_H] = 'h',
	[KEY_J] = 'j', [KEY_K] = 'k', [KEY_L] = 'l', [KEY_Z] = 'z', [KEY_X] = 'x', [KEY_C] = 'c', [KEY_V] = 'v', [KEY_B] = 'b', [KEY_N] = 'n', [KEY_M] = 'm',
};

static void clear_screen(void) { if (fb) memset(fb, 0, fix.line_length * var.yres); }
static void leave(int s) { clear_screen(); _exit(0); }

void DG_Init(void)
{
	int fd = open("/dev/fb0", O_RDWR), i;
	char p[32];

	if (fd < 0 || ioctl(fd, FBIOGET_VSCREENINFO, &var) || ioctl(fd, FBIOGET_FSCREENINFO, &fix)) {
		perror("/dev/fb0");
		exit(1);
	}
	fb = mmap(NULL, fix.smem_len, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
	if (fb == MAP_FAILED) {
		perror("mmap");
		exit(1);
	}
	/* the pixels were not square then */
	out_h = var.yres;
	out_w = out_h * 4 / 3;
	if (out_w > (int)var.xres) {
		out_w = var.xres;
		out_h = out_w * 3 / 4;
	}
	off_x = (var.xres - out_w) / 2;
	off_y = (var.yres - out_h) / 2;
	col = malloc(out_w * sizeof(int));
	for (i = 0; i < out_w; i++)
		col[i] = i * W / out_w;
	clear_screen();
	for (i = 0; i < 3; i++) {
		snprintf(p, sizeof(p), "/dev/input/event%d", i);
		keys[i] = open(p, O_RDONLY | O_NONBLOCK);
	}
	signal(SIGTERM, leave); signal(SIGINT, leave); signal(SIGHUP, leave);
	atexit(clear_screen);
}

void DG_DrawFrame(void)
{
	static uint32_t last[W * H];
	int y, x, src = -1, prev = -1;
	uint32_t *line = NULL;

	for (y = 0; y < out_h; y++) {
		int sy = y * H / out_h;
		uint32_t *d = (uint32_t *)(fb + (y + off_y) * fix.line_length) + off_x, *s = DG_ScreenBuffer + sy * W;

		if (sy != prev) {
			prev = sy;
			src = memcmp(last + sy * W, s, W * 4) != 0;
			if (src) {
				memcpy(last + sy * W, s, W * 4);
				for (x = 0; x < out_w; x++)
					d[x] = s[col[x]];
				line = d;
			}
		} else if (src) {
			memcpy(d, line, out_w * 4);
		}
	}
}
void DG_SleepMs(uint32_t ms) { usleep(ms * 1000); }
uint32_t DG_GetTicksMs(void)
{
	struct timespec t;

	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec * 1000 + t.tv_nsec / 1000000;
}
void DG_SetWindowTitle(const char *t) { }

static void key(int k, int down)
{
	if (k && head - tail < 64) {
		queue[head % 64].key = k;
		queue[head++ % 64].down = down;
	}
}
static void pump(void)
{
	struct input_event e;
	int i, dx = 0, dy = 0, was = buttons;

	for (i = 0; i < 3; i++)
		while (keys[i] >= 0 && read(keys[i], &e, sizeof(e)) == sizeof(e)) {
			if (e.type == EV_KEY && e.value < 2) {
				int b = e.code == BTN_LEFT ? 1 : e.code == BTN_RIGHT ? 2 : e.code == BTN_MIDDLE ? 4 : 0;

				if (b)
					buttons = e.value ? buttons | b : buttons & ~b;
				else if (e.code < 256)
					key(map[e.code], e.value);
			} else if (e.type == EV_REL) {
				if (e.code == REL_X)
					dx += e.value;
			}
		}
	if (dx || dy || was != buttons) {
		event_t ev = { .type = ev_mouse, .data1 = buttons, .data2 = dx * 6, .data3 = dy };

		D_PostEvent(&ev);
	}
}
int DG_GetKey(int *down, unsigned char *k)
{
	if (head == tail)
		pump();
	if (head == tail)
		return 0;
	*k = queue[tail % 64].key;
	*down = queue[tail++ % 64].down;
	return 1;
}

int main(int argc, char **argv)
{
	doomgeneric_Create(argc, argv);
	for (;;)
		doomgeneric_Tick();
}
