/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * STM32F405 power ADC (RM0090 section 13): ADC1 single software conversions of
 * VBAT then current. No DMA or interrupts; polling never waits for a conversion.
 */
#include "hal_f4_priv.h"
#include "board/board.h"

typedef struct {
    volatile uint32_t SR, CR1, CR2, SMPR1, SMPR2, JOFR[4], HTR, LTR;
    volatile uint32_t SQR1, SQR2, SQR3, JSQR, JDR[4], DR;
} adc_regs_t;
_Static_assert(offsetof(adc_regs_t, SQR3) == 0x34u, "ADC SQR3 offset");
_Static_assert(offsetof(adc_regs_t, DR) == 0x4Cu, "ADC DR offset");
#define ADC1    ((adc_regs_t *)(uintptr_t)0x40012000u)
#define ADC_CCR HAL_F4_REG32(0x40012304u)
#define SR_EOC      (1u << 1)
#define CR2_ADON    (1u << 0)
#define CR2_SWSTART (1u << 30)

static bool enabled;
static unsigned phase, vbat_channel, current_channel;
static uint32_t started, cycle;
static uint16_t vbat;

/* ADC1 inputs: IN0..7 PA0..7, IN8..9 PB0..1, IN10..15 PC0..5. */
static int adc1_channel(hal_pin_t p)
{
    unsigned port, num;
    if (!hal_f4_pin_decode(p, &port, &num)) {
        return -1;
    }
    if (port == 0u && num <= 7u) return (int)num;
    if (port == 1u && num <= 1u) return (int)(8u + num);
    if (port == 2u && num <= 5u) return (int)(10u + num);
    return -1;
}

static void pin_analog(hal_pin_t p)
{
    const unsigned port = HAL_PIN_PORT(p), shift = 2u * HAL_PIN_NUM(p);
    hal_f4_rcc_gpio_enable(port);
    hal_f4_gpio(port)->PUPDR &= ~(3u << shift);
    hal_f4_gpio(port)->MODER |= 3u << shift;
}

static void sample_480(unsigned ch)
{
    if (ch <= 9u) {
        ADC1->SMPR2 |= 7u << (3u * ch);
    } else {
        ADC1->SMPR1 |= 7u << (3u * (ch - 10u));
    }
}

static void start(unsigned ch, uint32_t now)
{
    started = now;
    ADC1->SR = 0;
    ADC1->SQR3 = ch;
    ADC1->CR2 |= CR2_SWSTART;
}

void hal_power_adc_init(hal_pin_t voltage, hal_pin_t current)
{
    const int vch = adc1_channel(voltage), cch = adc1_channel(current);
    enabled = false;
    phase = 0;
    if (!hal_f4_board_ok() || vch < 0 || cch < 0 || voltage == current) {
        return;
    }
    vbat_channel = (unsigned)vch;
    current_channel = (unsigned)cch;
    pin_analog(voltage);
    pin_analog(current);
    HAL_F4_RCC->APB2ENR |= 1u << 8; /* ADC1EN */
    (void)HAL_F4_RCC->APB2ENR;
    ADC1->CR2 = 0;
    ADC1->CR1 = 0; /* 12 bit, no scan, no interrupts */
    ADC_CCR = (ADC_CCR & ~(3u << 16)) | (1u << 16); /* ADCPRE = PCLK2 / 4 = 21 MHz (max 36) */
    sample_480(vbat_channel);
    sample_480(current_channel);
    ADC1->SQR1 = 0; /* one conversion */
    ADC1->SQR2 = 0;
    ADC1->SQR3 = vbat_channel;
    ADC1->SR = 0;
    ADC1->CR2 = CR2_ADON; /* first conversion is at least 50 ms later (tSTAB 3 us) */
    cycle = hal_millis();
    enabled = true;
}

bool hal_power_adc_poll(uint16_t *voltage, uint16_t *current)
{
    if (!enabled || !voltage || !current) {
        return false;
    }
    const uint32_t now = hal_millis();
    if (!phase) {
        if ((uint32_t)(now - cycle) < 50u) {
            return false;
        }
        cycle = now;
        phase = 1;
        start(vbat_channel, now);
        return false;
    }
    if ((uint32_t)(now - started) > 10u) {
        ADC1->CR2 = 0;
        ADC1->SR = 0;
        ADC1->CR2 = CR2_ADON;
        phase = 0;
        return false;
    }
    if (!(ADC1->SR & SR_EOC)) {
        return false;
    }
    const uint16_t value = (uint16_t)ADC1->DR; /* reading DR clears EOC */
    if (phase == 1u) {
        vbat = value;
        phase = 2;
        start(current_channel, now);
        return false;
    }
    *voltage = vbat;
    *current = value;
    phase = 0;
    return true;
}
