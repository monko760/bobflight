/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * STM32F405 shared helpers: pin decode, RCC gates, device identity, SPI routes.
 */
#include "hal_f4_priv.h"
#include "board/board.h"
#include <string.h>

bool hal_f4_pin_decode(hal_pin_t pin, unsigned *port, unsigned *num)
{
    if (!hal_pin_valid(pin) || HAL_PIN_PORT(pin) >= HAL_F4_GPIO_PORTS) {
        return false;
    }
    if (port) {
        *port = HAL_PIN_PORT(pin);
    }
    if (num) {
        *num = HAL_PIN_NUM(pin);
    }
    return true;
}

bool hal_f4_mmio_ok(hal_pin_t pin, unsigned *port, unsigned *num)
{
    return board_mmio_permitted() && hal_f4_pin_decode(pin, port, num);
}

void hal_f4_rcc_gpio_enable(unsigned port)
{
    if (port >= HAL_F4_GPIO_PORTS || !board_mmio_permitted()) {
        return;
    }
    HAL_F4_RCC->AHB1ENR |= 1u << port;
    (void)HAL_F4_RCC->AHB1ENR; /* ES0182: delay after enabling a clock */
}

hal_f4_gpio_regs_t *hal_f4_gpio(unsigned port)
{
    if (port >= HAL_F4_GPIO_PORTS || !board_mmio_permitted()) {
        return 0;
    }
    return (hal_f4_gpio_regs_t *)(uintptr_t)(HAL_F4_GPIOA_BASE + port * HAL_F4_GPIO_STRIDE);
}

bool hal_f4_board_ok(void)
{
    const board_t *b = board_get();
    return b && board_mmio_permitted() && !strcmp(b->mcu_family, HAL_F4_PART);
}

bool hal_f4_device_ok(void)
{
    return (HAL_F4_REG32(HAL_F4_DBGMCU_IDCODE) & 0xFFFu) == HAL_F4_DEV_ID &&
           HAL_F4_REG16(HAL_F4_FLASHSIZE) == HAL_F4_FLASH_KIB;
}

/* DS8626 table 9, STM32F405 only. Pins that gained an SPI function on later F4
 * or F7 parts (PA9/PD3 SPI2_SCK, PC1 SPI2_MOSI, PD6 SPI3_MOSI) are not here.
 * scripts/board_def.py F405_SPI_ROUTES mirrors this table. */
enum { SIG_SCK, SIG_MISO, SIG_MOSI };
#define PIN(port, num) HAL_PIN_PACK(port##u, num##u)
static const struct { uint8_t bus, sig; hal_pin_t pin; } k_spi_pins[] = {
    {1, SIG_SCK, PIN(0, 5)},   {1, SIG_SCK, PIN(1, 3)},
    {1, SIG_MISO, PIN(0, 6)},  {1, SIG_MISO, PIN(1, 4)},
    {1, SIG_MOSI, PIN(0, 7)},  {1, SIG_MOSI, PIN(1, 5)},
    {2, SIG_SCK, PIN(1, 10)},  {2, SIG_SCK, PIN(1, 13)},  {2, SIG_SCK, PIN(8, 1)},
    {2, SIG_MISO, PIN(1, 14)}, {2, SIG_MISO, PIN(2, 2)},  {2, SIG_MISO, PIN(8, 2)},
    {2, SIG_MOSI, PIN(1, 15)}, {2, SIG_MOSI, PIN(2, 3)},  {2, SIG_MOSI, PIN(8, 3)},
    {3, SIG_SCK, PIN(1, 3)},   {3, SIG_SCK, PIN(2, 10)},
    {3, SIG_MISO, PIN(1, 4)},  {3, SIG_MISO, PIN(2, 11)},
    {3, SIG_MOSI, PIN(1, 5)},  {3, SIG_MOSI, PIN(2, 12)},
};
#undef PIN

static bool spi_pin_ok(unsigned bus, unsigned sig, hal_pin_t pin)
{
    for (unsigned i = 0; i < sizeof k_spi_pins / sizeof k_spi_pins[0]; i++) {
        if (k_spi_pins[i].bus == bus && k_spi_pins[i].sig == sig && k_spi_pins[i].pin == pin) {
            return true;
        }
    }
    return false;
}

bool hal_f4_spi_route(unsigned bus, hal_pin_t sck, hal_pin_t miso, hal_pin_t mosi,
                      hal_f4_spi_route_t *out)
{
    if (!out || !spi_pin_ok(bus, SIG_SCK, sck) || !spi_pin_ok(bus, SIG_MISO, miso) ||
        !spi_pin_ok(bus, SIG_MOSI, mosi)) {
        return false;
    }
    switch (bus) {
    case 1u: *out = (hal_f4_spi_route_t){(hal_f4_spi_regs_t *)0x40013000u, 5u, true, 1u << 12}; return true;
    case 2u: *out = (hal_f4_spi_route_t){(hal_f4_spi_regs_t *)0x40003800u, 5u, false, 1u << 14}; return true;
    case 3u: *out = (hal_f4_spi_route_t){(hal_f4_spi_regs_t *)0x40003C00u, 6u, false, 1u << 15}; return true;
    default: return false;
    }
}

void hal_f4_spi_reset(const hal_f4_spi_route_t *r)
{
    volatile uint32_t *en = r->apb2 ? &HAL_F4_RCC->APB2ENR : &HAL_F4_RCC->APB1ENR;
    volatile uint32_t *rst = r->apb2 ? &HAL_F4_RCC->APB2RSTR : &HAL_F4_RCC->APB1RSTR;
    *en |= r->bit;
    (void)*en;
    *rst |= r->bit;
    *rst &= ~r->bit;
    (void)*rst;
    r->regs->CR1 = 0;
    r->regs->CR2 = 0;     /* no DMA, no interrupts, Motorola frame */
    r->regs->I2SCFGR = 0; /* SPI mode, not I2S */
}

uint32_t hal_f4_spi_prescaler(const hal_f4_spi_route_t *r, uint32_t max_hz, unsigned *br)
{
    uint32_t hz = hal_f4_pclk(r->apb2) / 2u;
    unsigned n = 0;
    while (hz > max_hz && n < 7u) {
        hz /= 2u;
        n++;
    }
    if (!hz || hz > max_hz) {
        return 0;
    }
    *br = n;
    return hz;
}
