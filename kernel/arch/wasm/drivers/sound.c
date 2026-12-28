// SPDX-License-Identifier: GPL-2.0
/*
 * The sound card: 32 streams for playing, which the page mixes.  It has no microphone.
 *
 * What a program writes goes to the host at once (ack), not when its turn comes: so it is heard even while this machine is busy with
 * something else.  The host also has the clock of each stream, which follows the loudspeakers; a timer here looks at it once per period.
 * A program that is late does not lose the stream (XRUN): the position stops short of what it has written, and catches up afterwards.
 */
#include <linux/hrtimer.h>
#include <linux/init.h>
#include <linux/interrupt.h>
#include <linux/math64.h>
#include <linux/platform_device.h>
#include <sound/control.h>
#include <sound/core.h>
#include <sound/initval.h>
#include <sound/pcm.h>
#include <asm/wasm.h>

#define STREAMS 32

struct wsnd {
	struct snd_pcm_substream *sub;
	struct hrtimer timer;
	u32 id;			/* for the host */
	bool running;
	u64 at;			/* frames since the start: what hw_ptr shows */
	u64 sent;		/* handed to the host up to here */
	u64 next;		/* where the next period ends */
	u32 vol[2];		/* 65536: as it is */
};
static struct wsnd wsnd[STREAMS];
static struct snd_card *card;

static const struct snd_pcm_hardware wsnd_hw = {
	.info = SNDRV_PCM_INFO_MMAP | SNDRV_PCM_INFO_MMAP_VALID | SNDRV_PCM_INFO_INTERLEAVED | SNDRV_PCM_INFO_BLOCK_TRANSFER | SNDRV_PCM_INFO_PAUSE |
		SNDRV_PCM_INFO_SYNC_APPLPTR | SNDRV_PCM_INFO_NO_REWINDS,	/* what is written is on its way already */
	.formats = SNDRV_PCM_FMTBIT_U8 | SNDRV_PCM_FMTBIT_S16_LE | SNDRV_PCM_FMTBIT_S24_LE | SNDRV_PCM_FMTBIT_S24_3LE | SNDRV_PCM_FMTBIT_S32_LE | SNDRV_PCM_FMTBIT_FLOAT_LE,
	.rates = SNDRV_PCM_RATE_8000_192000 | SNDRV_PCM_RATE_CONTINUOUS,
	.rate_min = 4000, .rate_max = 192000,
	.channels_min = 1, .channels_max = 8,
	.buffer_bytes_max = 262144,
	.period_bytes_min = 64, .period_bytes_max = 131072,
	.periods_min = 2, .periods_max = 1024,
};

/* frames that the program has written since the start */
static u64 wsnd_written(struct wsnd *w)
{
	struct snd_pcm_runtime *rt = w->sub->runtime;
	snd_pcm_sframes_t n = rt->control->appl_ptr - rt->status->hw_ptr;

	if (n < -(snd_pcm_sframes_t)(rt->boundary / 2))
		n += rt->boundary;
	else if (n > (snd_pcm_sframes_t)(rt->boundary / 2))
		n -= rt->boundary;
	return n < 0 && w->at < -n ? 0 : w->at + n;
}
static u64 wsnd_now(struct wsnd *w)
{
	struct snd_pcm_runtime *rt = w->sub->runtime;
	u64 most = ~0ull >> 12, d;

	if (rt->stop_threshold < rt->boundary) {	/* else it wants to go on whatever happens */
		most = wsnd_written(w);
		if (most && rt->state != SNDRV_PCM_STATE_DRAINING)
			most--;
	}
	d = (u64)host_snd_pos(w->id, (double)most);
	return max(d, w->at);
}
static u32 wsnd_ring(struct snd_pcm_runtime *rt, u64 at)
{
	u32 r;

	div_u64_rem(at, rt->buffer_size, &r);
	return r;
}

/* ---------------------------------------------------------------- timer */

static enum hrtimer_restart wsnd_tick(struct hrtimer *t)
{
	struct wsnd *w = container_of(t, struct wsnd, timer);
	struct snd_pcm_substream *s = w->sub;
	struct snd_pcm_runtime *rt;
	unsigned long flags;
	u64 d, end;
	s64 ns;

	if (!w->running)
		return HRTIMER_NORESTART;
	rt = s->runtime;
	snd_pcm_stream_lock_irqsave(s, flags);
	d = wsnd_now(w);
	if (d >= w->next || (rt->state == SNDRV_PCM_STATE_DRAINING && d >= wsnd_written(w))) {
		w->next = (div_u64(d, rt->period_size) + 1) * rt->period_size;
		snd_pcm_period_elapsed_under_stream_lock(s);
	}
	snd_pcm_stream_unlock_irqrestore(s, flags);
	if (!w->running)
		return HRTIMER_NORESTART;
	end = w->next;
	if (rt->state == SNDRV_PCM_STATE_DRAINING)
		end = min(end, wsnd_written(w));
	ns = div_u64((end - min(d, end)) * NSEC_PER_SEC, rt->rate) + 20000;
	hrtimer_forward_now(t, ns_to_ktime(max_t(s64, ns, 500000)));
	return HRTIMER_RESTART;
}

/* -------------------------------------------------------- what ALSA calls */

static int wsnd_open(struct snd_pcm_substream *s)
{
	struct snd_pcm_runtime *rt = s->runtime;
	struct wsnd *w = &wsnd[s->number];
	int r;

	rt->hw = wsnd_hw;
	w->sub = s;
	w->running = false;
	rt->private_data = w;
	w->vol[0] = w->vol[1] = 65536;
	host_snd_vol(w->id, 65536, 65536);
	r = snd_pcm_hw_constraint_integer(rt, SNDRV_PCM_HW_PARAM_PERIODS);
	if (r >= 0)
		r = snd_pcm_hw_constraint_minmax(rt, SNDRV_PCM_HW_PARAM_PERIOD_TIME, 1300, UINT_MAX);
	if (r >= 0)		/* who asks for no size gets the largest one, and nobody wants to wait longer than this */
		r = snd_pcm_hw_constraint_minmax(rt, SNDRV_PCM_HW_PARAM_BUFFER_TIME, 5000, 2000000);
	return r < 0 ? r : 0;
}
static int wsnd_close(struct snd_pcm_substream *s)
{
	struct wsnd *w = s->runtime->private_data;

	w->running = false;
	hrtimer_cancel(&w->timer);
	host_snd_stop(w->id, 1);
	return 0;
}
static int wsnd_prepare(struct snd_pcm_substream *s)
{
	struct snd_pcm_runtime *rt = s->runtime;
	struct wsnd *w = rt->private_data;

	w->at = w->sent = 0;
	w->next = rt->period_size;
	host_snd_open(w->id, rt->rate, rt->channels, (__force u32)rt->format, rt->buffer_size);
	return 0;
}
static int wsnd_trigger(struct snd_pcm_substream *s, int cmd)
{
	struct wsnd *w = s->runtime->private_data;

	switch (cmd) {
	case SNDRV_PCM_TRIGGER_START:
	case SNDRV_PCM_TRIGGER_PAUSE_RELEASE:
		w->running = true;
		host_snd_run(w->id, 1);
		hrtimer_start(&w->timer, ns_to_ktime(1000000), HRTIMER_MODE_REL_SOFT);
		return 0;
	case SNDRV_PCM_TRIGGER_PAUSE_PUSH:
		w->running = false;
		host_snd_run(w->id, 0);
		hrtimer_try_to_cancel(&w->timer);
		return 0;
	case SNDRV_PCM_TRIGGER_STOP:
		w->running = false;
		/* at the end the host still has a little to play; stopped before that, it falls silent */
		host_snd_stop(w->id, wsnd_written(w) > w->at + 1);
		hrtimer_try_to_cancel(&w->timer);
		return 0;
	}
	return -EINVAL;
}
static int wsnd_sync_stop(struct snd_pcm_substream *s)
{
	struct wsnd *w = s->runtime->private_data;

	hrtimer_cancel(&w->timer);
	return 0;
}
static snd_pcm_uframes_t wsnd_pointer(struct snd_pcm_substream *s)
{
	struct snd_pcm_runtime *rt = s->runtime;
	struct wsnd *w = rt->private_data;

	w->at = wsnd_now(w);
	rt->delay = host_snd_delay(w->id);
	return wsnd_ring(rt, w->at);
}
static int wsnd_ack(struct snd_pcm_substream *s)
{
	struct snd_pcm_runtime *rt = s->runtime;
	struct wsnd *w = rt->private_data;
	u64 end, from;
	u32 off, n;

	end = wsnd_written(w);
	from = max(w->sent, w->at);
	if (end > from + rt->buffer_size)
		from = end - rt->buffer_size;
	for (; from < end; from += n) {
		off = wsnd_ring(rt, rt->control->appl_ptr + rt->buffer_size - (end - from));
		n = min_t(u64, end - from, rt->buffer_size - off);
		host_snd_write(w->id, (double)from, A32(rt->dma_area + frames_to_bytes(rt, off)), n);
	}
	w->sent = max(w->sent, end);
	return 0;
}

static const struct snd_pcm_ops wsnd_ops = {
	.open = wsnd_open, .close = wsnd_close, .prepare = wsnd_prepare, .trigger = wsnd_trigger,
	.pointer = wsnd_pointer, .ack = wsnd_ack, .sync_stop = wsnd_sync_stop,
};

/* --------------------------------------------------------------- volume */

/* "Master" is the volume in the panel of the page, from 0 to 100 */
static struct snd_kcontrol *master[2];

static int master_info(struct snd_kcontrol *k, struct snd_ctl_elem_info *i)
{
	i->type = k->private_value ? SNDRV_CTL_ELEM_TYPE_BOOLEAN : SNDRV_CTL_ELEM_TYPE_INTEGER;
	i->count = 1;
	i->value.integer.max = k->private_value ? 1 : 100;
	return 0;
}
static int master_get(struct snd_kcontrol *k, struct snd_ctl_elem_value *v)
{
	u32 now = host_snd_master(~0u);		/* bit 8: not mute */

	v->value.integer.value[0] = k->private_value ? now >> 8 & 1 : now & 255;
	return 0;
}
static int master_put(struct snd_kcontrol *k, struct snd_ctl_elem_value *v)
{
	u32 now = host_snd_master(~0u), new = v->value.integer.value[0];

	new = k->private_value ? (now & 255) | (new ? 256 : 0) : (now & 256) | min(new, 100u);
	if (new == now)
		return 0;
	host_snd_master(new);
	return 1;
}
static irqreturn_t master_irq(int irq, void *d)
{
	int i;

	for (i = 0; i < 2; i++)
		snd_ctl_notify(card, SNDRV_CTL_EVENT_MASK_VALUE, &master[i]->id);
	return IRQ_HANDLED;
}
static const struct snd_kcontrol_new master_new[] = {
	{ .iface = SNDRV_CTL_ELEM_IFACE_MIXER, .name = "Master Playback Volume", .info = master_info, .get = master_get, .put = master_put, .private_value = 0 },
	{ .iface = SNDRV_CTL_ELEM_IFACE_MIXER, .name = "Master Playback Switch", .info = master_info, .get = master_get, .put = master_put, .private_value = 1 },
};

/* a volume for each stream, which does not have to wait for what is written already; back to normal when the device is opened */
static int stream_info(struct snd_kcontrol *k, struct snd_ctl_elem_info *i)
{
	i->type = SNDRV_CTL_ELEM_TYPE_INTEGER;
	i->count = 2;
	i->value.integer.max = 262144;
	return 0;
}
static int stream_get(struct snd_kcontrol *k, struct snd_ctl_elem_value *v)
{
	v->value.integer.value[0] = wsnd[k->private_value].vol[0];
	v->value.integer.value[1] = wsnd[k->private_value].vol[1];
	return 0;
}
static int stream_put(struct snd_kcontrol *k, struct snd_ctl_elem_value *v)
{
	struct wsnd *w = &wsnd[k->private_value];
	u32 l = clamp(v->value.integer.value[0], 0, 262144), r = clamp(v->value.integer.value[1], 0, 262144);

	if (l == w->vol[0] && r == w->vol[1])
		return 0;
	w->vol[0] = l;
	w->vol[1] = r;
	host_snd_vol(w->id, l, r);
	return 1;
}

static int __init wsnd_init(void)
{
	struct platform_device *pd = platform_device_register_simple("webaudio", -1, NULL, 0);
	struct snd_pcm *pcm;
	int err, i;

	if (IS_ERR(pd))
		return PTR_ERR(pd);
	for (i = 0; i < STREAMS; i++) {
		wsnd[i].id = i;
		hrtimer_setup(&wsnd[i].timer, wsnd_tick, CLOCK_MONOTONIC, HRTIMER_MODE_REL_SOFT);
	}
	err = snd_card_new(&pd->dev, 0, "Web", THIS_MODULE, 0, &card);
	if (err < 0)
		return err;
	strscpy(card->driver, "WebAudio", sizeof(card->driver));
	strscpy(card->shortname, "Web Audio", sizeof(card->shortname));
	strscpy(card->longname, "Web Audio output of the host page", sizeof(card->longname));
	strscpy(card->mixername, "Volume of the page", sizeof(card->mixername));
	err = snd_pcm_new(card, "Web Audio", 0, STREAMS, 0, &pcm);
	if (err < 0)
		return err;
	strscpy(pcm->name, "Web Audio", sizeof(pcm->name));
	snd_pcm_set_ops(pcm, SNDRV_PCM_STREAM_PLAYBACK, &wsnd_ops);
	snd_pcm_set_managed_buffer_all(pcm, SNDRV_DMA_TYPE_VMALLOC, NULL, 0, 262144);
	snd_pcm_add_chmap_ctls(pcm, SNDRV_PCM_STREAM_PLAYBACK, snd_pcm_std_chmaps, 8, 0, NULL);
	for (i = 0; i < 2; i++) {
		master[i] = snd_ctl_new1(&master_new[i], NULL);
		err = snd_ctl_add(card, master[i]);
		if (err < 0)
			return err;
	}
	for (i = 0; i < STREAMS; i++) {
		struct snd_kcontrol_new k = {
			.iface = SNDRV_CTL_ELEM_IFACE_PCM, .name = "PCM Playback Volume", .subdevice = i, .private_value = i,
			.info = stream_info, .get = stream_get, .put = stream_put,
		};

		err = snd_ctl_add(card, snd_ctl_new1(&k, NULL));
		if (err < 0)
			return err;
	}
	err = request_irq(WIRQ_SOUND, master_irq, 0, "sound", card);
	return err ?: snd_card_register(card);
}
late_initcall(wsnd_init);
