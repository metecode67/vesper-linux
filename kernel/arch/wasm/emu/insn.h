/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _X86_INSN_H
#define _X86_INSN_H
#include "x86cpu.h"

/* opcode maps: one byte, 0F, 0F38, 0F3A */
#define M1(op) (0x100 | (op))
#define M2(op) (0x200 | (op))
#define M3(op) (0x300 | (op))

#define P_66	1
#define P_F3	2
#define P_F2	4
#define P_LOCK	8
#define P_A32	16
#define P_M32	32	/* 32-bit code: stack operations and code addresses are narrower */
#define P_A16	64	/* 16-bit addressing, exists only there */
#define M4(op) (0x400 | (op))	/* one byte opcodes that only 32-bit code has */

/*
 * Instructions with a VEX prefix, for the three maps of two and three byte
 * opcodes.  vvvv and L are in fsub, W is in rex and lsz, pp in pfx.
 */
#define V1(op) (0x500 | (op))
#define V2(op) (0x600 | (op))
#define V3(op) (0x700 | (op))
#define VEX_LEGACY 0x400		/* less than the opcode: the one without the prefix */
#define VEX_V(i) ((i)->fsub & 15)
#define VEX_L(i) ((i)->fsub >> 4)

#define BASE_NONE (-1)
#define BASE_RIP  (-2)
#define BASE_RIPN (-3)	/* disp already counts the instruction's length (fast.h) */

struct x86_insn {
	u16 op;			/* map << 8 | opcode */
	u8 len;
	u8 lsz;			/* log2 of the operand size, 1..3 */
	u8 mod3;		/* r/m operand is a register */
	u8 reg, rm;		/* including REX.R / REX.B */
	u8 modrm;
	s8 base, index;
	u8 scale;
	u8 seg;			/* 0, 1 = fs, 2 = gs */
	u8 pfx;
	u8 rex;
	u16 aux;		/* interpreter: fast form; translator: live flags */
	s32 disp;
	u8 fb, fx;		/* base and index for fast_ea() */
	u8 fsub;		/* operation, for some fast forms; VEX: vvvv, and 16 for 256 bits */
	u8 pad;			/* in blocks: offset from the start; translator: see predict() */
	s64 imm;
};

/* The same for the interpreter's fast lane, in a quarter of a cache line; see pack() in fast.h. */
struct x86_fast {
	u16 aux;		/* F_... */
	u8 reg, rm;
	u8 fb, fx;		/* base and index of the address, as in struct x86_cpu */
	u8 x;			/* scale, FX_A32, and the operand size above */
	u8 pad;			/* offset from the start of the block */
	s32 disp, imm;
};
#define FX_A32 4
#define FX_LSZ(i) ((i)->x >> 4)

/*
 * A decoded basic block.  Programs that start run through tens of thousands of
 * them, each a few times, and mostly wait for memory while they do.  So what
 * the interpreter needs lies close together.  Large programs have more code
 * than fits into any cache of blocks that is worth its memory, so little is
 * kept of an instruction: 16 bytes, and all of it only if it is a rare one.
 */
struct x86_tb {
	u32 link[2];		/* (struct x86_tb *) where it goes next on the same page: falling through, or by a jump */
	u32 epoch;		/* the links are of this one */
	u32 fn;			/* compiled code (table index) or 0 */
	u16 hits;
	u8 n, flags;
	u8 bytes, n_slow;
	u16 off;		/* offset in page, 4096 more for 32-bit code */
	u32 next;		/* (struct x86_tb *) same hash bucket of the page */
	u32 page;		/* (const u8 *) where the code is */
	u32 region, entry;	/* (struct x86_region *) and where in it, with fn */
	struct x86_fast f[];	/* n of them; n = 0: only an entry of a region.  Then those in full that have no fast form */
};
#define TB_REGION(t) ((struct x86_region *)(unsigned long)(t)->region)
#define TB_SLOW(t) ((struct x86_insn *)&(t)->f[(t)->n])
#define TB_SIZE(n, slow) (sizeof(struct x86_tb) + (n) * sizeof(struct x86_fast) + (slow) * sizeof(struct x86_insn))
#define TB_NEXT(t) ((struct x86_tb *)(unsigned long)(t)->next)
struct x86_tb *x86_new_tb(u32 n, u32 slow, u32 off);
void x86_ward_tb(struct x86_tb *t);
#define TBF_NOJIT 1
#define TBF_TRIED 2
#define TBF_DEAD 4		/* was thrown away, jump caches may still know it */

#define CP_BUCKETS 64
#define CHUNK 16		/* bytes: how precisely writes to code are noticed */
#define CHUNKS (4096 / CHUNK)
static inline void x86_map_add(u32 *map, u32 from, u32 to)
{
	for (from /= CHUNK; from * CHUNK < to; from++)
		map[from / 32] |= 1u << from % 32;
}
struct x86_region;
struct x86_rlink { struct x86_region *region; struct x86_rlink *next; };
struct x86_codepage {
	u32 pfn;
	u32 ntb;
	struct x86_rlink *regions;
	struct x86_codepage *lru_next, *lru_prev;
	bool used;		/* since the last time something had to go */
	u32 writes;		/* next to the code */
	u32 map[CHUNKS / 32];	/* where instructions are that something was made of */
	u32 hot[4096 / 32];		/* a block that runs often enough to be translated starts here */
	u32 bucket[CP_BUCKETS];		/* (struct x86_tb *) */
};

static __always_inline void x86_set_hot(struct x86_codepage *cp, u32 off) { cp->hot[off % 4096 / 32] |= 1u << off % 32; }

/* where the interpreter last saw an indirect call or jump go */
struct x86_itarget { u64 rip, target; };
extern unsigned long x86_live_bytes;
extern struct x86_itarget x86_itargets[8192];
static __always_inline struct x86_itarget *x86_itarget(u64 rip) { return &x86_itargets[(rip ^ rip >> 13) & 8191]; }
static __always_inline void x86_note_target(u64 rip, u64 target)
{
	struct x86_itarget *t = x86_itarget(rip);

	t->rip = rip;
	t->target = target;
}
/* Do two pages of code belong to the same file (and so keep their distance)? */
bool x86_same_image(u32 pfn_a, u32 pfn_b);

/* Returns the length, 0 for an undefined opcode, -1 if more bytes are needed. */
int x86_decode(const u8 *p, int avail, struct x86_insn *i, bool m32);
/* Executes one instruction and advances rip; non-zero: c->exc is set. */
int x86_exec(struct x86_cpu *c, const struct x86_insn *i);
int x86_exec_sse(struct x86_cpu *c, const struct x86_insn *i);
int x86_exec_x87(struct x86_cpu *c, const struct x86_insn *i);
bool x86_vex_ok(const struct x86_insn *i);	/* is there such an instruction? */
int x86_exec_vex(struct x86_cpu *c, const struct x86_insn *i);
/* a * b + z, rounded once; neg: 1 negates the product, 2 what is added */
u64 x86_fma64(struct x86_cpu *c, u64 a, u64 b, u64 z, u32 neg);
u32 x86_fma32(struct x86_cpu *c, u32 a, u32 b, u32 z, u32 neg);
u64 x86_pdep(u64 v, u64 mask);
u64 x86_pext(u64 v, u64 mask);
void x86_jit_fpu_mode(struct x86_cpu *c, u32 region);
bool x86_insn_ends_block(const struct x86_insn *i);

extern const u8 x86_pfx_ok[256];		/* 0F xx: valid mandatory prefixes */
u64 x86_fix_nan64(struct x86_cpu *c, u64 a, u64 b);
u32 x86_fix_nan32(struct x86_cpu *c, u32 a, u32 b);

struct x86_tb *x86_find_tb(struct x86_codepage *cp, u32 off);
struct x86_tb *x86_make_tb(struct x86_codepage *cp, u32 off, const u8 *page);
struct x86_codepage *x86_get_codepage(struct x86_cpu *c, u32 pfn);
void x86_ward(void *p, u32 size, u32 slot);	/* freed once no jump cache can know it */
void x86_defer_free(void *p, u32 size);		/* freed once no translated code can be using it */
void x86_jit_compile(struct x86_cpu *c, struct x86_codepage *cp, struct x86_tb *tb, u64 rip);
void x86_jit_reopt(struct x86_cpu *c);
bool x86_jit_check(struct x86_cpu *c, struct x86_tb *tb, u64 rip);
void x86_jit_drop(struct x86_codepage *cp);
void x86_jit_drop_range(struct x86_codepage *cp, const u32 *map);	/* what has an instruction there */
void x86_jit_map(struct x86_codepage *cp);				/* adds where those that are left have some */
void x86_jc_drop(struct x86_cpu *c, u64 rip, u32 fn);
void x86_jc_flush(struct x86_cpu *c);	/* translated code has gone, for all address spaces */
void x86_jc_replace(struct x86_cpu *c, u64 rip, u32 fn, u32 entry);
u32 x86_cond(struct x86_cpu *c, u32 cc);	/* evaluate Jcc condition 0..15 */

/* --- memory access --- */
void *x86_mem_slow_ptr(struct x86_cpu *c, u64 va, u32 acc);
u64 x86_ld_slow(struct x86_cpu *c, u64 va, u32 size);
void x86_st_slow(struct x86_cpu *c, u64 va, u64 v, u32 size);
bool x86_probe_w(struct x86_cpu *c, u64 va, u32 size);
/* host address for writing len bytes, all on one page */
static inline void *x86_walk_w(struct x86_cpu *c, u64 va, u32 len)
{
	void *p;

	c->wlen = len;
	p = x86_walk(c, va, PF_WRITE);
	c->wlen = 0;
	return p;
}
bool x86_rd_buf(struct x86_cpu *c, u64 va, void *buf, u32 n);
bool x86_wr_buf(struct x86_cpu *c, u64 va, const void *buf, u32 n);

typedef u64 __attribute__((aligned(1), may_alias)) u64_u;
typedef u32 __attribute__((aligned(1), may_alias)) u32_u;
typedef u16 __attribute__((aligned(1), may_alias)) u16_u;

#define PG_MASK (~4095ULL)

/* the page of code at rip */
static inline const u8 *x86_walk_code(struct x86_cpu *c, u64 rip) { return x86_walk(c, x86_rip_va(rip), PF_INSTR); }

static __always_inline void *tlb_r_ptr(struct x86_cpu *c, u64 va, u32 size)
{
	struct x86_tlbe *t = &c->tlb_r[(va >> 12) & (TLB_SIZE - 1)];

	return likely(t->tag == ((va + size - 1) & PG_MASK)) ? (void *)(va + t->add) : NULL;
}
static __always_inline void *tlb_w_ptr(struct x86_cpu *c, u64 va, u32 size)
{
	struct x86_tlbe *t = &c->tlb_w[(va >> 12) & (TLB_SIZE - 1)];

	return likely(t->tag == ((va + size - 1) & PG_MASK)) ? (void *)(va + t->add) : NULL;
}

#define __DEF_LD(bits)								\
static __always_inline u##bits ld##bits(struct x86_cpu *c, u64 va)		\
{										\
	void *p = tlb_r_ptr(c, va, bits / 8);					\
	u##bits v;								\
	if (unlikely(!p))							\
		return x86_ld_slow(c, va, bits / 8);				\
	__builtin_memcpy(&v, p, bits / 8);					\
	return v;								\
}										\
static __always_inline void st##bits(struct x86_cpu *c, u64 va, u##bits v)	\
{										\
	void *p = tlb_w_ptr(c, va, bits / 8);					\
	if (unlikely(!p))							\
		x86_st_slow(c, va, v, bits / 8);				\
	else									\
		__builtin_memcpy(p, &v, bits / 8);				\
}
__DEF_LD(8) __DEF_LD(16) __DEF_LD(32) __DEF_LD(64)

static __always_inline u64 ld(struct x86_cpu *c, u64 va, u32 lsz)
{
	switch (lsz) {
	case 0: return ld8(c, va);
	case 1: return ld16(c, va);
	case 2: return ld32(c, va);
	default: return ld64(c, va);
	}
}
static __always_inline void st(struct x86_cpu *c, u64 va, u64 v, u32 lsz)
{
	switch (lsz) {
	case 0: st8(c, va, v); break;
	case 1: st16(c, va, v); break;
	case 2: st32(c, va, v); break;
	default: st64(c, va, v); break;
	}
}

static const u64 x86_szmask[4] = { 0xff, 0xffff, 0xffffffff, ~0ULL };

static __always_inline u64 x86_ea(struct x86_cpu *c, const struct x86_insn *i)
{
	u64 a = i->disp;

	if (i->base >= 0)
		a += c->r[i->base];
	else if (i->base == BASE_RIPN)
		a += c->rip - i->pad;
	else if (i->base == BASE_RIP)
		a += c->rip + i->len;
	if (i->index >= 0)
		a += c->r[i->index] << i->scale;
	if (i->pfx & (P_A32 | P_A16))
		a = i->pfx & P_A16 ? (u16)a : (u32)a;
	if (i->seg) {
		a += i->seg == 1 ? c->fs_base : c->gs_base;
		if (i->pfx & P_M32)
			a = (u32)a;
	}
	return a;
}
#endif
