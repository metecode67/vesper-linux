/*
 * System calls of 32-bit programs, above all those that differ from the ones of 64 bits: structures, numbers in pairs of registers, old
 * calls.  Prints only what is the same on every computer.  gcc -m32 -static -O2
 */
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/futex.h>
#include <netinet/in.h>
#include <poll.h>
#include <pty.h>
#include <sched.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/eventfd.h>
#include <sys/file.h>
#include <sys/inotify.h>
#include <sys/ioctl.h>
#include <sys/ipc.h>
#include <sys/mman.h>
#include <sys/msg.h>
#include <sys/personality.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/select.h>
#include <sys/sem.h>
#include <sys/sendfile.h>
#include <sys/shm.h>
#include <sys/signalfd.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <sys/syscall.h>
#include <sys/sysinfo.h>
#include <sys/time.h>
#include <sys/timerfd.h>
#include <sys/times.h>
#include <sys/uio.h>
#include <sys/un.h>
#include <sys/utsname.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define say(...) (printf(__VA_ARGS__), fflush(stdout))
#define ok(name, x) say("%-28s %s\n", name, (x) ? "ok" : (snprintf(why, sizeof(why), "WRONG (errno %d, line %d)", errno, __LINE__), why))
static char why[64];
static char dir[] = "/tmp/l32-XXXXXX";
static const char *in(const char *f) { static char b[8][64]; static int n; n = (n + 1) & 7; snprintf(b[n], 64, "%s/%s", dir, f); return b[n]; }

static long int80(long n, long a, long b, long c, long d, long e, long f)
{
	long r;

	asm volatile("push %%ebp; push %%ebx; mov %2, %%ebx; mov (%%ebx), %%ebp; mov 4(%%ebx), %%ebx; int $0x80; pop %%ebx; pop %%ebp"
		: "=a"(r) : "a"(n), "r"(((long[]) { f, a })), "c"(b), "d"(c), "S"(d), "D"(e) : "memory", "cc");
	return r;
}

static void files(void)
{
	char *f = strdup(in("big"));
	int fd = open(f, O_RDWR | O_CREAT | O_TRUNC | O_LARGEFILE, 0640), fd2;
	struct stat64 s; struct stat t; struct statx x; struct flock64 l = { .l_type = F_WRLCK, .l_start = 5LL << 32, .l_len = 7 };
	struct statfs64 v; struct statfs w;
	off64_t o = 6LL << 30, p;
	char b[16] = { 0 };
	int n = 0;
	long e;

	ok("open", fd >= 0);
	ok("pwrite64", pwrite64(fd, "beyond four", 11, o) == 11);
	ok("pread64", pread64(fd, b, 11, o) == 11 && !strcmp(b, "beyond four"));
	ok("llseek", lseek64(fd, -11, SEEK_END) == o);
	ok("fstat64", !fstat64(fd, &s) && s.st_size == o + 11 && (s.st_mode & 07777) == 0640 && s.st_nlink == 1 && s.st_uid == getuid());
	ok("fstat, too large", fstat(fd, &t) == -1 && errno == EOVERFLOW);
	ok("statx", !statx(AT_FDCWD, f, 0, STATX_SIZE | STATX_INO, &x) && x.stx_size == o + 11 && x.stx_ino == s.st_ino);
	ok("open without O_LARGEFILE", int80(SYS_open, (long)f, O_RDONLY, 0, 0, 0, 0) == -EOVERFLOW);
	ok("truncate64", !truncate64(f, (5LL << 30) + 1) && !stat64(f, &s) && s.st_size == (5LL << 30) + 1);
	ok("ftruncate64", !ftruncate64(fd, 100) && !lstat64(f, &s) && s.st_size == 100);
	ok("stat", !stat(f, &t) && t.st_size == 100 && t.st_ino == s.st_ino && t.st_dev == s.st_dev);
	ok("fallocate", !fallocate64(fd, 0, 0, 300000) && !fstat64(fd, &s) && s.st_size == 300000 && s.st_blocks >= 300000 / 512);
	ok("posix_fadvise64", !posix_fadvise64(fd, 1LL << 33, 1LL << 34, POSIX_FADV_DONTNEED));
	ok("fadvise64, bad advice", int80(SYS_fadvise64, fd, 0, 0, 10, 99, 0) == -EINVAL);
	ok("readahead", !readahead(fd, 0, 100));
	ok("sync_file_range", !sync_file_range(fd, 0, 1000, SYNC_FILE_RANGE_WRITE));
	ok("fcntl64 F_SETLK64", !fcntl64(fd, F_SETLK64, &l));
	if (!fork()) {
		struct flock64 g = { .l_type = F_WRLCK, .l_start = 5LL << 32, .l_len = 1 };
		int q = open(f, O_RDWR);
		_exit(fcntl64(q, F_GETLK64, &g) == 0 && g.l_type == F_WRLCK && g.l_start == 5LL << 32 && g.l_len == 7 && g.l_pid == getppid() ? 0 : 1);
	}
	wait(&n);
	ok("fcntl64 F_GETLK64", n == 0);
	ok("fcntl F_DUPFD", (n = fcntl(fd, F_DUPFD_CLOEXEC, 60)) >= 60 && fcntl(n, F_GETFD) == FD_CLOEXEC && !close(n));
	ok("flock", !flock(fd, LOCK_EX));
	ok("statfs64", !statfs64(dir, &v) && v.f_bsize >= 512 && v.f_blocks > 0 && v.f_namelen == 255);
	ok("fstatfs", !fstatfs(fd, &w) && w.f_type == v.f_type && w.f_bsize == v.f_bsize);
	ok("sendfile64", (fd2 = open(in("copy"), O_RDWR | O_CREAT | O_LARGEFILE, 0600)) >= 0 && pwrite(fd, "xyz", 3, 1000) == 3 && (p = 1000, sendfile64(fd2, fd, &p, 3)) == 3 && p == 1003);
	ok("copy_file_range", (o = 1000, p = 3, copy_file_range(fd, &o, fd2, &p, 3, 0)) == 3 && pread(fd2, b, 6, 0) == 6 && !memcmp(b, "xyzxyz", 6));
	{ struct iovec i[2] = { { "ab", 2 }, { "cdef", 4 } }, j[2] = { { b, 3 }, { b + 8, 3 } };
	ok("pwritev, preadv", pwritev64(fd2, i, 2, 5LL << 30) == 6 && preadv64(fd2, j, 2, 5LL << 30) == 6 && !memcmp(b, "abc", 3) && !memcmp(b + 8, "def", 3));
	ok("writev, readv", lseek(fd2, 0, SEEK_SET) == 0 && writev(fd2, i, 2) == 6 && lseek(fd2, 0, SEEK_SET) == 0 && readv(fd2, j, 2) == 6 && b[10] == 'f'); }
	{ struct timespec ts[2] = { { 1000000000, 5000 }, { 1234567890, 999 } }; struct timeval tv[2] = { { 3, 4 }, { 5, 6 } };
	ok("utimensat", !utimensat(AT_FDCWD, f, ts, 0) && !stat64(f, &s) && s.st_mtime == 1234567890 && s.st_mtim.tv_nsec == 999);
	ok("utimes", !utimes(f, tv) && !stat64(f, &s) && s.st_atime == 3 && s.st_mtime == 5 && s.st_mtim.tv_nsec == 6000); }
	{ DIR *d = opendir(dir); struct dirent *a; char all[4] = { 0 };
	for (n = 0; (a = readdir(d));) if (a->d_name[0] != '.' && n < 3) all[n++] = a->d_name[0];
	closedir(d); ok("getdents", n == 2 && strchr(all, 'b') && strchr(all, 'c')); }
	{ long g[64]; fd2 = open(dir, O_RDONLY | O_DIRECTORY); ok("getdents of old", (n = int80(SYS_getdents, fd2, (long)g, sizeof(g), 0, 0, 0)) > 0 && ((short *)g)[4] <= n); close(fd2); }
	ok("link, symlink, rename", !link(f, in("l")) && !symlink("l", in("s")) && !rename(in("s"), in("t")) && readlink(in("t"), b, 16) == 1 && !unlink(in("l")) && !unlink(in("t")));
	ok("chown32", !chown(f, getuid(), getgid()) && !fchownat(AT_FDCWD, f, -1, -1, 0));
	ok("chown16", !int80(SYS_chown, (long)f, 0xffff, 0xffff, 0, 0, 0));
	{ long g[16]; e = int80(SYS_oldstat, (long)f, (long)g, 0, 0, 0, 0); } ok("oldstat", e == 0 || e == -EOVERFLOW);
	{ struct pollfd pf = { fd, POLLIN, 0 }; ok("poll", poll(&pf, 1, 0) == 1 && pf.revents == POLLIN); }
	n = inotify_init1(IN_NONBLOCK); ok("inotify", n >= 0 && inotify_add_watch(n, dir, IN_CREATE) > 0 && close(open(in("new"), O_CREAT | O_RDWR, 0600)) == 0 && read(n, why, 64) == 32); close(n);
	unlink(in("new")); unlink(f); unlink(in("copy")); close(fd);
}

static void memory(void)
{
	char *p = mmap(0, 1 << 20, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0), *q, *z;
	int fd = open(in("map"), O_RDWR | O_CREAT, 0600);
	struct { long a, l, p, f, d, o; } old = { 0, 4096, PROT_READ, MAP_SHARED, fd, 4096 };
	size_t n = 0;

	ok("mmap", p != MAP_FAILED && (p[1 << 19] = 1));
	ok("mremap", (q = mremap(p, 1 << 20, 4 << 20, MREMAP_MAYMOVE)) != MAP_FAILED && q[1 << 19] == 1 && !munmap(q, 4 << 20));
	ftruncate(fd, 8192); pwrite(fd, "second page", 12, 4096);
	z = (char *)int80(SYS_mmap, (long)&old, 0, 0, 0, 0, 0);
	ok("mmap of old", (unsigned long)z < -4096ul && !strcmp(z, "second page"));
	ok("mmap2", (z = mmap64(0, 4096, PROT_READ, MAP_SHARED, fd, 4096)) != MAP_FAILED && !strcmp(z, "second page"));
	ok("brk", (z = sbrk(100000)) != (void *)-1 && (z[99999] = 1) && sbrk(0) == z + 100000);
	ok("mprotect", !mprotect((void *)((long)z & -4096), 4096, PROT_READ | PROT_WRITE));
	while ((q = mmap(0, 64 << 20, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0)) != MAP_FAILED) n++;
	ok("nearly 4 GB of addresses", errno == ENOMEM && n >= 58);
	ok("MAP_FIXED at the end", mmap((void *)0xffffe000, 4096, PROT_READ, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0) == MAP_FAILED && errno == ENOMEM);
	unlink(in("map")); close(fd);
}

static void ipc(void)
{
	int m = shmget(IPC_PRIVATE, 10000, IPC_CREAT | 0600), s = semget(IPC_PRIVATE, 2, IPC_CREAT | 0600), q = msgget(IPC_PRIVATE, IPC_CREAT | 0600);
	struct shmid_ds d; struct semid_ds e; struct msqid_ds g; struct shminfo si;
	unsigned short v[2] = { 3, 4 };
	struct sembuf o[2] = { { 0, -3, 0 }, { 1, 1, 0 } };
	struct { long t; char s[8]; } b = { 7, "message" }, c = { 0 };
	struct timespec t = { 0, 1000000 };
	char *p;

	ok("shmget, shmat", m >= 0 && (p = shmat(m, 0, 0)) != (void *)-1 && (p[9999] = 1));
	ok("shmctl", !shmctl(m, IPC_STAT, &d) && d.shm_segsz == 10000 && d.shm_nattch == 1 && d.shm_cpid == getpid() && d.shm_perm.mode == 0600);
	ok("shmctl IPC_INFO", shmctl(m, IPC_INFO, (void *)&si) >= 0 && si.shmmin == 1);
	ok("shmdt", !shmdt(p) && !shmctl(m, IPC_RMID, 0));
	ok("semctl SETALL", !semctl(s, 0, SETALL, v) && semctl(s, 0, GETVAL) == 3);
	ok("semop", !semop(s, o, 2) && semctl(s, 0, GETVAL) == 0 && semctl(s, 1, GETVAL) == 5);
	ok("semtimedop", semtimedop(s, o, 1, &t) == -1 && errno == EAGAIN);
	ok("semctl IPC_STAT", !semctl(s, 0, IPC_STAT, &e) && e.sem_nsems == 2 && !semctl(s, 0, IPC_RMID));
	ok("msgsnd, msgrcv", !msgsnd(q, &b, 8, 0) && !msgctl(q, IPC_STAT, &g) && g.msg_qnum == 1 && msgrcv(q, &c, 8, 7, 0) == 8 && !strcmp(c.s, "message") && c.t == 7 && !msgctl(q, IPC_RMID, 0));
}

static void sockets(void)
{
	int s[2], l, c, fd, one = 1;
	struct sockaddr_un a = { AF_UNIX }, b;
	socklen_t n = sizeof(b);
	char x[8] = { 0 }, ctl[CMSG_SPACE(4) + CMSG_SPACE(sizeof(struct ucred))];
	struct iovec i = { "hey", 3 }, j = { x, 8 };
	struct msghdr m = { .msg_iov = &i, .msg_iovlen = 1, .msg_control = ctl, .msg_controllen = CMSG_SPACE(4) }, r = { .msg_iov = &j, .msg_iovlen = 1, .msg_control = ctl, .msg_controllen = sizeof(ctl) };
	struct cmsghdr *h = CMSG_FIRSTHDR(&m);
	struct ucred u; struct timeval t = { 2, 500000 }, t2;
	struct mmsghdr mm[2];
	long args[6];

	ok("socketpair", !socketpair(AF_UNIX, SOCK_STREAM, 0, s));
	ok("SO_PASSCRED", !setsockopt(s[1], SOL_SOCKET, SO_PASSCRED, &one, 4));
	h->cmsg_level = SOL_SOCKET; h->cmsg_type = SCM_RIGHTS; h->cmsg_len = CMSG_LEN(4); fd = open("/dev/zero", O_RDONLY); memcpy(CMSG_DATA(h), &fd, 4);
	ok("sendmsg with a file", sendmsg(s[0], &m, 0) == 3);
	memset(ctl, 0, sizeof(ctl)); fd = -1; u.pid = 0;
	ok("recvmsg", recvmsg(s[1], &r, 0) == 3 && !strcmp(x, "hey"));
	for (h = CMSG_FIRSTHDR(&r); h; h = CMSG_NXTHDR(&r, h))
		if (h->cmsg_type == SCM_RIGHTS) memcpy(&fd, CMSG_DATA(h), 4); else if (h->cmsg_type == SCM_CREDENTIALS) memcpy(&u, CMSG_DATA(h), sizeof(u));
	ok("the file arrived", fd >= 0 && read(fd, x, 8) == 8 && x[0] == 0);
	ok("credentials", u.pid == getpid() && u.uid == getuid());
	ok("SO_RCVTIMEO", !setsockopt(s[0], SOL_SOCKET, SO_RCVTIMEO, &t, sizeof(t)) && (n = sizeof(t2), !getsockopt(s[0], SOL_SOCKET, SO_RCVTIMEO, &t2, &n)) && t2.tv_sec == 2 && t2.tv_usec >= 490000);
	memset(mm, 0, sizeof(mm)); mm[0].msg_hdr.msg_iov = &i; mm[0].msg_hdr.msg_iovlen = 1; mm[1] = mm[0];
	ok("sendmmsg", sendmmsg(s[0], mm, 2, 0) == 2 && mm[1].msg_len == 3 && read(s[1], x, 8) == 6);
	l = socket(AF_UNIX, SOCK_STREAM, 0); strcpy(a.sun_path, in("sock"));
	ok("bind, listen", !bind(l, (void *)&a, sizeof(a)) && !listen(l, 1));
	c = socket(AF_UNIX, SOCK_STREAM, 0); n = sizeof(b);
	ok("connect, accept", !connect(c, (void *)&a, sizeof(a)) && (fd = accept(l, 0, 0)) >= 0 && !getpeername(c, (void *)&b, &n) && !strcmp(a.sun_path, b.sun_path));
	args[0] = c; args[1] = (long)"old"; args[2] = 3; args[3] = 0;
	ok("socketcall", int80(SYS_socketcall, 9, (long)args, 0, 0, 0, 0) == 3 && read(fd, x, 8) == 3 && !memcmp(x, "old", 3));
	{ struct sockaddr_in in4 = { AF_INET }; int u1 = socket(AF_INET, SOCK_DGRAM, 0); n = sizeof(in4);
	ok("UDP to itself", !bind(u1, (void *)&in4, n) && !getsockname(u1, (void *)&in4, &n) && (in4.sin_addr.s_addr = htonl(INADDR_LOOPBACK), sendto(u1, "dgram", 5, 0, (void *)&in4, n)) == 5 && recvfrom(u1, x, 8, 0, 0, 0) == 5); close(u1); }
	unlink(a.sun_path); close(s[0]); close(s[1]); close(l); close(c); close(fd);
}

static void times_(void)
{
	struct timespec a, b, r = { 9, 9 }; struct timeval tv; struct tms tm; struct itimerval it = { { 0, 0 }, { 100, 0 } }, io; struct itimerspec is = { { 0, 0 }, { 0, 2000000 } }, iq;
	long o[2], n64[4] = { 0, 0, 3000000, 0 };
	timer_t t; struct sigevent ev = { .sigev_notify = SIGEV_NONE };
	uint64_t n; int fd, e; fd_set f; struct epoll_event ee = { EPOLLIN, { .u64 = 0x123456789abcdefULL } }, eo;
	struct timeval sel = { 0, 1000 };

	clock_gettime(CLOCK_MONOTONIC, &a);
	ok("nanosleep", !nanosleep(&(struct timespec) { 0, 3000000 }, &r));
	ok("clock_nanosleep_time64", !int80(SYS_clock_nanosleep_time64, CLOCK_MONOTONIC, 0, (long)n64, 0, 0, 0));
	clock_gettime(CLOCK_MONOTONIC, &b);
	ok("clock_gettime", (b.tv_sec - a.tv_sec) * 1000000000LL + b.tv_nsec - a.tv_nsec >= 6000000);
	ok("clock_gettime64", !int80(SYS_clock_gettime64, CLOCK_REALTIME, (long)n64, 0, 0, 0, 0) && n64[1] == 0 && labs(n64[0] - time(0)) <= 1);
	ok("time, gettimeofday", !gettimeofday(&tv, 0) && labs(tv.tv_sec - int80(SYS_time, (long)o, 0, 0, 0, 0, 0)) <= 1 && labs(o[0] - tv.tv_sec) <= 1);
	ok("clock_getres", !clock_getres(CLOCK_MONOTONIC, &r) && r.tv_sec == 0);
	ok("times", times(&tm) != -1);
	ok("setitimer", !setitimer(ITIMER_REAL, &it, 0) && !getitimer(ITIMER_REAL, &io) && io.it_value.tv_sec == 99 && alarm(0) >= 99);
	ok("timer_create", !timer_create(CLOCK_MONOTONIC, &ev, &t) && (is.it_value.tv_sec = 50, !timer_settime(t, 0, &is, 0)) && !timer_gettime(t, &iq) && iq.it_value.tv_sec >= 49 && iq.it_value.tv_sec <= 50 && !timer_delete(t));
	fd = timerfd_create(CLOCK_MONOTONIC, 0); is.it_value.tv_sec = 0;
	ok("timerfd", !timerfd_settime(fd, 0, &is, 0) && read(fd, &n, 8) == 8 && n == 1);
	timerfd_settime(fd, 0, &is, 0); FD_ZERO(&f); FD_SET(fd, &f); sel.tv_sec = 5;
	ok("select", select(fd + 1, &f, 0, 0, &sel) == 1 && FD_ISSET(fd, &f) && sel.tv_sec == 4);
	FD_ZERO(&f); r = (struct timespec) { 0, 1000000 };
	ok("pselect6", pselect(fd + 1, 0, &f, 0, &r, 0) == 0);
	e = epoll_create1(0);
	ok("epoll", !epoll_ctl(e, EPOLL_CTL_ADD, fd, &ee) && epoll_wait(e, &eo, 1, 1000) == 1 && eo.data.u64 == ee.data.u64 && eo.events == EPOLLIN);
	ok("futex, time is up", syscall(SYS_futex, &fd, FUTEX_WAIT, fd, &r, 0, 0) == -1 && errno == ETIMEDOUT);
	close(fd); close(e); fd = eventfd(5, EFD_NONBLOCK);
	ok("eventfd", read(fd, &n, 8) == 8 && n == 5 && read(fd, &n, 8) == -1 && errno == EAGAIN); close(fd);
}

static void process(void)
{
	struct rlimit l; struct rlimit64 l6; struct rusage u, v; struct sysinfo si; struct utsname n; int st, m, s; pid_t p; siginfo_t i = { 0 }; struct winsize w = { 24, 80, 1, 2 }, w2; struct termios t;
	sigset_t set, old; cpu_set_t c; struct sched_param sp;
	char line[256]; FILE *f;

	ok("getrlimit", !getrlimit(RLIMIT_NOFILE, &l) && !getrlimit64(RLIMIT_NOFILE, &l6) && l.rlim_cur == l6.rlim_cur);
	ok("setrlimit", (l.rlim_cur = 77, !setrlimit(RLIMIT_CORE, &(struct rlimit) { 0, l.rlim_max })) && !getrlimit(RLIMIT_CORE, &l) && l.rlim_cur == 0);
	ok("RLIM_INFINITY", !getrlimit(RLIMIT_FSIZE, &l) && l.rlim_cur == RLIM_INFINITY);
	ok("getrusage", !getrusage(RUSAGE_SELF, &u) && u.ru_maxrss > 100);
	ok("sysinfo", !sysinfo(&si) && si.procs > 0 && (uint64_t)si.totalram * si.mem_unit > 64 << 20);
	uname(&n); say("machine                      %s\n", n.machine);
	personality(PER_LINUX32); uname(&n); say("machine for PER_LINUX32      %s\n", n.machine); personality(PER_LINUX);
	if (!(p = fork())) { for (volatile int k = 0; k < 3000000; k++); _exit(7); }
	ok("waitid", !waitid(P_PID, p, &i, WEXITED | WNOWAIT) && i.si_status == 7 && i.si_pid == p && i.si_code == CLD_EXITED);
	ok("wait4", wait4(p, &st, 0, &v) == p && WEXITSTATUS(st) == 7 && v.ru_utime.tv_sec < 100);
	if (!(p = vfork())) _exit(9);
	ok("vfork, waitpid", waitpid(p, &st, 0) == p && WEXITSTATUS(st) == 9);
	ok("sched_getaffinity", !sched_getaffinity(0, sizeof(c), &c) && CPU_COUNT(&c) >= 1 && !sched_getparam(0, &sp));
	ok("getgroups, getresuid", getgroups(0, 0) >= 0 && !setresuid(-1, -1, -1));
	ok("getuid16", int80(SYS_getuid, 0, 0, 0, 0, 0, 0) == getuid());
	ok("prctl", !prctl(PR_SET_NAME, "thirty-two") && !prctl(PR_GET_NAME, line) && !strcmp(line, "thirty-two"));
	ok("openpty, TIOCGWINSZ", !openpty(&m, &s, 0, 0, &w) && !ioctl(s, TIOCGWINSZ, &w2) && !memcmp(&w, &w2, sizeof(w)));
	ok("tcgetattr, tcsetattr", !tcgetattr(s, &t) && (t.c_lflag & ECHO) && (t.c_lflag &= ~ECHO, !tcsetattr(s, 0, &t)) && !tcgetattr(s, &t) && !(t.c_lflag & ECHO));
	ok("FIONREAD", write(m, "abc\n", 4) == 4 && poll(&(struct pollfd) { s, POLLIN }, 1, 5000) == 1 && !ioctl(s, FIONREAD, &st) && st == 4);
	sigemptyset(&set); sigaddset(&set, SIGUSR1); sigaddset(&set, SIGRTMAX); sigprocmask(SIG_BLOCK, &set, &old);
	ok("sigqueue, sigtimedwait", !sigqueue(getpid(), SIGRTMAX, (union sigval) { .sival_int = 99 }) && sigtimedwait(&set, &i, &(struct timespec) { 1, 0 }) == SIGRTMAX && i.si_value.sival_int == 99 && i.si_code == SI_QUEUE);
	ok("sigpending", !raise(SIGUSR1) && !sigpending(&old) && sigismember(&old, SIGUSR1) && !sigismember(&old, SIGRTMAX));
	{ struct signalfd_siginfo q; int fd = signalfd(-1, &set, SFD_NONBLOCK); ok("signalfd", read(fd, &q, sizeof(q)) == sizeof(q) && q.ssi_signo == SIGUSR1 && q.ssi_pid == getpid()); close(fd); }
	f = fopen("/proc/self/maps", "r"); st = 1; m = 0;
	while (fgets(line, sizeof(line), f)) { unsigned long long a, b; sscanf(line, "%llx-%llx", &a, &b); if (b > 0xffffe000ULL && !strstr(line, "vsyscall")) st = 0; if (strstr(line, "[stack]") && a > 0xf0000000) m = 1; }
	fclose(f); ok("all below 4 GB", st); ok("the stack at the end", m);
	ok("getcwd", chdir(dir) == 0 && getcwd(line, 256) && strstr(line, "l32-") && chdir("/") == 0);
	ok("ioctl of nobody", ioctl(0, 0x12345678, 0) == -1);
	ok("a call that is not there", int80(9999, 0, 0, 0, 0, 0, 0) == -ENOSYS && int80(222, 0, 0, 0, 0, 0, 0) == -ENOSYS);
}

int main(void)
{
	if (!mkdtemp(dir)) return 1;
	files(); ipc(); sockets(); times_(); process(); memory();
	rmdir(dir);
	return 0;
}
