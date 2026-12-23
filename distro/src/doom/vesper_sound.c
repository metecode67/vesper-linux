/*
 * DOOM on Vesper: sound effects and music through ALSA.
 *
 * The music lumps are note lists for the FM chip of an AdLib card.  fm_*
 * is a small software version of that chip: two sine oscillators per voice,
 * one bending the phase of the other, each with an envelope in decibels.
 */
#include <alsa/asoundlib.h>
#include <math.h>
#include <pthread.h>
#include <stdint.h>
#include <string.h>
#include "deh_str.h"
#include "i_sound.h"
#include "m_misc.h"
#include "w_wad.h"
#include "z_zone.h"

#define RATE 22050
#define CHUNK 256
#define VOICES 14
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static snd_pcm_t *pcm;
static volatile int running;
static pthread_t thread;

/* ------------------------------------------------------------- effects */

static struct { const uint8_t *data; uint32_t len, pos, step; int left, right; } chan[16];
static boolean prefix;

static void set_volume(int c, int vol, int sep)
{
	chan[c].left = ((254 - sep) * vol) / 127;
	chan[c].right = (sep * vol) / 127;
}

/* --------------------------------------------------------------- FM chip */

struct op { float phase, step, env, out, prev, level, sustain, attack, decay, release; uint8_t wave, stage, hold, trem, vib; };
struct voice { struct op m, c; float fb, left, right; uint8_t on, add, chan, note; uint32_t age; int slot; float fine; const uint8_t *ins; };
static struct voice vo[VOICES];
static float sine[1024], db_gain[1024];
static uint32_t clock_;
static float lfo;

static void op_setup(struct op *o, const uint8_t *r, float hz, int note, float extra_db)
{
	static const float mult[16] = { 0.5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 12, 12, 15, 15 };
	int ksr = r[0] & 0x10 ? note / 6 : note / 24, a = r[1] >> 4, d = r[1] & 15, s = r[2] >> 4, rl = r[2] & 15;

	/* time constants of the chip: every step of 4 halves the time */
	o->step = hz * mult[r[0] & 15] / RATE;
	o->attack = a ? 1.0f / (2.826f * exp2f(-(a * 4 + ksr - 4) / 4.0f) * RATE) : 0;
	if (a == 15)
		o->attack = 1;
	o->decay = d ? 96 / (39.28f * exp2f(-(d * 4 + ksr - 4) / 4.0f) * RATE) : 0;
	o->release = rl ? 96 / (39.28f * exp2f(-(rl * 4 + ksr - 4) / 4.0f) * RATE) : 0;
	o->sustain = s == 15 ? 93 : s * 3;
	o->level = extra_db;
	if (r[4] >> 6) {				/* higher notes are quieter */
		static const float per[4] = { 0, 3, 1.5, 6 };
		float oct = (note - 48) / 12.0f;

		if (oct > 0)
			o->level += per[r[4] >> 6] * oct;
	}
	o->wave = r[3] & 3;
	o->hold = r[0] & 0x20;
	o->trem = r[0] >> 7;
	o->vib = r[0] >> 6 & 1;
	o->phase = 0;
	o->prev = o->out = 0;
	o->env = 96;
	o->stage = 0;
}
static inline float op_run(struct op *o, float mod)
{
	float p, v, db;
	int i;

	switch (o->stage) {
	case 0:
		o->env -= o->env * o->attack * 6 + o->attack;
		if (o->env <= 0.1f || o->attack >= 1) {
			o->env = 0;
			o->stage = 1;
		}
		break;
	case 1:
		o->env += o->decay;
		if (o->env >= o->sustain)
			o->stage = o->hold ? 2 : 3;
		break;
	case 2:
		break;
	default:
		o->env += o->release;
	}
	o->phase += o->vib ? o->step * (1 + lfo * 0.004f) : o->step;
	if (o->phase >= 1)
		o->phase -= (int)o->phase;
	db = o->env + o->level + (o->trem ? 0.5f + lfo * 0.5f : 0);
	if (db >= 95)
		return 0;
	p = (o->phase + mod + 8) * 1024;
	i = (int)p & 1023;
	v = sine[i];
	if (o->wave == 1)
		v = i < 512 ? v : 0;
	else if (o->wave == 2)
		v = i < 512 ? v : -v;
	else if (o->wave == 3)
		v = i & 256 ? 0 : i < 512 ? v : -v;
	return v * db_gain[(int)(db * 10)];
}
static void fm_mix(float *l, float *r, int n)
{
	int v, i;

	lfo = sinf(clock_ * 2 * (float)M_PI * 6 / RATE);
	clock_ += n;
	for (v = 0; v < VOICES; v++) {
		struct voice *x = &vo[v];

		if (!x->on)
			continue;
		for (i = 0; i < n; i++) {
			float m = op_run(&x->m, x->fb * (x->m.out + x->m.prev)), c;

			x->m.prev = x->m.out;
			x->m.out = m;
			c = op_run(&x->c, x->add ? 0 : m * 2);
			if (x->add)
				c += m;
			l[i] += c * x->left;
			r[i] += c * x->right;
		}
		if (x->c.env >= 96)
			x->on = 0;
	}
}

/* ---------------------------------------------------------------- music */

static const uint8_t *genmidi;
static struct song { const uint8_t *d; int len, start; } *song;
static struct { int pos, wait, loop, playing, paused, vol; uint8_t ins[16], cvol[16], pan[16], last[16]; int bend[16]; } mu;

static float loud(int v)	/* note and channel volume to decibels, as DOOM's driver did */
{
	return v <= 0 ? 96 : -24 * log10f(v / 127.0f);
}
static void voice_volume(struct voice *x)
{
	float db = loud(mu.cvol[x->chan]) + loud(mu.vol), p = mu.pan[x->chan] / 127.0f, g = powf(10, -db / 20) * 0.22f;

	x->left = g * (p < 0.4f ? 1 : p > 0.6f ? 0.45f : 0.8f);
	x->right = g * (p > 0.6f ? 1 : p < 0.4f ? 0.45f : 0.8f);
}
static void voice_pitch(struct voice *x, int note)
{
	static const float mult[16] = { 0.5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 12, 12, 15, 15 };
	const uint8_t *q = x->ins + 4 + x->slot * 16;
	float n = note + (int16_t)(q[14] | q[15] << 8) + (mu.bend[x->chan] - 128) / 64.0f + x->fine, hz;

	while (n > 119)
		n -= 12;
	hz = 440 * exp2f((n - 69) / 12) ;
	x->m.step = hz * mult[q[0] & 15] / RATE;
	x->c.step = hz * mult[q[7] & 15] / RATE;
}
static void note_on(int ch, int note, int vol)
{
	const uint8_t *ins = genmidi + 8 + 36 * (ch == 15 ? 128 + note - 35 : mu.ins[ch]);
	int k, i, flags = ins[0] | ins[1] << 8, play = flags & 1 ? ins[3] : ch == 15 ? 60 : note;

	if (ch == 15 && (note < 35 || note > 81))
		return;
	for (k = 0; k < (flags & 4 ? 2 : 1); k++) {
		const uint8_t *q = ins + 4 + k * 16;
		struct voice *x = NULL;
		static const float fb[8] = { 0, 1 / 64.0f, 1 / 32.0f, 1 / 16.0f, 1 / 8.0f, 1 / 4.0f, 1 / 2.0f, 1 };

		for (i = 0; i < VOICES; i++)
			if (!vo[i].on) {
				x = &vo[i];
				break;
			}
		for (i = 0; !x && i < VOICES; i++)	/* steal what fades already, then the oldest */
			if (vo[i].c.stage == 3)
				x = &vo[i];
		if (!x)
			for (x = &vo[0], i = 1; i < VOICES; i++)
				if (vo[i].age < x->age)
					x = &vo[i];
		x->ins = ins;
		x->slot = k;
		x->chan = ch;
		x->note = note;
		x->add = q[6] & 1;
		x->fb = fb[q[6] >> 1 & 7] / 2;
		x->age = ++clock_;
		x->fine = k ? (ins[2] - 128) / 64.0f : 0;
		op_setup(&x->m, q, 440, play, x->add ? loud(vol) + (q[5] & 63) * 0.75f : (q[5] & 63) * 0.75f);
		op_setup(&x->c, q + 7, 440, play, loud(vol));
		voice_pitch(x, play);
		voice_volume(x);
		x->on = 1;
	}
}
static void note_off(int ch, int note)
{
	int i;

	for (i = 0; i < VOICES; i++)
		if (vo[i].on && vo[i].chan == ch && (note < 0 || vo[i].note == note))
			vo[i].m.stage = vo[i].c.stage = 3;
}
static void music_tick(void)		/* 140 times a second */
{
	const uint8_t *d;
	int e, ch, v, i;

	if (!song || !mu.playing || mu.paused)
		return;
	if (mu.wait > 0 && --mu.wait > 0)
		return;
	d = song->d;
	while (mu.pos < song->len) {
		e = d[mu.pos++];
		ch = e & 15;
		switch (e >> 4 & 7) {
		case 0: note_off(ch, d[mu.pos++] & 127); break;
		case 1:
			v = d[mu.pos++];
			if (v & 128)
				mu.last[ch] = d[mu.pos++] & 127;
			note_on(ch, v & 127, mu.last[ch]);
			break;
		case 2:
			mu.bend[ch] = d[mu.pos++];
			for (i = 0; i < VOICES; i++)
				if (vo[i].on && vo[i].chan == ch)
					voice_pitch(&vo[i], ch == 15 ? 60 : vo[i].note);
			break;
		case 3:
			v = d[mu.pos++];
			if (v == 10 || v == 11)
				note_off(ch, -1);
			break;
		case 4:
			v = d[mu.pos++];
			i = d[mu.pos++] & 127;
			if (v == 0)
				mu.ins[ch] = i;
			else if (v == 3)
				mu.cvol[ch] = i;
			else if (v == 4)
				mu.pan[ch] = i;
			if (v == 3 || v == 4)
				for (i = 0; i < VOICES; i++)
					if (vo[i].on && vo[i].chan == ch)
						voice_volume(&vo[i]);
			break;
		case 6:
			mu.pos = song->start;
			note_off(0, -1);
			if (!mu.loop)
				mu.playing = 0;
			mu.wait = 1;
			return;
		}
		if (e & 128) {
			for (v = 0; mu.pos < song->len;) {
				i = d[mu.pos++];
				v = v * 128 + (i & 127);
				if (!(i & 128))
					break;
			}
			mu.wait = v;
			if (v)
				return;
		}
	}
	mu.playing = 0;
}

/* ---------------------------------------------------------------- mixing */

static void mix(int16_t *out)
{
	static float l[CHUNK], r[CHUNK];
	static float until;
	int i, c, n, at = 0;

	memset(l, 0, sizeof(l));
	memset(r, 0, sizeof(r));
	while (at < CHUNK) {
		if (until < 1) {
			music_tick();
			until += RATE / 140.0f;
		}
		n = (int)until < CHUNK - at ? (int)until : CHUNK - at;
		fm_mix(l + at, r + at, n);
		at += n;
		until -= n;
	}
	for (c = 0; c < 16; c++)
		if (chan[c].data) {
			for (i = 0; i < CHUNK; i++) {
				uint32_t p = chan[c].pos >> 16;
				float s;

				if (p >= chan[c].len) {
					chan[c].data = NULL;
					break;
				}
				s = (chan[c].data[p] - 128) / 128.0f / 254 * 0.6f;
				l[i] += s * chan[c].left;
				r[i] += s * chan[c].right;
				chan[c].pos += chan[c].step;
			}
		}
	for (i = 0; i < CHUNK; i++) {
		float a = l[i] * 30000, b = r[i] * 30000;

		out[i * 2] = a > 32767 ? 32767 : a < -32768 ? -32768 : a;
		out[i * 2 + 1] = b > 32767 ? 32767 : b < -32768 ? -32768 : b;
	}
}
static void *player(void *arg)
{
	static int16_t b[CHUNK * 2];

	while (running) {
		pthread_mutex_lock(&lock);
		mix(b);
		pthread_mutex_unlock(&lock);
		if (snd_pcm_writei(pcm, b, CHUNK) < 0)
			snd_pcm_prepare(pcm);
	}
	return NULL;
}
static boolean open_sound(void)
{
	int i;

	if (running)
		return true;
	if (snd_pcm_open(&pcm, "default", SND_PCM_STREAM_PLAYBACK, 0) < 0)
		return false;
	if (snd_pcm_set_params(pcm, SND_PCM_FORMAT_S16_LE, SND_PCM_ACCESS_RW_INTERLEAVED, 2, RATE, 1, 60000) < 0) {
		snd_pcm_close(pcm);
		return false;
	}
	for (i = 0; i < 1024; i++) {
		sine[i] = sinf((i + 0.5f) * 2 * (float)M_PI / 1024);
		db_gain[i] = powf(10, -i / 200.0f);
	}
	for (i = 0; i < 16; i++) {
		mu.cvol[i] = 100;
		mu.pan[i] = 64;
		mu.bend[i] = 128;
	}
	running = 1;
	pthread_create(&thread, NULL, player, NULL);
	return true;
}

/* ----------------------------------------------------- what DOOM calls */

static boolean snd_init(boolean p) { prefix = p; return open_sound(); }
static void snd_stop_all(void)
{
	if (!running)
		return;
	running = 0;
	pthread_join(thread, NULL);
	snd_pcm_close(pcm);
}
static int snd_lump(sfxinfo_t *s)
{
	char n[9];

	if (s->link)
		s = s->link;
	M_snprintf(n, sizeof(n), prefix ? "ds%s" : "%s", DEH_String(s->name));
	return W_GetNumForName(n);
}
static void snd_update(void) { }
static void snd_params(int c, int vol, int sep)
{
	if (c >= 0 && c < 16)
		set_volume(c, vol, sep);
}
static int snd_start(sfxinfo_t *s, int c, int vol, int sep)
{
	const uint8_t *d;
	uint32_t len;
	int rate;

	if (!running || c < 0 || c >= 16)
		return -1;
	d = W_CacheLumpNum(s->lumpnum, PU_STATIC);
	len = d[4] | d[5] << 8 | d[6] << 16 | d[7] << 24;
	if (d[0] != 3 || len <= 48 || len > (uint32_t)W_LumpLength(s->lumpnum) - 8)
		return -1;
	rate = d[2] | d[3] << 8;
	pthread_mutex_lock(&lock);
	chan[c].data = d + 24;
	chan[c].len = len - 32;
	chan[c].pos = 0;
	chan[c].step = ((uint64_t)rate << 16) / RATE;
	set_volume(c, vol, sep);
	pthread_mutex_unlock(&lock);
	return c;
}
static void snd_halt(int c)
{
	pthread_mutex_lock(&lock);
	if (c >= 0 && c < 16)
		chan[c].data = NULL;
	pthread_mutex_unlock(&lock);
}
static boolean snd_playing(int c) { return c >= 0 && c < 16 && chan[c].data; }
static snddevice_t devs[] = { SNDDEVICE_SB, SNDDEVICE_ADLIB, SNDDEVICE_PAS, SNDDEVICE_GUS, SNDDEVICE_WAVEBLASTER, SNDDEVICE_SOUNDCANVAS, SNDDEVICE_AWE32 };
sound_module_t DG_sound_module = { devs, 7, snd_init, snd_stop_all, snd_lump, snd_update, snd_params, snd_start, snd_halt, snd_playing, NULL };

static boolean mus_init(void)
{
	int n = W_CheckNumForName("GENMIDI");

	if (n < 0 || !open_sound())
		return false;
	genmidi = W_CacheLumpNum(n, PU_STATIC);
	return !memcmp(genmidi, "#OPL_II#", 8);
}
static void mus_done(void) { }
static void mus_volume(int v)
{
	int i;

	pthread_mutex_lock(&lock);
	mu.vol = v;
	for (i = 0; i < VOICES; i++)
		if (vo[i].on)
			voice_volume(&vo[i]);
	pthread_mutex_unlock(&lock);
}
static void mus_pause(void) { mu.paused = 1; note_off(0, -1); }
static void mus_resume(void) { mu.paused = 0; }
static void *mus_register(void *data, int len)
{
	const uint8_t *d = data;
	struct song *s;

	if (len < 16 || memcmp(d, "MUS\x1a", 4))
		return NULL;
	s = malloc(sizeof(*s));
	s->d = d;
	s->start = d[6] | d[7] << 8;
	s->len = s->start + (d[4] | d[5] << 8);
	if (s->len > len)
		s->len = len;
	return s;
}
static void mus_stop(void)
{
	int i;

	pthread_mutex_lock(&lock);
	mu.playing = 0;
	for (i = 0; i < 16; i++)
		note_off(i, -1);
	pthread_mutex_unlock(&lock);
}
static void mus_unregister(void *h)
{
	pthread_mutex_lock(&lock);
	if (song == h) {
		song = NULL;
		mu.playing = 0;
	}
	pthread_mutex_unlock(&lock);
	free(h);
}
static void mus_play(void *h, boolean loop)
{
	int i;

	if (!h || !genmidi)
		return;
	pthread_mutex_lock(&lock);
	song = h;
	mu.pos = song->start;
	mu.wait = 0;
	mu.loop = loop;
	mu.paused = 0;
	for (i = 0; i < 16; i++) {
		mu.bend[i] = 128;
		mu.cvol[i] = 100;
		mu.pan[i] = 64;
		mu.last[i] = 100;
	}
	mu.playing = 1;
	pthread_mutex_unlock(&lock);
}
static boolean mus_playing(void) { return mu.playing; }
music_module_t DG_music_module = { devs, 7, mus_init, mus_done, mus_volume, mus_pause, mus_resume, mus_register, mus_unregister, mus_play, mus_stop, mus_playing, NULL };
int use_libsamplerate = 0;
float libsamplerate_scale = 0.65f;
