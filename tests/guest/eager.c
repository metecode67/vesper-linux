/* gcc eager.c -lpulse -lm: a tone of S seconds (440 Hz, 48 kHz) that is played as SDL 3 plays: it adds up what it is asked for, and libpulse names what is
 * still open again with each request, so that two requests at once make it send more than was asked.  It is late now and then for that.
 * Ends with 1 if the server does not ask for more in two seconds. */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#include <unistd.h>
#include <pulse/pulseaudio.h>

static pa_threaded_mainloop *loop;
static size_t wanted, asked, sent, most;
static void woken(pa_context *c, void *x) { pa_threaded_mainloop_signal(loop, 0); }
static void changed(pa_stream *s, void *x) { pa_threaded_mainloop_signal(loop, 0); }
static void ask(pa_stream *s, size_t n, void *x) { wanted += n; asked++; pa_threaded_mainloop_signal(loop, 0); }
static void late(pa_mainloop_api *a, pa_time_event *e, const struct timeval *t, void *x)
{
	fprintf(stderr, "nobody asks for more: %zu bytes sent after %zu requests\n", sent, asked);
	_exit(1);
}
int main(int argc, char **argv)
{
	pa_sample_spec f = { PA_SAMPLE_S16LE, 48000, 2 };
	pa_buffer_attr a = { -1, 4096 * 4, -1, -1, 4096 * 4 };
	size_t all = (argc > 1 ? atof(argv[1]) : 4) * 48000 * 4, n;
	pa_time_event *e = NULL;
	pa_context *c;
	pa_stream *s;
	long at = 0;

	loop = pa_threaded_mainloop_new();
	c = pa_context_new(pa_threaded_mainloop_get_api(loop), "eager");
	pa_context_set_state_callback(c, woken, NULL);
	pa_context_connect(c, NULL, 0, NULL);
	pa_threaded_mainloop_start(loop);
	pa_threaded_mainloop_lock(loop);
	while (pa_context_get_state(c) != PA_CONTEXT_READY)
		pa_threaded_mainloop_wait(loop);
	s = pa_stream_new(c, "tone", &f, NULL);
	pa_stream_set_state_callback(s, changed, NULL);
	pa_stream_set_write_callback(s, ask, NULL);
	pa_stream_connect_playback(s, NULL, &a, PA_STREAM_ADJUST_LATENCY, NULL, NULL);
	while (pa_stream_get_state(s) != PA_STREAM_READY)
		pa_threaded_mainloop_wait(loop);
	for (int turn = 0; sent < all; turn++) {
		static short b[4096 * 2];

		e = pa_context_rttime_new(c, pa_rtclock_now() + 2000000, late, NULL);
		while (!wanted)
			pa_threaded_mainloop_wait(loop);
		pa_threaded_mainloop_get_api(loop)->time_free(e);
		n = wanted < sizeof(b) ? wanted : sizeof(b);
		most = wanted > most ? wanted : most;
		if (turn % 16 == 15) {		/* something else to do */
			pa_threaded_mainloop_unlock(loop);
			usleep(45000);
			pa_threaded_mainloop_lock(loop);
		}
		for (size_t i = 0; i < n / 4; i++, at++)
			b[i * 2] = b[i * 2 + 1] = 16000 * sin(at * 2 * M_PI * 440 / 48000);
		pa_stream_write(s, b, n, NULL, 0, PA_SEEK_RELATIVE);
		wanted -= n;
		sent += n;
	}
	pa_threaded_mainloop_unlock(loop);
	usleep(300000);
	printf("%zu bytes after %zu requests, at most %zu at once\n", sent, asked, most);
	return 0;
}
