/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * STM32F405 polled SPI for the SD card. PCLK/256 is at most 328 kHz here, below
 * the 400 kHz identification limit, so both speeds use the SPI block (the F745
 * backend needs GPIO edges for the slow one). The bus must not be the gyro's.
 */
#include "hal/sd_spi_hw.h"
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

static void chip_select(bool selected, void *ctx)
{
    (void)ctx;
    if (hw.bound) {
        hal_gpio_write(hw.b->sd_cs_pin, !selected);
    }
}

static void speed(sd_spi_speed_t mode, void *ctx)
{
    unsigned br = 0;
    (void)ctx;
    if (!hw.bound) {
        return;
    }
    hw.active = false;
    hw.route.regs->CR1 = 0;
    hw.error = !hal_f4_spi_prescaler(&hw.route, mode == SD_SPI_SPEED_SLOW ? 400000u : 25000000u, &br);
    if (hw.error) {
        return;
    }
    (void)hw.route.regs->DR; /* DR then SR: clear a stale byte and OVR */
    (void)hw.route.regs->SR;
    hw.route.regs->CR1 = HAL_F4_SPI_CR1_MSTR | HAL_F4_SPI_CR1_BR(br) | HAL_F4_SPI_CR1_SSI |
                         HAL_F4_SPI_CR1_SSM | HAL_F4_SPI_CR1_SPE; /* mode 0 */
}

static void exchange_start(uint8_t byte, void *ctx)
{
    (void)ctx;
    if (!hw.bound || hw.error) {
        return;
    }
    if (hw.active) {
        hw.error = true;
        return;
    }
    hw.active = true;
    hw.sent = hw.received = false;
    hw.tx = byte;
    hw.started = hal_micros();
}

static sd_spi_io_status_t exchange_poll(uint8_t *rx, void *ctx)
{
    (void)ctx;
    if (!rx || !hw.bound || hw.error) {
        return SD_SPI_IO_ERROR;
    }
    if (!hw.active) {
        return SD_SPI_IO_PENDING;
    }
    const uint64_t now = hal_micros();
    const uint32_t sr = hw.route.regs->SR;
    if (now < hw.started || now - hw.started >= 2000u || (sr & (HAL_F4_SPI_SR_MODF | HAL_F4_SPI_SR_OVR))) {
        hw.error = true;
        return SD_SPI_IO_ERROR;
    }
    if (!hw.sent) {
        if (sr & HAL_F4_SPI_SR_TXE) {
            *(volatile uint8_t *)&hw.route.regs->DR = hw.tx;
            hw.sent = true;
        }
        return SD_SPI_IO_PENDING;
    }
    if (!hw.received) {
        if (!(sr & HAL_F4_SPI_SR_RXNE)) {
            return SD_SPI_IO_PENDING;
        }
        hw.rx = *(volatile uint8_t *)&hw.route.regs->DR;
        hw.received = true;
    }
    if (hw.route.regs->SR & HAL_F4_SPI_SR_BSY) {
        return SD_SPI_IO_PENDING;
    }
    *rx = hw.rx;
    hw.active = false;
    return SD_SPI_IO_DONE;
}

bool sd_spi_hw_bind(sd_spi_io_t *io)
{
    const board_t *b = board_get();
    hal_f4_spi_route_t route;
    if (!io) {
        return false;
    }
    *io = (sd_spi_io_t){0};
    if (hw.active || !hal_f4_board_ok() || !hal_time_high_resolution() || !b->sd_spi_bus ||
        b->sd_spi_bus == b->gyro_spi_bus || !hal_pin_valid(b->sd_cs_pin) ||
        !hal_f4_spi_route(b->sd_spi_bus, b->sd_sck_pin, b->sd_miso_pin, b->sd_mosi_pin, &route)) {
        return false;
    }
    /* Latch CS high before it becomes an output. */
    const hal_gpio_cfg_t in = {HAL_GPIO_IN, HAL_GPIO_PULL_UP, HAL_GPIO_SPEED_MED, 0};
    const hal_gpio_cfg_t out = {HAL_GPIO_OUT, HAL_GPIO_PULL_UP, HAL_GPIO_SPEED_MED, 0};
    if (!hal_gpio_configure(b->sd_cs_pin, &in)) {
        return false;
    }
    hal_gpio_write(b->sd_cs_pin, true);
    if (!hal_gpio_configure(b->sd_cs_pin, &out)) {
        return false;
    }
    hal_f4_spi_reset(&route);
    const hal_gpio_cfg_t af = {HAL_GPIO_AF, HAL_GPIO_PULL_UP, HAL_GPIO_SPEED_VERYHIGH, route.af};
    if (!hal_gpio_configure(b->sd_sck_pin, &af) || !hal_gpio_configure(b->sd_miso_pin, &af) ||
        !hal_gpio_configure(b->sd_mosi_pin, &af)) {
        return false;
    }
    memset(&hw, 0, sizeof hw);
    hw.b = b;
    hw.route = route;
    hw.bound = true;
    speed(SD_SPI_SPEED_SLOW, 0);
    if (hw.error) {
        hw.bound = false;
        return false;
    }
    *io = (sd_spi_io_t){chip_select, speed, exchange_start, exchange_poll, 0};
    return true;
}

void sd_spi_hw_cancel(void)
{
    if (hw.bound) {
        hw.route.regs->CR1 = 0;
        hal_gpio_write(hw.b->sd_cs_pin, true);
        hw.active = hw.error = hw.bound = false;
    }
}
