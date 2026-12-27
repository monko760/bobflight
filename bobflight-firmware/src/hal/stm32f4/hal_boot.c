/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * STM32F405 flight entry: startup_component.c sets VTOR, the FPU, .data and .bss
 * with interrupts masked, then calls bf_f4_component_entry(). Fault handler shows
 * the boot stage on the board's own LED; a board without led.led0 drives no pin.
 */
#include "hal/boot_crumb.h"
#include "hal_f4_priv.h"
#include "board/pins_generated.h"

extern int main(void);
extern void hal_bootloader_early_check(void);
void bf_f4_component_entry(void);
void HardFault_Handler(void);

volatile uint8_t g_boot_crumb __attribute__((section(".noinit")));

void boot_crumb_set(uint8_t stage) { g_boot_crumb = stage; }

static void early_spin(volatile uint32_t n)
{
    while (n--) {
        __NOP();
    }
}

static void led_on(bool on)
{
#if BOARD_GENERATED_LED0_PORT != 255u
    hal_f4_gpio_regs_t *g =
        (hal_f4_gpio_regs_t *)(uintptr_t)(HAL_F4_GPIOA_BASE + HAL_F4_GPIO_STRIDE * BOARD_GENERATED_LED0_PORT);
    HAL_F4_RCC->AHB1ENR |= 1u << BOARD_GENERATED_LED0_PORT;
    (void)HAL_F4_RCC->AHB1ENR;
    g->BSRR = on ? 1u << BOARD_GENERATED_LED0_NUM : 1u << (BOARD_GENERATED_LED0_NUM + 16u);
    g->MODER = (g->MODER & ~(3u << (2u * BOARD_GENERATED_LED0_NUM))) | (1u << (2u * BOARD_GENERATED_LED0_NUM));
#else
    (void)on;
#endif
}

#if BOBFLIGHT_BOOT_LED_DIAGNOSTICS
void hal_boot_diagnostic_pulse(void)
{
    led_on(true);
    early_spin(800000u);
    led_on(false);
    early_spin(400000u);
    led_on(true);
}
#endif

/* Boot stage N as N slow pulses (one long pulse for stage 0), then a fast blink. */
void HardFault_Handler(void)
{
    const unsigned stage = g_boot_crumb > 15u ? 15u : g_boot_crumb;
    __disable_irq();
    for (unsigned i = 0; i < (stage ? stage : 1u); i++) {
        led_on(true);
        early_spin(stage ? 2000000u : 10000000u);
        led_on(false);
        early_spin(2000000u);
    }
    for (;;) {
        led_on(true);
        early_spin(400000u);
        led_on(false);
        early_spin(400000u);
    }
}
void MemManage_Handler(void) __attribute__((alias("HardFault_Handler")));
void BusFault_Handler(void) __attribute__((alias("HardFault_Handler")));
void UsageFault_Handler(void) __attribute__((alias("HardFault_Handler")));

void bf_f4_component_entry(void)
{
    hal_bootloader_early_check(); /* one-shot ROM request, before any other setup */
    g_boot_crumb = BOOT_CRUMB_PRE_MAIN;
#if defined(BOBFLIGHT_PROVE_RESET) && BOBFLIGHT_PROVE_RESET
    for (;;) {
        led_on(true);
        early_spin(800000u);
        led_on(false);
        early_spin(800000u);
    }
#else
    __enable_irq();
    (void)main();
#endif
}
