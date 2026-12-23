#include <unistd.h>
#include <stdio.h>
#include <signal.h>
#include <poll.h>
#include <errno.h>
#include <sys/wait.h>
#include <sys/select.h>
static volatile int al; static void h(int s) { al++; }
int main(void)
{
	signal(SIGALRM, h); alarm(4); int r = poll(0, 0, 8000); printf("poll %d %d alarms %d\n", r, errno == EINTR, al); fflush(stdout);
	struct timeval t = { 1, 0 }; r = select(0, 0, 0, 0, &t); printf("select %d\n", r); fflush(stdout);
	if (!vfork()) { usleep(1500000); execl("/bin/echo", "echo", "child", (char *)0); }
	int st; wait(&st); printf("end %d\n", st); return 0;
}
