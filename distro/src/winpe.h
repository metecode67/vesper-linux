/*
 * winpe.h: reads Windows programs (.exe, .dll), their shortcuts (.lnk) and Wine's registry, without starting Wine.
 * For winapp.c, which says what a program needs, and for filesd.c, which shows icons and what is in the start menu.
 */
#include <sys/mman.h>

typedef unsigned char u8;
typedef unsigned short u16;
typedef unsigned int u32;

static u16 le16(const u8 *p) { return p[0] | p[1] << 8; }
static u32 le32(const u8 *p) { return p[0] | p[1] << 8 | p[2] << 16 | (u32)p[3] << 24; }

/* ------------------------------------------------------------ files in memory */
struct file { const u8 *m; size_t n; };
static bool win_map(struct file *f, const char *path)
{
	int fd = open(path, O_RDONLY | O_CLOEXEC);
	struct stat s;

	f->m = NULL;
	f->n = 0;
	if (fd < 0)
		return false;
	if (!fstat(fd, &s) && S_ISREG(s.st_mode) && s.st_size) {
		f->m = mmap(NULL, s.st_size, PROT_READ, MAP_PRIVATE, fd, 0);
		if (f->m == MAP_FAILED)
			f->m = NULL;
		else
			f->n = s.st_size;
	} else {
		errno = EINVAL;
	}
	close(fd);
	return f->m;
}
static void win_unmap(struct file *f)
{
	if (f->m)
		munmap((void *)f->m, f->n);
	f->m = NULL;
}
static const u8 *part(const struct file *f, size_t at, size_t n) { return at <= f->n && n <= f->n - at ? f->m + at : NULL; }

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
/* at most n characters, up to a zero.  Lines and tabs become spaces: the lists are made of lines */
static void win_text(char *to, size_t max, const u8 *p, size_t n, bool wide)
{
	size_t i, o = 0;

	for (i = 0; p && i < n; i++) {
		u32 c = wide ? le16(p + 2 * i) : p[i];

		if (!c)
			break;
		if (c < 32)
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
	struct file f;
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
	h = part(&p->f, 0, 64);
	if (!h || memcmp(h, "MZ", 2))
		return false;
	at = le32(h + 60);
	h = part(&p->f, at, 24);
	if (!h || memcmp(h, "PE\0\0", 4)) {
		p->old = h && !memcmp(h, "NE", 2) ? 'W' : 'D';
		return false;
	}
	p->machine = le16(h + 4);
	p->n_sec = le16(h + 6);
	size = le16(h + 20);
	p->flags = le16(h + 22);
	o = part(&p->f, at + 24, size);
	p->sec = part(&p->f, at + 24 + size, p->n_sec * 40);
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
	struct file f;
	const u8 *h, *q;
	size_t at = 76;
	u32 flags, n, i;
	bool wide, ok = false;

	memset(l, 0, sizeof(*l));
	if (!win_map(&f, path))
		return false;
	h = part(&f, 0, 76);
	if (!h || le32(h) != 76 || le32(h + 4) != 0x21401)
		goto out;
	ok = true;
	flags = le32(h + 20);
	l->index = (int)le32(h + 56);
	wide = flags & 0x80;
	l->special = flags & 0x1000;	/* Windows Installer has to be asked where it leads */
	if (flags & 1) {
		q = part(&f, at, 2);
		at += q ? 2 + le16(q) : 0;
	}
	if (flags & 2) {
		q = part(&f, at, 28);
		n = q ? le32(q) : 0;
		if (q && (q = part(&f, at, n)) && n >= 28 && le32(q + 8) & 1) {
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

		if (!(flags & 1 << i) || !(q = part(&f, at, 2)))
			continue;
		n = le16(q);
		at += 2;
		q = part(&f, at, n << wide);
		if (q && to[i - 2].n)
			win_text((char *)l + to[i - 2].at, to[i - 2].n, q, n, wide);
		at += (size_t)n << wide;
	}
	while ((q = part(&f, at, 8)) && (n = le32(q)) >= 8 && (q = part(&f, at, n))) {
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
/* the icon of an .exe, .dll, .ico or .lnk, as a file .ico */
static u8 *win_icon(const char *path, size_t *n)
{
	char at[PATH_MAX];
	const char *x = win_ext(path);
	struct file f;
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
