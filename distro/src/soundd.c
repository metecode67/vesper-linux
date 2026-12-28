/*
 * soundd: sound for programs that speak only PulseAudio's native protocol, as Firefox, many games and most of what is made with Qt do.
 *
 * It mixes nothing.  Each stream of a program becomes a stream of the sound card (kernel/arch/wasm/drivers/sound.c), which has enough of
 * them; the page mixes them, changes their sampling rates and their volumes.  So this has to do little more than to pass data on, to ask
 * for more in time, and to tell the programs where they are.
 *
 * The protocol, version 35: a client writes frames of five big-endian words (length, stream or ~0, offset, flags) and data.  Frames for
 * stream ~0 are commands: values that each begin with a letter for their type (see put_ and get_ below), the first two being the number of
 * the command and a tag that comes back with the reply.  Shared memory is not offered, so the sound comes through the socket.
 * There is no microphone: the only source is the monitor of the loudspeakers, as on a computer without one, and it is always silent.
 *
 * soundd [-v] [SOCKET]     at a socket that is not there yet.  Without one, the socket is standard input: init listens at it, starts this
 *                          when the first program connects (svc_start in vesper.c), and again after it has ended for want of programs.
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

#define VERSION 35
#define NONE 0xffffffffu
#define NORM 0x10000u			/* a volume of 100 % */
#define SINK "vesper"
#define MONITOR "vesper.monitor"

typedef uint8_t u8;
typedef uint32_t u32;
typedef int64_t s64;
enum { P_ERROR, P_TIMEOUT, P_REPLY, P_CREATE_PLAYBACK, P_DELETE_PLAYBACK, P_CREATE_RECORD, P_DELETE_RECORD, P_EXIT, P_AUTH, P_SET_CLIENT_NAME, P_LOOKUP_SINK, P_LOOKUP_SOURCE,
	P_DRAIN, P_STAT, P_PLAYBACK_LATENCY, P_CREATE_UPLOAD, P_DELETE_UPLOAD, P_FINISH_UPLOAD, P_PLAY_SAMPLE, P_REMOVE_SAMPLE, P_SERVER_INFO, P_SINK_INFO, P_SINK_LIST, P_SOURCE_INFO,
	P_SOURCE_LIST, P_MODULE_INFO, P_MODULE_LIST, P_CLIENT_INFO, P_CLIENT_LIST, P_INPUT_INFO, P_INPUT_LIST, P_OUTPUT_INFO, P_OUTPUT_LIST, P_SAMPLE_INFO, P_SAMPLE_LIST, P_SUBSCRIBE,
	P_SINK_VOLUME, P_INPUT_VOLUME, P_SOURCE_VOLUME, P_SINK_MUTE, P_SOURCE_MUTE, P_CORK, P_FLUSH, P_TRIGGER, P_DEFAULT_SINK, P_DEFAULT_SOURCE, P_PLAYBACK_NAME, P_RECORD_NAME,
	P_KILL_CLIENT, P_KILL_INPUT, P_KILL_OUTPUT, P_LOAD_MODULE, P_UNLOAD_MODULE, P_RECORD_LATENCY = 57, P_CORK_RECORD, P_FLUSH_RECORD, P_PREBUF, P_REQUEST, P_OVERFLOW, P_UNDERFLOW,
	P_PLAYBACK_KILLED, P_RECORD_KILLED, P_EVENT, P_MOVE_INPUT, P_MOVE_OUTPUT, P_INPUT_MUTE, P_SUSPEND_SINK, P_SUSPEND_SOURCE, P_PLAYBACK_ATTR, P_RECORD_ATTR, P_PLAYBACK_RATE, P_RECORD_RATE,
	P_RECORD_PROPS = 80, P_PLAYBACK_PROPS, P_CLIENT_PROPS, P_NO_RECORD_PROPS, P_NO_PLAYBACK_PROPS, P_NO_CLIENT_PROPS, P_STARTED, P_EXTENSION, P_CARD_INFO, P_CARD_LIST, P_CARD_PROFILE,
	P_SINK_PORT = 96, P_SOURCE_PORT, P_OUTPUT_VOLUME, P_OUTPUT_MUTE, P_MESSAGE = 104 };
enum { E_ACCESS = 1, E_COMMAND, E_INVALID, E_EXIST, E_NOENTITY, E_PROTOCOL = 7, E_INTERNAL = 10, E_KILLED = 12, E_MODINIT = 14, E_BADSTATE, E_TOOLARGE = 18, E_NOTSUPPORTED, E_NOEXTENSION = 21 };
enum { ON_SINK, ON_SOURCE, ON_INPUT, ON_OUTPUT, ON_CLIENT = 5, NEW = 0, CHANGE = 0x10, GONE = 0x20 };

struct buf { u8 *p; size_t n, cap; };
struct prop { char *k; u8 *v; u32 n; };
struct props { struct prop *l; int n; };
struct spec { u8 format, channels, map[32]; u32 rate; };
struct volume { u8 n; u32 v[32]; };
struct client {
	struct client *next;
	int fd;
	u32 index, version, events;	/* events: the kinds that it wants to hear of */
	bool ok, gone;
	struct buf in, out;
	size_t from;			/* of out, this much is sent */
	struct props props;
};
struct stream {
	struct stream *next;
	struct client *c;
	u32 index;
	bool record, corked, started, muted, under, playing, force, held;	/* held: ran dry, and waits for some more */
	struct spec spec;
	struct volume vol;
	struct props props;
	int fs;				/* bytes in a frame of the client's */
	u32 maxlength, tlength, prebuf, minreq, fragsize;
	s64 asked;			/* requested and not yet here, as libpulse counts it: below 0 if the program sent more */
	s64 windex, moved, played;	/* bytes: written by the client, handed to the card, heard */
	u8 *q;				/* what is between moved and end; byte i is at i % qsize */
	size_t qsize;
	s64 end;
	bool draining;
	u32 drain_tag;
	s64 since, begun;		/* since: when it ran dry (us); begun: its `played` at the start */
	/* the card's side */
	int fd, sub, afs, ach;
	u8 aformat, order[8];		/* order: which of the client's channels goes where, 255: none */
	bool direct;
	long abuf, period;		/* frames */
	s64 clock, taken;		/* recording: when it started (us), frames given */
};
static struct client *clients;
static struct stream *streams;
static u32 next_index = 1, cookie;
static int ctl = -1, verbose;
static u32 master = 100, master_on = 1;

static void note(const char *f, ...)
{
	va_list a;

	if (!verbose)
		return;
	va_start(a, f);
	vfprintf(stderr, f, a);
	va_end(a);
	fputc('\n', stderr);
}
static s64 now_us(void)
{
	struct timespec t;

	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec * 1000000ll + t.tv_nsec / 1000;
}
static void *need(void *p) { if (!p) abort(); return p; }

/* -------------------------------------------------------- values, written */

static u8 *grow(struct buf *b, size_t n)
{
	if (b->n + n > b->cap)
		b->p = need(realloc(b->p, b->cap = (b->n + n) * 2 + 256));
	b->n += n;
	return b->p + b->n - n;
}
static void put_raw(struct buf *b, const void *p, size_t n) { if (n) memcpy(grow(b, n), p, n); }
static void put_be(struct buf *b, u32 v) { v = __builtin_bswap32(v); put_raw(b, &v, 4); }
static void put_c(struct buf *b, u8 c) { *grow(b, 1) = c; }
static void put_u32(struct buf *b, u32 v) { put_c(b, 'L'); put_be(b, v); }
static void put_u8(struct buf *b, u8 v) { put_c(b, 'B'); put_c(b, v); }
static void put_bool(struct buf *b, bool v) { put_c(b, v ? '1' : '0'); }
static void put_64(struct buf *b, char type, uint64_t v) { put_c(b, type); put_be(b, v >> 32); put_be(b, v); }
static void put_usec(struct buf *b, s64 v) { put_64(b, 'U', v < 0 ? 0 : v); }
static void put_str(struct buf *b, const char *s) { if (!s) put_c(b, 'N'); else { put_c(b, 't'); put_raw(b, s, strlen(s) + 1); } }
static void put_time(struct buf *b, u32 s, u32 us) { put_c(b, 'T'); put_be(b, s); put_be(b, us); }
static void put_spec(struct buf *b, const struct spec *s) { put_c(b, 'a'); put_c(b, s->format); put_c(b, s->channels); put_be(b, s->rate); }
static void put_map(struct buf *b, const struct spec *s) { put_c(b, 'm'); put_c(b, s->channels); put_raw(b, s->map, s->channels); }
static void put_volume(struct buf *b, const struct volume *v) { int i; put_c(b, 'v'); put_c(b, v->n); for (i = 0; i < v->n; i++) put_be(b, v->v[i]); }
static void put_props(struct buf *b, const struct props *p)
{
	int i;

	put_c(b, 'P');
	for (i = 0; i < p->n; i++) {
		put_str(b, p->l[i].k);
		put_u32(b, p->l[i].n);
		put_c(b, 'x');
		put_be(b, p->l[i].n);
		put_raw(b, p->l[i].v, p->l[i].n);
	}
	put_str(b, NULL);
}

/* ----------------------------------------------------------- values, read */

struct in { const u8 *p, *e; bool bad; };
static const u8 *take(struct in *i, size_t n)
{
	static const u8 none[4096];
	const u8 *p = i->p;

	if (i->bad || (size_t)(i->e - p) < n) {
		i->bad = true;
		return none;
	}
	i->p += n;
	return p;
}
static bool tag(struct in *i, char c)
{
	if (*take(i, 1) != c)
		i->bad = true;
	return !i->bad;
}
static u32 get_be(struct in *i) { u32 v; memcpy(&v, take(i, 4), 4); return __builtin_bswap32(v); }
static u32 get_u32(struct in *i) { return tag(i, 'L') ? get_be(i) : 0; }
static u8 get_u8(struct in *i) { return tag(i, 'B') ? *take(i, 1) : 0; }
static bool get_bool(struct in *i) { u8 c = *take(i, 1); if (c != '0' && c != '1') i->bad = true; return c == '1'; }
static const char *get_str(struct in *i)
{
	u8 c = *take(i, 1);
	const u8 *z;

	if (c == 'N')
		return NULL;
	z = c == 't' && !i->bad ? memchr(i->p, 0, i->e - i->p) : NULL;
	if (!z) {
		i->bad = true;
		return "";
	}
	return (const char *)take(i, z - i->p + 1);
}
static void get_spec(struct in *i, struct spec *s) { tag(i, 'a'); s->format = *take(i, 1); s->channels = *take(i, 1); s->rate = get_be(i); if (s->channels > 32) i->bad = true; }
static void get_map(struct in *i, struct spec *s) { u8 n; tag(i, 'm'); n = *take(i, 1); if (n > 32) i->bad = true; else memcpy(s->map, take(i, n), n); }
static void get_volume(struct in *i, struct volume *v) { int k; tag(i, 'v'); v->n = *take(i, 1); if (v->n > 32) { v->n = 0; i->bad = true; } for (k = 0; k < v->n; k++) v->v[k] = get_be(i); }
static struct prop *find(const struct props *p, const char *k)
{
	int i;

	for (i = 0; i < p->n; i++)
		if (!strcmp(p->l[i].k, k))
			return &p->l[i];
	return NULL;
}
static const char *text(const struct props *p, const char *k)
{
	struct prop *x = find(p, k);

	return x && x->n && !x->v[x->n - 1] ? (const char *)x->v : NULL;
}
static void set(struct props *p, const char *k, const void *v, u32 n, bool over)
{
	struct prop *x = find(p, k);

	if (x && !over)
		return;
	if (!x) {
		if (p->n >= 200)
			return;
		p->l = need(realloc(p->l, (p->n + 1) * sizeof(*p->l)));
		x = &p->l[p->n++];
		x->k = need(strdup(k));
	} else
		free(x->v);
	x->v = need(malloc(n + 1));
	memcpy(x->v, v, n);
	x->v[n] = 0;
	x->n = n;
}
static void set_text(struct props *p, const char *k, const char *v) { set(p, k, v, strlen(v) + 1, true); }
static void drop(struct props *p, const char *k)
{
	struct prop *x = find(p, k);

	if (!x)
		return;
	free(x->k);
	free(x->v);
	*x = p->l[--p->n];
}
static void clear(struct props *p) { while (p->n) drop(p, p->l[0].k); free(p->l); p->l = NULL; }
static void get_props(struct in *i, struct props *p, bool over)
{
	const char *k;

	tag(i, 'P');
	while (!i->bad && (k = get_str(i))) {
		u32 n = get_u32(i);

		tag(i, 'x');
		if (get_be(i) != n || n > 1 << 20)
			i->bad = true;
		const u8 *v = take(i, i->bad ? 0 : n);
		if (!i->bad)
			set(p, k, v, n, over);
	}
}

/* --------------------------------------------------------------- the card */

/* PulseAudio's formats: bytes in a sample, and ALSA's number for what the card gets */
static const struct { u8 size, alsa, out; bool swap; const char *name; } formats[] = {
	{ 1, 1, 1, false, "u8" }, { 1, 2, 2, false, "aLaw" }, { 1, 2, 2, false, "uLaw" }, { 2, 2, 2, false, "s16le" }, { 2, 2, 2, true, "s16be" }, { 4, 14, 4, false, "float32le" }, { 4, 14, 4, true, "float32be" },
	{ 4, 10, 4, false, "s32le" }, { 4, 10, 4, true, "s32be" }, { 3, 32, 3, false, "s24le" }, { 3, 32, 3, true, "s24be" }, { 4, 6, 4, false, "s24-32le" }, { 4, 6, 4, true, "s24-32be" },
};
#define FORMATS (sizeof(formats) / sizeof(*formats))

struct interval { u32 min, max, flags; };
struct hw_params { u32 flags, masks[8][8]; struct interval i[21]; u32 rmask, cmask, info, msbits, num, den; unsigned long fifo; u8 more[64]; };
struct sw_params { int tstamp; u32 step, sleep; unsigned long avail_min, align, start, stop, silence, silence_size, boundary; u32 proto, type; u8 more[56]; };
struct xferi { long result; void *buf; unsigned long frames; };
struct sync_ptr { u32 flags, pad; union { struct { int state, pad; unsigned long hw; } s; u8 a[64]; } s; union { struct { unsigned long appl, avail_min; } c; u8 a[64]; } c; };
struct pcm_info { u32 device, subdevice; u8 more[280]; };
struct elem_value { struct { u32 numid; int iface; u32 device, subdevice; char name[44]; u32 index; } id; u32 indirect, pad; long v[128]; u8 more[128]; };
#define PCM_INFO _IOR('A', 0x01, struct pcm_info)
#define PCM_HW_PARAMS _IOWR('A', 0x11, struct hw_params)
#define PCM_SW_PARAMS _IOWR('A', 0x13, struct sw_params)
#define PCM_DELAY _IOR('A', 0x21, long)
#define PCM_SYNC_PTR _IOWR('A', 0x23, struct sync_ptr)
#define PCM_PREPARE _IO('A', 0x40)
#define PCM_START _IO('A', 0x42)
#define PCM_DROP _IO('A', 0x43)
#define PCM_PAUSE _IOW('A', 0x45, int)
#define PCM_WRITE _IOW('A', 0x50, struct xferi)
#define CTL_READ _IOWR('U', 0x12, struct elem_value)
#define CTL_WRITE _IOWR('U', 0x13, struct elem_value)
#define CTL_SUBSCRIBE _IOWR('U', 0x16, int)

static int card_open(struct stream *s)
{
	struct hw_params h;
	struct sw_params w;
	struct pcm_info info;
	int i, fd = open("/dev/snd/pcmC0D0p", O_RDWR | O_NONBLOCK | O_CLOEXEC);

	if (fd < 0)
		return -errno;
	memset(&h, 0, sizeof(h));
	memset(h.masks, 255, 3 * sizeof(h.masks[0]));
	for (i = 0; i < 12; i++)
		h.i[i].max = UINT_MAX;
	memset(h.masks[0], 0, sizeof(h.masks[0]));
	memset(h.masks[1], 0, sizeof(h.masks[1]));
	h.masks[0][0] = 1 << 3;				/* read and write, channels side by side */
	h.masks[1][s->aformat / 32] = 1u << s->aformat % 32;
	h.i[2].min = h.i[2].max = s->ach;
	h.i[3].min = h.i[3].max = s->spec.rate;
	h.i[5].min = h.i[5].max = s->period;
	h.i[7].min = h.i[7].max = s->abuf / s->period;
	h.rmask = ~0u;
	memset(&w, 0, sizeof(w));
	w.step = 1;
	w.avail_min = s->period;
	w.align = 1;
	w.start = 1ul << 62;				/* only when told to */
	w.stop = s->abuf;
	w.proto = 2 << 16 | 14;
	if (ioctl(fd, PCM_HW_PARAMS, &h) || ioctl(fd, PCM_SW_PARAMS, &w) || ioctl(fd, PCM_PREPARE) || ioctl(fd, PCM_INFO, &info)) {
		i = -errno;
		close(fd);
		return i;
	}
	s->sub = info.subdevice;
	s->fd = fd;
	return 0;
}
static long card_write(struct stream *s, const void *p, long frames)
{
	struct xferi x = { 0, (void *)p, frames };

	return ioctl(s->fd, PCM_WRITE, &x) ? 0 : x.result;
}
static int card_start(struct stream *s) { return ioctl(s->fd, PCM_START); }
static void card_stop(struct stream *s) { ioctl(s->fd, PCM_DROP); ioctl(s->fd, PCM_PREPARE); }
static void card_pause(struct stream *s, bool on) { ioctl(s->fd, PCM_PAUSE, (long)on); }
/* frames in the card's buffer; -1: it has stopped */
static long card_fill(struct stream *s)
{
	struct sync_ptr p = { .flags = 1 | 2 | 4 };
	long n;

	if (ioctl(s->fd, PCM_SYNC_PTR, &p) || p.s.s.state == 1 || p.s.s.state == 4)
		return -1;
	n = p.c.c.appl - p.s.s.hw;
	return n < 0 ? 0 : n;
}
static long card_delay(struct stream *s) { long n = 0; return ioctl(s->fd, PCM_DELAY, &n) ? 0 : n; }
static void card_volume(struct stream *s, double l, double r)
{
	struct elem_value v = { .id = { .iface = 3, .subdevice = s->sub, .name = "PCM Playback Volume" } };

	v.v[0] = l * 65536 > 262144 ? 262144 : l * 65536;
	v.v[1] = r * 65536 > 262144 ? 262144 : r * 65536;
	ioctl(ctl, CTL_WRITE, &v);
}
static long master_elem(const char *name, long set)
{
	struct elem_value v = { .id = { .iface = 2 } };

	strcpy(v.id.name, name);
	v.v[0] = set;
	return ioctl(ctl, set < 0 ? CTL_READ : CTL_WRITE, &v) ? -1 : v.v[0];
}
static void master_set(u32 percent, bool on) { master_elem("Master Playback Volume", percent > 100 ? 100 : percent); master_elem("Master Playback Switch", on); }
static void master_get(void)
{
	long v = master_elem("Master Playback Volume", -1), on = master_elem("Master Playback Switch", -1);

	if (v >= 0 && on >= 0) {
		master = v;
		master_on = on;
	}
}
static void card_init(void)
{
	int on = 1;

	ctl = open("/dev/snd/controlC0", O_RDWR | O_NONBLOCK | O_CLOEXEC);
	if (ctl >= 0)
		ioctl(ctl, CTL_SUBSCRIBE, &on);
	master_get();
}

/* where the card has PulseAudio's positions: front left and right, rear left and right, centre, bass, sides */
static const u8 places[8] = { 1, 2, 5, 6, 3, 7, 10, 11 };
static int card_setup(struct stream *s)
{
	int i, k, n = s->spec.channels, r;
	long tl = (s64)s->tlength / s->fs, min = (long)s->spec.rate * 40 / 1000, max = (long)s->spec.rate * 400 / 1000;

	s->aformat = formats[s->spec.format].alsa;
	s->ach = n;
	s->direct = !formats[s->spec.format].swap && s->spec.format != 1 && s->spec.format != 2;
	for (i = 0; i < 8; i++)
		s->order[i] = i < n ? i : 255;
	if (n > 2) {
		int high = 0;

		for (i = 0; i < 8; i++) {
			s->order[i] = 255;
			for (k = 0; k < n; k++)
				if (s->spec.map[k] == places[i])
					s->order[i] = k, high = i + 1;
		}
		for (k = 0; k < n && k < 8; k++)	/* a mono channel, or one that the card has no place for: the front */
			if (s->spec.map[k] == 0 || s->spec.map[k] >= 12)
				if (s->order[k] == 255)
					s->order[k] = k, high = high > k + 1 ? high : k + 1;
		s->ach = high <= 2 ? 2 : high <= 4 ? 4 : high <= 6 ? 6 : 8;
		for (i = 0; i < s->ach; i++)
			s->direct &= s->order[i] == i && s->ach == n;
	}
	s->afs = formats[s->spec.format].out * s->ach;
	s->abuf = tl < min ? min : tl > max ? max : tl;
	while (s->abuf * s->afs > 262144)
		s->abuf /= 2;
	s->period = s->abuf < 4 ? 1 : s->abuf / 4;	/* less than 100 Hz: the card says no */
	s->abuf = s->period * 4;
	r = card_open(s);
	if (r)
		fprintf(stderr, "soundd: the card does not take %s, %d channels, %u Hz: %s\n", formats[s->spec.format].name, n, s->spec.rate, strerror(-r));
	return r;
}
static short expand(u8 c, bool a)		/* A-law or mu-law */
{
	int v, e;

	if (a) {
		c ^= 0x55;
		e = c >> 4 & 7;
		v = (c & 15) << 4 | 8;
		if (e)
			v = (v + 256) << (e - 1);
		return c & 128 ? v : -v;
	}
	c = ~c;
	v = (((c & 15) << 3 | 132) << (c >> 4 & 7)) - 132;
	return c & 128 ? -v : v;
}
static void convert(struct stream *s, u8 *to, const u8 *from, long frames)
{
	int f = s->spec.format, w = formats[f].size, o = formats[f].out, c, i;
	bool swap = formats[f].swap;

	for (; frames--; from += s->fs)
		for (c = 0; c < s->ach; c++, to += o) {
			const u8 *p = from + s->order[c] * w;

			if (s->order[c] == 255)
				memset(to, f == 0 ? 128 : 0, o);
			else if (f == 1 || f == 2) {
				short v = expand(*p, f == 1);

				memcpy(to, &v, 2);
			} else
				for (i = 0; i < o; i++)
					to[i] = p[swap ? o - 1 - i : i];
		}
}
static void set_volume(struct stream *s)
{
	double v[2];
	int i;

	if (s->fd < 0 || s->record)
		return;
	for (i = 0; i < 2; i++) {
		v[i] = s->vol.n ? s->vol.v[i < s->vol.n ? i : 0] / (double)NORM : 1;
		v[i] = s->muted ? 0 : v[i] * v[i] * v[i];
	}
	card_volume(s, v[0], v[1]);
}

/* --------------------------------------------------------------- messages */

static size_t begin(struct client *c, u32 command, u32 tag)
{
	size_t at = c->out.n;

	memset(grow(&c->out, 20), 0, 20);
	put_u32(&c->out, command);
	put_u32(&c->out, tag);
	return at;
}
static void finish(struct client *c, size_t at)
{
	u32 h[5] = { __builtin_bswap32(c->out.n - at - 20), NONE, 0, 0, 0 };

	memcpy(c->out.p + at, h, 20);
}
static void fail(struct client *c, u32 tag, u32 why) { size_t m = begin(c, P_ERROR, tag); put_u32(&c->out, why); finish(c, m); }
static void ack(struct client *c, u32 tag) { finish(c, begin(c, P_REPLY, tag)); }
static void tell(u32 what, u32 index)		/* everyone who asked about such changes */
{
	struct client *c;

	for (c = clients; c; c = c->next)
		if (!c->gone && c->events >> (what & 15) & 1) {
			size_t m = begin(c, P_EVENT, NONE);

			put_u32(&c->out, what);
			put_u32(&c->out, index);
			finish(c, m);
		}
}
static void stream_says(struct stream *s, u32 command, bool more, s64 v)
{
	size_t m = begin(s->c, command, NONE);

	put_u32(&s->c->out, s->index);
	if (command == P_REQUEST)
		put_u32(&s->c->out, v);
	else if (more)
		put_64(&s->c->out, 'r', v);
	finish(s->c, m);
}
static bool push(struct client *c)		/* what is waiting for it, as far as it takes it */
{
	while (c->from < c->out.n) {
		ssize_t n = send(c->fd, c->out.p + c->from, c->out.n - c->from, MSG_DONTWAIT | MSG_NOSIGNAL);

		if (n <= 0)
			return n < 0 && (errno == EAGAIN || errno == EINTR);
		c->from += n;
	}
	c->from = c->out.n = 0;
	return true;
}

/* ---------------------------------------------------------------- playing */

static long rate_bytes(const struct stream *s) { return (long)s->spec.rate * s->fs; }
static void queue_room(struct stream *s, s64 end)
{
	size_t size = s->qsize ? s->qsize : 65536;
	u8 *q;
	s64 i;

	while (size < (size_t)(end - s->moved))
		size *= 2;
	if (size == s->qsize)
		return;
	q = need(malloc(size));
	for (i = s->moved; i < s->end;) {
		size_t a = i % s->qsize, b = i % size, n = s->end - i;

		n = n < s->qsize - a ? n : s->qsize - a;
		n = n < size - b ? n : size - b;
		memcpy(q + b, s->q + a, n);
		i += n;
	}
	free(s->q);
	s->q = q;
	s->qsize = size;
}
static void queue_put(struct stream *s, s64 at, const u8 *p, size_t len)	/* p NULL: silence */
{
	while (len) {
		size_t a = at % s->qsize, n = len < s->qsize - a ? len : s->qsize - a;

		if (p) {
			memcpy(s->q + a, p, n);
			p += n;
		} else
			memset(s->q + a, s->spec.format == 0 ? 128 : s->spec.format == 1 ? 0xd5 : s->spec.format == 2 ? 255 : 0, n);
		at += n;
		len -= n;
	}
}
static void written(struct stream *s, s64 offset, u32 seek, const u8 *p, size_t len)
{
	s64 at = seek == 1 ? offset : seek == 2 ? s->played + offset : seek == 3 ? s->end + offset : s->windex + offset;

	/* SDL sends more than it was asked for when two requests come at once.  libpulse tells it of the next ones only when that is made up
	 * for, so it has to be known here as well: else each side waits for the other */
	s->asked -= (s64)len + (seek || offset != (int)offset ? 0 : offset);
	len -= len % s->fs;
	at -= at % s->fs;
	if (at < 0 || at > 1ll << 60)
		at = 0;
	s->windex = at + len;
	if (s->windex - s->played > (s64)s->maxlength + s->fs) {
		stream_says(s, P_OVERFLOW, false, 0);
		s->windex = at;
		return;
	}
	if (at < s->moved) {			/* too late for this part */
		s64 n = s->moved - at;

		if (n >= (s64)len)
			return;
		p += n;
		at += n;
		len -= n;
	}
	queue_room(s, at + len);
	if (at > s->end)
		queue_put(s, s->end, NULL, at - s->end);
	queue_put(s, at, p, len);
	if (at + (s64)len > s->end)
		s->end = at + len;
}
static void feed(struct stream *s, long room)		/* from the queue to the card, as much as fits: it is safe there */
{
	static u8 b[65536];

	while (room > 0 && s->end - s->moved >= s->fs) {
		size_t a = s->moved % s->qsize;
		long n = (s->end - s->moved) / s->fs, whole = (s->qsize - a) / s->fs, r;

		if (n > room)
			n = room;
		if (whole && s->direct) {
			n = n < whole ? n : whole;
			r = card_write(s, s->q + a, n);
		} else {
			static u8 t[65536];
			const u8 *p = s->q + a;
			long most = (long)sizeof(b) / (s->afs > s->fs ? s->afs : s->fs);

			n = n < most ? n : most;
			if (whole)
				n = n < whole ? n : whole;
			else {				/* a frame that goes over the end of the queue */
				n = 1;
				memcpy(t, s->q + a, s->qsize - a);
				memcpy(t + s->qsize - a, s->q, s->fs - (s->qsize - a));
				p = t;
			}
			if (!s->direct) {
				convert(s, b, p, n);
				p = b;
			}
			r = card_write(s, p, n);
		}
		if (r <= 0)
			break;
		s->moved += r * s->fs;
		room -= r;
	}
}
static s64 play(struct stream *s, s64 now)		/* -> in how many microseconds it wants to be looked at again, -1: not before something happens */
{
	s64 next = -1, t, want, have;
	long fill = 0, room;

#define SOON(x) ({ t = (x); if (t < 1000) t = 1000; if (next < 0 || t < next) next = t; })
	if (s->started) {
		fill = card_fill(s);
		if (fill < 0) {				/* should not happen */
			card_stop(s);
			s->started = false;
			fill = 0;
		}
		s->played = s->moved - fill * s->fs;
	}
	have = s->end - s->moved;
	room = s->abuf - fill;
	if (!s->corked) {
		if (!s->started) {
			if (have >= s->fs && (have >= s->prebuf || s->force || s->draining)) {
				set_volume(s);
				feed(s, room);
				s->begun = s->played;
				s->started = true;
				s->under = s->held = s->force = false;
				if (card_start(s))
					fprintf(stderr, "soundd: start: %s\n", strerror(errno));
				s->playing = true;
				if (s->c->version >= 13)
					stream_says(s, P_STARTED, false, 0);
			}
		} else {
			if (s->held && (have >= s->prebuf || have >= 2 * (s64)s->minreq || s->draining || s->force))
				s->held = s->force = false;
			if (!s->held)
				feed(s, room);
		}
		fill = (s->moved - s->played) / s->fs;
		if (s->started && fill > 1) {
			if (s->under) {
				s->under = false;
				s->playing = true;
				s->begun = s->played;
				if (s->c->version >= 13)
					stream_says(s, P_STARTED, false, 0);
			}
			s->since = 0;
		}
		if (fill <= 1 && (s->end - s->moved < s->fs || s->held)) {	/* all of it has been heard */
			if (s->draining) {
				ack(s->c, s->drain_tag);
				s->draining = false;
			}
			if (s->started) {
				if (!s->since)
					s->since = now;
				if (!s->under && now - s->since >= 20000) {	/* the card bridges a short wait */
					s->under = true;
					s->playing = false;
					s->held = s->prebuf > 0;
					stream_says(s, P_UNDERFLOW, s->c->version >= 23, s->played);
				}
				if (now - s->since > 1000000) {
					card_stop(s);
					s->started = false;
					s->played = s->moved;
				} else
					SOON((s->under ? 1000000 : 20000) - (now - s->since));
			}
		}
	}
	want = (s64)s->tlength - (s->windex - s->played) - s->asked;
	if (want >= s->minreq) {
		want -= want % s->fs;
		stream_says(s, P_REQUEST, false, want);
		s->asked += want;
		want = 0;
	}
	if (s->started && !s->corked && fill > 0) {
		SOON((s->minreq - want) * 1000000 / rate_bytes(s) + 200);
		SOON(fill * 1000000ll / s->spec.rate + 200);
		if (s->end > s->moved)
			SOON((s->period - (s->abuf - fill)) * 1000000ll / s->spec.rate + 200);
	}
	return next;
}

/* -------------------------------------------------------------- recording */

static s64 record(struct stream *s, s64 now)		/* silence, in time */
{
	long frag = s->fragsize / s->fs, have;
	struct buf *b = &s->c->out;

	if (s->corked)
		return -1;
	if (!s->started) {
		s->started = true;
		s->clock = now;
		s->taken = 0;
	}
	have = (now - s->clock) * s->spec.rate / 1000000 - s->taken;
	while (have >= frag) {
		u32 h[5] = { __builtin_bswap32(frag * s->fs), __builtin_bswap32(s->index), 0, 0, 0 };

		if (b->n < 4 << 20) {				/* else nobody reads this */
			put_raw(b, h, 20);
			memset(grow(b, frag * s->fs), s->spec.format == 0 ? 128 : s->spec.format == 1 ? 0xd5 : s->spec.format == 2 ? 255 : 0, frag * s->fs);
		}
		have -= frag;
		s->taken += frag;
		s->windex += frag * s->fs;
	}
	return (frag - have) * 1000000ll / s->spec.rate + 300;
}

/* ------------------------------------------------- streams come and go */

static void stream_free(struct stream *s)
{
	struct stream **p;

	for (p = &streams; *p && *p != s; p = &(*p)->next)
		;
	if (*p)
		*p = s->next;
	if (s->fd >= 0)
		close(s->fd);
	tell(GONE | (s->record ? ON_OUTPUT : ON_INPUT), s->index);
	clear(&s->props);
	free(s->q);
	free(s);
}
static u32 frames_of(const struct stream *s, u32 bytes) { return bytes - bytes % s->fs; }
/* What a program asks for is given a lower limit: this machine is not as quick to answer as a real one. */
static void fix_attr(struct stream *s)
{
	u32 bps = rate_bytes(s), f = s->fs;

	if (s->maxlength > 4 << 20)
		s->maxlength = 4 << 20;
	if (s->maxlength < bps / 10)
		s->maxlength = bps / 10;
	s->maxlength = frames_of(s, s->maxlength);
	if (s->record) {
		if (s->fragsize == NONE || s->fragsize > s->maxlength / 2)
			s->fragsize = bps / 40 < s->maxlength / 2 ? bps / 40 : s->maxlength / 2;
		if (s->fragsize > bps / 4)
			s->fragsize = bps / 4;
		if (s->fragsize < bps / 100)
			s->fragsize = bps / 100;
		s->fragsize = frames_of(s, s->fragsize) ?: f;
		return;
	}
	if (s->tlength == NONE)
		s->tlength = bps * 2ull > s->maxlength ? s->maxlength : bps * 2;
	if (s->tlength < bps / 25)
		s->tlength = bps / 25;
	if (s->tlength > s->maxlength)
		s->tlength = s->maxlength;
	if (s->minreq == NONE || !s->minreq)
		s->minreq = bps / 50;
	if (s->minreq > s->tlength / 4)
		s->minreq = s->tlength / 4;
	s->minreq = frames_of(s, s->minreq) ?: f;
	s->tlength = frames_of(s, s->tlength) ?: f;
	if (s->prebuf == NONE || s->prebuf > s->tlength - s->minreq + f)
		s->prebuf = s->tlength - s->minreq + f;
	s->prebuf = frames_of(s, s->prebuf);
}
static void default_map(struct spec *s)
{
	static const u8 maps[9][8] = { { 0 }, { 0 }, { 1, 2 }, { 1, 2, 7 }, { 1, 2, 5, 6 }, { 1, 2, 5, 6, 3 }, { 1, 2, 5, 6, 3, 7 }, { 1, 2, 5, 6, 3, 7, 4 }, { 1, 2, 5, 6, 3, 7, 10, 11 } };
	int i;

	for (i = 0; i < s->channels; i++)
		s->map[i] = s->channels <= 8 ? maps[s->channels][i] : 12 + i;
}
/* The newer way to say what one has: a list of encodings with properties, whose values are JSON. */
static bool get_format(struct in *i, struct spec *s)
{
	static const char *const places_[] = { "mono", "front-left", "front-right", "front-center", "rear-center", "rear-left", "rear-right", "lfe", "front-left-of-center", "front-right-of-center", "side-left", "side-right" };
	struct props p = { 0 };
	const char *f, *r, *c, *m;
	u8 encoding;
	u32 k, n;

	tag(i, 'f');
	encoding = get_u8(i);
	get_props(i, &p, true);
	f = text(&p, "format.sample_format");
	r = text(&p, "format.rate");
	c = text(&p, "format.channels");
	m = text(&p, "format.channel_map");
	if (i->bad || encoding != 1) {
		clear(&p);
		return false;
	}
	s->format = 3;
	for (k = 0; f && k < FORMATS; k++) {
		n = strlen(formats[k].name);
		if (*f == '"' && !strncasecmp(f + 1, formats[k].name, n) && f[n + 1] == '"')
			s->format = k;
	}
	s->rate = r && atoi(r) > 0 ? atoi(r) : 48000;
	s->channels = c && atoi(c) > 0 && atoi(c) <= 32 ? atoi(c) : 2;
	default_map(s);
	if (m && *m == '"')
		for (m++, n = 0; n < s->channels && *m && *m != '"'; n++) {
			size_t l = strcspn(m, ",\"");

			for (k = 0; k < 12; k++)
				if (strlen(places_[k]) == l && !strncmp(m, places_[k], l))
					s->map[n] = k;
			m += l + (m[l] == ',');
		}
	clear(&p);
	return true;
}
static void put_format(struct buf *b, const struct spec *s)
{
	struct props p = { 0 };
	char t[64];

	snprintf(t, sizeof(t), "\"%s\"", formats[s->format].name);
	set_text(&p, "format.sample_format", t);
	snprintf(t, sizeof(t), "%u", s->rate);
	set_text(&p, "format.rate", t);
	snprintf(t, sizeof(t), "%u", s->channels);
	set_text(&p, "format.channels", t);
	put_c(b, 'f');
	put_u8(b, 1);
	put_props(b, &p);
	clear(&p);
}
static bool good(const struct spec *s) { return s->format < FORMATS && s->channels && s->rate && s->rate <= 384000; }

/* a program names a device by its name, by its number, or as @DEFAULT_SINK@ */
static bool is_it(const char *name, bool source) { return !name || *name == '@' || !strcmp(name, "0") || !strcmp(name, source ? MONITOR : SINK); }
static void create(struct client *c, struct in *i, u32 tag, bool rec)
{
	struct stream *s = need(calloc(1, sizeof(*s)));
	bool volume_set = true, on;
	const char *name;
	u32 device, n, r = 0;
	struct buf *b = &c->out;
	size_t m;

	s->record = rec;
	s->fd = -1;
	s->c = c;
	if (c->version < 13) {
		name = get_str(i);
		if (name)
			set_text(&s->props, "media.name", name);
	}
	get_spec(i, &s->spec);
	get_map(i, &s->spec);
	device = get_u32(i);
	name = get_str(i);
	s->maxlength = get_u32(i);
	s->corked = get_bool(i);
	if (rec)
		s->fragsize = get_u32(i);
	else {
		s->tlength = get_u32(i);
		s->prebuf = get_u32(i);
		s->minreq = get_u32(i);
		get_u32(i);				/* streams that belong together: each starts when it can */
		get_volume(i, &s->vol);
	}
	if (c->version >= 12) {
		get_bool(i); get_bool(i);
		get_bool(i); get_bool(i); get_bool(i);
		get_bool(i); get_bool(i);
	}
	if (c->version >= 13) {
		on = get_bool(i);			/* peaks only, for recording */
		if (!rec)
			s->muted = on;
		get_bool(i);
		get_props(i, &s->props, true);
		if (rec)
			get_u32(i);
	}
	if (c->version >= 14) {
		if (!rec)
			volume_set = get_bool(i);
		get_bool(i);
	}
	if (c->version >= 15) {
		if (!rec)
			get_bool(i);
		get_bool(i); get_bool(i);
	}
	if (c->version >= 17 && !rec)
		get_bool(i);
	if (c->version >= 18 && !rec)
		get_bool(i);
	if (c->version >= (rec ? 22 : 21) && (n = get_u8(i))) {
		bool found = false;
		struct spec x;

		while (n-- && !i->bad)
			if (get_format(i, &x) && !found) {
				s->spec = x;
				found = true;
			}
		if (!found)
			r = E_NOTSUPPORTED;
	}
	if (c->version >= 22 && rec) {
		get_volume(i, &s->vol);
		s->muted = get_bool(i);
		get_bool(i); get_bool(i); get_bool(i); get_bool(i);
	}
	if (i->bad) {
		r = E_PROTOCOL;
		goto bad;
	}
	if (!r && !good(&s->spec))
		r = E_INVALID;
	if (!r && ((device != NONE && device) || !is_it(name, rec)))
		r = E_NOENTITY;
	if (r)
		goto bad;
	if (!volume_set || s->vol.n != s->spec.channels) {
		s->vol.n = s->spec.channels;
		for (n = 0; n < 32; n++)
			s->vol.v[n] = NORM;
	}
	s->fs = formats[s->spec.format].size * s->spec.channels;
	fix_attr(s);
	if (!rec && card_setup(s)) {
		r = E_NOTSUPPORTED;
		goto bad;
	}
	if (!rec)
		queue_room(s, 1);
	s->index = next_index++;
	s->next = streams;
	streams = s;
	note("%u: %s %s, %d channels, %u Hz, target %u, start at %u, steps of %u, the card's buffer %ld", s->index, rec ? "records" : "plays", formats[s->spec.format].name, s->spec.channels, s->spec.rate, rec ? s->fragsize : s->tlength, s->prebuf, s->minreq, s->abuf);

	m = begin(c, P_REPLY, tag);
	put_u32(b, s->index);
	put_u32(b, s->index);
	if (!rec)
		put_u32(b, s->asked = s->tlength);
	if (c->version >= 9) {
		put_u32(b, s->maxlength);
		put_u32(b, rec ? s->fragsize : s->tlength);
		if (!rec) {
			put_u32(b, s->prebuf);
			put_u32(b, s->minreq);
		}
	}
	if (c->version >= 12) {
		put_spec(b, &s->spec);
		put_map(b, &s->spec);
		put_u32(b, 0);
		put_str(b, rec ? MONITOR : SINK);
		put_bool(b, false);
	}
	if (c->version >= 13)
		put_usec(b, 20000);
	if (c->version >= (rec ? 22 : 21))
		put_format(b, &s->spec);
	finish(c, m);
	tell(NEW | (rec ? ON_OUTPUT : ON_INPUT), s->index);
	return;
bad:
	clear(&s->props);
	free(s);
	fail(c, tag, r);
}

/* --------------------------------------------------------- what there is */

static const struct spec usual = { 5, 2, { 1, 2 }, 48000 };
static void put_device(struct client *c, bool source)		/* the loudspeakers, or what they play */
{
	struct buf *b = &c->out;
	struct volume v = { 2, { NORM, NORM } };
	const char *what = source ? "Monitor of Speakers" : "Speakers";
	struct props p = { 0 };

	if (!source)
		v.v[0] = v.v[1] = master * (NORM / 100.0) + .5;
	put_u32(b, 0);
	put_str(b, source ? MONITOR : SINK);
	put_str(b, what);
	put_spec(b, &usual);
	put_map(b, &usual);
	put_u32(b, NONE);
	put_volume(b, &v);
	put_bool(b, !source && !master_on);
	put_u32(b, 0);
	put_str(b, source ? SINK : MONITOR);
	put_usec(b, 20000);
	put_str(b, "vesper");
	put_u32(b, source ? 2 : 1 | 2 | 0x10);
	if (c->version >= 13) {
		set_text(&p, "device.description", what);
		set_text(&p, "device.class", source ? "monitor" : "sound");
		set_text(&p, "device.api", "vesper");
		if (!source)
			set_text(&p, "device.form_factor", "speaker");
		put_props(b, &p);
		put_usec(b, 20000);
		clear(&p);
	}
	if (c->version >= 15) {
		struct stream *s;
		u32 state = 2;				/* suspended; 1: idle, 0: running */

		for (s = streams; s; s = s->next)
			if (s->record == source)
				state = s->corked ? state > 1 ? 1 : state : 0;
		put_c(b, 'V');
		put_be(b, NORM);
		put_u32(b, state);
		put_u32(b, source ? 65537 : 101);
		put_u32(b, NONE);
	}
	if (c->version >= 16) {
		put_u32(b, 0);
		put_str(b, NULL);
	}
	if (c->version >= (source ? 22 : 21)) {
		put_u8(b, 1);
		put_format(b, &usual);
	}
}
static void put_client(struct client *c, struct client *x)
{
	put_u32(&c->out, x->index);
	put_str(&c->out, text(&x->props, "application.name") ?: "");
	put_u32(&c->out, NONE);
	put_str(&c->out, "protocol-native.c");
	if (c->version >= 13)
		put_props(&c->out, &x->props);
}
static void put_stream(struct client *c, struct stream *s)
{
	struct buf *b = &c->out;

	put_u32(b, s->index);
	put_str(b, text(&s->props, "media.name") ?: "");
	put_u32(b, NONE);
	put_u32(b, s->c->index);
	put_u32(b, 0);
	put_spec(b, &s->spec);
	put_map(b, &s->spec);
	if (!s->record)
		put_volume(b, &s->vol);
	put_usec(b, s->record ? 0 : (s->windex - s->played) * 1000000 / rate_bytes(s));
	put_usec(b, 20000);
	put_str(b, "copy");
	put_str(b, "protocol-native.c");
	if (!s->record && c->version >= 11)
		put_bool(b, s->muted);
	if (c->version >= 13)
		put_props(b, &s->props);
	if (c->version >= 19)
		put_bool(b, s->corked);
	if (s->record && c->version >= 22) {
		put_volume(b, &s->vol);
		put_bool(b, s->muted);
	}
	if (c->version >= (s->record ? 22 : 20)) {
		put_bool(b, true);
		put_bool(b, true);
	}
	if (c->version >= (s->record ? 22 : 21))
		put_format(b, &s->spec);
}
static void info(struct client *c, u32 command, struct in *i, u32 tag)
{
	bool list = command == P_SINK_LIST || command == P_SOURCE_LIST || command == P_CLIENT_LIST || command == P_INPUT_LIST || command == P_OUTPUT_LIST || command == P_MODULE_LIST || command == P_CARD_LIST || command == P_SAMPLE_LIST;
	u32 index = list ? NONE : get_u32(i), found = 0;
	const char *name = list || command == P_CLIENT_INFO || command == P_INPUT_INFO || command == P_OUTPUT_INFO || command == P_MODULE_INFO ? NULL : get_str(i);
	size_t m = begin(c, P_REPLY, tag);
	struct client *x;
	struct stream *s;

	switch (command) {
	case P_SINK_INFO: case P_SINK_LIST:
		if (list || !index || (index == NONE && is_it(name, false))) {
			put_device(c, false);
			found++;
		}
		break;
	case P_SOURCE_INFO: case P_SOURCE_LIST:
		if (list || !index || (index == NONE && is_it(name, true))) {
			put_device(c, true);
			found++;
		}
		break;
	case P_CLIENT_INFO: case P_CLIENT_LIST:
		for (x = clients; x; x = x->next)
			if (list || x->index == index) {
				put_client(c, x);
				found++;
			}
		break;
	case P_INPUT_INFO: case P_INPUT_LIST: case P_OUTPUT_INFO: case P_OUTPUT_LIST:
		for (s = streams; s; s = s->next)
			if (s->record == (command == P_OUTPUT_INFO || command == P_OUTPUT_LIST) && (list || s->index == index)) {
				put_stream(c, s);
				found++;
			}
	}
	finish(c, m);
	if (!list && !found) {
		c->out.n = m;
		fail(c, tag, E_NOENTITY);
	}
}

/* --------------------------------------------------------------- commands */

static struct stream *mine(struct client *c, u32 index, bool rec)
{
	struct stream *s;

	for (s = streams; s; s = s->next)
		if (s->index == index && s->record == rec && (!c || s->c == c))
			return s;
	return NULL;
}
static void flush(struct stream *s)
{
	if (s->started) {
		card_stop(s);
		s->started = false;
	}
	s->end = s->moved = s->played = s->windex;
	s->under = s->held = s->playing = false;
	s->since = 0;
}
static void latency(struct client *c, struct stream *s, u32 tag, u32 sec, u32 us)
{
	struct buf *b = &c->out;
	struct timeval t;
	s64 now = now_us(), late = 0;
	size_t m;

	if (!s->record) {
		play(s, now);
		if (s->started)
			late = (card_delay(s) - (s->moved - s->played) / s->fs) * 1000000ll / s->spec.rate;
	}
	gettimeofday(&t, NULL);
	m = begin(c, P_REPLY, tag);
	put_usec(b, late);
	put_usec(b, 0);
	put_bool(b, s->record ? s->started && !s->corked : s->playing && !s->corked);
	put_time(b, sec, us);
	put_time(b, t.tv_sec, t.tv_usec);
	put_64(b, 'r', s->windex);
	put_64(b, 'r', s->record ? s->windex : s->played);
	if (!s->record && c->version >= 13) {
		put_64(b, 'R', s->playing || !s->since ? 0 : (now - s->since) * rate_bytes(s) / 1000000);
		put_64(b, 'R', s->playing ? s->played - s->begun : 0);
	}
	finish(c, m);
}
static bool command(struct client *c, struct in *i)		/* false: it does not speak the protocol */
{
	u32 cmd = get_u32(i), tag_ = get_u32(i), index, n;
	struct buf *b = &c->out;
	struct stream *s = NULL;
	struct client *x;
	struct volume v;
	const char *name;
	size_t m;
	bool on;

	if (i->bad)
		return false;
	note("client %u: command %u", c->index, cmd);
	if (!c->ok && cmd != P_AUTH) {
		fail(c, tag_, E_ACCESS);
		return true;
	}
	switch (cmd) {
	case P_AUTH:
		n = get_u32(i);
		tag(i, 'x');
		if (get_be(i) != 256 || (take(i, 256), i->bad))
			return false;
		c->version = n & 0xffff;
		if (c->version < 8)
			return false;
		if (c->version > VERSION)
			c->version = VERSION;
		c->ok = true;
		m = begin(c, P_REPLY, tag_);
		put_u32(b, VERSION);
		finish(c, m);
		return true;
	case P_SET_CLIENT_NAME:
		if (c->version < 13) {
			name = get_str(i);
			set_text(&c->props, "application.name", name ?: "");
		} else
			get_props(i, &c->props, true);
		m = begin(c, P_REPLY, tag_);
		if (c->version >= 13)
			put_u32(b, c->index);
		finish(c, m);
		tell(CHANGE | ON_CLIENT, c->index);
		return !i->bad;
	case P_CREATE_PLAYBACK: case P_CREATE_RECORD:
		create(c, i, tag_, cmd == P_CREATE_RECORD);
		return true;
	case P_DELETE_PLAYBACK: case P_DELETE_RECORD:
		s = mine(c, get_u32(i), cmd == P_DELETE_RECORD);
		if (!s)
			break;
		stream_free(s);
		ack(c, tag_);
		return true;
	case P_DRAIN:
		s = mine(c, get_u32(i), false);
		if (!s)
			break;
		if (s->draining)
			ack(c, s->drain_tag);
		s->draining = true;
		s->drain_tag = tag_;
		play(s, now_us());
		return true;
	case P_CORK: case P_CORK_RECORD:
		s = mine(c, get_u32(i), cmd == P_CORK_RECORD);
		on = get_bool(i);
		if (!s)
			break;
		if (on != s->corked) {
			s64 now = now_us();

			if (on && !s->record)
				play(s, now);
			s->corked = on;
			if (s->record)
				s->started = false;
			else if (s->started) {
				if (on && s->under) {
					card_stop(s);
					s->started = false;
				} else
					card_pause(s, on);
			}
			s->playing = !on && s->started && !s->under;
			if (!on && !s->record)
				play(s, now);
			tell(CHANGE | (s->record ? ON_OUTPUT : ON_INPUT), s->index);
		}
		ack(c, tag_);
		return true;
	case P_FLUSH: case P_TRIGGER: case P_PREBUF:
		s = mine(c, get_u32(i), false);
		if (!s)
			break;
		if (cmd == P_FLUSH)
			flush(s);
		else
			s->force = cmd == P_TRIGGER;
		ack(c, tag_);
		play(s, now_us());
		return true;
	case P_FLUSH_RECORD:
		if (!mine(c, get_u32(i), true))
			break;
		ack(c, tag_);
		return true;
	case P_PLAYBACK_LATENCY: case P_RECORD_LATENCY: {
		u32 sec, us;

		s = mine(c, get_u32(i), cmd == P_RECORD_LATENCY);
		tag(i, 'T');
		sec = get_be(i);
		us = get_be(i);
		if (!s)
			break;
		latency(c, s, tag_, sec, us);
		return true;
	}
	case P_PLAYBACK_ATTR: case P_RECORD_ATTR:
		s = mine(c, get_u32(i), cmd == P_RECORD_ATTR);
		if (!s)
			break;
		s->maxlength = get_u32(i);
		if (s->record)
			s->fragsize = get_u32(i);
		else {
			s->tlength = get_u32(i);
			s->prebuf = get_u32(i);
			s->minreq = get_u32(i);
		}
		if (i->bad)
			return false;
		fix_attr(s);
		m = begin(c, P_REPLY, tag_);
		put_u32(b, s->maxlength);
		put_u32(b, s->record ? s->fragsize : s->tlength);
		if (!s->record) {
			put_u32(b, s->prebuf);
			put_u32(b, s->minreq);
		}
		if (c->version >= 13)
			put_usec(b, 20000);
		finish(c, m);
		return true;
	case P_PLAYBACK_RATE: case P_RECORD_RATE:
		s = mine(c, get_u32(i), cmd == P_RECORD_RATE);
		n = get_u32(i);
		if (!s)
			break;
		if (n < 4000 || n > 192000) {
			fail(c, tag_, E_INVALID);
			return true;
		}
		/* players ask for some per mille more or less to keep in step with the picture; that would cost a gap here */
		if (labs((long)n - (long)s->spec.rate) * 50 > (long)s->spec.rate && !s->record) {
			flush(s);
			close(s->fd);
			s->fd = -1;
			s->spec.rate = n;
			s->started = false;
			if (card_setup(s)) {
				fail(c, tag_, E_INVALID);
				stream_free(s);
				return true;
			}
		}
		ack(c, tag_);
		return true;
	case P_LOOKUP_SINK: case P_LOOKUP_SOURCE:
		name = get_str(i);
		if (!is_it(name, cmd == P_LOOKUP_SOURCE))
			break;
		m = begin(c, P_REPLY, tag_);
		put_u32(b, 0);
		finish(c, m);
		return true;
	case P_STAT:
		m = begin(c, P_REPLY, tag_);
		for (n = 0; n < 5; n++)
			put_u32(b, 0);
		finish(c, m);
		return true;
	case P_SERVER_INFO: {
		char host[65] = "vesper";

		gethostname(host, sizeof(host) - 1);
		m = begin(c, P_REPLY, tag_);
		put_str(b, "pulseaudio");
		put_str(b, "15.0 (Vesper soundd)");
		put_str(b, "root");
		put_str(b, host);
		put_spec(b, &usual);
		put_str(b, SINK);
		put_str(b, MONITOR);
		put_u32(b, cookie);
		if (c->version >= 15)
			put_map(b, &usual);
		finish(c, m);
		return true;
	}
	case P_SINK_INFO: case P_SINK_LIST: case P_SOURCE_INFO: case P_SOURCE_LIST: case P_CLIENT_INFO: case P_CLIENT_LIST: case P_INPUT_INFO: case P_INPUT_LIST:
	case P_OUTPUT_INFO: case P_OUTPUT_LIST: case P_MODULE_INFO: case P_MODULE_LIST: case P_SAMPLE_INFO: case P_SAMPLE_LIST: case P_CARD_INFO: case P_CARD_LIST:
		info(c, cmd, i, tag_);
		return true;
	case P_SUBSCRIBE:
		c->events = get_u32(i);
		ack(c, tag_);
		return true;
	case P_SINK_VOLUME: case P_SOURCE_VOLUME: case P_INPUT_VOLUME: case P_OUTPUT_VOLUME:
		index = get_u32(i);
		name = cmd == P_SINK_VOLUME || cmd == P_SOURCE_VOLUME ? get_str(i) : NULL;
		get_volume(i, &v);
		if (i->bad || !v.n)
			return false;
		for (n = 1, m = v.v[0]; n < v.n; n++)
			m = v.v[n] > m ? v.v[n] : m;
		if (cmd == P_SINK_VOLUME) {
			master_set((m * 100 + NORM / 2) / NORM, master_on);
			master_get();
			tell(CHANGE | ON_SINK, 0);
		} else if (cmd != P_SOURCE_VOLUME) {
			s = mine(NULL, index, cmd == P_OUTPUT_VOLUME);
			if (!s)
				break;
			if (v.n == s->spec.channels)
				s->vol = v;
			else
				for (n = 0; n < s->vol.n; n++)
					s->vol.v[n] = v.v[0];
			set_volume(s);
			tell(CHANGE | (s->record ? ON_OUTPUT : ON_INPUT), s->index);
		}
		ack(c, tag_);
		return true;
	case P_SINK_MUTE: case P_SOURCE_MUTE: case P_INPUT_MUTE: case P_OUTPUT_MUTE:
		index = get_u32(i);
		name = cmd == P_SINK_MUTE || cmd == P_SOURCE_MUTE ? get_str(i) : NULL;
		on = get_bool(i);
		if (cmd == P_SINK_MUTE) {
			master_set(master, !on);
			master_get();
			tell(CHANGE | ON_SINK, 0);
		} else if (cmd != P_SOURCE_MUTE) {
			s = mine(NULL, index, cmd == P_OUTPUT_MUTE);
			if (!s)
				break;
			s->muted = on;
			set_volume(s);
			tell(CHANGE | (s->record ? ON_OUTPUT : ON_INPUT), s->index);
		}
		ack(c, tag_);
		return true;
	case P_PLAYBACK_NAME: case P_RECORD_NAME:
		s = mine(c, get_u32(i), cmd == P_RECORD_NAME);
		name = get_str(i);
		if (!s)
			break;
		set_text(&s->props, "media.name", name ?: "");
		tell(CHANGE | (s->record ? ON_OUTPUT : ON_INPUT), s->index);
		ack(c, tag_);
		return true;
	case P_PLAYBACK_PROPS: case P_RECORD_PROPS: case P_CLIENT_PROPS: {
		struct props *p = &c->props;

		if (cmd != P_CLIENT_PROPS) {
			s = mine(c, get_u32(i), cmd == P_RECORD_PROPS);
			if (!s)
				break;
			p = &s->props;
		}
		n = get_u32(i);				/* 0: instead of the old ones, 1: only new ones, 2: over them */
		if (!n)
			clear(p);
		get_props(i, p, n != 1);
		ack(c, tag_);
		if (s)
			tell(CHANGE | (s->record ? ON_OUTPUT : ON_INPUT), s->index);
		else
			tell(CHANGE | ON_CLIENT, c->index);
		return !i->bad;
	}
	case P_NO_PLAYBACK_PROPS: case P_NO_RECORD_PROPS: case P_NO_CLIENT_PROPS:
		if (cmd != P_NO_CLIENT_PROPS && !(s = mine(c, get_u32(i), cmd == P_NO_RECORD_PROPS)))
			break;
		while (!i->bad && (name = get_str(i)))
			drop(s ? &s->props : &c->props, name);
		ack(c, tag_);
		return !i->bad;
	case P_KILL_INPUT: case P_KILL_OUTPUT:
		s = mine(NULL, get_u32(i), cmd == P_KILL_OUTPUT);
		if (!s)
			break;
		stream_says(s, s->record ? P_RECORD_KILLED : P_PLAYBACK_KILLED, false, 0);
		stream_free(s);
		ack(c, tag_);
		return true;
	case P_KILL_CLIENT:
		index = get_u32(i);
		for (x = clients; x && x->index != index; x = x->next)
			;
		if (!x)
			break;
		ack(c, tag_);
		x->gone = true;
		return true;
	case P_DEFAULT_SINK: case P_DEFAULT_SOURCE: case P_MOVE_INPUT: case P_MOVE_OUTPUT: case P_SUSPEND_SINK: case P_SUSPEND_SOURCE:
		ack(c, tag_);					/* there is only one of each */
		return true;
	case P_PLAY_SAMPLE: case P_REMOVE_SAMPLE: case P_CARD_PROFILE: case P_SINK_PORT: case P_SOURCE_PORT:
		break;
	case P_EXTENSION:
		fail(c, tag_, E_NOEXTENSION);
		return true;
	case P_LOAD_MODULE:
		fail(c, tag_, E_MODINIT);
		return true;
	case P_CREATE_UPLOAD: case P_MESSAGE:
		fail(c, tag_, E_NOTSUPPORTED);
		return true;
	case P_EXIT:
		fail(c, tag_, E_ACCESS);
		return true;
	default:
		fail(c, tag_, E_COMMAND);
		return true;
	}
	fail(c, tag_, E_NOENTITY);
	return true;
}

/* ------------------------------------------------------------ connections */

static bool hear(struct client *c)			/* false: it has gone, or talks nonsense */
{
	static u8 b[262144];
	size_t at = 0;
	ssize_t n = recv(c->fd, b, sizeof(b), MSG_DONTWAIT);

	if (n <= 0)
		return n < 0 && (errno == EAGAIN || errno == EINTR);
	put_raw(&c->in, b, n);
	while (c->in.n - at >= 20) {
		const u8 *p = c->in.p + at;
		struct in h = { p, p + 20 };
		u32 len = get_be(&h), channel = get_be(&h), hi = get_be(&h), lo = get_be(&h), flags = get_be(&h);

		if (len > 16 << 20)
			return false;
		if (c->in.n - at - 20 < len)
			break;
		at += 20 + len;
		if (channel == NONE) {
			struct in i = { p + 20, p + 20 + len };

			if (len && !command(c, &i)) {
				note("client %u: does not follow the protocol", c->index);
				return false;
			}
		} else if (len) {
			struct stream *s = mine(c, channel, false);

			if (s && !(flags & 0xff000000u)) {
				written(s, (s64)((uint64_t)hi << 32 | lo), flags & 255, p + 20, len);
				play(s, now_us());
			}
		}
	}
	if (at) {
		memmove(c->in.p, c->in.p + at, c->in.n - at);
		c->in.n -= at;
	}
	return true;
}
static void client_free(struct client *c)
{
	struct client **p;
	struct stream *s, *n;

	for (s = streams; s; s = n) {
		n = s->next;
		if (s->c == c)
			stream_free(s);
	}
	for (p = &clients; *p && *p != c; p = &(*p)->next)
		;
	if (*p)
		*p = c->next;
	close(c->fd);
	note("client %u: gone", c->index);
	if (c->ok)
		tell(GONE | ON_CLIENT, c->index);
	clear(&c->props);
	free(c->in.p);
	free(c->out.p);
	free(c);
}
#define LEAVE 60000000ll			/* so long without a program, in microseconds */
static int listen_at(const char *path)
{
	struct sockaddr_un a = { .sun_family = AF_UNIX };
	int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);

	snprintf(a.sun_path, sizeof(a.sun_path), "%s", path);
	unlink(path);
	if (fd < 0 || bind(fd, (void *)&a, sizeof(a)) || listen(fd, 16)) {
		fprintf(stderr, "soundd: %s: %s\n", path, strerror(errno));
		exit(1);
	}
	chmod(path, 0666);
	return fd;
}
int main(int argc, char **argv)
{
	const char *path = NULL;
	struct pollfd *p = NULL;
	struct client *c, *n;
	struct stream *s;
	int listener = 0, k, count;
	s64 alone = now_us();			/* since then, or 0 */

	for (k = 1; k < argc; k++)
		if (!strcmp(argv[k], "-v"))
			verbose = 1;
		else
			path = argv[k];
	signal(SIGPIPE, SIG_IGN);
	umask(022);
	setpriority(PRIO_PROCESS, 0, -10);
	if (path)
		listener = listen_at(path);
	else if (getsockopt(0, SOL_SOCKET, SO_ACCEPTCONN, &k, &(socklen_t){ sizeof(k) }) || !k) {
		fprintf(stderr, "usage: soundd [-v] SOCKET\n");
		return 2;
	}
	cookie = time(NULL) ^ getpid() << 16;
	card_init();
	for (;;) {
		s64 now = now_us(), next = -1, t;
		struct timespec ts;

		for (s = streams; s; s = s->next) {
			t = s->record ? record(s, now) : play(s, now);
			if (t >= 0 && (next < 0 || t < next))
				next = t;
		}
		count = 2;
		for (c = clients; c; c = c->next)
			count++;
		p = need(realloc(p, count * sizeof(*p)));
		p[0] = (struct pollfd){ listener, POLLIN };
		p[1] = (struct pollfd){ ctl, POLLIN };
		for (k = 2, c = clients; c; c = c->next) {
			if (!push(c))
				c->gone = true;
			p[k++] = (struct pollfd){ c->fd, POLLIN | (c->out.n ? POLLOUT : 0) };
			if (c->gone)
				next = 0;
		}
		if (clients)
			alone = 0;
		else if (!alone)
			alone = now;
		if (alone && !path) {
			if (now - alone >= LEAVE)
				return 0;
			next = LEAVE - (now - alone);
		}
		ts.tv_sec = next / 1000000;
		ts.tv_nsec = next % 1000000 * 1000;
		if (ppoll(p, count, next < 0 ? NULL : &ts, NULL) < 0)
			continue;
		if (p[1].revents) {
			u8 b[4096];

			if (read(ctl, b, sizeof(b)) <= 0 && errno != EAGAIN)
				ctl = -1;
			master_get();
			tell(CHANGE | ON_SINK, 0);
		}
		for (k = 2, c = clients; c && k < count; c = n, k++) {
			n = c->next;
			if (c->gone || ((p[k].revents & (POLLIN | POLLHUP | POLLERR)) && !hear(c)))
				client_free(c);
		}
		if (p[0].revents) {
			int fd = accept4(listener, NULL, NULL, SOCK_CLOEXEC | SOCK_NONBLOCK);

			if (fd >= 0) {
				c = need(calloc(1, sizeof(*c)));
				c->fd = fd;
				c->index = next_index++;
				c->next = clients;
				clients = c;
				tell(NEW | ON_CLIENT, c->index);
			}
		}
	}
}
