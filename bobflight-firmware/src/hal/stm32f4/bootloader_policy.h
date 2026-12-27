/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * STM32F405 ROM bootloader hand-off rules. ST AN2606: STM32F405xx/407xx system
 * memory starts at 0x1FFF0000; RM0090 table 5 gives 30 KiB (to 0x1FFF77FF).
 */
#ifndef BOBFLIGHT_F4_BOOTLOADER_POLICY_H
#define BOBFLIGHT_F4_BOOTLOADER_POLICY_H
#include <stdbool.h>
#include <stdint.h>
#define BL_ROM_BASE 0x1FFF0000u
#define BL_ROM_END  0x1FFF7800u
#define BL_RAM_BASE 0x20000000u
#define BL_RAM_END  0x20020000u
#define BL_MAGIC    0x424C524Fu
/* RCC_CSR reset flags (same positions on F4 and F7). */
#define BL_SOFTWARE_RESET (1u << 28)
#define BL_BAD_RESETS ((1u << 25) | (1u << 27) | (1u << 29) | (1u << 30) | (1u << 31))

typedef struct { uint32_t magic, inverse; } bl_cookie_t;

/* One shot: the cookie is cleared whatever the outcome. Only a software reset
 * with no power-on, brown-out, watchdog or low-power cause is a request. */
static inline bool bl_cookie_consume(volatile bl_cookie_t *cookie, uint32_t cause)
{
    const bool valid = cookie->magic == BL_MAGIC && cookie->inverse == ~BL_MAGIC;
    cookie->magic = 0;
    cookie->inverse = 0;
    return valid && (cause & BL_SOFTWARE_RESET) && !(cause & BL_BAD_RESETS);
}

static inline bool bl_vectors_valid(uint32_t sp, uint32_t pc)
{
    return sp > BL_RAM_BASE && sp <= BL_RAM_END && !(sp & 7u) && (pc & 1u) &&
           (pc & ~1u) >= BL_ROM_BASE && (pc & ~1u) < BL_ROM_END;
}
#endif
