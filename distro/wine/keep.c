/*
 * keep.exe: keeps Wine's desktop alive.  Every program with windows needs it, and it is a program itself (explorer.exe) that
 * takes a second to start and ends as soon as nobody uses it.  This uses it, and does nothing.  It ends after ten minutes
 * in which there was no window.  It writes a line when the desktop is there: distro/wine/wine waits for that.
 */
typedef void *HANDLE;
typedef unsigned long long PTR;
#define API(type) __declspec(dllimport) type __stdcall
API(HANDLE) GetDesktopWindow(void);
API(int) EnumWindows(int (__stdcall *f)(HANDLE, PTR), PTR);
API(int) IsWindowVisible(HANDLE);
API(void) Sleep(unsigned);
API(HANDLE) GetStdHandle(unsigned);
API(int) WriteFile(HANDLE, const void *, unsigned, unsigned *, void *);
API(int) CloseHandle(HANDLE);
API(void) ExitProcess(unsigned);

static int __stdcall look(HANDLE w, PTR seen)
{
	if (!IsWindowVisible(w))
		return 1;
	*(int *)seen = 1;
	return 0;
}
void start(void)
{
	HANDLE out = GetStdHandle(-11);
	int quiet = 0;
	unsigned n;

	GetDesktopWindow();
	WriteFile(out, "up\n", 3, &n, 0);
	CloseHandle(out);
	while (quiet++ < 20) {
		int seen = 0;

		Sleep(30000);
		EnumWindows(look, (PTR)&seen);
		if (seen)
			quiet = 0;
	}
	ExitProcess(0);
}
