/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host unit checks for DShot300 packet CRC + CCR bit-timing expand.
 */
#include "drivers/dshot.h"
/* --- stubs for symbols dshot.c now references --- */
#include "flight/arming.h"
bool bench_motor_active(void) { return false; }
static arm_state_t g_arm_stub = ARM_DISARMED;
arm_state_t arming_state(void) { return g_arm_stub; }
bool hal_tim_dma_set_bit_rate(uint32_t hz) { return hz==300000u || hz==600000u; }

/* R0c: telem M1 wrappers are inline in dshot_telem.h; stub indexed API. */
bool dshot_bidir_enabled(void) { return false; }
void dshot_telem_arm_listen(unsigned motor) { (void)motor; }
void dshot_telem_arm_listen_all(void) {}
void dshot_telem_poll_all(void) {}


#include <stdio.h>
#include <string.h>

/* --- board/hal stubs (encode path is pure; linker needs symbols from dshot.c) --- */
#include "board/board.h"
#include "hal/hal.h"

void arming_disarm(void) {}
const board_t *board_get(void) { return NULL; }
bool board_pins_live(void) { return false; }
bool board_mmio_permitted(void) { return false; }
hal_tim_dma_t *hal_tim_dma_open_cfg(const hal_tim_dma_cfg_t *cfg)
{
    (void)cfg;
    return NULL;
}
bool hal_tim_dma_start_burst(hal_tim_dma_t *t, const uint16_t *words, size_t n)
{
    (void)t;
    (void)words;
    (void)n;
    return false;
}
void hal_gpio_init(hal_pin_t pin, hal_gpio_mode_t mode)
{
    (void)pin;
    (void)mode;
}
void hal_gpio_write(hal_pin_t pin, bool high)
{
    (void)pin;
    (void)high;
}

static int fail(const char *msg)
{
    fprintf(stderr, "FAIL: %s\n", msg);
    return 1;
}

int main(void)
{
    /* Known throttle → packet (telem=0, nibble-XOR CRC). */
    if (dshot_encode_packet(0u) != 0x0000u) {
        return fail("throttle 0 packet");
    }
    if (dshot_encode_packet(48u) != 0x0606u) {
        return fail("throttle 48 packet");
    }
    if (dshot_encode_packet(1048u) != 0x830Bu) {
        return fail("throttle 1048 packet");
    }
    if (dshot_encode_packet(2047u) != 0xFFEEu) {
        return fail("throttle 2047 packet");
    }

    /* Expand MSB-first; idle slot 0; length 17. */
    {
        uint16_t out[DSHOT_BURST_LEN];
        uint16_t pkt = dshot_encode_packet(48u); /* 0x0606 */
        unsigned i;
        memset(out, 0xA5, sizeof(out));
        dshot_expand_frame(pkt, out, DSHOT_BURST_LEN);
        if (DSHOT_BURST_LEN != 20u) {
            return fail("burst len != 20");
        }
        for (unsigned tail=16;tail<20;tail++) if(out[tail]!=0) return fail("nonzero tail");
        if (out[DSHOT_FRAME_BITS] != 0u) {
            return fail("idle slot not 0");
        }
        for (i = 0; i < DSHOT_FRAME_BITS; i++) {
            unsigned bit = (pkt >> (15u - i)) & 1u;
            uint16_t expect = bit ? DSHOT_BIT1_HIGH : DSHOT_BIT0_HIGH;
            if (out[i] != expect) {
                return fail("bit duty mismatch");
            }
            if (out[i] != 3u && out[i] != 6u) {
                return fail("duty not bit0/bit1 high ticks");
            }
        }
        /* Short buffer must not write. */
        {
            uint16_t tiny[2] = {9u, 9u};
            dshot_expand_frame(pkt, tiny, 2);
            if (tiny[0] != 9u || tiny[1] != 9u) {
                return fail("short out_n should no-op");
            }
        }
    }

    /* All-zero packet → all bit0 highs + idle. */
    {
        uint16_t out[DSHOT_BURST_LEN];
        unsigned i;
        dshot_expand_frame(0u, out, DSHOT_BURST_LEN);
        for (i = 0; i < DSHOT_FRAME_BITS; i++) {
            if (out[i] != DSHOT_BIT0_HIGH) {
                return fail("zero packet duties");
            }
        }
        if (out[16] != 0u) {
            return fail("zero packet idle");
        }
    }

    /* F4: armed, a zero/negative/NaN motor command never goes out as DShot 0;
     * it is floored at 48. Disarmed, 0 stays 0 (stop / bench tests unchanged). */
    {
        const float zero[4] = {0.f, 0.f, 0.f, 0.f};
        const float neg[4] = {-0.2f, 0.f, -1.f, 0.f};
        const uint16_t p0 = dshot_encode_packet(0u), p48 = dshot_encode_packet(48u);
        dshot_init();
        g_arm_stub = ARM_DISARMED;
        dshot_write(zero);
        for (unsigned i = 0; i < 4; i++) if (dshot_last_packet(i) != p0) return fail("disarmed zero stays DShot 0");
        dshot_write(neg);
        for (unsigned i = 0; i < 4; i++) if (dshot_last_packet(i) != p0) return fail("disarmed negative stays DShot 0");
        g_arm_stub = ARM_ARMED;
        dshot_write(zero);
        for (unsigned i = 0; i < 4; i++) if (dshot_last_packet(i) != p48) return fail("armed zero floored at DShot 48");
        dshot_write(neg);
        for (unsigned i = 0; i < 4; i++) if (dshot_last_packet(i) != p48) return fail("armed negative floored at DShot 48");
        {
            const float nanv[4] = {0.f / 0.f, 0.5f, 0.f / 0.f, 1.f};
            dshot_write(nanv);
            if (dshot_last_packet(0) != p48 || dshot_last_packet(2) != p48) return fail("armed NaN floored at DShot 48");
            if (dshot_last_packet(1) != dshot_encode_packet((uint16_t)(48u + (unsigned)(0.5f * 1999u)))) return fail("armed nonzero unchanged");
            if (dshot_last_packet(3) != dshot_encode_packet(2047u)) return fail("armed full unchanged");
        }
        g_arm_stub = ARM_DISARMED;
        dshot_write(zero);
        for (unsigned i = 0; i < 4; i++) if (dshot_last_packet(i) != p0) return fail("disarmed after armed: zero stays DShot 0");
    }

    (void)DSHOT_BIT_TICKS;
    puts("PASS: DShot300 frame encode / bit timing; F4 armed packets floored at 48, disarmed 0 unchanged");
    return 0;
}
