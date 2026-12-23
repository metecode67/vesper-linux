/*
 * dusk: the desktop of Vesper Linux.  Window manager, panel, menu, wallpaper.
 */
#include <X11/XKBlib.h>
#include <X11/Xatom.h>
#include <X11/Xft/Xft.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/cursorfont.h>
#include <X11/keysym.h>
#include <math.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <time.h>
#include <sys/resource.h>
#include <unistd.h>

#define TITLE 26
#define EDGE 1
#define GRIP 6
#define PANEL 32
#define MAX(a, b) ((a) > (b) ? (a) : (b))
#define MIN(a, b) ((a) < (b) ? (a) : (b))

struct win {
	Window w, frame;
	int x, y, cw, ch;			/* place of the frame, size of the client */
	int ox, oy, ow, oh;			/* before it was maximised */
	bool max, full, hidden, bare;
	int unmaps;
	char name[256];
	XftDraw *draw;
	struct win *next;			/* most recently used first */
	int order;
};

static const struct { const char *name, *cmd; } menu[] = {
	{ "Terminal", "xterm" },
	{ "Files", "xterm -T Files -e mc" },
	{ "Editor", "xterm -T Editor -e nano" },
	{ "Web browser", "dillo file:///usr/share/vesper/www/index.html" },
	{ "Python", "xterm -T Python -e python3" },
	{ "System monitor", "xterm -T 'System monitor' -e htop" },
	{ "Software", "xterm -T Software -e sh -c 'vpkg; exec bash'" },
	{ "Clock", "xclock -digital -brief -face 'DejaVu Sans-28' -bg '#181d25' -fg '#f4b266' -bd '#181d25'" },
	{ "Eyes", "xeyes -outline '#c8696b' -center '#f4b266'" },
#if WINE
	{ "Notepad (Windows)", "wine notepad" },
	{ "Minesweeper (Windows)", "wine winemine" },
	{ "Files (Windows)", "wine winefile" },
	{ "Settings (Windows)", "wine winecfg" },
#endif
	{ "Leave the desktop", NULL },
};
#define N_MENU (int)(sizeof(menu) / sizeof(*menu))
#define ROW 28
#define MENU_W 190

static Display *d;
static int scr, sw, sh, order_n;
static Window root, panel, menu_w, check;
static Visual *vis;
static Colormap cmap;
static GC gc;
static Pixmap wall;
static XftFont *font, *bold;
static struct win *wins, *focus;
static Cursor c_arrow, c_move, c_size;
static bool menu_on, leaving;
static int menu_hot = -1;
enum { INK, DEEP, PANEL_C, LINE, TEXT, DIM, AMBER, ROSE, SEA, NCOL };
static const char *const names[NCOL] = { "#11151b", "#0c0f14", "#181d25", "#2a313c", "#d9dde3", "#8b95a3", "#f4b266", "#c8696b", "#6cb5a5" };
static XftColor col[NCOL];
static Atom a_proto, a_del, a_focus, a_state, a_name, a_utf8, a_nstate, a_nfull, a_active, a_supported, a_check, a_type, a_dock, a_splash, a_work, a_list;

static int on_error(Display *dp, XErrorEvent *e) { return 0; }	/* windows vanish at any time */

static void spawn(const char *cmd)
{
	if (fork())
		return;
	close(ConnectionNumber(d));
	setsid();
	setpriority(PRIO_PROCESS, 0, 0);	/* the desktop itself has a higher one */
	execl("/bin/sh", "sh", "-c", cmd, NULL);
	_exit(1);
}
static void fill(Drawable w, int c, int x, int y, int ww, int h)
{
	XSetForeground(d, gc, col[c].pixel);
	XFillRectangle(d, w, gc, x, y, ww, h);
}
static int text_w(XftFont *f, const char *s)
{
	XGlyphInfo e;

	XftTextExtentsUtf8(d, f, (const FcChar8 *)s, strlen(s), &e);
	return e.xOff;
}
static void text(XftDraw *dr, XftFont *f, int c, int x, int y, int h, const char *s, int max)
{
	char b[260];
	size_t n = strlen(s);

	snprintf(b, sizeof(b), "%s", s);
	while (n > 1 && text_w(f, b) > max) {
		while (n > 1 && (b[n - 1] & 0xc0) == 0x80)
			n--;
		n--;
		snprintf(b + n, sizeof(b) - n, "…");
	}
	XftDrawStringUtf8(dr, &col[c], f, x, y + (h - f->ascent - f->descent) / 2 + f->ascent, (const FcChar8 *)b, strlen(b));
}

/* ----------------------------------------------------------- wallpaper */

static float noise(int seed, float x)		/* smooth hills */
{
	float r = 0, a = 1;
	int o, i;

	for (o = 0; o < 5; o++, x *= 2.03f, a *= 0.5f) {
		float f = x - floorf(x), u, v;

		i = (int)floorf(x) + seed * 57 + o * 131;
		u = (float)((unsigned)(i * i * 15731 + 789221) * (unsigned)i % 10007) / 10007;
		i++;
		v = (float)((unsigned)(i * i * 15731 + 789221) * (unsigned)i % 10007) / 10007;
		f = f * f * (3 - 2 * f);
		r += a * (u + (v - u) * f);
	}
	return r / 1.94f;
}
static void wallpaper(void)
{
	static const float stop[] = { 0, 0.34f, 0.56f, 0.70f, 0.80f, 1 };
	static const int c[][3] = { { 13, 17, 26 }, { 27, 34, 54 }, { 74, 58, 84 }, { 176, 96, 98 }, { 240, 168, 98 }, { 250, 205, 150 } };
	static const int hill[][3] = { { 92, 66, 86 }, { 52, 45, 66 }, { 24, 26, 38 } };
	uint32_t *p = malloc(sw * sh * 4), *line = malloc(sw * 4);
	float *h[3];
	int x, y, k, i, n;
	XImage *im;

	for (k = 0; k < 3; k++) {
		h[k] = malloc(sw * sizeof(float));
		for (x = 0; x < sw; x++)
			h[k][x] = sh * (0.66f + k * 0.1f - (0.16f - k * 0.02f) * noise(k + 3, x * (2.2f + k * 0.8f) / sw + k * 9));
	}
	for (y = 0; y < sh; y++) {
		float t = (float)y / sh / 0.86f, f;

		if (t > 0.999f)
			t = 0.999f;
		for (k = 0; stop[k + 1] <= t; k++)
			;
		f = (t - stop[k]) / (stop[k + 1] - stop[k]);
		for (x = 0; x < sw; x++) {
			/* a little noise hides the steps of 8 bit colour */
			int r = (x * 7919 + y * 104729) >> 3 & 1, v[3];

			for (i = 0; i < 3; i++)
				v[i] = c[k][i] + (c[k + 1][i] - c[k][i]) * f + r * 0.8f;
			p[y * sw + x] = v[0] << 16 | v[1] << 8 | v[2];
		}
		for (k = 0; k < 3; k++)
			for (x = 0; x < sw; x++)
				if (y >= h[k][x]) {
					float g = MIN(1, (y - h[k][x]) / (sh * 0.16f));

					p[y * sw + x] = (int)(hill[k][0] * (1 - g * 0.45f)) << 16 | (int)(hill[k][1] * (1 - g * 0.4f)) << 8 | (int)(hill[k][2] * (1 - g * 0.3f));
				}
	}
	srand(7);
	for (n = 0; n < sw * sh / 5200; n++) {		/* stars, fewer towards the light */
		int b = 60 + rand() % 150;

		x = rand() % sw;
		y = (rand() % 1000 / 1000.0f) * (rand() % 1000 / 1000.0f) * sh * 0.5f;
		if (y < h[0][x])
			p[y * sw + x] = b << 16 | b << 8 | MIN(255, b + 25);
	}
	for (y = -60; y <= 60; y++)			/* and the evening star */
		for (x = -60; x <= 60; x++) {
			int px = sw * 0.72f + x, py = sh * 0.24f + y;
			float r = sqrtf(x * x + y * y), g = expf(-r * r / 14) * 1.4f + 0.55f * expf(-abs(x) * 1.1f - abs(y) * 0.085f) + 0.55f * expf(-abs(y) * 1.1f - abs(x) * 0.085f) + 0.20f * expf(-r / 16);

			if (px >= 0 && py >= 0 && px < sw && py < sh) {
				uint32_t v = p[py * sw + px];

				g = MIN(1, g);
				p[py * sw + px] = (int)((v >> 16 & 255) + (255 - (v >> 16 & 255)) * g) << 16 | (int)((v >> 8 & 255) + (226 - (int)(v >> 8 & 255)) * g) << 8 | (int)((v & 255) + (180 - (int)(v & 255)) * g);
			}
		}
	im = XCreateImage(d, vis, DefaultDepth(d, scr), ZPixmap, 0, (char *)p, sw, sh, 32, 0);
	wall = XCreatePixmap(d, root, sw, sh, DefaultDepth(d, scr));
	XPutImage(d, wall, gc, im, 0, 0, 0, 0, sw, sh);
	XSetWindowBackgroundPixmap(d, root, wall);
	XClearWindow(d, root);
	XDestroyImage(im);
	free(line);
	for (k = 0; k < 3; k++)
		free(h[k]);
}

/* -------------------------------------------------------------- windows */

static struct win *find(Window w)
{
	struct win *c;

	for (c = wins; c && c->w != w && c->frame != w; c = c->next)
		;
	return c;
}
static int top(struct win *c) { return c->bare || c->full ? 0 : TITLE; }
static int edge(struct win *c) { return c->bare || c->full || c->max ? 0 : EDGE; }

static void draw_frame(struct win *c)
{
	int w = c->cw + 2 * edge(c), cy = TITLE / 2, x;
	bool f = c == focus;

	if (!top(c))
		return;
	fill(c->frame, f ? PANEL_C : INK, 0, 0, w, TITLE);
	fill(c->frame, f ? AMBER : LINE, 0, 0, w, 1);
	text(c->draw, f ? bold : font, f ? TEXT : DIM, 10, 0, TITLE, c->name, w - 80);
	XSetForeground(d, gc, col[f ? TEXT : DIM].pixel);
	XSetLineAttributes(d, gc, 1, LineSolid, CapButt, JoinMiter);
	x = w - 15;
	XDrawLine(d, c->frame, gc, x - 4, cy - 4, x + 5, cy + 5);
	XDrawLine(d, c->frame, gc, x - 4, cy + 4, x + 5, cy - 5);
	x -= 24;
	XDrawRectangle(d, c->frame, gc, x - 4, cy - 4, 8, 8);
	x -= 24;
	XDrawLine(d, c->frame, gc, x - 4, cy + 4, x + 5, cy + 4);
}
static void place(struct win *c)
{
	XConfigureEvent e = { .type = ConfigureNotify, .event = c->w, .window = c->w, .x = c->x + edge(c), .y = c->y + top(c) + edge(c) - (top(c) ? edge(c) : 0), .width = c->cw, .height = c->ch };

	XMoveResizeWindow(d, c->frame, c->x, c->y, c->cw + 2 * edge(c), c->ch + top(c) + edge(c));
	XMoveResizeWindow(d, c->w, edge(c), top(c), c->cw, c->ch);
	XSendEvent(d, c->w, False, StructureNotifyMask, (XEvent *)&e);
	draw_frame(c);
}
static void raise_all(struct win *c)
{
	XRaiseWindow(d, c->frame);
	if (!c->full)
		XRaiseWindow(d, panel);
	if (menu_on)
		XRaiseWindow(d, menu_w);
}
static void draw_panel(void);
static void set_focus(struct win *c)
{
	struct win *old = focus, **p;

	focus = c;
	if (c) {
		for (p = &wins; *p != c; p = &(*p)->next)
			;
		*p = c->next;
		c->next = wins;
		wins = c;
		if (c->hidden) {
			c->hidden = false;
			XMapWindow(d, c->frame);
		}
		XSetInputFocus(d, c->w, RevertToPointerRoot, CurrentTime);
		XChangeProperty(d, root, a_active, XA_WINDOW, 32, PropModeReplace, (void *)&c->w, 1);
		raise_all(c);
		draw_frame(c);
	} else {
		XSetInputFocus(d, root, RevertToPointerRoot, CurrentTime);
	}
	if (old && old != c && find(old->w))
		draw_frame(old);
	draw_panel();
}
static void focus_next(void)
{
	struct win *c;

	for (c = wins; c && c->hidden; c = c->next)
		;
	set_focus(c);
}
static void get_name(struct win *c)
{
	Atom t;
	int f;
	unsigned long n, r;
	unsigned char *p = NULL;
	XTextProperty tp;

	c->name[0] = 0;
	if (!XGetWindowProperty(d, c->w, a_name, 0, 64, False, a_utf8, &t, &f, &n, &r, &p) && p && n)
		snprintf(c->name, sizeof(c->name), "%s", p);
	else if (XGetWMName(d, c->w, &tp) && tp.value) {
		snprintf(c->name, sizeof(c->name), "%s", tp.value);
		XFree(tp.value);
	}
	if (p)
		XFree(p);
	if (!c->name[0])
		strcpy(c->name, "Untitled");
}
static void maximise(struct win *c, bool on, bool full)
{
	if (on) {
		if (!c->max && !c->full) {
			c->ox = c->x; c->oy = c->y; c->ow = c->cw; c->oh = c->ch;
		}
		c->max = !full;
		c->full = full;
		c->x = c->y = 0;
		c->cw = sw;
		c->ch = full ? sh : sh - PANEL - top(c);
	} else {
		c->max = c->full = false;
		c->x = c->ox; c->y = c->oy; c->cw = c->ow; c->ch = c->oh;
	}
	XChangeProperty(d, c->w, a_nstate, XA_ATOM, 32, PropModeReplace, (void *)&a_nfull, c->full);
	place(c);
	raise_all(c);
}
static void shut(struct win *c)
{
	Atom *p;
	int n, i;
	XEvent e = { .xclient = { .type = ClientMessage, .window = c->w, .message_type = a_proto, .format = 32, .data.l = { a_del, CurrentTime } } };

	if (XGetWMProtocols(d, c->w, &p, &n)) {
		for (i = 0; i < n; i++)
			if (p[i] == a_del) {
				XSendEvent(d, c->w, False, NoEventMask, &e);
				XFree(p);
				return;
			}
		XFree(p);
	}
	XKillClient(d, c->w);
}
static void hints(struct win *c, int *w, int *h)
{
	XSizeHints s;
	long l;

	*w = MAX(*w, 60);
	*h = MAX(*h, 30);
	if (!XGetWMNormalHints(d, c->w, &s, &l))
		return;
	if (s.flags & PMinSize) {
		*w = MAX(*w, s.min_width);
		*h = MAX(*h, s.min_height);
	}
	if (s.flags & PMaxSize && s.max_width > 0 && s.max_height > 0) {
		*w = MIN(*w, s.max_width);
		*h = MIN(*h, s.max_height);
	}
	if (s.flags & PResizeInc && s.width_inc > 0 && s.height_inc > 0) {
		int bw = s.flags & PBaseSize ? s.base_width : 0, bh = s.flags & PBaseSize ? s.base_height : 0;

		*w -= (*w - bw) % s.width_inc;
		*h -= (*h - bh) % s.height_inc;
	}
}
static void manage(Window w)
{
	XWindowAttributes a;
	struct win *c, *o;
	Window tr = 0;
	XSizeHints s;
	long l;
	Atom t, *ty = NULL;
	int f;
	unsigned long n, r;

	if (find(w) || !XGetWindowAttributes(d, w, &a) || a.override_redirect)
		return;
	c = calloc(1, sizeof(*c));
	c->w = w;
	c->cw = a.width;
	c->ch = a.height;
	c->order = order_n++;
	if (!XGetWindowProperty(d, w, a_type, 0, 1, False, XA_ATOM, &t, &f, &n, &r, (unsigned char **)&ty) && ty && n)
		c->bare = *ty == a_dock || *ty == a_splash;
	if (ty)
		XFree(ty);
	c->x = a.x;
	c->y = a.y;
	c->cw = MIN(c->cw, sw - 2 * EDGE);
	c->ch = MIN(c->ch, sh - PANEL - TITLE - EDGE);
	if (!XGetWMNormalHints(d, w, &s, &l))
		s.flags = 0;
	if (!(s.flags & (USPosition | PPosition)) || (!a.x && !a.y)) {
		if (XGetTransientForHint(d, w, &tr) && find(tr)) {
			struct win *p = find(tr);

			c->x = p->x + (p->cw - c->cw) / 2;
			c->y = p->y + (p->ch - c->ch) / 2;
		} else {			/* each a little further down */
			int k = c->order % 8;

			c->x = MAX(0, MIN(60 + k * 34, sw - c->cw - 2));
			c->y = MAX(0, MIN(40 + k * 30, sh - PANEL - TITLE - c->ch - 2));
		}
	}
again:
	for (o = wins; o; o = o->next)		/* not right on top of another one: Windows programs all start in the same corner */
		if (abs(o->x - c->x) < 12 && abs(o->y - c->y) < 12 && !o->bare && !c->bare && c->x + 90 < sw && c->y + 120 < sh) {
			c->x += 34;
			c->y += 30;
			goto again;
		}
	c->x = MAX(0, MIN(c->x, sw - 60));
	c->y = MAX(0, MIN(c->y, sh - PANEL - TITLE));
	get_name(c);
	c->frame = XCreateSimpleWindow(d, root, c->x, c->y, c->cw + 2 * EDGE, c->ch + TITLE + EDGE, 0, 0, col[LINE].pixel);
	XSelectInput(d, c->frame, SubstructureRedirectMask | SubstructureNotifyMask | ButtonPressMask | ButtonReleaseMask | PointerMotionMask | ExposureMask);
	c->draw = XftDrawCreate(d, c->frame, vis, cmap);
	XSelectInput(d, w, PropertyChangeMask);
	XSetWindowBorderWidth(d, w, 0);
	XAddToSaveSet(d, w);
	c->unmaps = a.map_state == IsViewable;
	XReparentWindow(d, w, c->frame, EDGE, TITLE);
	XGrabButton(d, AnyButton, AnyModifier, w, False, ButtonPressMask, GrabModeSync, GrabModeAsync, None, None);
	c->next = wins;
	wins = c;
	place(c);
	XMapWindow(d, w);
	XMapWindow(d, c->frame);
	{
		long st[2] = { NormalState, None };

		XChangeProperty(d, w, a_state, a_state, 32, PropModeReplace, (void *)st, 2);
	}
	set_focus(c);
}
static void unmanage(struct win *c)
{
	struct win **p;

	for (p = &wins; *p != c; p = &(*p)->next)
		;
	*p = c->next;
	XftDrawDestroy(c->draw);
	XReparentWindow(d, c->w, root, c->x, c->y);
	XRemoveFromSaveSet(d, c->w);
	XDestroyWindow(d, c->frame);
	if (focus == c)
		focus = NULL;
	free(c);
	if (!focus)
		focus_next();
	else
		draw_panel();
}

/* ------------------------------------------------------- panel and menu */

static struct { int x, w; struct win *c; } btn[32];
static int n_btn;

static void star(Drawable w, int cx, int cy, int r)
{
	XPoint p[8];
	int i;

	for (i = 0; i < 8; i++) {
		float a = i * (float)M_PI / 4 - (float)M_PI / 2, q = i & 1 ? r * 0.28f : r;

		p[i].x = cx + cosf(a) * q + 0.5f;
		p[i].y = cy + sinf(a) * q + 0.5f;
	}
	XSetForeground(d, gc, col[AMBER].pixel);
	XFillPolygon(d, w, gc, p, 8, Nonconvex, CoordModeOrigin);
}
static void draw_panel(void)
{
	Pixmap pm = XCreatePixmap(d, root, sw, PANEL, DefaultDepth(d, scr));
	XftDraw *dr = XftDrawCreate(d, pm, vis, cmap);
	time_t t = time(NULL);
	struct tm *tm = localtime(&t);
	char b[64];
	int n = 0, i, x = 104, w, right;
	struct win *c, *l[32];

	fill(pm, INK, 0, 0, sw, PANEL);
	fill(pm, menu_on ? PANEL_C : INK, 0, 1, 96, PANEL);
	fill(pm, LINE, 0, 0, sw, 1);
	star(pm, 18, PANEL / 2, 9);
	text(dr, bold, TEXT, 34, 0, PANEL, "Vesper", 60);
	strftime(b, sizeof(b), "%a %e %b   %H:%M", tm);
	right = sw - text_w(font, b) - 14;
	text(dr, font, TEXT, right, 0, PANEL, b, 300);
	for (c = wins; c && n < 32; c = c->next)
		if (!c->bare)
			l[n++] = c;
	for (i = 0; i < n; i++)			/* in the order in which they appeared */
		for (int j = i + 1; j < n; j++)
			if (l[j]->order < l[i]->order) {
				c = l[i]; l[i] = l[j]; l[j] = c;
			}
	w = n ? MIN(180, (right - x - 10) / n) : 0;
	n_btn = n;
	for (i = 0; i < n; i++, x += w) {
		bool f = l[i] == focus;

		btn[i].x = x; btn[i].w = w; btn[i].c = l[i];
		if (f) {
			fill(pm, PANEL_C, x, 1, w - 2, PANEL);
			fill(pm, AMBER, x, 0, w - 2, 2);
		}
		text(dr, font, l[i]->hidden ? DIM : f ? TEXT : DIM, x + 10, 0, PANEL, l[i]->name, w - 20);
	}
	XCopyArea(d, pm, panel, gc, 0, 0, sw, PANEL, 0, 0);
	XftDrawDestroy(dr);
	XFreePixmap(d, pm);
}
static void draw_menu(void)
{
	XftDraw *dr = XftDrawCreate(d, menu_w, vis, cmap);
	int i;

	fill(menu_w, PANEL_C, 0, 0, MENU_W, N_MENU * ROW + 13);
	for (i = 0; i < N_MENU; i++) {
		int y = 4 + i * ROW + (i == N_MENU - 1 ? 5 : 0);

		if (i == N_MENU - 1)
			fill(menu_w, LINE, 10, y - 3, MENU_W - 20, 1);
		if (i == menu_hot)
			fill(menu_w, LINE, 4, y, MENU_W - 8, ROW);
		text(dr, font, i == menu_hot ? AMBER : TEXT, 14, y, ROW, menu[i].name, MENU_W - 20);
	}
	XftDrawDestroy(dr);
}
static void show_menu(bool on)
{
	menu_on = on;
	menu_hot = -1;
	if (on) {
		XMoveWindow(d, menu_w, 0, sh - PANEL - (N_MENU * ROW + 13) - 2);
		XMapRaised(d, menu_w);
		XGrabPointer(d, menu_w, True, ButtonPressMask | ButtonReleaseMask | PointerMotionMask, GrabModeAsync, GrabModeAsync, None, c_arrow, CurrentTime);
	} else {
		XUngrabPointer(d, CurrentTime);
		XUnmapWindow(d, menu_w);
	}
	draw_panel();
}
static int menu_at(int x, int y)
{
	int i = (y - 4) / ROW;

	if (y > 4 + (N_MENU - 1) * ROW)
		i = (y - 9) / ROW;
	return x < 0 || x >= MENU_W || y < 4 || i >= N_MENU ? -1 : i;
}

/* --------------------------------------------------------------- mouse */

static void drag(struct win *c, bool size, int rx, int ry)
{
	int x0 = c->x, y0 = c->y, w0 = c->cw, h0 = c->ch, snap = 0;
	XEvent e;

	if (c->max && !size) {			/* dragging a maximised window brings it back */
		maximise(c, false, false);
		c->x = x0 = MAX(0, rx - c->cw / 2);
		c->y = y0 = MAX(0, ry - 10);
		place(c);
	}
	if (c->full || XGrabPointer(d, root, False, ButtonReleaseMask | PointerMotionMask, GrabModeAsync, GrabModeAsync, None, size ? c_size : c_move, CurrentTime))
		return;
	for (;;) {
		XMaskEvent(d, ButtonReleaseMask | PointerMotionMask | ExposureMask, &e);
		if (e.type == ButtonRelease)
			break;
		if (e.type != MotionNotify)
			continue;
		while (XCheckTypedEvent(d, MotionNotify, &e))
			;
		if (size) {
			c->cw = w0 + e.xmotion.x_root - rx;
			c->ch = h0 + e.xmotion.y_root - ry;
			hints(c, &c->cw, &c->ch);
			c->max = false;
			place(c);
		} else {
			c->x = x0 + e.xmotion.x_root - rx;
			c->y = MAX(0, MIN(y0 + e.xmotion.y_root - ry, sh - PANEL - 10));
			snap = e.xmotion.y_root <= 0 ? 1 : 0;
			XMoveWindow(d, c->frame, c->x, c->y);
		}
	}
	XUngrabPointer(d, CurrentTime);
	if (snap)
		maximise(c, true, false);
	else
		place(c);
}
static bool corner(struct win *c, int x, int y) { return !c->max && !c->full && (x > c->cw - 12 + EDGE || y > c->ch + top(c) - GRIP + EDGE); }

static void press(XButtonEvent *e)
{
	struct win *c;
	static Time last;
	int i, w;

	if (menu_on) {
		i = e->window == menu_w ? menu_at(e->x, e->y) : -1;
		show_menu(false);
		if (i >= 0) {
			if (menu[i].cmd)
				spawn(menu[i].cmd);
			else
				leaving = true;
		}
		return;
	}
	if (e->window == panel) {
		if (e->x < 100) {
			show_menu(true);
			return;
		}
		for (i = 0; i < n_btn; i++)
			if (e->x >= btn[i].x && e->x < btn[i].x + btn[i].w) {
				c = btn[i].c;
				if (c == focus && !c->hidden) {
					c->hidden = true;
					XUnmapWindow(d, c->frame);
					focus_next();
				} else {
					set_focus(c);
				}
				return;
			}
		return;
	}
	if (e->window == root) {
		if (e->button == 3)
			show_menu(true);
		return;
	}
	c = find(e->window);
	if (!c)
		return;
	if (c != focus)
		set_focus(c);
	else
		raise_all(c);
	if (e->window == c->w) {
		if (e->state & Mod1Mask) {		/* Alt and mouse: anywhere in the window */
			XAllowEvents(d, AsyncPointer, e->time);
			drag(c, e->button == 3, e->x_root, e->y_root);
		} else {
			XAllowEvents(d, ReplayPointer, e->time);
		}
		return;
	}
	w = c->cw + 2 * edge(c);
	if (e->y < TITLE && e->button == 1) {
		if (e->x > w - 27) {
			shut(c);
		} else if (e->x > w - 51) {
			maximise(c, !c->max, false);
		} else if (e->x > w - 75) {
			c->hidden = true;
			XUnmapWindow(d, c->frame);
			focus_next();
		} else if (e->time - last < 350) {
			maximise(c, !c->max, false);
			last = 0;
		} else {
			last = e->time;
			drag(c, false, e->x_root, e->y_root);
		}
	} else if (corner(c, e->x, e->y)) {
		drag(c, true, e->x_root, e->y_root);
	}
}
static void key(XKeyEvent *e)
{
	KeySym k = XkbKeycodeToKeysym(d, e->keycode, 0, 0);
	struct win *c;

	if (k == XK_Tab) {				/* the least recently used one */
		for (c = wins; c && c->next; c = c->next)
			;
		if (c && !(e->state & ShiftMask) && wins && wins->next)
			c = wins->next;
		if (c)
			set_focus(c);
	} else if (k == XK_F4 && focus) {
		shut(focus);
	} else if (k == XK_F2 || k == XK_Return) {
		spawn("xterm");
	}
}

static int property_supported(void)
{
	Atom l[] = { a_supported, a_name, a_nstate, a_nfull, a_active, a_check, a_type, a_work };
	long wa[4] = { 0, 0, sw, sh - PANEL };

	XChangeProperty(d, root, a_supported, XA_ATOM, 32, PropModeReplace, (void *)l, sizeof(l) / sizeof(*l));
	XChangeProperty(d, root, a_work, XA_CARDINAL, 32, PropModeReplace, (void *)wa, 4);
	XChangeProperty(d, root, a_check, XA_WINDOW, 32, PropModeReplace, (void *)&check, 1);
	XChangeProperty(d, check, a_check, XA_WINDOW, 32, PropModeReplace, (void *)&check, 1);
	return XChangeProperty(d, check, a_name, a_utf8, 8, PropModeReplace, (void *)"dusk", 4);
}

int main(int argc, char **argv)
{
	static const struct { KeySym k; unsigned m; } grabs[] = { { XK_Tab, Mod1Mask }, { XK_Tab, Mod1Mask | ShiftMask }, { XK_F4, Mod1Mask }, { XK_F2, Mod1Mask }, { XK_Return, Mod1Mask } };
	XSetWindowAttributes sa = { .override_redirect = True };
	Window r, p, *l;
	unsigned n, i;
	time_t minute = 0;

	for (i = 0; i < 100 && !(d = XOpenDisplay(NULL)); i++)
		usleep(50000);			/* the server may still be starting */
	if (!d) {
		fprintf(stderr, "dusk: no display\n");
		return 1;
	}
	signal(SIGCHLD, SIG_IGN);
	XSetErrorHandler(on_error);
	scr = DefaultScreen(d); root = RootWindow(d, scr); vis = DefaultVisual(d, scr); cmap = DefaultColormap(d, scr);
	sw = DisplayWidth(d, scr); sh = DisplayHeight(d, scr);
	gc = XCreateGC(d, root, 0, NULL);
	XSetGraphicsExposures(d, gc, False);
	for (i = 0; i < NCOL; i++)
		XftColorAllocName(d, vis, cmap, names[i], &col[i]);
	font = XftFontOpenName(d, scr, "DejaVu Sans:pixelsize=13");
	bold = XftFontOpenName(d, scr, "DejaVu Sans:pixelsize=13:bold");
	if (!font || !bold)
		return 1;
#define A(v, s) v = XInternAtom(d, s, False)
	A(a_proto, "WM_PROTOCOLS"); A(a_del, "WM_DELETE_WINDOW"); A(a_focus, "WM_TAKE_FOCUS"); A(a_state, "WM_STATE"); A(a_name, "_NET_WM_NAME"); A(a_utf8, "UTF8_STRING");
	A(a_nstate, "_NET_WM_STATE"); A(a_nfull, "_NET_WM_STATE_FULLSCREEN"); A(a_active, "_NET_ACTIVE_WINDOW"); A(a_supported, "_NET_SUPPORTED"); A(a_check, "_NET_SUPPORTING_WM_CHECK");
	A(a_type, "_NET_WM_WINDOW_TYPE"); A(a_dock, "_NET_WM_WINDOW_TYPE_DOCK"); A(a_splash, "_NET_WM_WINDOW_TYPE_SPLASH"); A(a_work, "_NET_WORKAREA"); A(a_list, "_NET_CLIENT_LIST");
	c_arrow = XCreateFontCursor(d, XC_left_ptr); c_move = XCreateFontCursor(d, XC_fleur); c_size = XCreateFontCursor(d, XC_bottom_right_corner);
	XDefineCursor(d, root, c_arrow);
	XSelectInput(d, root, SubstructureRedirectMask | SubstructureNotifyMask | ButtonPressMask);
	wallpaper();
	check = XCreateSimpleWindow(d, root, -10, -10, 1, 1, 0, 0, 0);
	panel = XCreateWindow(d, root, 0, sh - PANEL, sw, PANEL, 0, CopyFromParent, InputOutput, CopyFromParent, CWOverrideRedirect, &sa);
	menu_w = XCreateWindow(d, root, 0, 0, MENU_W, N_MENU * ROW + 13, 0, CopyFromParent, InputOutput, CopyFromParent, CWOverrideRedirect, &sa);
	XSelectInput(d, panel, ButtonPressMask | ExposureMask);
	XSelectInput(d, menu_w, ButtonPressMask | ButtonReleaseMask | PointerMotionMask | ExposureMask);
	property_supported();
	for (i = 0; i < sizeof(grabs) / sizeof(*grabs); i++)
		XGrabKey(d, XKeysymToKeycode(d, grabs[i].k), grabs[i].m, root, True, GrabModeAsync, GrabModeAsync);
	XMapWindow(d, panel);
	if (XQueryTree(d, root, &r, &p, &l, &n)) {
		for (i = 0; i < n; i++) {
			XWindowAttributes a;

			if (XGetWindowAttributes(d, l[i], &a) && !a.override_redirect && a.map_state == IsViewable)
				manage(l[i]);
		}
		XFree(l);
	}
	if (argc > 1)
		spawn(argv[1]);
	while (!leaving) {
		struct pollfd pf = { .fd = ConnectionNumber(d), .events = POLLIN };
		struct win *c;
		XEvent e;

		if (!XPending(d)) {
			if (time(NULL) / 60 != minute) {
				minute = time(NULL) / 60;
				draw_panel();
				XFlush(d);
			}
			poll(&pf, 1, 60000 - time(NULL) % 60 * 1000 + 50);
			if (!XPending(d))
				continue;
		}
		XNextEvent(d, &e);
		switch (e.type) {
		case MapRequest:
			c = find(e.xmaprequest.window);
			if (c)
				set_focus(c);
			else
				manage(e.xmaprequest.window);
			break;
		case ConfigureRequest: {
			XConfigureRequestEvent *q = &e.xconfigurerequest;
			XWindowChanges ch = { q->x, q->y, q->width, q->height, 0, q->above, q->detail };

			c = find(q->window);
			if (!c) {
				XConfigureWindow(d, q->window, q->value_mask, &ch);
				break;
			}
			if (!c->max && !c->full) {
				if (q->value_mask & CWWidth) c->cw = MIN(q->width, sw);
				if (q->value_mask & CWHeight) c->ch = MIN(q->height, sh);
				if (q->value_mask & CWX) c->x = q->x;
				if (q->value_mask & CWY) c->y = MAX(0, q->y);
			}
			place(c);
			break;
		}
		case UnmapNotify:
			c = find(e.xunmap.window);
			if (c && e.xunmap.window == c->w) {
				if (c->unmaps)
					c->unmaps = 0;
				else
					unmanage(c);
			}
			break;
		case DestroyNotify:
			c = find(e.xdestroywindow.window);
			if (c && e.xdestroywindow.window == c->w)
				unmanage(c);
			break;
		case PropertyNotify:
			c = find(e.xproperty.window);
			if (c && (e.xproperty.atom == a_name || e.xproperty.atom == XA_WM_NAME)) {
				get_name(c);
				draw_frame(c);
				draw_panel();
			}
			break;
		case ClientMessage:
			c = find(e.xclient.window);
			if (c && e.xclient.message_type == a_nstate && ((Atom)e.xclient.data.l[1] == a_nfull || (Atom)e.xclient.data.l[2] == a_nfull))
				maximise(c, e.xclient.data.l[0] == 2 ? !c->full : e.xclient.data.l[0], true);
			else if (c && e.xclient.message_type == a_active)
				set_focus(c);
			break;
		case Expose:
			if (e.xexpose.count)
				break;
			if (e.xexpose.window == panel)
				draw_panel();
			else if (e.xexpose.window == menu_w)
				draw_menu();
			else if ((c = find(e.xexpose.window)))
				draw_frame(c);
			break;
		case ButtonPress: press(&e.xbutton); break;
		case MotionNotify:
			if (e.xmotion.window == menu_w) {
				int k = menu_at(e.xmotion.x, e.xmotion.y);

				if (k != menu_hot) {
					menu_hot = k;
					draw_menu();
				}
			} else if ((c = find(e.xmotion.window)) && e.xmotion.window == c->frame) {
				XDefineCursor(d, c->frame, e.xmotion.y >= TITLE && corner(c, e.xmotion.x, e.xmotion.y) ? c_size : c_arrow);
			}
			break;
		case KeyPress: key(&e.xkey); break;
		case MappingNotify: XRefreshKeyboardMapping(&e.xmapping); break;
		}
	}
	XCloseDisplay(d);
	return 0;
}
