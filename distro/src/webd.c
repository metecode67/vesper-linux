/*
 * webd: gets what the browser in the page (web/browser.js) shows.
 *
 * filesd starts it and hands it the requests "web": ID \0 web \0 METHOD \0 URL \0 HEADERS \0 HOW \0 DIR \0 KIND \0 BODY.
 * HEADERS are lines; KIND says whether BODY is the body (b) or the name of a file with it (f).  HOW is some letters:
 *   1  the site's cookies go along and are kept       m  a redirect is an answer, and not followed
 *   s  only cookies that the page's own site has too: "s PAGE" at the end
 *   p  the same for a form that a page sends to another site ("p PAGE"), but all that come back are kept
 *   o  not to this machine or a private network, whatever the name says        a  store it in DIR in any case
 * It answers by itself, as filesd would: first a part "STATUS URL\nHEADERS\n\n", then the body.  "vesper-inside: 1" is added
 * if the server is in this machine or in a private network.  What a page cannot show is stored in DIR, if there is one: then
 * the answer has a line "vesper-file: PATH", and progress is reported.  Vesper's own lines
 * come before those of the site, whose names are only letters, digits, - and _.  Sound and video for DIR end after "vesper-media: 1".
 * "websock" URL HEADERS HOW opens a WebSocket.  Each part after the first is a piece of a message: t or b (text, bytes), in
 * capitals if more of it follows, or c with the code and reason of the end, and then the data; "websend" ID KIND DATA sends the same.
 * The other words are "webstop" ID; "cookies" URL, which gives those that scripts may see; "cookie" LINE URL, which sets one.
 */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <ctype.h>
#include <curl/curl.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#define PART 60000
#define JAR "/root/.config/vesper/cookies.txt"
enum { REQ = 3, HOST = 4 };

struct msg { struct msg *next; char kind; size_t n; char *at, b[]; };	/* what a page said to a WebSocket and has not left yet */
struct job {
	struct job *next;
	CURL *c;
	struct curl_slist *send;
	char id[24], *body, *heads, dir[512], path[1024], page[2048];
	size_t n_heads, waits;
	FILE *up;
	int file, cookies;
	struct msg *first, **last;
	const char *why;		/* what we have against it */
	bool begun, outside, whole, media, socket, keep;
	long long done;
	struct timespec said;
};
static struct job *jobs;
static CURLM *multi;
static CURLSH *share;
static bool unsaved;			/* the jar has a cookie that its file does not have */

static CURL *handle_for(const char *url)
{
	CURL *c = curl_easy_init();

	curl_easy_setopt(c, CURLOPT_URL, url);
	curl_easy_setopt(c, CURLOPT_SHARE, share);
	curl_easy_setopt(c, CURLOPT_NOSIGNAL, 1L);
	return c;
}
static void put(const char *id, char kind, const void *b, size_t n)
{
	static char out[PART + 64];
	size_t h = sprintf(out, "%c%s", kind, id) + 1;

	memcpy(out + h, b, n);
	while (write(HOST, out, h + n) < 0 && (errno == EAGAIN || errno == EINTR))
		poll(&(struct pollfd){ .fd = HOST, .events = POLLOUT }, 1, 50);
}
static void say(const char *id, char kind, const char *f, ...)
{
	char s[2048];
	va_list a;

	va_start(a, f);
	vsnprintf(s, sizeof(s), f, a);
	va_end(a);
	put(id, kind, s, strlen(s));
}
static const char *header(CURL *c, const char *name)
{
	struct curl_header *h;

	return curl_easy_header(c, name, 0, CURLH_HEADER, -1, &h) == CURLHE_OK ? h->value : "";
}

/* ---- cookies: a line of the jar is domain, subdomains, path, secure, expires, name, value */
static bool host_of(const char *url, char *host, size_t n)
{
	CURLU *q = curl_url();
	char *u;

	*host = 0;
	curl_url_set(q, CURLUPART_URL, url, CURLU_NON_SUPPORT_SCHEME);
	if (!curl_url_get(q, CURLUPART_HOST, &u, 0)) {
		snprintf(host, n, "%s", u);
		curl_free(u);
	}
	curl_url_cleanup(q);
	return *host;
}
static bool covers(const char *domain, size_t n, const char *host)	/* is it the host, or something above it? */
{
	size_t h = strlen(host);

	if (n && *domain == '.')
		domain++, n--;
	return n && h >= n && !strncasecmp(host + h - n, domain, n) && (h == n || (host[h - n - 1] == '.' && memchr(domain, '.', n)));
}
/* co.uk, github.io: a cookie for all below it would reach other people's sites.  libcurl brings libpsl along, which has the list. */
static bool shared_by_all(const char *domain)
{
	static const void *(*list)(void);
	static int (*is)(const void *, const char *);

	if (!is) {
		*(void **)&list = dlsym(RTLD_DEFAULT, "psl_builtin");
		*(void **)&is = dlsym(RTLD_DEFAULT, "psl_is_public_suffix");
	}
	return !strchr(domain, '.') || (is && list && list() && is(list(), domain));
}
/* Those that go to URL.  scripts: without the hidden ones.  page: only those that are for its host as well, because both share a domain. */
static size_t cookies_for(const char *url, const char *page, bool scripts, char *s, size_t size)
{
	CURL *c = handle_for(url);
	struct curl_slist *l = NULL, *p;
	char host[256], mine[256] = "", path[1024] = "/", *u;
	bool tls = !strncmp(url, "https", 5) || !strncmp(url, "wss", 3);
	CURLU *q = curl_url();
	size_t n = 0;

	*s = 0;
	host_of(url, host, sizeof(host));
	if (page)
		host_of(page, mine, sizeof(mine));
	curl_url_set(q, CURLUPART_URL, url, CURLU_NON_SUPPORT_SCHEME);
	if (!curl_url_get(q, CURLUPART_PATH, &u, 0))
		snprintf(path, sizeof(path), "%s", u), curl_free(u);
	curl_url_cleanup(q);
	curl_easy_setopt(c, CURLOPT_COOKIEFILE, "");
	curl_easy_getinfo(c, CURLINFO_COOKIELIST, &l);
	for (p = l; p; p = p->next) {
		char *f[7], *t = p->data;
		int i;

		if (!strncmp(t, "#HttpOnly_", 10)) {
			if (scripts)
				continue;
			t += 10;
		}
		for (i = 0; i < 7 && t; i++)
			f[i] = strsep(&t, "\t");
		if (i < 7 || (!strcmp(f[3], "TRUE") && !tls))
			continue;
		i = strlen(f[2]);
		if (strncmp(path, f[2], i) || (i && f[2][i - 1] != '/' && path[i] && path[i] != '/'))
			continue;
		if (strcasecmp(host, f[0] + (*f[0] == '.')) && (strcmp(f[1], "TRUE") || !covers(f[0], strlen(f[0]), host)))
			continue;
		if (page && (strcmp(f[1], "TRUE") || !covers(f[0], strlen(f[0]), mine)))
			continue;
		n += snprintf(s + n, size - n, "%s%s=%s", n ? "; " : "", f[5], f[6]);
		if (n >= size)
			n = size - 1;
	}
	curl_slist_free_all(l);
	curl_easy_cleanup(c);
	return n;
}
/* A Set-Cookie line for the site of url.  With page, it came from another host of its site: only what is for both counts. */
static void keep_cookie(const char *line, const char *url, const char *page)
{
	char host[256], mine[256] = "", domain[256] = "", out[8300] = "Set-Cookie: ", copy[8192], *l = copy, *piece;
	const char *c;
	size_t n = strlen(out);
	bool first = true;
	CURL *k;

	if (!host_of(url, host, sizeof(host)) || (page && !host_of(page, mine, sizeof(mine))) || strlen(line) >= sizeof(copy) - 300)
		return;
	for (c = line; *c; c++)
		if ((unsigned char)*c < 32 || *c == 127)
			return;
	strcpy(copy, line);
	while ((piece = strsep(&l, ";"))) {	/* the domain is looked at here, and libcurl gets no other */
		piece += strspn(piece, " ");
		if (!*piece && !first)		/* ";;;" would grow on its way into out[] */
			continue;
		if (!first && !strncasecmp(piece, "domain", 6) && strchr("= ", piece[6])) {
			piece += 6 + strspn(piece + 6, " ");
			if (*piece != '=')
				continue;
			piece += 1 + strspn(piece + 1, " .");
			snprintf(domain, sizeof(domain), "%.*s", (int)strcspn(piece, " "), piece);
			continue;
		}
		n += snprintf(out + n, sizeof(out) - n, "%s%s", first ? "" : "; ", piece);
		first = false;
		if (n >= sizeof(out) - 300)
			return;
	}
	if (!strcasecmp(domain, host))
		*domain = 0;
	if (*domain ? shared_by_all(domain) || !covers(domain, strlen(domain), host) || (page && !covers(domain, strlen(domain), mine)) : page != NULL)
		return;
	snprintf(out + n, sizeof(out) - n, "; domain=%s", *domain ? domain : host);
	k = handle_for(url);
	curl_easy_setopt(k, CURLOPT_COOKIEFILE, "");
	curl_easy_setopt(k, CURLOPT_COOKIELIST, out);
	curl_easy_cleanup(k);
	unsaved = true;
}

/* ---- where it goes: a page from elsewhere gets nothing from this machine or from the network it is in, by no name */
static bool private4(uint32_t a)
{
	uint8_t x = a >> 24, y = a >> 16;

	return !x || x == 10 || x == 127 || (x == 172 && y >> 4 == 1) || (x == 192 && y == 168) || (x == 169 && y == 254) || (x == 100 && y >> 6 == 1);
}
static bool private(const char *ip)
{
	struct in6_addr a;
	struct in_addr b;

	if (inet_pton(AF_INET, ip, &b) == 1)
		return private4(ntohl(b.s_addr));
	if (inet_pton(AF_INET6, ip, &a) != 1)
		return true;
	if (IN6_IS_ADDR_V4MAPPED(&a) || IN6_IS_ADDR_V4COMPAT(&a))	/* also :: and ::1 */
		return private4((uint32_t)a.s6_addr[12] << 24 | a.s6_addr[13] << 16 | a.s6_addr[14] << 8 | a.s6_addr[15]);
	if (!memcmp(&a, "\0\x64\xff\x9b\0\0\0\0\0\0\0", 12))	/* a translator to IPv4, 6to4 */
		return private4((uint32_t)a.s6_addr[12] << 24 | a.s6_addr[13] << 16 | a.s6_addr[14] << 8 | a.s6_addr[15]);
	if (a.s6_addr[0] == 0x20 && a.s6_addr[1] == 2)
		return private4((uint32_t)a.s6_addr[2] << 24 | a.s6_addr[3] << 16 | a.s6_addr[4] << 8 | a.s6_addr[5]);
	return IN6_IS_ADDR_UNSPECIFIED(&a) || IN6_IS_ADDR_LOOPBACK(&a) || IN6_IS_ADDR_LINKLOCAL(&a) || (a.s6_addr[0] & 0xfe) == 0xfc;
}
/*
 * Behind a relay a name has an address of Vesper's own (198.18.0.0/15, lookup() in web/net.js), which says nothing: names that only a private network
 * has.  Such an address itself stands for a name that somebody has looked up, perhaps the router's.  "10.0.0.1." with a point at the end is a name to
 * libcurl, but the relay gets an address.  As near() in web/browser.js
 */
static bool private_name(const char *host)
{
	static const char *const ends[] = { "localhost", "vesper", "local", "lan", "home", "home.arpa", "internal", "intranet", "private", "corp", "localdomain", "fritz.box" };
	size_t n = strlen(host), k, i;
	const char *last;
	struct in_addr a;
	char ip[64];

	if (n && host[n - 1] == '.')
		n--;
	last = memrchr(host, '.', n);
	if (!last)
		return !memchr(host, ':', n);
	if (isdigit((unsigned char)last[1])) {	/* no name ends like that */
		snprintf(ip, sizeof(ip), "%.*s", (int)n, host);
		return inet_pton(AF_INET, ip, &a) != 1 || private4(ntohl(a.s_addr)) || ntohl(a.s_addr) >> 17 == 0xc612 >> 1;
	}
	for (i = 0; i < sizeof(ends) / sizeof(*ends); i++) {
		k = strlen(ends[i]);
		if (n >= k && !strncasecmp(host + n - k, ends[i], k) && (n == k || host[n - k - 1] == '.'))
			return true;
	}
	return false;
}
static bool closed_port(int p)			/* where something else than web sites listens, mail for example: the list of the Fetch standard, which browsers have, too */
{
	static const short l[] = { 0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143,
		161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061,
		6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080 };
	size_t i;

	for (i = 0; i < sizeof(l) / sizeof(*l); i++)
		if (l[i] == p)
			return true;
	return false;
}
#define INSIDE "It leads into this machine or your own network"
static curl_socket_t on_socket(void *u, curlsocktype purpose, struct curl_sockaddr *a)
{
	struct job *j = u;
	char ip[64] = "";

	inet_ntop(a->family, a->family == AF_INET ? (void *)&((struct sockaddr_in *)&a->addr)->sin_addr : (void *)&((struct sockaddr_in6 *)&a->addr)->sin6_addr, ip, sizeof(ip));
	if (j->outside && private(ip)) {
		j->why = INSIDE;
		return CURL_SOCKET_BAD;
	}
	return socket(a->family, a->socktype | SOCK_CLOEXEC, a->protocol);
}
static int on_connected(void *u, char *ip, char *mine, int port, int my_port)	/* also when it goes on with a connection of another page */
{
	struct job *j = u;
	char host[256] = "", *url = NULL;

	curl_easy_getinfo(j->c, CURLINFO_EFFECTIVE_URL, &url);	/* also after a redirect */
	if (j->outside)
		j->why = private(ip) || !url || !host_of(url, host, sizeof(host)) || private_name(host) ? INSIDE : closed_port(port) ? "Web pages may not use this port" : NULL;
	return j->why ? CURL_PREREQFUNC_ABORT : CURL_PREREQFUNC_OK;
}

/* ---- the answer */
static void begin(struct job *j);
static bool ours_not(const char *b, size_t n)		/* a header as it should be, and none of those that only Vesper may say */
{
	size_t k = 0;

	while (k < n && (isalnum((unsigned char)b[k]) || b[k] == '-' || b[k] == '_'))
		k++;
	return k && k < n && b[k] == ':' && b[n - 1] == '\n' && !memchr(b, 0, n) && strncasecmp(b, "vesper-", 7);
}
static size_t on_header(char *b, size_t s, size_t n, void *u)
{
	struct job *j = u;

	n *= s;
	if (n > 16000 && !strncasecmp(b, "location:", 9)) {
		j->why = "It leads to an address that is too long";
		return 0;
	}
	if (*j->page && n > 13 && !strncasecmp(b, "set-cookie:", 11)) {
		char *url = NULL, *l;
		size_t k = n;

		if (j->cookies++ >= 50)			/* as libcurl does it for its own */
			return n;
		for (b += 11, k -= 11; k && *b == ' '; b++, k--)
			;
		while (k && (b[k - 1] == '\r' || b[k - 1] == '\n'))
			k--;
		curl_easy_getinfo(j->c, CURLINFO_EFFECTIVE_URL, &url);
		l = strndup(b, k);
		keep_cookie(l, url, j->keep ? NULL : j->page);
		free(l);
		return n;
	}
	if (n > 5 && !strncmp(b, "HTTP/", 5))		/* also after a redirect */
		j->n_heads = 0;
	else if (j->socket && n <= 2) {
		long status = 0;

		curl_easy_getinfo(j->c, CURLINFO_RESPONSE_CODE, &status);
		if (status == 101)			/* open: nothing else may come for a long time */
			begin(j);
	} else if (j->n_heads + n < 50000 && ours_not(b, n)) {
		j->heads = realloc(j->heads, j->n_heads + n + 1);
		memcpy(j->heads + j->n_heads, b, n);
		j->n_heads += n;
	}
	return n;
}
static bool shown(const char *t)			/* by a page, or by one of Vesper's viewers inside it */
{
	return !*t || !strncasecmp(t, "text/", 5) || !strncasecmp(t, "image/", 6) || strcasestr(t, "json") || strcasestr(t, "xml") || strcasestr(t, "javascript");
}
static void name_of(struct job *j, const char *disposition, const char *url)
{
	const char *p = strcasestr(disposition, "filename=");
	char n[256] = "", *e;
	struct stat st;
	int i;

	if (p) {
		p += 9;
		snprintf(n, sizeof(n), "%s", *p == '"' ? p + 1 : p);
		n[strcspn(n, *p == '"' ? "\"" : ";\r\n")] = 0;
	} else {
		const char *q = strstr(url, "://"), *s;
		int len;

		q = q ? q + 3 : url;
		len = strcspn(q, "?#");
		for (s = q + len; s > q && s[-1] != '/'; s--)
			;
		if (s > q) {
			char part[256];
			char *d;

			snprintf(part, sizeof(part), "%.*s", (int)(q + len - s), s);
			d = curl_easy_unescape(NULL, part, 0, NULL);
			snprintf(n, sizeof(n), "%s", d ? d : part);
			curl_free(d);
		}
	}
	for (e = n; *e; e++)
		if (*e == '/' || (unsigned char)*e < 32)
			*e = '_';
	if (!*n || *n == '.')
		strcpy(n, "download");
	e = strchr(n, '.');
	snprintf(j->path, sizeof(j->path), "%s/%s", j->dir, n);
	for (i = 2; !lstat(j->path, &st) && i < 1000; i++)
		snprintf(j->path, sizeof(j->path), "%s/%.*s (%d)%s", j->dir, e ? (int)(e - n) : (int)strlen(n), n, i, e ? e : "");
}
static void begin(struct job *j)
{
	char *url = NULL, *type = NULL, *line, *ip = NULL;
	const char *disp = header(j->c, "content-disposition");
	long status = 0;
	int n;

	j->begun = true;
	curl_easy_getinfo(j->c, CURLINFO_RESPONSE_CODE, &status);
	curl_easy_getinfo(j->c, CURLINFO_EFFECTIVE_URL, &url);
	curl_easy_getinfo(j->c, CURLINFO_CONTENT_TYPE, &type);
	curl_easy_getinfo(j->c, CURLINFO_PRIMARY_IP, &ip);
	if (*j->dir && status / 100 == 2 && !j->whole && strncasecmp(disp, "attachment", 10) && type && (!strncasecmp(type, "video/", 6) || !strncasecmp(type, "audio/", 6)))
		j->media = true;
	else if (*j->dir && status / 100 == 2 && (j->whole || !strncasecmp(disp, "attachment", 10) || !shown(type ? type : ""))) {
		name_of(j, disp, url);
		mkdir(j->dir, 0755);
		j->file = open(j->path, O_CREAT | O_EXCL | O_WRONLY | O_CLOEXEC, 0644);
	}
	n = asprintf(&line, "%ld %s\n%s%s%s%s%s%.*s\n", status, url, j->file >= 0 ? "vesper-file: " : "", j->file >= 0 ? j->path : "", j->file >= 0 ? "\n" : "",
		     j->media ? "vesper-media: 1\n" : "", ip && *ip && private(ip) ? "vesper-inside: 1\n" : "", (int)j->n_heads, j->heads ? j->heads : "");
	if (n > PART)
		n = PART;
	put(j->id, 'd', line, n);
	free(line);
}
static size_t on_body(char *b, size_t s, size_t n, void *u)
{
	struct job *j = u;
	size_t k, all = n *= s;

	if (!j->begun)
		begin(j);
	if (j->media)					/* the page asks for what it needs of it */
		return 0;
	if (j->socket) {
		const struct curl_ws_frame *f = curl_ws_meta(j->c);
		static char out[PART];

		if (!f || f->flags & (CURLWS_PING | CURLWS_PONG))
			return all;
		*out = f->flags & CURLWS_CLOSE ? 'c' : f->flags & CURLWS_TEXT ? 't' : 'b';
		do {
			k = n > PART - 1 ? PART - 1 : n;
			if (*out != 'c')
				*out = n > k || f->bytesleft || f->flags & CURLWS_CONT ? toupper(*out) : tolower(*out);
			memcpy(out + 1, b, k);
			put(j->id, 'd', out, k + 1);
			b += k;
			n -= k;
		} while (n);
		return all;
	}
	if (j->file >= 0) {
		struct timespec t;

		if (write(j->file, b, n) != n)
			return 0;
		j->done += n;
		clock_gettime(CLOCK_MONOTONIC, &t);
		if ((t.tv_sec - j->said.tv_sec) * 1000 + (t.tv_nsec - j->said.tv_nsec) / 1000000 > 250) {
			curl_off_t len = -1;

			j->said = t;
			curl_easy_getinfo(j->c, CURLINFO_CONTENT_LENGTH_DOWNLOAD_T, &len);
			say(j->id, 'p', "%lld %lld %s", j->done, (long long)len, strrchr(j->path, '/') + 1);
		}
		return all;
	}
	for (; n; b += k, n -= k) {
		k = n > PART ? PART : n;
		put(j->id, 'd', b, k);
	}
	return all;
}
static void drop(struct job *j)
{
	struct job **p;
	struct msg *m;

	for (p = &jobs; *p != j; p = &(*p)->next)
		;
	*p = j->next;
	curl_multi_remove_handle(multi, j->c);
	curl_easy_cleanup(j->c);
	curl_slist_free_all(j->send);
	if (j->up)
		fclose(j->up);
	if (j->file >= 0)
		close(j->file);
	while ((m = j->first)) {
		j->first = m->next;
		free(m);
	}
	free(j->body);
	free(j->heads);
	free(j);
}
static void finished(struct job *j, CURLcode r)
{
	curl_easy_setopt(j->c, CURLOPT_COOKIELIST, "FLUSH");
	if (r == CURLE_OK || j->media) {
		if (!j->begun)
			begin(j);
		put(j->id, 'e', "", 0);
	} else {
		if (j->file >= 0)
			unlink(j->path);
		say(j->id, 'x', "%s", j->why ? j->why : r == CURLE_WRITE_ERROR ? "There is no room for this file" : curl_easy_strerror(r));
	}
	drop(j);
}

/* ---- requests */
static void get(char **a, char *body, size_t n)		/* id, -, method, url, headers, how, dir, kind */
{
	struct job *j = calloc(1, sizeof(*j));
	const char *how = a[5], *page = strchr(how, ' ');
	size_t letters = page ? (size_t)(page - how) : strlen(how);
	char *h, *next, cookies[8192];
	bool part = false;

#define HOW(c) (memchr(how, c, letters) != NULL)
	snprintf(j->id, sizeof(j->id), "%s", a[0]);
	j->file = -1;
	j->last = &j->first;
	j->c = handle_for(a[3]);
	j->socket = !strncmp(a[3], "ws", 2);
	j->outside = HOW('o');
	j->whole = HOW('a');
	snprintf(j->dir, sizeof(j->dir), "%s", a[6]);
	for (h = a[4]; h && *h; h = next) {
		if ((next = strchr(h, '\n')))
			*next++ = 0;
		j->send = curl_slist_append(j->send, h);
		part |= !strncasecmp(h, "range:", 6);
	}
	j->send = curl_slist_append(j->send, "Expect:");
	curl_easy_setopt(j->c, CURLOPT_PRIVATE, j);
	curl_easy_setopt(j->c, CURLOPT_PROTOCOLS_STR, j->socket ? "ws,wss" : "http,https");
	curl_easy_setopt(j->c, CURLOPT_FOLLOWLOCATION, HOW('m') || j->socket ? 0L : 1L);
	curl_easy_setopt(j->c, CURLOPT_MAXREDIRS, 20L);
	curl_easy_setopt(j->c, CURLOPT_CONNECTTIMEOUT, 20L);
	if (part || j->socket)				/* a part of something packed could not be unpacked */
		j->send = curl_slist_append(j->send, "Accept-Encoding: identity");
	else
		curl_easy_setopt(j->c, CURLOPT_ACCEPT_ENCODING, "");
	curl_easy_setopt(j->c, CURLOPT_HTTP_VERSION, j->socket ? CURL_HTTP_VERSION_1_1 : CURL_HTTP_VERSION_2TLS);
	curl_easy_setopt(j->c, CURLOPT_PIPEWAIT, 1L);
	curl_easy_setopt(j->c, CURLOPT_BUFFERSIZE, 131072L);
	curl_easy_setopt(j->c, CURLOPT_HEADERFUNCTION, on_header);
	curl_easy_setopt(j->c, CURLOPT_HEADERDATA, j);
	curl_easy_setopt(j->c, CURLOPT_WRITEFUNCTION, on_body);
	curl_easy_setopt(j->c, CURLOPT_WRITEDATA, j);
	curl_easy_setopt(j->c, CURLOPT_OPENSOCKETFUNCTION, on_socket);
	curl_easy_setopt(j->c, CURLOPT_OPENSOCKETDATA, j);
	curl_easy_setopt(j->c, CURLOPT_PREREQFUNCTION, on_connected);
	curl_easy_setopt(j->c, CURLOPT_PREREQDATA, j);
	if (HOW('1')) {
		curl_easy_setopt(j->c, CURLOPT_COOKIEFILE, "");
		curl_easy_setopt(j->c, CURLOPT_COOKIEJAR, JAR);
	} else {					/* the jar is shared: this one must not see it */
		curl_easy_setopt(j->c, CURLOPT_SHARE, NULL);
		if ((HOW('s') || HOW('p')) && page) {
			snprintf(j->page, sizeof(j->page), "%s", page + 1);
			j->keep = HOW('p');
			if (cookies_for(a[3], j->page, false, cookies, sizeof(cookies)))
				curl_easy_setopt(j->c, CURLOPT_COOKIE, cookies);
		}
	}
	curl_easy_setopt(j->c, CURLOPT_HTTPHEADER, j->send);
	if (*a[7] == 'b') {
		j->body = malloc(n + 1);
		memcpy(j->body, body, n);
		curl_easy_setopt(j->c, CURLOPT_POSTFIELDSIZE_LARGE, (curl_off_t)n);
		curl_easy_setopt(j->c, CURLOPT_POSTFIELDS, j->body);
	} else if (*a[7] == 'f' && (j->up = fopen(body, "re"))) {
		struct stat st;

		fstat(fileno(j->up), &st);
		unlink(body);
		curl_easy_setopt(j->c, CURLOPT_POST, 1L);
		curl_easy_setopt(j->c, CURLOPT_READDATA, j->up);
		curl_easy_setopt(j->c, CURLOPT_POSTFIELDSIZE_LARGE, (curl_off_t)st.st_size);
	}
	if (!strcmp(a[2], "HEAD"))
		curl_easy_setopt(j->c, CURLOPT_NOBODY, 1L);
	else if (strcmp(a[2], *a[7] ? "POST" : "GET"))
		curl_easy_setopt(j->c, CURLOPT_CUSTOMREQUEST, a[2]);
	j->next = jobs;
	jobs = j;
	curl_multi_add_handle(multi, j->c);
}
static struct job *job_of(const char *id)
{
	struct job *j;

	for (j = jobs; j && strcmp(j->id, id); j = j->next)
		;
	return j;
}
/* Sends what the server takes.  One that takes nothing does not hold up the others. */
static bool pour(struct job *j)
{
	struct msg *m;
	size_t sent = 0;

	while ((m = j->first)) {
		int how = m->kind == 'c' ? CURLWS_CLOSE : (tolower(m->kind) == 't' ? CURLWS_TEXT : CURLWS_BINARY) | (isupper(m->kind) ? CURLWS_CONT : 0);
		CURLcode r = curl_ws_send(j->c, m->at, m->n, &sent, 0, how);

		if (r != CURLE_OK && r != CURLE_AGAIN)
			return false;
		m->at += sent;
		m->n -= sent;
		j->waits -= sent;
		if (r == CURLE_AGAIN || m->n)
			return true;
		if (!(j->first = m->next))
			j->last = &j->first;
		free(m);
	}
	return true;
}
static void tell(struct job *j, char kind, const char *b, size_t n)	/* a piece of a message to a WebSocket */
{
	struct msg *m;

	if (!j->begun)
		return;
	m = malloc(sizeof(*m) + n);
	*m = (struct msg){ .kind = kind, .n = n, .at = m->b };
	memcpy(m->b, b, n);
	*j->last = m;
	j->last = &m->next;
	j->waits += n;
	if (j->waits < 64 << 20 && pour(j))
		return;
	say(j->id, 'x', "The connection was lost");
	drop(j);
}
static void cookies(const char *id, const char *url)	/* what document.cookie shows */
{
	char s[8192];

	put(id, 'd', s, cookies_for(url, NULL, true, s, sizeof(s)));
	put(id, 'e', "", 0);
}
static void set_cookie(const char *id, const char *line, const char *url)
{
	if (!strcasestr(line, "httponly"))
		keep_cookie(line, url, NULL);
	put(id, 'e', "", 0);
}
static void request(char *m, size_t n)
{
	char *a[9], *p = m;
	int c;

	m[n] = 0;
	for (c = 0; c < 9 && p < m + n; c++) {
		a[c] = p;
		if (c == 8)				/* the body, whatever is in it */
			break;
		p += strlen(p) + 1;
	}
	if (c < 3)
		return;
	if (!strcmp(a[1], "web") && c == 8)
		get(a, p, m + n > p ? m + n - p - 1 : 0);	/* the last byte ends the message */
	else if (!strcmp(a[1], "websock") && c >= 5)
		get((char *[]){ a[0], a[1], "GET", a[2], a[3], a[4], "", "" }, NULL, 0);
	else if (!strcmp(a[1], "websend") && c >= 4) {
		struct job *j = job_of(a[2]);

		p = a[3] + strlen(a[3]) + 1;
		if (j && j->socket)
			tell(j, *a[3], p, m + n > p ? m + n - p - 1 : 0);
	} else if (!strcmp(a[1], "cookies"))
		cookies(a[0], a[2]);
	else if (!strcmp(a[1], "cookie") && c >= 4)
		set_cookie(a[0], a[2], a[3]);
	else if (!strcmp(a[1], "webstop")) {
		struct job *j = job_of(a[2]);

		if (j) {
			if (j->file >= 0)
				unlink(j->path);
			say(j->id, 'x', "Stopped");
			drop(j);
		}
		put(a[0], 'e', "", 0);
	} else
		say(a[0], 'x', "%s: not like this", a[1]);
}

int main(void)
{
	static char m[65537];
	struct curl_waitfd w[16] = { { .fd = REQ, .events = CURL_WAIT_POLLIN } };
	CURL *jar;
	ssize_t n;
	int left;

	setpgid(0, 0);
	curl_global_init(CURL_GLOBAL_DEFAULT);
	mkdir("/root/.config", 0755);
	mkdir("/root/.config/vesper", 0700);
	share = curl_share_init();
	curl_share_setopt(share, CURLSHOPT_SHARE, CURL_LOCK_DATA_COOKIE);
	jar = handle_for("http://x/");			/* stays, so that the jar does */
	curl_easy_setopt(jar, CURLOPT_COOKIEFILE, JAR);
	curl_easy_setopt(jar, CURLOPT_COOKIEJAR, JAR);
	curl_easy_setopt(jar, CURLOPT_COOKIELIST, "RELOAD");
	multi = curl_multi_init();
	curl_multi_setopt(multi, CURLMOPT_MAX_HOST_CONNECTIONS, 6L);
	for (;;) {
		struct job *j, *then;
		CURLMsg *e;
		int k, l = 1;

		while ((n = recv(REQ, m, sizeof(m) - 1, MSG_DONTWAIT)) > 0)
			request(m, n);
		if (!n)
			return 0;
		curl_multi_perform(multi, &left);
		while ((e = curl_multi_info_read(multi, &k)))
			if (e->msg == CURLMSG_DONE) {
				curl_easy_getinfo(e->easy_handle, CURLINFO_PRIVATE, &j);
				finished(j, e->data.result);
			}
		if (unsaved)
			curl_easy_setopt(jar, CURLOPT_COOKIELIST, "FLUSH");
		unsaved = false;
		for (j = jobs; j; j = then) {
			curl_socket_t s = -1;

			then = j->next;
			if (!j->first)
				continue;
			if (!pour(j)) {
				say(j->id, 'x', "The connection was lost");
				drop(j);
			} else if (j->first && l < 16 && !curl_easy_getinfo(j->c, CURLINFO_ACTIVESOCKET, &s) && s >= 0)
				w[l++] = (struct curl_waitfd){ .fd = s, .events = CURL_WAIT_POLLOUT };
		}
		curl_multi_poll(multi, w, l, 60000, NULL);
	}
}
