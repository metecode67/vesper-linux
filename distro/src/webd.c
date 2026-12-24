/*
 * webd: gets what the browser in the page (web/browser.js) shows.
 *
 * filesd starts it and hands it the requests "web": ID \0 web \0 METHOD \0 URL \0 HEADERS \0 COOKIES \0 DIR \0 KIND \0 BODY.
 * HEADERS are lines; COOKIES is 1 if the site's cookies go along; KIND says whether BODY is the body (b) or the name of a
 * file with it (f).  It answers by itself, as filesd would: first "STATUS URL\nHEADERS\n\n", then the body.  What a page
 * cannot show is stored in DIR, if there is one: then the answer has a line "vesper-file: PATH", and progress is reported.
 * The other words are "webstop" ID; "cookies" URL, which gives those that scripts may see; "cookie" LINE URL, which sets one.
 */
#define _GNU_SOURCE
#include <ctype.h>
#include <curl/curl.h>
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

struct job {
	struct job *next;
	CURL *c;
	struct curl_slist *send;
	char id[24], *body, *heads, dir[512], path[1024];
	size_t n_heads;
	FILE *up;
	int file;
	bool begun, gone;
	long long done;
	struct timespec said;
};
static struct job *jobs;
static CURLM *multi;
static CURLSH *share;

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

/* ---- the answer */
static size_t on_header(char *b, size_t s, size_t n, void *u)
{
	struct job *j = u;

	n *= s;
	if (n > 5 && !strncmp(b, "HTTP/", 5))		/* also after a redirect */
		j->n_heads = 0;
	else if (n > 2 && j->n_heads + n < 60000) {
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
	char *url = NULL, *type = NULL, *line;
	const char *disp = header(j->c, "content-disposition");
	long status = 0;
	int n;

	j->begun = true;
	curl_easy_getinfo(j->c, CURLINFO_RESPONSE_CODE, &status);
	curl_easy_getinfo(j->c, CURLINFO_EFFECTIVE_URL, &url);
	curl_easy_getinfo(j->c, CURLINFO_CONTENT_TYPE, &type);
	if (*j->dir && status / 100 == 2 && (!strncasecmp(disp, "attachment", 10) || !shown(type ? type : ""))) {
		name_of(j, disp, url);
		mkdir(j->dir, 0755);
		j->file = open(j->path, O_CREAT | O_EXCL | O_WRONLY | O_CLOEXEC, 0644);
	}
	n = asprintf(&line, "%ld %s\n%.*s%s%s%s\n", status, url, (int)j->n_heads, j->heads ? j->heads : "", j->file >= 0 ? "vesper-file: " : "", j->file >= 0 ? j->path : "", j->file >= 0 ? "\n" : "");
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
	free(j->body);
	free(j->heads);
	free(j);
}
static void finished(struct job *j, CURLcode r)
{
	curl_easy_setopt(j->c, CURLOPT_COOKIELIST, "FLUSH");
	if (r == CURLE_OK) {
		if (!j->begun)
			begin(j);
		put(j->id, 'e', "", 0);
	} else {
		if (j->file >= 0)
			unlink(j->path);
		say(j->id, 'x', "%s", r == CURLE_WRITE_ERROR ? "There is no room for this file" : curl_easy_strerror(r));
	}
	drop(j);
}

/* ---- requests */
static CURL *handle_for(const char *url)
{
	CURL *c = curl_easy_init();

	curl_easy_setopt(c, CURLOPT_URL, url);
	curl_easy_setopt(c, CURLOPT_SHARE, share);
	curl_easy_setopt(c, CURLOPT_NOSIGNAL, 1L);
	return c;
}
static void get(char **a, char *body, size_t n)		/* method, url, headers, cookies, dir, kind */
{
	struct job *j = calloc(1, sizeof(*j));
	char *h, *next;

	snprintf(j->id, sizeof(j->id), "%s", a[0]);
	j->file = -1;
	j->c = handle_for(a[3]);
	snprintf(j->dir, sizeof(j->dir), "%s", a[6]);
	for (h = a[4]; h && *h; h = next) {
		if ((next = strchr(h, '\n')))
			*next++ = 0;
		j->send = curl_slist_append(j->send, h);
	}
	j->send = curl_slist_append(j->send, "Expect:");
	curl_easy_setopt(j->c, CURLOPT_HTTPHEADER, j->send);
	curl_easy_setopt(j->c, CURLOPT_PRIVATE, j);
	curl_easy_setopt(j->c, CURLOPT_PROTOCOLS_STR, "http,https");
	curl_easy_setopt(j->c, CURLOPT_FOLLOWLOCATION, 1L);
	curl_easy_setopt(j->c, CURLOPT_MAXREDIRS, 20L);
	curl_easy_setopt(j->c, CURLOPT_CONNECTTIMEOUT, 20L);
	curl_easy_setopt(j->c, CURLOPT_ACCEPT_ENCODING, "");
	curl_easy_setopt(j->c, CURLOPT_HTTP_VERSION, CURL_HTTP_VERSION_2TLS);
	curl_easy_setopt(j->c, CURLOPT_PIPEWAIT, 1L);
	curl_easy_setopt(j->c, CURLOPT_BUFFERSIZE, 131072L);
	curl_easy_setopt(j->c, CURLOPT_HEADERFUNCTION, on_header);
	curl_easy_setopt(j->c, CURLOPT_HEADERDATA, j);
	curl_easy_setopt(j->c, CURLOPT_WRITEFUNCTION, on_body);
	curl_easy_setopt(j->c, CURLOPT_WRITEDATA, j);
	if (*a[5] == '1') {
		curl_easy_setopt(j->c, CURLOPT_COOKIEFILE, "");
		curl_easy_setopt(j->c, CURLOPT_COOKIEJAR, JAR);
	} else						/* the jar is shared: this one must not see it */
		curl_easy_setopt(j->c, CURLOPT_SHARE, NULL);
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
static void cookies(const char *id, const char *url)	/* what document.cookie shows */
{
	CURL *c = handle_for(url);
	struct curl_slist *l = NULL, *p;
	char host[256], path[1024], s[8192] = "", *u;
	bool tls = !strncmp(url, "https", 5);
	CURLU *q = curl_url();
	size_t n = 0;

	*host = *path = 0;
	curl_url_set(q, CURLUPART_URL, url, 0);
	if (!curl_url_get(q, CURLUPART_HOST, &u, 0))
		snprintf(host, sizeof(host), "%s", u), curl_free(u);
	if (!curl_url_get(q, CURLUPART_PATH, &u, 0))
		snprintf(path, sizeof(path), "%s", u), curl_free(u);
	curl_url_cleanup(q);
	curl_easy_setopt(c, CURLOPT_COOKIEFILE, "");
	curl_easy_getinfo(c, CURLINFO_COOKIELIST, &l);
	for (p = l; p; p = p->next) {			/* domain, subdomains, path, secure, expires, name, value */
		char *f[7], *t = p->data, *d;
		int i;

		if (*t == '#')				/* #HttpOnly_ */
			continue;
		for (i = 0; i < 7 && t; i++)
			f[i] = strsep(&t, "\t");
		if (i < 7 || (!strcmp(f[3], "TRUE") && !tls) || strncmp(path, f[2], strlen(f[2])))
			continue;
		d = f[0] + (*f[0] == '.');
		if (strcasecmp(host, d)) {
			int k = strlen(host) - strlen(d);

			if (strcmp(f[1], "TRUE") || k < 1 || host[k - 1] != '.' || strcasecmp(host + k, d))
				continue;
		}
		n += snprintf(s + n, sizeof(s) - n, "%s%s=%s", n ? "; " : "", f[5], f[6]);
		if (n >= sizeof(s))
			n = sizeof(s) - 1;
	}
	curl_slist_free_all(l);
	curl_easy_cleanup(c);
	put(id, 'd', s, n);
	put(id, 'e', "", 0);
}
static void set_cookie(const char *id, const char *line, const char *url)
{
	/* libcurl takes a Set-Cookie line only for its domain when it has one: give it that of the page */
	CURLU *q = curl_url();
	CURL *c = handle_for(url);
	char *u = NULL, *l;

	curl_url_set(q, CURLUPART_URL, url, 0);
	curl_url_get(q, CURLUPART_HOST, &u, 0);
	if (u && !strpbrk(line, "\r\n") && !strcasestr(line, "httponly")) {
		const char *d = strcasestr(line, "domain=");
		bool fits = false;

		if (d) {
			size_t k = strcspn(d += 7 + (d[7] == '.'), "; "), h = strlen(u);

			fits = memchr(d, '.', k) && h >= k && !strncasecmp(u + h - k, d, k) && (h == k || u[h - k - 1] == '.');
		}
		if (!d || fits) {
			asprintf(&l, "Set-Cookie: %s%s%s", line, d ? "" : "; domain=", d ? "" : u);
			curl_easy_setopt(c, CURLOPT_COOKIEFILE, "");
			curl_easy_setopt(c, CURLOPT_COOKIEJAR, JAR);
			curl_easy_setopt(c, CURLOPT_COOKIELIST, l);
			curl_easy_setopt(c, CURLOPT_COOKIELIST, "FLUSH");
			free(l);
		}
	}
	curl_free(u);
	curl_url_cleanup(q);
	curl_easy_cleanup(c);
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
	else if (!strcmp(a[1], "cookies"))
		cookies(a[0], a[2]);
	else if (!strcmp(a[1], "cookie") && c >= 4)
		set_cookie(a[0], a[2], a[3]);
	else if (!strcmp(a[1], "webstop")) {
		struct job *j, *next;

		for (j = jobs; j; j = next) {
			next = j->next;
			if (!strcmp(j->id, a[2])) {
				if (j->file >= 0)
					unlink(j->path);
				say(j->id, 'x', "Stopped");
				drop(j);
			}
		}
		put(a[0], 'e', "", 0);
	} else
		say(a[0], 'x', "%s: not like this", a[1]);
}

int main(void)
{
	static char m[65537];
	struct curl_waitfd w = { .fd = REQ, .events = CURL_WAIT_POLLIN };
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
	curl_easy_setopt(jar, CURLOPT_COOKIELIST, "RELOAD");
	multi = curl_multi_init();
	curl_multi_setopt(multi, CURLMOPT_MAX_HOST_CONNECTIONS, 6L);
	for (;;) {
		CURLMsg *e;
		int k;

		while ((n = recv(REQ, m, sizeof(m) - 1, MSG_DONTWAIT)) > 0)
			request(m, n);
		if (!n)
			return 0;
		curl_multi_perform(multi, &left);
		while ((e = curl_multi_info_read(multi, &k)))
			if (e->msg == CURLMSG_DONE) {
				struct job *j;

				curl_easy_getinfo(e->easy_handle, CURLINFO_PRIVATE, &j);
				finished(j, e->data.result);
			}
		curl_multi_poll(multi, &w, 1, 60000, NULL);
	}
}
