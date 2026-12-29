/*
 * winpe.h: reads Windows programs (.exe, .dll), their shortcuts (.lnk) and Wine's registry, without starting Wine.
 * For winapp.c, which the command wine asks, and for filesd.c, which tells the page about icons, the start menu and what a program needs.
 */
#include <stddef.h>
#include <strings.h>
#include <sys/mman.h>

#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wunused-function"

typedef unsigned char u8;
typedef unsigned short u16;
typedef unsigned int u32;

static u16 le16(const u8 *p) { return p[0] | p[1] << 8; }
static u32 le32(const u8 *p) { return p[0] | p[1] << 8 | p[2] << 16 | (u32)p[3] << 24; }

/* ------------------------------------------------------------ files in memory */
struct win_file { const u8 *m; size_t n; bool copy; };
static bool win_map(struct win_file *f, const char *path)
{
	int fd = open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC);
	struct stat s;
	ssize_t n;

	f->m = NULL;
	f->n = 0;
	if (fd < 0)
		return false;
	if (!fstat(fd, &s) && S_ISREG(s.st_mode) && s.st_size) {
		f->copy = s.st_size < 1 << 18;	/* somebody may cut the file off while it is read: harmless for a copy */
		f->m = f->copy ? malloc(s.st_size) : mmap(NULL, s.st_size, PROT_READ, MAP_PRIVATE, fd, 0);
		if (f->m == MAP_FAILED)
			f->m = NULL;
		n = f->m && f->copy ? pread(fd, (void *)f->m, s.st_size, 0) : s.st_size;
		if (f->m)
			f->n = n > 0 ? n : 0;
	} else {
		errno = EINVAL;
	}
	close(fd);
	return f->m;
}
static void win_unmap(struct win_file *f)
{
	if (f->m && f->copy)
		free((void *)f->m);
	else if (f->m)
		munmap((void *)f->m, f->n);
	f->m = NULL;
}
static const u8 *win_part(const struct win_file *f, size_t at, size_t n) { return at <= f->n && n <= f->n - at ? f->m + at : NULL; }

/* UTF-16 or Windows' western letters, as UTF-8 */
static size_t put_char(char *to, size_t at, size_t max, u32 c)
{
	if (at + 5 > max)
		return at;
	if (c < 0x80) {
		to[at++] = c;
	} else if (c < 0x800) {
		to[at++] = 0xc0 | c >> 6;
		to[at++] = 0x80 | (c & 63);
	} else if (c < 0x10000) {
		to[at++] = 0xe0 | c >> 12;
		to[at++] = 0x80 | (c >> 6 & 63);
		to[at++] = 0x80 | (c & 63);
	} else {
		to[at++] = 0xf0 | c >> 18;
		to[at++] = 0x80 | (c >> 12 & 63);
		to[at++] = 0x80 | (c >> 6 & 63);
		to[at++] = 0x80 | (c & 63);
	}
	return at;
}
/* at most n characters, up to a zero.  Lines and tabs become spaces: the lists are made of lines.  So do 0x7f to 0x9f, with which a terminal can be given orders */
static void win_text(char *to, size_t max, const u8 *p, size_t n, bool wide)
{
	size_t i, o = 0;

	for (i = 0; p && i < n; i++) {
		u32 c = wide ? le16(p + 2 * i) : p[i];

		if (!c)
			break;
		if (c < 32 || (c >= 0x7f && c < 0xa0))
			c = ' ';
		if (wide && c >> 10 == 0x36 && i + 1 < n && le16(p + 2 * i + 2) >> 10 == 0x37)
			c = 0x10000 + ((c & 0x3ff) << 10) + (le16(p + 2 * ++i) & 0x3ff);
		o = put_char(to, o, max, c);
	}
	while (o && to[o - 1] == ' ')
		o--;
	to[o] = 0;
}

/* ------------------------------------------------------------ programs and libraries */
enum { DIR_IMPORT = 1, DIR_RESOURCE = 2, DIR_DELAY = 13, DIR_NET = 14 };
struct pe {
	struct win_file f;
	const u8 *sec, *dir;
	int n_sec, n_dir, machine, subsystem, flags;
	bool wide;
	u32 headers;
	char old;		/* a program for DOS (D) or for Windows 3 (W), which are not of this kind */
};
static bool pe_open(struct pe *p, const char *path)
{
	const u8 *h, *o;
	u32 at, size;

	memset(p, 0, sizeof(*p));
	if (!win_map(&p->f, path))
		return false;
	h = win_part(&p->f, 0, 64);
	if (!h || memcmp(h, "MZ", 2))
		return false;
	at = le32(h + 60);
	h = win_part(&p->f, at, 24);
	if (!h || memcmp(h, "PE\0\0", 4)) {
		p->old = h && !memcmp(h, "NE", 2) ? 'W' : 'D';
		return false;
	}
	p->machine = le16(h + 4);
	p->n_sec = le16(h + 6);
	size = le16(h + 20);
	p->flags = le16(h + 22);
	o = win_part(&p->f, at + 24, size);
	p->sec = win_part(&p->f, at + 24 + size, p->n_sec * 40);
	if (!o || !p->sec || size < 96)
		return false;
	p->wide = le16(o) == 0x20b;
	p->headers = le32(o + 60);
	p->subsystem = le16(o + 68);
	at = p->wide ? 112 : 96;
	if (size >= at) {
		p->n_dir = le32(o + at - 4);
		if (p->n_dir < 0 || p->n_dir > (int)(size - at) / 8)
			p->n_dir = (size - at) / 8;
		p->dir = o + at;
	}
	return true;
}
static void pe_close(struct pe *p) { win_unmap(&p->f); }
/* what is at an address of the program, and how much of it follows in the same section */
static const u8 *pe_at(const struct pe *p, u32 rva, size_t *left)
{
	int i;

	for (i = 0; i < p->n_sec; i++) {
		const u8 *s = p->sec + 40 * i;
		u32 va = le32(s + 12), raw = le32(s + 16), off = le32(s + 20);

		if (rva >= va && rva - va < raw && off <= p->f.n && raw <= p->f.n - off) {
			*left = raw - (rva - va);
			return p->f.m + off + (rva - va);
		}
	}
	*left = rva < p->headers && p->headers <= p->f.n ? p->headers - rva : 0;
	return *left ? p->f.m + rva : NULL;
}
static u32 pe_dir(const struct pe *p, int n, u32 *size)
{
	if (n >= p->n_dir)
		return 0;
	if (size)
		*size = le32(p->dir + 8 * n + 4);
	return le32(p->dir + 8 * n);
}
/* calls f with the name of each library that the program cannot start without */
static void pe_imports(const struct pe *p, void (*f)(const char *name, void *arg), void *arg)
{
	size_t left, n;
	const u8 *d = pe_at(p, pe_dir(p, DIR_IMPORT, NULL), &left), *s;
	char name[128];

	if (!pe_dir(p, DIR_IMPORT, NULL))
		return;
	for (; d && left >= 20 && le32(d + 12); d += 20, left -= 20) {
		/* without functions Windows does not load it */
		size_t l2;
		const u8 *t = pe_at(p, le32(d + 16), &l2);

		if (!t || l2 < 8 || !(le32(t) | (p->wide ? le32(t + 4) : 0)))
			continue;
		s = pe_at(p, le32(d + 12), &n);
		if (!s)
			continue;
		win_text(name, sizeof(name), s, n < 120 ? n : 120, false);
		f(name, arg);
	}
}
/* the resource of a kind; id < 0: the -id'th, or the first.  The directory has three levels: kind, name, language */
static const u8 *pe_resource(const struct pe *p, int kind, int id, u32 *size)
{
	size_t all, left;
	u32 base = pe_dir(p, DIR_RESOURCE, NULL), at = 0;
	const u8 *r = base ? pe_at(p, base, &all) : NULL;
	int level, i, n;

	for (level = 0; level < 3; level++) {
		if (!r || at + 16 > all)
			return NULL;
		n = le16(r + at + 12) + le16(r + at + 14);
		if (at + 16 + 8 * (size_t)n > all || !n)
			return NULL;
		for (i = 0; i < n; i++) {
			u32 name = le32(r + at + 16 + 8 * i);

			if (level == 2 || (level == 1 && id < 0 && (i == -id - 1 || i == n - 1)) || name == (u32)(level ? id : kind))
				break;
		}
		if (i == n)
			return NULL;
		at = le32(r + at + 20 + 8 * i);
		if (!(at >> 31) != (level == 2))
			return NULL;
		at &= 0x7fffffff;
	}
	if (at + 16 > all)
		return NULL;
	*size = le32(r + at + 4);
	r = pe_at(p, le32(r + at), &left);
	return r && *size <= left ? r : NULL;
}
/* "ProductName" and the like: the key in UTF-16, a zero, up to the next multiple of four, the text */
static void pe_version(const struct pe *p, const char *key, char *to, size_t max)
{
	u32 n, k = strlen(key), i, j;
	const u8 *v = pe_resource(p, 16, -1, &n);

	*to = 0;
	for (i = 0; v && i + 2 * k + 4 < n; i += 2) {
		for (j = 0; j < k && v[i + 2 * j] == (u8)key[j] && !v[i + 2 * j + 1]; j++)
			;
		if (j < k || v[i + 2 * k] || v[i + 2 * k + 1])
			continue;
		i = (i + 2 * k + 2 + 3) & ~3u;
		win_text(to, max, v + i, (n - i) / 2, true);
		return;
	}
}
/* the icon as a file .ico with one picture: 48 pixels wide, or the next larger, or the largest */
static u8 *pe_icon(const struct pe *p, int index, size_t *n)
{
	u32 size, len, best = 0;
	const u8 *g = pe_resource(p, 14, index > 0 ? -index - 1 : index < 0 ? -index : -1, &size), *e = NULL, *q;
	u8 *b;
	int i;

	if (!g && index)
		g = pe_resource(p, 14, -1, &size);
	if (!g || size < 6)
		return NULL;
	for (i = 0; i < le16(g + 4) && 6 + 14 * (i + 1) <= (int)size; i++) {
		const u8 *x = g + 6 + 14 * i;
		u32 w = x[0] ? x[0] : 256, rate = (w >= 48 ? 2000 - w : w) * 64 + (le16(x + 6) ? le16(x + 6) : 8);

		if (rate > best) {
			best = rate;
			e = x;
		}
	}
	q = e ? pe_resource(p, 3, le16(e + 12), &len) : NULL;
	if (!q || len > 280000 || !(b = malloc(22 + len)))
		return NULL;
	memcpy(b, "\0\0\1\0\1\0", 6);
	memcpy(b + 6, e, 8);
	memcpy(b + 14, (u8[]){ len, len >> 8, len >> 16, len >> 24, 22, 0, 0, 0 }, 8);
	memcpy(b + 22, q, len);
	*n = 22 + len;
	return b;
}

/* ------------------------------------------------------------ C:\ and what it is called here */
static const char *win_prefix(void)
{
	static char b[PATH_MAX];

	if (!*b)
		snprintf(b, sizeof(b), "%s", getenv("WINEPREFIX") && *getenv("WINEPREFIX") ? getenv("WINEPREFIX") : "/root/.wine");
	return b;
}
/* finds a file in a folder whose name may be written with other capitals; adds "/" and its real name to path */
static bool win_find(char *path, size_t max, const char *name, size_t n)
{
	size_t l = strlen(path);
	struct dirent *e;
	DIR *d;

	if (l + n + 2 > max)
		return false;
	snprintf(path + l, max - l, "/%.*s", (int)n, name);
	if (!access(path, F_OK))
		return true;
	path[l] = 0;
	d = opendir(*path ? path : "/");
	while (d && (e = readdir(d)))
		if (strlen(e->d_name) == n && !strncasecmp(e->d_name, name, n)) {
			snprintf(path + l, max - l, "/%s", e->d_name);
			break;
		}
	if (d)
		closedir(d);
	return path[l];
}
/* C:\Program Files\X\x.exe, also with %ProgramFiles% and the like in front.  False if it is not there; `to` says how far it is */
static bool win_path(const char *w, char *to, size_t max)
{
	static const char *const vars[][2] = {
		{ "%programfiles(x86)%", "C:\\Program Files (x86)" }, { "%programfiles%", "C:\\Program Files" }, { "%programw6432%", "C:\\Program Files" },
		{ "%systemroot%", "C:\\windows" }, { "%windir%", "C:\\windows" }, { "%systemdrive%", "C:" }, { "%programdata%", "C:\\ProgramData" },
		{ "%allusersprofile%", "C:\\ProgramData" }, { "%userprofile%", "C:\\users\\root" }, { "%appdata%", "C:\\users\\root\\AppData\\Roaming" },
		{ "%localappdata%", "C:\\users\\root\\AppData\\Local" }, { "%public%", "C:\\users\\Public" } };
	char b[PATH_MAX];
	size_t i, n;

	for (i = 0; *w == '%' && i < sizeof(vars) / sizeof(*vars); i++)
		if (!strncasecmp(w, vars[i][0], strlen(vars[i][0]))) {
			snprintf(b, sizeof(b), "%s%s", vars[i][1], w + strlen(vars[i][0]));
			w = b;
		}
	if (!isalpha(w[0]) || w[1] != ':')
		return false;
	if ((w[0] | 32) == 'z')
		*to = 0;
	else
		snprintf(to, max, "%s/dosdevices/%c:", win_prefix(), w[0] | 32);
	if ((w[0] | 32) == 'c')		/* the same without the detour, which would show in the names of windows and folders */
		snprintf(to, max, "%s/drive_c", win_prefix());
	for (w += 2; *w; w += n) {
		w += strspn(w, "\\/");
		n = strcspn(w, "\\/");
		if (n && !win_find(to, max, w, n))
			return false;
	}
	if (!*to)
		strcpy(to, "/");
	return true;
}

/* ------------------------------------------------------------ shortcuts */
struct lnk { char target[1024], args[1024], dir[1024], about[256], icon[1024]; int index; bool special; };
static bool lnk_read(struct lnk *l, const char *path)
{
	struct win_file f;
	const u8 *h, *q;
	size_t at = 76;
	u32 flags, n, i;
	bool wide, ok = false;

	memset(l, 0, sizeof(*l));
	if (!win_map(&f, path))
		return false;
	h = win_part(&f, 0, 76);
	if (!h || le32(h) != 76 || le32(h + 4) != 0x21401)
		goto out;
	ok = true;
	flags = le32(h + 20);
	l->index = (int)le32(h + 56);
	wide = flags & 0x80;
	l->special = flags & 0x1000;	/* Windows Installer has to be asked where it leads */
	if (flags & 1) {
		q = win_part(&f, at, 2);
		at += q ? 2 + le16(q) : 0;
	}
	if (flags & 2) {
		q = win_part(&f, at, 28);
		n = q ? le32(q) : 0;
		if (q && (q = win_part(&f, at, n)) && n >= 28 && le32(q + 8) & 1) {
			u32 head = le32(q + 4), a = le32(q + 16), s = le32(q + 24);

			if (head >= 36 && n >= 36 && le32(q + 28) && le32(q + 28) < n) {
				a = le32(q + 28);
				win_text(l->target, sizeof(l->target), q + a, (n - a) / 2, true);
			} else if (a && a < n) {
				win_text(l->target, sizeof(l->target), q + a, n - a, false);
				if (s && s < n && q[s] && strlen(l->target) < 700)
					win_text(l->target + strlen(l->target), 300, q + s, n - s, false);
			}
		}
		at += n;
	}
	for (i = 2; i < 7; i++) {	/* about, relative path, folder, arguments, icon */
		static const struct { size_t at, n; } to[] = { { offsetof(struct lnk, about), 256 }, { 0, 0 }, { offsetof(struct lnk, dir), 1024 }, { offsetof(struct lnk, args), 1024 }, { offsetof(struct lnk, icon), 1024 } };

		if (!(flags & 1 << i) || !(q = win_part(&f, at, 2)))
			continue;
		n = le16(q);
		at += 2;
		q = win_part(&f, at, n << wide);
		if (q && to[i - 2].n)
			win_text((char *)l + to[i - 2].at, to[i - 2].n, q, n, wide);
		at += (size_t)n << wide;
	}
	while ((q = win_part(&f, at, 8)) && (n = le32(q)) >= 8 && (q = win_part(&f, at, n))) {
		if (le32(q + 4) == 0xa0000001 && n >= 788 && !*l->target) {	/* a target with %VARIABLES% */
			win_text(l->target, sizeof(l->target), q + 268, 260, true);
			if (!*l->target)
				win_text(l->target, sizeof(l->target), q + 8, 260, false);
		}
		if (le32(q + 4) == 0xa0000006)
			l->special = true;
		at += n;
	}
out:
	win_unmap(&f);
	return ok;
}
static const char *win_ext(const char *name)
{
	const char *s = strrchr(name, '.');

	return s && !strpbrk(s, "/\\") ? s + 1 : "";
}
static bool win_has_icon(const char *path)
{
	const char *x = win_ext(path);

	return !strcasecmp(x, "exe") || !strcasecmp(x, "lnk") || !strcasecmp(x, "ico") || !strcasecmp(x, "dll");
}
/* the icon of an .exe, .dll, .ico or .lnk, as a file .ico */
static u8 *win_icon(const char *path, size_t *n)
{
	char at[PATH_MAX];
	const char *x = win_ext(path);
	struct win_file f;
	struct pe p;
	u8 *b = NULL;

	if (!strcasecmp(x, "lnk")) {
		struct lnk l;

		if (!lnk_read(&l, path))
			return NULL;
		if (*l.icon && win_path(l.icon, at, sizeof(at)) && strcasecmp(win_ext(at), "lnk")) {
			if (l.index && pe_open(&p, at))
				b = pe_icon(&p, l.index, n);
			else
				b = win_icon(at, n);
			if (l.index)
				pe_close(&p);
		}
		return b ? b : *l.target && win_path(l.target, at, sizeof(at)) && strcasecmp(win_ext(at), "lnk") ? win_icon(at, n) : NULL;
	}
	if (!strcasecmp(x, "ico")) {
		if (win_map(&f, path) && f.n <= 280000 && (b = malloc(f.n))) {
			memcpy(b, f.m, f.n);
			*n = f.n;
		}
		win_unmap(&f);
		return b;
	}
	if (pe_open(&p, path))
		b = pe_icon(&p, 0, n);
	pe_close(&p);
	return b;
}

/* ------------------------------------------------------------ the start menu */
struct shortcut { const char *path, *folder; char name[256]; struct lnk l; bool hidden; };
/* what comes with a program, but is not one */
static bool win_minor(const struct shortcut *s)
{
	static const char *const names[] = { "uninst", "deinst", "remove ", "readme", "read me", "licen", "manual", "website", "web site", "homepage", "home page", "on the web", "release notes", "documentation", "what's new", "changelog", "faq" };
	const char *x = win_ext(s->l.target);
	size_t i;

	for (i = 0; i < sizeof(names) / sizeof(*names); i++)
		if (strcasestr(s->name, names[i]))
			return true;
	return strcasestr(s->l.target, "\\unins") || (*s->l.target && strcasecmp(x, "exe") && strcasecmp(x, "bat") && strcasecmp(x, "cmd") && strcasecmp(x, "jar") && strcasecmp(x, "msc"));
}
static void win_menu_in(char *dir, size_t root, void (*f)(struct shortcut *, void *), void *arg, int deep)
{
	size_t l = strlen(dir);
	struct dirent *e;
	DIR *d = opendir(dir);

	while (d && (e = readdir(d))) {
		static struct shortcut s;
		struct stat st;

		if (e->d_name[0] == '.' || l + strlen(e->d_name) + 2 > PATH_MAX)
			continue;
		sprintf(dir + l, "/%s", e->d_name);
		if (e->d_type == DT_DIR || (e->d_type == DT_UNKNOWN && !stat(dir, &st) && S_ISDIR(st.st_mode))) {
			if (deep < 6)
				win_menu_in(dir, root, f, arg, deep + 1);
		} else if (!strcasecmp(win_ext(e->d_name), "lnk") && lnk_read(&s.l, dir)) {
			snprintf(s.name, sizeof(s.name), "%.*s", (int)strlen(e->d_name) - 4, e->d_name);
			s.path = dir;
			s.folder = dir + root;
			s.hidden = win_minor(&s);
			f(&s, arg);
		}
		dir[l] = 0;
	}
	if (d)
		closedir(d);
}
static void win_menu(void (*f)(struct shortcut *, void *), void *arg)
{
	static const char *const at[] = { "ProgramData/Microsoft/Windows/Start Menu", "users/root/AppData/Roaming/Microsoft/Windows/Start Menu", "users/Public/Desktop" };
	char dir[PATH_MAX];
	size_t i;

	for (i = 0; i < sizeof(at) / sizeof(*at); i++) {
		snprintf(dir, sizeof(dir), "%s/drive_c/%s", win_prefix(), at[i]);
		win_menu_in(dir, strlen(dir) + 1, f, arg, 0);
	}
}
/* what the window of a program is known by: the name of its file */
static const char *win_base(const char *w)
{
	const char *s = strrchr(w, '\\'), *t = strrchr(w, '/');

	return s > t ? s + 1 : t ? t + 1 : w;
}

/* ------------------------------------------------------------ what a program is, and why it would not start */
struct win_look {
	const char *kind;	/* program, library, driver, dos, win16, script, msi, shortcut, none */
	int bits;
	bool console, net;
	char name[200], company[200], version[80], path[PATH_MAX];
	int bad;		/* 1: it cannot start.  2: Wine will not find what is missing, or knows more than this does */
	char why[1200];
};
#define WIN_CPP "It is part of Microsoft's Visual C++ package (vc_redist), which many installers bring along: run the program's installer, or that package."
#define WIN_FILM "It is part of Windows' own functions for sound and films, which Vesper does not have."
#define WIN_HARD "It is for hardware that a browser tab does not have."
#define WIN_CL "It is for computing on the graphics card, which a browser cannot do."
/* names of libraries, and what is to be said when they are missing; the first that fits counts */
static const char *const win_known[][2] = {
	{ "mfc ", WIN_CPP }, { "msvc ", WIN_CPP },
	{ "atl ", WIN_CPP }, { "vcomp ", WIN_CPP },
	{ "msvbvm ", "It is Microsoft's Visual Basic runtime, which the program's installer should bring along." },
	{ "d3d12 ", "The program wants Direct3D 12, which a browser cannot do. Perhaps its settings offer Direct3D 11 or OpenGL." },
	{ "vulkan ", "The program wants Vulkan, which a browser cannot do. Perhaps its settings offer Direct3D 11 or OpenGL." },
	{ "mf.dll", WIN_FILM }, { "mfplat ", WIN_FILM }, { "mfreadwrite ", WIN_FILM }, { "wmvcore ", WIN_FILM }, { "wmasf ", WIN_FILM }, { "evr ", WIN_FILM },
	{ "winscard ", WIN_HARD }, { "wintab32 ", WIN_HARD }, { "winusb ", WIN_HARD }, { "wpcap ", WIN_HARD }, { "opencl ", WIN_CL }, { "nvcuda ", WIN_CL },
	{ "", "It belongs next to the program. Unpack the whole archive or copy the whole folder, not the program alone, or run its installer." } };
struct win_search { char dir[PATH_MAX], sys[PATH_MAX], own[PATH_MAX]; int machine, n_seen, n_miss; char seen[128][64], miss[32][64]; };
/* an exact name first, then in small letters, as most are written, and only then a look at all that is there */
static bool win_in(const char *dir, const char *name, char *to, size_t max)
{
	char low[128];
	size_t i;

	for (i = 0; name[i] && i < sizeof(low) - 1; i++)
		low[i] = tolower(name[i]);
	low[i] = 0;
	snprintf(to, max, "%s/%s", dir, low);
	if (!access(to, F_OK))
		return true;
	snprintf(to, max, "%s", dir);
	return win_find(to, max, name, strlen(name));
}
static void win_need(const char *name, void *arg)
{
	struct win_search *s = arg;
	char at[PATH_MAX], b[64];
	struct pe p;
	int i;

	snprintf(b, sizeof(b), "%s%s", name, *win_ext(name) ? "" : ".dll");
	/* these are names for other libraries, which Wine knows by heart */
	if (!strncasecmp(b, "api-ms-", 7) || !strncasecmp(b, "ext-ms-", 7) || strpbrk(b, "/\\"))
		return;
	for (i = 0; i < s->n_seen; i++)
		if (!strcasecmp(s->seen[i], b))
			return;
	if (s->n_seen == 128)
		return;
	strcpy(s->seen[s->n_seen++], b);
	if (win_in(s->own, b, at, sizeof(at)) || win_in(s->sys, b, at, sizeof(at)))
		return;
	if (win_in(s->dir, b, at, sizeof(at))) {	/* its own ones may want something, too */
		if (pe_open(&p, at) && p.machine == s->machine)
			pe_imports(&p, win_need, s);
		pe_close(&p);
		return;
	}
	if (s->n_miss < 32)
		strcpy(s->miss[s->n_miss++], b);
}
static bool win_starts(const char *name, const char *with)
{
	size_t n = strlen(with);

	return n && with[n - 1] == ' ' ? !strncasecmp(name, with, n - 1) : !strcasecmp(name, with) || !n;
}
static void __attribute__((format(printf, 3, 4))) win_bad(struct win_look *l, int how, const char *f, ...)
{
	size_t n = strlen(l->why);
	va_list a;

	if (!l->bad || how < l->bad)
		l->bad = how;
	va_start(a, f);
	vsnprintf(l->why + n, sizeof(l->why) - n, f, a);
	va_end(a);
}
static void win_missing(struct win_look *l, struct win_search *s, const char *name)
{
	size_t i;
	int j, n;

	for (i = 0; i < sizeof(win_known) / sizeof(*win_known); i++) {	/* what is missing for the same reason goes into one sentence */
		char list[600] = "";

		for (j = n = 0; j < s->n_miss; j++) {
			if (!*s->miss[j] || !win_starts(s->miss[j], win_known[i][0]))
				continue;
			if (n++ < 6)
				snprintf(list + strlen(list), sizeof(list) - strlen(list), "%s%s", n > 1 ? ", " : "", s->miss[j]);
			*s->miss[j] = 0;
		}
		if (n)
			win_bad(l, 2, "%s%s needs %s, which %s not here. %s", l->bad ? "\n" : "", name, list, n > 1 ? "are" : "is", n > 1 && !strncmp(win_known[i][1], "It belongs", 10) ? "They belong next to the program. Unpack the whole archive or copy the whole folder, not the program alone, or run its installer." : win_known[i][1]);
	}
}
static void win_look(struct win_look *l, const char *path)
{
	static struct win_search s;
	const char *x = win_ext(path), *name = win_base(path);
	char b[PATH_MAX];
	size_t end = 0;
	struct pe p;
	int i;

	memset(l, 0, sizeof(*l));
	l->kind = "none";
	snprintf(l->path, sizeof(l->path), "%s", path);
	if (!strcasecmp(x, "lnk")) {
		static struct lnk k;

		l->kind = "shortcut";
		if (!lnk_read(&k, path))
			win_bad(l, 1, "%s is damaged: it is no shortcut.", name);
		else if (!k.special && *k.target && !win_path(k.target, b, sizeof(b)))
			win_bad(l, 1, "This shortcut leads to %s, which is not there any more.", k.target);
		else if (!k.special && *k.target && strcasecmp(win_ext(b), "lnk") && !strcasecmp(win_ext(b), "exe"))
			win_look(l, b);
		return;
	}
	if (!strcasecmp(x, "bat") || !strcasecmp(x, "cmd")) {
		l->kind = "script";
		l->console = true;
		return;
	}
	if (!strcasecmp(x, "msi") || !strcasecmp(x, "msp")) {
		l->kind = "msi";
		return;
	}
	if (!pe_open(&p, path)) {
		const u8 *h = win_part(&p.f, 0, p.f.n < 64 ? p.f.n : 64);

		if (!h)
			win_bad(l, 1, errno == EINVAL ? "%s is empty. Perhaps it was not copied or downloaded completely." : "%s cannot be read.", name);
		else if (p.old == 'W')
			l->kind = "win16", win_bad(l, 1, "%s was made for Windows 3 (16 bits). Such programs do not run here.", name);
		else if (p.old)
			l->kind = "dos", win_bad(l, 1, "%s was made for DOS. DOSBox runs such programs: look for it in Software.", name);
		else if (memmem(h, p.f.n < 64 ? p.f.n : 64, "<", 1) && !memchr(h, 0, p.f.n < 64 ? p.f.n : 64))
			win_bad(l, 1, "%s is no program: there is a web page inside. Its download went wrong.", name);
		else
			win_bad(l, 1, "%s is no Windows program.%s", name, memcmp(h, "MZ", p.f.n < 2 ? 1 : 2) ? "" : " It seems to be damaged.");
		pe_close(&p);
		return;
	}
	l->kind = p.flags & 0x2000 ? "library" : p.subsystem == 1 ? "driver" : "program";
	l->bits = p.wide ? 64 : 32;
	l->console = p.subsystem == 3;
	l->net = pe_dir(&p, DIR_NET, NULL);
	pe_version(&p, "ProductName", l->name, sizeof(l->name));
	if (!*l->name)
		pe_version(&p, "FileDescription", l->name, sizeof(l->name));
	pe_version(&p, "CompanyName", l->company, sizeof(l->company));
	pe_version(&p, "ProductVersion", l->version, sizeof(l->version));
	for (i = 0; i < p.n_sec; i++) {
		size_t e = (size_t)le32(p.sec + 40 * i + 16) + le32(p.sec + 40 * i + 20);

		if (le32(p.sec + 40 * i + 16) && e > end)
			end = e;
	}
	snprintf(s.dir, sizeof(s.dir), "%.*s", name > path ? (int)(name - path - 1) : 1, name > path ? path : ".");
	snprintf(s.sys, sizeof(s.sys), "%s/drive_c/windows/%s", win_prefix(), p.wide ? "system32" : "syswow64");
	snprintf(s.own, sizeof(s.own), "/usr/lib/wine/%s-windows", p.wide ? "x86_64" : "i386");
	s.machine = p.machine;
	s.n_seen = s.n_miss = 0;
	if (p.machine != 0x14c && p.machine != 0x8664)
		win_bad(l, 1, "%s was made for %s processors. Look for a version for x64 or x86.", name, p.machine == 0xaa64 || p.machine == 0x1c4 || p.machine == 0x1c0 || p.machine == 0xa641 ? "ARM" : "other");
	else if (end > p.f.n + 4096)
		win_bad(l, 1, "%s is incomplete: a part of the file is missing. Copy or download it again.", name);
	else if (p.flags & 0x2000)
		win_bad(l, 1, "%s is a library, which belongs to a program and cannot be started by itself.", name);
	else if (p.subsystem == 1)
		win_bad(l, 1, "%s is a driver or a part of Windows, which cannot be started by itself.", name);
	else if (p.subsystem >= 10 && p.subsystem <= 13)
		win_bad(l, 1, "%s is a program for the start of a computer (EFI), not for Windows.", name);
	else if (l->net && !win_in(s.sys, "mscoree.dll", b, sizeof(b)))
		win_bad(l, 1, "%s was made for Microsoft's .NET, which the Windows programs here do not have. Look for a version of it that does not need .NET, or for a similar program in Software.", name);
	else if (!l->net) {
		pe_imports(&p, win_need, &s);
		win_missing(l, &s, name);
		/* what .NET 5 and later starts with: a small ordinary program, and the real one in a library beside it */
		snprintf(b, sizeof(b), "%.*s.runtimeconfig.json", (int)(strlen(path) - (*x ? strlen(x) + 1 : 0)), path);
		if (!access(b, F_OK)) {
			snprintf(b, sizeof(b), "%s/hostfxr.dll", s.dir);
			if (access(b, F_OK) && !win_path("C:\\Program Files\\dotnet\\host", b, sizeof(b)) && !win_path("C:\\Program Files (x86)\\dotnet\\host", b, sizeof(b))) {
				l->net = true;
				win_bad(l, 2, "%s%s needs Microsoft's .NET, which is not here. Many programs are offered a second time with .NET inside: look for a \"self-contained\" version.", l->bad ? "\n" : "", name);
			}
		}
	}
	pe_close(&p);
}
/* as the shell wants it */
static void win_quote(char *to, size_t max, const char *s)
{
	size_t n = 0;

	to[n++] = '\'';
	for (; *s && n + 6 < max; s++)
		if (*s == '\'')
			n += sprintf(to + n, "'\\''");
		else if (*s == '%')		/* in an entry of the menu %f and the like mean something else; so they get apart */
			n += sprintf(to + n, "%%''");
		else
			to[n++] = *s;
	to[n++] = '\'';
	to[n] = 0;
}
/* the command that starts what a shortcut leads to.  With arguments Wine's own "start" has to take them apart, which costs a moment */
static void win_command(const struct shortcut *s, char *to, size_t max)
{
	char at[PATH_MAX];

	memcpy(to, "wine ", 5);
	if (s->l.special || *s->l.args || strcasecmp(win_ext(s->l.target), "exe") || !win_path(s->l.target, at, sizeof(at)))
		snprintf(at, sizeof(at), "%s", s->path);
	win_quote(to + 5, max - 5, at);
}
#pragma GCC diagnostic pop
