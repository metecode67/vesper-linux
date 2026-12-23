#include <stdio.h>
/* tcc -run mandel.c */
int main(void)
{
	static const int col[] = { 17, 18, 54, 90, 126, 162, 168, 174, 209, 215, 221, 228 };

	for (int y = 0; y < 22; y++) {
		for (int x = 0; x < 72; x++) {
			int n[2];
			for (int k = 0; k < 2; k++) {	/* two dots in every character */
				double cr = x / 72.0 * 3.1 - 2.2, ci = (y * 2 + k) / 44.0 * 2.4 - 1.2, r = 0, i = 0, t;
				for (n[k] = 0; n[k] < 200 && r * r + i * i < 4; n[k]++)
					t = r * r - i * i + cr, i = 2 * r * i + ci, r = t;
				n[k] = n[k] == 200 ? 16 : col[n[k] % 12];
			}
			printf("\033[38;5;%d;48;5;%dm▀", n[0], n[1]);
		}
		printf("\033[0m\n");
	}
	return 0;
}
