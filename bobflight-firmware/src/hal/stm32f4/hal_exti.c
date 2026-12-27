/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * STM32F405 EXTI (RM0090 sections 9.2 and 12.3). One line per pin number; the
 * port comes from SYSCFG_EXTICRx. Rising edge (data-ready push-pull, active high).
 * Without a callback the line is routed but left masked: nothing would consume it.
 */
#include "hal_f4_priv.h"

typedef struct { volatile uint32_t IMR, EMR, RTSR, FTSR, SWIER, PR; } exti_regs_t;
_Static_assert(offsetof(exti_regs_t, PR) == 0x14u, "EXTI PR offset");
#define EXTI ((exti_regs_t *)(uintptr_t)HAL_F4_EXTI_BASE)
#define SYSCFG_EXTICR(i) HAL_F4_REG32(HAL_F4_SYSCFG_BASE + 0x08u + 4u * (i))

static struct { hal_exti_cb_t cb; void *ctx; hal_pin_t pin; } g_line[16];

static IRQn_Type line_irq(unsigned num)
{
    return num <= 4u ? (IRQn_Type)((unsigned)EXTI0_IRQn + num) : num <= 9u ? EXTI9_5_IRQn : EXTI15_10_IRQn;
}

bool hal_exti_attach(hal_pin_t pin, hal_exti_cb_t cb, void *ctx)
{
    unsigned port, num;
    if (!hal_f4_board_ok() || !hal_f4_mmio_ok(pin, &port, &num)) {
        return false;
    }
    /* A line belongs to one pin: PA5 and PB5 cannot both use EXTI5. */
    if (g_line[num].cb && g_line[num].pin != pin) {
        return false;
    }
    hal_gpio_init(pin, HAL_GPIO_IN);
    HAL_F4_RCC->APB2ENR |= 1u << 14; /* SYSCFGEN */
    (void)HAL_F4_RCC->APB2ENR;
    const uint32_t bit = 1u << num, shift = (num & 3u) * 4u;
    const uint32_t mask = __get_PRIMASK();
    __disable_irq();
    EXTI->IMR &= ~bit;
    EXTI->EMR &= ~bit;
    SYSCFG_EXTICR(num >> 2) = (SYSCFG_EXTICR(num >> 2) & ~(0xFu << shift)) | (port << shift);
    EXTI->RTSR |= bit;
    EXTI->FTSR &= ~bit;
    EXTI->PR = bit; /* write 1 to clear */
    g_line[num].cb = cb;
    g_line[num].ctx = ctx;
    g_line[num].pin = pin;
    if (cb) {
        EXTI->IMR |= bit;
        NVIC_SetPriority(line_irq(num), 3);
        NVIC_EnableIRQ(line_irq(num));
    }
    __set_PRIMASK(mask);
    return true;
}

static void dispatch(unsigned first, unsigned last)
{
    const uint32_t pending = EXTI->PR & EXTI->IMR;
    for (unsigned n = first; n <= last; n++) {
        if (pending & (1u << n)) {
            EXTI->PR = 1u << n;
            if (g_line[n].cb) {
                g_line[n].cb(g_line[n].ctx);
            }
        }
    }
    __DSB(); /* the clear must reach EXTI before exception return */
}

void EXTI0_IRQHandler(void) { dispatch(0, 0); }
void EXTI1_IRQHandler(void) { dispatch(1, 1); }
void EXTI2_IRQHandler(void) { dispatch(2, 2); }
void EXTI3_IRQHandler(void) { dispatch(3, 3); }
void EXTI4_IRQHandler(void) { dispatch(4, 4); }
void EXTI9_5_IRQHandler(void) { dispatch(5, 9); }
void EXTI15_10_IRQHandler(void) { dispatch(10, 15); }
