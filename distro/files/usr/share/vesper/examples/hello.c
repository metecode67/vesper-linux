#include <stdio.h>
#include <sys/utsname.h>
/* tcc hello.c -o hello && ./hello */
int main(void)
{
	struct utsname u;

	uname(&u);
	printf("Hello from %s %s on %s!\n", u.sysname, u.release, u.machine);
	return 0;
}
