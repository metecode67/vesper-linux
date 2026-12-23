/*
 * dusk: the desktop's half inside the machine.  Programs speak Wayland to it,
 * or X11 by way of Xwayland; it hands every window to the page around the
 * machine, which shows them, moves them and sends back what the user does.
 *
 * There is no composited screen: each wl_surface becomes a canvas of its own
 * (the pixels go through /dev/hostwin, see kernel/arch/wasm/drivers/hostctl.c)
 * and the browser puts them together.
 *
 * To the page, by first letter of the message:
 *   r            ready, nothing is open
 *   w JSON       a window, all about it; again when something changes
 *   t ID gx gy gw gh|SURFACE x y w h bw bh[ sx sy sw sh]|...
 *                what it shows: visible part, then the surfaces, lowest first
 *   u ID         it is gone
 *   q JSON       a program asks for something: move, resize, maximize, ...
 *   c NAME       pointer shape; C hx hy w h\n RGBA
 *   i ID w h\n RGBA  icon
 *   s, S TEXT    text was copied, in parts, S is the last one
 *   g ID         drag and drop goes on with this window as the icon, 0: ends
 *   y ID         wants the pointer for itself, 0: no more
 *
 * From the page:
 *   o w h scale layout variant    the desktop, the keyboard
 *   c ID x y w h flags            place and size (0: as you like)
 *   f ID                          has the focus, 0: none
 *   v ID 0|1                      can be seen
 *   m ID x y | l | b code 0|1 | a dy dx ny nx | R dx dy | Y 0|1   pointer
 *   k code 0|1|2 | K | M caps num | T TEXT                        keyboard
 *   p, P TEXT                     clipboard, in parts, P is the last one
 *   x ID, X ID                    please close, kill
 *   d                             a click somewhere else: menus should close
 */
#define _GNU_SOURCE
#include <drm_fourcc.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/input-event-codes.h>
#include <signal.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#include <wayland-server-core.h>
#include <wlr/backend/headless.h>
#include <wlr/interfaces/wlr_keyboard.h>
#include <wlr/types/wlr_buffer.h>
#include <wlr/types/wlr_linux_dmabuf_v1.h>
#include <wlr/render/dmabuf.h>
#include <wlr/render/drm_format_set.h>
#include <xf86drm.h>
#include <virtgpu_drm.h>
#include <sys/stat.h>
#include <wlr/types/wlr_compositor.h>
#include <wlr/types/wlr_cursor_shape_v1.h>
#include <wlr/types/wlr_data_control_v1.h>
#include <wlr/types/wlr_data_device.h>
#include <wlr/types/wlr_fractional_scale_v1.h>
#include <wlr/types/wlr_output.h>
#include <wlr/types/wlr_output_layout.h>
#include <wlr/types/wlr_pointer.h>
#include <wlr/types/wlr_pointer_constraints_v1.h>
#include <wlr/types/wlr_primary_selection.h>
#include <wlr/types/wlr_primary_selection_v1.h>
#include <wlr/types/wlr_relative_pointer_v1.h>
#include <wlr/types/wlr_seat.h>
#include <wlr/types/wlr_server_decoration.h>
#include <wlr/types/wlr_shm.h>
#include <wlr/types/wlr_subcompositor.h>
#include <wlr/types/wlr_viewporter.h>
#include <wlr/types/wlr_xdg_activation_v1.h>
#include <wlr/types/wlr_xdg_decoration_v1.h>
#include <wlr/types/wlr_xdg_output_v1.h>
#include <wlr/types/wlr_xdg_shell.h>
#include <wlr/util/edges.h>
#include <wlr/util/log.h>
#include <wlr/xwayland.h>
#include <xkbcommon/xkbcommon.h>

/* also in kernel/arch/wasm/drivers/hostctl.c */
struct win_put { uint32_t surface, format, stride; int32_t x, y; uint32_t w, h, pad; uint64_t pixels; };
struct win_size { uint32_t surface, w, h; };
#define HOSTWIN_PUT _IOW('V', 1, struct win_put)
#define HOSTWIN_SIZE _IOW('V', 2, struct win_size)
struct win_res { uint32_t surface, resource, opaque; };
#define HOSTWIN_RES _IOW('V', 3, struct win_res)
static int gpu = -1;				/* the graphics card, if there is one */
#define MAX_MSG 65000

struct listener { struct wl_listener l; void *of; };
#define HEAR(sig, field, fn, owner) ((field).of = (owner), (field).l.notify = (fn), wl_signal_add(&(sig), &(field).l))
#define DEAF(field) do { if ((field).l.notify) { wl_list_remove(&(field).l.link); (field).l.notify = NULL; } } while (0)
#define OF(l) (((struct listener *)(l))->of)

struct pic {				/* one per wl_surface */
	uint32_t id;
	struct wlr_surface *s;
	int w, h;			/* as the page knows it */
	uint32_t *copy;			/* small ones may turn out to be pointers */
	int cw, ch;
	bool animated;			/* asked for a frame callback */
	struct listener commit, destroy;
};

struct view {				/* a window, menu or tooltip */
	struct wl_list link;
	uint32_t id;
	struct wlr_surface *surface;
	struct wlr_xdg_toplevel *top;
	struct wlr_xdg_popup *popup;
	struct wlr_xwayland_surface *x;
	struct wlr_xdg_toplevel_decoration_v1 *deco;
	struct wlr_drag_icon *icon;
	int px, py;			/* where the page shows it */
	uint32_t flags;
	bool mapped, hidden, offered;
	int64_t since;			/* when it was mapped */
	char *props, *tree;		/* what the page knows */
	struct listener map, unmap, destroy, title, app, parent, move, resize, max, full, min, menu,
		configure, geometry, hints, assoc, dissoc, activate, close, redirect, picture, decorations, reposition, attention, deco_gone, deco_mode;
};
enum { MAXED = 1, FULL = 2, RESIZING = 4, TILED = 8 };

static struct wl_display *display;
static struct wl_event_loop *loop;
static struct wlr_compositor *compositor;
static struct wlr_output *output;
static struct wlr_output_layout *layout;
static struct wlr_seat *seat;
static struct wlr_keyboard keyboard;
static struct xkb_context *xkb;
static struct wlr_xwayland *xwl;
static struct wl_event_source *warm;
static bool warmed;
static struct wlr_server_decoration_manager *kde;
static struct wlr_pointer_constraints_v1 *constraints;
static struct wlr_pointer_constraint_v1 *constraint;
static struct wlr_relative_pointer_manager_v1 *relative;
static struct wl_list views;
static struct view *focus;
static struct wl_event_source *tick;
static bool ticking;
static int64_t last_tick;
static int host = -1, screen_w = 1024, screen_h = 768;
static float scale = 1;
static uint32_t ids;
static struct pic *pointer_pic;
static int hot_x, hot_y;
static int buttons, press_dx, press_dy;

static int64_t now(void)
{
	struct timespec t;

	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec * 1000LL + t.tv_nsec / 1000000;
}

/* ------------------------------------------------------ to the page */

static char out[MAX_MSG + 8];
static size_t n_out;

static void begin(char op) { out[0] = op; n_out = 1; }
static void add(const char *f, ...)
{
	va_list a;
	int n;

	va_start(a, f);
	n = vsnprintf(out + n_out, MAX_MSG - n_out, f, a);
	va_end(a);
	n_out = n_out + n < MAX_MSG ? n_out + n : MAX_MSG - 1;
}
static void add_text(const char *key, const char *s)	/* "key":"s", */
{
	size_t start = n_out;

	add("\"%s\":\"", key);
	for (; s && *s && n_out < MAX_MSG - 16 && n_out - start < 1000; s++) {
		if (*s == '"' || *s == '\\')
			add("\\%c", *s);
		else if ((unsigned char)*s < 32)
			add("\\u%04x", *s);
		else
			out[n_out++] = *s;
	}
	add("\",");
}
static void send_out(void)
{
	if (host >= 0 && write(host, out, n_out) < 0)
		wlr_log(WLR_ERROR, "page: %s", strerror(errno));
}
static void say(const char *f, ...)
{
	va_list a;

	va_start(a, f);
	n_out = vsnprintf(out, MAX_MSG, f, a);
	va_end(a);
	send_out();
}
static void ask(struct view *v, const char *what, const char *f, ...)
{
	va_list a;

	if (!v || !v->mapped)
		return;
	begin('q');
	add("{\"id\":%u,\"want\":\"%s\"", v->id, what);
	if (f) {
		add(",");
		va_start(a, f);
		n_out += vsnprintf(out + n_out, MAX_MSG - n_out, f, a);
		va_end(a);
	}
	add("}");
	send_out();
}

/* -------------------------------------------------------- surfaces */

static struct view *view_of(struct wlr_surface *s)
{
	struct view *v;

	if (!s)
		return NULL;
	s = wlr_surface_get_root_surface(s);
	wl_list_for_each(v, &views, link)
		if (v->surface == s)
			return v;
	return NULL;
}
static struct view *view_by_id(uint32_t id)
{
	struct view *v;

	wl_list_for_each(v, &views, link)
		if (v->id == id)
			return v;
	return NULL;
}
static struct wlr_box visible(struct view *v)
{
	struct wlr_box b = { 0 };

	if (v->top || v->popup)
		b = (v->top ? v->top->base : v->popup->base)->geometry;
	else if (v->surface)
		b.width = v->surface->current.width, b.height = v->surface->current.height;
	return b;
}

static void schedule_frames(void)
{
	int64_t t = now();

	if (ticking)
		return;
	ticking = true;
	wl_event_source_timer_update(tick, last_tick + 16 > t ? last_tick + 16 - t : 1);
}
static void frame_done(struct wlr_surface *s, int x, int y, void *data)
{
	struct pic *p = s->data;

	if (p && p->animated) {
		p->animated = false;
		wlr_surface_send_frame_done(s, data);
	}
}
static int on_tick(void *data)
{
	struct timespec t;
	struct view *v;

	ticking = false;
	last_tick = now();
	clock_gettime(CLOCK_MONOTONIC, &t);
	wl_list_for_each(v, &views, link)
		if (v->surface && !v->hidden)
			wlr_surface_for_each_surface(v->surface, frame_done, &t);
	if (pointer_pic)
		frame_done(pointer_pic->s, 0, 0, &t);
	return 0;
}

static void add_surface(struct wlr_surface *s, int x, int y, void *data)
{
	struct pic *p = s->data;

	if (!p)
		return;
	wlr_surface_send_enter(s, output);
	add("|%u %d %d %d %d %d %d", p->id, x, y, s->current.width, s->current.height, s->current.buffer_width, s->current.buffer_height);
	if (s->current.viewport.has_src) {
		struct wlr_fbox b;

		wlr_surface_get_buffer_source_box(s, &b);
		add(" %g %g %g %g", b.x, b.y, b.width, b.height);
	}
}
static bool changed(char **last)		/* `out` is not what was sent before */
{
	out[n_out] = 0;
	if (*last && !strcmp(*last, out))
		return false;
	free(*last);
	*last = strdup(out);
	return true;
}
static void send_tree(struct view *v)
{
	struct wlr_box g = visible(v);

	if (!v->mapped || !v->surface)
		return;
	begin('t');
	add("%u %d %d %d %d", v->id, g.x, g.y, g.width, g.height);
	wlr_surface_for_each_surface(v->surface, add_surface, NULL);
	if (changed(&v->tree))
		send_out();
}

static void send_pointer(void)
{
	struct pic *p = pointer_pic;
	uint8_t *o;
	int i;

	if (!p || !p->copy)
		return;
	/* the pointers of our own theme only carry the name of a shape: the browser has the picture */
	if (p->cw * p->ch >= 64 && p->copy[0] == 0x01765370 && p->copy[1] == 0x01657221) {
		begin('c');
		for (i = 2; i < 40 && (p->copy[i] & 255); i++)
			add("%c", (int)(p->copy[i] & 255));
		send_out();
		return;
	}
	if (p->cw * p->ch * 4 > MAX_MSG - 64)
		return;
	begin('C');
	add("%d %d %d %d\n", hot_x, hot_y, p->cw, p->ch);
	o = (uint8_t *)out + n_out;
	for (i = 0; i < p->cw * p->ch; i++) {
		uint32_t c = p->copy[i], a = c >> 24;

		*o++ = a ? (c >> 16 & 255) * 255 / a : 0;
		*o++ = a ? (c >> 8 & 255) * 255 / a : 0;
		*o++ = a ? (c & 255) * 255 / a : 0;
		*o++ = a;
	}
	n_out = (char *)o - out;
	send_out();
}

/* A buffer on the graphics card: the page has it already, and only needs to know which it is. */
static bool take_resource(struct pic *p, struct wlr_buffer *b)
{
	struct wlr_dmabuf_attributes a;
	struct drm_virtgpu_resource_info info = { 0 };
	struct win_res r = { p->id };

	if (gpu < 0 || !wlr_buffer_get_dmabuf(b, &a) || drmPrimeFDToHandle(gpu, a.fd[0], &info.bo_handle))
		return false;
	if (!drmIoctl(gpu, DRM_IOCTL_VIRTGPU_RESOURCE_INFO, &info)) {
		if (b->width != p->w || b->height != p->h) {
			struct win_size z = { p->id, p->w = b->width, p->h = b->height };

			ioctl(host, HOSTWIN_SIZE, &z);
		}
		r.resource = info.res_handle;
		r.opaque = a.format == DRM_FORMAT_XRGB8888 || a.format == DRM_FORMAT_XBGR8888;
		ioctl(host, HOSTWIN_RES, &r);
	}
	drmCloseBufferHandle(gpu, info.bo_handle);
	return true;
}
static void offer_gpu(void)
{
	static const uint32_t formats[] = { DRM_FORMAT_ARGB8888, DRM_FORMAT_XRGB8888, DRM_FORMAT_ABGR8888, DRM_FORMAT_XBGR8888 };
	struct wlr_linux_dmabuf_feedback_v1 fb = { 0 };
	struct wlr_linux_dmabuf_feedback_v1_tranche *t;
	struct stat st;
	int i;

	gpu = open("/dev/dri/renderD128", O_RDWR | O_CLOEXEC);
	if (gpu < 0 || fstat(gpu, &st))
		return;
	fb.main_device = st.st_rdev;
	t = wlr_linux_dmabuf_feedback_add_tranche(&fb);
	t->target_device = st.st_rdev;
	for (i = 0; i < 4; i++) {
		wlr_drm_format_set_add(&t->formats, formats[i], DRM_FORMAT_MOD_INVALID);
		wlr_drm_format_set_add(&t->formats, formats[i], DRM_FORMAT_MOD_LINEAR);
	}
	wlr_linux_dmabuf_v1_create(display, 4, &fb);
	wlr_linux_dmabuf_feedback_v1_finish(&fb);
}

/* The buffer goes back to the program right after this. */
static void take_picture(struct pic *p)
{
	struct wlr_surface *s = p->s;
	struct wlr_buffer *b = s->current.buffer;
	const pixman_box32_t *r;
	pixman_box32_t all;
	uint32_t format;
	size_t stride;
	void *data;
	int n, i;

	if (!(s->current.committed & WLR_SURFACE_STATE_BUFFER) || !b)
		return;
	if (take_resource(p, b))
		return;
	if (!wlr_buffer_begin_data_ptr_access(b, WLR_BUFFER_DATA_PTR_ACCESS_READ, &data, &format, &stride))
		return;
	r = pixman_region32_rectangles(&s->buffer_damage, &n);
	if (b->width != p->w || b->height != p->h) {
		struct win_size z = { p->id, p->w = b->width, p->h = b->height };

		ioctl(host, HOSTWIN_SIZE, &z);
		all = (pixman_box32_t){ 0, 0, b->width, b->height };
		r = &all, n = 1;
	} else if (n > 24) {
		r = pixman_region32_extents(&s->buffer_damage), n = 1;
	}
	for (i = 0; i < n; i++) {
		struct win_put u = {
			.surface = p->id, .stride = stride, .x = r[i].x1, .y = r[i].y1, .w = r[i].x2 - r[i].x1, .h = r[i].y2 - r[i].y1,
			.format = format == DRM_FORMAT_ARGB8888 ? 1 : format == DRM_FORMAT_XBGR8888 ? 2 : format == DRM_FORMAT_ABGR8888 ? 3 : 0,
			.pixels = (uintptr_t)data + r[i].y1 * stride + r[i].x1 * 4,
		};

		if (ioctl(host, HOSTWIN_PUT, &u) && errno != ENOTTY)
			wlr_log(WLR_ERROR, "picture: %s", strerror(errno));
	}
	if (!view_of(s) && b->width <= 128 && b->height <= 128) {
		p->copy = realloc(p->copy, b->width * b->height * 4);
		p->cw = b->width, p->ch = b->height;
		for (i = 0; p->copy && i < b->height; i++)
			memcpy(p->copy + i * b->width, (char *)data + i * stride, b->width * 4);
	}
	wlr_buffer_end_data_ptr_access(b);
}

static void first_commit(struct view *v);
static void fit_popup(struct view *v);

static void pic_commit(struct wl_listener *l, void *data)
{
	struct pic *p = OF(l);
	struct view *v = view_of(p->s);

	take_picture(p);
	if (!wl_list_empty(&p->s->current.frame_callback_list)) {
		p->animated = true;
		schedule_frames();
	}
	if (p == pointer_pic)
		send_pointer();
	if (!v)
		return;
	if (v->surface == p->s && ((v->top && v->top->base->initial_commit) || (v->popup && v->popup->base->initial_commit)))
		first_commit(v);
	v->offered = false;
	send_tree(v);
}
static void pic_destroy(struct wl_listener *l, void *data)
{
	struct pic *p = OF(l);
	struct win_size z = { p->id, 0, 0 };

	if (p->w)
		ioctl(host, HOSTWIN_SIZE, &z);
	if (p == pointer_pic) {
		pointer_pic = NULL;
		say("cdefault");
	}
	DEAF(p->commit);
	DEAF(p->destroy);
	p->s->data = NULL;
	free(p->copy);
	free(p);
}
static void on_surface(struct wl_listener *l, void *data)
{
	struct wlr_surface *s = data;
	struct pic *p = calloc(1, sizeof(*p));

	p->s = s;
	p->id = ++ids;
	s->data = p;
	HEAR(s->events.commit, p->commit, pic_commit, p);
	HEAR(s->events.destroy, p->destroy, pic_destroy, p);
	wlr_surface_set_preferred_buffer_scale(s, scale);
	wlr_fractional_scale_v1_notify_scale(s, scale);
}

/* --------------------------------------------------------- windows */

static bool is_or(struct view *v) { return v->x && v->x->override_redirect; }

static bool own_frame(struct view *v)		/* draws title and border itself */
{
	struct wlr_server_decoration *k;

	if (v->x)
		return v->x->decorations & (WLR_XWAYLAND_SURFACE_DECORATIONS_NO_TITLE | WLR_XWAYLAND_SURFACE_DECORATIONS_NO_BORDER);
	if (!v->top)
		return true;
	if (v->deco)
		return v->deco->requested_mode == WLR_XDG_TOPLEVEL_DECORATION_V1_MODE_CLIENT_SIDE;
	wl_list_for_each(k, &kde->decorations, link)
		if (k->surface == v->surface)
			return k->mode != WLR_SERVER_DECORATION_MANAGER_MODE_SERVER;
	return v->top->base->current.geometry.width > 0;	/* knows about frames at all */
}
static struct view *parent_of(struct view *v)
{
	struct view *o;

	if (v->popup)
		return view_of(v->popup->parent);
	if (v->top && v->top->parent)
		return view_of(v->top->parent->base->surface);
	if (v->x && v->x->parent)
		wl_list_for_each(o, &views, link)
			if (o->x == v->x->parent)
				return o;
	return NULL;
}
static void send_props(struct view *v)
{
	struct wlr_box g = visible(v);
	struct view *p = parent_of(v);

	if (!v->mapped)
		return;
	begin('w');
	add("{\"id\":%u,\"kind\":\"%s\",", v->id, v->popup ? "popup" : v->icon ? "drag" : is_or(v) ? "free" : "window");
	add_text("title", v->top ? v->top->title : v->x ? v->x->title : "");
	add_text("app", v->top ? v->top->app_id : v->x ? v->x->class : "");
	if (p)
		add("\"parent\":%u,", p->id);
	if (v->popup)
		add("\"x\":%d,\"y\":%d,", v->popup->current.geometry.x, v->popup->current.geometry.y);
	if (v->top) {
		struct wlr_xdg_toplevel_state *s = &v->top->current;

		add("\"min\":[%d,%d],\"max\":[%d,%d],", s->min_width, s->min_height, s->max_width, s->max_height);
		add("\"maximized\":%d,\"fullscreen\":%d,", v->top->requested.maximized, v->top->requested.fullscreen);
	}
	if (v->x) {
		xcb_size_hints_t *h = v->x->size_hints;

		add("\"x11\":1,\"x\":%d,\"y\":%d,", v->x->x, v->x->y);
		if (h && h->flags & XCB_ICCCM_SIZE_HINT_P_MIN_SIZE)
			add("\"min\":[%d,%d],", h->min_width, h->min_height);
		if (h && h->flags & XCB_ICCCM_SIZE_HINT_P_MAX_SIZE)
			add("\"max\":[%d,%d],", h->max_width, h->max_height);
		if (h && h->flags & (XCB_ICCCM_SIZE_HINT_US_POSITION | XCB_ICCCM_SIZE_HINT_P_POSITION))
			add("\"placed\":1,");
		add("\"maximized\":%d,\"fullscreen\":%d,\"minimized\":%d,\"modal\":%d,\"quiet\":%d,\"above\":%d,", v->x->maximized_horz && v->x->maximized_vert,
		    v->x->fullscreen, v->x->minimized, v->x->modal, v->x->skip_taskbar, v->x->above);
		if (wlr_xwayland_surface_has_window_type(v->x, WLR_XWAYLAND_NET_WM_WINDOW_TYPE_SPLASH) ||
		    wlr_xwayland_surface_has_window_type(v->x, WLR_XWAYLAND_NET_WM_WINDOW_TYPE_DOCK) ||
		    wlr_xwayland_surface_has_window_type(v->x, WLR_XWAYLAND_NET_WM_WINDOW_TYPE_NOTIFICATION))
			add("\"bare\":1,\"quiet\":1,");
	}
	add("\"csd\":%d,\"w\":%d,\"h\":%d}", own_frame(v), g.width, g.height);
	if (changed(&v->props))
		send_out();
}
static void send_icon(struct view *v)
{
	xcb_ewmh_get_wm_icon_reply_t r;
	xcb_ewmh_wm_icon_iterator_t it;
	uint32_t *best = NULL, bw = 0, bh = 0, i;
	uint8_t *o;

	if (!v->x || !v->mapped || is_or(v) || !wlr_xwayland_surface_fetch_icon(v->x, &r))
		return;
	for (it = xcb_ewmh_get_wm_icon_iterator(&r); it.rem; xcb_ewmh_get_wm_icon_next(&it))
		if (it.width <= 96 && it.height <= 96 && (bw < 32 || (it.width < bw && it.width >= 32)) && it.width > (bw < 32 ? bw : 0))
			best = it.data, bw = it.width, bh = it.height;
	if (best && bw * bh) {
		begin('i');
		add("%u %u %u\n", v->id, bw, bh);
		o = (uint8_t *)out + n_out;
		for (i = 0; i < bw * bh; i++) {
			*o++ = best[i] >> 16; *o++ = best[i] >> 8; *o++ = best[i]; *o++ = best[i] >> 24;
		}
		n_out = (char *)o - out;
		send_out();
	}
	xcb_ewmh_get_wm_icon_reply_wipe(&r);
}

static void enter_keyboard(struct wlr_surface *s)
{
	if (s)
		wlr_seat_keyboard_notify_enter(seat, s, keyboard.keycodes, keyboard.num_keycodes, &keyboard.modifiers);
	else
		wlr_seat_keyboard_notify_clear_focus(seat);
}
static void set_focus(struct view *v)
{
	struct view *old = focus;

	if (v == old)
		return;
	focus = v;
	if (old && old->mapped) {
		if (old->top)
			wlr_xdg_toplevel_set_activated(old->top, false);
		else if (old->x && !(v && v->x))
			wlr_xwayland_surface_activate(old->x, false);
	}
	if (v && v->top)
		wlr_xdg_toplevel_set_activated(v->top, true);
	if (v && v->x) {
		wlr_xwayland_surface_activate(v->x, true);
		wlr_xwayland_surface_restack(v->x, NULL, XCB_STACK_MODE_ABOVE);
	}
	enter_keyboard(v ? v->surface : NULL);
}

static struct view *new_view(void)
{
	struct view *v = calloc(1, sizeof(*v));

	v->id = ++ids;
	wl_list_insert(&views, &v->link);
	return v;
}
static void on_map(struct wl_listener *l, void *data)
{
	struct view *v = OF(l);

	v->mapped = true;
	v->since = now();
	send_props(v);
	send_tree(v);
	send_icon(v);
	if (is_or(v) && wlr_xwayland_surface_override_redirect_wants_focus(v->x))
		enter_keyboard(v->surface);
}
static void on_unmap(struct wl_listener *l, void *data)
{
	struct view *v = OF(l);

	if (!v->mapped)
		return;
	v->mapped = false;
	free(v->props); free(v->tree);
	v->props = v->tree = NULL;
	say("u%u", v->id);
	if (v == focus)
		focus = NULL;
	else if (focus && focus->surface)
		enter_keyboard(focus->surface);
}
static void drop_view(struct view *v)
{
	struct listener *all = &v->map;
	size_t i;

	if (v->mapped)
		on_unmap(&v->unmap.l, NULL);
	for (i = 0; i < (sizeof(*v) - offsetof(struct view, map)) / sizeof(*all); i++)
		DEAF(all[i]);
	if (v == focus)
		focus = NULL;
	wl_list_remove(&v->link);
	free(v);
}
static void on_gone(struct wl_listener *l, void *data) { drop_view(OF(l)); }
static void on_props(struct wl_listener *l, void *data) { send_props(OF(l)); }

/* xdg-shell */
static void first_commit(struct view *v)
{
	if (v->top) {
		wlr_xdg_toplevel_set_wm_capabilities(v->top, WLR_XDG_TOPLEVEL_WM_CAPABILITIES_MAXIMIZE | WLR_XDG_TOPLEVEL_WM_CAPABILITIES_FULLSCREEN | WLR_XDG_TOPLEVEL_WM_CAPABILITIES_MINIMIZE);
		if (v->top->requested.fullscreen || v->top->requested.maximized) {
			wlr_xdg_toplevel_set_size(v->top, screen_w, screen_h);
			wlr_xdg_toplevel_set_maximized(v->top, v->top->requested.maximized);
			wlr_xdg_toplevel_set_fullscreen(v->top, v->top->requested.fullscreen);
		} else {
			wlr_xdg_toplevel_set_bounds(v->top, screen_w, screen_h - 32);
			wlr_xdg_toplevel_set_size(v->top, 0, 0);
		}
	} else if (v->popup) {
		fit_popup(v);
		wlr_xdg_surface_schedule_configure(v->popup->base);
	}
}
static void want_max(struct wl_listener *l, void *data)
{
	struct view *v = OF(l);

	if (v->x)
		ask(v, "maximize", "\"on\":%d", v->x->maximized_horz || v->x->maximized_vert);
	else if (v->mapped)
		ask(v, "maximize", "\"on\":%d", v->top->requested.maximized);
	if (v->top && v->top->base->initialized)
		wlr_xdg_surface_schedule_configure(v->top->base);
}
static void want_full(struct wl_listener *l, void *data)
{
	struct view *v = OF(l);

	ask(v, "fullscreen", "\"on\":%d", v->x ? v->x->fullscreen : v->top->requested.fullscreen);
	if (v->top && v->top->base->initialized)
		wlr_xdg_surface_schedule_configure(v->top->base);
}
static void want_min(struct wl_listener *l, void *data)
{
	struct view *v = OF(l);
	struct wlr_xwayland_minimize_event *e = data;

	ask(v, "minimize", "\"on\":%d", v->x ? e->minimize : 1);
}
static void want_move(struct wl_listener *l, void *data)
{
	wlr_seat_pointer_notify_clear_focus(seat);	/* the rest of this press is not for the program */
	ask(OF(l), "move", NULL);
}
static void want_menu(struct wl_listener *l, void *data) { ask(OF(l), "menu", NULL); }
static void want_resize(struct wl_listener *l, void *data)
{
	struct view *v = OF(l);

	wlr_seat_pointer_notify_clear_focus(seat);
	ask(v, "resize", "\"edges\":%u", v->x ? ((struct wlr_xwayland_resize_event *)data)->edges : ((struct wlr_xdg_toplevel_resize_event *)data)->edges);
}
static void on_toplevel(struct wl_listener *l, void *data)
{
	struct wlr_xdg_toplevel *t = data;
	struct view *v = new_view();

	v->top = t;
	v->surface = t->base->surface;
	t->base->data = v;
	HEAR(t->base->surface->events.map, v->map, on_map, v);
	HEAR(t->base->surface->events.unmap, v->unmap, on_unmap, v);
	HEAR(t->events.destroy, v->destroy, on_gone, v);
	HEAR(t->events.set_title, v->title, on_props, v);
	HEAR(t->events.set_app_id, v->app, on_props, v);
	HEAR(t->events.set_parent, v->parent, on_props, v);
	HEAR(t->events.request_move, v->move, want_move, v);
	HEAR(t->events.request_resize, v->resize, want_resize, v);
	HEAR(t->events.request_maximize, v->max, want_max, v);
	HEAR(t->events.request_fullscreen, v->full, want_full, v);
	HEAR(t->events.request_minimize, v->min, want_min, v);
	HEAR(t->events.request_show_window_menu, v->menu, want_menu, v);
}
static void fit_popup(struct view *v)			/* on the screen, seen from the window it belongs to */
{
	struct view *t = v;
	struct wlr_box b = { 0, 0, screen_w, screen_h }, g;

	while (t && t->popup)
		t = view_of(t->popup->parent);
	if (!t)
		return;
	g = visible(t);
	b.x = g.x - t->px;
	b.y = g.y - t->py;
	wlr_xdg_popup_unconstrain_from_box(v->popup, &b);
}
static void on_reposition(struct wl_listener *l, void *data) { fit_popup(OF(l)); }
static void on_popup(struct wl_listener *l, void *data)
{
	struct wlr_xdg_popup *p = data;
	struct view *v = new_view();

	v->popup = p;
	v->surface = p->base->surface;
	HEAR(v->surface->events.map, v->map, on_map, v);
	HEAR(v->surface->events.unmap, v->unmap, on_unmap, v);
	HEAR(p->events.destroy, v->destroy, on_gone, v);
	HEAR(p->events.reposition, v->reposition, on_reposition, v);
	HEAR(v->surface->events.commit, v->geometry, on_props, v);
}
static void deco_mode(struct wl_listener *l, void *data)
{
	struct view *v = OF(l);

	if (v->deco && v->top->base->initialized)
		wlr_xdg_toplevel_decoration_v1_set_mode(v->deco, own_frame(v) ? WLR_XDG_TOPLEVEL_DECORATION_V1_MODE_CLIENT_SIDE : WLR_XDG_TOPLEVEL_DECORATION_V1_MODE_SERVER_SIDE);
	send_props(v);
}
static void deco_first(struct wl_listener *l, void *data)
{
	struct view *v = OF(l);

	if (v->top->base->initial_commit)
		deco_mode(l, NULL);
}
static void deco_gone(struct wl_listener *l, void *data)
{
	struct view *v = OF(l);

	v->deco = NULL;
	DEAF(v->deco_gone);
	DEAF(v->deco_mode);
	DEAF(v->decorations);
}
static void on_deco(struct wl_listener *l, void *data)
{
	struct wlr_xdg_toplevel_decoration_v1 *d = data;
	struct view *v = d->toplevel->base->data;

	if (!v)
		return;
	v->deco = d;
	HEAR(d->events.destroy, v->deco_gone, deco_gone, v);
	HEAR(d->events.request_mode, v->deco_mode, deco_mode, v);
	HEAR(v->surface->events.commit, v->decorations, deco_first, v);
	deco_mode(&v->deco_mode.l, NULL);
}

/* X11 */
static void x_configure(struct wl_listener *l, void *data)
{
	struct view *v = OF(l);
	struct wlr_xwayland_surface_configure_event *e = data;

	if (v->mapped && v->flags & (MAXED | FULL)) {
		wlr_xwayland_surface_configure(v->x, v->x->x, v->x->y, v->x->width, v->x->height);
		return;
	}
	if (v->mapped && !e->x && !e->y && now() - v->since < 4000) {
		/* Java wants what it takes for its place, the corner, as soon as it is shown: let the page decide */
		wlr_xwayland_surface_configure(v->x, v->px, v->py, e->width, e->height);
		return;
	}
	wlr_xwayland_surface_configure(v->x, e->x, e->y, e->width, e->height);
	if (v->mapped && e->mask & (XCB_CONFIG_WINDOW_X | XCB_CONFIG_WINDOW_Y))
		ask(v, "place", "\"x\":%d,\"y\":%d", e->x, e->y);
}
static void x_geometry(struct wl_listener *l, void *data)
{
	struct view *v = OF(l);

	if (is_or(v) && v->mapped)
		ask(v, "place", "\"x\":%d,\"y\":%d", v->x->x, v->x->y);
}
static void x_activate(struct wl_listener *l, void *data) { ask(OF(l), "activate", NULL); }
static void x_attention(struct wl_listener *l, void *data) { ask(OF(l), "attention", NULL); }
static void x_close(struct wl_listener *l, void *data) { wlr_xwayland_surface_close(((struct view *)OF(l))->x); }
static void x_picture(struct wl_listener *l, void *data) { send_icon(OF(l)); }
static void x_assoc(struct wl_listener *l, void *data)
{
	struct view *v = OF(l);

	v->surface = v->x->surface;
	HEAR(v->surface->events.map, v->map, on_map, v);
	HEAR(v->surface->events.unmap, v->unmap, on_unmap, v);
}
static void x_dissoc(struct wl_listener *l, void *data)
{
	struct view *v = OF(l);

	on_unmap(&v->unmap.l, NULL);
	DEAF(v->map);
	DEAF(v->unmap);
	v->surface = NULL;
}
static void on_x11(struct wl_listener *l, void *data)
{
	struct wlr_xwayland_surface *x = data;
	struct view *v = new_view();

	v->x = x;
	v->unmap.of = v;
	HEAR(x->events.associate, v->assoc, x_assoc, v);
	HEAR(x->events.dissociate, v->dissoc, x_dissoc, v);
	HEAR(x->events.destroy, v->destroy, on_gone, v);
	HEAR(x->events.request_configure, v->configure, x_configure, v);
	HEAR(x->events.request_move, v->move, want_move, v);
	HEAR(x->events.request_resize, v->resize, want_resize, v);
	HEAR(x->events.request_maximize, v->max, want_max, v);
	HEAR(x->events.request_fullscreen, v->full, want_full, v);
	HEAR(x->events.request_minimize, v->min, want_min, v);
	HEAR(x->events.request_activate, v->activate, x_activate, v);
	HEAR(x->events.request_demands_attention, v->attention, x_attention, v);
	HEAR(x->events.request_close, v->close, x_close, v);
	HEAR(x->events.set_title, v->title, on_props, v);
	HEAR(x->events.set_class, v->app, on_props, v);
	HEAR(x->events.set_parent, v->parent, on_props, v);
	HEAR(x->events.set_size_hints, v->hints, on_props, v);
	HEAR(x->events.set_decorations, v->decorations, on_props, v);
	HEAR(x->events.set_override_redirect, v->redirect, on_props, v);
	HEAR(x->events.set_geometry, v->geometry, x_geometry, v);
	HEAR(x->events.set_icon, v->picture, x_picture, v);
	if (x->surface)
		x_assoc(&v->assoc.l, NULL);
}

/* ------------------------------------------------- copy and paste */

static const char *const text_types[] = { "text/plain;charset=utf-8", "UTF8_STRING", "text/plain", "STRING", "TEXT" };
struct own_text { struct wlr_data_source base; char *text; size_t n; };
struct transfer { struct wl_event_source *ev; int fd; char *b; size_t n, at; };

static void transfer_end(struct transfer *t)
{
	wl_event_source_remove(t->ev);
	close(t->fd);
	free(t->b);
	free(t);
}
static int feed(int fd, uint32_t mask, void *data)
{
	struct transfer *t = data;
	ssize_t r = write(fd, t->b + t->at, t->n - t->at);

	if (r > 0)
		t->at += r;
	if ((r < 0 && errno != EAGAIN && errno != EINTR) || t->at == t->n)
		transfer_end(t);
	return 0;
}
static void own_send(struct wlr_data_source *s, const char *type, int32_t fd)
{
	struct own_text *o = wl_container_of(s, o, base);
	struct transfer *t = calloc(1, sizeof(*t));

	fcntl(fd, F_SETFL, O_NONBLOCK);
	t->fd = fd;
	t->b = malloc(o->n + 1);
	memcpy(t->b, o->text, t->n = o->n);
	t->ev = wl_event_loop_add_fd(loop, fd, WL_EVENT_WRITABLE, feed, t);
	if (!t->n)
		transfer_end(t);
}
static void own_destroy(struct wlr_data_source *s)
{
	struct own_text *o = wl_container_of(s, o, base);

	free(o->text);
	free(o);
}
static const struct wlr_data_source_impl own_impl = { .send = own_send, .destroy = own_destroy };

static void clipboard(const char *text, size_t n, bool last)
{
	static struct own_text *o;
	size_t i;

	if (!o) {
		o = calloc(1, sizeof(*o));
		wlr_data_source_init(&o->base, &own_impl);
		for (i = 0; i < sizeof(text_types) / sizeof(*text_types); i++)
			*(char **)wl_array_add(&o->base.mime_types, sizeof(char *)) = strdup(text_types[i]);
	}
	o->text = realloc(o->text, o->n + n + 1);
	memcpy(o->text + o->n, text, n);
	o->n += n;
	if (last) {
		wlr_seat_set_selection(seat, &o->base, wl_display_next_serial(display));
		o = NULL;
	}
}
static int collect(int fd, uint32_t mask, void *data)
{
	struct transfer *t = data;
	ssize_t r;
	size_t i;

	t->b = realloc(t->b, t->n + 65536);
	r = read(fd, t->b + t->n, 65536);
	if (r > 0 && t->n < 8 << 20) {
		t->n += r;
		return 0;
	}
	if (r < 0 && (errno == EAGAIN || errno == EINTR))
		return 0;
	for (i = 0; t->n && i < t->n; i += MAX_MSG - 8) {
		size_t k = t->n - i < MAX_MSG - 8 ? t->n - i : MAX_MSG - 8;

		begin(i + k == t->n ? 'S' : 's');
		memcpy(out + 1, t->b + i, k);
		n_out = k + 1;
		send_out();
	}
	transfer_end(t);
	return 0;
}
static void on_copy(struct wl_listener *l, void *data)
{
	struct wlr_seat_request_set_selection_event *e = data;
	struct wlr_data_source *s = e->source;
	struct transfer *t;
	int p[2];
	size_t i;
	char **m;

	wlr_seat_set_selection(seat, s, e->serial);
	if (!s || s->impl == &own_impl)
		return;
	for (i = 0; i < sizeof(text_types) / sizeof(*text_types); i++)
		wl_array_for_each(m, &s->mime_types)
			if (!strcmp(*m, text_types[i]))
				goto found;
	return;
found:
	if (pipe2(p, O_CLOEXEC))
		return;
	fcntl(p[0], F_SETFL, O_NONBLOCK);
	wlr_data_source_send(s, *m, p[1]);
	t = calloc(1, sizeof(*t));
	t->fd = p[0];
	t->ev = wl_event_loop_add_fd(loop, p[0], WL_EVENT_READABLE, collect, t);
}
static void on_primary(struct wl_listener *l, void *data)
{
	struct wlr_seat_request_set_primary_selection_event *e = data;

	wlr_seat_set_primary_selection(seat, e->source, e->serial);
}

/* drag and drop: the picture under the pointer is one more window */
static void on_want_drag(struct wl_listener *l, void *data)
{
	struct wlr_seat_request_start_drag_event *e = data;

	if (wlr_seat_validate_pointer_grab_serial(seat, e->origin, e->serial))
		wlr_seat_start_pointer_drag(seat, e->drag, e->serial);
	else
		wlr_data_source_destroy(e->drag->source);
}
static struct listener l_drag_end;
static void on_drag_end(struct wl_listener *l, void *data)
{
	DEAF(l_drag_end);
	say("g0");
}
static void on_drag(struct wl_listener *l, void *data)
{
	struct wlr_drag *d = data;
	struct view *v = NULL;

	if (d->icon) {
		v = new_view();
		v->icon = d->icon;
		v->surface = d->icon->surface;
		HEAR(v->surface->events.map, v->map, on_map, v);
		HEAR(v->surface->events.unmap, v->unmap, on_unmap, v);
		HEAR(d->icon->events.destroy, v->destroy, on_gone, v);
		if (v->surface->mapped)
			on_map(&v->map.l, NULL);
	}
	HEAR(d->events.destroy, l_drag_end, on_drag_end, NULL);
	say("g%u", v ? v->id : ~0u);
}

/* --------------------------------------------------------- pointer */

static void on_cursor(struct wl_listener *l, void *data)
{
	struct wlr_seat_pointer_request_set_cursor_event *e = data;

	if (e->seat_client != seat->pointer_state.focused_client)
		return;
	pointer_pic = e->surface ? e->surface->data : NULL;
	hot_x = e->hotspot_x;
	hot_y = e->hotspot_y;
	if (pointer_pic)
		send_pointer();
	else
		say("cnone");
}
static void on_shape(struct wl_listener *l, void *data)
{
	struct wlr_cursor_shape_manager_v1_request_set_shape_event *e = data;

	if (e->seat_client != seat->pointer_state.focused_client)
		return;
	pointer_pic = NULL;
	say("c%s", wlr_cursor_shape_v1_name(e->shape));
}

static struct listener l_constraint_gone;
static void constraint_gone(struct wl_listener *l, void *data)
{
	DEAF(l_constraint_gone);
	constraint = NULL;
	say("y0");
}
/* a program that wants the pointer gets it while it has the focus of the pointer */
static void look_for_constraint(void)
{
	struct wlr_surface *s = seat->pointer_state.focused_surface;
	struct wlr_pointer_constraint_v1 *c = s ? wlr_pointer_constraints_v1_constraint_for_surface(constraints, s, seat) : NULL;
	struct view *v = view_of(s);

	if (c == constraint)
		return;
	if (constraint) {
		DEAF(l_constraint_gone);
		wlr_pointer_constraint_v1_send_deactivated(constraint);
		if (!c)
			say("y0");
	}
	constraint = c;
	if (!c)
		return;
	HEAR(c->events.destroy, l_constraint_gone, constraint_gone, NULL);
	if (c->type == WLR_POINTER_CONSTRAINT_V1_LOCKED && v)
		say("y%u", v->id);
	else
		wlr_pointer_constraint_v1_send_activated(c);
}
static void on_constraint(struct wl_listener *l, void *data) { look_for_constraint(); }

static void offset_of(struct wlr_surface *s, int x, int y, void *data)
{
	if (s == seat->pointer_state.focused_surface)
		press_dx = x, press_dy = y;
}
static void pointer_at(uint32_t id, double x, double y)
{
	struct view *v = view_by_id(id);
	struct wlr_surface *s;
	struct wlr_box g;
	double sx, sy;

	if (!v || !v->surface || !v->mapped)
		return;
	g = visible(v);
	x += g.x;
	y += g.y;
	if (buttons && !seat->drag && seat->pointer_state.focused_surface) {	/* who got the press gets the rest */
		wlr_seat_pointer_notify_motion(seat, now(), x - press_dx, y - press_dy);
	} else {
		s = wlr_surface_surface_at(v->surface, x, y, &sx, &sy);
		if (!s)
			s = v->surface, sx = x, sy = y;
		if (s != seat->pointer_state.focused_surface)
			wlr_seat_pointer_notify_enter(seat, s, sx, sy);
		else
			wlr_seat_pointer_notify_motion(seat, now(), sx, sy);
		look_for_constraint();
	}
	wlr_seat_pointer_notify_frame(seat);
}
static void button(int code, int state)
{
	if (state && !buttons) {
		struct view *v = view_of(seat->pointer_state.focused_surface);

		press_dx = press_dy = 0;
		if (v)
			wlr_surface_for_each_surface(v->surface, offset_of, NULL);
	}
	buttons += state ? 1 : buttons ? -1 : 0;
	wlr_seat_pointer_notify_button(seat, now(), code, state ? WL_POINTER_BUTTON_STATE_PRESSED : WL_POINTER_BUTTON_STATE_RELEASED);
	wlr_seat_pointer_notify_frame(seat);
}

/* -------------------------------------------------------- keyboard */

static const struct wlr_keyboard_impl keyboard_impl = { .name = "page" };
static void on_key(struct wl_listener *l, void *data)
{
	struct wlr_keyboard_key_event *e = data;

	wlr_seat_keyboard_notify_key(seat, e->time_msec, e->keycode, e->state);
}
static void on_modifiers(struct wl_listener *l, void *data) { wlr_seat_keyboard_notify_modifiers(seat, &keyboard.modifiers); }
static void key(uint32_t code, bool down)
{
	struct wlr_keyboard_key_event e = {
		.time_msec = now(), .keycode = code, .update_state = true,
		.state = down ? WL_KEYBOARD_KEY_STATE_PRESSED : WL_KEYBOARD_KEY_STATE_RELEASED,
	};

	wlr_keyboard_notify_key(&keyboard, &e);
}
static void repeat(uint32_t code)
{
	static int64_t last;
	int64_t t = now();

	/* Repeats come from here, not from the programs, which would go on after the key is up when
	 * they are slow.  One that has not shown the last one yet gets no more for a while. */
	if (!focus || (focus->offered && t - last < 200))
		return;
	last = t;
	focus->offered = true;
	key(code, false);
	key(code, true);
}
static struct xkb_keymap *layout_map;		/* without the spare keys, see type() */
static void find_spare(void);
static void set_layout(const char *name, const char *variant)
{
	static char have[128];
	char want[128];
	struct xkb_rule_names r = { .rules = "evdev", .model = "pc105", .layout = name, .variant = variant };
	struct xkb_keymap *m;

	snprintf(want, sizeof(want), "%s %s", name, variant);
	if (!strcmp(have, want))
		return;
	m = xkb_keymap_new_from_names(xkb, &r, XKB_KEYMAP_COMPILE_NO_FLAGS);
	if (!m) {
		if (!have[0])
			set_layout("us", "");
		return;
	}
	strcpy(have, want);
	wlr_keyboard_set_keymap(&keyboard, m);
	xkb_keymap_unref(layout_map);
	layout_map = m;
	find_spare();
	wlr_keyboard_set_repeat_info(&keyboard, 0, 0);
}
/*
 * What no key of the layout gives gets one that has no use otherwise, and
 * keeps it for a while: X11 programs look at the keymap some time later.
 */
#define SPARE 32
static struct { uint32_t code, chr; } spare[SPARE];
static int n_spare, next_spare;

static void find_spare(void)
{
	xkb_keycode_t k;

	n_spare = next_spare = 0;
	memset(spare, 0, sizeof(spare));
	for (k = 255; k > 90 && n_spare < SPARE; k--)
		if (!xkb_keymap_num_layouts_for_key(layout_map, k))
			spare[n_spare++].code = k;
}
static void use_spare(void)			/* layout_map and the spare keys */
{
	char *t = xkb_keymap_get_as_string(layout_map, XKB_KEYMAP_FORMAT_TEXT_V1), *codes, *syms, *out;
	struct xkb_keymap *m = NULL;
	struct wlr_keyboard_modifiers was = keyboard.modifiers;
	size_t size;
	FILE *f;
	int i;

	codes = t ? strstr(t, "xkb_keycodes") : NULL;
	codes = codes ? strstr(codes, "\n};") : NULL;
	syms = codes ? strstr(codes, "xkb_symbols") : NULL;
	syms = syms ? strstr(syms, "\n};") : NULL;
	if (syms) {
		f = open_memstream(&out, &size);
		fwrite(t, 1, codes - t, f);
		for (i = 0; i < n_spare; i++)
			if (spare[i].chr)
				fprintf(f, "\n<V%02d> = %u;", i, spare[i].code);
		fwrite(codes, 1, syms - codes, f);
		for (i = 0; i < n_spare; i++)
			if (spare[i].chr == '\n')
				fprintf(f, "\nkey <V%02d> { [ Return ] };", i);
			else if (spare[i].chr)
				fprintf(f, "\nkey <V%02d> { [ U%04X ] };", i, spare[i].chr);
		fputs(syms, f);
		fclose(f);
		m = xkb_keymap_new_from_string(xkb, out, XKB_KEYMAP_FORMAT_TEXT_V1, XKB_KEYMAP_COMPILE_NO_FLAGS);
		free(out);
	}
	free(t);
	if (!m)
		return;
	wlr_keyboard_set_keymap(&keyboard, m);
	wlr_keyboard_notify_modifiers(&keyboard, was.depressed, was.latched, was.locked, was.group);
	xkb_keymap_unref(m);
}
static void type(const char *s, size_t n)
{
	uint32_t keys[SPARE], u;
	size_t i = 0, k, j;
	bool new;

	while (i < n && n_spare) {
		for (k = 0, new = false; i < n && k < SPARE / 2; k++) {		/* not those of this turn again */
			int more = (s[i] & 0xe0) == 0xc0 ? 1 : (s[i] & 0xf0) == 0xe0 ? 2 : (s[i] & 0xf8) == 0xf0 ? 3 : 0;

			u = more ? s[i] & (0x3f >> more) : s[i] & 127;
			for (i++; more-- && i < n; i++)
				u = u << 6 | (s[i] & 63);
			for (j = 0; j < n_spare && spare[j].chr != u; j++)
				;
			if (j == n_spare) {
				j = next_spare;
				next_spare = (next_spare + 1) % n_spare;
				spare[j].chr = u;
				new = true;
			}
			keys[k] = spare[j].code - 8;
		}
		if (new)
			use_spare();
		for (j = 0; j < k; j++) {
			key(keys[j], true);
			key(keys[j], false);
		}
	}
}
static void lock_keys(int caps, int num)
{
	xkb_mod_mask_t want = 0;
	xkb_mod_index_t c, n;

	if (!keyboard.keymap)
		return;
	c = xkb_keymap_mod_get_index(keyboard.keymap, XKB_MOD_NAME_CAPS);
	n = xkb_keymap_mod_get_index(keyboard.keymap, XKB_MOD_NAME_NUM);
	if (caps && c != XKB_MOD_INVALID)
		want |= 1u << c;
	if (num && n != XKB_MOD_INVALID)
		want |= 1u << n;
	if (want != keyboard.modifiers.locked)
		wlr_keyboard_notify_modifiers(&keyboard, keyboard.modifiers.depressed, keyboard.modifiers.latched, want, keyboard.modifiers.group);
}

/* --------------------------------------------------- from the page */

static void rescale(struct wlr_surface *s, int x, int y, void *data)
{
	wlr_surface_set_preferred_buffer_scale(s, scale);
	wlr_fractional_scale_v1_notify_scale(s, scale);
}
static void set_screen(int w, int h, float f)
{
	struct wlr_output_state s;
	struct view *v;

	if (w < 64 || h < 64 || w > 16384 || h > 16384 || f < 1 || f > 4)
		return;
	screen_w = w;
	screen_h = h;
	wlr_output_state_init(&s);
	wlr_output_state_set_enabled(&s, true);
	wlr_output_state_set_custom_mode(&s, w * f, h * f, 60000);
	wlr_output_state_set_scale(&s, f);
	if (!wlr_output_commit_state(output, &s))
		wlr_log(WLR_ERROR, "the screen cannot be %dx%d", w, h);
	wlr_output_state_finish(&s);
	if (f != scale) {
		scale = f;
		wl_list_for_each(v, &views, link)
			if (v->surface)
				wlr_surface_for_each_surface(v->surface, rescale, NULL);
	}
	if (xwl && xwl->xwm) {
		struct wlr_box b = { 0, 0, w, h };

		wlr_xwayland_set_workareas(xwl, &b, 1);
	}
}
static void configure(struct view *v, int x, int y, int w, int h, uint32_t flags)
{
	uint32_t was = v->flags;

	v->px = x;
	v->py = y;
	v->flags = flags;
	if (v->x) {
		wlr_xwayland_surface_configure(v->x, x, y, w ? w : v->x->width, h ? h : v->x->height);
		if ((was ^ flags) & MAXED)
			wlr_xwayland_surface_set_maximized(v->x, flags & MAXED, flags & MAXED);
		if ((was ^ flags) & FULL)
			wlr_xwayland_surface_set_fullscreen(v->x, flags & FULL);
	} else if (v->top && v->top->base->initialized) {
		if (w != v->top->scheduled.width || h != v->top->scheduled.height)
			wlr_xdg_toplevel_set_size(v->top, w, h);
		if ((was ^ flags) & MAXED)
			wlr_xdg_toplevel_set_maximized(v->top, flags & MAXED);
		if ((was ^ flags) & FULL)
			wlr_xdg_toplevel_set_fullscreen(v->top, flags & FULL);
		if ((was ^ flags) & RESIZING)
			wlr_xdg_toplevel_set_resizing(v->top, flags & RESIZING);
		if ((was ^ flags) & TILED)
			wlr_xdg_toplevel_set_tiled(v->top, flags & TILED ? WLR_EDGE_TOP | WLR_EDGE_BOTTOM | WLR_EDGE_LEFT | WLR_EDGE_RIGHT : 0);
	}
}
static void message(char *m, size_t n)
{
	char a[64] = "us", b[64] = "";
	double p[4] = { 0 };
	int i[6] = { 0 };
	struct view *v;

	m[n] = 0;
	switch (m[0]) {
	case 'o':
		if (warm)		/* the page is there and will be busy for a moment */
			wl_event_source_timer_update(warm, 2500);
		if (sscanf(m + 1, "%d %d %lf %60s %60s", &i[0], &i[1], &p[0], a, b) >= 3) {
			set_screen(i[0], i[1], p[0]);
			set_layout(a, b);
			lock_keys(0, 1);
		}
		break;
	case 'c':
		if (sscanf(m + 1, "%d %d %d %d %d %d", &i[0], &i[1], &i[2], &i[3], &i[4], &i[5]) == 6 && (v = view_by_id(i[0])))
			configure(v, i[1], i[2], i[3], i[4], i[5]);
		break;
	case 'f':
		set_focus(view_by_id(atoi(m + 1)));
		break;
	case 'v':
		if (sscanf(m + 1, "%d %d", &i[0], &i[1]) == 2 && (v = view_by_id(i[0]))) {
			v->hidden = !i[1];
			if (v->x)
				wlr_xwayland_surface_set_minimized(v->x, v->hidden);
			if (v->top)
				wlr_xdg_toplevel_set_suspended(v->top, v->hidden);
			if (!v->hidden)
				schedule_frames();
		}
		break;
	case 'm':
		if (sscanf(m + 1, "%d %lf %lf", &i[0], &p[0], &p[1]) == 3)
			pointer_at(i[0], p[0], p[1]);
		break;
	case 'l':
		if (!buttons || seat->drag) {
			wlr_seat_pointer_notify_clear_focus(seat);
			look_for_constraint();
		}
		break;
	case 'b':
		if (sscanf(m + 1, "%d %d", &i[0], &i[1]) == 2)
			button(i[0], i[1]);
		break;
	case 'a':
		if (sscanf(m + 1, "%lf %lf %d %d", &p[0], &p[1], &i[0], &i[1]) == 4) {
			enum wl_pointer_axis_source src = i[0] || i[1] ? WL_POINTER_AXIS_SOURCE_WHEEL : WL_POINTER_AXIS_SOURCE_CONTINUOUS;

			if (p[0])
				wlr_seat_pointer_notify_axis(seat, now(), WL_POINTER_AXIS_VERTICAL_SCROLL, p[0], i[0], src, WL_POINTER_AXIS_RELATIVE_DIRECTION_IDENTICAL);
			if (p[1])
				wlr_seat_pointer_notify_axis(seat, now(), WL_POINTER_AXIS_HORIZONTAL_SCROLL, p[1], i[1], src, WL_POINTER_AXIS_RELATIVE_DIRECTION_IDENTICAL);
			wlr_seat_pointer_notify_frame(seat);
		}
		break;
	case 'R':
		if (sscanf(m + 1, "%lf %lf", &p[0], &p[1]) == 2) {
			wlr_relative_pointer_manager_v1_send_relative_motion(relative, seat, now() * 1000ull, p[0], p[1], p[0], p[1]);
			wlr_seat_pointer_notify_frame(seat);
		}
		break;
	case 'Y':
		if (constraint && m[1] == '1')
			wlr_pointer_constraint_v1_send_activated(constraint);
		else if (constraint)
			wlr_pointer_constraint_v1_send_deactivated(constraint);
		break;
	case 'k':
		if (sscanf(m + 1, "%d %d", &i[0], &i[1]) == 2) {
			if (i[1] == 2)
				repeat(i[0]);
			else
				key(i[0], i[1]);
		}
		break;
	case 'T':
		type(m + 1, n - 1);
		break;
	case 'K':
		while (keyboard.num_keycodes)
			key(keyboard.keycodes[0], false);
		break;
	case 'M':
		if (sscanf(m + 1, "%d %d", &i[0], &i[1]) == 2)
			lock_keys(i[0], i[1]);
		break;
	case 'p': case 'P':
		clipboard(m + 1, n - 1, m[0] == 'P');
		break;
	case 'd':
		if (wlr_seat_pointer_has_grab(seat) && !seat->drag)
			wlr_seat_pointer_end_grab(seat);
		break;
	case 'x':
		v = view_by_id(atoi(m + 1));
		if (v && v->x)
			wlr_xwayland_surface_close(v->x);
		else if (v && v->top)
			wlr_xdg_toplevel_send_close(v->top);
		break;
	case 'X':
		v = view_by_id(atoi(m + 1));
		if (v && v->x && v->x->pid > 1) {
			kill(v->x->pid, SIGKILL);
		} else if (v && v->top) {
			pid_t pid;

			wl_client_get_credentials(wl_resource_get_client(v->top->resource), &pid, NULL, NULL);
			if (pid > 1)
				kill(pid, SIGKILL);
		}
		break;
	}
}
static int from_page(int fd, uint32_t mask, void *data)
{
	static char m[65537];
	ssize_t n;
	int left = 64;

	while (left-- && (n = read(fd, m, sizeof(m) - 1)) > 0)
		message(m, n);
	return 0;
}

/* ----------------------------------------------------------- start */

static void on_activate(struct wl_listener *l, void *data)
{
	struct wlr_xdg_activation_v1_request_activate_event *e = data;

	ask(view_of(e->surface), e->token->surface ? "activate" : "attention", NULL);
}
static void on_xready(struct wl_listener *l, void *data)
{
	struct wlr_box b = { 0, 0, screen_w, screen_h };
	pid_t pid = 0;

	wlr_xwayland_set_seat(xwl, seat);
	wlr_xwayland_set_workareas(xwl, &b, 1);
	/* Whoever used Wine before will do so again: what it needs in the background can start now, too. */
	if (warmed && !access("/root/.wine/.used", F_OK) && !(pid = fork())) {
		if (fork())		/* whose child it is then does not matter to us */
			_exit(0);
		setsid();
		execl("/bin/sh", "sh", "-c", "sleep 3; exec wine --warm", (char *)0);
		_exit(1);
	}
	if (pid > 0)
		waitpid(pid, NULL, 0);
	warmed = false;
}
static int on_signal(int sig, void *data)
{
	wl_display_terminate(display);
	return 0;
}

/* A program knocks and goes away again: that starts Xwayland. */
static int on_warm(void *data)
{
	struct sockaddr_un a = { .sun_family = AF_UNIX };
	int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);

	snprintf(a.sun_path, sizeof(a.sun_path), "/tmp/.X11-unix/X%s", xwl->display_name + 1);
	connect(fd, (struct sockaddr *)&a, sizeof(a));
	close(fd);
	wl_event_source_remove(warm);
	warm = NULL;
	warmed = true;
	return 0;
}

int main(int argc, char **argv)
{
	static const uint32_t formats[] = { DRM_FORMAT_ARGB8888, DRM_FORMAT_XRGB8888, DRM_FORMAT_ABGR8888, DRM_FORMAT_XBGR8888 };
	static struct listener hear[20];
	struct listener *h = hear;
	struct wlr_backend *backend;
	struct wlr_xdg_shell *shell;
	struct wlr_xdg_activation_v1 *activation;

	wlr_log_init(getenv("DUSK_DEBUG") ? WLR_DEBUG : WLR_ERROR, NULL);
	signal(SIGPIPE, SIG_IGN);
	host = open(getenv("DUSK_PAGE") ?: "/dev/hostwin", O_RDWR | O_NONBLOCK | O_CLOEXEC);
	if (host < 0)
		perror("dusk: /dev/hostwin");
	wl_list_init(&views);
	display = wl_display_create();
	loop = wl_display_get_event_loop(display);
	wl_event_loop_add_signal(loop, SIGTERM, on_signal, NULL);
	wl_event_loop_add_signal(loop, SIGINT, on_signal, NULL);
	tick = wl_event_loop_add_timer(loop, on_tick, NULL);

	backend = wlr_headless_backend_create(loop);
	output = wlr_headless_add_output(backend, screen_w, screen_h);
	wlr_output_set_name(output, "page");
	wlr_output_set_description(output, "The web page around the machine");
	set_screen(screen_w, screen_h, 1);
	layout = wlr_output_layout_create(display);
	wlr_output_layout_add(layout, output, 0, 0);
	wlr_output_create_global(output, display);

	compositor = wlr_compositor_create(display, 6, NULL);
	HEAR(compositor->events.new_surface, *h, on_surface, NULL), h++;
	wlr_subcompositor_create(display);
	wlr_shm_create(display, 2, formats, 4);
	offer_gpu();
	wlr_data_device_manager_create(display);
	wlr_primary_selection_v1_device_manager_create(display);
	wlr_data_control_manager_v1_create(display);
	wlr_viewporter_create(display);
	wlr_fractional_scale_manager_v1_create(display, 1);
	wlr_xdg_output_manager_v1_create(display, layout);
	relative = wlr_relative_pointer_manager_v1_create(display);
	constraints = wlr_pointer_constraints_v1_create(display);
	HEAR(constraints->events.new_constraint, *h, on_constraint, NULL), h++;
	kde = wlr_server_decoration_manager_create(display);
	wlr_server_decoration_manager_set_default_mode(kde, WLR_SERVER_DECORATION_MANAGER_MODE_SERVER);
	HEAR(wlr_xdg_decoration_manager_v1_create(display)->events.new_toplevel_decoration, *h, on_deco, NULL), h++;
	HEAR(wlr_cursor_shape_manager_v1_create(display, 1)->events.request_set_shape, *h, on_shape, NULL), h++;
	activation = wlr_xdg_activation_v1_create(display);
	HEAR(activation->events.request_activate, *h, on_activate, NULL), h++;
	shell = wlr_xdg_shell_create(display, 6);
	HEAR(shell->events.new_toplevel, *h, on_toplevel, NULL), h++;
	HEAR(shell->events.new_popup, *h, on_popup, NULL), h++;

	seat = wlr_seat_create(display, "seat0");
	wlr_seat_set_capabilities(seat, WL_SEAT_CAPABILITY_POINTER | WL_SEAT_CAPABILITY_KEYBOARD);
	HEAR(seat->events.request_set_cursor, *h, on_cursor, NULL), h++;
	HEAR(seat->events.request_set_selection, *h, on_copy, NULL), h++;
	HEAR(seat->events.request_set_primary_selection, *h, on_primary, NULL), h++;
	HEAR(seat->events.request_start_drag, *h, on_want_drag, NULL), h++;
	HEAR(seat->events.start_drag, *h, on_drag, NULL), h++;
	xkb = xkb_context_new(XKB_CONTEXT_NO_FLAGS);
	wlr_keyboard_init(&keyboard, &keyboard_impl, "page");
	HEAR(keyboard.events.key, *h, on_key, NULL), h++;
	HEAR(keyboard.events.modifiers, *h, on_modifiers, NULL), h++;
	if (argc > 1)			/* else the page says which one, and it takes a while to load */
		set_layout(argv[1], "");
	wlr_seat_set_keyboard(seat, &keyboard);

	if (wl_display_add_socket(display, "wayland-0")) {
		perror("dusk: the socket wayland-0");
		return 1;
	}
	xwl = wlr_xwayland_create(display, compositor, true);
	if (xwl) {
		HEAR(xwl->events.new_surface, *h, on_x11, NULL), h++;
		HEAR(xwl->events.ready, *h, on_xready, NULL), h++;
		wlr_log(WLR_INFO, "X11 is %s", xwl->display_name);
	}
	/*
	 * Xwayland takes two seconds to start, most of it for OpenGL.  So it does that before the first program wants it, and does
	 * not end after the last one.
	 */
	if (xwl && sysconf(_SC_PHYS_PAGES) / 256 > 700) {
		xwl->server->options.terminate_delay = 1000000;		/* the most it can count in milliseconds: eleven days */
		warm = wl_event_loop_add_timer(loop, on_warm, NULL);
	}
	/* for Xwayland, which asks for libraries of a graphics card that is not there */
	if (gpu < 0)			/* else the real ones */
		setenv("LD_LIBRARY_PATH", "/usr/lib/vesper/nogpu", 1);
	wl_event_loop_add_fd(loop, host, WL_EVENT_READABLE, from_page, NULL);
	say("r");
	wl_display_run(display);
	wl_display_destroy_clients(display);
	return 0;
}
