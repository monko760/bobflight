/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * STM32F405 DShot output: timer burst DMA. Board definitions supply the pin,
 * timer and channel of each motor; any mix of the implemented routes works.
 *
 * Each timer's update event moves one row of four compare values to CCR1..CCR4
 * through TIMx_DMAR (RM0090 sections 17.3 / 18.3 "DMA burst mode"). One stream per
 * timer, RM0090 DMA request mapping tables, all distinct:
 *   TIM1_UP DMA2 S5/C6   TIM8_UP DMA2 S1/C7   TIM2_UP DMA1 S1/C3
 *   TIM3_UP DMA1 S2/C5   TIM4_UP DMA1 S6/C2   TIM5_UP DMA1 S0/C6
 *
 * Transfers are 32 bits wide on both sides. A 16-bit write to an APB register is
 * duplicated into both halves by the bridge, and TIM2/TIM5 have 32-bit compare
 * registers: a duplicated value would exceed ARR and hold the motor pin high.
 */
#include "hal_f4_priv.h"
#include "board/board.h"
#include <string.h>

#define R(base, offset) HAL_F4_REG32((base) + (offset))
#define MOTORS       4u
#define FRAME_SLOTS  20u /* 16 bits and 4 idle slots */
#define DMA1_BASE    0x40026000u
#define DMA2_BASE    0x40026400u
#define TIM_CR1      0x00u
#define TIM_DIER     0x0Cu
#define TIM_SR       0x10u
#define TIM_EGR      0x14u
#define TIM_CCMR1    0x18u
#define TIM_CCMR2    0x1Cu
#define TIM_CCER     0x20u
#define TIM_CNT      0x24u
#define TIM_PSC      0x28u
#define TIM_ARR      0x2Cu
#define TIM_CCR(c)   (0x34u + 4u * (c))
#define TIM_BDTR     0x44u
#define TIM_DCR      0x48u
#define TIM_DMAR     0x4Cu
#define DMA_CR       0x00u
#define DMA_NDTR     0x04u
#define DMA_PAR      0x08u
#define DMA_M0AR     0x0Cu
#define DMA_FCR      0x14u
#define DMA_CR_EN    (1u << 0)
#define DMA_CR_TCIE  (1u << 4)
/* High priority, 32-bit memory and peripheral, memory increment, memory to peripheral. */
#define DMA_CR_TX ((2u << 16) | (2u << 13) | (2u << 11) | (1u << 10) | (1u << 6))

struct hal_tim_dma { unsigned index; bool open; };

typedef struct {
    uint8_t tim, stream, chsel, enable_bit;
    bool apb2; /* TIM1 and TIM8: APB2 clock and a main output enable */
    uint32_t base, dma;
} tx_route_t;

static const tx_route_t k_routes[] = {
    {1, 5, 6, 0, true, 0x40010000u, DMA2_BASE},  {8, 1, 7, 1, true, 0x40010400u, DMA2_BASE},
    {2, 1, 3, 0, false, 0x40000000u, DMA1_BASE}, {3, 2, 5, 1, false, 0x40000400u, DMA1_BASE},
    {4, 6, 2, 2, false, 0x40000800u, DMA1_BASE}, {5, 0, 6, 3, false, 0x40000C00u, DMA1_BASE},
};

/* DS8626 table 9. PA11 (TIM1_CH4) is left out: it is USB D-.
 * scripts/board_def.py F405_MOTOR_ROUTES mirrors this table. */
#define PIN(p, n) HAL_PIN_PACK(p##u, n##u)
static const struct { uint8_t tim, ch, af; hal_pin_t pin; } k_pins[] = {
    {1, 1, 1, PIN(0, 8)},  {1, 2, 1, PIN(0, 9)},  {1, 3, 1, PIN(0, 10)},
    {1, 1, 1, PIN(4, 9)},  {1, 2, 1, PIN(4, 11)}, {1, 3, 1, PIN(4, 13)}, {1, 4, 1, PIN(4, 14)},
    {2, 1, 1, PIN(0, 0)},  {2, 2, 1, PIN(0, 1)},  {2, 3, 1, PIN(0, 2)},  {2, 4, 1, PIN(0, 3)},
    {2, 1, 1, PIN(0, 5)},  {2, 1, 1, PIN(0, 15)}, {2, 2, 1, PIN(1, 3)},
    {2, 3, 1, PIN(1, 10)}, {2, 4, 1, PIN(1, 11)},
    {3, 1, 2, PIN(0, 6)},  {3, 2, 2, PIN(0, 7)},  {3, 3, 2, PIN(1, 0)},  {3, 4, 2, PIN(1, 1)},
    {3, 1, 2, PIN(1, 4)},  {3, 2, 2, PIN(1, 5)},
    {3, 1, 2, PIN(2, 6)},  {3, 2, 2, PIN(2, 7)},  {3, 3, 2, PIN(2, 8)},  {3, 4, 2, PIN(2, 9)},
    {4, 1, 2, PIN(1, 6)},  {4, 2, 2, PIN(1, 7)},  {4, 3, 2, PIN(1, 8)},  {4, 4, 2, PIN(1, 9)},
    {4, 1, 2, PIN(3, 12)}, {4, 2, 2, PIN(3, 13)}, {4, 3, 2, PIN(3, 14)}, {4, 4, 2, PIN(3, 15)},
    {5, 1, 2, PIN(0, 0)},  {5, 2, 2, PIN(0, 1)},  {5, 3, 2, PIN(0, 2)},  {5, 4, 2, PIN(0, 3)},
    {8, 1, 3, PIN(2, 6)},  {8, 2, 3, PIN(2, 7)},  {8, 3, 3, PIN(2, 8)},  {8, 4, 3, PIN(2, 9)},
};
#undef PIN

typedef struct {
    const tx_route_t *r;
    uint32_t period, ccer_on, ccer_pol;
} group_t;

static hal_tim_dma_t slots[MOTORS];
static group_t groups[MOTORS];
static unsigned group_count, motor_group[MOTORS], motor_cc[MOTORS];
static uint8_t motor_af[MOTORS];
static bool ic_coupled, initialized, inverted;
static uint32_t bit_rate = 300000u; /* DShot300 until set_bit_rate() */
static unsigned pending;
/* A frame is dropped whole while the previous burst still runs: motors are
 * submitted in increasing slot order, so an index <= the last one is a new frame. */
static bool dropping, last_busy;
static unsigned drop_last;
/* SRAM, not CCM: DMA cannot reach CCM. */
static uint32_t frames[MOTORS][FRAME_SLOTS][4] __attribute__((section(".dma"), aligned(4)));

static uint32_t stream_regs(const tx_route_t *r) { return r->dma + 0x10u + 0x18u * r->stream; }

static unsigned flag_shift(unsigned stream)
{
    static const uint8_t shift[4] = {0, 6, 16, 22};
    return shift[stream & 3u];
}

static uint8_t pin_af(unsigned tim, unsigned ch, hal_pin_t pin)
{
    for (unsigned i = 0; i < sizeof k_pins / sizeof k_pins[0]; i++) {
        if (k_pins[i].tim == tim && k_pins[i].ch == ch && k_pins[i].pin == pin) {
            return k_pins[i].af;
        }
    }
    return 0;
}

static bool bind_routes(const board_t *b)
{
    if (!b || b->motor_count < MOTORS) {
        return false;
    }
    group_count = 0;
    memset(groups, 0, sizeof groups);
    for (unsigned i = 0; i < MOTORS; i++) {
        const unsigned tim = b->motors[i].timer, ch = b->motors[i].channel;
        motor_af[i] = pin_af(tim, ch, b->motors[i].pin);
        if (!motor_af[i]) {
            return false;
        }
        for (unsigned j = 0; j < i; j++) {
            if (b->motors[j].pin == b->motors[i].pin ||
                (b->motors[j].timer == tim && b->motors[j].channel == ch)) {
                return false;
            }
        }
        unsigned g = 0;
        while (g < group_count && groups[g].r->tim != tim) {
            g++;
        }
        if (g == group_count) {
            for (unsigned j = 0; j < sizeof k_routes / sizeof k_routes[0]; j++) {
                if (k_routes[j].tim == tim) {
                    groups[g].r = &k_routes[j];
                }
            }
            if (!groups[g].r) {
                return false;
            }
            group_count++;
        }
        motor_group[i] = g;
        motor_cc[i] = ch - 1u;
        groups[g].ccer_on |= 1u << (4u * (ch - 1u));
        groups[g].ccer_pol |= 2u << (4u * (ch - 1u));
    }
    /* hal_tim_ic.c captures for group 0 = TIM3 and group 1 = TIM1 only. */
    ic_coupled = group_count == 2u && groups[0].r->tim == 3u && groups[1].r->tim == 1u;
    return true;
}

static void quiesce(unsigned g)
{
    if (ic_coupled) {
        hal_f4_dshot_ic_quiesce(g);
    }
}

static bool disable_stream(const tx_route_t *r)
{
    const uint32_t s = stream_regs(r);
    R(s, DMA_CR) &= ~DMA_CR_EN;
    for (unsigned n = 0; n < 64u; n++) {
        if (!(R(s, DMA_CR) & DMA_CR_EN)) {
            return true;
        }
    }
    return false;
}

/* Zero the preload registers and load them, so the ACTIVE compares are zero:
 * PWM1 drives the pin from CNT < CCR even while the counter is stopped. */
static void outputs_idle(uint32_t t)
{
    R(t, TIM_DIER) = 0;
    R(t, TIM_CR1) = 0;
    for (unsigned c = 0; c < 4u; c++) {
        R(t, TIM_CCR(c)) = 0;
    }
    R(t, TIM_EGR) = 1; /* UG */
}

static void stop(void)
{
    dropping = false;
    pending = 0;
    for (unsigned g = 0; g < group_count; g++) {
        outputs_idle(groups[g].r->base);
        (void)disable_stream(groups[g].r);
    }
}

static bool apply_pins(const board_t *b)
{
    bool ok = true;
    for (unsigned i = 0; i < MOTORS; i++) {
        const hal_gpio_cfg_t af = {HAL_GPIO_AF, inverted ? HAL_GPIO_PULL_UP : HAL_GPIO_PULL_DOWN,
                                   HAL_GPIO_SPEED_VERYHIGH, motor_af[i]};
        ok = hal_gpio_configure(b->motors[i].pin, &af) && ok;
    }
    return ok;
}

static bool set_period(group_t *g)
{
    g->period = hal_f4_timclk(g->r->apb2) / bit_rate;
    if (g->period < 8u) {
        return false;
    }
    R(g->r->base, TIM_ARR) = g->period - 1u;
    R(g->r->base, TIM_EGR) = 1;
    return true;
}

static bool configure(void)
{
    const board_t *b = board_get();
    if (!hal_f4_board_ok() || !bind_routes(b)) {
        return false;
    }
    HAL_F4_RCC->AHB1ENR |= (1u << 21) | (1u << 22); /* DMA1, DMA2 */
    for (unsigned i = 0; i < group_count; i++) {
        const tx_route_t *r = groups[i].r;
        volatile uint32_t *en = r->apb2 ? &HAL_F4_RCC->APB2ENR : &HAL_F4_RCC->APB1ENR;
        *en |= 1u << r->enable_bit;
        (void)*en;
        const uint32_t t = r->base;
        R(t, TIM_CR1) = 0;
        R(t, TIM_DIER) = 0;
        R(t, TIM_PSC) = 0;
        R(t, TIM_CCMR1) = 0x6868u; /* PWM mode 1, compare preload */
        R(t, TIM_CCMR2) = 0x6868u;
        R(t, TIM_CCER) = groups[i].ccer_on | (inverted ? groups[i].ccer_pol : 0u);
        if (r->apb2) {
            R(t, TIM_BDTR) = 1u << 15; /* MOE */
        }
        R(t, TIM_DCR) = (3u << 8) | 13u; /* four transfers from CCR1 (0x34 / 4) */
        for (unsigned c = 0; c < 4u; c++) {
            R(t, TIM_CCR(c)) = 0;
        }
        if (!set_period(&groups[i])) {
            return false;
        }
    }
    if (!apply_pins(b)) {
        stop();
        return false;
    }
    memset(frames, 0, sizeof frames);
    initialized = true;
    return true;
}

hal_tim_dma_t *hal_tim_dma_open_cfg(const hal_tim_dma_cfg_t *cfg)
{
    const board_t *b = board_get();
    if (!cfg || !b || !board_mmio_permitted() || cfg->bit_hz != bit_rate) {
        return 0;
    }
    for (unsigned i = 0; i < MOTORS && i < b->motor_count; i++) {
        if (cfg->pin == b->motors[i].pin && cfg->tim == b->motors[i].timer &&
            cfg->channel == b->motors[i].channel) {
            if (!initialized && !configure()) {
                return 0;
            }
            slots[i].index = i;
            slots[i].open = true;
            return &slots[i];
        }
    }
    return 0;
}

/* The board definition owns the motor pins; a timer alone does not name one. */
hal_tim_dma_t *hal_tim_dma_open(unsigned tim, unsigned channel)
{
    (void)tim;
    (void)channel;
    return 0;
}

void hal_tim_dma_set_inverted(bool inv)
{
    if (inv == inverted) {
        return;
    }
    inverted = inv;
    if (!initialized || !board_mmio_permitted()) {
        return; /* configure() applies it */
    }
    for (unsigned g = 0; g < group_count; g++) {
        const uint32_t t = groups[g].r->base;
        quiesce(g);
        R(t, TIM_CCER) = (R(t, TIM_CCER) & ~groups[g].ccer_pol) | (inverted ? groups[g].ccer_pol : 0u);
    }
    (void)apply_pins(board_get());
}

bool hal_tim_dma_set_bit_rate(uint32_t hz)
{
    if (hz != 300000u && hz != 600000u) {
        return false;
    }
    if (hz == bit_rate) {
        return true;
    }
    bit_rate = hz;
    if (!initialized) {
        return true; /* configure() applies it */
    }
    stop();
    for (unsigned g = 0; g < group_count; g++) {
        if (!set_period(&groups[g])) {
            return false;
        }
    }
    return true;
}

static bool start_group(unsigned g)
{
    const tx_route_t *r = groups[g].r;
    const uint32_t t = r->base, s = stream_regs(r);
    quiesce(g); /* close a capture window that is still open */
    const uint32_t tcie = ic_coupled && hal_f4_dshot_ic_tc_irq_wanted(g) ? DMA_CR_TCIE : 0u;
    outputs_idle(t);
    R(r->dma, r->stream < 4u ? 0x08u : 0x0Cu) = 0x3Du << flag_shift(r->stream);
    R(t, TIM_SR) = 0;
    R(t, TIM_CNT) = 0;
    /* Bit 0 goes to the preload registers; the first timed update latches it and
     * makes DMA preload bit 1. This costs one leading idle bit period. */
    for (unsigned c = 0; c < 4u; c++) {
        R(t, TIM_CCR(c)) = frames[g][0][c];
    }
    if (!disable_stream(r)) {
        return false;
    }
    R(s, DMA_CR) = 0;
    R(s, DMA_NDTR) = (FRAME_SLOTS - 1u) * 4u;
    R(s, DMA_PAR) = t + TIM_DMAR;
    R(s, DMA_M0AR) = (uint32_t)(uintptr_t)&frames[g][1][0];
    R(s, DMA_FCR) = 0; /* direct mode */
    __DMB();
    R(s, DMA_CR) = ((uint32_t)r->chsel << 25) | DMA_CR_TX | tcie | DMA_CR_EN;
    R(t, TIM_DIER) = 1u << 8;             /* UDE */
    R(t, TIM_CR1) = (1u << 7) | 1u;       /* ARPE, CEN */
    return true;
}

bool hal_tim_dma_start_burst(hal_tim_dma_t *slot, const uint16_t *words, size_t n)
{
    last_busy = false;
    if (!slot || !slot->open || !words || n != FRAME_SLOTS || slot->index >= MOTORS) {
        return false;
    }
    if (dropping) {
        if (slot->index > drop_last) {
            drop_last = slot->index;
            last_busy = true;
            return false;
        }
        dropping = false;
    }
    if (!pending) {
        for (unsigned g = 0; g < group_count; g++) {
            const tx_route_t *r = groups[g].r;
            quiesce(g); /* DMA1 S2 doubles as the M2 capture stream */
            /* FEIF, DMEIF or TEIF: a hardware fault, so stop. */
            if (R(r->dma, r->stream < 4u ? 0x00u : 0x04u) & (0x0Du << flag_shift(r->stream))) {
                stop();
                return false;
            }
            /* Still sending: drop this frame and let the previous one finish. */
            if (R(stream_regs(r), DMA_CR) & DMA_CR_EN) {
                dropping = true;
                drop_last = slot->index;
                last_busy = true;
                return false;
            }
        }
    }
    const unsigned i = slot->index, g = motor_group[i];
    for (unsigned j = 0; j < FRAME_SLOTS; j++) {
        frames[g][j][motor_cc[i]] = (uint32_t)words[j] * groups[g].period / 8u;
    }
    pending |= 1u << i;
    if (pending != (1u << MOTORS) - 1u) {
        return true;
    }
    pending = 0;
    for (unsigned k = 0; k < group_count; k++) {
        if (!start_group(k)) {
            stop();
            return false;
        }
    }
    return true;
}

bool hal_tim_dma_last_failure_busy(void) { return last_busy; }

void hal_tim_dma_stop(void) { stop(); }
