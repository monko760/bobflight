/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * STM32F405xG settings flash (RM0090 section 3): 1 MiB single bank, sectors 1
 * and 2 (16 KiB each), byte programming. Blocking, bench-only operations: code
 * fetches stall while the bank is busy. The caller must be disarmed, with the
 * motor bench and gyro calibration stopped.
 */
#include "hal_f4_priv.h"
#include "board/board.h"
#include "drivers/gyro.h"
#include "flight/arming.h"
/* Same IWDG block and the same worst-case window as F7: a 16 KiB x8 erase is
 * at most 800 ms (DS8626), and the window is over 5.5 s at the fastest LSI. */
#include "hal/stm32f7/flash_watchdog.h"
#include "sched/tasks.h"
#include <string.h>

#define FLASH_ACR  HAL_F4_REG32(HAL_F4_FLASH_BASE + 0x00u)
#define FLASH_KEYR HAL_F4_REG32(HAL_F4_FLASH_BASE + 0x04u)
#define FLASH_SR   HAL_F4_REG32(HAL_F4_FLASH_BASE + 0x0Cu)
#define FLASH_CR   HAL_F4_REG32(HAL_F4_FLASH_BASE + 0x10u)
#define ACR_ICEN   (1u << 9)
#define ACR_DCEN   (1u << 10)
#define ACR_ICRST  (1u << 11)
#define ACR_DCRST  (1u << 12)
#define SR_EOP     (1u << 0)
#define SR_ERRORS  0xF2u /* OPERR, WRPERR, PGAERR, PGPERR, PGSERR */
#define SR_BSY     (1u << 16)
#define CR_PG      (1u << 0)
#define CR_SER     (1u << 1)
#define CR_SNB(n)  ((uint32_t)(n) << 3)
#define CR_STRT    (1u << 16)
#define CR_LOCK    (1u << 31)
#define CFG_BASE   0x08004000u
#define SLOT_BYTES 0x4000u
#define FIRST_SECTOR 1u

static bool bounds(uint32_t off, size_t n)
{
    return off <= 2u * SLOT_BYTES && n <= 2u * SLOT_BYTES - off;
}

bool hal_flash_supported(void) { return hal_f4_board_ok() && hal_f4_device_ok(); }

const char *hal_flash_backend(void) { return hal_flash_supported() ? "flash" : "unsupported"; }

bool hal_flash_geometry(hal_flash_geometry_t *g)
{
    if (!g || !hal_flash_supported()) {
        return false;
    }
    *g = (hal_flash_geometry_t){{0, SLOT_BYTES}, {SLOT_BYTES, SLOT_BYTES}, 1};
    return true;
}

static bool flash_idle(void)
{
    for (uint32_t i = 0; i < 100000000u; i++) {
        if (!(FLASH_SR & SR_BSY)) {
            return true;
        }
    }
    return false;
}

static bool flash_unlock(void)
{
    if (!flash_idle()) {
        return false;
    }
    if (FLASH_CR & CR_LOCK) {
        FLASH_KEYR = 0x45670123u;
        FLASH_KEYR = 0xCDEF89ABu;
    }
    return !(FLASH_CR & CR_LOCK);
}

static void flash_lock(void)
{
    if (!(FLASH_SR & SR_BSY)) {
        FLASH_CR = CR_LOCK;
        FLASH_SR = SR_ERRORS | SR_EOP;
    }
}

typedef struct { uint32_t primask, acr; } flash_context_t;

/* The ART data cache does not track erase or program. Turn both caches off for
 * the operation and reset them (allowed only while disabled) before restoring. */
static flash_context_t flash_enter(void)
{
    const flash_context_t c = {__get_PRIMASK(), FLASH_ACR};
    __disable_irq();
    FLASH_ACR = c.acr & ~(ACR_ICEN | ACR_DCEN);
    __DSB();
    __ISB();
    return c;
}

static void flash_leave(flash_context_t c)
{
    const uint32_t off = c.acr & ~(ACR_ICEN | ACR_DCEN);
    FLASH_ACR = off | ACR_ICRST | ACR_DCRST;
    FLASH_ACR = off;
    FLASH_ACR = c.acr;
    __DSB();
    __ISB();
    __set_PRIMASK(c.primask);
}

static bool flash_blocked(void)
{
    return arming_state() == ARM_ARMED || bench_motor_active() || gyro_manual_calibration_active();
}

bool hal_flash_read(uint32_t off, void *dst, size_t n)
{
    if (!dst || !bounds(off, n) || !hal_flash_supported() || (FLASH_SR & SR_BSY)) {
        return false;
    }
    memcpy(dst, (const void *)(uintptr_t)(CFG_BASE + off), n);
    return true;
}

bool hal_flash_erase_slot(unsigned slot)
{
    if (slot >= 2u || !hal_flash_supported() || flash_blocked()) {
        return false;
    }
    flash_iwdg_t *wd = (flash_iwdg_t *)(uintptr_t)0x40003000u;
    flash_iwdg_saved_t saved;
    /* A failed watchdog handshake must reset, never continue with an unverified timeout. */
    if (!flash_iwdg_begin(wd, &saved)) {
        for (;;) {
        }
    }
    const flash_context_t c = flash_enter();
    bool ok = flash_unlock();
    if (ok) {
        FLASH_SR = SR_ERRORS | SR_EOP;
        FLASH_CR = CR_SER | CR_SNB(FIRST_SECTOR + slot); /* PSIZE = 00: x8 */
        FLASH_CR |= CR_STRT;
        __DSB();
        ok = flash_idle() && !(FLASH_SR & SR_ERRORS);
    }
    flash_lock();
    if (!flash_iwdg_end(wd, &saved)) {
        for (;;) {
        }
    }
    flash_leave(c);
    return ok;
}

/* The source must be RAM (SRAM or CCM): flash cannot be read while it programs. */
static bool ram_source(uintptr_t a, size_t n)
{
    return (a >= 0x20000000u && a < 0x20020000u && n <= 0x20020000u - a) ||
           (a >= 0x10000000u && a < 0x10010000u && n <= 0x10010000u - a);
}

bool hal_flash_write(uint32_t off, const void *src, size_t n)
{
    if (!src || !bounds(off, n) || !hal_flash_supported() || flash_blocked() ||
        !ram_source((uintptr_t)src, n)) {
        return false;
    }
    const uint8_t *p = src;
    const flash_context_t c = flash_enter();
    bool ok = flash_unlock();
    for (size_t i = 0; ok && i < n; i++) {
        volatile uint8_t *dst = (volatile uint8_t *)(uintptr_t)(CFG_BASE + off + i);
        if ((*dst & p[i]) != p[i]) { /* programming can only clear bits */
            ok = false;
        } else if (*dst != p[i]) {
            FLASH_SR = SR_ERRORS | SR_EOP;
            FLASH_CR = CR_PG;
            *dst = p[i];
            __DSB();
            ok = flash_idle() && !(FLASH_SR & SR_ERRORS) && *dst == p[i];
        }
    }
    flash_lock();
    flash_leave(c);
    return ok;
}
