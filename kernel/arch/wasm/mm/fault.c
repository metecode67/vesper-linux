// SPDX-License-Identifier: GPL-2.0
/* Page table walks for the emulator, and page faults. */
#include <linux/mm.h>
#include <linux/sched/signal.h>
#include <linux/hugetlb.h>
#include <linux/perf_event.h>
#include <linux/uaccess.h>
#include <asm/pgtable.h>
#include <asm/tlbflush.h>
#include "../emu/x86cpu.h"
#include "fault.h"

static pte_t *lookup_pte(struct mm_struct *mm, unsigned long va)
{
	unsigned long e;

	e = pgd_val(mm->pgd[(va >> PGDIR_SHIFT) & 511]);
	if (!(e & _PAGE_PRESENT))
		return NULL;
	e = ((unsigned long *)(e & PTE_PFN_MASK))[(va >> PUD_SHIFT) & 511];
	if (!(e & _PAGE_PRESENT))
		return NULL;
	e = ((unsigned long *)(e & PTE_PFN_MASK))[(va >> PMD_SHIFT) & 511];
	if (!(e & _PAGE_PRESENT))
		return NULL;
	return (pte_t *)(e & PTE_PFN_MASK) + ((va >> PAGE_SHIFT) & 511);
}

/* What the page walker of a real MMU does, including A/D bit updates. */
void *x86_walk(struct x86_cpu *c, u64 va, u32 acc)
{
	unsigned long page = va & PAGE_MASK, host, e;
	struct x86_tlbe *t;
	pte_t *pte;

	c->err = PF_USER | acc;
	if (va >= TASK_SIZE_MAX) {
		c->cr2 = va;
		c->exc = (s64)(va << 16) >> 16 == (s64)va ? EXIT_PF : EXIT_GP;
		return NULL;
	}
	pte = lookup_pte(x86_loaded_mm, va);
	if (!pte)
		goto fault;
	e = pte_val(*pte);
	if (!(e & _PAGE_PRESENT))
		goto fault;
	if (((acc & PF_WRITE) && !(e & _PAGE_RW)) || ((acc & PF_INSTR) && (e & _PAGE_NX))) {
		c->err |= PF_PROT;
		goto fault;
	}
	e |= _PAGE_ACCESSED;
	host = e & PTE_PFN_MASK;
	if (acc & PF_INSTR) {
		t = &c->tlb_x[(va >> PAGE_SHIFT) & (TLB_SIZE / 4 - 1)];
		x86_note_code(c, va);
	} else if (acc & PF_WRITE) {
		e |= _PAGE_DIRTY;
		t = &c->tlb_w[(va >> PAGE_SHIFT) & (TLB_SIZE - 1)];
		if (unlikely(x86_code_map[host >> PAGE_SHIFT])) {
			/* self-modifying code, or data next to code */
			if (x86_code_write(c, host >> PAGE_SHIFT, va & ~PAGE_MASK)) {
				set_pte(pte, __pte(e));
				return (void *)(host + (va & ~PAGE_MASK));
			}
		}
	} else {
		t = &c->tlb_r[(va >> PAGE_SHIFT) & (TLB_SIZE - 1)];
	}
	set_pte(pte, __pte(e));
	x86_tlb_set(c, t, page, host);
	return (void *)(host + (va & ~PAGE_MASK));
fault:
	c->cr2 = va;
	c->exc = EXIT_PF;
	return NULL;
}

static bool access_error(struct vm_area_struct *vma, unsigned int err)
{
	if (err & PF_WRITE)
		return !(vma->vm_flags & VM_WRITE);
	if (err & PF_INSTR)
		return !(vma->vm_flags & VM_EXEC);
	if (err & PF_PROT)
		return true;
	return !vma_is_accessible(vma);
}

/* Returns 0 or a negative errno; *code gets the SEGV_ code. */
static int do_fault(struct pt_regs *regs, unsigned long addr, unsigned int err, int *code, bool user)
{
	struct mm_struct *mm = current->mm;
	unsigned int flags = FAULT_FLAG_DEFAULT;
	struct vm_area_struct *vma;
	vm_fault_t fault;

	*code = SEGV_MAPERR;
	if (!mm || faulthandler_disabled() || addr >= TASK_SIZE_MAX)
		return -EFAULT;
	if (user)
		flags |= FAULT_FLAG_USER;
	if (err & PF_WRITE)
		flags |= FAULT_FLAG_WRITE;
	if (err & PF_INSTR)
		flags |= FAULT_FLAG_INSTRUCTION;
	count_vm_event(PGFAULT);
retry:
	vma = lock_mm_and_find_vma(mm, addr, regs);
	if (!vma)
		return -EFAULT;
	if (access_error(vma, err)) {
		mmap_read_unlock(mm);
		*code = SEGV_ACCERR;
		return -EFAULT;
	}
	fault = handle_mm_fault(vma, addr, flags, user ? regs : NULL);
	/*
	 * regs are those of the program, also when it is the kernel that needs
	 * its memory.  That may fail only if the program ends anyway: an
	 * execve() that has begun cannot go back for another signal.
	 */
	if (user ? fault_signal_pending(fault, regs) :
		   (fault & VM_FAULT_RETRY) && fatal_signal_pending(current))
		return -EINTR;
	if (fault & VM_FAULT_COMPLETED)
		return 0;
	if (fault & VM_FAULT_RETRY) {
		flags |= FAULT_FLAG_TRIED;
		goto retry;
	}
	mmap_read_unlock(mm);
	if (unlikely(fault & VM_FAULT_ERROR)) {
		if (fault & VM_FAULT_OOM)
			return -ENOMEM;
		if (fault & (VM_FAULT_SIGBUS | VM_FAULT_HWPOISON | VM_FAULT_HWPOISON_LARGE))
			return -EIO;
		return -EFAULT;
	}
	return 0;
}

void wasm_user_fault(struct pt_regs *regs, unsigned long addr, unsigned int err)
{
	int code, r = do_fault(regs, addr, err, &code, true);

	current->thread.trap_nr = 14;
	switch (r) {
	case 0:
	case -EINTR:
		return;
	case -ENOMEM:
		pagefault_out_of_memory();
		return;
	case -EIO:
		force_sig_fault(SIGBUS, BUS_ADRERR, (void __user *)addr);
		return;
	}
	if (print_fatal_signals && unhandled_signal(current, SIGSEGV) && printk_ratelimit())
		pr_info("%s[%d]: segfault at %lx ip %lx sp %lx error %x\n", current->comm,
			task_pid_nr(current), addr, regs->ip, regs->sp, err);
	force_sig_fault(SIGSEGV, code, (void __user *)addr);
}

/* Translated code spans pages that this process has not touched yet. */
int wasm_prefault_code(struct pt_regs *regs, unsigned long addr)
{
	int code;

	return do_fault(regs, addr, PF_USER | PF_INSTR, &code, true);
}

/* Kernel access to a user page that is not (suitably) mapped. */
int wasm_fault_in(unsigned long addr, bool write)
{
	int code;

	return do_fault(task_pt_regs(current), addr, PF_USER | (write ? PF_WRITE : 0), &code, false);
}
