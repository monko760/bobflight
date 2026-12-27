/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * STM32F405 clock and time (RM0090 sections 3.5, 5 and 7). 168 MHz from the
 * board crystal, 48 MHz USB from PLLQ. The PLL bring-up itself is the owned
 * clock_start component; this file adds the inherited-state reset, the HSI
 * fallback, the flash accelerator and the DWT/SysTick time base.
 */
#include "hal/hal.h"
#include "hal_f4_priv.h"
#include "board/board.h"
#include "hal/cycle_clock.h"
#include "clock_mmio.h"

uint32_t SystemCoreClock = 16000000u; /* HSI until the PLL runs */

static volatile uint32_t g_ms;
static volatile uint64_t g_tick_us;
static uint64_t g_last_us;
static cycle_clock_t g_cycle_clock;
static volatile bool g_dwt_ready;
static uint32_t g_time_core_hz;
static const char *g_usb_clk_src = "hsi-raw";

#define POLL_BUDGET 1000000u
#define PWR_CR      HAL_F4_REG32(HAL_F4_PWR_BASE + 0x00u)
#define PWR_CSR     HAL_F4_REG32(HAL_F4_PWR_BASE + 0x04u)
#define FLASH_ACR   HAL_F4_REG32(HAL_F4_FLASH_BASE + 0x00u)
#define CR_HSION    (1u << 0)
#define CR_HSIRDY   (1u << 1)
#define CR_HSEON    (1u << 16)
#define CR_HSERDY   (1u << 17)
#define CR_HSEBYP   (1u << 18)
#define CR_CSSON    (1u << 19)
#define CR_PLLON    (1u << 24)
#define CR_PLLRDY   (1u << 25)
#define CR_PLLI2SON (1u << 26)
#define CR_PLLI2SRDY (1u << 27)
#define CFGR_SW     0x3u
#define CFGR_SWS    0xCu
#define ACR_LATENCY 0x7u  /* 3 bits on STM32F405; the F7 field is 4 */
#define ACR_PRFTEN  (1u << 8)
#define ACR_ICEN    (1u << 9)
#define ACR_DCEN    (1u << 10)
#define VOS_SCALE1  (1u << 14)

uint32_t tusb_time_millis_api(void);

/* Called only with interrupts masked, including from SysTick. */
static void clock_fold_cycles(void)
{
    if (!g_dwt_ready) {
        return;
    }
    if (SystemCoreClock != g_time_core_hz || !(CoreDebug->DEMCR & CoreDebug_DEMCR_TRCENA_Msk) ||
        !(DWT->CTRL & DWT_CTRL_CYCCNTENA_Msk)) {
        g_dwt_ready = false;
    } else {
        (void)cycle_clock_update(&g_cycle_clock, DWT->CYCCNT);
    }
}

void SysTick_Handler(void)
{
    const uint32_t mask = __get_PRIMASK();
    __disable_irq();
    g_ms++;
    g_tick_us += 1000u;
    clock_fold_cycles(); /* extend CYCCNT before its 25 s wrap */
    __set_PRIMASK(mask);
}

static bool wait_reg(volatile uint32_t *reg, uint32_t mask, uint32_t want)
{
    for (uint32_t n = POLL_BUDGET; n; n--) {
        if ((*reg & mask) == want) {
            return true;
        }
    }
    return false;
}

/* The ROM bootloader or a failed crystal start can leave clocks running. Select
 * HSI first, then stop everything else: the state clock_start.c requires. */
static bool clock_reset_to_hsi(void)
{
    hal_f4_rcc_regs_t *rcc = HAL_F4_RCC;
    rcc->CR |= CR_HSION;
    if (!wait_reg(&rcc->CR, CR_HSIRDY, CR_HSIRDY)) {
        return false;
    }
    rcc->CFGR &= ~CFGR_SW;
    if (!wait_reg(&rcc->CFGR, CFGR_SWS, 0u)) {
        return false;
    }
    SystemCoreClock = 16000000u;
    rcc->CR &= ~(CR_PLLON | CR_PLLI2SON | CR_HSEON | CR_CSSON);
    if (!wait_reg(&rcc->CR, CR_PLLRDY | CR_PLLI2SRDY | CR_HSERDY, 0u)) {
        return false;
    }
    rcc->CR &= ~CR_HSEBYP; /* writable only while HSE is off */
    rcc->CFGR &= ~0xFCF0u; /* HPRE, PPRE1, PPRE2 = /1 */
    return true;
}

/* HSI 16 MHz / M16 * N336 / P2 = 168 MHz, / Q7 = 48 MHz. HSI is a +-1% part at
 * best, outside the USB clock tolerance on paper, so this is a fallback only. */
static bool clock_hsi_pll(void)
{
    hal_f4_rcc_regs_t *rcc = HAL_F4_RCC;
    rcc->APB1ENR |= 1u << 28; /* PWREN */
    (void)rcc->APB1ENR;
    PWR_CR |= VOS_SCALE1;
    FLASH_ACR = (FLASH_ACR & ~ACR_LATENCY) | 5u;
    if (!wait_reg(&FLASH_ACR, ACR_LATENCY, 5u)) {
        return false;
    }
    rcc->CFGR = (rcc->CFGR & ~0xFCF0u) | (5u << 10) | (4u << 13); /* AHB/1 APB1/4 APB2/2 */
    /* Bits outside M/N/P/SRC/Q are reserved and keep their reset value. */
    rcc->PLLCFGR = (rcc->PLLCFGR & ~0x0F437FFFu) | 16u | (336u << 6) | (7u << 24);
    rcc->CR |= CR_PLLON;
    if (!wait_reg(&rcc->CR, CR_PLLRDY, CR_PLLRDY) || !wait_reg(&PWR_CSR, VOS_SCALE1, VOS_SCALE1)) {
        return false;
    }
    rcc->CFGR = (rcc->CFGR & ~CFGR_SW) | 2u;
    if (!wait_reg(&rcc->CFGR, CFGR_SWS, 2u << 2)) {
        return false;
    }
    __DSB();
    __ISB();
    return true;
}

/* ART accelerator: 5 wait states cost most of the CPU without it. */
static void flash_accelerator_on(void)
{
    uint32_t acr = FLASH_ACR | ACR_ICEN | ACR_DCEN;
    if ((HAL_F4_REG32(HAL_F4_DBGMCU_IDCODE) >> 16) != HAL_F4_REV_A) {
        acr |= ACR_PRFTEN;
    }
    FLASH_ACR = acr;
    (void)FLASH_ACR;
}

const char *hal_clock_usb_src(void) { return g_usb_clk_src; }

void hal_clock_init(uint32_t hse_mhz)
{
    g_usb_clk_src = "hsi-raw";
    if (board_mmio_permitted()) {
        bf_f4_clock_plan_t plan;
        const uint32_t mask = __get_PRIMASK();
        __disable_irq();
        if (hse_mhz && clock_reset_to_hsi() &&
            bf_f405_clock_mmio_start(hse_mhz * 1000000u, 3300u, POLL_BUDGET, &plan) == BF_F4_CLOCK_START_OK) {
            SystemCoreClock = plan.sysclk_hz;
            g_usb_clk_src = "hse-pll";
        } else if (clock_reset_to_hsi() && clock_hsi_pll()) {
            SystemCoreClock = 168000000u;
            g_usb_clk_src = "hsi-pll";
        } else {
            /* No 48 MHz clock: keep running on HSI, without USB. */
            (void)clock_reset_to_hsi();
        }
        flash_accelerator_on();
        __set_PRIMASK(mask);
    }
    (void)SysTick_Config(SystemCoreClock / 1000u);
    NVIC_SetPriority(SysTick_IRQn, 0);
}

void hal_time_init(void)
{
    const uint32_t mask = __get_PRIMASK();
    __disable_irq();
    g_ms = 0;
    g_tick_us = 0;
    g_last_us = 0;
    g_dwt_ready = false;
    g_time_core_hz = SystemCoreClock;
    if (board_mmio_permitted() && cycle_clock_init(&g_cycle_clock, SystemCoreClock, 0)) {
        CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;
        __DSB();
        __ISB();
        if (!(DWT->CTRL & DWT_CTRL_NOCYCCNT_Msk)) {
            DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;
            __DSB();
            __ISB();
            const uint32_t before = DWT->CYCCNT;
            for (volatile unsigned i = 0; i < 64u; i++) {
                __NOP();
            }
            const uint32_t after = DWT->CYCCNT;
            if (after != before) {
                (void)cycle_clock_init(&g_cycle_clock, SystemCoreClock, after);
                g_dwt_ready = true;
            }
        }
    }
    __set_PRIMASK(mask);
}

uint32_t hal_millis(void) { return g_ms; }
uint32_t hal_core_clock_hz(void) { return SystemCoreClock; }

bool hal_time_high_resolution(void)
{
    const uint32_t mask = __get_PRIMASK();
    __disable_irq();
    clock_fold_cycles();
    const bool ready = g_dwt_ready;
    __set_PRIMASK(mask);
    return ready;
}

const char *hal_time_source(void)
{
    return hal_time_high_resolution() ? "dwt-cyccnt" : "systick-ms-fallback";
}

uint64_t hal_micros(void)
{
    const uint32_t mask = __get_PRIMASK();
    __disable_irq();
    clock_fold_cycles();
    uint64_t now = g_dwt_ready ? g_cycle_clock.us : g_tick_us;
    if (now < g_last_us) {
        now = g_last_us; /* a latched fallback never moves time backwards */
    } else {
        g_last_us = now;
    }
    __set_PRIMASK(mask);
    return now;
}

/* Bounded even if SysTick never advances: each pass costs more than one cycle. */
void hal_delay_ms(uint32_t ms)
{
    const uint32_t start = g_ms;
    const uint64_t limit = (uint64_t)(SystemCoreClock / 1000u) * (ms ? ms : 1u);
    for (uint64_t spins = 0; (uint32_t)(g_ms - start) < ms && spins < limit; spins++) {
        __NOP();
    }
}

/* TinyUSB bare-metal time (OPT_OS_NONE). */
uint32_t tusb_time_millis_api(void) { return g_ms; }

/* Bounded wait used by the vendored DWC2 driver on STM32F405. */
bool bf_f405_usb_wait_us(uint32_t delay_us, uint32_t poll_budget);
bool bf_f405_usb_wait_us(uint32_t delay_us, uint32_t poll_budget)
{
    const uint64_t start = hal_micros();
    while (poll_budget--) {
        if (hal_micros() - start > delay_us) {
            return true;
        }
    }
    return false;
}
