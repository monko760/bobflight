/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * STM32F405 gyro SPI master (RM0090 section 28): 8-bit frames, software NSS,
 * bounded full-duplex transfer. Bus and pins come from the board definition.
 */
#include "hal_f4_priv.h"
#include "board/board.h"

struct hal_spi_bus { hal_f4_spi_route_t route; bool open; };
static hal_spi_bus_t g_bus;

hal_spi_bus_t *hal_spi_open_cfg(const hal_spi_cfg_t *cfg)
{
    const board_t *b = board_get();
    hal_f4_spi_route_t route;
    unsigned br = 0;
    if (!cfg || !hal_f4_board_ok() || !cfg->hz || cfg->bits != 8u || cfg->cpol > 1u || cfg->cpha > 1u ||
        cfg->bus_index != b->gyro_spi_bus || !hal_pin_valid(b->gyro_cs_pin) ||
        b->gyro_cs_pin == b->gyro_sck_pin || b->gyro_cs_pin == b->gyro_miso_pin ||
        b->gyro_cs_pin == b->gyro_mosi_pin ||
        !hal_f4_spi_route(cfg->bus_index, b->gyro_sck_pin, b->gyro_miso_pin, b->gyro_mosi_pin, &route) ||
        !hal_f4_spi_prescaler(&route, cfg->hz, &br)) {
        return 0;
    }
    g_bus.open = false;
    /* Latch CS high before it becomes an output, so the sensor is never selected by accident. */
    hal_gpio_init(b->gyro_cs_pin, HAL_GPIO_IN);
    hal_gpio_write(b->gyro_cs_pin, true);
    hal_gpio_init(b->gyro_cs_pin, HAL_GPIO_OUT);
    hal_f4_spi_reset(&route);
    const hal_gpio_cfg_t af = {HAL_GPIO_AF, HAL_GPIO_PULL_NONE, HAL_GPIO_SPEED_VERYHIGH, route.af};
    if (!hal_gpio_configure(b->gyro_sck_pin, &af) || !hal_gpio_configure(b->gyro_miso_pin, &af) ||
        !hal_gpio_configure(b->gyro_mosi_pin, &af)) {
        return 0;
    }
    route.regs->CR1 = HAL_F4_SPI_CR1_MSTR | HAL_F4_SPI_CR1_SSM | HAL_F4_SPI_CR1_SSI | HAL_F4_SPI_CR1_BR(br) |
                      (cfg->cpol ? HAL_F4_SPI_CR1_CPOL : 0u) | (cfg->cpha ? HAL_F4_SPI_CR1_CPHA : 0u);
    route.regs->CR1 |= HAL_F4_SPI_CR1_SPE;
    g_bus.route = route;
    g_bus.open = true;
    return &g_bus;
}

hal_spi_bus_t *hal_spi_open(unsigned index)
{
    const hal_spi_cfg_t cfg = {index, 1000000u, 1, 1, 8};
    return hal_spi_open_cfg(&cfg);
}

static bool wait_flag(hal_f4_spi_regs_t *r, uint32_t mask, bool set)
{
    unsigned n = 10000u;
    while (((r->SR & mask) != 0u) != set) {
        if (!--n) {
            return false;
        }
    }
    return true;
}

/* BR may only change with SPE = 0, and SPE may only clear when TXE = 1 and BSY = 0. */
uint32_t hal_spi_set_hz(hal_spi_bus_t *b, uint32_t max_hz)
{
    unsigned br = 0;
    if (!b || !b->open || !max_hz) {
        return 0;
    }
    hal_f4_spi_regs_t *r = b->route.regs;
    if (!wait_flag(r, HAL_F4_SPI_SR_TXE, true) || !wait_flag(r, HAL_F4_SPI_SR_BSY, false)) {
        return 0;
    }
    const uint32_t hz = hal_f4_spi_prescaler(&b->route, max_hz, &br);
    if (!hz) {
        return 0;
    }
    const uint32_t cr1 = r->CR1 & ~HAL_F4_SPI_CR1_SPE;
    r->CR1 = cr1;
    r->CR1 = (cr1 & ~HAL_F4_SPI_CR1_BR(7u)) | HAL_F4_SPI_CR1_BR(br);
    r->CR1 |= HAL_F4_SPI_CR1_SPE;
    return hz;
}

bool hal_spi_transfer(hal_spi_bus_t *b, hal_pin_t cs, const uint8_t *tx, uint8_t *rx, size_t len)
{
    if (!b || !b->open || !hal_pin_valid(cs) || !len) {
        return false;
    }
    hal_f4_spi_regs_t *r = b->route.regs;
    bool ok = false;
    /* A byte left by an aborted transfer would shift every later reply by one:
     * DR then SR also clears OVR. */
    (void)r->DR;
    (void)r->SR;
    hal_gpio_write(cs, false);
    for (size_t i = 0; i < len; i++) {
        if (!wait_flag(r, HAL_F4_SPI_SR_TXE, true)) {
            goto done;
        }
        *(volatile uint8_t *)&r->DR = tx ? tx[i] : 0u;
        if (!wait_flag(r, HAL_F4_SPI_SR_RXNE, true)) {
            goto done;
        }
        const uint8_t v = *(volatile uint8_t *)&r->DR;
        if (rx) {
            rx[i] = v;
        }
    }
    ok = wait_flag(r, HAL_F4_SPI_SR_BSY, false);
done:
    hal_gpio_write(cs, true);
    return ok;
}
