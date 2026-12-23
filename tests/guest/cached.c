// Which of the files named on the input are in memory, at least a part of them: "KB PATH" for each.  distro/start.list is made
// with this, right after a start:  find / -xdev -type f -size +0 | cached
#define _GNU_SOURCE
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

int main(void)
{
	char path[4096];

	while (fgets(path, sizeof(path), stdin)) {
		unsigned char *v;
		size_t pages, n = 0;
		struct stat s;
		void *p;
		int h;

		path[strcspn(path, "\n")] = 0;
		h = open(path, O_RDONLY | O_NOATIME);
		if (h < 0)
			continue;
		if (!fstat(h, &s) && s.st_size && (p = mmap(NULL, s.st_size, PROT_READ, MAP_SHARED, h, 0)) != MAP_FAILED) {
			pages = (s.st_size + 4095) / 4096;
			v = malloc(pages);
			if (!mincore(p, s.st_size, v))
				for (size_t i = 0; i < pages; i++)
					n += v[i] & 1;
			if (n)
				printf("%zu %s\n", n * 4, path);
			free(v);
			munmap(p, s.st_size);
		}
		close(h);
	}
	return 0;
}
