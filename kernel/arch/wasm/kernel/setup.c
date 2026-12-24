// SPDX-License-Identifier: GPL-2.0
/* Boot: memory layout, command line, machine power control. */
#include <linux/init.h>
#include <linux/start_kernel.h>
#include <linux/memblock.h>
#include <asm/grow.h>
#include <linux/initrd.h>
#include <linux/kernel.h>
#include <linux/mm.h>
#include <linux/panic_notifier.h>
#include <linux/reboot.h>
#include <linux/pm.h>
#include <linux/console.h>
#include <linux/seq_file.h>
#include <linux/sched/task.h>
#include <linux/sched/task_stack.h>
#include <linux/delay.h>
#include <linux/utsname.h>
#include <linux/init_syscalls.h>
#include <linux/mm.h>
#include <linux/kdev_t.h>
#include <linux/stat.h>
#include <asm/sections.h>
#include <asm/setup.h>
#include <asm/pgtable.h>
#include <asm/wasm.h>
#include "../emu/x86cpu.h"

unsigned long wasm_mem_end;
static char command_line[COMMAND_LINE_SIZE];

/* Filled in by the host before it calls wasm_boot(). */
struct wasm_boot_info {
	u32 mem_bytes;
	u32 initrd_start, initrd_size;
	char cmdline[COMMAND_LINE_SIZE];
};
struct wasm_boot_info boot_info __section(".data");
u32 WASM_EXPORT(wasm_boot_info)(void);
u32 WASM_EXPORT(wasm_boot_info)(void) { return A32(&boot_info); }

extern char __heap_start[];

static void early_write(struct console *con, const char *s, unsigned int n)
{
	while (n) {
		const char *nl = memchr(s, '\n', n);
		unsigned int part = nl ? nl - s : n;

		if (part)
			host_console_write(0, A32(s), part);
		if (!nl)
			break;
		host_console_write(0, A32("\r\n"), 2);
		s = nl + 1;
		n -= part + 1;
	}
}
static struct console early_wasm_console __initdata = {
	.name = "wasmearly", .write = early_write,
	.flags = CON_PRINTBUFFER | CON_BOOT, .index = -1,
};

void WASM_EXPORT(wasm_boot)(void);
void WASM_EXPORT(wasm_boot)(void)
{
	__current_task = &init_task;
	wasm_set_sp((unsigned long)task_pt_regs(&init_task) - 64);
	start_kernel();
}

void __init setup_arch(char **cmdline_p)
{
	/* translations span libraries, and are shared by processes that map them alike */
	randomize_va_space = 0;

	unsigned long kend = PAGE_ALIGN((unsigned long)__heap_start);

	if (!strstr(boot_info.cmdline, "noearlycon"))
		register_console(&early_wasm_console);
	strscpy(command_line, boot_info.cmdline, COMMAND_LINE_SIZE);
	strscpy(boot_command_line, command_line, COMMAND_LINE_SIZE);
	*cmdline_p = command_line;

	setup_initial_init_mm(_stext, _etext, _edata, _end);

	wasm_mem_end = boot_info.mem_bytes & PAGE_MASK;
	memblock_add(0, wasm_mem_end);
	memblock_reserve(0, kend);
	if (boot_info.initrd_size) {
		memblock_reserve(boot_info.initrd_start & PAGE_MASK,
				 PAGE_ALIGN(boot_info.initrd_size));
		initrd_start = boot_info.initrd_start;
		initrd_end = initrd_start + boot_info.initrd_size;
	}
	min_low_pfn = PFN_UP(kend);
	max_low_pfn = max_pfn = PFN_DOWN(wasm_mem_end);
	high_memory = (void *)wasm_mem_end;
	pr_info("Linear memory: %lu MiB, kernel image ends at %#lx\n", wasm_mem_end >> 20, kend);

	parse_early_param();
	wasm_hold_memory(wasm_mem_end);
	paging_init();
}

int WASM_EXPORT(wasm_debug_ps)(void);
int WASM_EXPORT(wasm_debug_ps)(void)
{
	struct task_struct *p;

	for_each_process(p)
		pr_info("%5d %-16s state=%lx ip=%lx sp=%lx\n", task_pid_nr(p), p->comm,
			(unsigned long)READ_ONCE(p->__state), KSTK_EIP(p), KSTK_ESP(p));
	return 0;
}

static int wasm_panic(struct notifier_block *nb, unsigned long ev, void *msg)
{
	host_panic(A32(msg), msg ? strlen(msg) : 0);
	for (;;)			/* do not spin in panic()'s delay loop */
		host_idle(1e9);
	return NOTIFY_DONE;
}
static struct notifier_block wasm_panic_nb = { .notifier_call = wasm_panic, .priority = INT_MIN };

static int wasm_restart(struct sys_off_data *d) { host_halt(1); for (;;) host_idle(1e9); return 0; }
static int wasm_poweroff(struct sys_off_data *d) { host_halt(2); for (;;) host_idle(1e9); return 0; }

static int __init wasm_power_init(void)
{
	atomic_notifier_chain_register(&panic_notifier_list, &wasm_panic_nb);
	register_sys_off_handler(SYS_OFF_MODE_RESTART, SYS_OFF_PRIO_DEFAULT, wasm_restart, NULL);
	register_sys_off_handler(SYS_OFF_MODE_POWER_OFF, SYS_OFF_PRIO_DEFAULT, wasm_poweroff, NULL);
	return 0;
}
arch_initcall(wasm_power_init);

void machine_restart(char *cmd) { do_kernel_restart(cmd); host_halt(1); for (;;) host_idle(1e9); }
void machine_halt(void) { host_halt(0); for (;;) host_idle(1e9); }
void machine_power_off(void) { do_kernel_power_off(); host_halt(2); for (;;) host_idle(1e9); }

/* /proc/cpuinfo: what user mode sees */
static int show_cpuinfo(struct seq_file *m, void *v)
{
	x86_show_cpuinfo(m);
	return 0;
}
static void *c_start(struct seq_file *m, loff_t *pos) { return *pos < 1 ? (void *)1 : NULL; }
static void *c_next(struct seq_file *m, void *v, loff_t *pos) { ++*pos; return NULL; }
static void c_stop(struct seq_file *m, void *v) { }
const struct seq_operations cpuinfo_op = {
	.start = c_start, .next = c_next, .stop = c_stop, .show = show_cpuinfo,
};

/* There is no built-in initramfs; this is what the generic one would contain. */
static int __init wasm_default_rootfs(void)
{
	init_mkdir("/dev", 0755);
	init_mknod("/dev/console", S_IFCHR | 0600, new_encode_dev(MKDEV(5, 1)));
	init_mkdir("/root", 0700);
	return 0;
}
rootfs_initcall(wasm_default_rootfs);
