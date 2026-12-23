/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _ASM_WASM_BARRIER_H
#define _ASM_WASM_BARRIER_H
#define mb()	barrier()
#define nop()	barrier()
#include <asm-generic/barrier.h>
#endif
