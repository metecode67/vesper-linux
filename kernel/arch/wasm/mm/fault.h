/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _WASM_FAULT_H
#define _WASM_FAULT_H
struct pt_regs;
void wasm_user_fault(struct pt_regs *regs, unsigned long addr, unsigned int err);
int wasm_prefault_code(struct pt_regs *regs, unsigned long addr);
int wasm_fault_in(unsigned long addr, bool write);
void wasm_do_pending_irqs_entry(struct pt_regs *regs);
#endif
