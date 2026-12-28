/*
 * Vesper's own part of the system, one program under several names:
 *
 *   init      PID 1, both in the initramfs (assembles the root) and after it
 *   vesperd   talks to the page around the machine through /dev/hostctl
 *   svc       services: list, start, stop, restart, enable, disable, log
 *   dl        save files on the computer the page runs on
 *   open      open a URL, a port, a file or a folder in the page
 *   clip      copy standard input to the clipboard
 *   onscreen  run something that draws on the framebuffer, in the Screen window
 *   poweroff, reboot, halt
 */
#define _GNU_SOURCE
#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/ioctl.h>
#include <linux/kd.h>
#include <linux/random.h>
#include <linux/reboot.h>
#include <linux/vt.h>
#include <poll.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/ioctl.h>
#include <sys/mount.h>
#include <sys/reboot.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <sys/syscall.h>
#include <sys/sysinfo.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>

#define RUN "/run/vesper"
#define HOSTCTL_SAVE _IO('V', 4)
#define SOCK RUN "/init.sock"
#define SERVICES "/etc/vesper/services"
#define DISABLED "/etc/vesper/disabled"
#define AMBER "\033[38;5;215m"
#define DIM "\033[38;5;245m"
#define RED "\033[38;5;174m"
#define OFF "\033[0m"

static void say(const char *f, ...)
{
	va_list a;

	printf(AMBER "  ✦ " OFF);
	va_start(a, f);
	vprintf(f, a);
	va_end(a);
	putchar('\n');
	fflush(stdout);
}
static void complain(const char *f, ...)
{
	int e = errno;
	va_list a;

	printf(RED "  ✦ ");
	va_start(a, f);
	vprintf(f, a);
	va_end(a);
	printf("%s%s" OFF "\n", e ? ": " : "", e ? strerror(e) : "");
	fflush(stdout);
}
static int put(const char *path, const char *text)
{
	int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644), r;

	if (fd < 0)
		return -1;
	r = write(fd, text, strlen(text)) < 0;
	close(fd);
	return r ? -1 : 0;
}
static char *slurp(const char *path, size_t *len)
{
	int fd = open(path, O_RDONLY | O_CLOEXEC);
	size_t n = 0, cap = 4096;
	char *b;
	ssize_t r;

	if (fd < 0)
		return NULL;
	b = malloc(cap + 1);
	while (b && (r = read(fd, b + n, cap - n)) > 0)
		if ((n += r) == cap)
			b = realloc(b, (cap *= 2) + 1);
	close(fd);
	if (b)
		b[n] = 0;
	if (len)
		*len = n;
	return b;
}
static void mkdirs(const char *path, mode_t m)
{
	char b[4096], *p;

	snprintf(b, sizeof(b), "%s", path);
	for (p = b + 1; *p; p++)
		if (*p == '/') {
			*p = 0;
			mkdir(b, 0755);
			*p = '/';
		}
	mkdir(b, m);
}
static bool has_arg(const char *word)		/* on the kernel command line */
{
	char *c = slurp("/proc/cmdline", NULL), *t, *s;
	bool r = false;

	for (s = c; s && (t = strtok(s, " \n")); s = NULL)
		r |= !strcmp(t, word);
	free(c);
	return r;
}

static unsigned long long arg_num(const char *name)	/* name=NUMBER there, or 0 */
{
	char *c = slurp("/proc/cmdline", NULL), *s = c ? strstr(c, name) : NULL;
	unsigned long long v = s ? strtoull(s + strlen(name), NULL, 10) : 0;

	free(c);
	return v;
}

/* ------------------------------------------------ first stage: the root */

static int run_ro(char *const argv[])		/* a program of the system image, before there is a root */
{
	int st, fd;
	pid_t p = fork();

	if (!p) {
		if (chroot("/ro") || chdir("/"))
			_exit(127);
		fd = open("/dev/null", O_RDWR);
		dup2(fd, 0); dup2(fd, 1); dup2(fd, 2);
		execv(argv[0], argv);
		_exit(127);
	}
	if (p < 0 || waitpid(p, &st, 0) < 0 || !WIFEXITED(st))
		return 255;
	return WEXITSTATUS(st);
}
/*
 * vesper.disk=MIB: the file system gets this size.  The page keeps nothing of
 * what is written until the machine is up, so this may be cut off anywhere.
 */
#define DISKFD 9
static void fit_disk(void)
{
	static const char *const need[] = { "/dev", "/proc", "/sys" };
	unsigned long long want = arg_num("vesper.disk="), now;
	unsigned char b[1024];
	unsigned int v[4];
	char size[32], to[32];
	int i, r, fd = open("/dev/vdb", O_RDONLY | O_CLOEXEC);

	r = want && fd >= 0 && pread(fd, b, sizeof(b), 1024) == sizeof(b) && b[0x38] == 0x53 && b[0x39] == 0xef;
	if (fd >= 0)
		close(fd);
	if (!r)
		return;
	memcpy(&v[0], b + 4, 4); memcpy(&v[1], b + 24, 4); memcpy(&v[2], b + 0x60, 4); memcpy(&v[3], b + 0x150, 4);
	now = (v[0] | (v[2] & 0x80 ? (unsigned long long)v[3] << 32 : 0)) * (1024ull << v[1]) >> 20;
	if (now == want)
		return;
	printf("  The disk had %llu MB and gets %llu MB\n", now, want);
	fflush(stdout);
	for (i = 0; i < 3; i++) {
		snprintf(to, sizeof(to), "/ro%s", need[i]);
		mount(need[i], to, NULL, MS_BIND, NULL);
	}
	snprintf(size, sizeof(size), "%lluM", want);
	r = run_ro((char *[]){ "/sbin/e2fsck", "-fy", "/dev/vdb", NULL });
	if (r < 4)
		r = run_ro((char *[]){ "/usr/sbin/resize2fs", "/dev/vdb", size, NULL });
	errno = 0;
	if (r)
		complain("The disk keeps its size (%d)", r);
	for (i = 0; i < 3; i++) {
		snprintf(to, sizeof(to), "/ro%s", need[i]);
		umount2(to, MNT_DETACH);
	}
}

static int stage1(void)
{
	static const char *const keep[] = { "/dev", "/proc", "/sys", NULL };
	bool disk = false;
	int i, fd;

	mkdir("/proc", 0755); mkdir("/sys", 0755); mkdir("/dev", 0755);
	mkdir("/ro", 0755); mkdir("/rw", 0755); mkdir("/new", 0755);
	mount("devtmpfs", "/dev", "devtmpfs", MS_NOSUID, "mode=0755");
	mount("proc", "/proc", "proc", MS_NOSUID | MS_NODEV | MS_NOEXEC, NULL);
	mount("sysfs", "/sys", "sysfs", MS_NOSUID | MS_NODEV | MS_NOEXEC, NULL);
	fd = open("/dev/console", O_RDWR);
	if (fd >= 0) {
		dup2(fd, 0); dup2(fd, 1); dup2(fd, 2);
		if (fd > 2)
			close(fd);
	}
	if (mount("/dev/vda", "/ro", "squashfs", MS_RDONLY, NULL)) {
		complain("The system image cannot be mounted");
		return 1;
	}
	if (!has_arg("vesper.ram")) {
		/* a tab is closed without a word: write soon */
		put("/proc/sys/vm/dirty_expire_centisecs", "50");
		put("/proc/sys/vm/dirty_writeback_centisecs", "50");
		fit_disk();
		if (!mount("/dev/vdb", "/rw", "ext4", MS_NOATIME, "commit=1,discard"))
			disk = true;
		else
			complain("The disk cannot be used, changes go to memory");
		/* the overlay will hide it, but it has to be reached to make it larger: vesperd opens it by way of this process */
		if (disk && (fd = open("/rw", O_RDONLY | O_DIRECTORY)) >= 0 && fd != DISKFD) {
			dup2(fd, DISKFD);
			close(fd);
		}
	}
	if (!disk)
		mount("tmpfs", "/rw", "tmpfs", 0, "mode=0755,size=75%");
	mkdir("/rw/upper", 0755); mkdir("/rw/work", 0755);
	if (mount("overlay", "/new", "overlay", MS_NOATIME, "lowerdir=/ro,upperdir=/rw/upper,workdir=/rw/work")) {
		complain("Overlay");
		if (mount("/ro", "/new", NULL, MS_BIND, NULL))
			return 1;
	}
	for (i = 0; keep[i]; i++) {
		char b[64];

		snprintf(b, sizeof(b), "/new%s", keep[i]);
		mount(keep[i], b, NULL, MS_MOVE, NULL);
	}
	unlink("/init");
	if (chdir("/new") || mount(".", "/", NULL, MS_MOVE, NULL) || chroot(".") || chdir("/")) {
		complain("Changing the root");
		return 1;
	}
	execl("/sbin/init", "init", has_arg("single") ? "single" : NULL, NULL);
	complain("/sbin/init");
	return 1;
}

/* -------------------------------------------------- second stage: PID 1 */

struct svc { char name[48]; pid_t pid; int want, fails; time_t since; } svcs[32];
static int n_svcs;
static pid_t console_pid[2];
static time_t console_since;
static volatile sig_atomic_t pending_power;

/*
 * The service "sound" (soundd) is started when the first program connects to PulseAudio's socket, which waits here, and ends by itself a
 * while after the last one has left.
 */
#define CALL "sound"
static int call = -1;

static bool disabled(const char *name)
{
	char p[128];

	snprintf(p, sizeof(p), DISABLED "/%s", name);
	return !access(p, F_OK);
}
static void svc_scan(void)
{
	DIR *d = opendir(SERVICES);
	struct dirent *e;
	int i;

	while (d && (e = readdir(d))) {
		if (e->d_name[0] == '.' || strlen(e->d_name) >= sizeof(svcs[0].name))
			continue;
		for (i = 0; i < n_svcs && strcmp(svcs[i].name, e->d_name); i++)
			;
		if (i == n_svcs && n_svcs < 32) {
			memset(&svcs[i], 0, sizeof(svcs[i]));
			strcpy(svcs[i].name, e->d_name);
			svcs[i].want = !disabled(e->d_name);
			n_svcs++;
		}
	}
	if (d)
		closedir(d);
}
static void reset_signals(void)
{
	sigset_t s;
	int i;

	for (i = 1; i < 32; i++)
		signal(i, SIG_DFL);
	sigemptyset(&s);
	sigprocmask(SIG_SETMASK, &s, NULL);
}
static bool on_call(struct svc *s) { return !strcmp(s->name, CALL); }
static void call_listen(bool on)
{
	struct sockaddr_un a = { .sun_family = AF_UNIX, .sun_path = "/run/pulse/native" };

	if (on == (call >= 0))
		return;
	unlink(a.sun_path);
	if (!on) {
		close(call);
		call = -1;
		return;
	}
	mkdirs("/run/pulse", 0755); mkdirs("/run/user/0", 0700); mkdir("/run/user/0/pulse", 0700);
	symlink(a.sun_path, "/run/user/0/pulse/native");
	call = socket(AF_UNIX, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
	if (bind(call, (void *)&a, sizeof(a)) || listen(call, 16) || chmod(a.sun_path, 0666))
		perror(a.sun_path);
}
static void svc_start(struct svc *s)
{
	char path[128], log[128];

	s->since = time(NULL);
	s->pid = fork();
	if (s->pid)
		return;
	reset_signals();
	setsid();
	snprintf(path, sizeof(path), SERVICES "/%s", s->name);
	snprintf(log, sizeof(log), "/var/log/%s.log", s->name);
	close(0);
	open("/dev/null", O_RDONLY);
	if (on_call(s))
		dup2(call, 0);
	close(1);
	if (open(log, O_WRONLY | O_CREAT | O_APPEND, 0644) != 1)
		open("/dev/null", O_WRONLY);
	dup2(1, 2);
	execl(path, path, NULL);
	fprintf(stderr, "%s: %s\n", path, strerror(errno));
	_exit(127);
}
/* A login shell on a terminal, started again whenever it ends. */
static pid_t getty(const char *tty, const char *term)
{
	pid_t p = fork();
	int fd;

	if (p)
		return p;
	reset_signals();
	setsid();
	fd = open(tty, O_RDWR);
	if (fd < 0)
		_exit(1);
	ioctl(fd, TIOCSCTTY, 1);
	dup2(fd, 0); dup2(fd, 1); dup2(fd, 2);
	if (fd > 2)
		close(fd);
	setenv("TERM", term, 1);
	if (strcmp(term, "linux"))
		setenv("COLORTERM", "truecolor", 1);
	setenv("HOME", "/root", 1); setenv("USER", "root", 1); setenv("LOGNAME", "root", 1); setenv("SHELL", "/bin/bash", 1);
	if (chdir("/root"))
		chdir("/");
	execl("/bin/bash", "-bash", NULL);
	execl("/bin/sh", "-sh", NULL);
	_exit(1);
}
static void on_power(int s) { pending_power = s; }
/* The shell of the first terminal has ended: the page closes its window (web/term.js), and the next shell waits there for a new one. */
static void shell_left(void)
{
	int fd = open("/dev/hvc0", O_WRONLY | O_NOCTTY | O_NONBLOCK | O_CLOEXEC);

	if (fd < 0)
		return;
	if (write(fd, "\033c\033]777;ended\a", 14) < 0)
		perror("/dev/hvc0");
	close(fd);
}

static void shut_down(int sig)
{
	int cmd = sig == SIGTERM ? RB_AUTOBOOT : sig == SIGUSR1 ? RB_HALT_SYSTEM : RB_POWER_OFF, i;

	putchar('\n');
	say(sig == SIGTERM ? "Restarting" : "Shutting down");
	kill(-1, SIGTERM); kill(-1, SIGCONT);
	for (i = 0; i < 30; i++) {
		while (waitpid(-1, NULL, WNOHANG) > 0)
			;
		if (kill(-1, 0) && errno == ESRCH)
			break;
		usleep(50000);
	}
	kill(-1, SIGKILL);
	sync();
	/* the disk is hidden below the overlay: this makes it read-only as well */
	put("/proc/sys/kernel/printk", "1");
	put("/proc/sysrq-trigger", "u");
	usleep(100000);
	sync();
	reboot(cmd);
	for (;;)
		pause();
}
static void svc_reply(int fd, struct sockaddr_un *to, socklen_t len, const char *f, ...)
{
	char b[4096];
	va_list a;

	va_start(a, f);
	vsnprintf(b, sizeof(b), f, a);
	va_end(a);
	sendto(fd, b, strlen(b), MSG_DONTWAIT, (void *)to, len);
}
static void svc_request(int fd)
{
	char b[128], out[4096] = "", *name;
	struct sockaddr_un from;
	socklen_t len = sizeof(from);
	ssize_t n = recvfrom(fd, b, sizeof(b) - 1, MSG_DONTWAIT, (void *)&from, &len);
	int i;

	if (n <= 0)
		return;
	b[n] = 0;
	svc_scan();
	name = strchr(b, ' ');
	if (!name) {
		for (i = 0; i < n_svcs; i++) {
			struct svc *s = &svcs[i];
			size_t l = strlen(out);

			snprintf(out + l, sizeof(out) - l, "%s %d %d %ld %d\n", s->name, s->pid, s->want && on_call(s) && !s->fails ? 2 : s->want, (long)(time(NULL) - s->since), !disabled(s->name));
		}
		svc_reply(fd, &from, len, "%s", out);
		return;
	}
	*name++ = 0;
	for (i = 0; i < n_svcs && strcmp(svcs[i].name, name); i++)
		;
	if (i == n_svcs) {
		svc_reply(fd, &from, len, "!there is no service called %s", name);
		return;
	}
	svcs[i].fails = 0;
	if (!strcmp(b, "stop") || !strcmp(b, "restart")) {
		svcs[i].want = !strcmp(b, "restart");
		if (svcs[i].pid > 0)
			kill(-svcs[i].pid, SIGTERM);
	} else if (!strcmp(b, "start")) {
		svcs[i].want = 1;
	}
	svc_reply(fd, &from, len, "ok");
}

static int init_main(int argc, char **argv)
{
	struct sockaddr_un sa = { .sun_family = AF_UNIX, .sun_path = SOCK };
	bool single = argc > 1 && !strcmp(argv[1], "single");
	sigset_t chld, old;
	int sock, i;
	char *h;

	fcntl(DISKFD, F_SETFD, FD_CLOEXEC);
	umask(022);
	setenv("PATH", "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", 1);
	mount("devtmpfs", "/dev", "devtmpfs", MS_NOSUID | MS_REMOUNT, "mode=0755");
	mkdir("/dev/pts", 0755); mkdir("/dev/shm", 01777);
	mount("devpts", "/dev/pts", "devpts", MS_NOSUID | MS_NOEXEC, "mode=0620,gid=5,ptmxmode=0666");
	mount("tmpfs", "/dev/shm", "tmpfs", MS_NOSUID | MS_NODEV, NULL);
	mount("tmpfs", "/run", "tmpfs", MS_NOSUID | MS_NODEV, "mode=0755");
	mount("tmpfs", "/tmp", "tmpfs", MS_NOSUID | MS_NODEV, "mode=1777");
	mount("cgroup2", "/sys/fs/cgroup", "cgroup2", MS_NOSUID | MS_NODEV | MS_NOEXEC, NULL);
	symlink("/proc/self/fd", "/dev/fd"); symlink("/proc/self/fd/0", "/dev/stdin");
	symlink("/proc/self/fd/1", "/dev/stdout"); symlink("/proc/self/fd/2", "/dev/stderr");
	mkdirs(RUN, 0755); mkdir("/run/lock", 01777); mkdir("/tmp/.X11-unix", 01777);
	h = slurp("/etc/hostname", NULL);
	if (h) {
		h[strcspn(h, "\n")] = 0;
		sethostname(h, strlen(h));
	}

	sigemptyset(&chld); sigaddset(&chld, SIGCHLD); sigaddset(&chld, SIGTERM); sigaddset(&chld, SIGUSR1); sigaddset(&chld, SIGUSR2);
	sigprocmask(SIG_BLOCK, &chld, &old);
	signal(SIGCHLD, on_power);
	signal(SIGTERM, on_power); signal(SIGUSR1, on_power); signal(SIGUSR2, on_power);
	reboot(RB_DISABLE_CAD);

	if (!single) {
		pid_t p = fork();

		if (!p) {
			sigprocmask(SIG_SETMASK, &old, NULL);
			execl("/bin/sh", "sh", "/etc/vesper/boot", NULL);
			_exit(127);
		}
		waitpid(p, NULL, 0);
	}
	sock = socket(AF_UNIX, SOCK_DGRAM | SOCK_CLOEXEC, 0);
	unlink(SOCK);
	bind(sock, (void *)&sa, sizeof(sa));
	chmod(SOCK, 0600);
	if (!single)
		svc_scan();
	for (;;) {
		struct pollfd pf[2] = { { .fd = sock, .events = POLLIN }, { .fd = -1, .events = POLLIN } };
		struct timespec soon = { .tv_sec = 1 }, *wait = NULL;
		time_t now = time(NULL);
		pid_t p;

		for (i = 0; i < n_svcs; i++) {
			struct svc *s = &svcs[i];

			if (on_call(s))
				call_listen(s->want);
			if (s->pid > 0 || !s->want)
				continue;
			/* a service that keeps dying is tried less and less often */
			if (s->fails && now - s->since < (1 << (s->fails > 6 ? 6 : s->fails)))
				wait = &soon;
			else if (on_call(s) && poll(&(struct pollfd){ .fd = call, .events = POLLIN }, 1, 0) < 1)
				pf[1].fd = call;
			else
				svc_start(s);
		}
		if (console_pid[0] <= 0)
			console_pid[0] = getty("/dev/hvc0", "xterm-256color"), console_since = now;
		if (console_pid[1] <= 0 && !single && !access("/dev/tty1", F_OK))
			console_pid[1] = getty("/dev/tty1", "linux");
		if (ppoll(pf, 2, wait, &old) > 0 && pf[0].revents)
			svc_request(sock);
		if (pending_power && pending_power != SIGCHLD)
			shut_down(pending_power);
		pending_power = 0;
		while ((p = waitpid(-1, NULL, WNOHANG)) > 0) {
			for (i = 0; i < 2; i++)
				if (console_pid[i] == p) {
					console_pid[i] = 0;
					if (!i && time(NULL) - console_since > 1)
						shell_left();
				}
			for (i = 0; i < n_svcs; i++)
				if (svcs[i].pid == p) {
					svcs[i].pid = 0;
					svcs[i].fails = time(NULL) - svcs[i].since > 20 ? 0 : svcs[i].fails + 1;
				}
		}
	}
}

/* ------------------------------------------------------------------ svc */

static int svc_main(int argc, char **argv)
{
	struct sockaddr_un me = { .sun_family = AF_UNIX }, to = { .sun_family = AF_UNIX, .sun_path = SOCK };
	const char *cmd = argc > 1 ? argv[1] : "list", *name = argc > 2 ? argv[2] : NULL;
	char b[4096], path[256], *l;
	int s;
	ssize_t n;

	if (!strcmp(cmd, "log") && name) {
		snprintf(path, sizeof(path), "/var/log/%s.log", name);
		execlp("tail", "tail", "-n", "50", "-f", path, NULL);
		return 1;
	}
	if (strcmp(cmd, "list") && (!name || !strstr(" start stop restart enable disable ", cmd))) {
		fprintf(stderr, "Services are the programs in " SERVICES ".\n\nsvc [list]\nsvc start|stop|restart|enable|disable|log NAME\n");
		return 2;
	}
	if (!strcmp(cmd, "enable") || !strcmp(cmd, "disable")) {
		snprintf(path, sizeof(path), DISABLED "/%s", name);
		if (cmd[0] == 'e') {
			unlink(path);
			cmd = "start";
		} else {
			mkdirs(DISABLED, 0755);
			put(path, "");
			cmd = "stop";
		}
	}
	s = socket(AF_UNIX, SOCK_DGRAM, 0);
	snprintf(me.sun_path, sizeof(me.sun_path), RUN "/svc.%d", getpid());
	if (bind(s, (void *)&me, sizeof(me)) || connect(s, (void *)&to, sizeof(to))) {
		perror("svc: init does not answer");
		return 1;
	}
	n = snprintf(b, sizeof(b), "%s%s%s", cmd, name ? " " : "", name ? name : "");
	if (send(s, b, n, 0) == n && (n = recv(s, b, sizeof(b) - 1, 0)) >= 0)
		b[n] = 0;
	else
		snprintf(b, sizeof(b), "!init does not answer");
	unlink(me.sun_path);
	if (b[0] == '!') {
		fprintf(stderr, "svc: %s\n", b + 1);
		return 1;
	}
	if (name)
		return 0;
	printf(DIM "%-16s %-10s %7s  %s" OFF "\n", "service", "state", "pid", "at boot");
	for (l = strtok(b, "\n"); l; l = strtok(NULL, "\n")) {
		char nm[64];
		int pid, want, en;
		long since;

		if (sscanf(l, "%63s %d %d %ld %d", nm, &pid, &want, &since, &en) != 5)
			continue;
		printf("%-16s %-10s ", nm, pid ? "running" : want == 2 ? "on demand" : want ? "failing" : "stopped");
		if (pid)
			printf("%7d", pid);
		else
			printf("%7s", "-");
		printf("  %s\n", en ? "yes" : "no");
	}
	return 0;
}

/* -------------------------------------------------------------- vesperd */

static int host = -1;

static int tell(char op, const void *a, size_t an, const void *b, size_t bn)
{
	static char *buf;
	ssize_t r;

	if (host < 0)
		host = open("/dev/hostctl", O_WRONLY | O_CLOEXEC);
	if (host < 0 || (!buf && !(buf = malloc(65536))) || 1 + an + bn > 65536)
		return -1;
	buf[0] = op;
	memcpy(buf + 1, a, an);
	if (bn)
		memcpy(buf + 1 + an, b, bn);
	r = write(host, buf, 1 + an + bn);
	return r < 0 ? -1 : 0;
}

static int send_file(unsigned char id, const char *path, const char *name)
{
	int fd = open(path, O_RDONLY | O_CLOEXEC), n;
	static char b[60000];
	struct stat st;

	if (fd < 0 || fstat(fd, &st) || S_ISDIR(st.st_mode)) {
		n = snprintf(b, sizeof(b), "%c%s: %s", id, path, fd < 0 ? strerror(errno) : "is a directory");
		tell('e', b, n, NULL, 0);
		if (fd >= 0)
			close(fd);
		return -1;
	}
	n = snprintf(b, sizeof(b), "%c%lld", id, (long long)st.st_size);
	if (!id)		/* a zero byte would end the string */
		b[0] = 0, n = 1 + sprintf(b + 1, "%lld", (long long)st.st_size);
	tell('f', b, n + 1, name, strlen(name));
	while ((n = read(fd, b, sizeof(b))) > 0)
		tell('d', &id, 1, b, n);
	close(fd);
	tell('z', &id, 1, NULL, 0);
	return 0;
}
static void list_dir(const char *path)
{
	size_t n = 0, cap = 65000;
	char *b = malloc(cap), real[4096];
	struct dirent *e;
	DIR *d;

	if (!realpath(path, real))
		snprintf(real, sizeof(real), "%s", path);
	d = opendir(real);
	if (!d) {
		n = snprintf(b, cap, "%c%s: %s", 0, path, strerror(errno));
		tell('e', b, 1 + strlen(b + 1), NULL, 0);
		free(b);
		return;
	}
	n = snprintf(b, cap, "%s\n", real);
	while ((e = readdir(d)) && n < cap - 400) {
		struct stat st;

		if (!strcmp(e->d_name, ".") || !strcmp(e->d_name, "..") || fstatat(dirfd(d), e->d_name, &st, 0))
			continue;
		n += snprintf(b + n, cap - n, "%c %lld %s\n", S_ISDIR(st.st_mode) ? 'd' : '-', (long long)st.st_size, e->d_name);
	}
	closedir(d);
	tell('a', b, n, NULL, 0);
	free(b);
}

#define SHELLS 40
static struct { pid_t pid; int port; } shells[SHELLS];

static void environment(void)
{
	setenv("HOME", "/root", 1); setenv("USER", "root", 1); setenv("LOGNAME", "root", 1); setenv("SHELL", "/bin/bash", 1);
	setenv("XDG_RUNTIME_DIR", "/run/user/0", 1); setenv("WAYLAND_DISPLAY", "wayland-0", 1); setenv("DISPLAY", ":0", 1); setenv("_JAVA_AWT_WM_NONREPARENTING", "1", 1);
	setenv("DBUS_SESSION_BUS_ADDRESS", "unix:path=/run/user/0/bus", 1); setenv("XDG_DATA_DIRS", "/usr/local/share:/usr/share:/nix/profile/share", 1);
	if (chdir("/root"))
		chdir("/");
}
static void open_shell(int port, const char *cmd, const char *dir)
{
	char tty[32], *script = NULL;
	unsigned i;
	pid_t p;

	for (i = 0; i < SHELLS && shells[i].pid; i++)
		;
	if (i == SHELLS)
		return;
	snprintf(tty, sizeof(tty), "/dev/hvc%d", port);
	if (cmd && asprintf(&script, "%s\nr=$?; [ $r = 0 ] || { printf '\\n" DIM "It ended with status %%s. Press Enter.' $r; read -r _; }", cmd) < 0)
		return;
	p = fork();
	if (!p) {
		struct termios t;
		int fd;

		reset_signals();
		setsid();
		fd = open(tty, O_RDWR);
		if (fd < 0)
			_exit(1);
		ioctl(fd, TIOCSCTTY, 1);
		if (!tcgetattr(fd, &t)) {	/* whatever the last user left behind */
			t.c_iflag = ICRNL | IXON | IXANY | IUTF8; t.c_oflag = OPOST | ONLCR;
			t.c_lflag = ISIG | ICANON | ECHO | ECHOE | ECHOK | ECHOCTL | ECHOKE | IEXTEN;
			tcsetattr(fd, TCSANOW, &t);
		}
		dup2(fd, 0); dup2(fd, 1); dup2(fd, 2);
		if (fd > 2)
			close(fd);
		setenv("TERM", "xterm-256color", 1); setenv("COLORTERM", "truecolor", 1);
		environment();
		if (dir && *dir && chdir(dir))
			fprintf(stderr, "%s: %s\r\n", dir, strerror(errno));
		if (script)
			execl("/bin/bash", "-bash", "-lc", script, NULL);
		else
			execl("/bin/bash", "-bash", NULL);
		_exit(1);
	}
	free(script);
	shells[i].pid = p;
	shells[i].port = port;
}
static void screen_mode(bool graphics)
{
	int fd = open("/dev/tty2", O_RDWR | O_NOCTTY | O_CLOEXEC), one = open("/dev/tty1", O_RDWR | O_NOCTTY | O_CLOEXEC);

	if (graphics) {
		ioctl(fd, VT_ACTIVATE, 2);
		ioctl(fd, KDSETMODE, KD_GRAPHICS);
		ioctl(fd, KDSKBMODE, K_OFF);
	} else {
		ioctl(fd, KDSKBMODE, K_UNICODE);
		ioctl(fd, KDSETMODE, KD_TEXT);
		ioctl(one, VT_ACTIVATE, 1);
	}
	close(fd);
	close(one);
}
/* onscreen CMD: give the screen to a program until it ends */
static volatile pid_t screen_child;
static void pass_on(int sig)
{
	if (screen_child > 0)
		kill(screen_child, SIGTERM);
}
static int onscreen_main(int argc, char **argv)
{
	char b[32], *old = slurp(RUN "/screen.pid", NULL);
	int st = 0, i;

	if (argc < 2) {
		fprintf(stderr, "onscreen PROGRAM [ARGUMENTS]: run something that draws, in the Screen window\n");
		return 2;
	}
	if (!strcmp(argv[1], "--show")) {		/* only bring the tab to the front */
		tell('v', "", 0, NULL, 0);
		return 0;
	}
	if (old && atoi(old) > 1 && !kill(atoi(old), SIGTERM))	/* one at a time */
		for (i = 0; i < 40 && !kill(atoi(old), 0); i++)
			usleep(50000);
	signal(SIGTERM, pass_on); signal(SIGINT, pass_on); signal(SIGHUP, pass_on);
	snprintf(b, sizeof(b), "%d\n", getpid());
	put(RUN "/screen.pid", b);
	tell('v', "", 0, NULL, 0);
	screen_mode(true);
	screen_child = fork();
	if (!screen_child) {
		reset_signals();
		if (isatty(0))
			signal(SIGINT, SIG_IGN);
		execvp(argv[1], argv + 1);
		fprintf(stderr, "onscreen: %s: %s\n", argv[1], strerror(errno));
		_exit(127);
	}
	while (waitpid(screen_child, &st, 0) < 0 && errno == EINTR)
		;
	unlink(RUN "/screen.pid");
	screen_mode(false);
	tell('V', "", 0, NULL, 0);
	return WIFEXITED(st) ? WEXITSTATUS(st) : 0;
}
static void run_on_screen(const char *cmd)
{
	int fd, log;

	if (fork())
		return;
	fd = open("/dev/null", O_RDONLY);
	log = open(RUN "/screen.log", O_WRONLY | O_CREAT | O_TRUNC, 0644);
	reset_signals();
	setsid();
	dup2(fd, 0); dup2(log, 1); dup2(log, 2);
	environment();
	execl("/bin/bash", "-bash", "-lc", cmd, NULL);
	_exit(1);
}

static struct { int fd; char *path; } up[256];
static void upload_result(unsigned char id, const char *err) { tell('u', &id, 1, err, strlen(err)); }

static void certificates(const char *pem, size_t n)
{
	size_t len = 0;
	char *base = slurp("/usr/share/vesper/ca-certificates.crt", &len);
	int fd = open(RUN "/ca.tmp", O_WRONLY | O_CREAT | O_TRUNC, 0644);

	if (base)
		write(fd, base, len);
	write(fd, "\n", 1);
	write(fd, pem, n);
	close(fd);
	rename(RUN "/ca.tmp", RUN "/ca-certificates.crt");
	free(base);
}
static void time_zone(const char *tz)
{
	char p[256];

	snprintf(p, sizeof(p), "/usr/share/zoneinfo/%s", tz);
	if (strstr(tz, "..") || access(p, R_OK))
		return;
	unlink("/etc/localtime");
	symlink(p, "/etc/localtime");
	snprintf(p, sizeof(p), "%s\n", tz);
	put("/etc/timezone", p);
}

#define DISKPATH "/proc/1/fd/9"
/* While it is in use the file system gets larger: when the page sees that it fills up, and the browser has room. */
static void grow_disk(unsigned gib)
{
	int fd = open(DISKPATH, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
	struct statfs f;

	if (fd >= 0 && !fstatfs(fd, &f)) {
		__u64 blocks = ((__u64)gib << 30) / f.f_bsize;

		if (ioctl(fd, _IOW('f', 16, __u64), &blocks))		/* EXT4_IOC_RESIZE_FS */
			perror("growing the disk");
	}
	if (fd >= 0)
		close(fd);
}
static void status(void);
static void message(char *m, size_t n)
{
	unsigned char id = n > 1 ? m[1] : 0;
	unsigned i;

	m[n] = 0;
	switch (m[0]) {
	case 'C': certificates(m + 1, n - 1); break;
	case 'T': time_zone(m + 1); break;
	case 'L': open_shell(id, NULL, n > 2 ? m + 2 : NULL); break;
	case 'R': open_shell(id, m + 2, NULL); break;
	case 'D': run_on_screen(m + 1); break;
	case 'H':
		for (i = 0; i < SHELLS; i++)
			if (shells[i].pid && shells[i].port == id) {
				kill(-shells[i].pid, SIGHUP); kill(-shells[i].pid, SIGCONT);
			}
		break;
	case 'A': list_dir(m + 1); break;
	case 'G': send_file(id, m + 2, m + 2); break;
	case 'U': {
		char *s;

		if (up[id].path) {
			close(up[id].fd);
			free(up[id].path);
		}
		up[id].path = strdup(m + 2);
		s = strrchr(up[id].path, '/');
		if (s && s != up[id].path) {
			*s = 0;
			mkdirs(up[id].path, 0755);
			*s = '/';
		}
		up[id].fd = open(up[id].path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
		if (up[id].fd < 0) {
			upload_result(id, strerror(errno));
			free(up[id].path);
			up[id].path = NULL;
		}
		break;
	}
	case 'W':
		if (up[id].path) {
			size_t o = 2;
			ssize_t r = 0;

			while (o < n && (r = write(up[id].fd, m + o, n - o)) > 0)
				o += r;
			if (r < 0) {
				upload_result(id, strerror(errno));
				close(up[id].fd);
				free(up[id].path);
				up[id].path = NULL;
			}
		}
		break;
	case 'E':
		if (up[id].path) {
			char b[4] = "";
			int fd = open(up[id].path, O_RDONLY);

			/* programs should just run */
			if (fd >= 0 && read(fd, b, 4) >= 2 && (!memcmp(b, "\177ELF", 4) || !memcmp(b, "#!", 2)))
				fchmod(fd, 0755);
			if (fd >= 0)
				close(fd);
			close(up[id].fd);
			free(up[id].path);
			up[id].path = NULL;
			upload_result(id, "");
		}
		break;
	case 'P': put(RUN "/clipboard", m + 1); break;
	case 'Z':		/* save the running machine: without what can be read from the disks again */
		if (!fork()) {
			sync();
			put("/proc/sys/vm/drop_caches", "3");
			if ((i = open("/dev/hostctl", O_WRONLY | O_CLOEXEC)) >= 0)
				ioctl(i, HOSTCTL_SAVE);
			_exit(0);
		}
		break;
	case 'Y':		/* the machine was loaded: random numbers must not come twice */
		if ((i = open("/dev/urandom", O_RDWR | O_CLOEXEC)) >= 0) {
			ioctl(i, RNDRESEEDCRNG);
			close(i);
		}
		break;
	case 'N': {			/* a notification was closed, or one of its buttons pressed */
		int f = open(RUN "/notify", O_WRONLY | O_NONBLOCK | O_CLOEXEC);

		if (f >= 0) {
			dprintf(f, "%s\n", m + 1);
			close(f);
		}
		break;
	}
	case 'S':
		if (!fork()) {
			sync();
			tell('y', "", 0, NULL, 0);
			_exit(0);
		}
		break;
	case 'K':
		if (!fork()) {
			grow_disk(atoi(m + 1));
			status();
			_exit(0);
		}
		break;
	case 'Q': kill(1, SIGUSR2); break;
	case 'B': kill(1, SIGTERM); break;
	}
}
static void status(void)
{
	char *m = slurp("/proc/meminfo", NULL), *a, b[128];
	struct statfs f = { 0 };
	int fd = open(DISKPATH, O_RDONLY | O_DIRECTORY | O_CLOEXEC);

	if (!m)
		return;
	a = strstr(m, "MemAvailable:");
	if (fd >= 0) {
		fstatfs(fd, &f);
		close(fd);
	}
	snprintf(b, sizeof(b), "%ld %ld %llu %llu", atol(m + 9), a ? atol(a + 13) : 0, (unsigned long long)f.f_bavail * f.f_bsize >> 20, (unsigned long long)f.f_blocks * f.f_bsize >> 20);
	tell('s', b, strlen(b), NULL, 0);
	free(m);
}
static void wake(int sig) { }
static int daemon_main(void)
{
	struct sigaction chld = { .sa_handler = wake };	/* ends poll() */
	int fd = open("/dev/hostctl", O_RDONLY | O_NONBLOCK | O_CLOEXEC);
	static char m[65537];

	if (fd < 0) {
		perror("/dev/hostctl");
		sleep(3600);
		return 1;
	}
	sigaction(SIGCHLD, &chld, NULL);
	tell('r', "1", 1, NULL, 0);
	status();
	for (;;) {
		struct pollfd p = { .fd = fd, .events = POLLIN };
		unsigned i;
		ssize_t n;
		pid_t c;

		if (poll(&p, 1, 1500) == 0)
			status();
		while ((n = read(fd, m, sizeof(m) - 1)) > 0)
			message(m, n);
		while ((c = waitpid(-1, NULL, WNOHANG)) > 0) {
			for (i = 0; i < SHELLS; i++)
				if (shells[i].pid == c) {
					char port = shells[i].port;

					shells[i].pid = 0;
					tell('x', &port, 1, NULL, 0);
				}
		}
	}
}

/* ---------------------------------------------------------------- tools */

static int dl_main(int argc, char **argv)
{
	int i, r = 0;

	if (argc < 2) {
		fprintf(stderr, "dl FILE...: save files on the computer in front of you\n");
		return 2;
	}
	for (i = 1; i < argc; i++) {
		const char *s = strrchr(argv[i], '/');
		struct stat st;

		if (stat(argv[i], &st) || S_ISDIR(st.st_mode)) {
			fprintf(stderr, "dl: %s: %s\n", argv[i], S_ISDIR(st.st_mode) ? "is a directory (pack it with tar first)" : strerror(errno));
			r = 1;
			continue;
		}
		r |= send_file(128 + (getpid() + i) % 127, argv[i], s ? s + 1 : argv[i]) != 0;
	}
	return r;
}
static int open_main(int argc, char **argv)
{
	int i;

	if (argc < 2) {
		fprintf(stderr, "open URL|PORT|FILE|FOLDER...: show it on the desktop\n");
		return 2;
	}
	i = strlen(argv[1]);
	if (i > 4 && (!strcasecmp(argv[1] + i - 4, ".exe") || !strcasecmp(argv[1] + i - 4, ".msi")) && !access(argv[1], R_OK)) {
		argv[0] = "wine";
		execvp("wine", argv);
	}
	for (i = 1; i < argc; i++) {
		char real[4096];

		if (!strstr(argv[i], "://") && realpath(argv[i], real))
			tell('o', real, strlen(real), NULL, 0);
		else
			tell('o', argv[i], strlen(argv[i]), NULL, 0);
	}
	return 0;
}
static int clip_main(int argc, char **argv)
{
	static char b[60000];
	size_t n = 0;
	ssize_t r;

	if (argc > 1 && !strcmp(argv[1], "-o")) {
		char *c = slurp(RUN "/clipboard", &n);

		if (c)
			fwrite(c, 1, n, stdout);
		return !c;
	}
	while (n < sizeof(b) && (r = read(0, b + n, sizeof(b) - n)) > 0)
		n += r;
	return tell('c', b, n, NULL, 0) != 0;
}
static int power_main(const char *name, int argc, char **argv)
{
	int i;

	for (i = 1; i < argc; i++)
		if (!strcmp(argv[i], "-f")) {
			sync();
			reboot(name[0] == 'r' ? RB_AUTOBOOT : name[0] == 'h' ? RB_HALT_SYSTEM : RB_POWER_OFF);
		}
	if (kill(1, name[0] == 'r' ? SIGTERM : name[0] == 'h' ? SIGUSR1 : SIGUSR2)) {
		perror(name);
		return 1;
	}
	return 0;
}

/* v3 PROGRAM: AVX works for every program, but CPUID tells only those of it that are started this way */
static int v3_main(int argc, char **argv)
{
	if (argc < 2) {
		fprintf(stderr, "v3 PROGRAM [ARGUMENTS]: tell a program that this processor has AVX, AVX2, FMA and BMI (x86-64-v3).\n"
			"For programs that refuse to start without them, and to try with those that compute a lot. No other needs v3.\n");
		return 2;
	}
	if (syscall(SYS_arch_prctl, 0x5601, 1))		/* ARCH_SET_V3 */
		perror("v3");
	execvp(argv[1], argv + 1);
	fprintf(stderr, "v3: %s: %s\n", argv[1], strerror(errno));
	return errno == ENOENT ? 127 : 126;
}

int main(int argc, char **argv)
{
	const char *n = strrchr(argv[0], '/');

	n = n ? n + 1 : argv[0];
	if (getpid() == 1)
		return access("/etc/vesper", F_OK) ? stage1() : init_main(argc, argv);
	if (!strcmp(n, "vesperd")) return daemon_main();
	if (!strcmp(n, "svc")) return svc_main(argc, argv);
	if (!strcmp(n, "dl")) return dl_main(argc, argv);
	if (!strcmp(n, "open") || !strcmp(n, "xdg-open")) return open_main(argc, argv);
	if (!strcmp(n, "clip")) return clip_main(argc, argv);
	if (!strcmp(n, "onscreen")) return onscreen_main(argc, argv);
	if (!strcmp(n, "v3")) return v3_main(argc, argv);
	if (!strcmp(n, "poweroff") || !strcmp(n, "reboot") || !strcmp(n, "halt")) return power_main(n, argc, argv);
	fprintf(stderr, "vesper: call me init, vesperd, svc, dl, open, clip, onscreen, v3, poweroff, reboot or halt\n");
	return 2;
}
