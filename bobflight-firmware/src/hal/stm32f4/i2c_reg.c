/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * STM32F405 non-blocking I2C register master (RM0090 section 27). This is the
 * older event-driven block: no NBYTES/AUTOEND, so software must place ACK, POS and
 * STOP around the last bytes. The two-byte tail waits for BTF, where the bus is
 * stretched, so a slow polling loop can never over-read. 100 kHz standard mode.
 */
#include "hal/i2c_reg.h"
#include "board/board.h"
#include "hal_f4_priv.h"

typedef struct { volatile uint32_t CR1, CR2, OAR1, OAR2, DR, SR1, SR2, CCR, TRISE; } i2c_regs_t;
_Static_assert(offsetof(i2c_regs_t, TRISE) == 0x20u, "I2C TRISE offset");

#define CR1_PE    (1u << 0)
#define CR1_START (1u << 8)
#define CR1_STOP  (1u << 9)
#define CR1_ACK   (1u << 10)
#define CR1_POS   (1u << 11)
#define CR1_SWRST (1u << 15)
#define SR1_SB    (1u << 0)
#define SR1_ADDR  (1u << 1)
#define SR1_BTF   (1u << 2)
#define SR1_RXNE  (1u << 6)
#define SR1_TXE   (1u << 7)
#define SR1_AF    (1u << 10)
#define SR1_BUS_ERRORS ((1u << 8) | (1u << 9) | (1u << 11) | (1u << 14)) /* BERR ARLO OVR TIMEOUT */
#define SR2_BUSY  (1u << 1)
#define TIMEOUT_US 20000u

typedef enum {
    ST_IDLE = 0, ST_ERROR,
    ST_START_W, ST_ADDR_W, ST_REG, ST_DATA_W, ST_BTF_W,
    ST_START_R, ST_ADDR_R, ST_DATA_R, ST_STOPPING
} state_t;

static struct {
    i2c_regs_t *r;
    bool bound, read;
    state_t state;
    uint8_t addr, reg, len, idx;
    uint8_t *data;
    uint64_t start;
} g;

/* DS8626 table 9, AF4. scripts/board_def.py F405_I2C_ROUTES mirrors this table. */
#define PIN(p, n) HAL_PIN_PACK(p##u, n##u)
static const struct { uint8_t bus; bool scl; hal_pin_t pin; } k_pins[] = {
    {1, true, PIN(1, 6)},  {1, true, PIN(1, 8)},  {1, false, PIN(1, 7)}, {1, false, PIN(1, 9)},
    {2, true, PIN(1, 10)}, {2, true, PIN(5, 1)},  {2, true, PIN(7, 4)},
    {2, false, PIN(1, 11)}, {2, false, PIN(5, 0)}, {2, false, PIN(7, 5)},
    {3, true, PIN(0, 8)},  {3, true, PIN(7, 7)},  {3, false, PIN(2, 9)}, {3, false, PIN(7, 8)},
};
#undef PIN

static bool pin_ok(unsigned bus, hal_pin_t pin, bool scl)
{
    for (unsigned i = 0; i < sizeof k_pins / sizeof k_pins[0]; i++) {
        if (k_pins[i].bus == bus && k_pins[i].scl == scl && k_pins[i].pin == pin) {
            return true;
        }
    }
    return false;
}

/* SWRST also clears a BUSY flag latched from noise while the pins were set up. */
static void peripheral_reset(void)
{
    const uint32_t mhz = hal_f4_pclk(false) / 1000000u;
    g.r->CR1 = CR1_SWRST;
    (void)g.r->CR1;
    g.r->CR1 = 0;
    g.r->CR2 = mhz;            /* FREQ; no DMA, no interrupts */
    g.r->CCR = mhz * 5u;       /* standard mode: Thigh = Tlow = 5 us */
    g.r->TRISE = mhz + 1u;     /* 1000 ns maximum rise time */
    g.r->CR1 = CR1_PE;
}

static bool open_drain(hal_pin_t pin)
{
    const hal_gpio_cfg_t af = {HAL_GPIO_AF, HAL_GPIO_PULL_NONE, HAL_GPIO_SPEED_MED, 4};
    unsigned port, num;
    if (!hal_f4_mmio_ok(pin, &port, &num)) {
        return false;
    }
    hal_f4_rcc_gpio_enable(port);
    hal_f4_gpio(port)->OTYPER |= 1u << num; /* before AF: never drive the bus high */
    return hal_gpio_configure(pin, &af);
}

bool i2c_reg_bind(unsigned bus, hal_pin_t scl, hal_pin_t sda)
{
    if (g.bound || !hal_f4_board_ok() || !hal_time_high_resolution() || bus < 1u || bus > 3u ||
        !pin_ok(bus, scl, true) || !pin_ok(bus, sda, false)) {
        return false;
    }
    const uint32_t pclk = hal_f4_pclk(false);
    if (pclk < 2000000u || pclk > 42000000u) {
        return false;
    }
    if (!open_drain(scl) || !open_drain(sda)) {
        return false;
    }
    HAL_F4_RCC->APB1ENR |= 1u << (20u + bus); /* I2C1EN 21, I2C2EN 22, I2C3EN 23 */
    (void)HAL_F4_RCC->APB1ENR;
    g.r = (i2c_regs_t *)(uintptr_t)(0x40005000u + 0x400u * bus);
    peripheral_reset();
    g.bound = true;
    g.state = ST_IDLE;
    return true;
}

bool i2c_reg_begin(uint8_t addr, uint8_t reg, uint8_t *data, uint8_t len, bool read, uint64_t now)
{
    if (!g.bound || addr < 8u || addr > 0x77u || (g.state != ST_IDLE && g.state != ST_ERROR) ||
        (read && !len) || (len && !data) || (!read && len == 255u)) {
        return false;
    }
    /* Never take a bus that is in use, and never write CR1 while STOP is pending. */
    if ((g.r->SR2 & SR2_BUSY) || (g.r->CR1 & CR1_STOP)) {
        return false;
    }
    g.addr = addr;
    g.reg = reg;
    g.data = data;
    g.len = len;
    g.idx = 0;
    g.read = read;
    g.start = now;
    g.r->SR1 = 0; /* error flags are write-0-to-clear */
    g.r->CR1 = CR1_PE | CR1_ACK | CR1_START;
    g.state = ST_START_W;
    return true;
}

static int fail(bool nack)
{
    if (nack) {
        /* This master still owns the bus: end the transfer properly. */
        g.r->SR1 = 0;
        g.r->CR1 |= CR1_STOP;
    } else {
        peripheral_reset();
    }
    g.state = ST_ERROR;
    return -1;
}

/* Reading SR1 then SR2 clears ADDR and lets the first data byte clock in. */
static void address_acked_read(void)
{
    if (g.len == 1u) {
        /* NACK and STOP must both be set before that byte ends. */
        const uint32_t mask = __get_PRIMASK();
        __disable_irq();
        g.r->CR1 &= ~CR1_ACK;
        (void)g.r->SR1;
        (void)g.r->SR2;
        g.r->CR1 |= CR1_STOP;
        __set_PRIMASK(mask);
    } else if (g.len == 2u) {
        /* POS is set: ACK now applies to the second byte. */
        const uint32_t mask = __get_PRIMASK();
        __disable_irq();
        (void)g.r->SR1;
        (void)g.r->SR2;
        g.r->CR1 &= ~CR1_ACK;
        __set_PRIMASK(mask);
    } else {
        (void)g.r->SR1;
        (void)g.r->SR2;
    }
}

static void read_step(uint32_t sr1)
{
    const unsigned left = (unsigned)g.len - g.idx;
    if (g.len == 1u) {
        if (sr1 & SR1_RXNE) {
            g.data[g.idx++] = (uint8_t)g.r->DR;
            g.state = ST_STOPPING;
        }
    } else if (left == 2u) {
        /* Both last bytes are in (DR and shift register), clock stretched. */
        if (sr1 & SR1_BTF) {
            g.r->CR1 |= CR1_STOP;
            g.data[g.idx++] = (uint8_t)g.r->DR;
            g.data[g.idx++] = (uint8_t)g.r->DR;
            g.state = ST_STOPPING;
        }
    } else if (left == 3u) {
        if (sr1 & SR1_BTF) {
            g.r->CR1 &= ~CR1_ACK; /* before the read that releases the last byte */
            g.data[g.idx++] = (uint8_t)g.r->DR;
        }
    } else if (sr1 & SR1_RXNE) {
        g.data[g.idx++] = (uint8_t)g.r->DR;
    }
}

int i2c_reg_poll(uint64_t now)
{
    if (!g.bound || g.state == ST_ERROR) {
        return -1;
    }
    if (g.state == ST_IDLE) {
        return 1;
    }
    if (now < g.start || now - g.start >= TIMEOUT_US) {
        return fail(false);
    }
    const uint32_t sr1 = g.r->SR1;
    if (sr1 & SR1_BUS_ERRORS) {
        return fail(false);
    }
    if (sr1 & SR1_AF) {
        return fail(true);
    }
    switch (g.state) {
    case ST_START_W:
    case ST_START_R:
        if (sr1 & SR1_SB) {
            const bool rd = g.state == ST_START_R;
            g.r->DR = ((uint32_t)g.addr << 1) | (rd ? 1u : 0u);
            g.state = rd ? ST_ADDR_R : ST_ADDR_W;
        }
        break;
    case ST_ADDR_W:
        if (sr1 & SR1_ADDR) {
            (void)g.r->SR2;
            g.state = ST_REG;
        }
        break;
    case ST_REG:
        if (sr1 & SR1_TXE) {
            g.r->DR = g.reg;
            g.state = g.read || !g.len ? ST_BTF_W : ST_DATA_W;
        }
        break;
    case ST_DATA_W:
        if (sr1 & SR1_TXE) {
            g.r->DR = g.data[g.idx++];
            if (g.idx == g.len) {
                g.state = ST_BTF_W;
            }
        }
        break;
    case ST_BTF_W:
        if (sr1 & SR1_BTF) {
            if (g.read) {
                g.r->CR1 = CR1_PE | CR1_ACK | CR1_START | (g.len == 2u ? CR1_POS : 0u);
                g.state = ST_START_R;
            } else {
                g.r->CR1 |= CR1_STOP;
                g.state = ST_STOPPING;
            }
        }
        break;
    case ST_ADDR_R:
        if (sr1 & SR1_ADDR) {
            address_acked_read();
            g.state = ST_DATA_R;
        }
        break;
    case ST_DATA_R:
        read_step(sr1);
        break;
    case ST_STOPPING:
        if (!(g.r->CR1 & CR1_STOP) && !(g.r->SR2 & SR2_BUSY)) {
            g.state = ST_IDLE;
            return 1;
        }
        break;
    default:
        break;
    }
    return 0;
}

void i2c_reg_cancel(void)
{
    if (g.bound && g.state != ST_IDLE && g.state != ST_ERROR) {
        (void)fail(false);
    }
}
