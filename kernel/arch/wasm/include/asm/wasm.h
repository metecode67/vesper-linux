/* SPDX-License-Identifier: GPL-2.0 */
/*
 * The "hardware" this port runs on: functions imported from the embedder
 * (the JavaScript host).  Everything passed across is an i32 or f64 so that
 * no BigInts are needed on the JS side.  Linear memory is < 4 GiB, hence a
 * physical address always fits in 32 bits.
 */
#ifndef _ASM_WASM_WASM_H
#define _ASM_WASM_WASM_H

#include <linux/types.h>

struct task_struct;

#define WASM_IMPORT(n) __attribute__((import_module("env"), import_name(#n))) n
#define WASM_EXPORT(n) __attribute__((export_name(#n), used)) n
#define A32(p) ((u32)(unsigned long)(p))

/* scheduling: both of these may suspend the calling wasm stack (JSPI) */
void WASM_IMPORT(host_switch)(u32 prev, u32 next);
void WASM_IMPORT(host_idle)(double max_ms);
void WASM_IMPORT(host_task_free)(u32 task);
void WASM_IMPORT(host_task_exit)(u32 next);

/* time */
double WASM_IMPORT(host_now_ms)(void);		/* monotonic */
double WASM_IMPORT(host_wall_ms)(void);		/* unix time */

/* console / misc */
void WASM_IMPORT(host_console_write)(u32 port, u32 buf, u32 len);
void WASM_IMPORT(host_random)(u32 buf, u32 len);
void WASM_IMPORT(host_halt)(u32 why);
void WASM_IMPORT(host_panic)(u32 buf, u32 len);
u32 WASM_IMPORT(host_backtrace)(u32 buf, u32 len);

/* block: synchronous transfer between a host disk and guest memory */
u32 WASM_IMPORT(host_disk_sectors)(u32 disk);
u32 WASM_IMPORT(host_disk_flags)(u32 disk);
/* 0: done, 1: failed, DISK_LATER: under way, and WIRQ_DISK when host_disk_done() has the answer for this id */
#define DISK_LATER 2
u32 WASM_IMPORT(host_disk_rw)(u32 disk, u32 write, double sector, u32 buf, u32 len, u32 id);
u32 WASM_IMPORT(host_disk_done)(void);		/* 0: no answers; else id * 2, and 1 more if it failed */
u32 WASM_IMPORT(host_disk_flush)(u32 disk);	/* 0: is stored; else a ticket, and WIRQ_DISK later */
u32 WASM_IMPORT(host_disk_flushed)(u32 disk);	/* the last ticket that is stored */
u32 WASM_IMPORT(host_disk_discard)(u32 disk, double sector, double count, u32 id);	/* as host_disk_rw() */
bool wasm_disk_busy(void);			/* is something under way? */

/* network */
void WASM_IMPORT(host_net_tx)(u32 buf, u32 len);

/* messages for the page (see drivers/hostctl.c), and pictures: RGBA, not premultiplied */
void WASM_IMPORT(host_ctl)(u32 channel, u32 buf, u32 len);
void WASM_IMPORT(host_win_size)(u32 surface, u32 w, u32 h);	/* 0, 0: it is gone */
void WASM_IMPORT(host_win_put)(u32 surface, s32 x, s32 y, u32 w, u32 h, u32 buf);
void WASM_IMPORT(host_win_res)(u32 surface, u32 resource, u32 opaque);	/* the picture is a resource of the graphics card */

/* framebuffer */
void WASM_IMPORT(host_fb_setup)(u32 base, u32 w, u32 h, u32 stride);

/* archives that the host loads and unpacks (see drivers/unpack.c); WIRQ_UNPACK when there is something new */
s32 WASM_IMPORT(host_unpack_open)(u32 url, u32 len);		/* a number, or -1: cannot do that */
s32 WASM_IMPORT(host_unpack_read)(s32 id, u32 to, u32 len);	/* bytes, 0: that was all, -1: not yet, -2: failed */
double WASM_IMPORT(host_unpack_packed)(s32 id);			/* bytes loaded so far */
u32 WASM_IMPORT(host_unpack_sha256)(s32 id, u32 to);		/* 0: not known yet */
void WASM_IMPORT(host_unpack_close)(s32 id);

/* folders of the computer around (see drivers/folder.c); msg is described there.  WIRQ_FOLDER when a late answer is there */
u32 WASM_IMPORT(host_folder_open)(u32 name, u32 len);	/* a number, 0: there is none of this name */
void WASM_IMPORT(host_folder_close)(u32 id);
s32 WASM_IMPORT(host_folder_ask)(u32 msg);		/* the length of the answer, or an error, or -65536: later */
u32 WASM_IMPORT(host_folder_next)(u32 msg);		/* the folder with a late answer, and which one it is, in msg; 0: no more */
s32 WASM_IMPORT(host_folder_take)(u32 msg);		/* that answer, as from ask; 0: nobody wants it any more */
void WASM_IMPORT(host_folder_forget)(u32 id, u32 node, u32 count);

/* graphics card (see drivers/gpu.c): virtio rings in guest memory; notify works a queue off, WIRQ_GPU follows */
u32 WASM_IMPORT(host_simd)(void);		/* does WebAssembly have it on this processor? 2: and multiplies and adds at once */
u32 WASM_IMPORT(host_gpu_capsets)(void);	/* 0: there is none */
void WASM_IMPORT(host_gpu_queue)(u32 queue, u32 size, u32 desc, u32 avail, u32 used);	/* queue ~0: reset */
void WASM_IMPORT(host_gpu_notify)(u32 queue);

/* sound (see drivers/sound.c): streams 0 to 31; positions and lengths are frames */
void WASM_IMPORT(host_snd_open)(u32 stream, u32 rate, u32 channels, u32 format, u32 len);	/* from the start; len: of the buffer */
void WASM_IMPORT(host_snd_run)(u32 stream, u32 on);		/* or pause */
void WASM_IMPORT(host_snd_stop)(u32 stream, u32 cut);		/* cut: what has not been heard yet is dropped */
void WASM_IMPORT(host_snd_write)(u32 stream, double at, u32 buf, u32 n);
double WASM_IMPORT(host_snd_pos)(u32 stream, double most);	/* where its clock is, but no more than most */
u32 WASM_IMPORT(host_snd_delay)(u32 stream);			/* from there to the ear */
void WASM_IMPORT(host_snd_vol)(u32 stream, u32 left, u32 right);	/* 65536: as it is */
u32 WASM_IMPORT(host_snd_master)(u32 set);			/* the panel's volume, 0 to 100, and 256: not mute; ~0: only tell */

/* JIT: compile a wasm module located in guest memory; returns table index */
u32 WASM_IMPORT(host_jit_compile)(u32 code, u32 len, u32 slot);
void WASM_IMPORT(host_jit_free)(u32 slot);
void WASM_IMPORT(host_jit_retire)(u32 slot);

/*
 * Saving the machine (see kernel/state.c): the host copies memory, except for the pages in free_map, and returns.  Without a map
 * there is a reason why it cannot be saved now.  A copy goes on in wasm_resume().
 */
void WASM_IMPORT(host_save)(u32 free_map, u32 pages, u32 why, u32 len);
void wasm_save_state(void);
void __attribute__((noreturn)) wasm_task_again(struct task_struct *t, struct task_struct *prev);

/* interrupt lines raised by the host */
enum wasm_irq {
	WIRQ_TIMER	= 1,
	WIRQ_CONSOLE	= 2,
	WIRQ_NET	= 3,
	WIRQ_INPUT	= 4,
	WIRQ_SOUND	= 5,
	WIRQ_CTL	= 6,
	WIRQ_DISK	= 7,
	WIRQ_GPU	= 8,
	WIRQ_UNPACK	= 9,
	WIRQ_FOLDER	= 10,
	WIRQ_NR		= 16,
};

/* polling (arch/wasm/kernel/irq.c) */
extern unsigned long wasm_irq_enabled;
extern unsigned int  wasm_irq_pending;		/* written by the host while suspended */
extern int	     wasm_poll_credit;
void wasm_poll(void);
void wasm_do_pending_irqs(void);
bool wasm_should_yield(void);
void wasm_yield(void);

static inline unsigned long wasm_get_sp(void)
{
	unsigned long sp;

	asm volatile("global.get __stack_pointer\n\tlocal.set %0" : "=r"(sp));
	return sp;
}

static inline void wasm_set_sp(unsigned long sp)
{
	asm volatile("local.get %0\n\tglobal.set __stack_pointer" : : "r"(sp) : "memory");
}
#endif
