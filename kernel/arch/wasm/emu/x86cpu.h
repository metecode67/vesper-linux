/* SPDX-License-Identifier: GPL-2.0 */
/*
 * x86_64 user-mode processor: architectural state and interface.
 *
 * This header and the emulator proper (decode.c, interp.c, fpu.c, jit.c) do
 * not depend on the kernel, so they can be built natively and compared
 * against a real CPU (see vesper/tests/emu).
 */
#ifndef _X86CPU_H
#define _X86CPU_H

#ifdef __KERNEL__
#include <linux/types.h>
#include <linux/string.h>
#include <linux/stddef.h>
#else
#include <stdint.h>
#include <stddef.h>
#ifndef __wasm__
#include <string.h>
#endif
#include <stdbool.h>
typedef uint8_t u8; typedef uint16_t u16; typedef uint32_t u32; typedef uint64_t u64;
typedef int8_t s8; typedef int16_t s16; typedef int32_t s32; typedef int64_t s64;
#define noinline __attribute__((noinline))
#undef __always_inline
#define __always_inline inline __attribute__((always_inline))
#define likely(x) __builtin_expect(!!(x), 1)
#define unlikely(x) __builtin_expect(!!(x), 0)
#endif

enum { RAX, RCX, RDX, RBX, RSP, RBP, RSI, RDI, R8, R9, R10, R11, R12, R13, R14, R15 };

/* eflags bits */
#define FL_CF 0x001
#define FL_PF 0x004
#define FL_AF 0x010
#define FL_ZF 0x040
#define FL_SF 0x080
#define FL_TF 0x100
#define FL_IF 0x200
#define FL_DF 0x400
#define FL_OF 0x800
#define FL_NT 0x4000
#define FL_RF 0x10000
#define FL_AC 0x40000
#define FL_ID 0x200000
#define FL_ARITH (FL_CF | FL_PF | FL_AF | FL_ZF | FL_SF | FL_OF)
#define FL_USER (FL_ARITH | FL_TF | FL_DF | FL_NT | FL_AC | FL_ID)

/*
 * Lazy flags: the last flag-setting operation, encoded as kind * 4 + log2
 * size.  dst is the result, src the second operand (or what the kind says).
 */
enum cc_kind {
	CC_FLAGS,	/* src holds the arithmetic eflags themselves */
	CC_ADD,		/* dst = a + src */
	CC_ADC,		/* dst = a + src + 1 */
	CC_SUB,		/* dst = a - src */
	CC_SBB,		/* dst = a - src - 1 */
	CC_LOGIC,	/* dst; CF = OF = 0 */
	CC_INC,		/* dst; src = CF */
	CC_DEC,		/* dst; src = CF */
	CC_SHL,		/* dst; src = a << (n - 1) */
	CC_SAR,		/* dst; src = a >> (n - 1), also used for shr */
	CC_MUL,		/* dst = low half; src != 0 on overflow */
	CC_NR
};
#define CC(kind, lsz) ((kind) * 4 + (lsz))

/* why x86_run() returned */
enum x86_exit {
	EXIT_NONE = 0,
	EXIT_BUDGET,		/* time slice used up */
	EXIT_SYSCALL,
	EXIT_PF,		/* cr2, err */
	EXIT_GP,
	EXIT_UD,
	EXIT_DE,
	EXIT_BP,		/* int3 */
	EXIT_DB,		/* single step */
	EXIT_MF,		/* x87 exception */
	EXIT_XM,		/* SIMD exception */
	EXIT_INT80,
	EXIT_SS,
	EXIT_AC,
	EXIT_OF,		/* into */
	EXIT_PREFAULT,		/* translated code wants the page at cr2; no error if there is none */
	EXIT_STEP,		/* internal: interpret one instruction */
};

#define PF_PROT		1
#define PF_WRITE	2
#define PF_USER		4
#define PF_INSTR	16

struct x86_tlbe { u64 tag, add; };	/* host = va + add when tag == page(va) */
#define TLB_BITS 10
#define TLB_SIZE (1 << TLB_BITS)
#define TLB_INVALID 0xdead0a72beef3001ULL	/* far from any address, so that "va - tag <= 4096 - size" fails */
#define XPAGES 4096
/* Jump cache: rip -> translated code.  256 groups (by page) of 512 entries. */
#define JC_LOW_BITS 9
#define JC_PAGE_BITS 8
#define JC_SIZE (1 << JC_PAGE_BITS + JC_LOW_BITS)
static inline u32 x86_jc_index(u64 rip)		/* translated code does this, too: jit.c */
{
	return ((rip >> 12 ^ rip >> 12 + JC_PAGE_BITS) & ((1 << JC_PAGE_BITS) - 1)) << JC_LOW_BITS | ((rip & ((1 << JC_LOW_BITS) - 1)) ^ (rip >> 9 & 7));
}

/*
 * 32-bit code ("compatibility mode") runs with a tag in rip, so everything that
 * is looked up by address keeps the two kinds of code apart.  In that mode the
 * upper halves of the first eight registers are always zero.
 */
#define X86_M32 0x5a32003200000000ULL	/* no address, and not likely as data either */
static inline bool x86_is32(u64 rip) { return rip >> 32 == X86_M32 >> 32; }
static inline u64 x86_rip_va(u64 rip) { return x86_is32(rip) ? (u32)rip : rip; }
/* what identifies a block within its page of memory: the offset, and the mode */
static inline u32 x86_rip_off(u64 rip) { return (rip & 4095) | x86_is32(rip) << 12; }
#define X86_CS64 0x33
#define X86_CS32 0x23
#define X86_DS 0x2b
enum { SEG_ES, SEG_CS, SEG_SS, SEG_DS, SEG_FS, SEG_GS };
#define X86_TLS_MIN 12		/* the GDT entries that set_thread_area() fills */

struct fp80 { u64 m; u16 se; u16 pad[3]; };

struct x86_fpu {
	union {
		u8 b[16]; u16 w[8]; u32 d[4]; u64 q[2];
		float ps[4]; double pd[2];
	} xmm[16 + 3] __attribute__((aligned(16)));	/* the last ones only exist during an instruction: see avx.c */
	struct fp80 st[8];			/* 128: physical registers */
	u32 mxcsr;
	u16 fcw;
	u16 fsw;				/* without TOP */
	u8  top;
	u8  tags;				/* bit set: register in use */
	u16 fop;
	u64 fip, fdp;
	double fv[8];				/* value of st[k] if it is not a NaN; else st[k] holds it */
	u32 fvs, pad1;				/* 0: fv has nothing but NaNs */
	u32 pad[3];
	u32 upper;				/* 0: the rest is zero, and need not be copied */
	u64 ymmh[16][2] __attribute__((aligned(16)));	/* upper halves of the 256-bit registers */
};
void x86_fpu_plain(struct x86_fpu *f);		/* everything to st[] */

static inline void x86_upper_zero(struct x86_fpu *f)
{
	if (f->upper) {
		f->upper = 0;
		__builtin_memset(f->ymmh, 0, sizeof(f->ymmh));
	}
}

/* gen has JC_TB set if fn is the address of a block to interpret */
struct x86_jc { u64 rip; u32 fn; u16 entry, gen; };
#define JC_TB 0x8000

/*
 * What is known about an address space stays while others run, in one of a few
 * slots, like the ASIDs of real processors: programs that talk to a server
 * (Wine, X) switch thousands of times a second.  The slot of the address space
 * that is loaded has a copy of its TLB, too, so a switch only loads the entries
 * that are in use; those in the jump cache carry the generation number of their
 * address space.
 */
#define X86_CTXS 12
#define TLB_ALL (TLB_SIZE * 2 + TLB_SIZE / 4)
struct x86_ctx {
	const void *owner;
	u32 jc_gen;		/* 0: nothing in the jump cache */
	u32 stamp;
	u64 xsum[XPAGES / 64];	/* a bit for each word of xpages that is not 0 */
	u64 xpages[XPAGES];	/* the pages code has run in, exact within a window of 1 GiB */
	u64 used[TLB_ALL / 64];	/* a bit for each entry of tlb that may be valid */
	struct x86_tlbe tlb[TLB_ALL];	/* r, w, x as in struct x86_cpu */
};

struct x86_cpu {
	u64 r[16];
	u64 rip;		/* these are indexed as R[0..17] */
	u64 zero;
	u64 eflags;		/* everything but the arithmetic flags */
	u64 cc_dst, cc_src;
	u32 cc_op;
	s32 budget;
	u32 exc;		/* enum x86_exit; set by faulting helpers */
	u32 err;
	u64 cr2;
	u64 fs_base, gs_base;
	u64 icount;
	u32 step;		/* single-step requested */
	u32 reopt;		/* a region that wants to be translated again */
	u32 no_prefault;	/* the last EXIT_PREFAULT was in vain */
	u32 jc_gen;		/* entries of other generations are stale */
	u16 sel[6];		/* segment selectors; that of cs is not kept, see x86_is32() */
	u32 gp_err;		/* error code of the last #GP */
	u32 tls_base[3];
	u32 tls_used;		/* bit set: entry present */
	u32 wlen;		/* during x86_walk(): bytes about to be written, 0: not known */
	u32 drops;		/* changes when translations are thrown away */
	struct x86_fpu fpu;
	u64 scratch[4];
	struct x86_tlbe tlb_r[TLB_SIZE];
	struct x86_tlbe tlb_w[TLB_SIZE];
	struct x86_tlbe tlb_x[TLB_SIZE / 4];
	struct x86_ctx *ctx;	/* of the address space that is loaded */
	struct x86_jc jc[JC_SIZE];
	u8 dummy[4096];
	double xv[8];		/* translated x87 code: its registers, see jit_x87.h */
	struct fp80 xext[9];	/* those that are no double */
};

extern struct x86_cpu x86;

/* --- emulator entry points --- */
int  x86_run(struct x86_cpu *c);
void x86_init(void);
void x86_cpu_reset(struct x86_cpu *c);
u32  x86_get_arith_flags(struct x86_cpu *c);
static inline u64 x86_get_eflags(struct x86_cpu *c)
{
	return (c->eflags & ~(u64)FL_ARITH) | x86_get_arith_flags(c) | FL_IF | 2;
}
static inline void x86_set_eflags(struct x86_cpu *c, u64 fl)
{
	c->eflags = (fl & (FL_USER & ~FL_ARITH)) | FL_IF | 2;
	c->cc_op = CC(CC_FLAGS, 0);
	c->cc_src = fl & FL_ARITH;
	c->cc_dst = 0;
}
void x86_fxsave(struct x86_fpu *f, void *buf512);
void x86_fxrstor(struct x86_fpu *f, const void *buf512);
void x86_fpu_init_state(struct x86_fpu *f);
/* The XSAVE image: FXSAVE, a header, upper halves of the 256-bit registers. */
#define X86_XSAVE_SIZE 832
#define X86_XFEATURES 7ULL			/* x87, SSE, AVX */
void x86_xsave(struct x86_fpu *f, void *buf832, u32 what);
void x86_xrstor(struct x86_fpu *f, const void *buf832, u32 what);
bool x86_v3(void);				/* may this program know that there is AVX? */
void x86_forget_code(u32 pages);
void x86_ask_simd(void);
void x86_code_flush_page(u64 pfn);	/* drop translations of one page */
bool x86_code_write(struct x86_cpu *c, u64 pfn, u32 off);	/* c->wlen bytes; true: watch the next write, too */
/* The only way to fill an entry, and to empty one: t is in tlb_r, tlb_w or tlb_x. */
static inline void x86_tlb_set(struct x86_cpu *c, struct x86_tlbe *t, u64 page, u64 host)
{
	u32 k = t - c->tlb_r;

	t->tag = page;
	t->add = host - page;
	c->ctx->tlb[k] = *t;
	c->ctx->used[k / 64] |= 1ULL << (k & 63);
}
static inline void x86_tlb_drop(struct x86_cpu *c, struct x86_tlbe *t)
{
	c->ctx->tlb[t - c->tlb_r].tag = t->tag = TLB_INVALID;
}
void x86_tlb_clear(struct x86_cpu *c);
void x86_tlb_clear_w(struct x86_cpu *c);	/* only what may be written: fork() */
void x86_tlb_flush_range(struct x86_cpu *c, u64 start, u64 end);
/* A page of code was mapped at va; must be told when that changes. */
static inline void x86_note_code(struct x86_cpu *c, u64 va)
{
	u32 k = va >> 18 & (XPAGES - 1);

	c->ctx->xpages[k] |= 1ULL << (va >> 12 & 63);
	c->ctx->xsum[k / 64] |= 1ULL << (k & 63);
}
void x86_code_moved(struct x86_cpu *c);
void x86_ctx_switch(struct x86_cpu *c, const void *owner, u8 *slot);
void x86_ctx_forget(struct x86_cpu *c, const void *owner, u8 slot);	/* one that is not loaded has changed */
static inline void x86_code_unmap(struct x86_cpu *c, u64 va)
{
	if (c->ctx->xpages[va >> 18 & (XPAGES - 1)] >> (va >> 12 & 63) & 1)
		x86_code_moved(c);
}

/* --- provided by the environment (kernel or test harness) --- */
/* Translate va; acc is a PF_* mask.  Returns host address or 0 (sets cr2/err/exc). */
void *x86_walk(struct x86_cpu *c, u64 va, u32 acc);
void *x86_alloc(u32 size);
void x86_free(void *p, u32 size);
u64 x86_rdtsc(void);
u64 x86_random(void);
u32 x86_jit_install(const u8 *code, u32 len);	/* returns table slot, 0 = failed */
void x86_jit_uninstall(u32 slot);
void x86_jit_retire(u32 slot);			/* x86_retired() takes its place */
void x86_retired(u32 entry, u32 self);
extern u32 *x86_code_map;			/* per physical page: struct x86_codepage or 0 */
extern unsigned int x86_jit_enabled;

#ifdef __KERNEL__
struct task_struct;
struct seq_file;
struct pt_regs;
void x86_fpu_sync(struct task_struct *t);	/* registers -> thread_struct */
void x86_fpu_forget(struct task_struct *t);
void x86_clear_sel(int seg);
void x86_fpu_reset(struct task_struct *t);
void x86_fpu_reload(struct task_struct *t);	/* thread_struct changed */
/* The FP state in the frame of a signal: an FXSAVE image, and more behind it for programs that use AVX or were told of it. */
#define X86_FRAME_MAX (X86_XSAVE_SIZE + 4)
u32 x86_frame_size(void);			/* after x86_fpu_sync(): 512 or X86_FRAME_MAX */
void x86_frame_save(void *buf, u32 size);
void x86_frame_upper(const void *fx, const void __user *from);	/* fx: the first 512 bytes */
void __attribute__((noreturn)) x86_user_loop(bool from_fork);
void x86_show_cpuinfo(struct seq_file *m);
#endif
#endif
