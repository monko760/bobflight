/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * STM32F405 polled SPI for the read-only NOR flash probe. Bus and pins come
 * from the board definition; the bus must not be shared with the gyro or SD card.
 */
#include "hal/nor_probe_hw.h"
#include "board/board.h"
#include "hal_f4_priv.h"
#include <string.h>

/* One byte per exchange, polled: no wait loops in the flight schedule. */
static struct {
    const board_t *b;
    hal_f4_spi_route_t route;
    bool bound, active, sent, received, error;
    uint8_t tx, rx;
    uint64_t started;
} hw;

static void select_chip(bool select, void *ctx)
{
    (void)ctx;
    if (hw.bound) {
        hal_gpio_write(hw.b->flash_cs_pin, !select);
    }
}

static void cancel_io(void *ctx)
{
    (void)ctx;
    if (hw.bound) {
        hal_gpio_write(hw.b->flash_cs_pin, true);
        hw.route.regs->CR1 = 0;
        hw.bound = hw.active = hw.error = false;
    }
}

static void start_byte(uint8_t tx, void *ctx)
{
    (void)ctx;
    if (!hw.bound || hw.active) {
        hw.error = true;
        return;
    }
    hw.active = true;
    hw.sent = hw.received = false;
    hw.tx = tx;
    hw.started = hal_micros();
}

static int poll_byte(uint8_t *rx, void *ctx)
{
    (void)ctx;
    if (!rx || !hw.bound || hw.error) {
        return -1;
    }
    if (!hw.active) {
        return -1;
    }
    const uint64_t now = hal_micros();
    const uint32_t sr = hw.route.regs->SR;
    if (now < hw.started || now - hw.started >= 2000u || (sr & (HAL_F4_SPI_SR_MODF | HAL_F4_SPI_SR_OVR))) {
        hw.error = true;
        return -1;
    }
    if (!hw.sent) {
        if (sr & HAL_F4_SPI_SR_TXE) {
            *(volatile uint8_t *)&hw.route.regs->DR = hw.tx;
            hw.sent = true;
        }
        return 0;
    }
    if (!hw.received) {
        if (!(sr & HAL_F4_SPI_SR_RXNE)) {
            return 0;
        }
        hw.rx = *(volatile uint8_t *)&hw.route.regs->DR;
        hw.received = true;
    }
    if (hw.route.regs->SR & HAL_F4_SPI_SR_BSY) {
        return 0;
    }
    *rx = hw.rx;
    hw.active = false;
    return 1;
}

bool nor_probe_hw_bind(nor_probe_io_t *io)
{
    const board_t *b = board_get();
    hal_f4_spi_route_t route;
    unsigned br = 0;
    if (!io) {
        return false;
    }
    *io = (nor_probe_io_t){0};
    if (hw.bound || !hal_f4_board_ok() || !hal_time_high_resolution() || !b->flash_spi_bus ||
        b->flash_spi_bus == b->gyro_spi_bus || b->flash_spi_bus == b->sd_spi_bus ||
        !hal_pin_valid(b->flash_cs_pin) || b->flash_cs_pin == b->flash_sck_pin ||
        b->flash_cs_pin == b->flash_miso_pin || b->flash_cs_pin == b->flash_mosi_pin ||
        !hal_f4_spi_route(b->flash_spi_bus, b->flash_sck_pin, b->flash_miso_pin, b->flash_mosi_pin, &route) ||
        !hal_f4_spi_prescaler(&route, 500000u, &br)) {
        return false;
    }
    /* Latch CS high before it becomes an output. */
    const hal_gpio_cfg_t in = {HAL_GPIO_IN, HAL_GPIO_PULL_UP, HAL_GPIO_SPEED_MED, 0};
    const hal_gpio_cfg_t out = {HAL_GPIO_OUT, HAL_GPIO_PULL_UP, HAL_GPIO_SPEED_MED, 0};
    if (!hal_gpio_configure(b->flash_cs_pin, &in)) {
        return false;
    }
    hal_gpio_write(b->flash_cs_pin, true);
    if (!hal_gpio_configure(b->flash_cs_pin, &out)) {
        return false;
    }
    hal_f4_spi_reset(&route);
    const hal_gpio_cfg_t af = {HAL_GPIO_AF, HAL_GPIO_PULL_NONE, HAL_GPIO_SPEED_MED, route.af};
    if (!hal_gpio_configure(b->flash_sck_pin, &af) || !hal_gpio_configure(b->flash_miso_pin, &af) ||
        !hal_gpio_configure(b->flash_mosi_pin, &af)) {
        return false;
    }
    route.regs->CR1 = HAL_F4_SPI_CR1_MSTR | HAL_F4_SPI_CR1_BR(br) | HAL_F4_SPI_CR1_SSI |
                      HAL_F4_SPI_CR1_SSM | HAL_F4_SPI_CR1_SPE; /* mode 0 */
    memset(&hw, 0, sizeof hw);
    hw.b = b;
    hw.route = route;
    hw.bound = true;
    *io = (nor_probe_io_t){select_chip, start_byte, poll_byte, cancel_io, NULL};
    return true;
}
