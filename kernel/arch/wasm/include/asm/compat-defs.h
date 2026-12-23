/* SPDX-License-Identifier: GPL-2.0 */
/* Force-included first in every compilation unit of the port. */
#ifndef _ASM_WASM_COMPAT_DEFS_H
#define _ASM_WASM_COMPAT_DEFS_H
#ifndef __ASSEMBLER__
/* wasm code cannot observe its own return address */
#define __builtin_return_address(x)	((void *)0UL)
#define __builtin_extract_return_addr(x) (x)
#define _THIS_IP_			0UL
#endif
/* no loadable modules: EXPORT_SYMBOL's section magic is not needed */
#define __DISABLE_EXPORTS		1
#endif
