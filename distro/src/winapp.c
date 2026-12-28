/*
 * winapp: looks at Windows programs without starting Wine, see winpe.h.  /usr/bin/wine asks it before it starts one.
 *
 *	winapp check FILE	says in plain words why FILE cannot start.  Status 1: it cannot; 2: something seems to be missing
 *	winapp about FILE	what it is, in lines
 *	winapp target LINK	the program that a shortcut (.lnk) leads to, if that is all there is to it
 *	winapp icon FILE	its icon, as a file .ico
 *	winapp menu		what installers put into the start menu: command, folder, name
 */
#define _GNU_SOURCE
#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <unistd.h>
#include "winpe.h"

static void show(struct shortcut *s, void *arg)
{
	char b[PATH_MAX * 2];

	win_command(s, b, sizeof(b));
	printf("%s\t%s\t%s%s\n", b, s->folder, s->name, s->hidden ? "\t(not shown)" : "");
}
int main(int c, char **v)
{
	static struct win_look l;
	static struct lnk k;
	char at[PATH_MAX];
	const char *w = c > 1 ? v[1] : "";
	size_t n;
	u8 *b;

	if (c == 2 && !strcmp(w, "menu")) {
		win_menu(show, NULL);
		return 0;
	}
	if (c == 3 && !strcmp(w, "icon")) {
		b = win_icon(v[2], &n);
		return !b || fwrite(b, 1, n, stdout) != n;
	}
	if (c == 3 && !strcmp(w, "target")) {
		if (!lnk_read(&k, v[2]) || k.special || *k.args || strcasecmp(win_ext(k.target), "exe") || !win_path(k.target, at, sizeof(at)))
			return 1;
		puts(at);
		return 0;
	}
	if (c == 3 && !strcmp(w, "check")) {
		win_look(&l, v[2]);
		if (l.bad)
			puts(l.why);
		return l.bad;
	}
	if (c == 3 && !strcmp(w, "about")) {
		win_look(&l, v[2]);
		printf("kind: %s\nbits: %d\nconsole: %d\nnet: %d\nname: %s\ncompany: %s\nversion: %s\npath: %s\n%s\n", l.kind, l.bits, l.console, l.net, l.name, l.company, l.version, l.path, l.why);
		return l.bad;
	}
	fputs("winapp check|about|icon|target FILE, or winapp menu: looks at Windows programs without starting them\n", stderr);
	return 64;
}
