// Threads, thread-local data, C++ exceptions, and a library loaded at run time: the usual work of 32-bit programs with their C library.
// g++ -m32 -O2 -pthread; linked statically and dynamically
#include <atomic>
#include <cmath>
#include <condition_variable>
#include <cstdio>
#include <cstring>
#include <dlfcn.h>
#include <iostream>
#include <map>
#include <mutex>
#include <queue>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#include <sys/syscall.h>
#include <unistd.h>

static thread_local int mine = 5;
static thread_local std::string name = "nobody";
static std::mutex m;
static std::condition_variable cv;
static std::queue<int> q;
static std::atomic<long long> total;
static long long sum;

static int thrower(int n) { std::string s(n, 'x'); if (n > 3) throw std::out_of_range(s); return thrower(n + 1); }

static void worker(int id)
{
	name = "worker " + std::to_string(id);
	mine += id;
	for (;;) {
		std::unique_lock<std::mutex> l(m);
		cv.wait(l, [] { return !q.empty(); });
		int v = q.front(); q.pop();
		if (v < 0) break;
		sum += v; total += (long long)v * v;
		if (v % 100 == 0) try { thrower(0); } catch (std::exception &e) { if (strcmp(e.what(), "xxxx")) sum = -1; }
	}
	if (mine != 5 + id || name != "worker " + std::to_string(id)) printf("WRONG: thread %d sees another's data\n", id);
}

int main(int argc, char **argv)
{
	std::vector<std::thread> t;
	std::map<std::string, int> words;
	int left = 0;

	for (int i = 0; i < 8; i++) t.emplace_back(worker, i);
	for (int i = 0; i < 20000; i++) { std::lock_guard<std::mutex> l(m); q.push(i); cv.notify_one(); if (i % 1000 == 0) std::this_thread::yield(); }
	{ std::lock_guard<std::mutex> l(m); for (int i = 0; i < 8; i++) q.push(-1); cv.notify_all(); }
	for (auto &x : t) x.join();
	std::cout << "sum " << sum << ", squares " << total << ", mine " << mine << ", pointer " << sizeof(void *) << ", long double " << sizeof(long double) << std::endl;
	for (int round = 0; round < 200; round++) std::thread([&] { left += mine == 5; mine = round; }).join();
	std::cout << "short threads " << left << std::endl;
	for (const char *w : { "one", "two", "one", "three", "two", "one" }) words[w]++;
	for (auto &[k, v] : words) std::cout << k << ' ' << v << '\n';
	printf("%.17g %.17g %La %g\n", std::sin(1.0), std::pow(2.0, 0.5), 1.0L / 3, std::exp(-700.0));
	printf("%lld %llu %lld\n", 1234567890123456789LL / 987654321, 0xfedcba9876543210ULL % 1000003, (long long)-1.5e18);
	if (argc > 1) {
		void *h = dlopen(argv[1], RTLD_NOW);
		if (!h) { puts(dlerror()); return 1; }
		auto f = (double (*)(double))dlsym(h, "cbrt");
		printf("a library at run time: cbrt(27) = %g\n", f(27));
		dlclose(h);
	}
	return 0;
}
