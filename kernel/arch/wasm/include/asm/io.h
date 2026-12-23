/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _ASM_WASM_IO_H
#define _ASM_WASM_IO_H
#include <linux/types.h>
/* No MMIO: device registers would have to trap.  Kept for generic code. */
static inline void __iomem *ioremap(phys_addr_t addr, size_t size)
{
	return (void __iomem *)(unsigned long)addr;
}
static inline void iounmap(volatile void __iomem *addr) { }
#define ioremap ioremap
#define iounmap iounmap
#include <asm-generic/io.h>
#endif
