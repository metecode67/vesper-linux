/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _ASM_WASM_DELAY_H
#define _ASM_WASM_DELAY_H
void __ndelay(unsigned long ns);
void __delay(unsigned long loops);
#define udelay(n)	__ndelay((unsigned long)(n) * 1000)
#define ndelay(n)	__ndelay(n)
#endif
