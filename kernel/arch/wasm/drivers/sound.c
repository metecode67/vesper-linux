// SPDX-License-Identifier: GPL-2.0
/*
 * ALSA playback.  A timer hands finished periods to the host, which reports
 * how much it has queued, so that the stream follows the real audio clock.
 */
#include <linux/hrtimer.h>
#include <linux/init.h>
#include <linux/platform_device.h>
#include <sound/core.h>
#include <sound/initval.h>
#include <sound/pcm.h>
#include <asm/wasm.h>

struct wsnd {
	struct snd_pcm_substream *sub;
	struct hrtimer timer;
	unsigned int pos;	/* bytes */
	bool running;
	ktime_t period;
};
static struct wsnd wsnd;

static const struct snd_pcm_hardware wsnd_hw = {
	.info = SNDRV_PCM_INFO_MMAP | SNDRV_PCM_INFO_MMAP_VALID | SNDRV_PCM_INFO_INTERLEAVED | SNDRV_PCM_INFO_BLOCK_TRANSFER,
	.formats = SNDRV_PCM_FMTBIT_S16_LE,
	.rates = SNDRV_PCM_RATE_8000_48000 | SNDRV_PCM_RATE_CONTINUOUS,
	.rate_min = 8000, .rate_max = 48000,
	.channels_min = 1, .channels_max = 2,
	.buffer_bytes_max = 65536,
	.period_bytes_min = 256, .period_bytes_max = 8192,
	.periods_min = 2, .periods_max = 128,
};

static enum hrtimer_restart wsnd_tick(struct hrtimer *t)
{
	struct snd_pcm_substream *s = wsnd.sub;
	struct snd_pcm_runtime *rt = s->runtime;
	unsigned int n = frames_to_bytes(rt, rt->period_size), total = frames_to_bytes(rt, rt->buffer_size);
	u32 queued;
	s64 ns;

	if (!wsnd.running)
		return HRTIMER_NORESTART;
	queued = host_snd_write(A32(rt->dma_area + wsnd.pos), n);	/* ms ahead of the speaker */
	wsnd.pos = (wsnd.pos + n) % total;
	snd_pcm_period_elapsed(s);
	if (!wsnd.running)
		return HRTIMER_NORESTART;
	/* come back when all but the last 70 ms are played */
	ns = ((s64)queued - 70) * 1000000;
	ns = clamp(ns, ktime_to_ns(wsnd.period) >> 2, ktime_to_ns(wsnd.period) << 1);
	hrtimer_forward_now(t, ns_to_ktime(ns));
	return HRTIMER_RESTART;
}

static int wsnd_open(struct snd_pcm_substream *s)
{
	s->runtime->hw = wsnd_hw;
	wsnd.sub = s;
	return snd_pcm_hw_constraint_integer(s->runtime, SNDRV_PCM_HW_PARAM_PERIODS);
}
static int wsnd_close(struct snd_pcm_substream *s)
{
	wsnd.running = false;
	hrtimer_cancel(&wsnd.timer);
	host_snd_ctl(0, 0, 0);
	return 0;
}
static int wsnd_prepare(struct snd_pcm_substream *s)
{
	struct snd_pcm_runtime *rt = s->runtime;

	wsnd.pos = 0;
	wsnd.period = ns_to_ktime(div_u64(rt->period_size * 1000000000ULL, rt->rate));
	host_snd_ctl(1, rt->rate, rt->channels);
	return 0;
}
static int wsnd_trigger(struct snd_pcm_substream *s, int cmd)
{
	switch (cmd) {
	case SNDRV_PCM_TRIGGER_START:
		wsnd.running = true;
		hrtimer_start(&wsnd.timer, ns_to_ktime(1000000), HRTIMER_MODE_REL_SOFT);
		return 0;
	case SNDRV_PCM_TRIGGER_STOP:
		wsnd.running = false;
		hrtimer_try_to_cancel(&wsnd.timer);
		return 0;
	}
	return -EINVAL;
}
static int wsnd_sync_stop(struct snd_pcm_substream *s) { hrtimer_cancel(&wsnd.timer); return 0; }
static snd_pcm_uframes_t wsnd_pointer(struct snd_pcm_substream *s) { return bytes_to_frames(s->runtime, wsnd.pos); }

static const struct snd_pcm_ops wsnd_ops = {
	.open = wsnd_open, .close = wsnd_close, .prepare = wsnd_prepare, .trigger = wsnd_trigger,
	.pointer = wsnd_pointer, .sync_stop = wsnd_sync_stop,
};

static int __init wsnd_init(void)
{
	struct platform_device *pd = platform_device_register_simple("webaudio", -1, NULL, 0);
	struct snd_card *card;
	struct snd_pcm *pcm;
	int err;

	if (IS_ERR(pd))
		return PTR_ERR(pd);
	hrtimer_setup(&wsnd.timer, wsnd_tick, CLOCK_MONOTONIC, HRTIMER_MODE_REL_SOFT);
	err = snd_card_new(&pd->dev, 0, "Web", THIS_MODULE, 0, &card);
	if (err < 0)
		return err;
	strscpy(card->driver, "WebAudio", sizeof(card->driver));
	strscpy(card->shortname, "Web Audio", sizeof(card->shortname));
	strscpy(card->longname, "Web Audio output of the host page", sizeof(card->longname));
	err = snd_pcm_new(card, "Web Audio", 0, 1, 0, &pcm);
	if (err < 0)
		return err;
	strscpy(pcm->name, "Web Audio", sizeof(pcm->name));
	snd_pcm_set_ops(pcm, SNDRV_PCM_STREAM_PLAYBACK, &wsnd_ops);
	snd_pcm_set_managed_buffer_all(pcm, SNDRV_DMA_TYPE_VMALLOC, NULL, 65536, 65536);
	return snd_card_register(card);
}
late_initcall(wsnd_init);
