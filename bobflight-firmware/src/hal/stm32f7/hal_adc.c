/* SPDX-License-Identifier: Apache-2.0
 * STM32F745 RM0385 section 15. ADC1 single software conversions,
 * no DMA or interrupt changes; polling never waits for conversion completion.
 */
#include "hal/stm32f7/hal_f7_priv.h"
#include "board/board.h"
#include <string.h>
typedef struct {
    volatile uint32_t SR, CR1, CR2, SMPR1, SMPR2, JOFR[4], HTR, LTR;
    volatile uint32_t SQR1, SQR2, SQR3, JSQR, JDR[4], DR;
} adc_regs_t;
_Static_assert(offsetof(adc_regs_t, DR)==0x4c, "ADC DR layout");
#define ADC1 ((adc_regs_t *)(uintptr_t)0x40012000u)
#define ADC_CCR (*(volatile uint32_t *)(uintptr_t)0x40012304u)
static unsigned vbat_channel=13u, current_channel=12u;
/* ADC1 external channels on STM32F4/F7: IN0..7 PA0..7, IN8..9 PB0..1, IN10..15 PC0..5. */
static int adc1_channel(hal_pin_t p){
    if(!hal_pin_valid(p))return -1;
    unsigned port=HAL_PIN_PORT(p), num=HAL_PIN_NUM(p);
    if(port==0u&&num<=7u)return (int)num;
    if(port==1u&&num<=1u)return (int)(8u+num);
    if(port==2u&&num<=5u)return (int)(10u+num);
    return -1;
}
static void adc_pin_analog(hal_pin_t p){
    unsigned port=HAL_PIN_PORT(p), shift=2u*HAL_PIN_NUM(p);
    hal_f7_rcc_gpio_enable(port);
    hal_f7_gpio_regs_t *gpio=hal_f7_gpio(port);
    gpio->MODER |= 3u<<shift;
    gpio->PUPDR &= ~(3u<<shift);
}
static void adc_sample_time(unsigned ch){
    /* 480-cycle sampling, as audited for the Kakute channels. */
    if(ch<=9u)ADC1->SMPR2=(ADC1->SMPR2&~(7u<<(3u*ch)))|(7u<<(3u*ch));
    else ADC1->SMPR1=(ADC1->SMPR1&~(7u<<(3u*(ch-10u))))|(7u<<(3u*(ch-10u)));
}
static bool enabled;
static unsigned phase;
static uint32_t started, cycle;
static uint16_t vbat;
void hal_power_adc_init(hal_pin_t voltage, hal_pin_t current) {
    enabled=false; phase=0;
    /* ADC1 exists on STM32F745 (the audited power-ADC backend). Channels come
     * from the board's generated vbat/current pins, never from a board name. */
    const board_t *b=board_get();
    int vch=adc1_channel(voltage), cch=adc1_channel(current);
    if (!b || !board_mmio_permitted() || strcmp(b->mcu_family,"STM32F745") || vch<0 || cch<0 || voltage==current) return;
    vbat_channel=(unsigned)vch; current_channel=(unsigned)cch;
    adc_pin_analog(voltage); adc_pin_analog(current);
    HAL_F7_RCC->APB2ENR |= 1u<<8;
    (void)HAL_F7_RCC->APB2ENR;
    ADC1->CR2=0; ADC1->CR1=0;
    /* PCLK2 / 8 stays below 36 MHz even at maximum supported clock. */
    ADC_CCR=(ADC_CCR & ~(3u<<16)) | (3u<<16);
    adc_sample_time(vbat_channel); adc_sample_time(current_channel);
    ADC1->SQR1=0; ADC1->SQR2=0; ADC1->SQR3=vbat_channel;
    ADC1->SR=0; ADC1->CR2=1; /* ADON; first conversion delayed >=50ms. */
    cycle=hal_millis(); enabled=true;
}
bool hal_power_adc_poll(uint16_t *voltage, uint16_t *current) {
    if (!enabled || !voltage || !current) return false;
    uint32_t now=hal_millis();
    if (!phase) {
        if ((uint32_t)(now-cycle)<50u) return false;
        cycle=now; started=now; phase=1;
        ADC1->SR=0; ADC1->SQR3=vbat_channel; ADC1->CR2 |= 1u<<30;
        return false;
    }
    if ((uint32_t)(now-started)>10u) {
        ADC1->CR2=0; ADC1->SR=0; ADC1->CR2=1; phase=0;
        return false;
    }
    if (!(ADC1->SR & (1u<<1))) return false;
    uint16_t value=(uint16_t)ADC1->DR;
    if (phase==1) {
        vbat=value; phase=2; started=now;
        ADC1->SR=0; ADC1->SQR3=current_channel; ADC1->CR2 |= 1u<<30;
        return false;
    }
    *voltage=vbat; *current=value; phase=0;
    return true;
}
