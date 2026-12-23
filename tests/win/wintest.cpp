// Exercises what Windows programs lean on; the output has to be the same everywhere.
// Built for 32 and 64 bits and run under Wine on a real processor and in Vesper: tests/win/run.sh
#define _WIN32_WINNT 0x0600
#include <winsock2.h>
#include <windows.h>
#include <tlhelp32.h>
#include <math.h>
#include <setjmp.h>
#include <stdio.h>
#include <stdexcept>
#include <string>
#include <vector>
#include <algorithm>

static void ok(const char *what, bool good) { printf("%-34s %s\n", what, good ? "ok" : "FAILED"); fflush(stdout); }

static DWORD seen; static ULONG_PTR where_;
static LONG CALLBACK veh(EXCEPTION_POINTERS *e)
{
	DWORD c = e->ExceptionRecord->ExceptionCode;

	if (c != EXCEPTION_ACCESS_VIOLATION && c != EXCEPTION_INT_DIVIDE_BY_ZERO && c != EXCEPTION_ILLEGAL_INSTRUCTION && c != EXCEPTION_BREAKPOINT && c != EXCEPTION_PRIV_INSTRUCTION)
		return EXCEPTION_CONTINUE_SEARCH;
	seen = c;
	where_ = e->ExceptionRecord->NumberParameters > 1 ? e->ExceptionRecord->ExceptionInformation[1] : 0;
#ifdef _WIN64
	e->ContextRecord->Rip = e->ContextRecord->Rbx;
#else
	e->ContextRecord->Eip = e->ContextRecord->Ebx;
#endif
	return EXCEPTION_CONTINUE_EXECUTION;
}
#ifdef _WIN64
#define TRY(code) do { seen = 0; asm volatile("lea 1f(%%rip), %%rbx\n" code "\n1:" ::: "rax", "rbx", "rcx", "rdx", "memory", "cc"); } while (0)
#else
#define TRY(code) do { seen = 0; asm volatile("movl $1f, %%ebx\n" code "\n1:" ::: "eax", "ebx", "ecx", "edx", "memory", "cc"); } while (0)
#endif

static CRITICAL_SECTION cs; static HANDLE ev; static volatile LONG hits; static int total;
static __thread int tls;
static DWORD WINAPI worker(void *p)
{
	int k;

	tls = (int)(INT_PTR)p;
	WaitForSingleObject(ev, INFINITE);
	for (k = 0; k < 2000; k++) {
		EnterCriticalSection(&cs); total += tls; LeaveCriticalSection(&cs);
		InterlockedIncrement(&hits);
	}
	return tls;
}
static double pi(int n) { double s = 0; for (int k = 0; k < n; k++) s += (k & 1 ? -4.0 : 4.0) / (2 * k + 1); return s; }
static int depth(int n) { volatile char pad[200]; pad[0] = n; return n ? depth(n - 1) + pad[0] - (char)n + 1 : 0; }
struct Loud { std::string *s; ~Loud() { *s += "d"; } };
static void thrower(int n, std::string *s) { Loud l = { s }; if (!n) throw std::runtime_error("deep"); thrower(n - 1, s); }
static LRESULT CALLBACK wp(HWND w, UINT m, WPARAM a, LPARAM b)
{
	if (m == WM_USER + 5) { PostQuitMessage((int)a * 2); return 77; }
	return DefWindowProcA(w, m, a, b);
}

int main(int argc, char **argv)
{
	char buf[600]; DWORD n;

	if (argc > 1 && !strcmp(argv[1], "child")) { printf("child says %s\n", argv[2]); return 42; }
	BOOL wow = 0; IsWow64Process(GetCurrentProcess(), &wow);
	printf("%d-bit program%s\n", (int)sizeof(void *) * 8, wow ? " on 64-bit Windows" : "");
	OSVERSIONINFOA vi = { sizeof vi }; GetVersionExA(&vi); SYSTEM_INFO si; GetSystemInfo(&si);
	ok("page size, allocation granularity", si.dwPageSize == 4096 && si.dwAllocationGranularity == 65536);

	AddVectoredExceptionHandler(1, veh);
	TRY("xor %%eax, %%eax; movl $5, 0x123(%%eax)"); ok("exception: write to nowhere", seen == EXCEPTION_ACCESS_VIOLATION && where_ == 0x123);
	TRY("xor %%ecx, %%ecx; mov $7, %%eax; xor %%edx, %%edx; div %%ecx"); ok("exception: division by zero", seen == EXCEPTION_INT_DIVIDE_BY_ZERO);
	TRY("ud2"); ok("exception: illegal instruction", seen == EXCEPTION_ILLEGAL_INSTRUCTION);
	TRY("int3"); ok("exception: breakpoint", seen == EXCEPTION_BREAKPOINT);
	TRY("hlt"); ok("exception: privileged instruction", seen == EXCEPTION_PRIV_INSTRUCTION);

	{ std::string s; bool c = false; try { thrower(20, &s); } catch (std::exception &e) { c = !strcmp(e.what(), "deep"); } ok("C++ exception through 21 frames", c && s.size() == 21); }
	{ int c = 0; for (int k = 0; k < 500; k++) try { if (k % 3) throw k; } catch (int v) { c += v; } ok("C++ exceptions, many", c == 83167); }

	InitializeCriticalSection(&cs); ev = CreateEventA(0, TRUE, FALSE, 0); HANDLE t[6]; DWORD sum = 0;
	for (int k = 0; k < 6; k++) t[k] = CreateThread(0, 0, worker, (void *)(INT_PTR)(k + 1), 0, 0);
	SetEvent(ev); WaitForMultipleObjects(6, t, TRUE, INFINITE); for (int k = 0; k < 6; k++) { GetExitCodeThread(t[k], &n); sum += n; }
	ok("threads, locks, thread variables", hits == 12000 && total == 42000 && sum == 21 && tls == 0);
	DWORD t0 = GetTickCount(); Sleep(120); DWORD dt = GetTickCount() - t0; ok("sleep", dt >= 80 && dt < 2000);	/* the counter moves in steps of 16 ms, or two of them */
	{ HANDLE w = CreateWaitableTimerA(0, FALSE, 0); LARGE_INTEGER d; d.QuadPart = -500000; SetWaitableTimer(w, &d, 0, 0, 0, 0); ok("waitable timer", WaitForSingleObject(w, 3000) == WAIT_OBJECT_0); }
	ok("deep recursion", depth(2000) == 2000);

	GetTempPathA(300, buf); strcat(buf, "vesper-test.dat"); HANDLE f = CreateFileA(buf, GENERIC_READ | GENERIC_WRITE, 0, 0, CREATE_ALWAYS, 0, 0);
	{ std::vector<char> v(300000), w(300000); for (size_t k = 0; k < v.size(); k++) v[k] = (char)(k * 7); WriteFile(f, &v[0], 300000, &n, 0); SetFilePointer(f, 0, 0, FILE_BEGIN); DWORD m; ReadFile(f, &w[0], 300000, &m, 0); ok("files", n == 300000 && m == n && v == w);
	  HANDLE h = CreateFileMappingA(f, 0, PAGE_READWRITE, 0, 0, 0); char *p = (char *)MapViewOfFile(h, FILE_MAP_ALL_ACCESS, 0, 0, 0); ok("mapped files", p && !memcmp(p, &v[0], 300000)); if (p) p[5] = 99; UnmapViewOfFile(p); CloseHandle(h); SetFilePointer(f, 5, 0, FILE_BEGIN); char c = 0; ReadFile(f, &c, 1, &n, 0); ok("writing through the mapping", c == 99); }
	CloseHandle(f); ok("delete a file", DeleteFileA(buf) && GetFileAttributesA(buf) == INVALID_FILE_ATTRIBUTES);
	{ HKEY k; RegCreateKeyA(HKEY_CURRENT_USER, "Software\\VesperTest", &k); DWORD v = 0x12345678, g = 0, z = 4; RegSetValueExA(k, "v", 0, REG_DWORD, (BYTE *)&v, 4); RegQueryValueExA(k, "v", 0, 0, (BYTE *)&g, &z); RegCloseKey(k); ok("registry", g == v && !RegDeleteKeyA(HKEY_CURRENT_USER, "Software\\VesperTest")); }

	{ SECURITY_ATTRIBUTES sa = { sizeof sa, 0, TRUE }; HANDLE r, w; CreatePipe(&r, &w, &sa, 0); SetHandleInformation(r, HANDLE_FLAG_INHERIT, 0); STARTUPINFOA s = { sizeof s }; s.dwFlags = STARTF_USESTDHANDLES; s.hStdOutput = s.hStdError = w; PROCESS_INFORMATION pi;
	  char cmd[700], me[400]; GetModuleFileNameA(0, me, 400); sprintf(cmd, "\"%s\" child hello", me); BOOL b = CreateProcessA(0, cmd, 0, 0, TRUE, 0, 0, 0, &s, &pi); CloseHandle(w); std::string got; while (ReadFile(r, buf, 100, &n, 0) && n) got.append(buf, n); WaitForSingleObject(pi.hProcess, INFINITE); GetExitCodeProcess(pi.hProcess, &n); ok("child process and pipe", b && n == 42 && got.find("child says hello") == 0); }

	{ WSADATA d; WSAStartup(0x202, &d); SOCKET l = socket(AF_INET, SOCK_STREAM, 0), c = socket(AF_INET, SOCK_STREAM, 0); sockaddr_in a = {}; a.sin_family = AF_INET; a.sin_addr.s_addr = htonl(INADDR_LOOPBACK); int z = sizeof a; bind(l, (sockaddr *)&a, z); getsockname(l, (sockaddr *)&a, &z); listen(l, 1);
	  int e = connect(c, (sockaddr *)&a, z); SOCKET s = accept(l, 0, 0); send(c, "ping", 4, 0); int g = recv(s, buf, 100, 0); ok("sockets", !e && g == 4 && !memcmp(buf, "ping", 4)); }

	printf("pi %.15f, e %.12f, sqrt(2) %.17g, 1/3 %a\n", pi(200000), exp(1.0), sqrt(2.0), 1.0 / 3);
	{ volatile long double x = 1; for (int k = 0; k < 40; k++) x = x * 1.1L + sinl(x) / 3; printf("x87 %.12Lg\n", (long double)x); }
	{ volatile float a = 16777216.0f, b = 1.0f; double c = (double)(a + b); long long q = (long long)(1e18 / 7), r = q / 1000003, m = q % 1000003; printf("float %.1f, 64-bit integers %I64d %I64d %I64d\n", c, q, r, m); }
	{ std::vector<unsigned> v; unsigned x = 12345; for (int k = 0; k < 100000; k++) v.push_back(x = x * 1103515245 + 12345); std::sort(v.begin(), v.end()); unsigned h = 0; for (size_t k = 0; k < v.size(); k++) h = h * 31 + v[k]; printf("sorted %08x\n", h); }

	WNDCLASSA wc = {}; wc.lpfnWndProc = wp; wc.hInstance = GetModuleHandleA(0); wc.lpszClassName = "vt"; RegisterClassA(&wc); HWND w = CreateWindowA("vt", "Test", 0, 0, 0, 100, 100, HWND_MESSAGE, 0, wc.hInstance, 0); MSG m;
	LRESULT sr = SendMessageA(w, WM_USER + 5, 21, 0); while (GetMessageA(&m, 0, 0, 0) > 0) DispatchMessageA(&m); ok("window messages", w && sr == 77 && m.wParam == 42);
	{ BITMAPINFO bi = {}; bi.bmiHeader.biSize = sizeof bi.bmiHeader; bi.bmiHeader.biWidth = 200; bi.bmiHeader.biHeight = -60; bi.bmiHeader.biPlanes = 1; bi.bmiHeader.biBitCount = 32; unsigned *px; HDC dc = CreateCompatibleDC(0); HBITMAP bm = CreateDIBSection(dc, &bi, 0, (void **)&px, 0, 0); SelectObject(dc, bm);
	  RECT rc = { 0, 0, 200, 60 }; FillRect(dc, &rc, (HBRUSH)GetStockObject(WHITE_BRUSH)); SelectObject(dc, CreateSolidBrush(RGB(200, 30, 40))); Ellipse(dc, 10, 5, 90, 55); MoveToEx(dc, 0, 0, 0); LineTo(dc, 199, 59); GdiFlush(); unsigned h = 0; for (int k = 0; k < 12000; k++) h = h * 31 + (px[k] & 0xffffff); printf("picture %08x\n", h);
	  HFONT fo = CreateFontA(-16, 0, 0, 0, 400, 0, 0, 0, 0, 0, 0, ANTIALIASED_QUALITY, 0, "Tahoma"); SelectObject(dc, fo); TextOutA(dc, 20, 20, "Vesper", 6); GdiFlush(); h = 0; for (int k = 0; k < 12000; k++) h = h * 31 + (px[k] & 0xffffff); printf("text %08x\n", h); }
	{ HMODULE h = LoadLibraryA("shell32.dll"); ok("load a library", h && GetProcAddress(h, "ShellExecuteA")); FreeLibrary(h); }
	puts("done"); return 0;
}
