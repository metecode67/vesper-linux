// CPU frame workload for Vesper. Run as /init or as an ordinary Linux process.
// No graphics driver or display involved. See tests/scene.js for the runner.
#include <stdint.h>
#include <stdio.h>
#include <unistd.h>
#include <time.h>
#include <sys/reboot.h>
#include <sys/syscall.h>

enum { COUNT = 4096, STEPS = 120, W = 320, H = 180 };
struct body { float x,y,z,vx,vy,vz; uint32_t tint; };
static struct body bodies[COUNT];
static uint32_t image[H][W], depth[H][W];

static uint64_t micros(void)
{
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return ts.tv_sec * 1000000ull + ts.tv_nsec / 1000;
}

static void advance(float pan)
{
	for (unsigned i = 0; i < COUNT; i++) {
		struct body *b = &bodies[i];
		b->x += b->vx; b->y += b->vy; b->z += b->vz;
		if (b->x > 1 || b->x < -1) b->vx = -b->vx;
		if (b->y > 1 || b->y < -1) b->vy = -b->vy;
		if (b->z > 3 || b->z < 1) b->vz = -b->vz;
		float k = 96 / b->z;
		int x = W/2 + (int)((b->x + pan) * k);
		int y = H/2 + (int)(b->y * k);
		if ((unsigned)x >= W-2 || (unsigned)y >= H-2) continue;
		unsigned d = (unsigned)(k * 1024);
		for (int j = 0; j < 3; j++) for (int l = 0; l < 3; l++) {
			if (depth[y+j][x+l] >= d) continue;
			depth[y+j][x+l] = d;
			image[y+j][x+l] = b->tint;
		}
	}
}

int main(void)
{
	uint32_t sum = 0;
	unsigned times[STEPS];
	uint64_t start = micros();
	for (unsigned i = 0; i < COUNT; i++) {
		bodies[i] = (struct body){
			(int)(i%61) / 32.f - 1, (int)(i%89) / 48.f - 1, 1 + i%43 / 24.f,
			((int)(i%15)-7) / 512.f, ((int)(i%17)-8) / 512.f, ((int)(i%23)-11) / 512.f,
			i * 2654435761u
		};
	}
	for (int t = 0; t < STEPS; t++) {
		__builtin_memset(depth, 0, sizeof(depth));
		__builtin_memset(image, 0, sizeof(image));
		advance((t-60) / 256.f);
		for (unsigned i = 0; i < H; i++) for (unsigned j = 0; j < W; j++)
			sum += image[i][j];
		uint64_t now = micros();
		times[t] = now - start;
		start = now;
	}
	for (int i = 0; i < 20000; i++) syscall(SYS_getpid);
	unsigned sys = micros() - start;
	printf("scene %u %u", sum, sys);
	for (int i = 0; i < STEPS; i++) printf(" %u", times[i]);
	puts("");
	fflush(stdout);
	if (getpid() == 1) reboot(RB_POWER_OFF);
	return 0;
}
