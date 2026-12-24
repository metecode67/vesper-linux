/* What the kernel's xz decoder (lib/xz) needs from its surroundings, for unpack.c. */
#pragma once
#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>
#include "xz.h"
#define XZ_DEC_X86
void *get(size_t n);
#define kmalloc(size, flags) get(size)
#define kfree(p) ((void)(p))
#define vmalloc(size) get(size)
#define vfree(p) ((void)(p))
#define memeq(a, b, size) (memcmp(a, b, size) == 0)
#define memzero(p, size) memset(p, 0, size)
#define memcpy __builtin_memcpy
#define memset __builtin_memset
#define memmove __builtin_memmove
int memcmp(const void *a, const void *b, size_t n);
#define min(a, b) ((a) < (b) ? (a) : (b))
#define min_t(type, a, b) min((type)(a), (type)(b))
#define __always_inline inline __attribute__((always_inline))
#define fallthrough __attribute__((fallthrough))
#ifndef __maybe_unused
#define __maybe_unused __attribute__((unused))
#endif
static inline uint32_t get_unaligned_le32(const void *p) { uint32_t v; memcpy(&v, p, 4); return v; }
static inline uint32_t get_unaligned_be32(const void *p) { return __builtin_bswap32(get_unaligned_le32(p)); }
static inline void put_unaligned_le32(uint32_t v, void *p) { memcpy(p, &v, 4); }
static inline void put_unaligned_be32(uint32_t v, void *p) { put_unaligned_le32(__builtin_bswap32(v), p); }
#define get_le32 get_unaligned_le32
