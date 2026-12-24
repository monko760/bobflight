/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * N8 DShot beacon runtime (see beacon.h). Clean-room; public DShot protocol.
 */
#include "drivers/beacon.h"
#include "drivers/dshot.h"
#include "drivers/rx.h"
#include "flight/arming.h"
#include "flight/config.h"
#include "sched/tasks.h"
#include "flight/mode_range.h"
#include "hal/hal.h"

static unsigned g_pending;
static bool g_have_last;
static uint32_t g_last_ms;
static uint32_t g_last_rx_lost_ms;
static bool g_rx_lost_active;
/* N6: periodic RX_SET (AUX BEEPER mode) beacon cadence. */
static uint32_t g_last_rx_set_ms;
static bool g_rx_set_active;
static bool g_rx_seen;
static uint32_t g_emit_count;
static unsigned g_last_tone;
static uint16_t g_last_packet;

/* Weak: absent when beacon.c is linked without mode_range.c (N8 unit test). */
__attribute__((weak)) bool mode_range_is_active(mode_id_t mode);

static bool beacon_safe(void)
{
    return arming_state() != ARM_ARMED && !bench_motor_active();
}

static bool cooldown_active(uint32_t now)
{
    return g_pending != 0u || (g_have_last && (uint32_t)(now - g_last_ms) < BEACON_COOLDOWN_MS);
}

beacon_result_t beacon_test(unsigned tone)
{
    const uint32_t now = hal_millis();
    if (tone > BEACON_TONE_MAX) return BEACON_ERR_INVALID_TONE;
    if (arming_state() == ARM_ARMED) return BEACON_ERR_ARMED;
    if (bench_motor_active()) return BEACON_ERR_MOTOR_TEST;
    if (tone == 0u) tone = config_beacon_tone();
    if (tone < DSHOT_CMD_BEACON1 || tone > DSHOT_CMD_BEACON5) return BEACON_ERR_DISABLED;
    if (cooldown_active(now)) return BEACON_ERR_COOLDOWN;
    g_pending = tone;
    return BEACON_OK;
}

const char *beacon_result_name(beacon_result_t r)
{
    switch (r) {
    case BEACON_OK: return "ok";
    case BEACON_ERR_ARMED: return "armed";
    case BEACON_ERR_MOTOR_TEST: return "motor_test_active";
    case BEACON_ERR_DISABLED: return "beacon_disabled";
    case BEACON_ERR_COOLDOWN: return "beacon_cooldown";
    default: return "invalid_tone";
    }
}

void beacon_tick(uint32_t now_ms)
{
    const bool fresh = rx_frame_fresh();
    if (fresh || rx_frame_age_ms() != UINT32_MAX) g_rx_seen = true;
    const unsigned tone = config_beacon_tone();
    const bool lost = g_rx_seen && !fresh && config_beacon_rx_lost() &&
                      tone >= DSHOT_CMD_BEACON1 && tone <= DSHOT_CMD_BEACON5 && beacon_safe();
    if (!lost) {
        g_rx_lost_active = false;
        /* N6 BEEPER (RX_SET): periodic beacon while disarmed (no bench motor
         * test), dshot_beacon_rx_set == 1, tone 1..5, RX fresh and the BEEPER
         * switch active. Shares the 1000 ms cooldown; ~1200 ms cadence.
         * mode_range_is_active() is weak-absent in beacon-only unit tests. */
        const bool rx_set = fresh && beacon_safe() && config_beacon_rx_set() &&
                            tone >= DSHOT_CMD_BEACON1 && tone <= DSHOT_CMD_BEACON5 &&
                            mode_range_is_active && mode_range_is_active(MODE_BEEPER);
        if (!rx_set) {
            g_rx_set_active = false;
            return;
        }
        if (g_rx_set_active && (uint32_t)(now_ms - g_last_rx_set_ms) < BEACON_RX_LOST_PERIOD_MS) return;
        if (cooldown_active(now_ms)) return;
        g_pending = tone;
        g_rx_set_active = true;
        g_last_rx_set_ms = now_ms;
        return;
    }
    if (g_rx_lost_active && (uint32_t)(now_ms - g_last_rx_lost_ms) < BEACON_RX_LOST_PERIOD_MS) return;
    if (cooldown_active(now_ms)) return;
    g_pending = tone;
    g_rx_lost_active = true;
    g_last_rx_lost_ms = now_ms;
}

unsigned beacon_frame_command(void)
{
    const unsigned tone = g_pending;
    if (tone == 0u) return 0u;
    g_pending = 0u;
    /* Armed or bench motor test cancels a queued beacon; normal frames resume. */
    if (!beacon_safe()) return 0u;
    g_have_last = true;
    g_last_ms = hal_millis();
    g_last_tone = tone;
    g_last_packet = dshot_encode_beacon(tone, dshot_bidir_enabled());
    g_emit_count++;
    return tone;
}

uint32_t beacon_emit_count(void) { return g_emit_count; }
unsigned beacon_last_tone(void) { return g_last_tone; }
uint16_t beacon_last_packet(void) { return g_last_packet; }
bool beacon_rx_seen_since_boot(void) { return g_rx_seen; }
