/*
 * One x86_64 program in Node.js without a kernel, to measure and look at translated code; user.js has the system calls.
 */
#include "insn.h"
#define memcpy __builtin_memcpy
#define memset __builtin_memset
#define EXPORT(n) __attribute__((export_name(#n), used)) n
#define ENV(n) __attribute__((import_module("env"), import_name(#n)))

extern u32 ENV(jit) js_jit(const u8 *p, u32 n);
extern void ENV(unjit) js_unjit(u32 slot);
extern void ENV(retire) js_retire(u32 slot);
extern u32 ENV(sys) js_sys(void);		/* 0: the program has ended */
extern void ENV(fault) js_fault(u32 why);
extern double ENV(now) js_now(void);

void *memcpy_(void *d, const void *s, u32 n) __asm__("memcpy");
void *memcpy_(void *d, const void *s, u32 n) { u8 *a = d; const u8 *b = s; while (n--) *a++ = *b++; return d; }
void *memset_(void *d, int c, u32 n) __asm__("memset");
void *memset_(void *d, int c, u32 n) { u8 *a = d; while (n--) *a++ = c; return d; }
void *memmove_(void *d, const void *s, u32 n) __asm__("memmove");
void *memmove_(void *d, const void *s, u32 n) { u8 *a = d; const u8 *b = s; if (a < b) while (n--) *a++ = *b++; else while (n--) a[n] = b[n]; return d; }
u32 strlen_(const char *s) __asm__("strlen");
u32 strlen_(const char *s) { u32 n = 0; while (s[n]) n++; return n; }
int memcmp_(const void *a, const void *b, u32 n) __asm__("memcmp");
int memcmp_(const void *a, const void *b, u32 n) { const u8 *x = a, *y = b; for (; n--; x++, y++) if (*x != *y) return *x - *y; return 0; }

struct x86_cpu x86;
#define PAGES 0x100000u
static u32 cmap[PAGES];
static u16 image[PAGES];			/* which file a page is from */
u32 *x86_code_map = cmap;
static u32 *dir[1 << 19];			/* address >> 28 -> 65536 entries: host page | PF_* that is allowed, 8: there on demand */
static u32 brk_, free_page;

static void *more(u32 n)
{
	u32 p = brk_;

	brk_ += n;
	while (brk_ > __builtin_wasm_memory_size(0) << 16)
		if (__builtin_wasm_memory_grow(0, 1024) == ~0ul)
			__builtin_trap();
	return (void *)p;
}
static void *page(void)
{
	void *p = (void *)free_page;

	if (p) {
		free_page = *(u32 *)p;
		memset(p, 0, 4096);
		return p;
	}
	brk_ = brk_ + 4095 & -4096u;
	return more(4096);
}
static u32 *pte(u64 va, bool make)
{
	u32 **d;

	if (va >> 47)
		return 0;
	d = &dir[va >> 28];
	if (!*d) {
		if (!make)
			return 0;
		*d = more(65536 * 4);
	}
	return &(*d)[va >> 12 & 65535];
}
/* prot: 1 read, 2 write, 4 execute, 0: gone.  keep: only the protection changes */
void EXPORT(map)(double at, double len, u32 prot, u32 keep);
void EXPORT(map)(double at, double len, u32 prot, u32 keep)
{
	u64 va = at, end = va + (u64)len;

	x86_tlb_flush_range(&x86, va, end);
	for (; va < end; va += 4096) {
		u32 *p = pte(va, prot || keep);

		if (!p)
			continue;
		if (keep) {
			if (*p)
				*p = (*p & ~7) | prot;
			continue;
		}
		if (*p >> 12) {
			if (cmap[*p >> 12])
				x86_code_flush_page(*p >> 12);
			*(u32 *)(*p & ~4095u) = free_page;
			free_page = *p & ~4095u;
		}
		*p = prot ? 8 | prot : 0;
	}
}
/* host address for the system calls; img marks pages of a file */
u32 EXPORT(at)(double va, u32 img);
u32 EXPORT(at)(double v, u32 img)
{
	u64 va = v;
	u32 *p = pte(va, false);

	if (!p || !*p)
		return 0;
	if (!(*p >> 12))
		*p |= (u32)page();
	if (img)
		image[*p >> 12] = img;
	return (*p & ~4095u) + (va & 4095);
}
void *x86_walk(struct x86_cpu *c, u64 va, u32 acc)
{
	u64 pg = va & PG_MASK;
	u32 *p = pte(va, false), h;
	struct x86_tlbe *t;

	if (!p || !(*p & (acc & PF_WRITE ? 2 : acc & PF_INSTR ? 4 : 1))) {
		c->cr2 = va;
		c->err = acc;
		c->exc = EXIT_PF;
		return 0;
	}
	if (!(*p >> 12))
		*p |= (u32)page();
	h = *p & ~4095u;
	if (acc & PF_WRITE && x86_code_map[h >> 12] && x86_code_write(c, h >> 12, va & 4095))
		return (void *)(h + (va & 4095));
	t = acc & PF_INSTR ? &c->tlb_x[(va >> 12) & (TLB_SIZE / 4 - 1)] :
	    acc & PF_WRITE ? &c->tlb_w[(va >> 12) & (TLB_SIZE - 1)] : &c->tlb_r[(va >> 12) & (TLB_SIZE - 1)];
	if (acc & PF_INSTR)
		x86_note_code(c, va);
	t->tag = pg;
	t->add = (u64)h - pg;
	return (void *)(h + (va & 4095));
}

/* the emulator's memory, by powers of two */
static void *freel[32];
void *x86_alloc(u32 n)
{
	u32 k = n <= 16 ? 4 : 32 - __builtin_clz(n - 1);
	void *p = freel[k];

	if (p) {
		freel[k] = *(void **)p;
		return p;
	}
	return more(1u << k);
}
void x86_free(void *p, u32 n)
{
	u32 k = n <= 16 ? 4 : 32 - __builtin_clz(n - 1);

	*(void **)p = freel[k];
	freel[k] = p;
}
bool x86_same_image(u32 a, u32 b) { return a == b || (image[a] && image[a] == image[b]); }
u64 x86_rdtsc(void) { return js_now() * 1e6; }
u64 x86_random(void) { return js_now() * 0x9e3779b97f4a7c15p0; }
u32 x86_jit_install(const u8 *code, u32 len) { return js_jit(code, len); }
void x86_jit_uninstall(u32 s) { js_unjit(s); }
void x86_jit_retire(u32 s) { js_retire(s); }
int _printk(const char *f, ...) { return 0; }

u32 EXPORT(cpu)(void);
u32 EXPORT(cpu)(void) { return (u32)&x86; }
void EXPORT(init)(u32 threshold, u32 insns);
void EXPORT(init)(u32 threshold, u32 insns)
{
	extern u8 __heap_base;
	extern unsigned int x86_jit_threshold, x86_jit_warm, x86_jit_insns;
	extern unsigned long x86_max_code_pages;

	brk_ = (u32)&__heap_base;
	x86_max_code_pages = 100000;
	if (threshold)
		x86_jit_threshold = threshold, x86_jit_warm = threshold / 20 + 1;
	if (insns)
		x86_jit_insns = insns;
	x86_init();
}
void EXPORT(run)(void);
void EXPORT(run)(void)
{
	for (;;) {
		int e;

		x86.budget = 2000000;
		e = x86_run(&x86);
		if (e == EXIT_BUDGET)
			continue;
		if (e == EXIT_PREFAULT) {
			x86.no_prefault = 1;
			continue;
		}
		x86.no_prefault = 0;
		if (e == EXIT_SYSCALL) {
			if (!js_sys())
				return;
			continue;
		}
		js_fault(e);
		return;
	}
}
