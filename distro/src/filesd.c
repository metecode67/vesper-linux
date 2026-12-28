/*
 * filesd: does what the file manager in the page asks for, over /dev/hostfiles.
 *
 * A request is ID \0 WORD \0 ARGUMENT \0 ...  An answer is a letter, ID \0 and
 * data: d (a part of it), e (the end, it worked), x (it did not, and why),
 * p (progress: "DONE TOTAL NAME"), w (something changed where a watch is).
 * Work that takes a while is done by a child, so the rest can go on.
 */
#define _GNU_SOURCE
#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <limits.h>
#include <poll.h>
#include <pwd.h>
#include <signal.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/inotify.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#include "winpe.h"

#define PART 60000
#define TRASH "/root/.local/share/Trash"

static int host;
static char out[65536];
static size_t n_out, n_head;
static const char *req;			/* the ID of the request being worked on */

static void head(char kind) { n_out = n_head = 1 + sprintf(out, "%c%s", kind, req); }
static void flush_part(void)
{
	write(host, out, n_out);
	n_out = n_head;
}
static void put(const void *b, size_t n)	/* a piece that stays in one part, if it can */
{
	if (n_out + n > PART)
		flush_part();
	if (n > PART - 100)
		n = PART - 100;
	memcpy(out + n_out, b, n);
	n_out += n;
}
static void reply(char kind, const char *f, ...)
{
	va_list a;

	head(kind);
	va_start(a, f);
	n_out += vsnprintf(out + n_out, 4000, f, a);
	va_end(a);
	if (n_out > n_head + 3999)
		n_out = n_head + 3999;
	write(host, out, n_out);
}
static void fail(const char *what) { reply('x', "%s: %s", what, strerror(errno)); }
static void mkdirs(const char *path)
{
	char b[PATH_MAX], *p;

	snprintf(b, sizeof(b), "%s", path);
	for (p = b + 1; *p; p++)
		if (*p == '/') {
			*p = 0;
			mkdir(b, 0755);
			*p = '/';
		}
	mkdir(b, 0755);
}
static const char *base(const char *p)
{
	const char *s = strrchr(p, '/');

	return s && s[1] ? s + 1 : p;
}

/* ------------------------------------------------------------ looking */

static const char *user(uid_t u)
{
	static char b[40];
	static uid_t last = -1;
	struct passwd *p;

	if (u != last) {
		last = u;
		p = getpwuid(u);
		if (p)
			snprintf(b, sizeof(b), "%s", p->pw_name);
		else
			snprintf(b, sizeof(b), "%u", u);
	}
	return b;
}
static const char *group(gid_t g)
{
	static char b[40];
	static gid_t last = -1;
	struct group *p;

	if (g != last) {
		last = g;
		p = getgrgid(g);
		if (p)
			snprintf(b, sizeof(b), "%s", p->gr_name);
		else
			snprintf(b, sizeof(b), "%u", g);
	}
	return b;
}
/* "TYPE LINK MODE SIZE MTIME USER GROUP" \0 name \0 target \0 */
static bool entry(int dir, const char *path, const char *name)
{
	char b[8600], to[4096] = "";
	struct stat l, s;
	ssize_t n;
	int k;

	if (fstatat(dir, path, &l, AT_SYMLINK_NOFOLLOW))
		return false;
	s = l;
	if (S_ISLNK(l.st_mode)) {
		n = readlinkat(dir, path, to, sizeof(to) - 1);
		to[n > 0 ? n : 0] = 0;
		if (fstatat(dir, path, &s, 0))
			s = l;
	}
	k = 1 + sprintf(b, "%c %d %o %lld %lld %s ", S_ISDIR(s.st_mode) ? 'd' : S_ISREG(s.st_mode) ? '-' : S_ISLNK(s.st_mode) ? 'l' : S_ISCHR(s.st_mode) ? 'c' : S_ISBLK(s.st_mode) ? 'b' : S_ISFIFO(s.st_mode) ? 'p' : 's',
			S_ISLNK(l.st_mode), s.st_mode & 07777, (long long)s.st_size, (long long)s.st_mtime, user(s.st_uid));
	k += sprintf(b + k - 1, "%s", group(s.st_gid));
	k += 1 + snprintf(b + k, 300, "%s", name);
	k += 1 + snprintf(b + k, 4096, "%s", to);
	put(b, k);
	return true;
}
static void list(const char *path)
{
	char real[PATH_MAX];
	struct dirent *e;
	DIR *d;

	if (!realpath(path, real) || !(d = opendir(real))) {
		fail(path);
		return;
	}
	head('d');
	put(real, strlen(real) + 1);
	while ((e = readdir(d)))
		if (strcmp(e->d_name, ".") && strcmp(e->d_name, ".."))
			entry(dirfd(d), e->d_name, e->d_name);
	closedir(d);
	flush_part();
	reply('e', "");
}
static void read_file(const char *path, long long at, long long n)
{
	int fd = open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC);
	struct stat s;
	ssize_t r = 0;

	if (fd < 0 || fstat(fd, &s)) {
		fail(path);
	} else if (!S_ISREG(s.st_mode)) {
		errno = S_ISDIR(s.st_mode) ? EISDIR : EINVAL;
		fail(path);
	} else {
		head('d');
		while (n > 0 && (r = pread(fd, out + n_head, n < PART ? n : PART, at)) > 0) {
			n_out = n_head + r;
			flush_part();
			at += r;
			n -= r;
		}
		if (r < 0)
			fail(path);
		else
			reply('e', "%lld", (long long)s.st_size);
	}
	if (fd >= 0)
		close(fd);
}

/* ------------------------------------------------------- moving things */

static long long total, done;
static struct timespec told;
static char policy;

static void progress(const char *name, bool force)
{
	struct timespec t;

	clock_gettime(CLOCK_MONOTONIC, &t);
	if (!force && (t.tv_sec - told.tv_sec) * 1000 + (t.tv_nsec - told.tv_nsec) / 1000000 < 120)
		return;
	told = t;
	reply('p', "%lld %lld %s", done, total, name);
}
static void measure(const char *p, long long *bytes, long long *files)
{
	struct dirent *e;
	struct stat s;
	char b[PATH_MAX];
	DIR *d;

	if (lstat(p, &s))
		return;
	++*files;
	if (S_ISREG(s.st_mode))
		*bytes += s.st_size;
	if (!S_ISDIR(s.st_mode) || !(d = opendir(p)))
		return;
	while ((e = readdir(d)))
		if (strcmp(e->d_name, ".") && strcmp(e->d_name, "..") && snprintf(b, sizeof(b), "%s/%s", p, e->d_name) < (int)sizeof(b))
			measure(b, bytes, files);
	closedir(d);
}
static bool there(const char *p) { struct stat s; return !lstat(p, &s); }
static void free_name(char *to, size_t cap)	/* "a.txt" -> "a (2).txt" */
{
	char dir[PATH_MAX], stem[PATH_MAX], ext[256] = "", *s, *dot;
	int k = 2, n;

	snprintf(dir, sizeof(dir), "%s", to);
	s = strrchr(dir, '/');
	if (!s)
		return;
	*s++ = 0;
	snprintf(stem, sizeof(stem), "%s", s);
	dot = strrchr(stem, '.');
	if (dot && dot > stem + 4 && !strncmp(dot - 4, ".tar", 4))
		dot -= 4;
	if (dot && dot != stem && strlen(dot) < 12) {
		strcpy(ext, dot);
		*dot = 0;
	}
	s = strrchr(stem, '(');			/* counting goes on */
	if (s && s > stem && s[-1] == ' ' && sscanf(s, "(%d)%n", &k, &n) == 1 && !s[n])
		s[-1] = 0, k++;
	else
		k = 2;
	do
		snprintf(to, cap, "%s/%s (%d)%s", dir, stem, k++, ext);
	while (there(to));
}
static int copy_one(const char *from, const char *to)
{
	struct timespec tm[2];
	char b[PATH_MAX], c[PATH_MAX];
	struct dirent *e;
	struct stat s, t;
	int r = 0, in, o;
	ssize_t n;
	DIR *d;

	if (lstat(from, &s))
		return -1;
	if (S_ISDIR(s.st_mode)) {
		if (mkdir(to, 0700) && (errno != EEXIST || stat(to, &t) || !S_ISDIR(t.st_mode)))
			return -1;
		if (!(d = opendir(from)))
			return -1;
		while (!r && (e = readdir(d))) {
			if (!strcmp(e->d_name, ".") || !strcmp(e->d_name, ".."))
				continue;
			if (snprintf(b, sizeof(b), "%s/%s", from, e->d_name) >= (int)sizeof(b) || snprintf(c, sizeof(c), "%s/%s", to, e->d_name) >= (int)sizeof(c)) {
				errno = ENAMETOOLONG;
				r = -1;
			} else {
				r = copy_one(b, c);
			}
		}
		closedir(d);
	} else if (S_ISLNK(s.st_mode)) {
		n = readlink(from, b, sizeof(b) - 1);
		if (n < 0)
			return -1;
		b[n] = 0;
		if (policy == 's' && there(to))
			return 0;
		unlink(to);
		return symlink(b, to);
	} else if (S_ISREG(s.st_mode)) {
		static char buf[1 << 17];

		if (policy == 's' && there(to)) {
			done += s.st_size;
			return 0;
		}
		in = open(from, O_RDONLY | O_CLOEXEC);
		if (in < 0)
			return -1;
		if (!lstat(to, &t) && !S_ISREG(t.st_mode) && !S_ISDIR(t.st_mode))
			unlink(to);
		o = open(to, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
		if (o < 0) {
			close(in);
			return -1;
		}
		while (!r && (n = read(in, buf, sizeof(buf))) > 0) {
			r = write(o, buf, n) == n ? 0 : -1;
			done += n;
			progress(base(from), false);
		}
		if (n < 0)
			r = -1;
		close(in);
		if (close(o))
			r = -1;
	} else if (mknod(to, s.st_mode, s.st_rdev) && errno != EEXIST) {
		return -1;
	}
	if (!r) {
		tm[0] = s.st_atim; tm[1] = s.st_mtim;
		chown(to, s.st_uid, s.st_gid);
		chmod(to, s.st_mode & 07777);
		utimensat(AT_FDCWD, to, tm, 0);
	}
	return r;
}
static int remove_all(const char *p)
{
	struct dirent *e;
	struct stat s;
	char b[PATH_MAX];
	int r = 0;
	DIR *d;

	if (lstat(p, &s))
		return errno == ENOENT ? 0 : -1;
	if (!S_ISDIR(s.st_mode)) {
		done += S_ISREG(s.st_mode) ? s.st_size : 0;
		return unlink(p);
	}
	d = opendir(p);
	if (!d)
		return -1;
	while (!r && (e = readdir(d)))
		if (strcmp(e->d_name, ".") && strcmp(e->d_name, "..") && snprintf(b, sizeof(b), "%s/%s", p, e->d_name) < (int)sizeof(b)) {
			progress(e->d_name, false);
			r = remove_all(b);
		}
	closedir(d);
	return r ? r : rmdir(p);
}
static int move_one(const char *from, const char *to)
{
	struct stat s, t;

	if (!lstat(to, &t) && !lstat(from, &s) && S_ISDIR(t.st_mode) && S_ISDIR(s.st_mode)) {	/* into what is there */
		if (copy_one(from, to))
			return -1;
		return remove_all(from);
	}
	if (policy == 's' && there(to))
		return 0;
	if (!rename(from, to))
		return 0;
	if (errno != EXDEV && errno != EISDIR && errno != ENOTDIR && errno != EEXIST)
		return -1;
	if (there(to) && remove_all(to))
		return -1;
	if (copy_one(from, to)) {
		int e = errno;

		remove_all(to);
		errno = e;
		return -1;
	}
	return remove_all(from);
}
static bool inside(const char *dir, const char *p)	/* p is dir or somewhere in it */
{
	char a[PATH_MAX], b[PATH_MAX];
	size_t n;

	if (!realpath(dir, a) || !realpath(p, b))
		return false;
	n = strlen(a);
	return !strncmp(a, b, n) && (!b[n] || b[n] == '/' || n == 1);
}
static void transfer(char how, const char *to, char **src, int n)
{
	long long files = 0;
	char dst[PATH_MAX];
	struct stat s;
	int i;

	if (stat(to, &s) || !S_ISDIR(s.st_mode)) {
		errno = ENOTDIR;
		fail(to);
		return;
	}
	if (how != 'l')
		for (i = 0; i < n; i++)
			measure(src[i], &total, &files);
	progress("", true);
	for (i = 0; i < n; i++) {
		int r;

		if (snprintf(dst, sizeof(dst), "%s/%s", strcmp(to, "/") ? to : "", base(src[i])) >= (int)sizeof(dst)) {
			errno = ENAMETOOLONG;
			fail(src[i]);
			return;
		}
		if (how != 'l' && inside(src[i], to) && !lstat(src[i], &s) && S_ISDIR(s.st_mode)) {
			reply('x', "%s cannot go into itself", base(src[i]));
			return;
		}
		if (there(dst) && inside(dst, src[i]) && inside(src[i], dst)) {	/* onto itself */
			if (how == 'm')
				continue;
			free_name(dst, sizeof(dst));
		} else if ((policy == 'r' || how == 'l') && there(dst)) {
			free_name(dst, sizeof(dst));
		}
		r = how == 'c' ? copy_one(src[i], dst) : how == 'm' ? move_one(src[i], dst) : symlink(src[i], dst);
		if (r) {
			fail(base(src[i]));
			return;
		}
	}
	reply('e', "");
}

/* the trash, as freedesktop.org describes it */
static void trash(char **src, int n)
{
	char to[PATH_MAX], info[PATH_MAX + 32], when[40];
	time_t t = time(NULL);
	const char *p;
	FILE *f;
	int i;

	mkdirs(TRASH "/files");
	mkdirs(TRASH "/info");
	strftime(when, sizeof(when), "%Y-%m-%dT%H:%M:%S", localtime(&t));
	for (i = 0; i < n; i++) {
		if (!there(src[i])) {
			errno = ENOENT;
			fail(src[i]);
			return;
		}
		if (inside(src[i], TRASH)) {
			reply('x', "%s holds the trash", base(src[i]));
			return;
		}
		snprintf(to, sizeof(to), TRASH "/files/%s", base(src[i]));
		snprintf(info, sizeof(info), TRASH "/info/%s.trashinfo", base(to));
		if (there(to) || there(info))
			free_name(to, sizeof(to));
		snprintf(info, sizeof(info), TRASH "/info/%s.trashinfo", base(to));
		f = fopen(info, "w");
		if (!f) {
			fail(info);
			return;
		}
		fputs("[Trash Info]\nPath=", f);
		for (p = src[i]; *p; p++)
			if (isalnum((unsigned char)*p) || strchr("/._-~", *p))
				fputc(*p, f);
			else
				fprintf(f, "%%%02X", (unsigned char)*p);
		fprintf(f, "\nDeletionDate=%s\n", when);
		fclose(f);
		if (move_one(src[i], to)) {
			fail(base(src[i]));
			unlink(info);
			return;
		}
	}
	reply('e', "");
}
static bool trashed_from(const char *name, char *path)
{
	char info[PATH_MAX], line[PATH_MAX * 3], *p, *o = path;
	bool ok = false;
	FILE *f;

	snprintf(info, sizeof(info), TRASH "/info/%s.trashinfo", name);
	f = fopen(info, "r");
	while (f && !ok && fgets(line, sizeof(line), f))
		if (!strncmp(line, "Path=", 5)) {
			for (p = line + 5; *p && *p != '\n' && o < path + PATH_MAX - 1; p++) {
				unsigned c;

				if (*p == '%' && sscanf(p + 1, "%2x", &c) == 1)
					*o++ = c, p += 2;
				else
					*o++ = *p;
			}
			*o = 0;
			ok = true;
		}
	if (f)
		fclose(f);
	return ok;
}
static void restore(char **names, int n)
{
	char from[PATH_MAX], to[PATH_MAX], dir[PATH_MAX], *s;
	int i;

	for (i = 0; i < n; i++) {
		snprintf(from, sizeof(from), TRASH "/files/%s", base(names[i]));
		if (!trashed_from(base(names[i]), to)) {
			reply('x', "It is not known where %s was", base(names[i]));
			return;
		}
		strcpy(dir, to);
		s = strrchr(dir, '/');
		if (s && s != dir) {
			*s = 0;
			mkdirs(dir);
		}
		if (there(to))
			free_name(to, sizeof(to));
		if (move_one(from, to)) {
			fail(base(names[i]));
			return;
		}
		snprintf(from, sizeof(from), TRASH "/info/%s.trashinfo", base(names[i]));
		unlink(from);
	}
	reply('e', "");
}
static void delete(char **src, int n)
{
	char info[PATH_MAX];
	int i;

	for (i = 0; i < n; i++) {
		if (!strcmp(src[i], "/") || remove_all(src[i])) {
			fail(src[i]);
			return;
		}
		if (!strncmp(src[i], TRASH "/files/", sizeof(TRASH "/files/") - 1)) {
			snprintf(info, sizeof(info), TRASH "/info/%s.trashinfo", base(src[i]));
			unlink(info);
		}
	}
	reply('e', "");
}

/* ----------------------------------------------------------- programs */

static void environment(const char *cwd)
{
	setenv("HOME", "/root", 1); setenv("USER", "root", 1); setenv("LOGNAME", "root", 1); setenv("SHELL", "/bin/bash", 1);
	setenv("XDG_RUNTIME_DIR", "/run/user/0", 1); setenv("WAYLAND_DISPLAY", "wayland-0", 1); setenv("DISPLAY", ":0", 1); setenv("_JAVA_AWT_WM_NONREPARENTING", "1", 1); setenv("DBUS_SESSION_BUS_ADDRESS", "unix:path=/run/user/0/bus", 1);
	if (chdir(cwd) && chdir("/root"))
		chdir("/");
}
/* exec: all it prints goes to the page.  launch: only the end of it, if it fails */
static void run(const char *cwd, const char *cmd, bool quiet)
{
	char tail[2001];
	size_t n = 0;
	int p[2], st, fd;
	ssize_t r;
	pid_t c;

	if (pipe2(p, O_CLOEXEC)) {
		fail("pipe");
		return;
	}
	c = fork();
	if (!c) {
		signal(SIGPIPE, SIG_DFL);
		fd = open("/dev/null", O_RDONLY);
		dup2(fd, 0); dup2(p[1], 1); dup2(p[1], 2);
		environment(cwd);
		execl("/bin/bash", "-bash", "-lc", cmd, NULL);
		_exit(127);
	}
	close(p[1]);
	for (;;) {
		struct pollfd w = { .fd = p[0], .events = POLLIN };

		/* what a program leaves in the background may keep the pipe open */
		if (poll(&w, 1, 300) == 0) {
			if (waitpid(c, &st, WNOHANG) == c)
				goto ended;
			continue;
		}
		if (!quiet) {
			head('d');
			r = read(p[0], out + n_head, PART);
			if (r <= 0)
				break;
			n_out = n_head + r;
			flush_part();
			continue;
		}
		if (n > 1000) {
			memmove(tail, tail + n - 1000, 1000);
			n = 1000;
		}
		r = read(p[0], tail + n, 1000);
		if (r <= 0)
			break;
		n += r;
	}
	while (waitpid(c, &st, 0) < 0 && errno == EINTR)
		;
ended:
	tail[n] = 0;
	st = WIFEXITED(st) ? WEXITSTATUS(st) : 128 + WTERMSIG(st);
	if (quiet && st && st != 143 && st != 129)
		reply('x', "%d %s", st, tail);
	else
		reply('e', "%d", st);
}

static void field(const char *s) { put(s, strlen(s) + 1); }
static void unescape(char *s)			/* the values of .desktop files: \\ is one of them */
{
	static const char from[] = "sntr\\", to[] = " \n\t\r\\";
	const char *k;
	char *o = s;

	for (; *s; s++)
		*o++ = *s == '\\' && s[1] && (k = strchr(from, s[1])) ? s++, to[k - from] : *s;
	*o = 0;
}
static void one_app(const char *dir, const char *file)
{
	static const char *const keys[] = { "Name", "Comment", "Exec", "Icon", "Categories", "MimeType", "Terminal", "StartupWMClass", "NoDisplay", "Hidden", "Type", "Path" };
	enum { K = sizeof(keys) / sizeof(*keys) };
	char path[PATH_MAX], v[K][2048], line[4096], *e;
	bool on = false;
	FILE *f;
	int i;

	snprintf(path, sizeof(path), "%s/%s", dir, file);
	f = fopen(path, "r");
	if (!f)
		return;
	for (i = 0; i < K; i++)
		v[i][0] = 0;
	while (fgets(line, sizeof(line), f)) {
		line[strcspn(line, "\r\n")] = 0;
		if (line[0] == '[')
			on = !strcmp(line, "[Desktop Entry]");
		e = strchr(line, '=');
		if (!on || !e || line[0] == '#')
			continue;
		for (i = e - line; i && line[i - 1] == ' '; i--)
			;
		line[i] = *e++ = 0;
		e += strspn(e, " ");
		for (i = 0; i < K; i++)
			if (!strcmp(line, keys[i]) && !v[i][0])
				snprintf(v[i], sizeof(v[i]), "%s", e);
	}
	fclose(f);
	if (!v[0][0] || !strcmp(v[9], "true") || (v[10][0] && strcmp(v[10], "Application")))
		return;
	field(file);
	for (i = 0; i < K; i++)
		if (i != 9 && i != 10) {
			unescape(v[i]);
			field(v[i]);
		}
}
/* the whole of a small file in /proc */
static int slurp(const char *path, char *b, int max)
{
	int f = open(path, O_RDONLY | O_CLOEXEC), n = f < 0 ? -1 : read(f, b, max - 1);

	if (f >= 0)
		close(f);
	b[n < 0 ? 0 : n] = 0;
	return n;
}
/*
 * What the system monitor shows.  First a line of numbers: seconds since the start, memory in all and available, swap
 * in all and free (kB).  Then for every program: PID PPID STATE TICKS NICE THREADS KB, its name, its command line.
 */
static void procs(void)
{
	static const char *const keys[] = { "MemTotal:", "MemAvailable:", "SwapTotal:", "SwapFree:" };
	char path[300], b[4096], cmd[400], line[600], *p, *e;
	DIR *d = opendir("/proc");
	struct dirent *q;
	int i, n, len;

	head('d');
	slurp("/proc/uptime", b, sizeof(b));
	n = sprintf(line, "%ld", strtol(b, NULL, 10));
	slurp("/proc/meminfo", b, sizeof(b));
	for (i = 0; i < 4; i++) {
		p = strstr(b, keys[i]);
		n += sprintf(line + n, " %ld", p ? strtol(p + strlen(keys[i]), NULL, 10) : 0);
	}
	put(line, n + 1);
	while (d && (q = readdir(d))) {
		long ticks = 0, nice = 0, threads = 0, size, res = 0, shared = 0;
		int ppid = 0;
		char state = '?';

		if (!isdigit(q->d_name[0]))
			continue;
		snprintf(path, sizeof(path), "/proc/%s/cmdline", q->d_name);
		len = slurp(path, cmd, sizeof(cmd));
		if (len <= 0)			/* a thread of the kernel, or gone */
			continue;
		for (i = 0; i < len; i++)
			if (!cmd[i])
				cmd[i] = ' ';
		while (len && cmd[len - 1] == ' ')
			cmd[--len] = 0;
		snprintf(path, sizeof(path), "/proc/%s/stat", q->d_name);
		if (slurp(path, b, sizeof(b)) <= 0 || !(p = strchr(b, '(')) || !(e = strrchr(b, ')')))
			continue;
		*e = 0;
		for (i = 3, e = strtok(e + 2, " "); e; e = strtok(NULL, " "), i++)
			switch (i) {
			case 3: state = *e; break;
			case 4: ppid = atoi(e); break;
			case 14: case 15: ticks += atol(e); break;
			case 19: nice = atol(e); break;
			case 20: threads = atol(e); break;
			}
		n = snprintf(line, 100, "%s %d %c %ld %ld %ld ", q->d_name, ppid, state, ticks, nice, threads);
		snprintf(line + 100, 100, "%s", p + 1);
		snprintf(path, sizeof(path), "/proc/%s/statm", q->d_name);
		slurp(path, b, sizeof(b));
		sscanf(b, "%ld %ld %ld", &size, &res, &shared);
		n += sprintf(line + n, "%ld", (res - shared) * 4);
		if (n_out + n + strlen(line + 100) + len + 3 > PART)
			flush_part();
		put(line, n + 1);
		field(line + 100);
		field(cmd);
	}
	if (d)
		closedir(d);
	flush_part();
	reply('e', "");
}
static const char *const app_dirs[] = { "/root/.local/share", "/usr/local/share", "/usr/share", "/nix/profile/share", "/root/.nix-profile/share" };
/* what installers of Windows programs put into the start menu, as if there were .desktop files for it */
static struct shortcut_seen { char command[600]; struct shortcut_seen *next; } *shortcuts;
static void one_shortcut(struct shortcut *s, void *arg)
{
	char cmd[PATH_MAX * 2], id[PATH_MAX], dir[PATH_MAX];
	struct shortcut_seen *q;

	win_command(s, cmd, sizeof(cmd));
	for (q = shortcuts; q; q = q->next)	/* most are on the desktop as well */
		if (!strncmp(q->command, cmd, sizeof(q->command) - 1))
			return;
	q = calloc(1, sizeof(*q));
	snprintf(q->command, sizeof(q->command), "%s", cmd);
	q->next = shortcuts;
	shortcuts = q;
	snprintf(id, sizeof(id), "win:%s", s->folder);
	field(id);
	field(s->name);
	field(s->l.about);
	field(cmd);
	field(s->path);
	field("Wine;");
	field("");
	field("");
	field(win_base(s->l.target));		/* the class of its windows */
	field(s->hidden ? "true" : "");
	field(*s->l.dir && win_path(s->l.dir, dir, sizeof(dir)) ? dir : "");
}
static void apps(void)
{
	char dir[PATH_MAX];
	struct dirent *e;
	size_t i;
	DIR *d;

	head('d');
	for (i = 0; i < sizeof(app_dirs) / sizeof(*app_dirs); i++) {
		snprintf(dir, sizeof(dir), "%s/applications", app_dirs[i]);
		d = opendir(dir);
		while (d && (e = readdir(d)))
			if (strlen(e->d_name) > 8 && !strcmp(e->d_name + strlen(e->d_name) - 8, ".desktop"))
				one_app(dir, e->d_name);
		if (d)
			closedir(d);
	}
	win_menu(one_shortcut, NULL);
	while (shortcuts) {
		struct shortcut_seen *q = shortcuts;

		shortcuts = q->next;
		free(q);
	}
	flush_part();
	reply('e', "");
}
/* what a Windows program is, for the page: see struct win_look */
static void look_at(const char *path)
{
	static struct win_look l;
	char b[60];

	win_look(&l, path);
	head('d');
	snprintf(b, sizeof(b), "%d %d %d %d", l.bad, l.bits, l.console, l.net);
	field(b);
	field(l.kind);
	field(l.name);
	field(l.company);
	field(l.version);
	field(l.path);
	field(l.why);
	flush_part();
	reply('e', "");
}
static void own_icon(const char *path)
{
	size_t n, i, k;
	u8 *b = win_icon(path, &n);

	if (!b) {
		reply('x', "No icon");
		return;
	}
	head('d');
	for (i = 0; i < n; i += k) {
		k = n - i < 50000 ? n - i : 50000;
		put(b + i, k);
	}
	flush_part();
	reply('e', "");
}
static void find_icon(const char *name)
{
	static const char *const at[] = { "icons/hicolor/scalable/apps", "icons/hicolor/64x64/apps", "icons/hicolor/48x48/apps", "icons/hicolor/128x128/apps", "icons/hicolor/256x256/apps", "icons/hicolor/32x32/apps", "icons/Adwaita/scalable/apps", "icons/gnome/48x48/apps", "pixmaps" };
	static const char *const ext[] = { "", ".svg", ".png" };
	char p[PATH_MAX];
	size_t i, j, k;

	if (name[0] == '/') {
		read_file(name, 0, 300000);
		return;
	}
	for (i = 0; i < sizeof(app_dirs) / sizeof(*app_dirs); i++)
		for (j = 0; j < sizeof(at) / sizeof(*at); j++)
			for (k = 0; k < 3; k++) {
				struct stat s;

				snprintf(p, sizeof(p), "%s/%s/%s%s", app_dirs[i], at[j], name, ext[k]);
				if (!stat(p, &s) && S_ISREG(s.st_mode)) {
					read_file(p, 0, 300000);
					return;
				}
			}
	errno = ENOENT;
	fail(name);
}

/* --------------------------------------------------------------- main */

static struct { pid_t pid; char id[16]; } jobs[64];
static struct { int wd; char id[16]; } watches[64];
static int ino;

static void handle(char *m, size_t n)
{
	char *a[1024], *w;
	int c = 0, i;
	size_t o;
	pid_t p;

	m[n] = 0;
	for (o = 0; o < n && c < 1023; o += strlen(m + o) + 1)
		a[c++] = m + o;
	a[c] = NULL;
	if (c < 2 || strlen(a[0]) > 15)
		return;
	req = a[0];
	w = a[1];
#define IS(name, args) (!strcmp(w, name) && c >= 2 + (args))
	if (IS("list", 1)) {
		list(a[2]);
	} else if (IS("stat", 1)) {
		head('d');
		for (i = 2; i < c; i++)
			entry(AT_FDCWD, a[i], a[i]);
		flush_part();
		reply('e', "");
	} else if (IS("read", 3)) {
		read_file(a[2], atoll(a[3]), atoll(a[4]));
	} else if (IS("mkdir", 1)) {
		if (mkdir(a[2], 0755)) fail(base(a[2])); else reply('e', "");
	} else if (IS("mkdirs", 1)) {
		mkdirs(a[2]);
		reply('e', "");
	} else if (IS("new", 1)) {
		i = open(a[2], O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0644);
		if (i < 0) {
			fail(base(a[2]));
		} else {
			if (c > 3)
				write(i, a[3], strlen(a[3]));
			close(i);
			reply('e', "");
		}
	} else if (IS("rename", 2)) {
		if (there(a[3])) {
			errno = EEXIST;
			fail(base(a[3]));
		} else if (rename(a[2], a[3]) && errno != EXDEV) {
			fail(base(a[2]));
		} else if (there(a[2])) {
			goto job;
		} else {
			reply('e', "");
		}
	} else if (IS("space", 1)) {
		struct statvfs s;

		if (statvfs(a[2], &s))
			fail(a[2]);
		else
			reply('e', "%llu %llu", (unsigned long long)s.f_bavail * s.f_frsize, (unsigned long long)s.f_blocks * s.f_frsize);
	} else if (IS("procs", 0)) {
		procs();
	} else if (IS("end", 2)) {
		if (kill(atoi(a[2]), atoi(a[3])))
			fail(a[2]);
		else
			reply('e', "");
	} else if (IS("apps", 0)) {
		apps();
	} else if (IS("icon", 1) && (a[2][0] != '/' || !win_has_icon(a[2]))) {
		find_icon(a[2]);
	} else if (IS("watch", 1)) {
		for (i = 0; i < 63 && watches[i].wd; i++)
			;
		watches[i].wd = inotify_add_watch(ino, a[2], IN_CREATE | IN_DELETE | IN_MOVED_FROM | IN_MOVED_TO | IN_CLOSE_WRITE | IN_ATTRIB | IN_DELETE_SELF | IN_MOVE_SELF | IN_ONLYDIR);
		if (watches[i].wd < 0)
			watches[i].wd = 0;
		else
			strcpy(watches[i].id, req);
	} else if (IS("unwatch", 1)) {
		for (i = 0; i < 64; i++)
			if (watches[i].wd && !strcmp(watches[i].id, a[2])) {
				int wd = watches[i].wd, j;

				watches[i].wd = 0;
				for (j = 0; j < 64 && watches[j].wd != wd; j++)
					;
				if (j == 64)		/* the kernel gives one number per directory */
					inotify_rm_watch(ino, wd);
			}
	} else if (IS("cancel", 1)) {
		for (i = 0; i < 64; i++)
			if (jobs[i].pid && !strcmp(jobs[i].id, a[2])) {
				kill(-jobs[i].pid, SIGTERM);
				req = a[2];
				reply('x', "Stopped");
			}
	} else {
job:
		p = fork();
		if (p) {
			for (i = 0; i < 63 && jobs[i].pid; i++)
				;
			jobs[i].pid = p;
			strcpy(jobs[i].id, req);
			return;
		}
		setsid();
		signal(SIGPIPE, SIG_IGN);
		if (IS("copy", 3) || IS("move", 3) || IS("link", 3)) {
			policy = a[2][0];
			transfer(w[0], a[3], a + 4, c - 4);
		} else if (IS("rename", 2)) {
			policy = 'o';
			if (move_one(a[2], a[3])) fail(base(a[2])); else reply('e', "");
		} else if (IS("trash", 1)) {
			policy = 'o';
			trash(a + 2, c - 2);
		} else if (IS("restore", 1)) {
			policy = 'o';
			restore(a + 2, c - 2);
		} else if (IS("delete", 1)) {
			delete(a + 2, c - 2);
		} else if (IS("size", 1)) {
			long long files = 0;

			for (i = 2; i < c; i++)
				measure(a[i], &total, &files);
			reply('e', "%lld %lld", total, files);
		} else if (IS("icon", 1)) {		/* these two read what may be large, or change meanwhile */
			own_icon(a[2]);
		} else if (IS("winapp", 1)) {
			look_at(a[2]);
		} else if (IS("exec", 2) || IS("launch", 2)) {
			run(a[2], a[3], w[0] == 'l');
		} else {
			reply('x', "%s: not something this can do", w);
		}
		_exit(0);
	}
}
/* What the browser wants is work for webd, which lives longer than one request and answers by itself. */
static void web(char *m, size_t n)
{
	static int to = -1;
	int s[2], i;

	for (i = 0; i < 2; i++) {
		if (to >= 0 && send(to, m, n, MSG_NOSIGNAL) == n)
			return;
		if (to >= 0)
			close(to);
		socketpair(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0, s);
		setsockopt(s[0], SOL_SOCKET, SO_SNDBUF, &(int){ 1 << 20 }, sizeof(int));
		if (!fork()) {
			int h = fcntl(host, F_DUPFD, 10), r = fcntl(s[1], F_DUPFD, 10);

			dup2(r, 3);
			dup2(h, 4);
			close(h);
			close(r);
			execl("/usr/lib/vesper/webd", "webd", NULL);
			_exit(127);
		}
		close(s[1]);
		to = s[0];
	}
	req = m;
	reply('x', "The network service does not run");
}
static void wake(int sig) { }
int main(void)
{
	struct sigaction chld = { .sa_handler = wake };	/* ends poll() */
	static char m[65537];
	struct pollfd p[2];
	ssize_t n;
	pid_t c;
	int i, st;

	host = open("/dev/hostfiles", O_RDWR | O_NONBLOCK | O_CLOEXEC);
	if (host < 0) {
		perror("/dev/hostfiles");
		return 1;
	}
	sigaction(SIGCHLD, &chld, NULL);
	nice(-5);
	ino = inotify_init1(IN_NONBLOCK | IN_CLOEXEC);
	mkdirs("/root/Desktop");
	req = "0";
	reply('e', "");			/* hello */
	p[0] = (struct pollfd){ .fd = host, .events = POLLIN };
	p[1] = (struct pollfd){ .fd = ino, .events = POLLIN };
	for (;;) {
		poll(p, 2, 2000);
		while ((n = read(host, m, sizeof(m) - 1)) > 0) {
			size_t k = strnlen(m, n) + 1;

			if (k < n && (!strncmp(m + k, "web", 3) || !strncmp(m + k, "cookie", 6)))
				web(m, n);
			else
				handle(m, n);
		}
		while ((n = read(ino, m, sizeof(m))) > 0) {
			ssize_t o;
			int last = -1;

			for (o = 0; o < n;) {
				struct inotify_event *e = (void *)(m + o);

				if (e->wd != last && !(e->mask & IN_IGNORED))
					for (i = 0; i < 64; i++)
						if (watches[i].wd == e->wd) {
							req = watches[i].id;
							reply('w', "");
						}
				last = e->wd;
				o += sizeof(*e) + e->len;
			}
		}
		while ((c = waitpid(-1, &st, WNOHANG)) > 0)
			for (i = 0; i < 64; i++)
				if (jobs[i].pid == c) {
					if (WIFSIGNALED(st) && WTERMSIG(st) != SIGTERM) {
						req = jobs[i].id;
						reply('x', "It broke off (signal %d)", WTERMSIG(st));
					}
					jobs[i].pid = 0;
				}
	}
}
