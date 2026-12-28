// SPDX-License-Identifier: GPL-2.0
/* What the emulator needs from the kernel. */
#include <linux/mm.h>
#include <linux/random.h>
#include <linux/sched/task.h>
#include <linux/seq_file.h>
#include <linux/slab.h>
#include <linux/vmalloc.h>
#include <asm/wasm.h>
#include "x86cpu.h"

void *x86_alloc(u32 size) { return kvmalloc(size, GFP_ATOMIC | __GFP_NOWARN); }
void x86_free(void *p, u32 size) { kvfree(p); }
u64 x86_rdtsc(void) { return (u64)(host_now_ms() * 1e6); }
u64 x86_random(void) { return get_random_u64(); }
u32 x86_jit_install(const u8 *code, u32 len) { return host_jit_compile(A32(code), len, 0); }
void x86_jit_uninstall(u32 slot) { host_jit_free(slot); }
void x86_jit_retire(u32 slot) { host_jit_retire(slot); }

/* The machine may have been saved on another computer. */
void x86_ask_simd(void)
{
	extern u32 x86_simd, x86_fused;
	u32 v = host_simd();

	x86_simd = v & 1;
	x86_fused = v & 2;
}
static int __init simd_setup(void)
{
	x86_ask_simd();
	return 0;
}
early_initcall(simd_setup);

/* vesper.cpu=v3: tell all programs that there is AVX, not only those that "v3" starts */
bool x86_v3(void) { return current->thread.v3; }
static int __init cpu_setup(char *s)
{
	init_task.thread.v3 = !strcmp(s, "v3");	/* what is forked and started from there keeps it */
	return 1;
}
__setup("vesper.cpu=", cpu_setup);

/* jit=N[,M[,L]]: translate blocks after N executions, along with those that ran M times, at most L instructions together; 0: never */
static int __init jit_setup(char *s)
{
	extern unsigned int x86_jit_threshold, x86_jit_warm, x86_jit_insns;
	int v[4];

	get_options(s, 4, v);
	if (v[0] >= 1) {
		x86_jit_enabled = v[1] > 0;
		x86_jit_threshold = v[1];
		x86_jit_warm = v[0] > 1 ? v[2] : max(v[1] / 10, 1);
		if (v[0] > 2)
			x86_jit_insns = clamp(v[3], 50, 6000);
	}
	return 1;
}
__setup("jit=", jit_setup);

/* codepages=N: remember the code of that many pages, see x86_max_code_pages */
static int __init codepages_setup(char *s)
{
	extern unsigned long x86_max_code_pages;

	x86_max_code_pages = simple_strtoul(s, NULL, 0);
	return 1;
}
__setup("codepages=", codepages_setup);

/* Pages of the same file are at the same distance in every process. */
bool x86_same_image(u32 a, u32 b)
{
	return a == b || (pfn_valid(a) && pfn_valid(b) && page_folio(pfn_to_page(a))->mapping &&
			  page_folio(pfn_to_page(a))->mapping == page_folio(pfn_to_page(b))->mapping);
}
