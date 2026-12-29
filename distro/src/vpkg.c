/*
 * vpkg: software from the binary cache of Nixpkgs, without Nix.
 *
 * A store path brings along everything it needs, down to its own libc, and
 * says so in a short signed description.  Installing is therefore simple:
 * collect the closure, check the signatures, unpack, link the programs into
 * /nix/profile.  Nothing can conflict with anything else.
 */
#define _GNU_SOURCE
#include <ctype.h>
#include <curl/curl.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <glob.h>
#include <lzma.h>
#include <openssl/evp.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <sys/statvfs.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#include <zstd.h>

#define INDEX "/usr/share/vesper/packages"
#define STORE "/nix/store"
#define DB "/nix/var/vpkg"
#define PROFILE "/nix/profile"
#define NEW "/nix/.profile-new"		/* where it is made */
#define OLD "/nix/.profile-old"
#define HASH 32
#define AMBER "\033[38;5;215m"
#define DIM "\033[38;5;245m"
#define RED "\033[38;5;174m"
#define OFF "\033[0m"

/* Plain HTTP on purpose: everything is signed, and it saves an encryption
 * between two parts of the same page.  The page itself asks by HTTPS. */
static const char *cache = "http://cache.nixos.org";
static const char key_name[] = "cache.nixos.org-1", key_b64[] = "6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY=";

static void die(const char *f, ...)
{
	char b[4096];		/* in one piece: another process may be ended in the middle of the same */
	int n = sprintf(b, "\r\033[K" RED "vpkg: "), m;
	va_list a;

	va_start(a, f);
	m = vsnprintf(b + n, sizeof(b) - n - 16, f, a);
	va_end(a);
	n += m < (int)sizeof(b) - n - 16 ? m : (int)sizeof(b) - n - 17;
	n += sprintf(b + n, OFF "\n");
	fflush(NULL);
	if (write(2, b, n)) { }
	exit(1);
}
static void *grow(void *p, size_t n)
{
	p = realloc(p, n);
	if (!p)
		die("out of memory");
	return p;
}
static char *slurp(const char *path, size_t *len)
{
	int fd = open(path, O_RDONLY | O_CLOEXEC);
	struct stat st;
	size_t n = 0;
	ssize_t r;
	char *b;

	if (fd < 0 || fstat(fd, &st))
		return NULL;
	b = grow(NULL, st.st_size + 1);
	while (n < (size_t)st.st_size && (r = read(fd, b + n, st.st_size - n)) > 0)
		n += r;
	close(fd);
	b[n] = 0;
	if (len)
		*len = n;
	return b;
}
static void mkdirs(const char *path)
{
	char b[4096], *p;

	snprintf(b, sizeof(b), "%s", path);
	for (p = b + 1; *p; p++)
		if (*p == '/') {
			*p = 0;
			mkdir(b, 0755);
			*p = '/';
		}
	mkdir(b, 0755);
}
static void remove_tree(const char *path)
{
	struct dirent *e;
	struct stat st;
	char b[4096];
	DIR *d;

	if (lstat(path, &st))
		return;
	if (S_ISDIR(st.st_mode)) {
		chmod(path, 0755);
		d = opendir(path);
		while (d && (e = readdir(d)))
			if (strcmp(e->d_name, ".") && strcmp(e->d_name, "..")) {
				snprintf(b, sizeof(b), "%s/%s", path, e->d_name);
				remove_tree(b);
			}
		if (d)
			closedir(d);
		rmdir(path);
	} else {
		unlink(path);
	}
}
/* A part that is only half gone would pass for one that is there, so it loses its name first */
static void remove_part(const char *name)
{
	char a[512], b[512];

	snprintf(a, sizeof(a), STORE "/%s", name);
	snprintf(b, sizeof(b), STORE "/.old-%.32s", name);
	remove_tree(b);
	remove_tree(rename(a, b) ? a : b);
}
static const char *mb(double n)
{
	static char b[4][32];
	static int i;

	i = (i + 1) & 3;
	snprintf(b[i], 32, n >= 1e9 ? "%.2f GB" : n >= 1e6 ? "%.1f MB" : "%.0f kB", n >= 1e9 ? n / 1e9 : n >= 1e6 ? n / 1e6 : n / 1e3);
	return b[i];
}

/* ---------------------------------------------------------------- index */

struct pkg { char *attr, *version, *hashes, *prog, *desc; };
static struct pkg *pkgs;
static size_t n_pkgs;
static char *x86_libc = "", *other_libc = "";

static void load_index(void)
{
	size_t len, cap = 0;
	char *b = slurp(INDEX, &len), *l, *next, *f[5];
	int i;

	if (!b)
		die("%s: %s", INDEX, strerror(errno));
	for (l = b; *l; l = next) {
		next = strchrnul(l, '\n');
		if (*next)
			*next++ = 0;
		for (i = 0; i < 5; i++) {
			f[i] = l;
			l = strchrnul(l, '\t');
			if (*l)
				*l++ = 0;
		}
		if (f[0][0] == '#') {
			x86_libc = f[1];
			other_libc = f[2];
			continue;
		}
		if (n_pkgs == cap)
			pkgs = grow(pkgs, (cap = cap ? cap * 2 : 32768) * sizeof(*pkgs));
		pkgs[n_pkgs++] = (struct pkg){ f[0], f[1], f[2], f[3], f[4] };
	}
}
static struct pkg *find(const char *name)
{
	size_t i;

	for (i = 0; i < n_pkgs; i++)
		if (!strcmp(pkgs[i].attr, name))
			return &pkgs[i];
	for (i = 0; i < n_pkgs; i++)
		if (!strcasecmp(pkgs[i].attr, name))
			return &pkgs[i];
	/* perhaps it is the name of the program */
	for (i = 0; i < n_pkgs; i++)
		if (!strcmp(pkgs[i].prog, name))
			return &pkgs[i];
	return NULL;
}

/* ------------------------------------------------------------- transfers */

struct xfer { CURL *c; char *b; size_t n, cap; void *tag; int tries; char url[256]; };
static CURLM *multi;

static size_t take(char *p, size_t s, size_t n, void *arg)
{
	struct xfer *x = arg;

	if (x->n + n + 1 > x->cap)
		x->b = grow(x->b, x->cap = (x->n + n) * 2 + 1);
	memcpy(x->b + x->n, p, n);
	x->n += n;
	x->b[x->n] = 0;
	return n;
}
static void ready(void)
{
	if (multi)
		return;
	curl_global_init(CURL_GLOBAL_DEFAULT);
	multi = curl_multi_init();
	curl_multi_setopt(multi, CURLMOPT_MAX_TOTAL_CONNECTIONS, 48L);
}
static struct xfer *start(const char *url, void *tag)
{
	struct xfer *x = calloc(1, sizeof(*x));

	ready();
	snprintf(x->url, sizeof(x->url), "%s", url);
	x->tag = tag;
	x->c = curl_easy_init();
	curl_easy_setopt(x->c, CURLOPT_URL, x->url);
	curl_easy_setopt(x->c, CURLOPT_WRITEFUNCTION, take);
	curl_easy_setopt(x->c, CURLOPT_WRITEDATA, x);
	curl_easy_setopt(x->c, CURLOPT_PRIVATE, x);
	curl_easy_setopt(x->c, CURLOPT_FOLLOWLOCATION, 1L);
	curl_easy_setopt(x->c, CURLOPT_FAILONERROR, 1L);
	curl_easy_setopt(x->c, CURLOPT_CONNECTTIMEOUT, 30L);
	curl_easy_setopt(x->c, CURLOPT_LOW_SPEED_LIMIT, 1L);
	curl_easy_setopt(x->c, CURLOPT_LOW_SPEED_TIME, 60L);
	curl_easy_setopt(x->c, CURLOPT_USERAGENT, "vpkg");
	curl_easy_setopt(x->c, CURLOPT_BUFFERSIZE, 131072L);
	curl_multi_add_handle(multi, x->c);
	return x;
}
/* Some transfer that has ended, or NULL when there is nothing left to do. */
static struct xfer *ended(CURLcode *res, bool wait)
{
	int running, left;
	CURLMsg *m;
	struct xfer *x;

	while (multi) {			/* there is none as long as the page did it all */
		curl_multi_perform(multi, &running);
		while ((m = curl_multi_info_read(multi, &left)))
			if (m->msg == CURLMSG_DONE) {
				curl_easy_getinfo(m->easy_handle, CURLINFO_PRIVATE, &x);
				*res = m->data.result;
				curl_multi_remove_handle(multi, m->easy_handle);
				return x;
			}
		if (!running || !wait)
			return NULL;
		curl_multi_poll(multi, NULL, 0, 1000, NULL);
	}
	return NULL;
}
static void drop(struct xfer *x)
{
	curl_easy_cleanup(x->c);
	free(x->b);
	free(x);
}

/* ------------------------------------------------------ store descriptions */

/*
 * The kernel can unpack, too, and much faster: see drivers/unpack.c in arch/wasm.  Or the page around the machine loads and
 * unpacks an archive, several at the same time, and we only read what was in it.
 */
struct unpack {
	uint64_t in, out;
	uint32_t in_len, out_len, in_used, out_used, done, pad;
};
#define UNPACK_START	_IO('U', 1)
#define UNPACK_RUN	_IOWR('U', 2, struct unpack)
#define UNPACK_SHA256	_IOR('U', 3, unsigned char[32])
#define UNPACK_LOAD	_IOW('U', 4, char[512])
#define UNPACK_LOADED	_IOR('U', 5, uint64_t)

struct path {
	char hash[HASH + 1], *name, *url, *comp, *narhash, *sig, **ref;
	char *text;			/* its description, which came without having been asked for */
	double file, nar;
	int refs, state;		/* 1 asked for, 2 known, 3 does not exist */
	int round;			/* of collect() */
	int users;
	bool here, followed, started, keep;
	struct path *next, *same;
};
static struct path *paths, *by_hash[1024];

static struct path *path_of(const char *hash)
{
	struct path *p, **b = &by_hash[(hash[0] * 961 + hash[1] * 31 + hash[2]) & 1023];

	for (p = *b; p; p = p->same)
		if (!memcmp(p->hash, hash, HASH))
			return p;
	p = calloc(1, sizeof(*p));
	memcpy(p->hash, hash, HASH);
	p->same = *b;
	*b = p;
	p->next = paths;
	return paths = p;
}

/*
 * A library of Nixpkgs brings along everything that it could ever be used with: SDL a program for dialogs, that one GTK 4, that
 * one all there is for films, and that a voice; 200 MB for a small game.  These are the parts that nothing asks for in this
 * machine: drivers for graphics cards that it cannot have, the programs of systemd, plugins for speech and studio equipment, tools for those
 * who build the library.  No other file of the one on the left is linked with them.  What is installed is checked as ever;
 * `vpkg install --all` leaves nothing out.
 */
static const struct { const char *of, *not, *note; } spare[] = {
	{ "onnxruntime", "clr roctracer miopen hipfft rocm-smi rccl hipblas" },		/* AMD's, 9 GB of what Firefox wants */
	{ "sdl3", "zenity" },
	{ "libdecor", "gtk+3" },
	{ "gstreamer", "python3" },
	{ "gst-plugins-bad", "flite wildmidi openal-soft gtk+3 chromaprint lilv lrdf libajantv2 spandsp svt-av1 srt neon mjpegtools libdc1394" },
	{ "libcanberra", "systemd gstreamer" },
	{ "pipewire", "libcanberra ffmpeg-headless roc-toolkit ffado libcamera lilv bluez webrtc-audio-processing gst-plugins-base gstreamer avahi libmysofa ldacBT libfreeaptx fdk-aac liblc3 sbc vulkan-loader readline ncurses libjack2" },
	{ "systemd", "gnupg curl cryptsetup kexec-tools kbd elfutils gnutar libbpf tpm2-tss libmicrohttpd qrencode kmod util-linux-minimal coreutils linux-pam libpwquality p11-kit audit libapparmor libarchive libfido2 openssl" },
	{ "systemd-minimal", "kmod util-linux-minimal coreutils" },
	{ "qtbase", "mariadb-connector-c unixODBC libpq gtk+3 pkg-config-wrapper dbus-dev" },
	{ "fltk", "gcc-wrapper" },
	{ "mlt", "opencv" },
	{ "frei0r-plugins", "opencv" },
	{ "emacs", "mailutils" },
	{ "vlc", "samba" },
	{ "gvfs", "samba" },
	{ "octave", "openjdk", "Java" },
	{ "R", "openjdk", "Java" },
	{ "hedgewars", "regex-tdfa resourcet vector-algorithms utf8-string split mono-traversable network random vector-stream bitvec conduit SHA primitive vector unordered-containers os-string unliftio-core entropy splitmix network-bsd regex-base hashable sandi ghc hslogger numactl", "its server" },
};
#define SPARE (int)(sizeof(spare) / sizeof(*spare))
static bool everything;

static bool named(const char *store_name, const char *name, size_t n)	/* HASH-name, and then perhaps -1.2.3 */
{
	const char *s = store_name + HASH + 1;

	return !strncmp(s, name, n) && (!s[n] || (s[n] == '-' && isdigit((unsigned char)s[n + 1])));
}
static int spare_of(struct path *p)
{
	for (int i = 0; i < SPARE && !everything; i++)
		if (named(p->name, spare[i].of, strlen(spare[i].of)))
			return i;
	return -1;
}
static bool unused(int row, const char *ref)
{
	const char *w, *end;

	for (w = row < 0 ? "" : spare[row].not; *w; w = end + strspn(end, " ")) {
		end = strchrnul(w, ' ');
		if (named(ref, w, end - w))
			return true;
	}
	return false;
}
static size_t unb64(const char *s, unsigned char *out, size_t max)
{
	size_t n = strcspn(s, " \n\r");
	EVP_ENCODE_CTX *c = EVP_ENCODE_CTX_new();
	int a = 0, b = 0;

	if (n / 4 * 3 > max)
		return 0;
	EVP_DecodeInit(c);
	if (EVP_DecodeUpdate(c, out, &a, (const void *)s, n) < 0 || EVP_DecodeFinal(c, out + a, &b) < 0)
		a = b = 0;
	EVP_ENCODE_CTX_free(c);
	return a + b;
}
static bool verify(const char *sig, const char *text, size_t n)
{
	static EVP_PKEY *key;
	unsigned char k[48], s[96];
	EVP_MD_CTX *c;
	bool ok;

	if (!key && unb64(key_b64, k, sizeof(k)) == 32)
		key = EVP_PKEY_new_raw_public_key(EVP_PKEY_ED25519, NULL, k, 32);
	if (!key || unb64(sig, s, sizeof(s)) != 64)
		return false;
	c = EVP_MD_CTX_new();
	ok = EVP_DigestVerifyInit(c, NULL, NULL, NULL, key) == 1 && EVP_DigestVerify(c, s, 64, (const void *)text, n) == 1;
	EVP_MD_CTX_free(c);
	return ok;
}
static bool plain(const char *name)		/* a name as Nix allows them: nothing that leaves the store, and nothing that a shell or a terminal would take for more */
{
	size_t n = strlen(name);

	return n > HASH + 1 && n < 256 && name[HASH] == '-' && strspn(name, "0123456789abcdfghijklmnpqrsvwxyz") >= HASH &&
		strspn(name, "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ+-._?=") == n;
}
static bool parse(struct path *p, const char *text)	/* a description; false: it makes no sense */
{
	char *t = strdup(text), *l, *next, *v, *r;
	size_t kn = strlen(key_name);
	bool ok = true;

	p->refs = 0;
	p->name = p->url = p->comp = p->narhash = p->sig = NULL;
	for (l = t; *l; l = next) {
		next = strchrnul(l, '\n');
		if (*next)
			*next++ = 0;
		v = strstr(l, ": ");
		if (!v)
			continue;
		*v = 0;
		v += 2;
		if (!strcmp(l, "StorePath") && !strncmp(v, STORE "/", 11)) p->name = strdup(v + 11);
		else if (!strcmp(l, "URL")) p->url = strdup(v);
		else if (!strcmp(l, "Compression")) p->comp = strdup(v);
		else if (!strcmp(l, "FileSize")) p->file = atof(v);
		else if (!strcmp(l, "NarSize")) p->nar = atof(v);
		else if (!strcmp(l, "NarHash")) p->narhash = strdup(v);
		else if (!strcmp(l, "Sig") && !strncmp(v, key_name, kn) && v[kn] == ':') p->sig = strdup(v + kn + 1);
		else if (!strcmp(l, "References"))
			for (r = strtok(v, " "); r; r = strtok(NULL, " ")) {
				ok &= plain(r);
				p->ref = grow(p->ref, (p->refs + 1) * sizeof(char *));
				p->ref[p->refs++] = strdup(r);
			}
	}
	free(t);
	return ok && p->name && plain(p->name) && !memcmp(p->name, p->hash, HASH) && p->url && p->comp && p->narhash;
}
static bool signed_well(struct path *p)
{
	size_t n, cap = 512 + strlen(p->name) + strlen(p->narhash);	/* 512: a number may have 309 digits */
	char *text;
	bool ok;

	for (int i = 0; i < p->refs; i++)
		cap += strlen(p->ref[i]) + 16;
	text = grow(NULL, cap);
	n = sprintf(text, "1;" STORE "/%s;%s;%.0f;", p->name, p->narhash, p->nar);
	for (int i = 0; i < p->refs; i++)
		n += sprintf(text + n, "%s" STORE "/%s", i ? "," : "", p->ref[i]);
	ok = p->sig && verify(p->sig, text, n);
	free(text);
	return ok;
}
static bool present(struct path *p)
{
	char b[512];

	snprintf(b, sizeof(b), STORE "/%s", p->name);
	return !access(b, F_OK);
}
/* What was learnt before.  For what is still to be loaded the signature is checked again. */
static bool from_db(struct path *p)
{
	char b[512], *t;
	bool ok;

	snprintf(b, sizeof(b), DB "/info/%s", p->hash);
	t = slurp(b, NULL);
	if (!t)
		return false;
	ok = parse(p, t);
	free(t);
	p->here = ok && present(p);
	if (!p->here && !(ok && signed_well(p)))
		return false;
	p->state = 2;
	return true;
}
static void learn(struct path *p, const char *t)	/* a description that has just come */
{
	char f[512], tmp[600];
	FILE *o;

	if (!parse(p, t))
		die("the description of %s makes no sense", p->hash);
	if (!signed_well(p))
		die("%s is not signed by %s", p->name, key_name);
	snprintf(f, sizeof(f), DB "/info/%s", p->hash);
	snprintf(tmp, sizeof(tmp), "%s.new", f);
	o = fopen(tmp, "w");
	if (o && (fputs(t, o) < 0) + (fclose(o) != 0) == 0)
		rename(tmp, f);
	p->state = 2;
	p->here = present(p);
}
static int wanted;			/* so many are asked for and have not come */
static void ask(struct path *p)
{
	if (p->state || from_db(p))
		return;
	if (p->text) {
		if (*p->text)
			learn(p, p->text);
		else
			p->state = 3;
		return;
	}
	p->state = 1;
	wanted++;
}
static void follow(struct path *p)
{
	int row = spare_of(p);

	p->followed = true;
	for (int i = 0; i < p->refs; i++)
		if (!unused(row, p->ref[i]))
			ask(path_of(p->ref[i]));
}
static void looking(void)
{
	static int n;

	if (isatty(2) && !(++n % 5))
		fprintf(stderr, "\r\033[K" DIM "  %d descriptions" OFF, n);
}
/*
 * The page can ask for many at the same time, and sees by itself what each asks for: web/unpack.js answers HASH+HASH.closure
 * with the descriptions of these and of all that belongs to them, each behind a line with its hash and length (0: there is none).
 */
#define AT_ONCE 14
static int page_load(const char *url)		/* -> to read from, or -1 */
{
	char b[512];
	int f = open("/dev/unpack", O_RDWR | O_CLOEXEC);

	snprintf(b, sizeof(b), "%s", url);
	if (f >= 0 && ioctl(f, UNPACK_LOAD, b)) {
		close(f);
		f = -1;
	}
	return f;
}
static char *page_text(int f, size_t *n)	/* all of it.  NULL: that did not work.  It closes f */
{
	size_t cap = 1 << 18;
	char *b = grow(NULL, cap);
	ssize_t r = -1;

	for (*n = 0; f >= 0 && (r = read(f, b + *n, cap - *n - 1)) > 0; *n += r)
		if (cap - *n - r < 1 << 16)
			b = grow(b, cap *= 2);
	if (f >= 0)
		close(f);
	b[*n] = 0;
	if (!r)
		return b;
	free(b);
	return NULL;
}
static bool by_page(void)
{
	static bool cannot;
	size_t n;
	int f[16], k = 0, m = 0;
	char url[512], *b, *e, *all;		/* p->text points into it */

	if (strlen(cache) > 40)			/* the names below would not fit behind it */
		return false;
	for (struct path *p = paths; p && !cannot; p = p->next) {
		if (p->state != 1)
			continue;
		if (!m)
			snprintf(url, sizeof(url), "%s/", cache);
		sprintf(url + strlen(url), "%s%s", m ? "+" : "", p->hash);
		if (++m == AT_ONCE) {
			strcat(url, ".closure");
			cannot |= (f[k++] = page_load(url)) < 0;
			m = 0;
			if (k == 16)
				break;
		}
	}
	if (m && !cannot) {
		strcat(url, ".closure");
		cannot |= (f[k++] = page_load(url)) < 0;
	}
	for (int i = 0; i < k; i++) {
		all = b = page_text(f[i], &n);
		cannot |= !b;
		for (; !cannot && strlen(b) > HASH + 1 && (e = strchr(b, '\n')); b = e) {
			struct path *p = path_of(b);
			size_t len = strtoul(b + HASH + 1, NULL, 10);

			if (len >= n - (e + 1 - all))
				break;
			e += 1 + len;
			*e++ = 0;		/* a newline */
			if (!p->text)
				p->text = e - 1 - len;
			looking();
		}
	}
	for (struct path *p = paths; p && !cannot; p = p->next)
		if (p->state == 1 && p->text) {
			wanted--;
			if (*p->text)
				learn(p, p->text);
			else
				p->state = 3;
		}
	return !cannot;
}
static void by_curl(void)
{
	struct xfer *x;
	struct path *p;
	CURLcode res;
	char u[256];

	do {
		for (p = paths; p; p = p->next)
			if (p->state == 1 && !p->started) {
				snprintf(u, sizeof(u), "%s/%s.narinfo", cache, p->hash);
				start(u, p);
				p->started = true;
			}
		if (!(x = ended(&res, true)))
			break;
		p = x->tag;
		long code = 0;

		curl_easy_getinfo(x->c, CURLINFO_RESPONSE_CODE, &code);
		if (res == CURLE_OK && x->n) {
			wanted--;
			learn(p, x->b);
			follow(p);
			looking();
		} else if (code == 404 || code == 403) {
			wanted--;
			p->state = 3;
		} else if (x->tries == 5) {
			die("%s does not answer (%s). Is there a connection? What has been loaded so far is kept", cache + 7, res ? curl_easy_strerror(res) : "empty answer");
		} else {
			usleep(250000 << x->tries);
			start(x->url, p)->tries = x->tries + 1;
		}
		drop(x);
	} while (wanted);
}
/* Learn about everything reachable from the paths already asked for. */
static void settle(void)
{
	for (bool more = true; more || wanted;) {
		more = false;
		for (struct path *p = paths; p; p = p->next)
			if (p->state == 2 && !p->followed) {
				follow(p);
				more = true;
			}
		if (!more && wanted) {
			more = true;		/* what comes now may ask for others */
			if (!by_page())
				by_curl();
		}
	}
}
#define MOST_PATHS 32768
static int round_g;
static void collect_(struct path *p, struct path **list, int *n)
{
	int row;

	if (p->round == round_g || *n == MOST_PATHS)
		return;
	p->round = round_g;
	list[(*n)++] = p;
	row = p->state == 2 ? spare_of(p) : -1;
	for (int i = 0; i < p->refs; i++)
		if (!unused(row, p->ref[i]))
			collect_(path_of(p->ref[i]), list, n);
}
static void collect(struct path *p, struct path **list, int *n)		/* what it needs, itself first; adds to a list that is not empty */
{
	if (!*n)
		round_g++;
	collect_(p, list, n);
}
/* 1: for this processor, -1: for another one, 0: cannot tell */
static int fits(struct path *root)
{
	struct path **l = calloc(MOST_PATHS, sizeof(*l));
	int n = 0, r = 0;

	collect(root, l, &n);
	for (int i = 0; i < n && !r; i++)
		r = strstr(x86_libc, l[i]->hash) ? 1 : strstr(other_libc, l[i]->hash) ? -1 : 0;
	free(l);
	return r;
}

/* -------------------------------------------------------------- unpacking */

struct in {
	CURL *c;
	int host;		/* /dev/unpack, when the page does it all, or -1 */
	int pipe;		/* the same, when the page only loads it, or -1 */
	int kernel;		/* the same, when the kernel unpacks, or -1 */
	bool begun;
	unsigned char *buf, *out;
	size_t in_n, in_o, in_cap, out_n, out_o;
	lzma_stream x;
	ZSTD_DStream *z;
	EVP_MD_CTX *md;
	bool eof, done, paused;
	int elf_x86, elf_arm;
	CURLcode res;
	/* when the connection breaks, it goes on from there: `raw` bytes had come, `before` when it broke the last time */
	double raw, before, skip;
	int tries;
	struct in *broken;
	time_t again;
	char kind;
	struct path *path;
	double got, *total;
	const char *what;
};
#define OUT (1 << 18)
static double all_file, all_got;
static const char *all_what;
static double *share;		/* set in a process that only unpacks one part: where to say how much is loaded */

static void bar(bool force)
{
	static struct timespec last;
	static double at;
	static time_t since;
	bool silent;
	struct timespec now;
	struct winsize w = { .ws_col = 80 };
	static int page = -1;
	int len, on;

	if (share) {
		*share = all_got;
		return;
	}
	if (page < 0)		/* the page's Software window reads this */
		page = !!getenv("VPKG_PAGE");
	if (!isatty(2) && !page)
		return;
	clock_gettime(CLOCK_MONOTONIC, &now);
	if (!force && (now.tv_sec - last.tv_sec) * 1000 + (now.tv_nsec - last.tv_nsec) / 1000000 < 80)
		return;
	last = now;
	if (at != all_got || !since) {
		at = all_got;
		since = now.tv_sec;
	}
	silent = now.tv_sec - since > 5 && all_got < all_file;
	if (page) {
		fprintf(stderr, "@ %.0f %.0f%s\n", all_got, all_file, silent ? " waiting" : "");
		return;
	}
	ioctl(2, TIOCGWINSZ, &w);
	len = w.ws_col > 100 ? 30 : 16;
	on = all_file ? all_got / all_file * len : len;
	fprintf(stderr, "\r\033[K  " AMBER);
	for (int i = 0; i < len; i++)
		fputs(i < on ? "━" : i == on ? DIM "─" : "─", stderr);
	fprintf(stderr, OFF " %s / %s  " DIM "%.*s" OFF, mb(all_got), mb(all_file), w.ws_col > len + 34 ? w.ws_col - len - 34 : 0, silent ? "waiting for the network" : all_what ? all_what : "");
}
static size_t feed(char *p, size_t s, size_t n, void *arg)
{
	struct in *in = arg;

	size_t all = s * n;

	if (in->in_n - in->in_o > (4 << 20)) {
		in->paused = true;
		return CURL_WRITEFUNC_PAUSE;
	}
	if (in->skip > 0) {		/* the server began anew */
		size_t k = in->skip < n ? in->skip : n;

		in->skip -= k;
		p += k;
		n -= k;
	}
	in->raw += n;
	if (in->in_o) {
		memmove(in->buf, in->buf + in->in_o, in->in_n - in->in_o);
		in->in_n -= in->in_o;
		in->in_o = 0;
	}
	if (in->in_n + n > in->in_cap)
		in->buf = grow(in->buf, in->in_cap = (in->in_n + n) * 2);
	memcpy(in->buf + in->in_n, p, n);
	in->in_n += n;
	all_got += n;
	bar(false);
	return all;
}
static struct in *broken;
static void transfers(void)			/* what has come in the meantime, for all of them */
{
	int running, left;
	struct in *whose, **q;
	CURLMsg *m;

	if (!multi)			/* there is none as long as the page did it all */
		return;
	curl_multi_perform(multi, &running);
	while ((m = curl_multi_info_read(multi, &left)))
		if (m->msg == CURLMSG_DONE) {
			curl_easy_getinfo(m->easy_handle, CURLINFO_PRIVATE, &whose);
			whose->res = m->data.result;
			if (whose->raw > whose->before)
				whose->tries = 0;
			whose->before = whose->raw;
			whose->eof = !whose->res || whose->res == CURLE_WRITE_ERROR || whose->tries++ == 8;
			if (whose->eof)
				continue;
			curl_multi_remove_handle(multi, whose->c);
			whose->skip = whose->res == CURLE_RANGE_ERROR ? whose->raw : 0;
			curl_easy_setopt(whose->c, CURLOPT_RESUME_FROM_LARGE, (curl_off_t)(whose->skip ? 0 : whose->raw));
			whose->again = time(NULL) + (1 << whose->tries) / 2;
			whose->broken = broken;
			broken = whose;
		}
	for (q = &broken; (whose = *q);)
		if (time(NULL) >= whose->again) {
			*q = whose->broken;
			curl_multi_add_handle(multi, whose->c);
		} else {
			q = &whose->broken;
		}
}
#define AHEAD 16
static struct in *coming[AHEAD];
static void loaded(struct in *in)		/* by the page, since we last looked */
{
	uint64_t n;

	if (in && in->host >= 0 && !ioctl(in->host, UNPACK_LOADED, &n)) {
		all_got += n - in->got;
		in->got = n;
	}
}
static void decoder(struct in *in)		/* the kernel's, or that of the library */
{
	in->kernel = in->kind == 'n' ? -1 : open("/dev/unpack", O_RDWR | O_CLOEXEC);
	if (in->kernel >= 0 && ioctl(in->kernel, UNPACK_START, (unsigned long)in->kind)) {
		close(in->kernel);
		in->kernel = -1;
	}
	if (in->kind == 'x' && lzma_stream_decoder(&in->x, UINT64_MAX, LZMA_CONCATENATED))
		die("xz");
	if (in->kind == 'z')
		in->z = ZSTD_createDStream();
}
static void by_ourselves(struct in *in, const char *url);
static void from_page(struct in *in)		/* the next piece of an archive that the page loads, but does not unpack */
{
	char url[512];
	ssize_t n;

	if (!in->buf)
		in->buf = grow(NULL, in->in_cap = OUT);
	n = read(in->pipe, in->buf, OUT);
	in->in_o = 0;
	in->in_n = n > 0 ? n : 0;
	all_got += in->in_n;
	in->raw += in->in_n;
	in->eof = !n;
	bar(false);
	if (n >= 0)
		return;
	if (in->raw)
		die("%s could not be loaded to its end. What came before it is kept: installing goes on from there", in->what);
	/* perhaps it can be reached in another way */
	close(in->pipe);
	in->pipe = -1;
	snprintf(url, sizeof(url), "%s/%s", cache, in->path->url);
	by_ourselves(in, url);
}
static void more(struct in *in)		/* at least one more byte of the archive */
{
	static unsigned calls;
	char url[512];

	in->out_o = in->out_n = 0;
	if (in->host >= 0) {
		ssize_t n;

		if (!(calls++ & 7)) {
			loaded(in);
			for (int k = 0; k < AHEAD; k++)
				loaded(coming[k]);
			bar(false);
		}
		n = read(in->host, in->out, OUT);
		if (n > 0) {
			in->begun = true;
			in->out_n = n;
			return;
		}
		if (!n || in->begun)
			die(n ? "%s could not be loaded to its end, or is damaged. What came before it is kept: installing goes on from there" : "%s ends too early", in->what);
		/* perhaps it can be reached in another way */
		close(in->host);
		in->host = -1;
		all_got -= in->got;
		snprintf(url, sizeof(url), "%s/%s", cache, in->path->url);
		by_ourselves(in, url);
		decoder(in);
	}
	if (in->paused && in->in_n - in->in_o < 2 << 20) {
		in->paused = false;
		curl_easy_pause(in->c, CURLPAUSE_CONT);
	}
	transfers();
	while (!in->out_n) {
		if (in->in_o == in->in_n && !in->eof && in->pipe >= 0) {
			from_page(in);
			continue;
		}
		if (in->in_o == in->in_n && !in->eof) {
			if (in->paused) {
				in->paused = false;
				curl_easy_pause(in->c, CURLPAUSE_CONT);
			}
			transfers();
			if (in->in_o == in->in_n && !in->eof)
				curl_multi_poll(multi, NULL, 0, 1000, NULL);
			continue;
		}
		if (in->in_o == in->in_n && in->eof && in->res)
			die("%s: %s. What came before it is kept: installing goes on from there", in->what, curl_easy_strerror(in->res));
		if (in->done)
			die("%s ends too early", in->what);
		if (in->kernel >= 0) {
			struct unpack u = { .in = (uintptr_t)(in->buf + in->in_o), .out = (uintptr_t)in->out, .in_len = in->in_n - in->in_o, .out_len = OUT };

			if (ioctl(in->kernel, UNPACK_RUN, &u)) {
				if (errno == ENOMEM && !in->begun) {	/* more than the kernel wants to spend */
					close(in->kernel);
					in->kernel = -1;
					continue;
				}
				die("%s is damaged (%s)", in->what, strerror(errno));
			}
			in->begun |= u.in_used || u.out_used;
			in->in_o += u.in_used;
			in->out_n = u.out_used;
			in->done = u.done;
			if (!u.in_used && !u.out_used && !u.done && in->eof)
				die("%s ends too early", in->what);
			if (u.done && !u.out_used)
				die("%s ends too early", in->what);
		} else if (in->kind == 'x') {
			lzma_ret r;

			in->x.next_in = in->buf + in->in_o; in->x.avail_in = in->in_n - in->in_o;
			in->x.next_out = in->out; in->x.avail_out = OUT;
			r = lzma_code(&in->x, in->eof ? LZMA_FINISH : LZMA_RUN);
			in->in_o = in->in_n - in->x.avail_in;
			in->out_n = OUT - in->x.avail_out;
			in->done = r == LZMA_STREAM_END;
			if (r != LZMA_OK && r != LZMA_STREAM_END && !(r == LZMA_BUF_ERROR && !in->eof))
				die("%s is damaged (%d)", in->what, r);
		} else if (in->kind == 'z') {
			ZSTD_inBuffer i = { in->buf + in->in_o, in->in_n - in->in_o, 0 };
			ZSTD_outBuffer o = { in->out, OUT, 0 };
			size_t r = ZSTD_decompressStream(in->z, &o, &i);

			if (ZSTD_isError(r))
				die("%s is damaged (%s)", in->what, ZSTD_getErrorName(r));
			in->in_o += i.pos;
			in->out_n = o.pos;
			in->done = in->eof && in->in_o == in->in_n && !o.pos;
		} else {
			size_t n = in->in_n - in->in_o < OUT ? in->in_n - in->in_o : OUT;

			memcpy(in->out, in->buf + in->in_o, n);
			in->in_o += n;
			in->out_n = n;
			in->done = !n && in->eof;
		}
	}
	if (in->kernel < 0)
		EVP_DigestUpdate(in->md, in->out, in->out_n);
}
static void get(struct in *in, void *to, size_t n)
{
	while (n) {
		size_t k;

		if (in->out_o == in->out_n)
			more(in);
		k = in->out_n - in->out_o < n ? in->out_n - in->out_o : n;
		memcpy(to, in->out + in->out_o, k);
		in->out_o += k;
		to = (char *)to + k;
		n -= k;
	}
}
static uint64_t num(struct in *in)
{
	uint64_t v;

	get(in, &v, 8);
	return v;
}
static char *str(struct in *in, char *b, size_t max)
{
	uint64_t n = num(in);
	char pad[8];

	if (n >= max)
		die("%s: a name is too long", in->what);
	get(in, b, n);
	b[n] = 0;
	get(in, pad, -n & 7);
	return b;
}
static void expect(struct in *in, const char *w)
{
	char b[64];

	if (strcmp(str(in, b, sizeof(b)), w))
		die("%s: '%s' expected, not '%s'", in->what, w, b);
}
static void cannot_write(const char *path)
{
	if (errno == ENOSPC || errno == EDQUOT || errno == EIO)
		die("the disk is full, or the browser gives Vesper no more room. Remove something; `vpkg clean` takes away what was loaded in vain");
	die("%s: %s", path, strerror(errno));
}
static void node(struct in *in, char *path, size_t at)
{
	static char t[4096];		/* one for all levels */
	static int deep;

	expect(in, "(");
	expect(in, "type");
	str(in, t, sizeof(t));
	if (!strcmp(t, "regular")) {
		mode_t mode = 0444;
		uint64_t n;
		char pad[8];
		bool first = true;
		int fd;

		fd = open(path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0644);
		if (fd < 0)
			cannot_write(path);
		for (;;) {
			str(in, t, sizeof(t));
			if (!strcmp(t, ")"))
				break;
			if (!strcmp(t, "executable")) {
				str(in, t, sizeof(t));
				mode = 0555;
				continue;
			}
			if (strcmp(t, "contents"))
				die("%s: unknown field '%s'", in->what, t);
			n = num(in);
			for (uint64_t left = n; left;) {
				size_t k;

				if (in->out_o == in->out_n)
					more(in);
				k = in->out_n - in->out_o < left ? in->out_n - in->out_o : left;
				if (first && k >= 20 && !memcmp(in->out + in->out_o, "\177ELF", 4) && !strstr(path, "testdata")) {
					in->elf_x86 += in->out[in->out_o + 18] == 62;
					in->elf_arm += in->out[in->out_o + 18] == 183;
				}
				first = false;
				if (write(fd, in->out + in->out_o, k) != (ssize_t)k)
					cannot_write(path);
				in->out_o += k;
				left -= k;
			}
			get(in, pad, -n & 7);
		}
		fchmod(fd, mode);
		close(fd);
	} else if (!strcmp(t, "symlink")) {
		expect(in, "target");
		if (symlink(str(in, t, sizeof(t)), path))
			die("%s: %s", path, strerror(errno));
		expect(in, ")");
	} else if (!strcmp(t, "directory")) {
		if (mkdir(path, 0755))
			cannot_write(path);
		while (!strcmp(str(in, t, sizeof(t)), "entry")) {
			size_t n;

			expect(in, "(");
			expect(in, "name");
			str(in, t, sizeof(t));
			n = strlen(t);
			if (!n || strchr(t, '/') || !strcmp(t, ".") || !strcmp(t, "..") || at + n + 2 > 4096)
				die("%s: bad name '%s'", in->what, t);
			path[at] = '/';
			strcpy(path + at + 1, t);
			expect(in, "node");
			if (++deep > 400)	/* what is deeper could not be taken away again: remove_tree() needs a file and 4 KB for each */
				die("%s: too many folders in each other", in->what);
			node(in, path, at + 1 + n);
			deep--;
			path[at] = 0;
			expect(in, ")");
		}
		if (strcmp(t, ")"))
			die("%s: ')' expected", in->what);
	} else {
		die("%s: unknown type '%s'", in->what, t);
	}
}
/*
 * Loading takes no work here, only time, so the next few parts are already on
 * their way while one is unpacked.  Each may bring 4 MB before it has to wait.
 */
static bool not_by_page;
static void by_ourselves(struct in *in, const char *url);
static struct in *begin(struct path *p)
{
	struct in *in = calloc(1, sizeof(*in));
	char url[512];

	in->path = p;
	in->what = p->name;
	in->host = in->pipe = in->kernel = -1;
	snprintf(url, sizeof(url), "%s/%s", cache, p->url);
	if ((!strcmp(p->comp, "xz") || !strcmp(p->comp, "zstd")) && !not_by_page) {
		int f = page_load(url);

		if (f >= 0) {			/* the page unpacks xz; what else it loads is unpacked, and its hash made, here */
			*(p->comp[0] == 'x' ? &in->host : &in->pipe) = f;
			return in;
		}
		not_by_page = true;
	}
	by_ourselves(in, url);
	return in;
}
static void by_ourselves(struct in *in, const char *url)
{
	ready();
	in->c = curl_easy_init();
	curl_easy_setopt(in->c, CURLOPT_URL, url);
	curl_easy_setopt(in->c, CURLOPT_PRIVATE, in);
	curl_easy_setopt(in->c, CURLOPT_WRITEFUNCTION, feed);
	curl_easy_setopt(in->c, CURLOPT_WRITEDATA, in);
	curl_easy_setopt(in->c, CURLOPT_FAILONERROR, 1L);
	curl_easy_setopt(in->c, CURLOPT_FOLLOWLOCATION, 1L);
	curl_easy_setopt(in->c, CURLOPT_USERAGENT, "vpkg");
	curl_easy_setopt(in->c, CURLOPT_BUFFERSIZE, 262144L);
	curl_easy_setopt(in->c, CURLOPT_CONNECTTIMEOUT, 30L);
	curl_easy_setopt(in->c, CURLOPT_LOW_SPEED_LIMIT, 1L);
	curl_easy_setopt(in->c, CURLOPT_LOW_SPEED_TIME, 30L);
	curl_multi_add_handle(multi, in->c);
}
static void finish(struct in *in)
{
	if (in->host >= 0)
		close(in->host);
	if (in->pipe >= 0)
		close(in->pipe);
	for (struct in **q = &broken; *q; q = &(*q)->broken)
		if (*q == in) {
			*q = in->broken;
			break;
		}
	if (in->c) {
		curl_multi_remove_handle(multi, in->c);
		curl_easy_cleanup(in->c);
	}
	free(in->buf);
	free(in);
}
/* the next that are missing among n parts, from the last to the first */
static void load_ahead(struct path **l, int n)
{
	for (int i = n - 1, k = 0; i >= 0 && k < AHEAD; i--) {
		int j, room = -1;

		if (l[i]->here)
			continue;
		k++;
		for (j = 0; j < AHEAD && (!coming[j] || coming[j]->path != l[i]); j++)
			if (!coming[j])
				room = j;
		if (j == AHEAD && room >= 0)
			coming[room] = begin(l[i]);
	}
}
static void forget_ahead(void)
{
	for (int j = 0; j < AHEAD; j++)
		if (coming[j]) {
			finish(coming[j]);
			coming[j] = NULL;
		}
}
static void put_in_place(struct path *p)
{
	char tmp[512], dst[512];

	snprintf(tmp, sizeof(tmp), STORE "/.new-%s", p->hash);
	snprintf(dst, sizeof(dst), STORE "/%s", p->name);
	if (rename(tmp, dst))
		die("%s: %s", dst, strerror(errno));
	p->here = true;
}
static bool unpack(struct path *p)		/* false: made for another processor */
{
	static const char digits[] = "0123456789abcdfghijklmnpqrsvwxyz";
	char tmp[4096], b[64], hex[72];
	unsigned char h[32];
	struct in *in = NULL;
	int n;

	for (n = 0; n < AHEAD; n++)
		if (coming[n] && coming[n]->path == p) {
			in = coming[n];
			coming[n] = NULL;
		}
	if (!in)
		in = begin(p);
	in->kind = !strcmp(p->comp, "xz") ? 'x' : !strcmp(p->comp, "zstd") ? 'z' : !strcmp(p->comp, "none") ? 'n' : 0;
	if (!in->kind)
		die("%s is packed with %s, which vpkg does not know", p->name, p->comp);
	all_what = p->name + HASH + 1;
	bar(false);
	in->out = grow(NULL, OUT);
	if (in->host < 0)
		decoder(in);
	in->md = EVP_MD_CTX_new();
	EVP_DigestInit(in->md, EVP_sha256());

	snprintf(tmp, sizeof(tmp), STORE "/.new-%s", p->hash);
	remove_tree(tmp);
	expect(in, "nix-archive-1");
	n = strlen(tmp);
	node(in, tmp, n);
	tmp[n] = 0;
	if (in->host >= 0 && (read(in->host, h, 1) || ioctl(in->host, UNPACK_SHA256, h)))
		die("%s is damaged", in->what);
	lzma_end(&in->x);
	if (in->z)
		ZSTD_freeDStream(in->z);
	free(in->out);

	if (in->host < 0)
		EVP_DigestFinal(in->md, h, NULL);
	if (in->kernel >= 0) {
		if (ioctl(in->kernel, UNPACK_SHA256, h))
			die("%s", strerror(errno));
		close(in->kernel);
	}
	EVP_MD_CTX_free(in->md);
	strcpy(b, "sha256:");
	for (int i = 51, k = 7; i >= 0; i--) {		/* Nix writes hashes backwards, in base 32 */
		int bit = i * 5, c = h[bit / 8] >> bit % 8 | (bit / 8 < 31 ? h[bit / 8 + 1] << (8 - bit % 8) : 0);

		b[k++] = digits[c & 31];
		b[k] = 0;
	}
	strcpy(hex, "sha256:");
	for (int i = 0; i < 32 && strlen(p->narhash) == 71; i++)
		sprintf(hex + 7 + i * 2, "%02x", h[i]);
	if (strcmp(b, p->narhash) && strcmp(hex, p->narhash)) {
		remove_tree(tmp);
		die("%s arrived with the wrong contents (%s, not %s)", p->name, b, p->narhash);
	}
	n = in->elf_arm > in->elf_x86;
	loaded(in);
	bar(false);
	finish(in);
	if (n) {
		remove_tree(tmp);
		return false;
	}
	if (!share)
		put_in_place(p);
	return true;
}

/*
 * When the page unpacks, all that is left to do here is to write files, and a
 * large part must not hold up the others: several processes do it at the same
 * time, and this one puts the parts in their places, in order.
 */
#define TOGETHER 8
static void tick(int sig) { }
static bool page_unpacks(struct path *p)
{
	char url[512];
	int f;

	snprintf(url, sizeof(url), "%s/%s", cache, p->url);
	f = page_load(url);
	if (f >= 0)
		close(f);
	return f >= 0;
}
static struct path *unpack_together(struct path **l, int n)	/* -> one that is for another processor */
{
	struct { struct path *p; pid_t pid; bool done; } job[TOGETHER];
	struct sigaction on = { .sa_handler = tick }, old;
	struct itimerval often = { { 0, 100000 }, { 0, 100000 } }, never = { 0 };
	int first = 0, count = 0, st, bad = 0;
	struct path *other = NULL;
	double *got, before = 0;
	pid_t pid;

	got = mmap(NULL, TOGETHER * sizeof(*got), PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
	if (got == MAP_FAILED)
		die("out of memory");
	sigaction(SIGALRM, &on, &old);
	setitimer(ITIMER_REAL, &often, NULL);		/* waitpid() returns now and then, for the progress */
	while (!bad && !other) {
		for (; count < TOGETHER && n > 0; n--) {
			int k = (first + count) % TOGETHER;

			if (l[n - 1]->here)
				continue;
			job[k].p = l[n - 1];
			job[k].done = false;
			got[k] = 0;
			job[k].pid = fork();
			if (!job[k].pid) {
				setitimer(ITIMER_REAL, &never, NULL);
				share = &got[k];
				all_got = 0;
				multi = curl_multi_init();	/* the connections belong to the other process */
				_exit(unpack(job[k].p) ? 0 : 3);
			}
			if (job[k].pid < 0)
				die("%s", strerror(errno));
			count++;
		}
		if (!count)
			break;
		pid = waitpid(-1, &st, 0);
		for (int i = 0; i < count && pid > 0; i++) {
			int k = (first + i) % TOGETHER;

			if (job[k].pid != pid)
				continue;
			job[k].done = true;
			if (WIFEXITED(st) && WEXITSTATUS(st) == 3)
				other = job[k].p;
			else if (st)
				bad = 1;
		}
		while (count && job[first].done && !bad && !other) {
			put_in_place(job[first].p);
			before += got[first];
			first = (first + 1) % TOGETHER;
			count--;
		}
		all_got = before;
		for (int i = 0; i < count; i++)
			all_got += got[(first + i) % TOGETHER];
		if (count)
			all_what = job[first].p->name + HASH + 1;
		bar(false);
	}
	setitimer(ITIMER_REAL, &never, NULL);
	sigaction(SIGALRM, &old, NULL);
	for (int i = 0; i < count; i++)
		if (!job[(first + i) % TOGETHER].done)
			kill(job[(first + i) % TOGETHER].pid, SIGTERM);
	while (waitpid(-1, &st, 0) > 0 || errno == EINTR)
		;
	munmap(got, TOGETHER * sizeof(*got));
	if (bad)
		exit(1);		/* it has said why */
	return other;
}

/* A file takes whole blocks of the disk.  With all that Nixpkgs has, that makes 3 to 8 % more than is in them. */
static double on_disk(struct path *p)
{
	return p->nar * 1.05 + 8192;
}
static double room(void)
{
	struct statvfs v;

	return statvfs(STORE, &v) ? 1e18 : (double)v.f_bavail * v.f_bsize;
}
#define DISK "/proc/1/fd/9"		/* where vesperd reaches it.  Without a disk, changes are in memory */
/* The page makes the disk larger when it gets full, if it may.  So let it look full for a moment, and see. */
static bool make_room(double need)
{
	double had = room();
	struct statvfs v;
	fsblkcnt_t was;
	struct statfs fs;
	int f;

	if (need < had)
		return true;
	if (statfs(DISK, &fs) || fs.f_type != 0xef53)
		return false;
	statvfs(STORE, &v);
	was = v.f_blocks;
	f = open(STORE "/.room", O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
	unlink(STORE "/.room");
	if (f < 0 || (had > 1e9 && posix_fallocate(f, 0, had - 1e9)))
		return false;
	for (int i = 0; i < 60 && need >= room() + (had > 1e9 ? had - 1e9 : 0); i++) {	/* it goes in steps of 8 GB */
		if (i == 30 && !statvfs(STORE, &v) && v.f_blocks == was)
			break;
		usleep(200000);
	}
	close(f);
	return need < room();
}

/* --------------------------------------------------------------- profile */

static void link_dir(const char *from, const char *to)
{
	char a[4096], b[4096];
	struct dirent *e;
	DIR *d = opendir(from);

	if (!d)
		return;
	mkdirs(to);
	while ((e = readdir(d))) {
		struct stat st;

		if (e->d_name[0] == '.')
			continue;
		snprintf(a, sizeof(a), "%s/%s", from, e->d_name);
		snprintf(b, sizeof(b), "%s/%s", to, e->d_name);
		if (!stat(a, &st) && S_ISDIR(st.st_mode)) {
			link_dir(a, b);
			continue;
		}
		unlink(b);
		symlink(a, b);
	}
	closedir(d);
}
struct root { char name[128], hash[HASH + 1]; bool all; };
static struct root *roots(int *n)
{
	struct root *r = NULL;
	struct dirent *e;
	DIR *d = opendir(DB "/roots");
	char b[512], *t;

	*n = 0;
	while (d && (e = readdir(d))) {
		if (e->d_name[0] == '.' || strlen(e->d_name) >= sizeof(r->name))
			continue;
		snprintf(b, sizeof(b), DB "/roots/%s", e->d_name);
		t = slurp(b, NULL);
		if (!t || strlen(t) < HASH)
			continue;
		r = grow(r, (*n + 1) * sizeof(*r));
		strcpy(r[*n].name, e->d_name);
		memcpy(r[*n].hash, t, HASH);
		r[*n].all = !!strstr(t, "\nall\n");
		r[(*n)++].hash[HASH] = 0;
		free(t);
	}
	if (d)
		closedir(d);
	return r;
}
/* A program that `vpkg run` has started holds a lock on a file with its hash, as long as it goes on: what it needs is not swept away */
#define RUNNING DB "/running"
static void hold(struct path *p)
{
	char b[512];
	int f, g;

	mkdirs(RUNNING);
	snprintf(b, sizeof(b), RUNNING "/%s%s", p->hash, everything ? "+" : "");
	f = open(b, O_RDWR | O_CREAT | O_CLOEXEC, 0600);
	g = f < 0 ? -1 : fcntl(f, F_DUPFD, 100);	/* this one stays open in the program */
	if (g >= 0)
		flock(g, LOCK_SH);
}
static struct root *held(struct root *r, int *n)	/* adds these to what is installed */
{
	DIR *d = opendir(RUNNING);
	struct dirent *e;
	char b[512];
	int f;

	while (d && (e = readdir(d))) {
		if (strlen(e->d_name) < HASH)
			continue;
		snprintf(b, sizeof(b), RUNNING "/%s", e->d_name);
		f = open(b, O_RDWR | O_CLOEXEC);
		if (f >= 0 && flock(f, LOCK_EX | LOCK_NB)) {
			r = grow(r, (*n + 1) * sizeof(*r));
			r[*n] = (struct root){ .all = e->d_name[HASH] == '+' };
			memcpy(r[(*n)++].hash, e->d_name, HASH);
		} else {
			unlink(b);
		}
		if (f >= 0)
			close(f);
	}
	if (d)
		closedir(d);
	return r;
}
/*
 * Everyone is root here, and some programs do not like that.  Those built on Chromium start if they may do without their own sandbox
 * (they are in that of the browser already); one processor has to do everything, so no threads that only animate.  Others see
 * themselves as a user, with the rights that they had: `unshare` changes only the number that they get to see.
 */
static const char *dress(struct path *p)
{
	static const char *const shy[] = { "vlc", "hexchat", "kate", "dolphin", "konsole", "wireshark-qt", "wireshark", "tor-browser", "weechat", "lmms", "freeciv" };
	static const char *const boxes[] = { "lib/*/chrome-sandbox", "libexec/*/chrome-sandbox", "share/*/chrome-sandbox", "opt/*/chrome-sandbox", "opt/*/*/chrome-sandbox" };
	bool chrome = false;
	char b[512];

	for (unsigned i = 0; i < sizeof(shy) / sizeof(*shy); i++)
		if (named(p->name, shy[i], strlen(shy[i])))
			return "exec unshare --map-user=1000 --map-group=1000 '" STORE "/%s/bin/%s' \"$@\"\n";
	if (named(p->name, "openarena", 9))		/* it takes the whole screen, whose size it cannot change */
		return "exec '" STORE "/%s/bin/%s' +set r_fullscreen 0 \"$@\"\n";
	for (unsigned i = 0; i < sizeof(boxes) / sizeof(*boxes) && !chrome; i++) {
		glob_t g;

		snprintf(b, sizeof(b), STORE "/%s/%s", p->name, boxes[i]);
		chrome = !glob(b, 0, NULL, &g);
		globfree(&g);
	}
	for (int i = 0; i < p->refs && !chrome; i++)
		chrome = named(p->ref[i], "electron", 8) || named(p->ref[i], "electron-unwrapped", 18);
	return chrome ? "exec '" STORE "/%s/bin/%s' --no-sandbox --user-data-dir=\"${XDG_CONFIG_HOME:-$HOME/.config}/%s\" --disable-gpu --in-process-gpu --disable-threaded-animation --disable-smooth-scrolling \"$@\"\n" : NULL;
}
/* starters instead of links, and entries of the menu that use them */
static void link_dressed(struct path *p, const char *how, const char *kind)
{
	bool bin = !strcmp(kind, "bin");
	char a[1024], b[1024], own[512];
	struct dirent *e;
	DIR *d;

	snprintf(a, sizeof(a), STORE "/%s/%s", p->name, kind);
	snprintf(own, sizeof(own), STORE "/%s/bin/", p->name);
	d = opendir(a);
	while (d && (e = readdir(d))) {
		char *t = NULL, *x, *y;
		FILE *f;

		snprintf(a, sizeof(a), STORE "/%s/%s/%s", p->name, kind, e->d_name);
		snprintf(b, sizeof(b), NEW "/%s/%s", kind, e->d_name);
		if (e->d_name[0] == '.' || (!bin && !(t = slurp(a, NULL))))
			continue;
		unlink(b);
		f = fopen(b, "w");
		if (!f)
			continue;
		if (bin) {
			fputs("#!/bin/sh\n# made by vpkg, which says why\n", f);
			fprintf(f, how, p->name, e->d_name, e->d_name);
			fchmod(fileno(f), 0755);
		} else {
			for (x = t; (y = strstr(x, own)); x = y + strlen(own))
				fprintf(f, "%.*s" PROFILE "/bin/", (int)(y - x), x);
			fputs(x, f);
		}
		fclose(f);
		free(t);
	}
	if (d)
		closedir(d);
}
static void profile(void)			/* links to everything installed */
{
	static const char *const what[] = { "bin", "sbin", "share/applications", "share/bash-completion/completions", "share/fonts", "share/man", "share/terminfo" };
	char a[1024], b[1024];
	const char *how;
	int n;
	struct root *r = roots(&n);

	remove_tree(NEW);
	mkdirs(NEW "/bin");
	for (int i = 0; i < n; i++) {
		struct path *p = path_of(r[i].hash);

		if ((!p->state && !from_db(p)) || !p->here)
			continue;
		how = dress(p);
		for (unsigned k = 0; k < sizeof(what) / sizeof(*what); k++) {
			snprintf(a, sizeof(a), STORE "/%s/%s", p->name, what[k]);
			snprintf(b, sizeof(b), NEW "/%s", k == 1 ? "bin" : what[k]);
			link_dir(a, b);
			if (how && (k == 0 || k == 2))
				link_dressed(p, how, what[k]);
		}
	}
	free(r);
	/* the programs that are there do not vanish, whenever this ends */
	remove_tree(OLD);
	if (rename(PROFILE, OLD))
		remove_tree(PROFILE);
	if (rename(NEW, PROFILE))
		die("%s: %s", PROFILE, strerror(errno));
	remove_tree(OLD);
}

/*
 * The tab may be closed at any moment, and then a part may be in its place whose files have not all reached the disk, which is a second or two
 * behind.  So as long as an installation runs there is a list of what it brings, and after a crash the youngest of these are loaded again.
 */
#define UNSURE DB "/unsure"
static void unsure(struct path **l, int n)
{
	FILE *f = fopen(UNSURE, "w");

	for (int i = 0; i < n && f; i++)
		if (!l[i]->here)
			fprintf(f, "%s\n", l[i]->name);
	if (f) {
		fflush(f);
		fsync(fileno(f));
		fclose(f);
	}
}
static void sure(void)
{
	int f = open(STORE, O_RDONLY | O_DIRECTORY | O_CLOEXEC);

	if (f >= 0 && !syncfs(f))
		unlink(UNSURE);
	if (f >= 0)
		close(f);
}
static void after_a_crash(void)
{
	char *t = slurp(UNSURE, NULL), *l, *next, b[512];
	time_t last = 0;
	struct stat st;

	for (int pass = 0; pass < 2 && t; pass++)
		for (l = t; *l; l = next) {
			size_t n = strcspn(l, "\n");

			next = l + n + !!l[n];
			snprintf(b, sizeof(b), STORE "/%.*s", (int)n, l);
			if (n < HASH + 2 || memchr(l, '/', n) || lstat(b, &st))
				continue;
			if (!pass && st.st_ctime > last)
				last = st.st_ctime;
			if (pass && st.st_ctime >= last - 10)
				remove_part(b + sizeof(STORE));
		}
	if (t)
		sure();
	free(t);
}

/* -------------------------------------------------------------- commands */

static void stopped(int sig)		/* by hand, not with the whole tab: what is in its place is complete */
{
	if (!share)
		sure();
	_exit(128 + sig);
}
/* The window and a terminal, or two terminals: one would take away what the other has just loaded.  It is held until this process ends. */
static void one_at_a_time(void)
{
	int f = open(DB "/lock", O_RDWR | O_CREAT | O_CLOEXEC, 0600);

	if (f >= 0 && flock(f, LOCK_EX | LOCK_NB) && errno == EWOULDBLOCK) {
		fprintf(stderr, "Waiting for another vpkg to finish\n");
		while (flock(f, LOCK_EX) && errno == EINTR)
			;
	}
}
static void prepare(void)
{
	if (geteuid())
		die("only root can change what is installed");
	mkdirs(STORE);
	mkdirs(DB "/info");
	mkdirs(DB "/roots");
	one_at_a_time();
	signal(SIGINT, stopped);
	signal(SIGTERM, stopped);
	after_a_crash();
}
/* Does this build contain the main program?  The cache has a list of files for each: NAME: { then its attributes; a directory has "entries" first. */
static bool has_program(const char *files, const char *name)
{
	char key[128];
	size_t n = snprintf(key, sizeof(key), "\"%s\":{", name);

	for (; (files = strstr(files, key)); files += n)
		if (strncmp(files + n, "\"entries\"", 9))
			return true;
	return false;
}
static void only_with_program(struct path **l, bool *ok, int n, const char *name)
{
	bool has[64] = { 0 }, any = false;
	struct xfer *x;
	CURLcode res;
	char u[64][128], *t;
	int f[64];
	size_t len;

	for (int i = 0; i < n; i++) {
		snprintf(u[i], sizeof(u[i]), "%s/%s.ls", cache, l[i]->hash);
		f[i] = ok[i] ? page_load(u[i]) : -1;
	}
	for (int i = 0; i < n; i++)
		if (ok[i] && (t = page_text(f[i], &len))) {
			any |= has[i] = *t == '{' && has_program(t, name);
			free(t);
		} else if (ok[i]) {
			start(u[i], l[i]);
		}
	while ((x = ended(&res, true))) {
		for (int i = 0; i < n; i++)
			if (l[i] == x->tag && !res && x->n && x->b[0] == '{')
				any |= has[i] = has_program(x->b, name);
		drop(x);
	}
	for (int i = 0; i < n && any; i++)
		ok[i] &= has[i];
}
static bool uses(struct path *root, const char *what)
{
	struct path **l = calloc(MOST_PATHS, sizeof(*l));
	bool yes = false;
	int n = 0;

	collect(root, l, &n);
	for (int i = 0; i < n && !yes; i++)
		yes = l[i]->name && strstr(l[i]->name, what);
	free(l);
	return yes;
}
/* Is there another name for the same builds that asks for less?  Then this one means the usual, not the least. */
static bool has_lesser(struct pkg *k)
{
	static const char *const less[] = { "minimal", "headless", "light", "lite", "nox", "no-x", "cli", "small", "server" };

	for (int i = 0; i < n_pkgs; i++)
		if (&pkgs[i] != k && !strcmp(pkgs[i].hashes, k->hashes) && !strncmp(pkgs[i].attr, k->attr, strlen(k->attr)))
			for (size_t w = 0; w < sizeof(less) / sizeof(*less); w++)
				if (strcasestr(pkgs[i].attr + strlen(k->attr), less[w]))
					return true;
	return false;
}
/*
 * The candidates have the same name, but differ in processor, or in options.
 * Of those that fit, and are what the name says, take the smallest.
 */
static struct path *choose(struct pkg *k)
{
	static const struct { const char *name, *lib; } kits[] = { { "gtk", "-gtk" }, { "qt", "-qtbase-" }, { "kde", "-qtbase-" } };
	struct path *best = NULL, *l[64];
	bool ok[64], more;
	double size, last = 0;
	int n = 0, left = 0;
	char *h;

	for (h = k->hashes; strlen(h) >= HASH && n < 64; h += HASH)
		ask(l[n++] = path_of(h));
	settle();
	for (int i = 0; i < n; i++)
		left += ok[i] = l[i]->state == 2 && fits(l[i]) >= 0;
	if (left > 1) {
		only_with_program(l, ok, n, *k->prog ? k->prog : k->attr);
		for (size_t t = 0; t < sizeof(kits) / sizeof(*kits); t++) {
			bool has[64], any = false;

			if (!strcasestr(k->attr, kits[t].name))
				continue;
			for (int i = 0; i < n; i++)
				any |= has[i] = ok[i] && uses(l[i], kits[t].lib);
			for (int i = 0; i < n && any; i++)
				ok[i] = has[i];
		}
	}
	left = 0;
	for (int i = 0; i < n; i++)
		left += ok[i] && fits(l[i]) > 0;
	more = left > 1 && has_lesser(k);
	for (int i = 0; i < n; i++) {
		struct path **c;
		int m = 0;

		if (!ok[i])
			continue;
		c = calloc(MOST_PATHS, sizeof(*c));
		collect(l[i], c, &m);
		for (size = fits(l[i]) ? 0 : 1e15; m--;)
			size += c[m]->nar;
		free(c);
		if (!best || (more && size < 1e15 && last < 1e15 ? size > last : size < last)) {
			best = l[i];
			last = size;
		}
	}
	return best;
}
static struct path *install(struct pkg *k, bool root)
{
	struct path *p, **l;
	double disk = 0, load = 0;
	int n = 0, todo = 0, row;
	char b[512], *h;
	FILE *f;

again:
	if (isatty(2))
		fprintf(stderr, DIM "  looking up %s" OFF, k->attr);
	p = choose(k);
	fprintf(stderr, "\r\033[K");
	if (!p)
		die("%s is in the list, but the package server has no build of it for x86_64", k->attr);
	l = calloc(MOST_PATHS, sizeof(*l));
	n = todo = 0;
	disk = load = 0;
	collect(p, l, &n);
	for (int i = 0; i < n; i++) {
		if (l[i]->state != 2)
			die("%s needs %s, which the cache does not have", k->attr, l[i]->hash);
		if (!l[i]->here) {
			disk += on_disk(l[i]);
			load += l[i]->file;
			todo++;
		}
	}
	if (todo) {
		fprintf(stderr, AMBER "%s" OFF " %s: %d part%s, %s to load, %s on disk\n", k->attr, k->version, todo, todo == 1 ? "" : "s", mb(load), mb(disk));
		row = spare_of(p);
		if (row >= 0 && spare[row].note)
			fprintf(stderr, DIM "  without %s; with it: vpkg install --all %s" OFF "\n", spare[row].note, k->attr);
		if (!make_room(disk))
			die("%s does not fit on the disk: %s are free. Remove something, or make the disk larger in Settings, Machine", k->attr, mb(room()));
		unsure(l, n);
		all_file = load;
		all_got = 0;
		/* what others need comes first, so that an interruption leaves nothing broken */
		for (int i = n - 1, all = todo > 1 && page_unpacks(l[n - 1]); i >= 0; i--) {
			struct path *bad = NULL;

			if (all) {
				bad = unpack_together(l, n);
				i = 0;
			} else if (!l[i]->here) {
				load_ahead(l, i + 1);
				bad = unpack(l[i]) ? NULL : l[i];
			}
			if (bad) {
				forget_ahead();
				if (bad != p || strlen(k->hashes) < 2 * HASH)
					die("%s is not for x86_64", bad->name);
				h = strstr(k->hashes, p->hash);
				memmove(h, h + HASH, strlen(h + HASH) + 1);
				free(l);
				fprintf(stderr, "\r\033[K");
				goto again;
			}
		}
		fprintf(stderr, "\r\033[K");
		sure();
	}
	free(l);
	if (root) {
		char tmp[512];

		snprintf(b, sizeof(b), DB "/roots/%s", k->attr);
		snprintf(tmp, sizeof(tmp), DB "/roots/.new");
		f = fopen(tmp, "w");
		if (!f || fprintf(f, "%s\n%s\n%s", p->hash, k->version, everything ? "all\n" : "") < 0 || fflush(f) || fsync(fileno(f)) || fclose(f) || rename(tmp, b))
			cannot_write(b);
	}
	return p;
}
static void programs(struct path *p, char *out, size_t max)
{
	char b[512];
	struct dirent *e;
	size_t n = 0;
	int more = 0;
	DIR *d;

	*out = 0;
	snprintf(b, sizeof(b), STORE "/%s/bin", p->name);
	d = opendir(b);
	while (d && (e = readdir(d))) {
		if (e->d_name[0] == '.')
			continue;
		if (n + strlen(e->d_name) + 3 > max || n > 300)
			more++;
		else
			n += sprintf(out + n, "%s%s", n ? ", " : "", e->d_name);
	}
	if (d)
		closedir(d);
	if (more)
		snprintf(out + n, max - n, " and %d more", more);
}
static int score(struct pkg *k, int argc, char **argv);
static void unknown(char *name)			/* perhaps one of these? */
{
	struct pkg *best[4] = { 0 };
	char b[512] = "";
	int s[4] = { 0 };

	for (size_t i = 0; i < n_pkgs; i++) {
		struct pkg *k = &pkgs[i];
		int v = strcasestr(k->attr, name) ? score(k, 1, &name) : 0;

		for (int j = 0; j < 4 && v > 0; j++)
			if (v > s[j]) {
				struct pkg *t = best[j];
				int u = s[j];

				best[j] = k;
				s[j] = v;
				k = t;
				v = u;
			}
	}
	for (int j = 0; j < 4 && best[j]; j++)
		snprintf(b + strlen(b), sizeof(b) - strlen(b), "%s%s", j ? ", " : "; similar names: ", best[j]->attr);
	die("there is no package called %s%s. Look for one with: vpkg search WORD", name, b);
}
static int cmd_install(int argc, char **argv)
{
	struct pkg **k = calloc(argc, sizeof(*k));
	struct path *p;
	char b[1024];

	if (!argc)
		die("install what?");
	prepare();
	load_index();
	for (int i = 0; i < argc; i++) {
		k[i] = find(argv[i]);
		if (!k[i])
			unknown(argv[i]);
	}
	for (int i = 0; i < argc; i++) {
		p = install(k[i], true);
		profile();
		programs(p, b, sizeof(b));
		if (*b)
			printf(AMBER "%s" OFF " is installed. Programs: %s\n", k[i]->attr, b);
		else
			printf(AMBER "%s" OFF " is installed in " STORE "/%s\n", k[i]->attr, p->name);
	}
	return 0;
}
/* what installing it would mean: bytes to load, bytes on disk, parts */
static int cmd_size(int argc, char **argv)
{
	double disk = 0, load = 0;
	struct path *p, **l;
	int n = 0, todo = 0;
	struct pkg *k;

	if (!geteuid())
		mkdirs(DB "/info");		/* the descriptions are good for installing it, too */
	load_index();
	k = argc ? find(argv[0]) : NULL;
	if (!k)
		die("there is no package called %s", argc ? argv[0] : "that");
	p = choose(k);
	if (!p)
		die("%s is not available for x86_64", k->attr);
	l = calloc(MOST_PATHS, sizeof(*l));
	collect(p, l, &n);
	for (int i = 0; i < n; i++)
		if (!l[i]->here) {
			disk += on_disk(l[i]);
			load += l[i]->file;
			todo++;
		}
	printf("%.0f %.0f %d\n", load, disk, todo);
	return 0;
}
/* What is installed: name, version, programs, bytes on the disk, bytes that nothing else needs, entries of the menu.  And in the last line, all together. */
static int cmd_installed(void)
{
	char b[4096];
	int n, m;
	double size, own, all = 0;
	struct dirent *e;
	struct root *r = roots(&n);
	struct path **l = calloc(MOST_PATHS, sizeof(*l));
	DIR *d;

	for (int pass = 0; pass < 2; pass++)		/* first count for how many each part is */
		for (int i = 0; i < n; i++) {
			struct path *p = path_of(r[i].hash);

			everything = r[i].all;
			for (bool more = true; more;) {
				more = false;
				for (m = 0, collect(p, l, &m); m--;)
					if (!l[m]->state && !l[m]->started) {
						more |= from_db(l[m]);
						l[m]->started = true;
					}
			}
			if (!p->here)
				continue;
			size = own = 0;
			for (m = 0, collect(p, l, &m); m--;) {
				if (!l[m]->here)
					continue;
				if (!pass) {
					all += l[m]->users++ ? 0 : on_disk(l[m]);
					continue;
				}
				size += on_disk(l[m]);
				own += l[m]->users == 1 ? on_disk(l[m]) : 0;
			}
			if (!pass)
				continue;
			programs(p, b, sizeof(b));
			printf("%s\t%s\t%s\t%.0f\t%.0f\t", r[i].name, p->name + HASH + 1, b, size, own);
			snprintf(b, sizeof(b), STORE "/%s/share/applications", p->name);
			d = opendir(b);
			while (d && (e = readdir(d)))
				if (e->d_name[0] != '.')
					printf("%s ", e->d_name);
			if (d)
				closedir(d);
			printf("\n");
		}
	printf("\t\t\t%.0f\n", all);
	return 0;
}
static int cmd_run(int argc, char **argv)
{
	struct pkg *k;
	struct path *p;
	char b[1024];

	if (!argc)
		die("run what?");
	prepare();
	load_index();
	k = find(argv[0]);
	if (!k)
		unknown(argv[0]);
	p = install(k, false);
	snprintf(b, sizeof(b), STORE "/%s/bin/%s", p->name, *k->prog ? k->prog : k->attr);
	hold(p);
	execv(b, argv);
	die("%s: %s", b, strerror(errno));
	return 1;
}
static void sweep(void)				/* what nobody needs any more */
{
	int n, m, gone = 0;
	struct root *r = roots(&n);
	double had = room();
	struct path **l = calloc(MOST_PATHS, sizeof(*l));
	struct dirent *e;
	char b[512];
	DIR *d;

	r = held(r, &n);
	for (int i = 0; i < n; i++) {
		everything = r[i].all;
		do {		/* what is learnt here is on the disk, unless a description was damaged: then it comes once more */
			struct path *p = path_of(r[i].hash);

			for (m = 0, gone = 0, collect(p, l, &m); m--;) {
				gone += !l[m]->state;
				ask(l[m]);
				l[m]->keep = true;
			}
			if (wanted && !by_page())
				by_curl();
		} while (gone);
	}
	for (struct path *p = paths; p; p = p->next)
		if (p->keep && p->state != 2)
			die("nothing was removed: it is not known what %s needs", p->hash);
	d = opendir(STORE);
	while (d && (e = readdir(d))) {
		if (!strcmp(e->d_name, ".") || !strcmp(e->d_name, ".."))
			continue;
		if (plain(e->d_name) && path_of(e->d_name)->keep)
			continue;
		remove_part(e->d_name);
		gone++;
	}
	if (d)
		closedir(d);
	d = opendir(DB "/info");
	while (d && (e = readdir(d)))
		if (e->d_name[0] != '.' && (strlen(e->d_name) != HASH || !path_of(e->d_name)->keep)) {
			snprintf(b, sizeof(b), DB "/info/%s", e->d_name);
			unlink(b);
		}
	if (d)
		closedir(d);
	if (gone) {
		sure();			/* and then it is known how much room that made */
		had = room() - had;
		printf("%d part%s removed, %s freed\n", gone, gone == 1 ? "" : "s", mb(had > 0 ? had : 0));
	}
}
static int cmd_remove(int argc, char **argv)
{
	char b[512];

	prepare();
	for (int i = 0; i < argc; i++) {
		snprintf(b, sizeof(b), DB "/roots/%s", argv[i]);
		if (strchr(argv[i], '/') || unlink(b))
			die("%s is not installed", argv[i]);
	}
	profile();
	sweep();
	return 0;
}
static int cmd_list(void)
{
	int n;
	struct root *r = roots(&n);

	if (!n)
		printf("Nothing is installed yet. Look for something with: vpkg search WORD\n");
	for (int i = 0; i < n; i++) {
		struct path *p = path_of(r[i].hash);

		if (from_db(p) && p->here)
			printf(AMBER "%-24s" OFF " %s\n", r[i].name, p->name + HASH + 1);
	}
	return 0;
}
static int score(struct pkg *k, int argc, char **argv)
{
	int s = 0;

	for (int i = 0; i < argc; i++) {
		char *in = strcasestr(k->attr, argv[i]);

		if (!strcasecmp(k->attr, argv[i])) s += 100;
		else if (!strcasecmp(k->prog, argv[i])) s += 60;
		else if (in == k->attr) s += 30;
		else if (in) s += 15;
		else {
			char *d = strcasestr(k->desc, argv[i]);

			if (!d)
				return 0;
			/* whole words are better */
			s += (d == k->desc || !isalnum((unsigned char)d[-1])) && !isalnum((unsigned char)d[strlen(argv[i])]) ? 8 : 2;
		}
	}
	/* short names tend to be the real thing, not a plugin of it */
	return s * 100 - (int)strlen(k->attr);
}
static int argc_g;
static char **argv_g;
static int by_score(const void *a, const void *b)
{
	return score(*(struct pkg *const *)b, argc_g, argv_g) - score(*(struct pkg *const *)a, argc_g, argv_g);
}
static int cmd_search(int argc, char **argv)
{
	struct winsize w = { .ws_col = 100, .ws_row = 40 };
	struct pkg **l;
	size_t n = 0, max;
	bool tty = isatty(1);

	if (!argc)
		die("search for what?");
	load_index();
	l = grow(NULL, n_pkgs * sizeof(*l));
	for (size_t i = 0; i < n_pkgs; i++)
		if (score(&pkgs[i], argc, argv))
			l[n++] = &pkgs[i];
	argc_g = argc;
	argv_g = argv;
	qsort(l, n, sizeof(*l), by_score);
	if (tty)
		ioctl(1, TIOCGWINSZ, &w);
	if (!w.ws_col)
		w.ws_col = 80;
	max = tty ? (w.ws_row > 14 ? w.ws_row - 5 : 10) : n;
	for (size_t i = 0; i < n && i < max; i++) {
		int room = w.ws_col - 42;

		if (tty)
			printf(AMBER "%-24s" OFF " " DIM "%-14.14s" OFF " %.*s\n", l[i]->attr, l[i]->version, room > 10 ? room : 10, l[i]->desc);
		else
			printf("%s\t%s\t%s\n", l[i]->attr, l[i]->version, l[i]->desc);
	}
	if (!n)
		printf("Nothing found among %zu packages.\n", n_pkgs);
	else if (n > max)
		printf(DIM "%zu more; add a word to narrow it down" OFF "\n", n - max);
	return !n;
}
static int cmd_info(int argc, char **argv)
{
	struct pkg *k;

	load_index();
	for (int i = 0; i < argc; i++) {
		char b[512];

		k = find(argv[i]);
		if (!k)
			die("there is no package called %s", argv[i]);
		snprintf(b, sizeof(b), DB "/roots/%s", k->attr);
		printf(AMBER "%s" OFF " %s\n%s\n", k->attr, k->version, k->desc);
		if (*k->prog)
			printf("Program: %s\n", k->prog);
		printf("%s\n", access(b, F_OK) ? "Not installed" : "Installed");
	}
	return 0;
}

int main(int argc, char **argv)
{
	const char *c = argc > 1 ? argv[1] : "";

	if (getenv("VPKG_CACHE"))
		cache = getenv("VPKG_CACHE");
	umask(022);
	argc -= 2;
	argv += 2;
	if (argc > 0 && !strcmp(argv[0], "--all")) {
		everything = true;
		argc--;
		argv++;
	}
	if (!strcmp(c, "install") || !strcmp(c, "add") || !strcmp(c, "i")) return cmd_install(argc, argv);
	if (!strcmp(c, "remove") || !strcmp(c, "del") || !strcmp(c, "rm")) return cmd_remove(argc, argv);
	if (!strcmp(c, "search") || !strcmp(c, "s")) return cmd_search(argc, argv);
	if (!strcmp(c, "run")) return cmd_run(argc, argv);
	if (!strcmp(c, "list") || !strcmp(c, "ls")) return cmd_list();
	if (!strcmp(c, "info")) return cmd_info(argc, argv);
	if (!strcmp(c, "size")) return cmd_size(argc, argv);
	if (!strcmp(c, "installed")) return cmd_installed();
	if (!strcmp(c, "clean")) { prepare(); sweep(); return 0; }
	printf(AMBER "vpkg" OFF " installs programs from the binary cache of Nixpkgs.\n\n"
	       "  vpkg search WORD...   look for software\n"
	       "  vpkg install NAME...  install it, without parts that are of no use here; --all NAME... with them\n"
	       "  vpkg run NAME [ARG]   use it once\n"
	       "  vpkg remove NAME...   uninstall it\n"
	       "  vpkg list, info NAME  what is installed, and what it is\n"
	       "  vpkg clean            remove what `run` and interrupted installations left\n");
	return *c ? 2 : 0;
}
