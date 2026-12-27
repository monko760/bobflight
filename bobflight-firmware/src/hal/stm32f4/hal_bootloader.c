/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * STM32F405 software reset into the ST ROM bootloader (AN2606). No flash or
 * option-byte writes. The request survives the reset in .noinit SRAM.
 */
#include "hal_f4_priv.h"
#include "board/board.h"
#include "board/pins_generated.h"
#include "bootloader_policy.h"
#include <string.h>

static volatile bl_cookie_t boot_cookie __attribute__((section(".noinit"), aligned(8)));

void hal_bootloader_early_check(void);
extern void hal_usb_cdc_bootloader_disconnect(void);

static bool rom_ok(void)
{
    /* The generated constant, because the early check runs before board_init(). */
    return !strcmp(BOARD_GENERATED_MCU_FAMILY, HAL_F4_PART) && hal_f4_device_ok() &&
           bl_vectors_valid(HAL_F4_REG32(BL_ROM_BASE), HAL_F4_REG32(BL_ROM_BASE + 4u));
}

bool hal_bootloader_supported(void) { return hal_f4_board_ok() && rom_ok(); }

bool hal_bootloader_request(void)
{
    if (!hal_bootloader_supported()) {
        return false;
    }
    __disable_irq();
    hal_usb_cdc_bootloader_disconnect();
    HAL_F4_RCC->CSR |= 1u << 24; /* RMVF: sticky flags must not outlive this request */
    boot_cookie.inverse = ~BL_MAGIC;
    boot_cookie.magic = BL_MAGIC;
    __DSB();
    NVIC_SystemReset();
}

/* No C statement, call or stack access after MSP is replaced. */
__attribute__((naked, noreturn)) static void rom_enter(uint32_t sp __attribute__((unused)),
                                                       uint32_t pc __attribute__((unused)))
{
    __asm volatile(
        "movs r2, #0\n"
        "msr control, r2\n"
        "msr basepri, r2\n"
        "msr faultmask, r2\n"
        "msr msp, r0\n"
        "dsb\n"
        "isb\n"
        "cpsie i\n"
        "bx r1\n");
}

/* First call after reset, on default clocks with interrupts still masked. */
void hal_bootloader_early_check(void)
{
    const uint32_t cause = HAL_F4_RCC->CSR;
    const bool requested = bl_cookie_consume(&boot_cookie, cause);
    HAL_F4_RCC->CSR |= 1u << 24;
    if (!requested || !rom_ok()) {
        return;
    }
    /* Let the host notice the USB detach (HSI, order of 100 ms). */
    for (volatile uint32_t settle = 200000u; settle; settle--) {
        __NOP();
    }
    SysTick->CTRL = 0;
    SysTick->LOAD = 0;
    SysTick->VAL = 0;
    for (unsigned i = 0; i < 8u; i++) {
        NVIC->ICER[i] = 0xFFFFFFFFu;
        NVIC->ICPR[i] = 0xFFFFFFFFu;
    }
    SCB->ICSR = SCB_ICSR_PENDSVCLR_Msk | SCB_ICSR_PENDSTCLR_Msk;
    HAL_F4_RCC->APB2ENR |= 1u << 14; /* SYSCFGEN */
    (void)HAL_F4_RCC->APB2ENR;
    HAL_F4_REG32(HAL_F4_SYSCFG_BASE) = (HAL_F4_REG32(HAL_F4_SYSCFG_BASE) & ~3u) | 1u; /* ROM at 0 */
    SCB->VTOR = BL_ROM_BASE;
    SCB->CPACR &= ~(0xFu << 20); /* startup enabled the FPU; the ROM expects reset state */
    const uint32_t sp = HAL_F4_REG32(BL_ROM_BASE), pc = HAL_F4_REG32(BL_ROM_BASE + 4u);
    __DSB();
    __ISB();
    rom_enter(sp, pc);
}
