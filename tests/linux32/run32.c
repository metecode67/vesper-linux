/* From 32 bits to 64 and back: starts programs of the system, which are for 64 bits, and itself.  gcc -m32 -static -O2 */
#define _GNU_SOURCE
#include <errno.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/auxv.h>
#include <sys/ptrace.h>
#include <sys/user.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>
extern char **environ;

int main(int argc, char **argv)
{
	char line[200]; FILE *f; pid_t p; int st, calls = 0;
	struct user_regs_struct r;
	struct user_fpregs_struct fp;

	setvbuf(stdout, 0, _IONBF, 0);
	if (argc > 1 && !strcmp(argv[1], "again")) { printf("again: %d arguments, FROM=%s, %s\n", argc, getenv("FROM"), (char *)getauxval(AT_PLATFORM)); return argc; }
	if (argc > 1 && !strcmp(argv[1], "traced")) {
		ptrace(PTRACE_TRACEME, 0, 0, 0); raise(SIGSTOP);
		asm volatile("fld1; int3; fstp %%st(0)" ::: "memory");
		syscall(SYS_getppid); return 3;
	}
	f = popen("echo a pipe through a shell of 64 bits | tr a-z A-Z", "r"); fgets(line, sizeof(line), f); pclose(f); fputs(line, stdout);
	setenv("FROM", "thirty-two", 1); snprintf(line, sizeof(line), "'%s' again x y z; echo came back with $?", argv[0]); system(line);
	if (!(p = fork())) { execl(argv[0], argv[0], "again", (char *)0); _exit(99); }
	waitpid(p, &st, 0); printf("exec: %d\n", WEXITSTATUS(st));
	posix_spawn(&p, argv[0], 0, 0, (char *[]) { argv[0], "again", "spawned", 0 }, environ); waitpid(p, &st, 0); printf("posix_spawn: %d\n", WEXITSTATUS(st));
	p = fork(); if (!p) { execl("/nowhere", "nowhere", (char *)0); _exit(errno == ENOENT ? 5 : 6); }
	waitpid(p, &st, 0); printf("no such program: %d\n", WEXITSTATUS(st));

	/* a debugger of 32 bits */
	if (!(p = fork())) { execl(argv[0], argv[0], "traced", (char *)0); _exit(99); }
	waitpid(p, &st, 0); printf("stopped by %d\n", WSTOPSIG(st));
	ptrace(PTRACE_CONT, p, 0, 0); waitpid(p, &st, 0); ptrace(PTRACE_GETREGS, p, 0, &r); ptrace(PTRACE_GETFPREGS, p, 0, &fp);
	printf("int3: signal %d, code %lx, before it %lx, st(0) %x\n", WSTOPSIG(st), r.xcs, ptrace(PTRACE_PEEKTEXT, p, r.eip - 1, 0) & 0xff, (unsigned)fp.st_space[2] & 0xffff);
	ptrace(PTRACE_SYSCALL, p, 0, 0);
	while (waitpid(p, &st, 0) == p && WIFSTOPPED(st)) {
		if (++calls == 1) { printf("system call %ld\n", ptrace(PTRACE_PEEKUSER, p, 4 * 11, 0)); ptrace(PTRACE_POKEUSER, p, 4 * 11, SYS_getpid); }
		if (calls == 2) printf("another one instead: %s\n", ptrace(PTRACE_PEEKUSER, p, 4 * 6, 0) == p ? "ok" : "WRONG");
		ptrace(PTRACE_SYSCALL, p, 0, 0);
	}
	printf("ended with %d\n", WEXITSTATUS(st));
	fflush(stdout); execl("/bin/sh", "sh", "-c", "echo the last word has $0", "sh", (char *)0);
	return 1;
}
