// A 32-bit program that takes glibc, libm and libstdc++ from the system.  It is in tests/linux32.js as base64, made with
//   g++ -m32 -Os -s -std=c++20 -pthread -fno-pie -no-pie -Wl,-z,noseparate-code,-z,norelro,--build-id=none libs.cpp -o libs; gzip -9n < libs | base64 -w 160
#include <cmath>
#include <cstdio>
#include <ctime>
#include <dlfcn.h>
#include <locale.h>
#include <map>
#include <netdb.h>
#include <stdexcept>
#include <string>
#include <thread>
#include <unistd.h>

int main()
{
	std::map<std::string, int> m; thread_local int mine = 1; int other = 0; long long sum = 0;
	std::thread t([&] { mine += 5; other = mine; for (int i = 0; i < 1000000; i++) sum += i; }); t.join();
	try { throw std::runtime_error("thrown"); } catch (std::exception &e) { m[e.what()] = 1; }
	m["pointer"] = sizeof(void *); time_t z = 86400 * 365; char y[16]; setenv("TZ", "UTC", 1); strftime(y, 16, "%Y-%m-%d", localtime(&z));
	servent *s = getservbyname("https", "tcp"); hostent *h = gethostbyname("localhost");
	double (*f)(double) = (double (*)(double))dlsym(dlopen("libm.so.6", RTLD_NOW), "cbrt");
	for (auto &[k, v] : m) printf("%s=%d ", k.c_str(), v);
	printf("other=%d mine=%d sum=%lld sin=%.6f cbrt=%g date=%s https=%d localhost=%s\n", other, mine, sum, std::sin(1.0), f(27), y, s ? ntohs(s->s_port) : -1, h ? h->h_name : "?");
	fflush(stdout); return execlp("sh", "sh", "-c", "[ -x /lib/ld-linux.so.2 ] && echo and a shell of 64 bits", (char *)0);
}
