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
#include <lzma.h>
#include <openssl/evp.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/stat.h>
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
	va_list a;

	fprintf(stderr, "\r\033[K" RED "vpkg: ");
	va_start(a, f);
	vfprintf(stderr, f, a);
	va_end(a);
	fprintf(stderr, OFF "\n");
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
static struct xfer *start(const char *url, void *tag)
{
	struct xfer *x = calloc(1, sizeof(*x));

	if (!multi) {
		curl_global_init(CURL_GLOBAL_DEFAULT);
		multi = curl_multi_init();
		curl_multi_setopt(multi, CURLMOPT_MAX_TOTAL_CONNECTIONS, 48L);
	}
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

	for (;;) {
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
}
static void drop(struct xfer *x)
{
	curl_easy_cleanup(x->c);
	free(x->b);
	free(x);
}

/* ------------------------------------------------------ store descriptions */

struct path {
	char hash[HASH + 1], *name, *url, *comp, *narhash, **ref;
	double file, nar;
	int refs, state;		/* 1 asked for, 2 known, 3 does not exist */
	bool here;
	struct path *next;
};
static struct path *paths;

static struct path *path_of(const char *hash)
{
	struct path *p;

	for (p = paths; p; p = p->next)
		if (!memcmp(p->hash, hash, HASH))
			return p;
	p = calloc(1, sizeof(*p));
	memcpy(p->hash, hash, HASH);
	p->next = paths;
	return paths = p;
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
static bool plain(const char *name)		/* nothing that leaves the store */
{
	return strlen(name) > HASH + 1 && name[HASH] == '-' && !strchr(name, '/') && name[0] != '.' && strspn(name, "0123456789abcdfghijklmnpqrsvwxyz") >= HASH;
}
/* Take in a description and check who signed it. */
static void parse(struct path *p, char *t, bool check)
{
	char *l, *next, *v, *sig = NULL, *text, *r;
	size_t kn = strlen(key_name), n = 0, cap;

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
		else if (!strcmp(l, "Sig") && !strncmp(v, key_name, kn) && v[kn] == ':') sig = v + kn + 1;
		else if (!strcmp(l, "References"))
			for (r = strtok(v, " "); r; r = strtok(NULL, " ")) {
				if (!plain(r))
					die("bad reference in the description of %s", p->hash);
				p->ref = grow(p->ref, (p->refs + 1) * sizeof(char *));
				p->ref[p->refs++] = strdup(r);
			}
	}
	if (!p->name || !plain(p->name) || memcmp(p->name, p->hash, HASH) || !p->url || !p->narhash)
		die("the description of %s makes no sense", p->hash);
	p->state = 2;
	if (!check)
		return;
	for (cap = 512, n = 0; n < (size_t)p->refs; n++)
		cap += strlen(p->ref[n]) + 16;
	text = grow(NULL, cap + strlen(p->name));
	n = sprintf(text, "1;" STORE "/%s;%s;%.0f;", p->name, p->narhash, p->nar);
	for (int i = 0; i < p->refs; i++)
		n += sprintf(text + n, "%s" STORE "/%s", i ? "," : "", p->ref[i]);
	if (!sig || !verify(sig, text, n))
		die("%s is not signed by %s", p->name, key_name);
	free(text);
}
static bool present(struct path *p)
{
	char b[512];

	snprintf(b, sizeof(b), STORE "/%s", p->name);
	return !access(b, F_OK);
}
static bool from_db(struct path *p)
{
	char b[512], *t;

	snprintf(b, sizeof(b), DB "/info/%s", p->hash);
	t = slurp(b, NULL);
	if (!t)
		return false;
	parse(p, t, false);
	free(t);
	p->here = present(p);
	if (!p->here) {
		char h[HASH + 1];
		struct path *next = p->next;

		memcpy(h, p->hash, sizeof(h));
		memset(p, 0, sizeof(*p));
		memcpy(p->hash, h, sizeof(h));
		p->next = next;
	}
	return p->here;
}
static void ask(struct path *p)
{
	char u[256];

	if (p->state || from_db(p))
		return;
	snprintf(u, sizeof(u), "%s/%s.narinfo", cache, p->hash);
	p->state = 1;
	start(u, p);
}
/* Learn about everything reachable from the paths already asked for. */
static void settle(void)
{
	struct xfer *x;
	struct path *p;
	CURLcode res;
	bool more;
	int n = 0;

	do {
		while ((x = ended(&res, true))) {
			long code = 0;

			p = x->tag;
			curl_easy_getinfo(x->c, CURLINFO_RESPONSE_CODE, &code);
			if (res == CURLE_OK && x->n) {
				char f[512];
				FILE *o;

				snprintf(f, sizeof(f), DB "/info/%s", p->hash);
				o = fopen(f, "w");
				if (o) {
					fwrite(x->b, 1, x->n, o);
					fclose(o);
				}
				parse(p, x->b, true);
				p->here = present(p);
				for (int i = 0; i < p->refs; i++)
					ask(path_of(p->ref[i]));
				if (isatty(2) && !(++n % 5))
					fprintf(stderr, "\r\033[K" DIM "  %d descriptions" OFF, n);
			} else if (code == 404 || code == 403) {
				p->state = 3;
			} else if (x->tries) {
				die("%s: %s", x->url, res ? curl_easy_strerror(res) : "empty answer");
			} else {
				start(x->url, p)->tries = 1;
			}
			drop(x);
		}
		more = false;
		for (p = paths; p; p = p->next)
			if (p->state == 2)
				for (int i = 0; i < p->refs; i++) {
					struct path *q = path_of(p->ref[i]);

					if (!q->state) {
						ask(q);
						more = true;
					}
				}
	} while (more);
}
static void collect(struct path *p, struct path **list, int *n)
{
	for (int i = 0; i < *n; i++)
		if (list[i] == p)
			return;
	list[(*n)++] = p;
	for (int i = 0; i < p->refs; i++)
		collect(path_of(p->ref[i]), list, n);
}
static int count_paths(void)
{
	struct path *p;
	int n = 0;

	for (p = paths; p; p = p->next)
		n++;
	return n;
}
/* 1: for this processor, -1: for another one, 0: cannot tell */
static int fits(struct path *root)
{
	struct path **l = calloc(count_paths() + 1, sizeof(*l));
	int n = 0, r = 0;

	collect(root, l, &n);
	for (int i = 0; i < n && !r; i++)
		r = strstr(x86_libc, l[i]->hash) ? 1 : strstr(other_libc, l[i]->hash) ? -1 : 0;
	free(l);
	return r;
}

/* -------------------------------------------------------------- unpacking */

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

struct in {
	CURL *c;
	int host;		/* /dev/unpack, when the page does it all, or -1 */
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
	if (page) {
		fprintf(stderr, "@ %.0f %.0f\n", all_got, all_file);
		return;
	}
	ioctl(2, TIOCGWINSZ, &w);
	len = w.ws_col > 100 ? 30 : 16;
	on = all_file ? all_got / all_file * len : len;
	fprintf(stderr, "\r\033[K  " AMBER);
	for (int i = 0; i < len; i++)
		fputs(i < on ? "━" : i == on ? DIM "─" : "─", stderr);
	fprintf(stderr, OFF " %s / %s  " DIM "%.*s" OFF, mb(all_got), mb(all_file), w.ws_col > len + 34 ? w.ws_col - len - 34 : 0, all_what ? all_what : "");
}
static size_t feed(char *p, size_t s, size_t n, void *arg)
{
	struct in *in = arg;

	if (in->in_n - in->in_o > (4 << 20)) {
		in->paused = true;
		return CURL_WRITEFUNC_PAUSE;
	}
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
	return n;
}
static void transfers(void)			/* what has come in the meantime, for all of them */
{
	int running, left;
	struct in *whose;
	CURLMsg *m;

	curl_multi_perform(multi, &running);
	while ((m = curl_multi_info_read(multi, &left)))
		if (m->msg == CURLMSG_DONE) {
			curl_easy_getinfo(m->easy_handle, CURLINFO_PRIVATE, &whose);
			whose->eof = true;
			whose->res = m->data.result;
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
			die(n ? "%s could not be loaded to its end, or is damaged" : "%s ends too early", in->what);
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
			die("%s: %s", in->what, curl_easy_strerror(in->res));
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
static void node(struct in *in, char *path, size_t at)
{
	char t[4096];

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
			die("%s: %s", path, strerror(errno));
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
					die("%s: %s", path, strerror(errno));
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
			die("%s: %s", path, strerror(errno));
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
			node(in, path, at + 1 + n);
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
	in->host = in->kernel = -1;
	snprintf(url, sizeof(url), "%s/%s", cache, p->url);
	if (!strcmp(p->comp, "xz") && !not_by_page) {
		in->host = open("/dev/unpack", O_RDWR | O_CLOEXEC);
		if (in->host >= 0 && !ioctl(in->host, UNPACK_LOAD, url))
			return in;
		if (in->host >= 0)
			close(in->host);
		in->host = -1;
		not_by_page = true;
	}
	by_ourselves(in, url);
	return in;
}
static void by_ourselves(struct in *in, const char *url)
{
	in->c = curl_easy_init();
	curl_easy_setopt(in->c, CURLOPT_URL, url);
	curl_easy_setopt(in->c, CURLOPT_PRIVATE, in);
	curl_easy_setopt(in->c, CURLOPT_WRITEFUNCTION, feed);
	curl_easy_setopt(in->c, CURLOPT_WRITEDATA, in);
	curl_easy_setopt(in->c, CURLOPT_FAILONERROR, 1L);
	curl_easy_setopt(in->c, CURLOPT_FOLLOWLOCATION, 1L);
	curl_easy_setopt(in->c, CURLOPT_USERAGENT, "vpkg");
	curl_easy_setopt(in->c, CURLOPT_BUFFERSIZE, 262144L);
	curl_multi_add_handle(multi, in->c);
}
static void finish(struct in *in)
{
	if (in->host >= 0)
		close(in->host);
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
	int f = open("/dev/unpack", O_RDWR | O_CLOEXEC);
	char url[512];
	bool ok;

	snprintf(url, sizeof(url), "%s/%s", cache, p->url);
	ok = f >= 0 && !ioctl(f, UNPACK_LOAD, url);
	if (f >= 0)
		close(f);
	return ok;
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
struct root { char name[128], hash[HASH + 1]; };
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
		r[(*n)++].hash[HASH] = 0;
		free(t);
	}
	if (d)
		closedir(d);
	return r;
}
static void profile(void)			/* links to everything installed */
{
	static const char *const what[] = { "bin", "sbin", "share/applications", "share/bash-completion/completions", "share/fonts", "share/man", "share/terminfo" };
	char a[1024], b[1024];
	int n;
	struct root *r = roots(&n);

	remove_tree(PROFILE);
	mkdirs(PROFILE "/bin");
	for (int i = 0; i < n; i++) {
		struct path *p = path_of(r[i].hash);

		if (!p->state && !from_db(p))
			continue;
		for (unsigned k = 0; k < sizeof(what) / sizeof(*what); k++) {
			snprintf(a, sizeof(a), STORE "/%s/%s", p->name, what[k]);
			snprintf(b, sizeof(b), PROFILE "/%s", k == 1 ? "bin" : what[k]);
			link_dir(a, b);
		}
	}
	free(r);
}

/* -------------------------------------------------------------- commands */

static void prepare(void)
{
	if (geteuid())
		die("only root can change what is installed");
	mkdirs(STORE);
	mkdirs(DB "/info");
	mkdirs(DB "/roots");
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
	char u[256];

	for (int i = 0; i < n; i++)
		if (ok[i]) {
			snprintf(u, sizeof(u), "%s/%s.ls", cache, l[i]->hash);
			start(u, l[i]);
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
	struct path **l = calloc(count_paths() + 1, sizeof(*l));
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
	static const char *const less[] = { "minimal", "headless", "light", "lite", "nox", "no-x", "cli", "small" };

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
	more = left > 2 && has_lesser(k);
	for (int i = 0; i < n; i++) {
		struct path **c;
		int m = 0;

		if (!ok[i])
			continue;
		c = calloc(count_paths() + 1, sizeof(*c));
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
	struct statvfs v;
	int n = 0, todo = 0;
	char b[512], *h;
	FILE *f;

again:
	if (isatty(2))
		fprintf(stderr, DIM "  looking up %s" OFF, k->attr);
	p = choose(k);
	fprintf(stderr, "\r\033[K");
	if (!p)
		die("%s is not available for x86_64", k->attr);
	l = calloc(count_paths() + 1, sizeof(*l));
	n = todo = 0;
	disk = load = 0;
	collect(p, l, &n);
	for (int i = 0; i < n; i++) {
		if (l[i]->state != 2)
			die("%s needs %s, which the cache does not have", k->attr, l[i]->hash);
		if (!l[i]->here) {
			disk += l[i]->nar;
			load += l[i]->file;
			todo++;
		}
	}
	if (todo) {
		fprintf(stderr, AMBER "%s" OFF " %s: %d part%s, %s to load, %s on disk\n", k->attr, k->version, todo, todo == 1 ? "" : "s", mb(load), mb(disk));
		if (!statvfs(STORE, &v) && disk > (double)v.f_bavail * v.f_bsize)
			die("that does not fit on the disk (%s free)", mb((double)v.f_bavail * v.f_bsize));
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
	}
	free(l);
	if (root) {
		snprintf(b, sizeof(b), DB "/roots/%s", k->attr);
		f = fopen(b, "w");
		if (!f)
			die("%s: %s", b, strerror(errno));
		fprintf(f, "%s\n%s\n", p->hash, k->version);
		fclose(f);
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
			die("there is no package called %s; try: vpkg search %s", argv[i], argv[i]);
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

	load_index();
	k = argc ? find(argv[0]) : NULL;
	if (!k)
		die("there is no package called %s", argc ? argv[0] : "that");
	p = choose(k);
	if (!p)
		die("%s is not available for x86_64", k->attr);
	l = calloc(count_paths() + 1, sizeof(*l));
	collect(p, l, &n);
	for (int i = 0; i < n; i++)
		if (!l[i]->here) {
			disk += l[i]->nar;
			load += l[i]->file;
			todo++;
		}
	printf("%.0f %.0f %d\n", load, disk, todo);
	return 0;
}
/* what is installed: name, version, programs */
static int cmd_installed(void)
{
	char b[4096];
	int n;
	struct root *r = roots(&n);

	for (int i = 0; i < n; i++) {
		struct path *p = path_of(r[i].hash);

		if (!from_db(p))
			continue;
		programs(p, b, sizeof(b));
		printf("%s\t%s\t%s\n", r[i].name, p->name + HASH + 1, b);
	}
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
		die("there is no package called %s", argv[0]);
	p = install(k, false);
	snprintf(b, sizeof(b), STORE "/%s/bin/%s", p->name, *k->prog ? k->prog : k->attr);
	execv(b, argv);
	die("%s: %s", b, strerror(errno));
	return 1;
}
static void sweep(void)				/* what nobody needs any more */
{
	int n, m = 0, gone = 0;
	struct root *r = roots(&n);
	struct path **l;
	struct dirent *e;
	double size = 0;
	char b[512];
	DIR *d;

	for (int i = 0; i < n; i++) {
		struct path *p = path_of(r[i].hash);

		if (!p->state)
			from_db(p);
	}
	for (bool more = true; more;) {
		more = false;
		for (struct path *p = paths; p; p = p->next)
			for (int i = 0; i < p->refs; i++) {
				struct path *q = path_of(p->ref[i]);

				if (!q->state && from_db(q))
					more = true;
			}
	}
	l = calloc(count_paths() + 1, sizeof(*l));
	for (int i = 0; i < n; i++)
		collect(path_of(r[i].hash), l, &m);
	d = opendir(STORE);
	while (d && (e = readdir(d))) {
		bool keep = false;

		if (!strcmp(e->d_name, ".") || !strcmp(e->d_name, ".."))
			continue;
		for (int i = 0; i < m && !keep; i++)
			keep = !strncmp(l[i]->hash, e->d_name, HASH);
		if (keep)
			continue;
		if (plain(e->d_name)) {
			struct path *p = path_of(e->d_name);

			if (p->state || from_db(p))
				size += p->nar;
			snprintf(b, sizeof(b), DB "/info/%.32s", e->d_name);
			unlink(b);
		}
		snprintf(b, sizeof(b), STORE "/%s", e->d_name);
		remove_tree(b);
		gone++;
	}
	if (d)
		closedir(d);
	if (gone)
		printf("%d part%s removed, %s freed\n", gone, gone == 1 ? "" : "s", mb(size));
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

		if (from_db(p))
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
	       "  vpkg install NAME...  install it\n"
	       "  vpkg run NAME [ARG]   use it once\n"
	       "  vpkg remove NAME...   uninstall it\n"
	       "  vpkg list, info NAME, clean\n");
	return *c ? 2 : 0;
}
