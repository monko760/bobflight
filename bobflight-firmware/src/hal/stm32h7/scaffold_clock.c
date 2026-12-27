/* Copyright 2026 Robert Leclercq. SPDX-License-Identifier: Apache-2.0 */
/*
 * STM32H743 foundation scaffold clock and timebase.
 *
 * FOUNDATION / SCAFFOLD ONLY. Not flight-ready and not hardware-qualified.
 *
 * Clock: after reset the STM32H743 runs from HSI divided to 64 MHz (RM0433 Rev 9
 * RCC reset description). This scaffold deliberately leaves the clock tree at its
 * reset state: no PLL, no voltage scaling and no flash wait-state changes. A real
 * H743 clock plan (up to 480 MHz, DS12110) is future work.
 *
 * Timebase: SysTick at the reset CPU clock, 1 ms tick, polled millisecond counter.
 */
#include <stdint.h>
#include "stm32h743_regs.h"

#define H743_RESET_CPU_HZ 64000000u   /* HSI 64 MHz after reset */

static volatile uint32_t s_millis;

void bf_h743_scaffold_clock_init(void)
{
    /* Intentionally no RCC writes: stay on the reset clock. */
}

void bf_h743_scaffold_timebase_init(void)
{
    H743_SYST_RVR = (H743_RESET_CPU_HZ / 1000u) - 1u;
    H743_SYST_CVR = 0u;
    H743_SYST_CSR = H743_SYST_CSR_CLKSOURCE | H743_SYST_CSR_ENABLE;   /* no interrupt */
    s_millis = 0u;
}

/* Poll COUNTFLAG (bit 16) and count elapsed 1 ms periods. Scaffold only. */
uint32_t bf_h743_scaffold_millis(void)
{
    if (H743_SYST_CSR & (1u << 16)) s_millis++;
    return s_millis;
}
