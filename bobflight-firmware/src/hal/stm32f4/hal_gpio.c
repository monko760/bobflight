/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * STM32F405 GPIO (RM0090 section 8). Invalid pin is a no-op.
 */
#include "hal_f4_priv.h"

bool hal_gpio_configure(hal_pin_t pin, const hal_gpio_cfg_t *cfg)
{
    unsigned port, num;
    if (!cfg || !hal_f4_pin_decode(pin, &port, &num)) {
        return false;
    }
    if (!hal_f4_mmio_ok(pin, &port, &num)) {
        return true; /* accepted, but this board definition permits no MMIO */
    }
    hal_f4_rcc_gpio_enable(port);
    hal_f4_gpio_regs_t *gpio = hal_f4_gpio(port);
    if (!gpio) {
        return false;
    }
    const uint32_t shift2 = num * 2u, afr_s = (num & 7u) * 4u;
    const uint32_t mode = cfg->mode == HAL_GPIO_OUT ? 1u : cfg->mode == HAL_GPIO_AF ? 2u : 0u;
    const uint32_t pull = cfg->pull == HAL_GPIO_PULL_UP ? 1u : cfg->pull == HAL_GPIO_PULL_DOWN ? 2u : 0u;
    /* Shared port registers: an interrupt must not land inside a read-modify-write. */
    const uint32_t mask = __get_PRIMASK();
    __disable_irq();
    /* AF, speed and pull first; MODER last, so the pin never drives a stale function. */
    if (cfg->mode == HAL_GPIO_AF) {
        gpio->AFR[num >> 3] = (gpio->AFR[num >> 3] & ~(0xFu << afr_s)) | (((uint32_t)cfg->af & 0xFu) << afr_s);
    }
    gpio->OSPEEDR = (gpio->OSPEEDR & ~(3u << shift2)) | (((uint32_t)cfg->speed & 3u) << shift2);
    gpio->PUPDR = (gpio->PUPDR & ~(3u << shift2)) | (pull << shift2);
    gpio->MODER = (gpio->MODER & ~(3u << shift2)) | (mode << shift2);
    __set_PRIMASK(mask);
    return true;
}

void hal_gpio_init(hal_pin_t pin, hal_gpio_mode_t mode)
{
    const hal_gpio_cfg_t cfg = {mode, HAL_GPIO_PULL_NONE, HAL_GPIO_SPEED_HIGH, 0};
    (void)hal_gpio_configure(pin, &cfg);
}

void hal_gpio_write(hal_pin_t pin, bool high)
{
    unsigned port, num;
    if (hal_f4_mmio_ok(pin, &port, &num)) {
        hal_f4_gpio(port)->BSRR = high ? 1u << num : 1u << (num + 16u);
    }
}

bool hal_gpio_read(hal_pin_t pin)
{
    unsigned port, num;
    /* External pin level (IDR), not the output latch. */
    return hal_f4_mmio_ok(pin, &port, &num) && (hal_f4_gpio(port)->IDR & (1u << num)) != 0u;
}
