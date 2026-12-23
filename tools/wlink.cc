// wlink - final linker for the WebAssembly Linux kernel.
//
// wasm-ld knows nothing about linker scripts, but the kernel cannot live
// without them: initcalls, parameters, sched classes and a hundred other
// tables are arrays assembled from sections, delimited by symbols that only
// the linker can define.  wlink takes the single relocatable object made by
// `wasm-ld -r`, lays its data segments out according to the table below
// (the moral equivalent of vmlinux.lds), garbage-collects unreachable
// functions and data, applies relocations and writes an executable module.
//
//   wlink vmlinux.o -o vmlinux.wasm [--map file]
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cstdarg>
#include <fnmatch.h>
#include <map>
#include <set>
#include <string>
#include <unordered_map>
#include <vector>
#include <algorithm>
using namespace std;
typedef uint8_t u8; typedef uint32_t u32; typedef uint64_t u64; typedef int64_t s64;
typedef vector<u8> Buf;

[[noreturn]] static void die(const char *f, ...) { va_list a; va_start(a, f); fprintf(stderr, "wlink: "); vfprintf(stderr, f, a); fprintf(stderr, "\n"); exit(1); }

struct Rd {
	const u8 *p, *e;
	u64 u() { u64 r = 0; int s = 0; u8 b; do { b = *p++; r |= (u64)(b & 127) << s; s += 7; } while (b & 128); return r; }
	s64 s() { s64 r = 0; int s = 0; u8 b; do { b = *p++; r |= (s64)(b & 127) << s; s += 7; } while (b & 128); if (s < 64 && (b & 64)) r |= -1LL << s; return r; }
	string str() { u64 n = u(); string x((const char *)p, n); p += n; return x; }
	bool eof() { return p >= e; }
};
static void wu(Buf &b, u64 v) { do { u8 c = v & 127; v >>= 7; b.push_back(c | (v ? 128 : 0)); } while (v); }
static void wsl(Buf &b, s64 v) { for (;;) { u8 c = v & 127; v >>= 7; if ((v == 0 && !(c & 64)) || (v == -1 && (c & 64))) { b.push_back(c); return; } b.push_back(c | 128); } }
static void wstr(Buf &b, const string &s) { wu(b, s.size()); b.insert(b.end(), s.begin(), s.end()); }
static void app(Buf &b, const Buf &c) { b.insert(b.end(), c.begin(), c.end()); }
static void pad_leb(u8 *p, u64 v, int n) { for (int i = 0; i < n; i++, v >>= 7) p[i] = (v & 127) | (i < n - 1 ? 128 : 0); }
static void pad_sleb(u8 *p, s64 v, int n) { for (int i = 0; i < n; i++, v >>= 7) p[i] = (v & 127) | (i < n - 1 ? 128 : 0); }

enum { K_FUNC, K_DATA, K_GLOBAL, K_SECTION, K_TAG, K_TABLE };
enum { F_WEAK = 1, F_LOCAL = 2, F_UNDEF = 0x10, F_EXPORTED = 0x20, F_EXPLICIT = 0x40, F_NOSTRIP = 0x80 };
struct Reloc { u32 type, off, sym; s64 add; };
struct Sym { u8 kind; u32 flags; string name; u32 index = 0; u64 off = 0, size = 0; };
struct Func { u32 type; const u8 *body; u32 size, coff; vector<Reloc> rel; bool live = false; int out = -1; string name; string imp_mod, imp_name; bool is_import = false, stub = false; int slot = 0; };
struct Seg { string name; u32 align; const u8 *data; u32 size, doff; vector<Reloc> rel; bool live = false; u64 addr = 0; bool bss = false; bool placed = false; };

static vector<Func> funcs; static vector<Seg> segs; static vector<Sym> syms;
static unordered_map<string, u64> defs;		// linker-defined symbols
static unordered_map<string, int> glob;		// defined global data/func symbols by name

// ---------------------------------------------------------------- layout
// Each line: section patterns in order, with symbols to define at both ends.
// "K" keeps contents even if nothing references them.  "@n" aligns.
struct Rule { const char *start, *end; const char *pats; bool keep; u32 align; bool sort; };
static const Rule rules[] = {
	{ "_sdata_ro", "", "", false, 4096 },
	{ "__start_rodata", "", ".rodata* .rodata.*", false, 64 },
	{ "__sched_class_highest", "", "__stop_sched_class", true, 32 },
	{ "", "", "__dl_sched_class", true, 0 }, { "", "", "__rt_sched_class", true, 0 },
	{ "", "", "__ext_sched_class", true, 0 }, { "", "", "__fair_sched_class", true, 0 },
	{ "", "__sched_class_lowest", "__idle_sched_class", true, 0 },
	{ "__start___param", "__stop___param", "__param", true, 8 },
	{ "__start___modver", "__stop___modver", "__modver", true, 8 },
	{ "__start___tracepoints_ptrs", "__stop___tracepoints_ptrs", "__tracepoints_ptrs", true, 8 },
	{ "", "", "__tracepoints __tracepoints_strings", false, 64 },
	{ "__start_pci_fixups_early", "__end_pci_fixups_early", ".pci_fixup_early", true, 8 },
	{ "__start___ex_table", "__stop___ex_table", "__ex_table", true, 8 },
	{ "__start_notes", "__stop_notes", ".note.*", true, 4 },
	{ "__start_BTF", "__stop_BTF", ".BTF", true, 4 },
	{ "", "", ".BTF_ids*", false, 4 },
	{ "", "__end_rodata", "", false, 4096 },
	{ "_sdata", "", "", false, 4096 },
	{ "__start_init_stack init_thread_union init_stack", "__end_init_stack", ".data..init_thread_info", true, 0x4000 },	// + THREAD_SIZE
	{ "", "", ".data..init_task", false, 64 },
	{ "", "", ".data..page_aligned", false, 4096 },
	{ "__nosave_begin", "__nosave_end", ".data..nosave", false, 4096 },
	{ "__start_ro_after_init", "__end_ro_after_init", ".data..ro_after_init*", false, 64 },
	{ "__start_once", "__end_once", ".data..once", false, 8 },
	{ "__start___verbose", "__stop___verbose", "__dyndbg", true, 8 },
	{ "", "", ".data..cacheline_aligned* .data..read_mostly* .data..shared_aligned* .data..percpu*", false, 64 },
	{ "", "_edata", ".data* .ref.data* .sdata* .tdata* .cpuidle* .xiptext*", false, 64 },
	{ "__init_begin _sinitdata", "", "", false, 4096 },
	{ "", "", ".init.data* .meminit.data* .init.rodata* .meminit.rodata* .exit.data*", false, 64 },
	{ "__setup_start", "__setup_end", ".init.setup", true, 16 },
	{ "__initcall_start", "", ".initcallearly.init", true, 8 },
	{ "__initcall0_start", "", ".initcall0.init", true, 0 }, { "", "", ".initcall0s.init", true, 0 },
	{ "__initcall1_start", "", ".initcall1.init", true, 0 }, { "", "", ".initcall1s.init", true, 0 },
	{ "__initcall2_start", "", ".initcall2.init", true, 0 }, { "", "", ".initcall2s.init", true, 0 },
	{ "__initcall3_start", "", ".initcall3.init", true, 0 }, { "", "", ".initcall3s.init", true, 0 },
	{ "__initcall4_start", "", ".initcall4.init", true, 0 }, { "", "", ".initcall4s.init", true, 0 },
	{ "__initcall5_start", "", ".initcall5.init", true, 0 }, { "", "", ".initcall5s.init", true, 0 },
	{ "__initcallrootfs_start", "", ".initcallrootfs.init", true, 0 }, { "", "", ".initcallrootfss.init", true, 0 },
	{ "__initcall6_start", "", ".initcall6.init", true, 0 }, { "", "", ".initcall6s.init", true, 0 },
	{ "__initcall7_start", "", ".initcall7.init", true, 0 }, { "", "__initcall_end", ".initcall7s.init", true, 0 },
	{ "__con_initcall_start", "__con_initcall_end", ".con_initcall.init", true, 8 },
	{ "__start_lsm_info", "__end_lsm_info", ".lsm_info.init", true, 8 },
	{ "__start_early_lsm_info", "__end_early_lsm_info", ".early_lsm_info.init", true, 8 },
	{ "__start_builtin_fw", "__end_builtin_fw", ".builtin_fw", true, 8 },
	{ "__earlycon_table", "__earlycon_table_end", "__earlycon_table", true, 8 },
	{ "__irqchip_of_table", "", "__irqchip_of_table", true, 8 },
	{ "__timer_of_table", "", "__timer_of_table", true, 8 },
	{ "__clk_of_table", "", "__clk_of_table", true, 8 },
	{ "__reservedmem_of_table", "", "__reservedmem_of_table", true, 8 },
	{ "__ctors_start", "__ctors_end", "", false, 8 },
	{ "__dtb_start", "__dtb_end", "", false, 8 },
	{ "__initramfs_start", "", "", false, 8 },
	{ "", "__init_end", "", false, 4096 },
	{ "__bss_start", "", ".bss..page_aligned*", false, 4096 },
	{ "", "__bss_stop _end __heap_start", ".bss* .sbss* .tbss*", false, 64 },
};
static const char *discard[] = { ".discard*", ".exitcall.exit", "___ksymtab*", "___kcrctab*", ".export_symbol", ".modinfo", ".gnu.linkonce*", "__ksymtab_strings", ".printk_index", nullptr };

static bool match(const char *pats, const string &n) {
	string p = pats; size_t i = 0;
	while (i < p.size()) {
		size_t j = p.find(' ', i); if (j == string::npos) j = p.size();
		if (j > i && !fnmatch(p.substr(i, j - i).c_str(), n.c_str(), 0)) return true;
		i = j + 1;
	}
	return false;
}

static vector<pair<int, int>> work;	// (0 func | 1 seg, index)
static void mark_func(int i) { if (!funcs[i].live) { funcs[i].live = true; work.push_back({ 0, i }); } }
static void mark_seg(int i) { if (!segs[i].live) { segs[i].live = true; work.push_back({ 1, i }); } }
static void mark_sym(const Sym &s) {
	if (s.kind == K_FUNC) mark_func(s.index);
	else if (s.kind == K_DATA && !(s.flags & F_UNDEF)) mark_seg(s.index);
}

int main(int argc, char **argv) {
	const char *in = nullptr, *out = "a.wasm", *mapf = nullptr;
	for (int i = 1; i < argc; i++) {
		string a = argv[i];
		if (a == "-o") out = argv[++i]; else if (a == "--map") mapf = argv[++i]; else in = argv[i];
	}
	FILE *f = fopen(in, "rb"); if (!f) die("cannot open %s", in);
	fseek(f, 0, SEEK_END); Buf file(ftell(f)); rewind(f);
	if (fread(file.data(), 1, file.size(), f) != file.size()) die("short read");
	fclose(f);
	if (memcmp(file.data(), "\0asm\1\0\0\0", 8)) die("not a wasm object");

	struct S { int id; string name; const u8 *start, *end; };
	vector<S> secs;
	Rd r{ file.data() + 8, file.data() + file.size() };
	while (!r.eof()) {
		int id = *r.p++; u64 n = r.u(); const u8 *b = r.p; r.p += n;
		S s{ id, "", b, b + n };
		if (id == 0) { Rd q{ b, b + n }; s.name = q.str(); }
		secs.push_back(s);
	}
	Buf types; u32 ntypes = 0; int nimpf = 0, nimpg = 0, code_sec = -1, data_sec = -1;
	const u8 *code_base = nullptr, *data_base = nullptr;
	vector<string> gname;
	vector<u32> ftypes;
	int sp_global = -1;
	for (size_t si = 0; si < secs.size(); si++) {
		S &s = secs[si]; Rd q{ s.start, s.end };
		if (s.id == 1) { types.assign(s.start, s.end); ntypes = q.u(); }
		else if (s.id == 2) {
			u64 n = q.u();
			while (n--) {
				string m = q.str(), nm = q.str(); int k = *q.p++;
				if (k == 0) { Func fn{}; fn.type = q.u(); fn.is_import = true; fn.imp_mod = m; fn.imp_name = nm; fn.name = nm; funcs.push_back(fn); nimpf++; }
				else if (k == 1) { q.p++; int fl = q.u(); q.u(); if (fl & 1) q.u(); }
				else if (k == 2) { int fl = q.u(); q.u(); if (fl & 1) q.u(); }
				else if (k == 3) { q.p += 2; if (nm == "__stack_pointer") sp_global = nimpg; nimpg++; gname.push_back(nm); }
				else die("import kind %d", k);
			}
		} else if (s.id == 3) { u64 n = q.u(); while (n--) ftypes.push_back(q.u()); }
		else if (s.id == 10) {
			code_sec = si; code_base = s.start; u64 n = q.u();
			for (u64 i = 0; i < n; i++) { Func fn{}; fn.type = ftypes[i]; fn.size = q.u(); fn.body = q.p; fn.coff = q.p - s.start; q.p += fn.size; funcs.push_back(fn); }
		} else if (s.id == 11) {
			data_sec = si; data_base = s.start; u64 n = q.u();
			for (u64 i = 0; i < n; i++) {
				Seg g; int fl = q.u(); if (fl == 0) { while (*q.p != 0x0b) { q.p++; if (q.p[-1] == 0x41 || q.p[-1] == 0x42) q.s(); } q.p++; } else if (fl != 1) die("segment flags");
				g.size = q.u(); g.data = q.p; g.doff = q.p - s.start; q.p += g.size; g.align = 0; segs.push_back(g);
			}
		} else if (s.id == 0 && s.name == "linking") {
			q.str(); if (q.u() != 2) die("linking version");
			while (!q.eof()) {
				int t = *q.p++; u64 n = q.u(); Rd z{ q.p, q.p + n }; q.p += n;
				if (t == 5) { u64 c = z.u(); for (u64 i = 0; i < c; i++) { segs[i].name = z.str(); segs[i].align = z.u(); z.u(); } }
				else if (t == 8) {
					u64 c = z.u();
					while (c--) {
						Sym y; y.kind = *z.p++; y.flags = z.u();
						if (y.kind == K_DATA) { y.name = z.str(); if (!(y.flags & F_UNDEF)) { y.index = z.u(); y.off = z.u(); y.size = z.u(); } }
						else if (y.kind == K_SECTION) y.index = z.u();
						else { y.index = z.u(); if (!(y.flags & F_UNDEF) || (y.flags & F_EXPLICIT)) y.name = z.str(); else if (y.kind == K_FUNC) y.name = funcs[y.index].imp_name; }
						syms.push_back(y);
					}
				}
			}
		}
	}
	for (auto &y : syms) if (y.kind == K_FUNC && funcs[y.index].name.empty()) funcs[y.index].name = y.name;
	for (size_t i = 0; i < syms.size(); i++) if (!(syms[i].flags & (F_UNDEF | F_LOCAL))) glob[syms[i].name] = i;

	// relocations -> attach to their function / segment
	for (auto &s : secs) if (s.id == 0 && !s.name.compare(0, 6, "reloc.")) {
		Rd q{ s.start, s.end }; q.str(); int target = q.u(); u64 n = q.u();
		size_t cur = 0; bool code = target == code_sec, data = target == data_sec;
		if (!code && !data) continue;
		size_t base = code ? nimpf : 0;
		while (n--) {
			Reloc x; x.type = *q.p++; x.off = q.u(); x.sym = q.u(); x.add = 0;
			switch (x.type) { case 3: case 4: case 5: case 8: case 9: case 11: case 14: case 15: case 16: case 17: case 21: case 22: case 23: case 25: x.add = q.s(); }
			if (code) { while (x.off >= funcs[base + cur].coff + funcs[base + cur].size) cur++; x.off -= funcs[base + cur].coff; funcs[base + cur].rel.push_back(x); }
			else { while (x.off >= segs[cur].doff + segs[cur].size) cur++; x.off -= segs[cur].doff; segs[cur].rel.push_back(x); }
		}
	}

	// which output rule does each segment belong to?
	int nr = sizeof(rules) / sizeof(rules[0]);
	vector<vector<int>> members(nr); map<string, vector<int>> orphans;
	for (size_t i = 0; i < segs.size(); i++) {
		Seg &g = segs[i]; bool drop = false;
		for (int k = 0; discard[k]; k++) if (!fnmatch(discard[k], g.name.c_str(), 0)) drop = true;
		if (drop) continue;
		g.bss = !g.name.compare(0, 4, ".bss");
		int best = -1;
		for (int k = 0; k < nr; k++) if (*rules[k].pats && match(rules[k].pats, g.name)) { best = k; break; }
		if (best < 0) {
			string nm = g.name; bool cid = !nm.empty(); for (char c : nm) if (!isalnum(c) && c != '_') cid = false;
			if (!cid) fprintf(stderr, "wlink: note: orphan section '%s'\n", nm.c_str());
			orphans[nm].push_back(i);
		} else { members[best].push_back(i); if (rules[best].keep) mark_seg(i); }
	}
	for (auto &o : orphans) for (int i : o.second) mark_seg(i);

	// garbage collection
	for (auto &y : syms) if ((y.flags & (F_EXPORTED)) && !(y.flags & F_UNDEF)) mark_sym(y);
	unordered_map<u32, int> resolved;
	auto resolve = [&](u32 si) -> const Sym & {
		const Sym &y = syms[si];
		if (y.kind == K_DATA && (y.flags & F_UNDEF)) { auto it = glob.find(y.name == "jiffies" ? "jiffies_64" : y.name); if (it != glob.end()) return syms[it->second]; }
		return y;
	};
	while (!work.empty()) {
		auto w = work.back(); work.pop_back();
		for (auto &x : w.first ? segs[w.second].rel : funcs[w.second].rel) if (x.type != 6) mark_sym(resolve(x.sym));
	}

	// lay out data
	u64 pc = 0x10000, load_end = 0;
	auto align = [&](u64 a) { if (a) pc = (pc + a - 1) & ~(a - 1); };
	auto define = [&](const char *names) { string n = names; size_t i = 0; while (i < n.size()) { size_t j = n.find(' ', i); if (j == string::npos) j = n.size(); if (j > i) defs[n.substr(i, j - i)] = pc; i = j + 1; } };
	vector<int> order;
	auto place = [&](int i) { Seg &g = segs[i]; if (!g.live || g.placed) return; align(1ull << g.align); g.addr = pc; pc += g.size; g.placed = true; order.push_back(i); if (!g.bss) load_end = pc; };
	for (int k = 0; k < nr; k++) {
		if (!strcmp(rules[k].start, "__init_begin _sinitdata")) // orphans before init data
			for (auto &o : orphans) { align(64); u64 s = pc; for (int i : o.second) place(i); defs["__start_" + o.first] = s; defs["__stop_" + o.first] = pc; }
		align(rules[k].align); define(rules[k].start);
		if (strstr(rules[k].pats, ".rodata*") || strstr(rules[k].pats, ".data*") || strstr(rules[k].pats, ".bss*"))
			stable_sort(members[k].begin(), members[k].end(), [&](int a, int b) { return segs[a].align > segs[b].align; });
		for (int i : members[k]) place(i);
		if (strstr(rules[k].end, "__end_init_stack")) pc = defs["init_stack"] + 0x4000;
		define(rules[k].end);
	}
	defs["_etext"] = 0x10000;	// function "addresses" are table indices
	defs["__initramfs_size"] = defs["__initramfs_start"];
	for (const char *z : { "_text", "_stext", "_sinittext", "_einittext", "__sched_text_start", "__sched_text_end", "__cpuidle_text_start", "__cpuidle_text_end", "__lock_text_start", "__lock_text_end", "__irqentry_text_start", "__irqentry_text_end", "__softirqentry_text_start", "__softirqentry_text_end", "__kprobes_text_start", "__kprobes_text_end", "__entry_text_start", "__entry_text_end", "__noinstr_text_start", "__noinstr_text_end" }) defs[z] = 0;

	// function indices: imports first, then code; weak undefined become stubs
	vector<int> imp, code; set<string> missing;
	vector<bool> weakf(funcs.size());
	for (auto &y : syms) if (y.kind == K_FUNC && (y.flags & F_UNDEF) && (y.flags & F_WEAK)) weakf[y.index] = true;
	for (size_t i = 0; i < funcs.size(); i++) {
		Func &fn = funcs[i]; if (!fn.live) continue;
		if (fn.is_import) {
			if (!fn.imp_name.compare(0, 5, "host_")) { fn.out = imp.size(); imp.push_back(i); continue; }
			auto it = glob.find(fn.imp_name);
			fn.stub = true; if (!weakf[i]) missing.insert(fn.imp_name + "()");
			(void)it;
		}
		code.push_back(i);
	}
	for (size_t i = 0; i < code.size(); i++) funcs[code[i]].out = imp.size() + i;

	vector<int> table{ -1 };
	auto slot = [&](int fi) -> u64 { Func &fn = funcs[fi]; if (fn.stub && weakf[fi]) return 0; if (!fn.slot) { fn.slot = table.size(); table.push_back(fi); } return fn.slot; };
	auto addr = [&](const Reloc &x) -> s64 {
		const Sym &y = resolve(x.sym);
		if (y.flags & F_UNDEF) {
			auto it = defs.find(y.name); if (it != defs.end()) return it->second + x.add;
			if (!(y.flags & F_WEAK)) missing.insert(y.name);
			return (y.flags & F_WEAK) ? 0 : x.add;
		}
		if (!segs[y.index].placed) die("%s in discarded section %s", y.name.c_str(), segs[y.index].name.c_str());
		return segs[y.index].addr + y.off + x.add;
	};
	auto apply = [&](u8 *p, const Reloc &x) {
		u8 *q = p + x.off; const Sym *y = x.type == 6 ? nullptr : &syms[x.sym];
		switch (x.type) {
		case 0: pad_leb(q, funcs[y->index].out, 5); break;
		case 1: pad_sleb(q, slot(y->index), 5); break;
		case 18: pad_sleb(q, slot(y->index), 10); break;
		case 2: { u32 v = slot(y->index); memcpy(q, &v, 4); break; }
		case 19: { u64 v = slot(y->index); memcpy(q, &v, 8); break; }
		case 3: pad_leb(q, addr(x), 5); break;
		case 4: pad_sleb(q, addr(x), 5); break;
		case 14: pad_leb(q, addr(x), 10); break;
		case 15: pad_sleb(q, addr(x), 10); break;
		case 5: { u32 v = addr(x); memcpy(q, &v, 4); break; }
		case 16: { u64 v = addr(x); memcpy(q, &v, 8); break; }
		case 6: break;		// type section is kept as is
		case 7: if ((int)y->index != sp_global) die("unexpected global %s", y->name.c_str()); pad_leb(q, 0, 5); break;
		case 20: pad_leb(q, 0, 5); break;
		default: die("relocation type %d", x.type);
		}
	};
	Buf ocode; wu(ocode, code.size());
	for (int i : code) {
		Func &fn = funcs[i];
		if (fn.stub) { wu(ocode, 3); ocode.push_back(0); ocode.push_back(0); ocode.push_back(0x0b); continue; }
		Buf b(fn.body, fn.body + fn.size);
		for (auto &x : fn.rel) apply(b.data(), x);
		wu(ocode, b.size()); app(ocode, b);
	}
	Buf image(load_end - 0x10000);
	for (int i : order) {
		Seg &g = segs[i]; if (g.bss) { if (g.rel.size()) die("relocation in bss %s", g.name.c_str()); continue; }
		memcpy(&image[g.addr - 0x10000], g.data, g.size);
		for (auto &x : g.rel) apply(&image[g.addr - 0x10000], x);
	}
	if (!missing.empty()) { for (auto &m : missing) fprintf(stderr, "wlink: undefined: %s\n", m.c_str()); return 1; }

	Buf o{ 0, 'a', 's', 'm', 1, 0, 0, 0 };
	auto sec = [&](int id, const Buf &b) { o.push_back(id); wu(o, b.size()); app(o, b); };
	Buf b;
	sec(1, types);
	wu(b, imp.size() + 1);
	for (int i : imp) { wstr(b, "env"); wstr(b, funcs[i].imp_name); b.push_back(0); wu(b, funcs[i].type); }
	wstr(b, "env"); wstr(b, "memory"); b.push_back(2); b.push_back(4); wu(b, (defs["_end"] + 65535) >> 16);
	sec(2, b);
	b.clear(); wu(b, code.size()); for (int i : code) wu(b, funcs[i].type); sec(3, b);
	b.clear(); wu(b, 1); b.push_back(0x70); b.push_back(0); wu(b, table.size()); sec(4, b);
	b.clear(); wu(b, 1); b.push_back(0x7e); b.push_back(1); b.push_back(0x42); wsl(b, defs["init_stack"] + 0x4000 - 256); b.push_back(0x0b); sec(6, b);
	b.clear(); { Buf e; int n = 1; for (auto &y : syms) if (y.kind == K_FUNC && (y.flags & F_EXPORTED) && !(y.flags & F_UNDEF)) { wstr(e, y.name); e.push_back(0); wu(e, funcs[y.index].out); n++; }
		wstr(e, "table"); e.push_back(1); wu(e, 0); wu(b, n); app(b, e); } sec(7, b);
	b.clear(); wu(b, 1); b.push_back(0); b.push_back(0x41); wsl(b, 1); b.push_back(0x0b); wu(b, table.size() - 1); for (size_t i = 1; i < table.size(); i++) wu(b, funcs[table[i]].out); sec(9, b);
	// split the image at large zero runs
	vector<pair<u64, u64>> parts;
	for (u64 i = 0; i < image.size();) { while (i < image.size() && !image[i]) i++; if (i >= image.size()) break; u64 s = i, last = i; while (i < image.size() && i - last < 64) { if (image[i]) last = i; i++; } parts.push_back({ s, last + 1 }); i = last + 1; }
	if (parts.size() > 90000) die("too many data segments");
	b.clear(); wu(b, parts.size()); sec(12, b);
	sec(10, ocode);
	b.clear(); wu(b, parts.size());
	for (auto &p : parts) { b.push_back(0); b.push_back(0x42); wsl(b, p.first + 0x10000); b.push_back(0x0b); wu(b, p.second - p.first); b.insert(b.end(), image.begin() + p.first, image.begin() + p.second); }
	sec(11, b);
	{ Buf n; wstr(n, "name"); Buf fnm; wu(fnm, imp.size() + code.size()); for (auto *v : { &imp, &code }) for (int i : *v) { wu(fnm, funcs[i].out); wstr(fnm, funcs[i].name); } n.push_back(1); wu(n, fnm.size()); app(n, fnm); sec(0, n); }
	{ Buf n; wstr(n, "target_features"); wu(n, 6); for (const char *t : { "bulk-memory", "bulk-memory-opt", "sign-ext", "nontrapping-fptoint", "mutable-globals", "simd128" }) { n.push_back('+'); wstr(n, t); } sec(0, n); }
	f = fopen(out, "wb"); fwrite(o.data(), 1, o.size(), f); fclose(f);
	if (mapf) {
		f = fopen(mapf, "w"); vector<pair<u64, string>> m;
		for (auto &d : defs) m.push_back({ d.second, d.first + " (linker)" });
		for (auto &y : syms) if (y.kind == K_DATA && !(y.flags & F_UNDEF) && segs[y.index].placed) m.push_back({ segs[y.index].addr + y.off, y.name });
		sort(m.begin(), m.end()); for (auto &x : m) fprintf(f, "%08llx %s\n", (unsigned long long)x.first, x.second.c_str());
		for (size_t i = 1; i < table.size(); i++) fprintf(f, "table[%zu] %s\n", i, funcs[table[i]].name.c_str());
		fclose(f);
	}
	size_t lf = code.size(); fprintf(stderr, "wlink: %zu/%zu functions, table %zu, data %zu KiB, image end %#llx, %zu imports\n", lf, funcs.size(), table.size(), image.size() >> 10, (unsigned long long)defs["_end"], imp.size());
	return 0;
}
