// SPDX-License-Identifier: GPL-2.0
/*
 * x86_64 -> WebAssembly translator.
 *
 * The unit of translation is a region: the basic blocks reachable through
 * direct jumps and calls from a hot spot, on a limited number of pages.  A region
 * becomes one wasm function in a module of its own that shares the kernel's
 * memory.  Guest registers live in wasm locals while inside.
 *
 * Blocks are laid out in address order.  Forward jumps are plain branches,
 * loops without side entrances become wasm loops, everything else goes
 * through a br_table at the top of the function, which is also how the
 * dispatcher enters (after a call returns, for instance).
 *
 * The code is position independent: addresses are relative to L_PC0, the
 * virtual address of the home page.
 */
#include "jit.h"

#define NPAGES 24
#define MAX_INSNS 6000
#define MAX_BLOCKS 2000
#define MAX_ENTRIES 1500
#ifdef JIT_CHECK
#define REOPT_AFTER 3u
#else
#define REOPT_AFTER 60000u
#endif
#define ENTRY_BITS 11		/* of an entry number; the page's slot is above */
#define ENTRY_MASK ((1 << ENTRY_BITS) - 1)
#define CODE_MAX (768 * 1024)

struct x86_way;
struct x86_region {
	u32 slot, n_insns;
	u32 owned;			/* blocks that enter here */
	u32 chains;			/* exits to other regions until the next attempt */
	u32 gen;			/* attempts so far */
	u32 fpu_mode;			/* x87 operations that found another precision set; entries that found another mode of SSE */
	bool fz;			/* J.fz */
	u64 root;			/* where translation began */
	/*
	 * For instructions left to the interpreter.  The first element is a
	 * spare: x86_defer_free() writes to it while others may be in use.
	 */
	struct x86_insn *insns;
	struct x86_way *ways;		/* the same goes for this */
	u32 n_ways;
	u32 n_pages;
	u32 bytes;			/* size of the module */
	u32 pfn[NPAGES];
	s32 page[NPAGES];		/* page number relative to the home page */
	u32 map[NPAGES][CHUNKS / 32];	/* where the instructions are */
};

struct jblk {
	s32 off, end;			/* relative to the home page */
	u16 n;				/* instructions */
	s16 taken, fall;		/* successors, -1: leaves the region */
	s16 loop_end;			/* last block of the loop starting here */
	s16 dispatch;			/* br_table index */
	s16 pred;			/* the only predecessor, or -1 */
	u8 entry, label;
	u8 live_in, live_out;
	s8 kind_out, lsz_out;
	s32 taken_off, fall_off;
};

struct jctx J;
u32 x86_simd = 1, x86_fused;
#ifndef __KERNEL__
__attribute__((export_name("x86_set_simd"))) void x86_set_simd(u32 v) { x86_simd = v & 1; x86_fused = v & 2; }
#endif
#if defined(JIT_STATS) && defined(__KERNEL__)
int _printk(const char *f, ...);
#define JLOG(f, ...) _printk("jit " f, __VA_ARGS__)
#else
#define JLOG(f, ...) ((void)0)
#endif

/* work areas; the translator is not reentrant */
static struct x86_insn insns[MAX_INSNS];
static s16 at_[NPAGES * 4096];		/* offset -> instruction index + 1 */
static u8 leader_[NPAGES * 4096];
static struct jblk blk[MAX_BLOCKS];
static s32 work[MAX_BLOCKS * 2];
static u8 code[CODE_MAX];
static u32 n_insns, n_blk;
static const u8 *page_ptr[NPAGES];	/* the pages of the region, in order of discovery */
static u32 page_pfn[NPAGES];
static s32 page_no[NPAGES];
static u32 n_pages, last_page;
static struct { u8 type; s16 id; } labels[MAX_BLOCKS * 2 + 64];
enum { LB_OTHER, LB_BLOCK, LB_LOOP, LB_DISPATCH, LB_FAULT, LB_EXIT, LB_LEAVE, LB_INDIRECT, LB_RETURN };
u8 j_local[N_LOCALS], j_local_used[N_LOCALS], j_fn[F_NR], j_fn_used[F_NR];

/* ------------------------------------------------------------- flags */

static u32 cond_uses(u32 cc)
{
	static const u8 u[8] = { B_OF, B_CF, B_ZF, B_CF | B_ZF, B_SF, B_PF, B_SF | B_OF, B_SF | B_OF | B_ZF };

	return u[cc >> 1 & 7];
}

/* flags read, and flags overwritten or left undefined */
static void insn_flags(const struct x86_insn *i, u32 *use, u32 *def)
{
	u32 op = i->op, n = i->modrm >> 3 & 7, sz = op & 1 ? i->lsz : 0, cnt;

	*use = *def = 0;
	switch (op) {
	case 0x00 ... 0x3f:
		n = op >> 3;
		/* fall through */
	case 0x80: case 0x81: case 0x83:
		*def = B_ALL;
		if (n == 2 || n == 3)
			*use = B_CF;
		return;
	case 0x84: case 0x85: case 0xa8: case 0xa9:
	case 0x69: case 0x6b: case M1(0xaf):
	case M1(0xb0): case M1(0xb1): case M1(0xc0): case M1(0xc1):
	case M1(0xb8): case M1(0xbc): case M1(0xbd):
	case M1(0x2e): case M1(0x2f): case M2(0x17):
		*def = B_ALL;
		return;
	case 0xc0: case 0xc1: case 0xd0: case 0xd1:
		cnt = (op < 0xd0 ? i->imm : 1) & (sz == 3 ? 63 : 31);
		if (cnt)
			*def = n < 4 ? B_CF | B_OF : B_ALL;
		if (n == 2 || n == 3)
			*use = B_CF;
		return;
	case 0xd2: case 0xd3:
		if (n == 2 || n == 3)
			*use = B_CF;
		return;		/* a zero count changes nothing */
	case M1(0xa4): case M1(0xac):
		if (i->imm & (i->lsz == 3 ? 63 : 31))
			*def = B_ALL;
		return;
	case 0xf6: case 0xf7:
		if (n != 2 && n < 6)	/* division leaves them alone, in practice */
			*def = B_ALL;
		return;
	case 0xfe: case 0xff:
		if (n < 2)
			*def = B_ALL & ~B_CF;
		return;
	case M1(0xa3): case M1(0xab): case M1(0xb3): case M1(0xbb): case M1(0xba):
		*def = B_ALL & ~B_ZF;
		return;
	case 0x70 ... 0x7f:
	case M1(0x80) ... M1(0x8f):
	case M1(0x40) ... M1(0x4f):
	case M1(0x90) ... M1(0x9f):
		*use = cond_uses(op & 15);
		return;
	case 0xf5:
		*use = B_ALL;
		return;
	case V1(0x2e): case V1(0x2f): case V2(0x0e): case V2(0x0f): case V2(0x17):
	case V2(0xf2): case V2(0xf3):
	case V3(0x61): case V3(0x63):
		*def = B_ALL;
		return;
	case V2(0xf5): case V2(0xf7):		/* the others with these numbers do not touch them */
		if (!(i->pfx & (P_66 | P_F3 | P_F2)))
			*def = B_ALL;
		return;
	case M4(0x06) ... M4(0xff):
	case 0x9c: case 0x9f: case 0xe0: case 0xe1: case 0xcd: case 0xcc: case M1(0x05):
	case 0xa6: case 0xa7: case 0xae: case 0xaf:	/* rep with a zero count */
		*use = B_ALL;
		return;
	case 0xda: case 0xdb: case 0xdf:
		if (i->modrm < 0xc0)
			return;
		if (n < 4 && op != 0xdf)		/* fcmov */
			*use = cond_uses((const u8[]){ 2, 4, 6, 10 }[n]);
		if ((n == 5 || n == 6) && op != 0xda)	/* fcomi */
			*def = B_ALL;
		return;
	}
}

/* ------------------------------------------------------- region discovery */

/* Slot of the page that an offset is on, or -1. */
static int slot_of(s32 off)
{
	s32 no = off >> 12;
	u32 k;

	if (page_no[last_page] == no && last_page < n_pages)
		return last_page;
	for (k = 0; k < n_pages; k++)
		if (page_no[k] == no)
			return last_page = k;
	return -1;
}

/* The same, but add the page if it can be had without a fault. */
static int get_slot(struct x86_cpu *c, u64 home, s32 off)
{
	struct x86_codepage *cp;
	const u8 *p;
	int k = slot_of(off);

	if (k >= 0)
		return k;
	if (n_pages == NPAGES)
		return -1;
	p = x86_walk_code(c, home + (off & ~4095));
	if (!p || !(cp = x86_get_codepage(c, (unsigned long)p >> 12))) {
		c->exc = 0;
		return -1;
	}
	k = n_pages++;
	page_no[k] = off >> 12;
	page_pfn[k] = cp->pfn;
	page_ptr[k] = p;
	__builtin_memset(at_ + k * 4096, 0, 4096 * sizeof(at_[0]));
	__builtin_memset(leader_ + k * 4096, 0, 4096);
	return k;
}

static u32 insn_limit;

static u32 at(s32 off)
{
	int k = slot_of(off);

	return k < 0 ? 0 : at_[k << 12 | (off & 4095)];
}
static u32 leader(s32 off)
{
	int k = slot_of(off);

	return k < 0 ? 0 : leader_[k << 12 | (off & 4095)];
}

/* Decode at an offset; returns the instruction index or -1. */
static int decode_at(struct x86_cpu *c, u64 home, s32 off)
{
	s32 o = off & 4095;
	const u8 *p;
	int len, k = get_slot(c, home, off);

	if (k < 0)
		return -1;
	if (at_[k << 12 | o])
		return at_[k << 12 | o] - 1;
	if (n_insns >= insn_limit)
		return -1;
	p = page_ptr[k];
	len = x86_decode(p + o, 4096 - o, &insns[n_insns], J.m32);
	if (len < 0) {
		u8 buf[16];
		int q = get_slot(c, home, off + 4096);

		if (q < 0)
			return -1;
		__builtin_memcpy(buf, p + o, 4096 - o);
		__builtin_memcpy(buf + 4096 - o, page_ptr[q], 16 - (4096 - o));
		len = x86_decode(buf, 15, &insns[n_insns], J.m32);
	}
	if (len <= 0)
		return -1;
	at_[k << 12 | o] = ++n_insns;
	return n_insns - 1;
}

static bool in_span(s64 off) { return off >= -0x40000000 && off < 0x40000000; }

static bool is_jcc(u32 op) { return (op >= 0x70 && op < 0x80) || (op >= M1(0x80) && op <= M1(0x8f)) || (op >= 0xe0 && op <= 0xe3); }

/* Has a block starting there been executed a few times? */
static bool is_hot(struct x86_cpu *c, u64 home, s32 off)
{
	struct x86_codepage *cp;
	u32 o = off & 4095;
	int k = slot_of(off);

	if (k >= 0) {
		cp = (void *)(unsigned long)x86_code_map[page_pfn[k]];
	} else {
		const u8 *p = x86_walk_code(c, home + off);

		if (!p) {
			c->exc = 0;
			return false;
		}
		cp = (void *)(unsigned long)x86_code_map[(unsigned long)p >> 12];
	}
	return cp && cp->hot[o / 32] >> o % 32 & 1;
}

#define COLD_MAX 12		/* cold code is included up to this size */
#define CALL_MAX 1600		/* and functions called up to this one, or 7/8 of what may be translated at all */

static u32 n_leaders, w_head, w_tail, n_defer, call_max;
static struct { s32 off; u8 kind; } defer[MAX_BLOCKS * 2];

/*
 * The first region made from a place leaves out what others have, and code of
 * other files: it goes on there, and the engine has two thirds less to
 * compile while a program starts.  One that then keeps leaving is made again
 * with everything in it, see x86_jit_reopt().
 */
static bool first_try;
static u32 root_pfn;
static bool elsewhere(s32 off)
{
	int k = first_try ? slot_of(off) : -1;
	struct x86_tb *t;

	if (k < 0)
		return false;
	t = x86_find_tb((void *)(unsigned long)x86_code_map[page_pfn[k]], (off & 4095) | J.m32 << 12);
	return (t && t->fn) || !x86_same_image(page_pfn[k], root_pfn);
}

static void add_leader(struct x86_cpu *c, u64 home, s32 off, u32 kind)
{
	int k = get_slot(c, home, off);
	u8 *l;

	if (k < 0)
		return;
	l = &leader_[k << 12 | (off & 4095)];
	if (!*l) {
		if (elsewhere(off))
			return;
		if (n_leaders >= MAX_BLOCKS || w_tail >= MAX_BLOCKS * 2)
			return;
		n_leaders++;
		work[w_tail++] = off;
	}
	*l |= kind;
}
enum { D_COLD = 4, D_CALL = 8 };
static void add_target(struct x86_cpu *c, u64 home, s64 off, u32 kind)
{
	bool hot;

	if (!in_span(off))
		return;
	if (leader(off)) {
		add_leader(c, home, off, kind & 3);
		return;
	}
	hot = is_hot(c, home, off);
	if (hot && !(kind & D_CALL)) {
		add_leader(c, home, off, kind);
	} else if (n_defer < MAX_BLOCKS * 2 && (hot || !(kind & D_CALL))) {
		defer[n_defer].off = off;
		defer[n_defer++].kind = kind | (hot ? 0 : D_COLD);
	}
}

/*
 * An indirect call or jump that the interpreter has executed: expect it to go
 * to the same place again.  pad marks such an instruction, imm holds the
 * offset.  Jumps to somewhere near are the ones out of a table.
 */
static bool predict(struct x86_cpu *c, u64 home, s32 off, struct x86_insn *i)
{
	const struct x86_itarget *t = x86_itarget(home + off);
	s64 to = t->target - home;

	if (t->rip != home + off || !in_span(to))
		return false;
	if ((i->modrm >> 3 & 7) == 4 && i->base != BASE_RIP && to > off - 0x10000 && to < off + 0x10000) {
		/* but it may be a call through a small function, like qsort's: have the target here */
		add_target(c, home, to, 1 | 2 | D_CALL);
		return false;
	}
	i->pad = 1;
	i->imm = to;
	add_target(c, home, to, 1 | 2 | D_CALL);
	return true;
}

/*
 * After a computed jump: whatever is hot around it is a likely target, think
 * of the main loop of a language interpreter.
 */
static void add_neighbours(struct x86_cpu *c, u64 home, s32 off)
{
	s32 page = off & ~4095, o;
	int dir, n;

	for (dir = -1; dir <= 1; dir += 2) {
		for (n = dir > 0; n < 14; n++) {
			s32 pg = page + dir * n * 4096;
			const u8 *p = x86_walk_code(c, home + pg);
			struct x86_codepage *cp = p ? (void *)(unsigned long)x86_code_map[(unsigned long)p >> 12] : 0;
			const u32 *hot = cp ? cp->hot : 0;
			u32 any = 0;

			c->exc = 0;
			if (!cp)
				break;
			for (o = 0; o < 4096; o++)
				if (hot[o / 32] >> o % 32 & 1) {
					any++;
					if (n_leaders < 600)
						add_leader(c, home, pg + o, 1 | 2);
				} else if (!(o & 31) && !hot[o / 32]) {
					o += 31;
				}
			if (!any)
				break;
		}
	}
}

static void discover(struct x86_cpu *c, u64 home, s32 start)
{
	u32 d = 0, k, n_ind = 0, ind = 0;
	s32 indirect[8];

	n_leaders = w_head = w_tail = n_defer = 0;
	add_leader(c, home, start, 1 | 2);
	while (w_head < w_tail || d < n_defer || ind < n_ind) {
		s32 off;

		if (w_head == w_tail && ind < n_ind) {
			add_neighbours(c, home, indirect[ind++]);
			continue;
		}
		if (w_head == w_tail) {
			u32 kind = defer[d].kind;

			off = defer[d++].off;
			if (n_insns < (kind & D_COLD ? COLD_MAX : call_max))
				add_leader(c, home, off, kind & 3);
			continue;
		}
		off = work[w_head++];
		for (;;) {
			int k = decode_at(c, home, off);
			struct x86_insn *i;

			if (k < 0)
				break;
			i = &insns[k];
			off += i->len;
			if (!in_span(off))
				break;
			if (is_jcc(i->op)) {
				add_target(c, home, off + i->imm, 1);
				add_target(c, home, off, 1);
				break;
			}
			if (i->op == 0xe9 || i->op == 0xeb) {
				add_target(c, home, off + i->imm, 1);
				break;
			}
			if (i->op == 0xe8 || (i->op == 0xff && (i->modrm >> 3 & 7) == 2)) {
				add_target(c, home, off, 1 | 2);	/* the call returns here */
				if (i->op == 0xe8)
					add_target(c, home, off + i->imm, 1 | 2 | D_CALL);
				else
					predict(c, home, off - i->len, i);
				break;
			}
			if (i->op == M1(0x05)) {
				add_target(c, home, off, 1 | 2);
				break;
			}
			if (i->op == 0xff && (i->modrm >> 3 & 7) == 4 && !predict(c, home, off - i->len, i)) {
				for (k = 0; k < (int)n_ind; k++)
					if (indirect[k] >> 12 == off >> 12)
						break;
				if (k == (int)n_ind && n_ind < 8)
					indirect[n_ind++] = off;
			}
			if (x86_insn_ends_block(i))
				break;
			if (at(off) || elsewhere(off))	/* runs into known code */
				break;
		}
	}
	/* targets left out, but reached otherwise */
	for (k = 0; k < n_defer; k++)
		if (at(defer[k].off))
			add_leader(c, home, defer[k].off, defer[k].kind & 3);
}

static int find_block(s32 o)
{
	u32 lo = 0, hi = n_blk;

	while (lo < hi) {
		u32 mid = (lo + hi) / 2;

		if (blk[mid].off < o)
			lo = mid + 1;
		else
			hi = mid;
	}
	return lo < n_blk && blk[lo].off == o ? (int)lo : -1;
}

/* Blocks in address order out of the leaders. */
static void build_blocks(void)
{
	s32 last = -0x7fffffff;
	u32 b, k, j;

	n_blk = 0;
	for (j = 0; j < n_pages; j++) {
		s32 a, best = -1;

		for (k = 0; k < n_pages; k++)		/* the next page upwards */
			if (page_no[k] > last && (best < 0 || page_no[k] < page_no[best]))
				best = k;
		last = page_no[best];
		for (a = 0; a < 4096 && n_blk < MAX_BLOCKS; a++) {
			struct jblk *B;

			if (!leader_[best << 12 | a] || !at_[best << 12 | a])
				continue;
			B = &blk[n_blk++];
			__builtin_memset(B, 0, sizeof(*B));
			B->off = last * 4096 + a;
			B->entry = leader_[best << 12 | a] >> 1 & 1;
			B->loop_end = B->dispatch = B->pred = -1;
		}
	}
	/* the instructions of a block are not adjacent in insns[]; at[] links them */
	for (b = 0; b < n_blk; b++) {
		struct jblk *B = &blk[b];
		s32 off = B->off;

		B->taken = B->fall = -1;
		B->taken_off = B->fall_off = 0;
		B->n = 0;
		for (;;) {
			struct x86_insn *i = &insns[at(off) - 1];

			B->n++;
			off += i->len;
			if (is_jcc(i->op)) {
				B->taken_off = off + i->imm;
				B->fall_off = off;
				B->taken = B->fall = -2;
				break;
			}
			if (i->op == 0xe9 || i->op == 0xeb) {
				B->taken_off = off + i->imm;
				B->taken = -2;
				break;
			}
			if (x86_insn_ends_block(i))
				break;
			if (!in_span(off) || leader(off) || !at(off)) {
				B->fall_off = off;
				B->fall = -2;
				break;
			}
		}
		B->end = off;
	}
	for (b = 0; b < n_blk; b++) {
		struct jblk *B = &blk[b];

		for (k = 0; k < 2; k++) {
			s16 *s = k ? &B->fall : &B->taken;
			if (*s == -2)
				*s = find_block(k ? B->fall_off : B->taken_off);
		}
	}
}

/* Find the loops that can be wasm loops; the other back edges dispatch. */
static void find_loops(s32 start)
{
	static s16 end[MAX_BLOCKS], head[MAX_BLOCKS];
	static u16 entries[MAX_BLOCKS + 1];
	u32 b, m, pass, n_heads = 0;
	bool again;

	/* end[b]: the last block that jumps back to b */
	for (b = 0; b < n_blk; b++) {
		end[b] = -1;
		blk[b].loop_end = -1;
	}
	for (m = 0; m < n_blk; m++) {
		s16 s[2] = { blk[m].taken, blk[m].fall };

		for (b = 0; b < 2; b++)
			if (s[b] >= 0 && s[b] <= (s16)m)
				end[s[b]] = m;
	}
	for (b = 0; b < n_blk; b++)
		if (end[b] >= 0)
			head[n_heads++] = b;
	/*
	 * If the hot spot is inside a loop that has no other side entrance,
	 * enter at the head of the loop instead.
	 */
	for (pass = 0; pass < 2; pass++) {
		do {
			u32 h;

			again = false;
			for (b = m = 0; b < n_blk; b++) {
				entries[b] = m;
				m += blk[b].entry && !(pass == 0 && blk[b].off == start);
			}
			entries[n_blk] = m;
			for (h = 0; h < n_heads; h++) {
				s16 lo = head[h], hi = end[lo];
				bool ok = entries[hi + 1] == entries[lo + 1];

				for (m = 0; m < n_blk && ok; m++) {
					if (m == (u32)lo)
						m = hi;
					else if ((blk[m].taken > lo && blk[m].taken <= hi) || (blk[m].fall > lo && blk[m].fall <= hi))
						ok = false;
				}
				blk[lo].loop_end = ok ? hi : -1;
				if (!ok && !blk[lo].entry) {
					blk[lo].entry = 1;
					again = true;
				}
			}
		} while (again);
		if (pass == 0) {
			s32 best = -1;

			for (b = 0; b < n_blk; b++)
				if (blk[b].loop_end >= 0 && blk[b].off < start && blk[blk[b].loop_end].off >= start) {
					best = b;	/* outermost: the first one found */
					break;
				}
			if (best < 0)
				continue;
			for (b = 0; b < n_blk; b++)
				if (blk[b].off == start)
					blk[b].entry = 0;
			blk[best].entry = 1;
			return;
		}
	}
}

static void flag_liveness(void)
{
	bool again;
	int b, k;

	do {
		again = false;
		for (b = n_blk - 1; b >= 0; b--) {
			struct jblk *B = &blk[b];
			struct x86_insn *last;
			static u16 idx[MAX_INSNS];
			s32 off = B->off;
			u32 live = 0;

			for (k = 0; k < B->n; k++) {
				idx[k] = at(off) - 1;
				off += insns[idx[k]].len;
			}
			last = &insns[idx[B->n - 1]];
			if (is_jcc(last->op)) {
				live = (B->taken < 0 ? B_ALL : blk[B->taken].live_in) |
				       (B->fall < 0 ? B_ALL : blk[B->fall].live_in);
			} else if (last->op == 0xe9 || last->op == 0xeb) {
				live = B->taken < 0 ? B_ALL : blk[B->taken].live_in;
			} else if (x86_insn_ends_block(last)) {
				live = B_ALL;
			} else {
				live = B->fall < 0 ? B_ALL : blk[B->fall].live_in;
			}
			B->live_out = live;
			for (k = B->n - 1; k >= 0; k--) {
				u32 use, def;

				insns[idx[k]].aux = live;
				insn_flags(&insns[idx[k]], &use, &def);
				live = (live & ~def) | use;
			}
			if (live != B->live_in) {
				B->live_in = live;
				again = true;
			}
		}
	} while (again);
}

/* -------------------------------------------------------------- emission */

static void push_label(u32 type, s32 id)
{
	labels[J.depth].type = type;
	labels[J.depth].id = id;
	J.depth++;
}
/* Branch hints (section metadata.code.branch_hint): the next instruction is an "if" that is mostly true, or not. */
#define MAX_HINTS 16384
static u32 hints[MAX_HINTS], n_hints;		/* offset * 2 + likely */
static u8 *func_start;
void j_hint(u32 likely)
{
	if (n_hints < MAX_HINTS)
		hints[n_hints++] = (u32)(J.p - func_start) << 1 | likely;
}
u32 j_hints(void) { return n_hints; }
void j_hints_back(u32 n) { n_hints = n; }
void j_open(u8 op, u8 bt) { O(op); O(bt); push_label(LB_OTHER, 0); }
void j_end(void) { O(0x0b); J.depth--; }

static int find_label(u32 type, s32 id)
{
	int d;

	for (d = J.depth - 1; d >= 0; d--)
		if (labels[d].type == type && labels[d].id == id)
			return J.depth - 1 - d;
	return -1;
}
static void budget_sub(u32 cost)
{
	lget(L_BUD); c32(cost); O(I32_SUB); ltee(L_BUD);	/* stays on the stack */
}

static void count_event(u32 n)
{
#ifdef JIT_STATS
	extern u64 x86_stats[];

	c32(0); c32(0); O(I64_LOAD); O(3); ULEB((u32)(unsigned long)&x86_stats[n]); c64(1); O(I64_ADD);
	O(I64_STORE); O(3); ULEB((u32)(unsigned long)&x86_stats[n]);
#endif
}

/* Is L_RIP in the jump cache?  Leaves the entry's address in L_TI, a truth value on the stack. */
static void jc_lookup(void)
{
	lget(L_RIP); c64(12); O(I64_SHR_U); O(I32_WRAP); ltee(L_TI);
	lget(L_TI); c32(JC_PAGE_BITS); O(I32_SHR_U); O(I32_XOR); c32((1 << JC_PAGE_BITS) - 1); O(I32_AND); c32(JC_LOW_BITS); O(I32_SHL);
	lget(L_RIP); O(I32_WRAP); c32((1 << JC_LOW_BITS) - 1); O(I32_AND); O(I32_OR);
	lget(L_RIP); O(I32_WRAP); c32(9); O(I32_SHR_U); c32(7); O(I32_AND); O(I32_XOR);
	c32(4); O(I32_SHL); ltee(L_TI);
#define JCF(f) (X86 + offsetof(struct x86_cpu, jc) + offsetof(struct x86_jc, f))
	O(I64_LOAD); O(3); ULEB(JCF(rip)); lget(L_RIP); O(I64_EQ);
	lget(L_TI); O(I32_LOAD16_U); O(1); ULEB(JCF(gen)); ldx32(offsetof(struct x86_cpu, jc_gen)); O(I32_EQ); O(I32_AND);
}

static u32 region_page;
static struct x86_region *region;		/* address of the page[] of the region being made */
/* The home page if the address in a local belongs to the entry in L_NEXT. */
/* in L_NEXT at the exit: count this one, a bigger region would avoid it */
#define COUNT_IT 0x10000

static void home_of(u32 rip)
{
	lget(rip); c64(-4096); O(I64_AND);
	lget(L_NEXT); c32(ENTRY_BITS); O(I32_SHR_U); c32(2); O(I32_SHL); O(I64_LOAD32_S); O(2); ULEB(region_page);
	c64(12); O(I64_SHL); O(I64_SUB);
}

/*
 * Where indirect jumps and returns can go on within the region: a hash table
 * of its entries, by their distance from the home page.  Interpreters jump
 * like that for each of their instructions, so it has to be quick.  Entries
 * that find their place taken are left out: they are entered from outside.
 */
struct x86_way { s32 off; u32 dispatch; };
static u32 ways_mul, ways_shift;
#define WAY(off) ((u32)(off) * ways_mul >> ways_shift)

static void make_ways(struct x86_region *r)
{
	static const u32 muls[] = { 0x9e3779b1, 0x85ebca77, 0xc2b2ae3d, 0x27d4eb2f, 0x165667b1, 0xd3a2646d, 0xfd7046c5, 0xb55a4f09 };
	static u32 used[8192 / 32];
	u32 n = 0, b, k, lost, least = ~0u, bits;

	for (b = 0; b < n_blk; b++)
		n += blk[b].dispatch >= 0;
	for (bits = 4; 1u << bits < n * 4 && bits < 13; bits++)
		;
	ways_shift = 32 - bits;
	for (k = 0; k < sizeof(muls) / sizeof(*muls) && least; k++) {
		u32 keep = ways_mul;

		ways_mul = muls[k];
		__builtin_memset(used, 0, sizeof(used));
		for (lost = b = 0; b < n_blk; b++)
			if (blk[b].dispatch >= 0) {
				u32 w = WAY(blk[b].off);

				lost += used[w / 32] >> w % 32 & 1;
				used[w / 32] |= 1u << w % 32;
			}
		if (lost < least)
			least = lost;
		else
			ways_mul = keep;
	}
	r->n_ways = 1u << bits;
	r->ways = x86_alloc((r->n_ways + 2) * sizeof(struct x86_way));
	if (!r->ways)
		return;
	/* the first two are spare, see insns */
	for (k = 0; k < r->n_ways + 2; k++)
		r->ways[k] = (struct x86_way){ 1 << 30, 0 };	/* no code is that far away */
	for (b = 0; b < n_blk; b++)
		if (blk[b].dispatch >= 0) {
			struct x86_way *w = &r->ways[2 + WAY(blk[b].off)];

			if (w->off == 1 << 30)
				*w = (struct x86_way){ blk[b].off, blk[b].dispatch };
		}
}

/*
 * What happens at many places is there once per function, at the end of the
 * loop around everything (see emit_function()): less code for the engine, and
 * the time it takes to compile is what matters most here.
 */
#define NO_NOTE 0x40000000
void j_indirect(bool note)
{
	c32(note ? J.off : NO_NOTE); lset(L_FO);
	O(0x0c); ULEB(find_label(LB_INDIRECT, 0));
}
static void shared_indirect(void)
{
	lget(L_RIP); lget(L_PC0); O(I64_SUB); ltee(L_T); O(I32_WRAP); c32(ways_mul); O(I32_MUL); c32(ways_shift); O(I32_SHR_U); c32(3); O(I32_SHL);
	O(I64_LOAD); O(3); ULEB((u32)(unsigned long)(region->ways + 2)); ltee(L_A); O(I64_EXT32_S); lget(L_T); O(I64_EQ);
	budget_sub(8); c32(0); O(I32_GT_S); O(I32_AND);
	j_hint(1); IF();
	count_event(5);
	lget(L_A); c64(32); O(I64_SHR_U); O(I32_WRAP); lset(L_NEXT);
	O(0x0c); ULEB(find_label(LB_DISPATCH, 0));
	END();
	c32(0); lset(L_NEXT);
	lget(L_FO); c32(NO_NOTE); O(I32_NE);
	IF();					/* x86_note_target() */
	lget(L_PC0); lget(L_FO); O(I64_EXT_S); O(I64_ADD); ltee(L_T); c64(13); O(I64_SHR_U); lget(L_T); O(I64_XOR); O(I32_WRAP);
	c32(8191); O(I32_AND); c32(4); O(I32_SHL); ltee(L_TI);
	lget(L_T); O(I64_STORE); O(3); ULEB((u32)(unsigned long)x86_itargets);
	lget(L_TI); lget(L_RIP); O(I64_STORE); O(3); ULEB((u32)(unsigned long)x86_itargets + 8);
	c32(COUNT_IT); lset(L_NEXT);
	END();
	j_br_exit();
}

void j_return(void) { O(0x0c); ULEB(find_label(LB_RETURN, 0)); }
static void shared_return(void)
{
	lget(L_RIP); lget(L_RA); O(I64_EQ);
	budget_sub(4); c32(0); O(I32_GT_S); O(I32_AND);
	j_hint(1); IF();
	c64(0xdead0a72beef3001); lset(L_RA);	/* used up */
	lget(L_RN); lset(L_NEXT);
	O(0x0c); ULEB(find_label(LB_DISPATCH, 0));
	END();
	j_indirect(false);
}

#define NO_PAGE 0xdead0a72beef3000ULL
/* [address] -> [tag, host - guest], for the page of the stack */
static void stack_lookup(void)			/* body of a function: parameter 0, i32 local 1 */
{
	O(0x20); O(0); O(I32_WRAP); c32(8); O(I32_SHR_U); c32((TLB_SIZE - 1) << 4); O(I32_AND); O(0x22); O(1);
	O(I64_LOAD); O(3); ULEB(X86 + offsetof(struct x86_cpu, tlb_w));
	O(I32_WRAP); c32(1); O(I32_AND);
	/* no such page: stand-ins (a non-canonical address, scratch memory) keep the check simple */
	O(0x04); O(0x40);
	c64(NO_PAGE); c32(X86 + offsetof(struct x86_cpu, dummy) - (u32)NO_PAGE); O(0x0f);
	O(0x0b);
	O(0x20); O(1); O(I64_LOAD); O(3); ULEB(X86 + offsetof(struct x86_cpu, tlb_w));
	O(0x20); O(1); O(I32_LOAD); O(2); ULEB(X86 + offsetof(struct x86_cpu, tlb_w) + 8);
}
void j_stack_page(u32 addr)
{
	lget(addr); call(W_STACK); lset(L_SADD); lset(L_STAG);
}

void j_br_fault(void) { O(0x0c); ULEB(find_label(LB_FAULT, 0)); }
void j_br_exit(void) { O(0x0c); ULEB(find_label(LB_EXIT, 0)); }

/* rip = home + off; leave */
void j_exit_to(s32 off)
{
	c32(off); lset(L_FO);
	O(0x0c); ULEB(find_label(LB_LEAVE, 0));
}
/* L_FO is set; pops exc */
void j_br_if_fault(void) { O(0x0d); ULEB(find_label(LB_FAULT, 0)); }

static void budget_check(u32 cost, s32 target)
{
	c32(target); lset(L_FO);
	budget_sub(cost); c32(0); O(I32_LT_S);
	O(0x0d); ULEB(find_label(LB_LEAVE, 0));
}

static void jump(u32 b, s16 t, s32 off)
{
	int d;

	if (t < 0) {
		j_exit_to(off);
		return;
	}
	if (t > (s16)b) {
		d = find_label(LB_BLOCK, t);
		if (d >= 0) {
			O(0x0c); ULEB(d);
			return;
		}
	} else {
		if (find_label(LB_LOOP, t) >= 0) {
			budget_check((b - t + 1) * 6, off);
			O(0x0c); ULEB(find_label(LB_LOOP, t));
			return;
		}
	}
	if (blk[t].dispatch >= 0) {
		budget_check((t > (s16)b ? 1 : b - t + 1) * 6, off);
		c32(blk[t].dispatch); lset(L_NEXT);
		O(0x0c); ULEB(find_label(LB_DISPATCH, 0));
		return;
	}
	j_exit_to(off);
}

static u32 cur_blk;

void j_note_call(s32 ret)
{
	int b = find_block(ret);

	if (b < 0 || blk[b].dispatch < 0)
		return;
	lget(L_PC0); c64(ret); O(I64_ADD); lset(L_RA);
	c32(blk[b].dispatch); lset(L_RN);
}

/* The address is in L_A; go there directly if it is the expected one. */
void j_predicted(s32 off)
{
	if (find_block(off) < 0)
		return;
	lget(L_A); lget(L_PC0); c64(off); O(I64_ADD); O(I64_EQ);
	IF();
	j_goto(off);
	END();
}

void j_goto(s32 off)
{
	jump(cur_blk, find_block(off), off);
}

static void emit_block(u32 b)
{
	struct jblk *B = &blk[b];
	s32 off = B->off;
	u32 k;

	J.ended = false;
	J.yzero = 0;
	cur_blk = b;
	j_x87_start();
	J.zs = J.zd = J.zps = J.zpd = 0;
	if (B->pred >= 0 && B->pred < (s16)b) {
		J.kind = blk[B->pred].kind_out;
		J.lsz = blk[B->pred].lsz_out;
	} else {
		J.kind = -1;
	}
	for (k = 0; k < B->n; k++) {
		const struct x86_insn *i = &insns[at(off) - 1];

		J.i = i;
		J.off = off;
		J.next = off + i->len;
		J.live = i->aux;
		off += i->len;
		if (k == B->n - 1 && is_jcc(i->op)) {
			j_x87_flush();
			if (i->op >= 0xe0 && i->op <= 0xe3)
				j_loop_cond();
			else
				j_cond(i->op & 15);
			B->kind_out = J.kind;
			B->lsz_out = J.lsz;
			if (B->taken >= 0 && B->taken > (s16)b && find_label(LB_BLOCK, B->taken) >= 0) {
				O(0x0d); ULEB(find_label(LB_BLOCK, B->taken));
			} else {
				IF();
				jump(b, B->taken, B->taken_off);
				END();
			}
			if (B->fall != (s16)b + 1)
				jump(b, B->fall, B->fall_off);
			return;
		}
		if (i->op == 0xe9 || i->op == 0xeb) {
			j_x87_flush();
			B->kind_out = J.kind;
			B->lsz_out = J.lsz;
			if (B->taken != (s16)b + 1)
				jump(b, B->taken, B->taken_off);
			return;
		}
		j_insn();
		if (J.p > J.end - 4096)
			J.fail = true;
		if (J.fail)
			return;
		if (x86_insn_ends_block(i) || J.ended)
			return;		/* j_insn() left the region */
	}
	j_x87_flush();
	B->kind_out = J.kind;
	B->lsz_out = J.lsz;
	if (B->fall != (s16)b + 1)
		jump(b, B->fall, B->fall_off);
}

/* Emit blocks lo..hi; inside: this is the body of the loop at lo. */
static void emit_level(u32 lo, u32 hi, bool inside, bool top)
{
	u32 b, base = J.depth;
	static s16 stack[MAX_BLOCKS * 2 + 64];
	static u32 sp;
	u32 sp0 = sp;

	/* item heads, last one first */
	for (b = lo; b <= hi;) {
		if (blk[b].label && (b != lo || top)) {
			if (sp < sizeof(stack) / 2)
				stack[sp++] = b;
			else
				J.fail = true;
		}
		b = blk[b].loop_end >= 0 && !(inside && b == lo) ? blk[b].loop_end + 1 : b + 1;
	}
	for (b = sp; b-- > sp0;) {
		O(0x02); O(0x40);
		push_label(LB_BLOCK, stack[b]);
	}
	sp = sp0;
	if (top) {
		u32 n = 0, k;

		lget(L_NEXT);
		O(0x0e);
		for (b = 0; b < n_blk; b++)
			n += blk[b].dispatch >= 0;
		ULEB(n - 1);
		for (k = 0; k < n; k++)
			for (b = 0; b < n_blk; b++)
				if (blk[b].dispatch == (s16)k) {
					ULEB(find_label(LB_BLOCK, b));
					break;
				}
	}
	for (b = lo; b <= hi && !J.fail;) {
		if (J.depth > base && labels[J.depth - 1].type == LB_BLOCK && labels[J.depth - 1].id == (s16)b)
			j_end();
		if (blk[b].loop_end >= 0 && !(inside && b == lo)) {
			u32 e = blk[b].loop_end;

			O(0x03); O(0x40);
			push_label(LB_LOOP, b);
			emit_level(b, e, true, false);
			j_end();
			b = e + 1;
		} else {
			emit_block(b);
			b++;
		}
	}
}

static bool fz_mode(struct x86_cpu *c)	/* flush to zero, and round to nearest */
{
	return (c->fpu.mxcsr & 0xe000) == 0x8000;
}

static u32 main_type;		/* (entry, self), the last of the types */
static void emit_function(void)
{
	J.depth = 0;
	J.ended = false;
	push_label(LB_OTHER, 0);		/* the function itself */

	/* prologue */
	if (J.uses_fp) {
		ldx32(offsetof(struct x86_cpu, fpu.mxcsr)); c32(0xe040); O(I32_AND);
		if (J.fz)
			ltee(L_TI);
		j_hint(0); IF();
		if (J.fz) {
			lget(L_TI); c32(0xe000); O(I32_AND); c32(0x8000); O(I32_EQ);
			IF();
			j_fz_limits();
			ELSE();
		}
		c32((s32)(unsigned long)region); call(H_FPMODE);
		O(0x0f);
		if (J.fz)
			END();
		END();
	}
	lget(L_ENTRY); lset(L_NEXT);
	ldx64(offsetof(struct x86_cpu, rip)); lset(L_RIP); home_of(L_RIP); lset(L_PC0);
	lget(L_ENTRY); c32(ENTRY_MASK); O(I32_AND); lset(L_NEXT);
	j_reload();
	if (J.used >> RSP & 1)
		j_stack_page(L_R0 + RSP);
	c64(0xdead0a72beef3001); lset(L_RA);	/* no return address looks like that */
	budget_sub(10); O(DROP);
	count_event(4);
#ifdef JIT_STATS
	{
		extern u32 x86_entries[], x86_edges[], x86_last;
#define ADDR(x) ((u32)(unsigned long)(x))

		c32(0); O(I32_LOAD); O(2); ULEB(ADDR(&x86_last)); c32(511); O(I32_AND); c32(9); O(I32_SHL);
		lget(L_SELF); c32(511); O(I32_AND); O(I32_OR); c32(2); O(I32_SHL); ltee(L_TI);
		lget(L_TI); O(I32_LOAD); O(2); ULEB(ADDR(x86_edges)); c32(1); O(I32_ADD);
		O(I32_STORE); O(2); ULEB(ADDR(x86_edges));
		c32(0); lget(L_SELF); O(I32_STORE); O(2); ULEB(ADDR(&x86_last));
		lget(L_RIP); O(I32_WRAP); c32(0xfffff); O(I32_AND); c32(2); O(I32_SHL); ltee(L_TI);
		lget(L_TI); O(I32_LOAD); O(2); ULEB((u32)(unsigned long)x86_entries); c32(1); O(I32_ADD);
		O(I32_STORE); O(2); ULEB((u32)(unsigned long)x86_entries);
	}
#endif

	O(0x02); O(0x40);
	push_label(LB_EXIT, 0);
#define BLOCK(op, label) do { O(op); O(0x40); push_label(label, 0); } while (0)
	BLOCK(0x02, LB_FAULT);
	BLOCK(0x02, LB_LEAVE);
	BLOCK(0x03, LB_DISPATCH);
	BLOCK(0x02, LB_INDIRECT);
	BLOCK(0x02, LB_RETURN);
	emit_level(0, n_blk - 1, false, true);
	O(0x00);
	j_end();
	shared_return();
	j_end();
	shared_indirect();
	j_end();
	O(0x00);
	j_end();
	lget(L_PC0); lget(L_FO); O(I64_EXT_S); O(I64_ADD); lset(L_RIP);
	c32(COUNT_IT); lset(L_NEXT);
	j_br_exit();
	j_end();
	if (j_local_used[L_XD]) {		/* registers of the x87 */
		u32 k;

		lget(L_XD); O(I64_EQZ); O(I32_EQZ);
		IF();
		for (k = 0; k < 8; k++)
			if (j_local_used[L_F0 + k]) {
				c32(0); lget(L_F0 + k); O(F64_STORE); O(3); ULEB(X86 + offsetof(struct x86_cpu, xv[k]));
			}
		lget(L_XD); lget(L_FT); call(H_XFLUSH);
		END();
	}
	lget(L_PC0); lget(L_FO); O(I64_EXT_S); O(I64_ADD); lset(L_RIP);
	c32(-1); lset(L_NEXT);			/* do not chain */
	j_end();

	/* epilogue; continue with the next region right away if it is known */
	j_spill();
	stx64_begin(); lget(L_RIP); stx64_end(offsetof(struct x86_cpu, rip));
	lget(L_NEXT); c32(0); O(I32_GE_S);
	IF();
	if (region->chains) {
		u32 at = (u32)(unsigned long)&region->chains;

		lget(L_NEXT); c32(COUNT_IT); O(I32_EQ);
		IF();
		c32(0);
		c32(0); O(I32_LOAD); O(2); ULEB(at); c32(1); O(I32_SUB); ltee(L_T32);
		O(I32_STORE); O(2); ULEB(at);
		lget(L_T32); O(I32_EQZ);
		IF();
		c32(0); c32((s32)(unsigned long)region); O(I32_STORE); O(2); ULEB(X86 + offsetof(struct x86_cpu, reopt));
		O(0x0f);
		END();
		END();
	}
	lget(L_BUD); c32(0); O(I32_GT_S); jc_lookup(); O(I32_AND);
	IF();
	lget(L_TI); O(I32_LOAD16_U); O(1); ULEB(JCF(entry));
	lget(L_TI); O(I32_LOAD); O(2); ULEB(JCF(fn)); ltee(L_NEXT);
	lget(L_NEXT);
	O(0x13); ULEB(main_type); ULEB(0);	/* return_call_indirect */
	END();
	END();
	O(0x0b);
	J.depth--;
}

static void put_len5(u8 *p, u32 v)
{
	int k;

	for (k = 0; k < 5; k++, v >>= 7)
		p[k] = (v & 0x7f) | (k < 4 ? 0x80 : 0);
}

static u32 leb(u8 *p, u32 v)
{
	u32 n = 0;

	do
		p[n++] = (v & 127) | (v > 127 ? 128 : 0);
	while (v >>= 7);
	return n;
}
/* The hints are known when the code is there, but their section comes first. */
static void insert_hints(u8 *at, u32 func)
{
	static const char name[] = "metadata.code.branch_hint";
	static u8 buf[MAX_HINTS * 5 + 64];
	u8 *p = buf + 6;
	u32 k, n;

	if (!n_hints)
		return;
	*p++ = sizeof(name) - 1;
	for (k = 0; k < sizeof(name) - 1; k++)
		*p++ = name[k];
	*p++ = 1;
	p += leb(p, func);
	p += leb(p, n_hints);
	for (k = 0; k < n_hints; k++) {
		p += leb(p, hints[k] >> 1);
		*p++ = 1;
		*p++ = hints[k] & 1;
	}
	buf[0] = 0;
	put_len5(buf + 1, p - buf - 6);
	n = p - buf;
	if (J.p + n > J.end)
		return;
	__builtin_memmove(at + n, at, J.p - at);
	__builtin_memcpy(at, buf, n);
	J.p += n;
}

static void own_type(u8 t)
{
	if (t == 0x7b && !x86_simd)
		O(0x7e), O(0x7e);
	else
		O(t);
}
/* x86.scratch <-> the stack, or the parameters from 2 on */
static void scratch(bool st)
{
	u32 at = X86 + offsetof(struct x86_cpu, scratch), k;

	if (x86_simd) {
		c32(0);
		if (st)
			O(0x20), O(2);
		O(0xfd); ULEB(st ? 11 : 0); O(0); ULEB(at);
		return;
	}
	for (k = 0; k < 2; k++) {
		c32(0);
		if (st)
			O(0x20), O(2 + k);
		O(st ? I64_STORE : I64_LOAD); O(0); ULEB(at + k * 8);
	}
}
static u32 emit_module(void)
{
	/* types: 0 (i32); helpers follow */
	static const u8 head[] = { 0, 'a', 's', 'm', 1, 0, 0, 0 };
	static const struct { const char *name; u8 np, p[4], ret; } imp[] = {
		[H_LD]    = { "ld", 2, { 0x7e, 0x7f }, 0x7e },
		[H_ST]    = { "st", 3, { 0x7e, 0x7e, 0x7f }, 0 },
		[H_WPTR]  = { "wptr", 2, { 0x7e, 0x7f }, 0x7f },
		[H_LDV]   = { "ldv", 2, { 0x7e, 0x7f }, 0 },
		[H_STV]   = { "stv", 2, { 0x7e, 0x7f }, 0 },
		[H_EXEC]  = { "exec", 1, { 0x7f }, 0x7f },
		[H_COND]  = { "cond", 4, { 0x7f, 0x7e, 0x7e, 0x7f }, 0x7f },
		[H_FLAGS] = { "flags", 3, { 0x7f, 0x7e, 0x7e }, 0x7f },
		[H_NAN64] = { "nan64", 2, { 0x7e, 0x7e }, 0x7e },
		[H_NAN32] = { "nan32", 2, { 0x7f, 0x7f }, 0x7f },
		[H_REP]   = { "rep", 4, { 0x7e, 0x7e, 0x7e, 0x7f }, 0x7e },
		[H_FMA64] = { "fma64", 4, { 0x7e, 0x7e, 0x7e, 0x7f }, 0x7e },
		[H_FMA32] = { "fma32", 4, { 0x7f, 0x7f, 0x7f, 0x7f }, 0x7f },
		[H_BITS]  = { "bits", 3, { 0x7e, 0x7e, 0x7f }, 0x7e },
		[H_XA]    = { "xa", 4, { 0x7f, 0x7c, 0x7c, 0x7f }, 0x7c },
		[H_XLDR]  = { "xldr", 2, { 0x7f, 0x7f }, 0x7c },
		[H_XSTR]  = { "xstr", 2, { 0x7f, 0x7f }, 0 },
		[H_XCP]   = { "xcp", 1, { 0x7f }, 0 },
		[H_XLD]   = { "xld", 2, { 0x7e, 0x7f }, 0x7c },
		[H_XST]   = { "xst", 3, { 0x7e, 0x7f, 0x7c }, 0 },
		[H_XCMP]  = { "xcmp", 3, { 0x7f, 0x7c, 0x7c }, 0x7c },
		[H_XFLUSH] = { "xflush", 2, { 0x7e, 0x7f }, 0 },
		[H_FPMODE] = { "fpmode", 1, { 0x7f }, 0 },
	};
	/* own functions: parameters and results */
	static const struct { u8 np, p[3], nr, r[4]; } own[] = {
		[W_LD - H_NR]    = { 2, { 0x7e, 0x7f }, 2, { 0x7e, 0x7f } },
		[W_ST - H_NR]    = { 3, { 0x7e, 0x7e, 0x7f }, 1, { 0x7f } },
		[W_LDV - H_NR]   = { 2, { 0x7e, 0x7f }, 2, { 0x7b, 0x7f } },
		[W_STV - H_NR]   = { 3, { 0x7e, 0x7f, 0x7b }, 1, { 0x7f } },
		[W_LDS - H_NR]   = { 2, { 0x7e, 0x7f }, 4, { 0x7e, 0x7e, 0x7f, 0x7f } },
		[W_STS - H_NR]   = { 3, { 0x7e, 0x7e, 0x7f }, 3, { 0x7e, 0x7f, 0x7f } },
		[W_STACK - H_NR] = { 1, { 0x7e }, 2, { 0x7e, 0x7f } },
		[W_XA - H_NR]    = { 3, { 0x7f, 0x7c, 0x7c }, 2, { 0x7c, 0x7f } },
		[W_XLD - H_NR]   = { 2, { 0x7e, 0x7f }, 2, { 0x7c, 0x7f } },
		[W_XST - H_NR]   = { 3, { 0x7e, 0x7f, 0x7c }, 1, { 0x7f } },
		[W_XCMP - H_NR]  = { 3, { 0x7f, 0x7c, 0x7c }, 2, { 0x7c, 0x7f } },
	};
	u8 *len, *body, *flen, *fstart, *codesec;
	u32 k, j, n_imp = 0, n_own = 0, main;

	j_fn_used[H_LD] |= j_fn_used[W_LD] | j_fn_used[W_LDS];
	j_fn_used[H_ST] |= j_fn_used[W_ST] | j_fn_used[W_STS];
	j_fn_used[H_LDV] |= j_fn_used[W_LDV];
	j_fn_used[H_STV] |= j_fn_used[W_STV];
	j_fn_used[W_STACK] |= j_fn_used[W_LDS] | j_fn_used[W_STS];
	j_fn_used[H_XA] |= j_fn_used[W_XA];
	j_fn_used[H_XLD] |= j_fn_used[W_XLD];
	j_fn_used[H_XST] |= j_fn_used[W_XST];
	j_fn_used[H_XCMP] |= j_fn_used[W_XCMP];
	for (k = 0; k < F_NR; k++)
		if (j_fn_used[k])
			j_fn[k] = n_imp + n_own, ++*(k < H_NR ? &n_imp : &n_own);
	main = main_type = n_imp + n_own;

	J.p = code;
	J.end = code + sizeof(code);
	for (k = 0; k < sizeof(head); k++)
		O(head[k]);
#define SECTION(id) do { O(id); len = J.p; J.p += 5; body = J.p; } while (0)
#define SECTION_END() put_len5(len, J.p - body)
	SECTION(1);
	ULEB(main + 1);
	for (k = 0; k < F_NR; k++) {
		if (!j_fn_used[k])
			continue;
		O(0x60);
		if (k < H_NR) {
			ULEB(imp[k].np);
			for (j = 0; j < imp[k].np; j++)
				O(imp[k].p[j]);
			ULEB(imp[k].ret != 0);
			if (imp[k].ret)
				O(imp[k].ret);
		} else {
			bool two = !x86_simd;		/* i64 for a v128 */

			ULEB(own[k - H_NR].np + (two && k == W_STV));
			for (j = 0; j < own[k - H_NR].np; j++)
				own_type(own[k - H_NR].p[j]);
			ULEB(own[k - H_NR].nr + (two && k == W_LDV));
			for (j = 0; j < own[k - H_NR].nr; j++)
				own_type(own[k - H_NR].r[j]);
		}
	}
	O(0x60); ULEB(2); O(0x7f); O(0x7f); ULEB(0);
	SECTION_END();
	SECTION(2);
	ULEB(n_imp + 2);
	O(1); O('e'); O(1); O('m'); O(2); O(0); O(1);
	O(1); O('e'); O(1); O('t'); O(1); O(0x70); O(0); O(0);
	for (k = 0; k < H_NR; k++) {
		u32 l = __builtin_strlen(imp[k].name);

		if (!j_fn_used[k])
			continue;
		O(1); O('e');
		ULEB(l);
		for (j = 0; j < l; j++)
			O(imp[k].name[j]);
		O(0);
		ULEB(j_fn[k]);
	}
	SECTION_END();
	SECTION(3);
	ULEB(n_own + 1);
	for (k = n_imp; k <= main; k++)
		ULEB(k);
	SECTION_END();
	SECTION(7);
	ULEB(1); O(1); O('f'); O(0); ULEB(main);
	SECTION_END();
	codesec = J.p;
	SECTION(10);
	ULEB(n_own + 1);
	for (k = H_NR; k < F_NR; k++) {
		static const u8 of[] = { [W_LD - H_NR] = H_LD, [W_ST - H_NR] = H_ST, [W_LDV - H_NR] = H_LDV, [W_STV - H_NR] = H_STV, [W_LDS - H_NR] = H_LD, [W_STS - H_NR] = H_ST,
			[W_XA - H_NR] = H_XA, [W_XLD - H_NR] = H_XLD, [W_XST - H_NR] = H_XST, [W_XCMP - H_NR] = H_XCMP };

		if (!j_fn_used[k])
			continue;
		flen = J.p;
		J.p += 5;
		if (k == W_STACK) {
			ULEB(1); ULEB(1); O(TI32);
			stack_lookup();
		} else {
			ULEB(0);
			if (k == W_STV)
				scratch(true);
			for (j = 0; j < (k == W_STV ? 2 : own[k - H_NR].np); j++)
				O(0x20), O(j);
			if (k == W_XA)
				c32((s32)(unsigned long)region);
			call(of[k - H_NR]);
			if (k == W_LDV)
				scratch(false);
			if (k == W_LDS || k == W_STS) {
				O(0x20); O(0); call(W_STACK);
			}
			ldx32(offsetof(struct x86_cpu, exc));
		}
		O(0x0b);
		put_len5(flen, J.p - flen - 5);
	}
	flen = J.p;
	J.p += 5;
	func_start = fstart = J.p;
	n_hints = 0;
	{
		static const struct { u8 from, to, type; } g[] = {
			{ L_R0, L_CCOP, 0x7e }, { L_CCOP, L_X0, 0x7f }, { L_X0, L_FX, 0x7b }, { L_FX, L_GX, 0x7c }, { L_GX, N_LOCALS, 0x7d },
		};
		u32 next = L_R0;

		ULEB(5);
		for (k = 0; k < 5; k++) {
			u32 n0 = next;

			for (j = g[k].from; j < g[k].to; j++)
				if (j_local_used[j])
					j_local[j] = next, next += halves(j) ? 2 : 1;
			ULEB(next - n0); O(g[k].type == 0x7b && !x86_simd ? 0x7e : g[k].type);
		}
	}
	emit_function();
	put_len5(flen, J.p - fstart);
	SECTION_END();
	insert_hints(codesec, main);
	return J.p - code;
}

/* --------------------------------------------------------------- install */

static struct x86_codepage *cp_of(u32 pfn) { return (void *)(unsigned long)x86_code_map[pfn]; }

static void drop_region(struct x86_region *r)
{
	u32 k, b;

	for (k = 0; k < r->n_pages; k++) {
		struct x86_codepage *cp;
		struct x86_rlink **q, *l;

		cp = cp_of(r->pfn[k]);
		if (!cp)
			continue;
		for (q = &cp->regions; (l = *q); q = &l->next)
			if (l->region == r) {
				*q = l->next;
				x86_free(l, sizeof(*l));
				break;
			}
		for (b = 0; b < CP_BUCKETS; b++) {
			u32 *tp = &cp->bucket[b];
			struct x86_tb *t;

			while ((t = (struct x86_tb *)(unsigned long)*tp)) {
				if (TB_REGION(t) == r) {
					x86_jc_drop(&x86, (r->root & PG_MASK) + ((s64)r->page[k] << 12) + (t->off & 4095), r->slot);
					t->fn = 0;
					t->region = 0;
					t->hits = 0;
					if (!t->n) {
						*tp = t->next;
						x86_ward_tb(t);
						continue;
					}
				}
				tp = &t->next;
			}
		}
	}
	if (x86.reopt == (u32)(unsigned long)r)
		x86.reopt = 0;
	x86.drops++;
	x86_ward(0, 0, r->slot);
	x86_live_bytes -= r->bytes;
	x86_defer_free(r->insns, (r->n_insns + 1) * sizeof(struct x86_insn));
	x86_defer_free(r->ways, (r->n_ways + 2) * sizeof(struct x86_way));
	x86_defer_free(r, sizeof(*r));
}

/*
 * All of the region must be mapped here the way it was when it was
 * translated.  If not, exc is set (a page is missing), or the region is gone.
 */
bool x86_jit_check(struct x86_cpu *c, struct x86_tb *t, u64 rip)
{
	struct x86_region *r = TB_REGION(t);
	u32 k, me = t->entry >> ENTRY_BITS;

	for (k = 0; k < r->n_pages; k++) {
		const u8 *p;

		if (k == me)
			continue;
		if (cp_of(r->pfn[k]))
			cp_of(r->pfn[k])->used = true;
		p = x86_walk_code(c, (rip & PG_MASK) + ((s64)(r->page[k] - r->page[me]) << 12));
		if (!p && !c->no_prefault) {
			c->exc = EXIT_PREFAULT;
			return false;
		}
		c->exc = 0;
		if (!p || (unsigned long)p >> 12 != r->pfn[k]) {
			c->no_prefault = 0;
			drop_region(r);
			return false;
		}
	}
	return true;
}

void x86_jit_drop(struct x86_codepage *cp)
{
	while (cp->regions)
		drop_region(cp->regions->region);
}
static u32 region_slot(const struct x86_region *r, u32 pfn)
{
	u32 k;

	for (k = 0; k < r->n_pages && r->pfn[k] != pfn; k++)
		;
	return k;
}
void x86_jit_drop_range(struct x86_codepage *cp, const u32 *map)
{
	struct x86_rlink *l;
	u32 k, j;
again:
	for (l = cp->regions; l; l = l->next)
		for (j = 0; j < l->region->n_pages; j++)	/* a page can be there twice */
			if (l->region->pfn[j] == cp->pfn)
				for (k = 0; k < CHUNKS / 32; k++)
					if (l->region->map[j][k] & map[k]) {
						drop_region(l->region);
						goto again;
					}
}
void x86_jit_map(struct x86_codepage *cp)
{
	struct x86_rlink *l;
	u32 k, j;

	for (l = cp->regions; l; l = l->next)
		for (j = region_slot(l->region, cp->pfn); j < l->region->n_pages; j++)
			if (l->region->pfn[j] == cp->pfn)
				for (k = 0; k < CHUNKS / 32; k++)
					cp->map[k] |= l->region->map[j][k];
}

/*
 * The engine takes long to optimize big functions, and most code is not worth
 * the wait: 800 instructions beat 6000 by a quarter on compilers and
 * interpreters, 200 are too few again.  The exceptions are loops that do not
 * fit; those show up after some generations.
 */
unsigned int x86_jit_insns = 800;
static u32 next_gen;
static bool next_fz;
void x86_jit_compile(struct x86_cpu *c, struct x86_codepage *cp, struct x86_tb *tb, u64 rip)
{
	struct x86_region *r;
	u64 home = rip & PG_MASK;
	s32 start = rip & 4095;
	struct x86_region *orphans[64];
	bool foreign[NPAGES];
	u32 k, b, n, len, n_orphans = 0;

	/* whatever happens, do not try again soon */
	tb->hits = 0;
	if (tb->flags & TBF_TRIED)
		tb->flags |= TBF_NOJIT;
	tb->flags |= TBF_TRIED;

	J.m32 = x86_is32(rip);
	first_try = !next_gen;
	root_pfn = cp->pfn;
	insn_limit = next_gen < 3 ? x86_jit_insns : x86_jit_insns < MAX_INSNS / 6 ? x86_jit_insns * 6 : MAX_INSNS;
again:
	call_max = insn_limit / 8 * 7 < CALL_MAX ? insn_limit / 8 * 7 : CALL_MAX;
	n_insns = n_pages = last_page = 0;
	discover(c, home, start);
	if (!n_insns)
		return;
	build_blocks();
	if (!n_blk)
		return;
	if (n_blk == MAX_BLOCKS && insn_limit > 200) {
		insn_limit = n_insns / 4 * 3;
		goto again;
	}
	/* second attempt: insist on this entry */
	find_loops(tb->flags & TBF_NOJIT ? -1 << 30 : start);
	flag_liveness();

	/* entries, labels, predecessors */
	for (b = n = 0; b < n_blk; b++) {
		struct jblk *B = &blk[b];

		if (B->entry && n < MAX_ENTRIES)
			B->dispatch = n++;
		B->label = B->entry;
	}
	if (!n)
		return;
	for (b = 0; b < n_blk; b++) {
		s16 s[2] = { blk[b].taken, blk[b].fall };

		for (k = 0; k < 2; k++) {
			if (s[k] < 0)
				continue;
			if (s[k] > (s16)b)
				blk[s[k]].label = 1;
			blk[s[k]].pred = blk[s[k]].pred == -1 && !blk[s[k]].entry ? (s16)b : -2;
		}
	}
	for (b = 0; b < n_blk; b++) {		/* direct calls get there as well, see j_goto() */
		s32 off = blk[b].off;
		const struct x86_insn *i = 0;

		for (k = 0; k < blk[b].n; k++) {
			i = &insns[at(off) - 1];
			off += i->len;
		}
		if (i && (i->op == 0xe8 || i->pad)) {
			s32 t = find_block(i->pad ? i->imm : off + i->imm);

			if (t >= 0)
				blk[t].pred = -2;
		}
	}

	r = x86_alloc(sizeof(*r));
	if (!r)
		return;
	__builtin_memset(r, 0, sizeof(*r));
	r->n_insns = n_insns;
	r->insns = x86_alloc((n_insns + 1) * sizeof(struct x86_insn));
	if (!r->insns) {
		x86_free(r, sizeof(*r));
		return;
	}

	/* twice: the first pass only finds out which registers are used */
	J.fail = false;
	J.uses_fp = false;
	J.lazy = false;
	J.x87pc = c->fpu.fcw >> 8 & 3;
	J.fz = next_fz || fz_mode(c);
	J.frame = false;
	for (k = 0; k < n_insns; k++)
		if (insns[k].op == 0xc9 || (insns[k].op == 0x89 && insns[k].modrm == 0xe5) || (insns[k].op == 0x8b && insns[k].modrm == 0xec))
			J.frame = true;
	J.insns = (u32)(unsigned long)(r->insns + 1);
	make_ways(r);
	if (!r->ways)
		goto fail;
	J.insn0 = insns;
	region_page = (u32)(unsigned long)r->page;
	region = r;
	r->root = rip;
	r->gen = next_gen;
	r->fpu_mode = 0;
	r->fz = J.fz;
	r->chains = next_gen < 5 ? REOPT_AFTER << 2 * next_gen : 0;
	J.used = J.written = J.xused = J.xwritten = J.yused = J.ywritten = 0;
	for (k = 0; k < N_LOCALS; k++) {
		j_local[k] = k;
		j_local_used[k] = 0;
	}
	for (k = 0; k < F_NR; k++)
		j_fn[k] = j_fn_used[k] = 0;
	emit_module();
	j_local_used[L_TI] = j_local_used[L_STAG] = j_local_used[L_SADD] = j_fn_used[W_STACK] = 1;	/* prologue of the second pass */
	if (J.uses_fp) {
		j_fn_used[H_FPMODE] = 1;
		if (J.fz)
			j_local_used[L_ZO] = j_local_used[L_ZR] = j_local_used[L_YO] = j_local_used[L_YR] = 1;
	}
	len = J.fail ? 0 : emit_module();
	if (J.fail || !len)
		goto fail;
	__builtin_memcpy(r->insns + 1, insns, n_insns * sizeof(struct x86_insn));
	r->slot = x86_jit_install(code, len);
	if (!r->slot)
		goto fail;
	r->bytes = len;
	x86_live_bytes += len;

	r->n_pages = n_pages;
	for (k = 0; k < n_pages; k++) {
		struct x86_rlink *l = x86_alloc(sizeof(*l));

		r->pfn[k] = page_pfn[k];
		r->page[k] = page_no[k];
		if (!l)
			continue;	/* unlikely; the region is dropped with its other pages */
		l->region = r;
		l->next = cp_of(page_pfn[k])->regions;
		cp_of(page_pfn[k])->regions = l;
	}
	for (k = 0; k < n_pages; k++) {
		u32 o;

		for (o = 0; o < 4096; o++)
			if (at_[k << 12 | o]) {
				u32 end = o + insns[at_[k << 12 | o] - 1].len;
				int q = end > 4096 ? slot_of((page_no[k] + 1) * 4096) : -1;

				x86_map_add(r->map[k], o, end < 4096 ? end : 4096);
				if (q >= 0)
					x86_map_add(r->map[q], 0, end - 4096);
			}
	}
	for (k = 0; k < n_pages; k++)
		for (b = 0; b < CHUNKS / 32; b++)
			cp_of(page_pfn[k])->map[b] |= r->map[k][b];
	/*
	 * Other programs use the same library without this one: only code of
	 * the same file is entered from outside.
	 */
	for (k = 0; k < n_pages; k++)
		foreign[k] = !x86_same_image(page_pfn[k], cp->pfn);
	for (b = 0; b < n_blk; b++) {
		struct jblk *B = &blk[b];
		struct x86_codepage *p;
		struct x86_tb *t;

		if (B->dispatch < 0 || foreign[slot_of(B->off)])
			continue;
		p = cp_of(page_pfn[slot_of(B->off)]);
		t = x86_find_tb(p, (B->off & 4095) | J.m32 << 12);
		if (!t) {
			u32 h = (B->off & 4095) | J.m32 << 12;

			t = x86_new_tb(0, 0, h);
			if (!t)
				continue;
			h = (h ^ h >> 6) & (CP_BUCKETS - 1);
			t->next = p->bucket[h];
			p->bucket[h] = (u32)(unsigned long)t;
		}
		/*
		 * The newest region wins: it was made knowing more hot code, and
		 * its calls return into itself this way.
		 */
		if (t->region && !--TB_REGION(t)->owned && n_orphans < 64)
			orphans[n_orphans++] = TB_REGION(t);
		t->fn = r->slot;
		t->region = (u32)(unsigned long)r;
		t->entry = B->dispatch | slot_of(B->off) << ENTRY_BITS;
		r->owned++;
		x86_jc_replace(c, home + B->off, t->fn, t->entry);
	}
	for (k = 0; k < n_orphans; k++)
		drop_region(orphans[k]);
	if (tb->fn)
		tb->flags = 0;
	JLOG("%llx: slot %u, %u insns %u pages %u blocks, len %u, entry %x, orphans %u\n", rip, r->slot, n_insns, n_pages, n_blk, len, tb->fn ? tb->entry : 0xffff, n_orphans);
	return;
fail:
	JLOG("%llx: failed %d, %u insns\n", rip, J.fail, n_insns);
	x86_free(r->insns, (n_insns + 1) * sizeof(struct x86_insn));
	if (r->ways)
		x86_free(r->ways, (r->n_ways + 2) * sizeof(struct x86_way));
	x86_free(r, sizeof(*r));
	if (J.fail && insn_limit > 200) {
		insn_limit = n_insns / 2;
		goto again;
	}
}

/*
 * A region keeps leaving for others: more has become hot since it was made,
 * or indirect calls go elsewhere now.  Make a new one from the same start.
 */
void x86_jit_reopt(struct x86_cpu *c)
{
	struct x86_region *r = (void *)(unsigned long)c->reopt;
	const u8 *p;
	struct x86_codepage *cp;
	struct x86_tb *t;
	u32 k;

	if (c->exc)			/* first things first */
		return;
	p = x86_walk_code(c, r->root);
	c->reopt = 0;
	c->exc = 0;
	for (k = 0; k < r->n_pages; k++)
		if (!r->page[k])
			break;
	if (!p || k == r->n_pages || (unsigned long)p >> 12 != r->pfn[k])
		return;
	cp = cp_of(r->pfn[k]);
	t = cp ? x86_find_tb(cp, x86_rip_off(r->root)) : 0;
	if (!t)
		return;
	next_gen = r->gen + 1;
	next_fz = r->fz;
	x86_jit_compile(c, cp, t, r->root);
	next_gen = 0;
	next_fz = false;
}

/*
 * Translated when the x87 rounded to another precision than now, which makes
 * it slow.  Programs set it once, or never, and Direct3D does; so once more.
 */
static void other_mode(struct x86_cpu *c, struct x86_region *r, u32 often)
{
	if (++r->fpu_mode % often == 0 && r->gen < 8)
		c->reopt = (u32)(unsigned long)r;
}
void x86_jit_fpu_mode(struct x86_cpu *c, u32 region)
{
	other_mode(c, (void *)(unsigned long)region, REOPT_AFTER / 20 + 1);
}
/*
 * A region with SSE arithmetic has been entered in a mode that its code does
 * not know.  Rounding in other directions is left to the interpreter; flushing
 * to zero, as audio and graphics do and all of a program built with
 * -ffast-math, is worth a translation that knows it.
 */
#ifdef __wasm__
__attribute__((export_name("x86_jh_fpmode"), used))
#endif
void x86_jh_fpmode(u32 region)
{
	x86.exc = EXIT_STEP;
	if (fz_mode(&x86))
		other_mode(&x86, (void *)(unsigned long)region, 8);
}
