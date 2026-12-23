// Programs with threads end while others look at them in /proc: exits SECONDS.  It once made the machine hang, because a
// loop that only calls cond_resched() waited for a task which never got its turn (see asm/preempt.h).
#define _GNU_SOURCE
#include <dirent.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static void *thread(void *a) { usleep(rand() % 3000); return a; }
static void look(int pid)
{
	static const char *const what[] = { "stat", "comm", "maps", "status", "fd" };
	char dir[64], path[400], buf[100];
	struct dirent *e;
	DIR *d;

	snprintf(dir, sizeof(dir), "/proc/%d/task", pid);
	d = opendir(dir);
	while (d && (e = readdir(d)))
		for (int k = 0; k < 5; k++) {
			int f;

			snprintf(path, sizeof(path), "%s/%s/%s", dir, e->d_name, what[k]);
			f = open(path, O_RDONLY);
			if (f >= 0) {
				(void)!read(f, buf, sizeof(buf));
				close(f);
			}
		}
	if (d)
		closedir(d);
}
static void program(void)
{
	pthread_t t;

	srand(getpid());
	for (int i = 0; i < 6; i++)
		pthread_create(&t, 0, thread, 0);
	usleep(rand() % 4000);
	if (rand() & 1)
		execl("/bin/true", "true", NULL);
	_exit(0);
}
int main(int argc, char **argv)
{
	time_t end = time(0) + (argc > 1 ? atoi(argv[1]) : 20);
	long all = 0, n;
	int p[2];

	(void)!pipe(p);
	for (int k = 0; k < 6; k++)
		if (!fork()) {
			while (time(0) < end) {
				DIR *d = opendir("/proc");
				struct dirent *e;

				while ((e = readdir(d)))
					if (atoi(e->d_name) > 60)
						look(atoi(e->d_name));
				closedir(d);
			}
			_exit(0);
		}
	for (int k = 0; k < 6; k++)
		if (!fork()) {
			for (n = 0; time(0) < end; n++) {
				int q = fork();

				if (!q)
					program();
				waitpid(q, 0, 0);
			}
			(void)!write(p[1], &n, sizeof(n));
			_exit(0);
		}
	for (int k = 0; k < 6; k++) {
		(void)!read(p[0], &n, sizeof(n));
		all += n;
	}
	while (wait(0) > 0)
		;
	printf("all good, %ld programs\n", all);
	return 0;
}
