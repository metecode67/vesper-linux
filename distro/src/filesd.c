/*
 * filesd: does what the file manager in the page asks for, over /dev/hostfiles.
 *
 * A request is ID \0 WORD \0 ARGUMENT \0 ...  An answer is a letter, ID \0 and
 * data: d (a part of it), e (the end, it worked), x (it did not, and why),
 * p (progress: "DONE TOTAL NAME" \0 "FILES", in bytes, -1 while it still counts), q (a question,
 * see "moving things"), w (something changed where a watch is).
 * Work that takes a while is done by a child, so the rest can go on: "pause ID", "resume ID", "cancel ID", "answer ID LETTER".
 */
#define _GNU_SOURCE
#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <fnmatch.h>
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
#include <sys/file.h>
#include <sys/inotify.h>
#include <sys/sendfile.h>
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
static void field(const char *s) { put(s, strlen(s) + 1); }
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
static void above(char *p)		/* the directories that it is in */
{
	char *s = strrchr(p, '/');

	if (!s || s == p)
		return;
	*s = 0;
	mkdirs(p);
	*s = '/';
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
static void put_entry(const struct stat *s, bool link, const char *name, const char *to)
{
	char b[8600];
	int k;

	k = 1 + sprintf(b, "%c %d %o %lld %lld %s ", S_ISDIR(s->st_mode) ? 'd' : S_ISREG(s->st_mode) ? '-' : S_ISLNK(s->st_mode) ? 'l' : S_ISCHR(s->st_mode) ? 'c' : S_ISBLK(s->st_mode) ? 'b' : S_ISFIFO(s->st_mode) ? 'p' : 's',
			link, s->st_mode & 07777, (long long)s->st_size, (long long)s->st_mtime, user(s->st_uid));
	k += sprintf(b + k - 1, "%s", group(s->st_gid));
	k += 1 + snprintf(b + k, 4096, "%s", name);
	k += 1 + snprintf(b + k, 4096, "%s", to);
	put(b, k);
}
static bool entry(int dir, const char *path, const char *name)
{
	char to[4096] = "";
	struct stat l, s;
	ssize_t n;

	if (fstatat(dir, path, &l, AT_SYMLINK_NOFOLLOW))
		return false;
	s = l;
	if (S_ISLNK(l.st_mode)) {
		n = readlinkat(dir, path, to, sizeof(to) - 1);
		to[n > 0 ? n : 0] = 0;
		if (fstatat(dir, path, &s, 0))
			s = l;
	}
	put_entry(&s, S_ISLNK(l.st_mode), name, to);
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

/*
 * A job is a child of its own.  The page may let it wait (SIGSTOP), and end it (SIGTERM): then it takes away what is only
 * half there.  With the policy 'a' it asks, "q", and reads the answer, a letter, from `answers`:
 *   there FROM TO and an entry of each: r keep both, o replace (folders: put together), s leave it out
 *   full NAME NEEDED FREE, bad NAME WHY: t try again, s leave it out
 * x ends the job; a large letter is meant for all that follow.  The same letters are policies.
 *
 * What a job did is in the file `log` in a directory with its number below UNDO, together with what it replaced:
 *   C path time size  a file was made       D path  a directory was made      R path mode  one was removed
 *   M from to         something was moved   T name path  put into the trash   B file path  this was at path
 *   L path            this was replaced and is lost, because it was on another file system
 */
#define UNDO "/root/.cache/vesper/undo"

static long long total, done, files, skipped;
static struct timespec told;
static char policy = 'o';
static bool asks, leave_bad;		/* leave_bad: "leave it out" for all that does not work */
static int answers = -1;
static volatile sig_atomic_t stopped;
static FILE *notes;
static int kept;
static char from[PATH_MAX + 260], to[PATH_MAX + 260];	/* what is being worked on; longer and shorter with the directories */
static char trouble_at[PATH_MAX + 260];
static int trouble;		/* why it ended, and where */

static void on_stop(int sig) { stopped = 1; }
static bool stop(void)
{
	if (stopped)
		errno = ECANCELED;
	return stopped;
}
static void progress(const char *name, bool force)
{
	struct timespec t;

	clock_gettime(CLOCK_MONOTONIC, &t);
	if (!force && (t.tv_sec - told.tv_sec) * 1000 + (t.tv_nsec - told.tv_nsec) / 1000000 < 120)
		return;
	told = t;
	reply('p', "%lld %lld %s%c%lld", done, total, name, 0, files);
}
static bool there(const char *p) { struct stat s; return !lstat(p, &s); }
static const char *undo_dir(const char *id) { static char b[100]; snprintf(b, sizeof(b), UNDO "/%s", id); return b; }
static void note(char what, const char *a, const char *b)
{
	if (!notes)
		return;
	fputc(what, notes);
	fwrite(a, strlen(a) + 1, 1, notes);
	fwrite(b, strlen(b) + 1, 1, notes);
}
static void note_file(const char *path)
{
	char b[80];
	struct stat s;

	if (!notes || lstat(path, &s))
		return;
	snprintf(b, sizeof(b), "%lld.%ld %lld", (long long)s.st_mtim.tv_sec, s.st_mtim.tv_nsec, (long long)s.st_size);
	note('C', path, b);
}
static void begin_notes(void)
{
	char b[120];

	mkdirs(undo_dir(req));
	snprintf(b, sizeof(b), "%s/log", undo_dir(req));
	notes = fopen(b, "we");
	if (notes)
		flock(fileno(notes), LOCK_EX | LOCK_NB);	/* see held() */
}
/* a job works with this directory below UNDO, writes into it or takes back what it says: hands off */
static bool held(const char *id)
{
	char b[400];
	bool is;
	int fd;

	snprintf(b, sizeof(b), UNDO "/%s/log", id);
	fd = open(b, O_RDONLY | O_CLOEXEC);
	if (fd < 0)
		return false;
	is = flock(fd, LOCK_EX | LOCK_NB) && errno == EWOULDBLOCK;
	close(fd);
	return is;
}
/* the end of a job: how much was left out, or why it did not work */
static void finish(bool ok)
{
	if (notes)
		fclose(notes);
	notes = NULL;
	if (stopped)
		reply('x', "Stopped");
	else if (ok)
		reply('e', "%lld", skipped);
	else
		reply('x', "%s: %s", base(trouble_at), strerror(trouble));
}
static bool failed(const char *path)	/* false, for finish() */
{
	trouble = errno;
	snprintf(trouble_at, sizeof(trouble_at), "%s", path);
	return false;
}

/* -> bytes and files in p, which are added; tells when it takes long */
static void measure(const char *p, long long *bytes, long long *n)
{
	struct dirent *e;
	struct stat s;
	char b[PATH_MAX];
	DIR *d;

	if (stopped || lstat(p, &s))
		return;
	if (!(++*n & 63))
		progress(base(p), false);
	if (S_ISREG(s.st_mode))
		*bytes += s.st_size;
	if (!S_ISDIR(s.st_mode) || !(d = opendir(p)))
		return;
	while ((e = readdir(d)))
		if (strcmp(e->d_name, ".") && strcmp(e->d_name, "..") && snprintf(b, sizeof(b), "%s/%s", p, e->d_name) < (int)sizeof(b))
			measure(b, bytes, n);
	closedir(d);
}
static size_t cut(const char *s, size_t most)	/* how much of a name fits, whole letters */
{
	size_t n = strlen(s);

	if (n > most)
		for (n = most; n && (s[n] & 0xc0) == 0x80; n--)
			;
	return n;
}
static size_t longest = NAME_MAX;	/* a name may be */
static void free_name(char *to, size_t cap)	/* "a.txt" -> "a (2).txt" */
{
	char dir[PATH_MAX + 260], stem[PATH_MAX], ext[256] = "", no[24], *s, *dot;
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
	do {
		n = sprintf(no, " (%d)", k++) + strlen(ext);
		snprintf(to, cap, "%s/%.*s%s%s", dir, (int)cut(stem, longest - n), stem, no, ext);
	} while (there(to));
}
static int remove_all(const char *p)
{
	struct dirent *e;
	struct stat s;
	char b[PATH_MAX];
	int r = 0;
	DIR *d;

	if (stop())
		return -1;
	if (lstat(p, &s))
		return errno == ENOENT ? 0 : -1;
	if (!S_ISDIR(s.st_mode)) {
		files++;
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
	files++;
	return r ? r : rmdir(p);
}
#define OLD "/root/.cache/vesper/old"
static void forget(const char *id)	/* NULL: all, but not what a job is still busy with */
{
	static int n;
	char a[400], b[100];
	struct dirent *e;
	DIR *d = id ? NULL : opendir(UNDO);

	mkdirs(OLD);			/* out of the way at once, it is taken away in the background */
	while (id || (d && (e = readdir(d)))) {
		snprintf(a, sizeof(a), UNDO "/%s", id ? id : e->d_name);
		snprintf(b, sizeof(b), OLD "/%lld-%d", (long long)time(NULL), ++n);
		if (id || (strcmp(e->d_name, ".") && strcmp(e->d_name, "..") && !held(e->d_name)))
			rename(a, b);
		if (id)
			break;
	}
	if (d)
		closedir(d);
	if (!fork()) {
		nice(5);
		remove_all(OLD);
		_exit(0);
	}
}
/* What other jobs replaced can no longer be brought back: it is in the way */
static bool forget_all(void)
{
	bool any = false;
	struct dirent *e;
	char b[600];
	DIR *d = opendir(UNDO);

	while (d && (e = readdir(d)))
		if (e->d_name[0] != '.' && strcmp(e->d_name, req) && !held(e->d_name)) {
			long long bytes = 0, n = 0;

			snprintf(b, sizeof(b), UNDO "/%s", e->d_name);
			measure(b, &bytes, &n);
			any |= bytes > 1 << 20;
			remove_all(b);
		}
	if (d)
		closedir(d);
	return any;
}

/* sends the question in `out` */
static char question(void)
{
	char c = 'x';

	if (stopped)
		return 'x';
	flush_part();
	while (read(answers, &c, 1) < 0 && errno == EINTR && !stopped)
		;
	if (c == 'x')
		stopped = 1;
	return c;
}
/* Something did not work, see errno.  -> true: try again.  false: leave it out, or it ends here (stopped, or nobody to ask) */
static bool again(const char *path)
{
	int e = errno;
	char c, b[100];
	struct statvfs v;
	struct stat s;

	if (stopped || !asks || e == ECANCELED)
		return false;
	if ((e == ENOSPC || e == EDQUOT) && forget_all())
		return true;
	if (leave_bad) {
		skipped++;
		return false;
	}
	head('q');
	if (e == ENOSPC || e == EDQUOT) {
		char dir[PATH_MAX + 260], *p;

		strcpy(dir, to);
		if ((p = strrchr(dir, '/')) && p != dir)
			*p = 0;
		field("full"); field(path);
		snprintf(b, sizeof(b), "%lld", total > done ? total - done : lstat(path, &s) ? 0 : (long long)s.st_size);
		field(b);
		snprintf(b, sizeof(b), "%lld", statvfs(dir, &v) ? 0 : (long long)v.f_bavail * v.f_frsize);
		field(b);
	} else {
		field("bad"); field(path); field(strerror(e));
	}
	c = question();
	if (c == 't')
		return true;
	leave_bad = c == 'S';
	skipped++;
	errno = e;
	return false;
}

/* What is at `path` makes room, but not for good: it is there until the new one is complete, however this ends */
static char aside[PATH_MAX + 260];
static bool aside_near;		/* on another file system, or when there is no room for notes, it waits next to its place */
static int set_aside(const char *path)
{
	aside[0] = 0;
	aside_near = false;
	if (notes) {
		snprintf(aside, sizeof(aside), "%s/%d", undo_dir(req), ++kept);
		if (!rename(path, aside)) {
			note('B', aside, path);
			return 0;
		}
	}
	strcpy(aside, path);
	do
		sprintf(strrchr(aside, '/') + 1, ".replaced-%s-%d", req, ++kept);
	while (there(aside));
	aside_near = !rename(path, aside);
	if (aside_near)
		return 0;
	aside[0] = 0;
	if (errno == EXDEV)		/* a directory of the image cannot get another name */
		errno = EISDIR;
	return -1;
}
/* the new one is there */
static void replaced(void)
{
	sig_atomic_t s = stopped;

	if (aside[0] && aside_near) {
		note('L', to, "");
		stopped = 0;		/* this much is still to be done */
		remove_all(aside);
		stopped |= s;
	}
	aside[0] = 0;
}
/* Something is at `to` already, or not.  -> 1: go on, perhaps with another name in `to`; 0: leave it out; -1: stop */
static int settle(const struct stat *s, bool top)
{
	bool dirs;
	struct stat t;
	long long n = 0;
	char c = policy;

	aside[0] = 0;
	if (lstat(to, &t))
		return 1;
	dirs = S_ISDIR(s->st_mode) && S_ISDIR(t.st_mode);
	if (dirs && !top)		/* it was asked at the top whether to put them together */
		return 1;
	if (c == 'a') {
		head('q');
		field("there"); field(from); field(to);
		put_entry(s, false, base(from), ""); put_entry(&t, false, base(to), "");
		c = question();
		if (c == 'x') {
			errno = ECANCELED;
			return -1;
		}
		if (isupper((unsigned char)c))
			policy = c = tolower(c);
	}
	if (c == 'w')
		return 1;
	if (c == 's') {
		measure(from, &done, &n);
		files += n;
		skipped++;
		return 0;
	}
	if (c == 'r') {
		free_name(to, sizeof(to));
		return 1;
	}
	return dirs ? 1 : set_aside(to) ? -1 : 1;
}

/* The contents of a file, holes stay holes.  The kernel copies, nothing comes here. */
static int copy_data(int in, int o, const struct stat *s)
{
	static char buf[1 << 17];
	bool holes = s->st_blocks < s->st_size / 512 - 8, plain = false;
	off_t at = 0;
	ssize_t n;

	if (!holes && s->st_size > 1 << 20 && fallocate(o, FALLOC_FL_KEEP_SIZE, 0, s->st_size) && errno == ENOSPC)
		return -1;		/* rather now than after some GB */
	for (;;) {
		if (stop())
			return -1;
		if (holes) {
			off_t d = lseek(in, at, SEEK_DATA);

			if (d < 0 && errno == ENXIO)
				break;
			if (d >= 0) {
				done += d - at;
				lseek(o, at = d, SEEK_SET);
			}
		}
		if (!plain) {
			n = sendfile(o, in, &at, 1 << 20);
			if (n < 0 && (errno == EINVAL || errno == ENOSYS)) {
				plain = true;
				continue;
			}
		} else {
			n = pread(in, buf, sizeof(buf), at);
			errno = ENOSPC;		/* if only a part of it is written */
			if (n > 0 && write(o, buf, n) != n)
				return -1;
			if (n > 0)
				at += n;
		}
		if (n < 0 && errno == EINTR)
			continue;
		if (n < 0)
			return -1;
		if (!n)
			break;
		done += n;
		progress(base(from), false);
	}
	return holes ? ftruncate(o, s->st_size) : 0;
}
static void same_as(const char *p, const struct stat *s)
{
	struct timespec tm[2] = { s->st_atim, s->st_mtim };

	lchown(p, s->st_uid, s->st_gid);
	if (!S_ISLNK(s->st_mode))
		chmod(p, s->st_mode & 07777);
	utimensat(AT_FDCWD, p, tm, AT_SYMLINK_NOFOLLOW);
}
/* one thing that is not a directory; nothing is at `to` */
static int copy_leaf(const struct stat *s)
{
	char b[PATH_MAX];
	long long was = done;
	int in, o, r, e;
	ssize_t n;

	if (S_ISLNK(s->st_mode)) {
		n = readlink(from, b, sizeof(b) - 1);
		if (n < 0)
			return -1;
		b[n] = 0;
		if (symlink(b, to))
			return -1;
	} else if (S_ISREG(s->st_mode)) {
		in = open(from, O_RDONLY | O_CLOEXEC);
		if (in < 0)
			return -1;
		o = open(to, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
		if (o < 0) {
			e = errno;
			close(in);
			errno = e;
			return -1;
		}
		r = copy_data(in, o, s);
		e = errno;
		close(in);
		if (close(o) && !r)
			r = -1, e = errno;
		if (r) {
			unlink(to);
			done = was;
			errno = e;
			return -1;
		}
	} else if (mknod(to, s->st_mode, s->st_rdev)) {
		return -1;
	}
	same_as(to, s);
	return 0;
}
/* from -> to, with all that is in it.  -> 0 also where something was left out after a question */
static int carry(bool move, bool top)
{
	size_t nf = strlen(from);
	char name[256], was[256], b[40];
	struct dirent *e;
	struct stat s;
	bool made;
	int r = 0, err;
	DIR *d;

	if (stop())
		return -1;
	files++;
	progress(base(from), false);
	snprintf(was, sizeof(was), "%s", base(to));
retry:
	strcpy(strrchr(to, '/') + 1, was);	/* settle() may have found another name */
	if (lstat(from, &s))
		goto bad;
	r = settle(&s, top);
	if (r <= 0) {
		if (r < 0 && errno != ECANCELED)
			goto bad;
		return r;
	}
	r = 0;
	if (move && !(S_ISDIR(s.st_mode) && there(to))) {
		if (!rename(from, to)) {
			replaced();
			note('M', from, to);
			return 0;
		}
		if (errno != EXDEV)
			goto bad;
	}
	if (!S_ISDIR(s.st_mode)) {
		r = copy_leaf(&s);
		if (!r && move && unlink(from)) {
			err = errno;
			unlink(to);
			errno = err;
			r = -1;
		}
		if (r)
			goto bad;
		replaced();
		if (move)
			note('M', from, to);
		else
			note_file(to);
		return 0;
	}
	made = !mkdir(to, 0700);
	if (!made && errno != EEXIST)
		goto bad;
	replaced();
	if (made)
		note('D', to, "");
	d = opendir(from);
	if (!d)
		goto bad;
	while (!r && (errno = 0, e = readdir(d))) {
		size_t n = strlen(e->d_name), nt = strlen(to);

		if (!strcmp(e->d_name, ".") || !strcmp(e->d_name, ".."))
			continue;
		if (n > 255 || nf + n + 2 > PATH_MAX || nt + n + 2 > PATH_MAX) {
			errno = ENAMETOOLONG;
			failed(e->d_name);
			again(e->d_name);
			r = asks && !stopped ? 0 : -1;
			continue;
		}
		strcpy(name, e->d_name);
		sprintf(from + nf, "/%s", name);
		sprintf(to + nt, "/%s", name);
		r = carry(move, false);
		from[nf] = to[nt] = 0;
	}
	err = r ? 0 : errno;
	closedir(d);
	if (r)
		return -1;
	if (made)
		same_as(to, &s);
	errno = err;
	if (err)			/* it could not be read to its end */
		goto bad;
	if (move && !rmdir(from)) {	/* it stays if something in it does */
		snprintf(b, sizeof(b), "%o", s.st_mode & 07777);
		note('R', from, b);
	}
	return 0;
bad:
	err = errno;
	if (aside[0])			/* what was to be replaced comes back */
		rename(aside, to);
	aside[0] = 0;
	errno = err;
	if (again(from))
		goto retry;
	if (asks && !stopped)
		return 0;
	trouble = err;
	strcpy(trouble_at, from);
	return -1;
}
static int go(const char *a, const char *b, bool move)
{
	snprintf(from, sizeof(from), "%s", a);
	snprintf(to, sizeof(to), "%s", b);
	return carry(move, true);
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
static bool same_link(const char *a, const char *b)	/* one that leads nowhere has no real path */
{
	struct stat s, t;

	return !lstat(a, &s) && !lstat(b, &t) && S_ISLNK(s.st_mode) && s.st_ino == t.st_ino && s.st_dev == t.st_dev;
}
/* "copy", "move", "link": c, m, l */
static void transfer(char how, const char *dir, char **src, int n)
{
	char b[PATH_MAX + 260];
	struct stat s, d;
	int i, r = 0;

	if (stat(dir, &d) || !S_ISDIR(d.st_mode)) {
		errno = ENOTDIR;
		finish(failed(dir));
		return;
	}
	done = -1;			/* counting */
	for (i = 0; i < n && how != 'l'; i++)
		if (how == 'c' || (!lstat(src[i], &s) && s.st_dev != d.st_dev))
			measure(src[i], &total, &files);
	done = files = 0;
	begin_notes();
	for (i = 0; i < n && !r; i++) {
		snprintf(b, sizeof(b), "%s/%s", strcmp(dir, "/") ? dir : "", base(src[i]));
		if (how != 'l' && !lstat(src[i], &s) && S_ISDIR(s.st_mode) && inside(src[i], dir)) {
			reply('x', "%s cannot go into itself", base(src[i]));
			return;
		}
		if (there(b) && (how == 'l' || (inside(b, src[i]) && inside(src[i], b)) || same_link(src[i], b))) {	/* onto itself */
			if (how == 'm')
				continue;
			free_name(b, sizeof(b));
		}
		if (how == 'l') {
			r = symlink(src[i], b);
			if (r)
				failed(src[i]);
			else
				note_file(b);
		} else {
			r = go(src[i], b, how == 'm');
		}
	}
	finish(!r);
}
static int shift(const char *a, const char *b)
{
	if (there(b)) {
		errno = EEXIST;
		return -1;
	}
	if (rename(a, b))		/* a directory of the image cannot simply get another name */
		return errno == EXDEV ? go(a, b, true) : -1;
	note('M', a, b);
	return 0;
}
/* "renames DIR OLD NEW OLD NEW ...": all of them or none.  Names may change places: then all get one for the meantime */
static void renames(const char *dir, char **v, int n)
{
	char a[PATH_MAX], b[PATH_MAX], t[PATH_MAX];
	bool direct = true;
	int i, k, step;

	begin_notes();
	for (i = 0; i + 1 < n; i += 2) {
		snprintf(b, sizeof(b), "%s/%s", dir, v[i + 1]);
		direct &= !there(b);
	}
	for (step = direct ? 2 : 0; step < 3 - !direct; step++)
		for (i = 0; i + 1 < n; i += 2) {
			snprintf(a, sizeof(a), "%s/%s", dir, v[i]);
			snprintf(t, sizeof(t), "%s/.renaming-%d", dir, i);
			snprintf(b, sizeof(b), "%s/%s", dir, v[i + 1]);
			files++;
			progress(v[i], false);
			if (!stop() && !shift(step == 1 ? t : a, step ? b : t))
				continue;
			failed(step ? b : a);
			for (k = i - 2; step && k >= 0; k -= 2) {	/* back again */
				if (direct)
					snprintf(t, sizeof(t), "%s/%s", dir, v[k]);
				else
					snprintf(t, sizeof(t), "%s/.renaming-%d", dir, k);
				snprintf(b, sizeof(b), "%s/%s", dir, v[k + 1]);
				rename(b, t);
			}
			for (k = step ? (n & ~1) - 2 : i - 2; !direct && k >= 0; k -= 2) {
				snprintf(t, sizeof(t), "%s/.renaming-%d", dir, k);
				snprintf(a, sizeof(a), "%s/%s", dir, v[k]);
				rename(t, a);
			}
			finish(false);
			return;
		}
	finish(true);
}

/* ---------------------- the trash, as freedesktop.org describes it */

#define INFO ".trashinfo"
static bool write_info(const char *info, const char *path, const char *when)
{
	FILE *f = fopen(info, "we");
	const char *p;
	bool bad;

	if (!f)
		return false;
	fputs("[Trash Info]\nPath=", f);
	for (p = path; *p; p++)
		if (isalnum((unsigned char)*p) || strchr("/._-~", *p))
			fputc(*p, f);
		else
			fprintf(f, "%%%02X", (unsigned char)*p);
	fprintf(f, "\nDeletionDate=%s\n", when);
	bad = ferror(f);
	if (!fclose(f) && !bad)
		return true;
	unlink(info);			/* half of it would lead back to another place */
	errno = ENOSPC;
	return false;
}
static void trash(char **src, int n)
{
	char b[PATH_MAX], info[PATH_MAX + 32], when[40];
	time_t t = time(NULL);
	struct stat s;
	FILE *log;
	int i, r = 0;

	longest = NAME_MAX - (sizeof(INFO) - 1);
	mkdirs(TRASH "/files");
	mkdirs(TRASH "/info");
	begin_notes();
	log = notes;
	strftime(when, sizeof(when), "%Y-%m-%dT%H:%M:%S", localtime(&t));
	for (i = 0; i < n && !r; i++) {
		if (!there(src[i])) {
			finish(failed(src[i]));
			return;
		}
		if (inside(src[i], TRASH)) {
			reply('x', "%s holds the trash", base(src[i]));
			return;
		}
		snprintf(b, sizeof(b), TRASH "/files/%.*s", (int)cut(base(src[i]), longest), base(src[i]));
		snprintf(info, sizeof(info), TRASH "/info/%s" INFO, base(b));
		if (there(b) || there(info))
			free_name(b, sizeof(b));
		snprintf(info, sizeof(info), TRASH "/info/%s" INFO, base(b));
		if (!write_info(info, src[i], when) && !(errno == ENOSPC && forget_all() && write_info(info, src[i], when))) {
			finish(failed(info));
			return;
		}
		files++;
		progress(base(src[i]), false);
		if (rename(src[i], b)) {	/* from another disk: whole, or not at all */
			long long was = files;

			if (errno != EXDEV) {
				r = -1;
				failed(src[i]);
			} else {
				done = -1;
				measure(src[i], &total, &files);
				done = 0;
				files = was;
				notes = NULL;
				r = go(src[i], b, false);
				notes = log;
				if (!r && remove_all(src[i])) {
					failed(src[i]);
					if (!lstat(src[i], &s) && !S_ISDIR(s.st_mode)) {
						r = -1;
					} else {	/* a part of it is gone: the trash has the only whole one */
						finish(false);
						return;
					}
				}
			}
			if (r) {
				sig_atomic_t was = stopped;

				stopped = 0;
				remove_all(b);
				unlink(info);
				stopped = was;
				break;
			}
		}
		note('T', base(b), src[i]);
	}
	skipped = 0;
	finish(!r);
}
/* -> when it was put there */
static bool trashed_from(const char *name, char *path, char *when)
{
	char info[PATH_MAX], line[PATH_MAX * 3], *p, *o = path;
	bool ok = false;
	FILE *f;

	*when = 0;
	snprintf(info, sizeof(info), TRASH "/info/%s" INFO, name);
	f = fopen(info, "re");
	while (f && fgets(line, sizeof(line), f))
		if (!ok && !strncmp(line, "Path=", 5)) {
			for (p = line + 5; *p && *p != '\n' && o < path + PATH_MAX - 1; p++) {
				unsigned c;

				if (*p == '%' && isxdigit((unsigned char)p[1]) && isxdigit((unsigned char)p[2]) && sscanf(p + 1, "%2x", &c) == 1)
					*o++ = c, p += 2;
				else
					*o++ = *p;
			}
			*o = 0;
			ok = true;
		} else if (!strncmp(line, "DeletionDate=", 13)) {
			snprintf(when, 30, "%.*s", (int)strcspn(line + 13, "\r\n"), line + 13);
		}
	if (f)
		fclose(f);
	return ok;
}
/* NAME PATH WHEN of all that is in the trash */
static void trashed(void)
{
	char path[PATH_MAX], when[32];
	struct dirent *e;
	DIR *d = opendir(TRASH "/files");

	head('d');
	while (d && (e = readdir(d)))
		if (strcmp(e->d_name, ".") && strcmp(e->d_name, "..") && trashed_from(e->d_name, path, when)) {
			field(e->d_name); field(path); field(when);
		}
	if (d)
		closedir(d);
	flush_part();
	reply('e', "");
}
/* data: where they are now */
static void restore(char **names, int n)
{
	char a[PATH_MAX], b[PATH_MAX], when[32];
	int i;

	for (i = 0; i < n; i++) {
		snprintf(a, sizeof(a), TRASH "/files/%s", base(names[i]));
		if (!trashed_from(base(names[i]), b, when) || b[0] != '/') {
			reply('x', "It is not known where %s was", base(names[i]));
			return;
		}
		above(b);
		if (there(b))
			free_name(b, sizeof(b));
		if (go(a, b, true)) {
			finish(false);
			return;
		}
		snprintf(a, sizeof(a), TRASH "/info/%s" INFO, base(names[i]));
		unlink(a);
		head('d');
		field(b);
		flush_part();
	}
	finish(true);
}
static void delete(char **src, int n)
{
	char info[PATH_MAX];
	int i;

	for (i = 0; i < n; i++) {
		if (!strcmp(src[i], "/") || remove_all(src[i])) {
			finish(failed(src[i]));
			return;
		}
		if (!strncmp(src[i], TRASH "/files/", sizeof(TRASH "/files/") - 1)) {
			snprintf(info, sizeof(info), TRASH "/info/%s" INFO, base(src[i]));
			unlink(info);
		}
	}
	finish(true);
}

/* takes back what the job with this number did, last things first: "LEFT LOST", and " BESIDE" if there are any: how many got another name, because theirs is taken */
static void undo(const char *id)
{
	char path[200], b[80], *m, **r, *p;
	long long left = 0, lost = 0, beside = 0, n = 0;
	bool keep = false;
	struct stat s;
	FILE *f;

	snprintf(path, sizeof(path), "%s/log", undo_dir(id));
	f = fopen(path, "re");
	if (!f || fstat(fileno(f), &s) || !(m = malloc(s.st_size + 1)) || fread(m, 1, s.st_size, f) != s.st_size) {
		reply('x', "This can no longer be undone");
		return;
	}
	flock(fileno(f), LOCK_EX | LOCK_NB);	/* until the end, see held() */
	m[s.st_size] = 0;
	r = malloc((s.st_size / 3 + 2) * sizeof(*r));		/* each: a letter, two strings with their ends */
	for (p = m; p < m + s.st_size; n++) {
		r[n] = p;
		p += strlen(p) + 1;
		if (p >= m + s.st_size || (p += strlen(p) + 1) > m + s.st_size)
			break;			/* the disk was full, and this one is cut off */
	}
	total = 0;
	while (n-- > 0) {
		const char *x = r[n] + 1, *y = x + strlen(x) + 1;

		files++;
		progress(base(x), false);
		switch (r[n][0]) {
		case 'C':
			if (lstat(x, &s))
				break;
			snprintf(b, sizeof(b), "%lld.%ld %lld", (long long)s.st_mtim.tv_sec, s.st_mtim.tv_nsec, (long long)s.st_size);
			if (strcmp(b, y) || unlink(x))		/* changed since */
				left++;
			break;
		case 'D':
			if (rmdir(x) && errno != ENOENT && errno != ENOTEMPTY)
				left++;
			break;
		case 'R':
			if (!mkdir(x, 0700))
				chmod(x, strtol(y, NULL, 8));
			break;
		case 'B':
			if (!there(x))
				break;
			snprintf(to, sizeof(to), "%s", y);
			above(to);
			if (there(to)) {	/* what is in its place was changed since: both stay */
				free_name(to, sizeof(to));
				beside++;
			}
			if (rename(x, to)) {
				left++;
				keep = true;
			}
			break;
		case 'L':
			lost++;
			break;
		case 'P': {
			unsigned mode, uid, gid;

			if (sscanf(y, "%o %u %u", &mode, &uid, &gid) == 3 && !lstat(x, &s) && (lchown(x, uid, gid) || (!S_ISLNK(s.st_mode) && chmod(x, mode))))
				left++;
			break;
		}
		case 'M':
		case 'T': {
			char a[PATH_MAX], dir[PATH_MAX], when[32];

			snprintf(a, sizeof(a), "%s%s", r[n][0] == 'T' ? TRASH "/files/" : "", r[n][0] == 'T' ? x : y);
			if (r[n][0] == 'T' && (!trashed_from(x, dir, when) || strcmp(dir, y)))
				a[0] = 0;		/* it is no longer there, or another one has got its name */
			if (r[n][0] == 'T')
				x = y;
			if (!there(a)) {
				left += !there(x);
				break;
			}
			snprintf(dir, sizeof(dir), "%s", x);
			above(dir);
			if (there(x) || go(a, x, true)) {
				left++;
				break;
			}
			if (r[n][0] == 'T') {
				snprintf(dir, sizeof(dir), TRASH "/info/%s" INFO, base(a));
				unlink(dir);
			}
		}
		}
		if (stopped)
			break;
	}
	if (stopped) {			/* the rest can still be undone */
		reply('x', "Stopped");
		return;
	}
	if (!keep)
		remove_all(undo_dir(id));
	if (beside)
		reply('e', "%lld %lld %lld", left, lost, beside);
	else
		reply('e', "%lld %lld", left, lost);
}

/*
 * "perm RW X USER GROUP DEEP PATH...": RW three octal digits, 6, 4, 2, 0 or - for as it is; X: 1 may be run, 0 not, - as it
 * is; what can be read in a directory can also be entered.  USER and GROUP: names, numbers or nothing.
 */
static int perm(const char *p, const char *rw, char x, int uid, int gid, bool deep)
{
	struct dirent *e;
	char b[PATH_MAX];
	struct stat s;
	mode_t m;
	int k, r = 0;
	DIR *d;

	if (stop() || lstat(p, &s))
		return -1;
	files++;
	progress(base(p), false);
	snprintf(b, 80, "%o %u %u", s.st_mode & 07777, s.st_uid, s.st_gid);
	note('P', p, b);
	if ((uid >= 0 || gid >= 0) && lchown(p, uid, gid))
		return -1;
	if (S_ISLNK(s.st_mode))
		return 0;
	m = s.st_mode & 07777;
	for (k = 0; k < 3; k++) {
		int at = 6 - 3 * k, v = m >> at & 7;

		if (rw[k] != '-')
			v = (v & 1) | (rw[k] - '0');
		if (S_ISDIR(s.st_mode) ? rw[k] != '-' || x == '1' : x != '-')
			v = (v & 6) | (v & 4 && (S_ISDIR(s.st_mode) || x == '1') ? 1 : 0);
		m = (m & ~(7 << at)) | v << at;
	}
	if (m != (s.st_mode & 07777) && chmod(p, m))
		return -1;
	if (!deep || !S_ISDIR(s.st_mode) || !(d = opendir(p)))
		return 0;
	while (!r && (e = readdir(d)))
		if (strcmp(e->d_name, ".") && strcmp(e->d_name, "..") && snprintf(b, sizeof(b), "%s/%s", p, e->d_name) < (int)sizeof(b))
			r = perm(b, rw, S_ISDIR(s.st_mode) && x == '1' ? '-' : x, uid, gid, true);
	closedir(d);
	return r;
}
static void perms(char **a, int n)
{
	struct passwd *u = a[2][0] ? getpwnam(a[2]) : NULL;
	struct group *g = a[3][0] ? getgrnam(a[3]) : NULL;
	int uid = -1, gid = -1, i;

	if (a[2][0] && !u && !isdigit(a[2][0])) {
		reply('x', "There is no user called %s", a[2]);
		return;
	}
	if (a[3][0] && !g && !isdigit(a[3][0])) {
		reply('x', "There is no group called %s", a[3]);
		return;
	}
	if (a[2][0])
		uid = u ? u->pw_uid : atoi(a[2]);
	if (a[3][0])
		gid = g ? g->gr_gid : atoi(a[3]);
	begin_notes();
	for (i = 5; i < n; i++)
		if (strlen(a[0]) != 3 || perm(a[i], a[0], a[1][0], uid, gid, a[4][0] == '1')) {
			finish(failed(a[i]));
			return;
		}
	finish(true);
}

/* --------------------------------------------- from the user's computer */

/*
 * "take POLICY DIR BYTES": the files come in "data" messages, in pieces: F size time path, D path (a directory), W bytes,
 * X (the browser cannot read on), E (that was all).  For every F the answer is a part, g or s: go on, or it is left out.
 * The page sends no more than some MB ahead of what the progress says.  The policy w writes into what is there, as an editor does.
 */
static int out_fd = -1;
static void drop_file(void)		/* the file that was being written */
{
	if (out_fd >= 0) {
		close(out_fd);
		if (policy != 'w')
			unlink(to);
	}
	out_fd = -1;
	if (aside[0])
		rename(aside, to);
	aside[0] = 0;
}
static void end_file(const char *magic, long long when)
{
	struct timespec tm[2] = { { .tv_nsec = UTIME_NOW }, { .tv_sec = when / 1000, .tv_nsec = when % 1000 * 1000000 } };

	if (!memcmp(magic, "\177ELF", 4) || !memcmp(magic, "#!", 2))	/* programs should just run */
		fchmod(out_fd, 0755);
	if (when)
		futimens(out_fd, tm);
	close(out_fd);
	out_fd = -1;
	replaced();
	note_file(to);
}
static void take(const char *dir, int in)
{
	static char m[65537];
	char top[256] = "", now[256] = "", magic[4] = "", *p, *rel;
	long long left = 0, when = 0, told_at = 0;
	struct stat s = { }, t;
	struct statvfs v;
	ssize_t n, r, o;
	size_t k;

	if (policy != 'w')
		begin_notes();
	for (;;) {
		if (stop()) {
			drop_file();
			finish(false);
			return;
		}
		n = recv(in, m, sizeof(m) - 1, 0);
		if (n < 0 && errno == EINTR)
			continue;
		if (n <= 0) {
			stopped = 1;
			continue;
		}
		m[n] = 0;
		if (m[0] == 'E') {
			finish(true);
			return;
		}
		if (m[0] == 'X') {
			if (out_fd >= 0)
				skipped++;
			drop_file();
			continue;
		}
		if (m[0] == 'W') {
			if (out_fd >= 0 && left == s.st_size)
				memcpy(magic, m + 1, n > 4 ? 4 : n - 1);
			for (o = 1; o < n && out_fd >= 0;) {
				r = write(out_fd, m + o, n - o);
				if (r > 0) {
					o += r;
				} else if (!again(from)) {
					trouble = errno;
					strcpy(trouble_at, from);
					drop_file();
					if (!asks) {
						finish(false);
						return;
					}
				}
			}
			done += n - 1;
			left -= n - 1;
			if (out_fd >= 0 && left <= 0)
				end_file(magic, when);
			if (done - told_at >= 1 << 18 || done >= total) {
				told_at = done;
				progress(base(from), true);
			}
			continue;
		}
		/* F or D */
		drop_file();
		files++;
		rel = m + 1;
		if (m[0] == 'F') {
			s.st_size = left = strtoll(rel, NULL, 10);
			rel += strlen(rel) + 1;
			when = strtoll(rel, NULL, 10);
			s.st_mtim.tv_sec = when / 1000;
			s.st_mode = S_IFREG | 0644;
			rel += strlen(rel) + 1;
			memset(magic, 0, 4);
		} else {
			s.st_mode = S_IFDIR | 0755;
			s.st_size = 0;
		}
		snprintf(from, sizeof(from), "%s", rel);
		k = strcspn(rel, "/");
		if (rel[k] && k < 256 && !strncmp(top, rel, k) && !top[k])	/* its directory has got another name, or none */
			snprintf(to, sizeof(to), "%s/%s%s", strcmp(dir, "/") ? dir : "", now, rel + k);
		else
			snprintf(to, sizeof(to), "%s/%s", strcmp(dir, "/") ? dir : "", rel);
		if (rel[k] && k < 256 && !strncmp(top, rel, k) && !top[k] && !now[0]) {
			r = 0;
			skipped++;
		} else {
			for (p = to + strlen(dir) + 1; (p = strchr(p, '/')); p++) {
				*p = 0;
				if (!mkdir(to, 0755))
					note('D', to, "");
				*p = '/';
			}
			do {
				r = settle(&s, !rel[k]);
				if (r > 0 && m[0] == 'D') {
					if (!mkdir(to, 0755)) {
						replaced();
						note('D', to, "");
					} else if (errno != EEXIST) {
						r = -1;
					}
				} else if (r > 0 && policy == 'w' && !stat(to, &t) && !statvfs(to, &v) && v.f_blocks && left > (long long)(v.f_bavail * v.f_frsize) + t.st_blocks * 512) {
					errno = ENOSPC;		/* what is there would be lost */
					r = -1;
				} else if (r > 0) {
					out_fd = open(to, O_WRONLY | O_CREAT | O_CLOEXEC | (policy == 'w' ? O_TRUNC : O_EXCL), 0644);
					if (out_fd < 0 || (left > 1 << 20 && fallocate(out_fd, FALLOC_FL_KEEP_SIZE, 0, left) && errno == ENOSPC))
						r = -1;
				}
				if (r < 0) {
					trouble = errno;
					strcpy(trouble_at, from);
					drop_file();
					errno = trouble;
				}
			} while (r < 0 && !stopped && again(from));
			if (r < 0 && !asks) {
				finish(false);
				return;
			}
		}
		if (m[0] == 'D') {
			if (!rel[k] && k < 256) {
				strcpy(top, rel);
				snprintf(now, sizeof(now), "%s", r > 0 ? base(to) : "");
			}
			continue;
		}
		reply('d', "%c", r > 0 ? 'g' : 's');
		if (r > 0 && !left)
			end_file(magic, when);
		progress(base(from), false);
	}
}

/* ---------------------------------------------------------- finding */

static struct { const unsigned char *lo, *up; size_t n; bool glob; } want, text;	/* both ways to write each letter */
static size_t below;		/* how much of `from` is where the search began */
static bool find_hidden;

static ssize_t match(const unsigned char *b, size_t len, const unsigned char *lo, const unsigned char *up, size_t n)
{
	const unsigned char *p = b, *end = b + len - n + 1;
	unsigned char l = lo[0], u = up[0];
	size_t i;

	if (len < n)
		return -1;
	for (; p < end; p++) {
		if (*p != l && *p != u)
			continue;
		for (i = 1; i < n && (p[i] == lo[i] || p[i] == up[i]); i++)
			;
		if (i == n)
			return p - b;
	}
	return -1;
}
/* -> the number of the line that has the text, and the line; 0: no line has it */
static long find_text(const char *path, char *line, size_t cap)
{
	static unsigned char b[(1 << 18) + 4096];
	int fd = open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC);
	size_t have = 0, k;
	long long at = 0;		/* of b[0] in the file */
	struct stat s;
	ssize_t n, m = -1;
	long lines = 1;

	line[0] = 0;
	if (fd < 0)
		return 0;
	if (!fstat(fd, &s) && S_ISREG(s.st_mode))
		while (!stopped && (n = pread(fd, b + have, 1 << 18, at + have)) > 0) {
			if (!at && !have && memchr(b, 0, n < 4096 ? n : 4096))
				break;		/* not a text */
			have += n;
			m = match(b, have, text.lo, text.up, text.n);
			if (m >= 0)
				break;
			k = have < text.n - 1 ? have : text.n - 1;
			memmove(b, b + have - k, k);
			at += have - k;
			have = k;
		}
	if (m >= 0) {
		long long p, begin = 0, end = at + m;
		const unsigned char *q;

		for (p = 0; p < end && (n = pread(fd, b, end - p < 1 << 18 ? end - p : 1 << 18, p)) > 0; p += n)
			for (q = b; (q = memchr(q, '\n', b + n - q)); q++) {
				lines++;
				begin = p + (q - b) + 1;
			}
		n = pread(fd, line, cap - 1, end - begin > 80 ? end - 80 : begin);
		line[n < 0 ? 0 : n] = 0;
		line[strcspn(line, "\r\n")] = 0;
		for (k = 0; line[k]; k++)
			if ((unsigned char)line[k] < 32)
				line[k] = ' ';
	}
	close(fd);
	return m >= 0 ? lines : 0;
}
static void search_tick(const char *where)
{
	struct timespec t;

	clock_gettime(CLOCK_MONOTONIC, &t);
	if ((t.tv_sec - told.tv_sec) * 1000 + (t.tv_nsec - told.tv_nsec) / 1000000 < 150)
		return;
	told = t;
	if (n_out > n_head)
		flush_part();
	reply('p', "%lld %lld %s%c%lld", done, total, where, 0, files);
	head('d');
}
static void walk(void)
{
	size_t n = strlen(from), k;
	char line[300], lines[340], name[256];
	const char *rel = from + below;
	struct dirent *e;
	struct stat s;
	DIR *d;

	d = opendir(from);
	while (d && !stopped && (e = readdir(d))) {
		bool hit = true;
		long at = 0;

		k = strlen(e->d_name);
		if (!strcmp(e->d_name, ".") || !strcmp(e->d_name, "..") || (e->d_name[0] == '.' && !find_hidden) || n + k + 2 > PATH_MAX)
			continue;
		sprintf(from + n, "/%s", strcpy(name, e->d_name));
		if (!(++files & 15))
			search_tick(rel);
		if (want.n)
			hit = want.glob ? !fnmatch((const char *)want.lo, name, FNM_CASEFOLD) : match((const unsigned char *)name, k, want.lo, want.up, want.n) >= 0;
		if (hit && text.n && (e->d_type == DT_REG || e->d_type == DT_UNKNOWN))
			hit = at = find_text(from, line, sizeof(line));
		else if (text.n)
			hit = false;
		if (hit) {
			if (n_out > PART - 9500)
				flush_part();
			if (at)
				snprintf(lines, sizeof(lines), "%ld: %s", at, line);
			if (entry(AT_FDCWD, from, rel)) {
				field(at ? lines : "");
				if (++done >= total) {
					stopped = 2;
					break;
				}
			}
		}
		if ((e->d_type == DT_DIR || (e->d_type == DT_UNKNOWN && !lstat(from, &s) && S_ISDIR(s.st_mode))) &&
		    strcmp(from, "/proc") && strcmp(from, "/sys") && strcmp(from, "/dev") && strcmp(from, UNDO))
			walk();
		from[n] = 0;
	}
	if (d)
		closedir(d);
	from[n] = 0;
}
/*
 * "search DIR MOST HIDDEN NAME NAME TEXT TEXT": what is below DIR and has NAME in its name and TEXT in it, each in small and
 * large letters, or empty; a NAME with * or ? is a pattern.  Data: entries as in a list, the name with the way there, and as
 * a fourth string "LINE: the line with the text".  The end: how many, and whether there may be more.
 */
static void search(char **a)
{
	snprintf(from, sizeof(from), "%s", strcmp(a[0], "/") ? a[0] : "");
	below = strlen(from) + 1;
	total = atoll(a[1]);
	find_hidden = a[2][0] == '1';
	want.lo = (void *)a[3]; want.up = (void *)a[4]; want.n = strlen(a[3]); want.glob = strpbrk(a[3], "*?");
	text.lo = (void *)a[5]; text.up = (void *)a[6]; text.n = strlen(a[5]);
	if (text.n > 2000)
		text.n = 2000;
	head('d');
	walk();
	if (n_out > n_head)
		flush_part();
	if (stopped == 1)
		reply('x', "Stopped");
	else
		reply('e', "%lld %d", done, stopped == 2);
}
/* "sizes DIR...": bytes, how many, and the name of each, as soon as it is known */
static void sizes(char **a, int n)
{
	int i;

	for (i = 0; i < n && !stopped; i++) {
		long long bytes = 0, k = 0;
		char b[80];

		measure(a[i], &bytes, &k);
		snprintf(b, sizeof(b), "%lld %lld", bytes, k - 1);
		head('d');
		field(b); field(a[i]);
		flush_part();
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
/* exec: all it prints goes to the page; it may get a file as its input, and tells how far it is.  launch: only the end of it, if it fails */
static void run(const char *cwd, const char *cmd, bool quiet, const char *input)
{
	char tail[2001];
	size_t n = 0;
	int p[2], st, fd, in = -1;
	struct stat s;
	ssize_t r;
	pid_t c;

	if (input && (in = open(input, O_RDONLY | O_CLOEXEC)) < 0) {
		fail(input);
		return;
	}
	if (input && !fstat(in, &s))
		total = s.st_size;
	if (pipe2(p, O_CLOEXEC)) {
		fail("pipe");
		return;
	}
	c = fork();
	if (!c) {
		signal(SIGPIPE, SIG_DFL);
		fd = input ? in : open("/dev/null", O_RDONLY);
		dup2(fd, 0); dup2(p[1], 1); dup2(p[1], 2);
		environment(cwd);
		execl("/bin/bash", "-bash", "-lc", cmd, NULL);
		_exit(127);
	}
	close(p[1]);
	for (;;) {
		struct pollfd w = { .fd = p[0], .events = POLLIN };

		if (input) {			/* the file is open only once, so this is how far the program has read */
			done = lseek(in, 0, SEEK_CUR);
			progress("", false);
		}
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

static struct job { pid_t pid; char id[16]; int answers, data; bool ends; } jobs[64];	/* ends: by itself, when it gets a SIGTERM */
static struct { int wd; char id[16]; } watches[64];
static int ino;

static struct job *job(const char *id)
{
	int i;

	for (i = 0; i < 64; i++)
		if (jobs[i].pid && !strcmp(jobs[i].id, id))
			return &jobs[i];
	return NULL;
}
/* "ID data BYTES" for a job that takes files, "ID + ..." and "ID . ...": a request in pieces and its last piece */
static void handle(char *m, size_t n);
static bool in_pieces(char *m, size_t n)
{
	static struct { char id[16], *b; size_t n; } part[8];
	size_t k = strnlen(m, n) + 1, w = strnlen(m + k, n - k) + 1 + k;
	struct job *j;
	char *b;
	int i;

	if (w > n || k > 16)
		return false;
	if (!strcmp(m + k, "data")) {
		j = job(m);
		if (j && j->data >= 0)
			send(j->data, m + w, n - w, MSG_NOSIGNAL);
		return true;
	}
	if (w != k + 2 || (m[k] != '+' && m[k] != '.'))
		return false;
	for (i = 0; i < 7 && strcmp(part[i].id, m); i++)
		;
	if (strcmp(part[i].id, m))
		for (i = 0; i < 7 && part[i].b; i++)
			;
	if (!part[i].b || strcmp(part[i].id, m)) {
		free(part[i].b);
		strcpy(part[i].id, m);
		part[i].b = strdup(m);
		part[i].n = k;
	}
	b = realloc(part[i].b, part[i].n + n - w + 1);
	if (!b)
		return true;
	memcpy(b + part[i].n, m + w, n - w);
	part[i].b = b;
	part[i].n += n - w;
	if (m[k] == '.') {
		part[i].b = NULL;
		part[i].id[0] = 0;
		handle(b, part[i].n);
		free(b);
	}
	return true;
}
static void handle(char *m, size_t n)
{
	static char **a;
	char *w;
	int c = 0, i;
	size_t o;
	pid_t p;

	m[n] = 0;
	for (o = 0; o < n; o += strlen(m + o) + 1)
		c++;
	a = realloc(a, (c + 1) * sizeof(*a));
	for (o = c = 0; o < n; o += strlen(m + o) + 1)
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
	} else if (IS("cancel", 1) || IS("pause", 1) || IS("resume", 1) || IS("answer", 2)) {
		struct job *j = job(a[2]);

		if (!j)
			return;
		if (w[0] == 'a') {
			write(j->answers, a[3], 1);
		} else if (w[0] == 'c') {
			write(j->answers, "x", 1);
			kill(-j->pid, SIGTERM);
			kill(-j->pid, SIGCONT);
			if (!j->ends) {
				req = a[2];
				reply('x', "Stopped");
			}
			j->ends = false;	/* if it does not, the next one tells */
		} else {
			kill(-j->pid, w[0] == 'p' ? SIGSTOP : SIGCONT);
		}
	} else if (IS("forget", 0)) {
		forget(c > 2 ? a[2] : NULL);
	} else {
		static const char *const own[] = { "copy", "move", "link", "rename", "renames", "trash", "restore", "delete", "undo", "perm", "take", "search", "size", "sizes" };
		int ask[2], data[2];
		bool ends;

job:
		data[0] = data[1] = -1;
		for (ends = false, i = 0; i < sizeof(own) / sizeof(*own); i++)
			ends |= !strcmp(w, own[i]);
		pipe2(ask, O_CLOEXEC);
		if (IS("take", 3)) {
			socketpair(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0, data);
			setsockopt(data[0], SOL_SOCKET, SO_SNDBUFFORCE, &(int){ 16 << 20 }, sizeof(int));
		}
		p = fork();
		if (p < 0) {
			reply('x', "%s", strerror(errno));
			close(ask[0]); close(ask[1]);
			if (data[0] >= 0) {
				close(data[0]); close(data[1]);
			}
			return;
		}
		if (p) {
			for (i = 0; i < 63 && jobs[i].pid; i++)
				;
			jobs[i] = (struct job){ .pid = p, .answers = ask[1], .data = data[0], .ends = ends };
			strcpy(jobs[i].id, req);
			close(ask[0]);
			if (data[1] >= 0)
				close(data[1]);
			return;
		}
		setsid();
		signal(SIGPIPE, SIG_IGN);
		if (ends) {
			sigaction(SIGTERM, &(struct sigaction){ .sa_handler = on_stop }, NULL);
			nice(5);
			close(ask[1]);
			if (data[0] >= 0)
				close(data[0]);
			answers = ask[0];
		}
		done = total = 0;
		if (IS("copy", 3) || IS("move", 3) || IS("link", 3)) {
			policy = a[2][0];
			asks = policy == 'a';
			transfer(w[0], a[3], a + 4, c - 4);
		} else if (IS("take", 3)) {
			policy = a[2][0];
			asks = policy == 'a';
			total = atoll(a[4]);
			take(a[3], data[1]);
		} else if (IS("rename", 2)) {
			finish(!go(a[2], a[3], true));
		} else if (IS("renames", 3)) {
			renames(a[2], a + 3, c - 3);
		} else if (IS("trash", 1)) {
			trash(a + 2, c - 2);
		} else if (IS("trashed", 0)) {
			trashed();
		} else if (IS("restore", 1)) {
			restore(a + 2, c - 2);
		} else if (IS("delete", 1)) {
			delete(a + 2, c - 2);
		} else if (IS("undo", 1)) {
			undo(a[2]);
		} else if (IS("perm", 6)) {
			perms(a + 2, c - 2);
		} else if (IS("search", 7)) {
			search(a + 2);
		} else if (IS("sizes", 1)) {
			sizes(a + 2, c - 2);
		} else if (IS("size", 1)) {
			long long n = 0;

			for (i = 2; i < c; i++)
				measure(a[i], &total, &n);
			reply('e', "%lld %lld", total, n);
		} else if (IS("icon", 1)) {		/* these two read what may be large, or change meanwhile */
			own_icon(a[2]);
		} else if (IS("winapp", 1)) {
			look_at(a[2]);
		} else if (IS("exec", 2) || IS("launch", 2)) {
			run(a[2], a[3], w[0] == 'l', w[0] == 'e' && c > 4 ? a[4] : NULL);
		} else {
			reply('x', "%s: not something this can do", w);
		}
		if (notes)
			fclose(notes);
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
			signal(SIGPIPE, SIG_DFL);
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
	signal(SIGPIPE, SIG_IGN);	/* an answer to a job that is just over */
	nice(-5);
	ino = inotify_init1(IN_NONBLOCK | IN_CLOEXEC);
	mkdirs("/root/Desktop");
	req = "0";
	forget(NULL);			/* nothing from before the start can be undone */
	reply('e', "");			/* hello */
	p[0] = (struct pollfd){ .fd = host, .events = POLLIN };
	p[1] = (struct pollfd){ .fd = ino, .events = POLLIN };
	for (;;) {
		poll(p, 2, 2000);
		while ((n = read(host, m, sizeof(m) - 1)) > 0) {
			size_t k = strnlen(m, n) + 1;

			if (k < n && (!strncmp(m + k, "web", 3) || !strncmp(m + k, "cookie", 6)))
				web(m, n);
			else if (!in_pieces(m, n))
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
					close(jobs[i].answers);
					if (jobs[i].data >= 0)
						close(jobs[i].data);
					jobs[i].pid = 0;
				}
	}
}
