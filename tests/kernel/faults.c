/* Signals that arrive while the kernel needs pages of a program that are still on the disk: read(), write() and execve() must go on all the same.
 * faults SECONDS FILE PROGRAM: FILE is large, PROGRAM any that ends at once; neither may be in use */
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static volatile unsigned long ticks;
static void tick(int s) { ticks++; }
static void timer(int us) { struct itimerval t = { { 0, us }, { 0, us } }; setitimer(ITIMER_REAL, &t, 0); }

int main(int argc, char **argv)
{
	int zero = open("/dev/zero", O_RDONLY), f = open(argv[2], O_RDONLY), g = open(argv[3], O_RDONLY), p[2], i, s, bad = 0, lost = 0;
	unsigned long copies = 0, starts = 0, ended = 0, rounds = 0;
	time_t end = time(0) + atoi(argv[1]);
	struct sigaction sa = { .sa_handler = tick, .sa_flags = SA_RESTART };
	struct stat st;

	if (argc < 4 || zero < 0 || f < 0 || g < 0 || fstat(f, &st) || pipe(p)) return puts("FAIL: no files"), 1;
	sigaction(SIGALRM, &sa, 0);
	while (time(0) < end) {
		posix_fadvise(f, 0, 0, POSIX_FADV_DONTNEED);
		char *m = mmap(0, st.st_size, PROT_READ | PROT_WRITE, MAP_PRIVATE, f, 0), c;

		if (m == MAP_FAILED) return puts("FAIL: mmap"), 1;
		timer(100 + rounds * 37 % 900);
		for (off_t o = rounds * 4096 % 262144; o + 4096 < st.st_size && time(0) < end; o += 262144, copies += 2) {
			if (read(zero, m + o + 100, 1) != 1 && errno != EINTR && bad++ < 5) printf("FAIL: read: %m\n");
			if (write(p[1], m + o + 131072, 1) != 1) { if (errno != EINTR && bad++ < 5) printf("FAIL: write: %m\n"); }
			else read(p[0], &c, 1);
		}
		timer(0);
		munmap(m, st.st_size);
		for (i = 0; i < 40; i++, starts++) {
			posix_fadvise(g, 0, 0, POSIX_FADV_DONTNEED);
			if (!fork()) {
				close(1); close(2);
				timer(50 + (rounds * 40 + i) * 53 % 3000);
				execl(argv[3], argv[3], (char *)0);
				_exit(errno == EINTR ? 0 : 99);
			}
			wait(&s);
			/* the signal itself may end the new program: it has no handler for it any more */
			if (WIFSIGNALED(s) && WTERMSIG(s) == SIGALRM) ended++;
			else if ((WIFSIGNALED(s) || WEXITSTATUS(s) == 99) && lost++ < 5) printf("FAIL: execve: status %x\n", s);
		}
		rounds++;
	}
	printf("%lu copies, %lu starts (%lu ended by the signal), %lu signals: ", copies, starts, ended, ticks);
	if (bad || lost) printf("FAIL: %d copies and %d starts failed\n", bad, lost);
	else puts("all good");
	return bad || lost;
}
