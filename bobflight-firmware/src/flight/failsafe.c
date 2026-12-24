/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 */
#include "flight/failsafe.h"
#include "flight/arming.h"
#include "drivers/rx.h"
#include "flight/config.h"
#include "flight/mode_range.h"

#include <math.h>

/* Weak: failsafe-only unit tests link failsafe.c without mode_range.c; then
 * there is no manual FAILSAFE switch. */
__attribute__((weak)) bool mode_range_failsafe_switch_active(void);
static bool manual_failsafe_switch(void)
{
    return mode_range_failsafe_switch_active && mode_range_failsafe_switch_active();
}

/* No fresh frame for this long → link is stale. */
#define FAILSAFE_RX_TIMEOUT_MS 250u
/* Defaults: baseline-preserving (immediate DROP once stale). */
#define FAILSAFE_DEFAULT_HOLD_MS 0u
#define FAILSAFE_DEFAULT_LAND_MS 3000u
#define FAILSAFE_DEFAULT_LAND_THROTTLE 0.35f
/* F6: longest the HOLD action may keep the held throttle in PROCEDURE before
 * it disarms. Same length as the default LAND timer; not configurable, so no
 * setting can make HOLD unbounded. Counted from PROCEDURE entry. */
#define FAILSAFE_HOLD_MAX_MS 3000u

static bool g_never_seen;
static failsafe_stage_t g_stage;
static uint32_t g_last_rx_ms;
static uint32_t g_stage_ms; /* when the current stage was entered */
static float g_held_thr;

static failsafe_action_t g_action;
static uint32_t g_hold_ms;
static uint32_t g_land_ms;
static float g_land_thr;
/* N4: config revision last copied into the runtime values above. The internal
 * setters below mark the current revision as applied, so a direct internal set
 * (HOLD action, test windows) is not undone by an older pending config change;
 * the next accepted failsafe_* change applies the config again. */
static uint32_t g_cfg_revision;
/* N6 manual FAILSAFE switch:
 * g_manual_latched: the switch started a Stage 2 procedure while armed; held
 *   until the craft is disarmed (releasing the switch does not hand control back
 *   mid-procedure).
 * g_manual_lock: set whenever the switch was seen active while armed. While set,
 *   failsafe stays active (arming blocked) until the switch is inactive AND a
 *   fresh ARM inactive->active edge occurs (failsafe_note_arm_attempt()). */
static bool g_manual_latched;
static bool g_manual_lock;
static void failsafe_internal_override(void)
{
    g_cfg_revision = config_failsafe_revision();
}

/* Copy the live N4 settings (flight/config.c) into the runtime policy. */
void failsafe_apply_config(void)
{
    float v = 0.f;
    g_action = config_failsafe_procedure() == FAILSAFE_PROCEDURE_LAND ? FAILSAFE_ACTION_LAND : FAILSAFE_ACTION_DROP;
    if (config_failsafe_get("failsafe_delay_ms", &v)) {
        g_hold_ms = (uint32_t)v;
    }
    if (config_failsafe_get("failsafe_off_delay_ms", &v)) {
        g_land_ms = (uint32_t)v;
    }
    if (config_failsafe_get("failsafe_throttle", &v) && isfinite(v)) {
        g_land_thr = v;
    }
    g_cfg_revision = config_failsafe_revision();
}

static void failsafe_sync_config(void)
{
    if (config_failsafe_revision() != g_cfg_revision) {
        failsafe_apply_config();
    }
}

static void failsafe_enter(uint32_t now_ms, failsafe_stage_t stage)
{
    g_stage = stage;
    g_stage_ms = now_ms;
}

static float failsafe_capture_throttle(void)
{
    const float *rc = rx_channels();
    if (!rc) {
        return 0.f;
    }
    float thr = rc[3];
    if (!isfinite(thr) || thr < 0.f) {
        return 0.f;
    }
    if (thr > 1.f) {
        thr = 1.f;
    }
    return thr;
}

void failsafe_init(void)
{
    g_never_seen = true;
    g_stage = FAILSAFE_STAGE_IDLE;
    g_last_rx_ms = 0;
    g_stage_ms = 0;
    g_held_thr = 0.f;
    g_action = FAILSAFE_ACTION_DROP;
    g_hold_ms = FAILSAFE_DEFAULT_HOLD_MS;
    g_land_ms = FAILSAFE_DEFAULT_LAND_MS;
    g_land_thr = FAILSAFE_DEFAULT_LAND_THROTTLE;
    g_manual_latched = false;
    g_manual_lock = false;
    failsafe_apply_config();
}

void failsafe_reset_rx_link(void)
{
    g_never_seen = true;
    g_last_rx_ms = 0;
    g_stage_ms = 0;
    g_held_thr = 0.f;
    g_stage = FAILSAFE_STAGE_IDLE;
    g_manual_latched = false;
    g_manual_lock = false;
}

void failsafe_note_rx_frame(uint32_t now_ms)
{
    g_never_seen = false;
    g_last_rx_ms = now_ms;
    if (g_stage != FAILSAFE_STAGE_IDLE) {
        /* N6: a manual FAILSAFE procedure is never cleared by a healthy link
         * while the switch is active, nor while it is still running armed. */
        if (g_manual_latched && (manual_failsafe_switch() || arming_state() == ARM_ARMED)) {
            return;
        }
        if (g_manual_latched) {
            g_manual_latched = false;
        }
        /* Link back inside HOLD or PROCEDURE — hand control straight back. */
        failsafe_enter(now_ms, FAILSAFE_STAGE_IDLE);
    }
}

bool failsafe_active(void)
{
    /* N6: the manual FAILSAFE switch (fresh RX) blocks arming while disarmed and
     * keeps arming blocked after it is released until a fresh ARM edge. */
    return g_never_seen || g_stage != FAILSAFE_STAGE_IDLE || g_manual_lock ||
           manual_failsafe_switch();
}

void failsafe_note_arm_attempt(void)
{
    if (g_manual_lock && !manual_failsafe_switch()) {
        g_manual_lock = false;
    }
}

failsafe_stage_t failsafe_stage(void)
{
    return g_stage;
}

void failsafe_set_action(failsafe_action_t action)
{
    g_action = action;
    failsafe_internal_override();
}

void failsafe_set_hold_ms(uint32_t ms)
{
    g_hold_ms = ms;
    failsafe_internal_override();
}

void failsafe_set_land_ms(uint32_t ms)
{
    g_land_ms = ms;
    failsafe_internal_override();
}

void failsafe_set_land_throttle(float throttle_01)
{
    if (isfinite(throttle_01)) {
        g_land_thr = throttle_01;
        if (g_land_thr < 0.f) {
            g_land_thr = 0.f;
        }
        if (g_land_thr > 1.f) {
            g_land_thr = 1.f;
        }
        failsafe_internal_override();
    }
}

void failsafe_tick(uint32_t now_ms)
{
    failsafe_sync_config();
    /* N6 manual FAILSAFE switch, evaluated before the boot/link logic so it
     * works with a healthy link. */
    {
        const bool manual = manual_failsafe_switch();
        if (manual && arming_state() == ARM_ARMED) {
            g_manual_lock = true;
            if (!g_manual_latched || g_stage != FAILSAFE_STAGE_PROCEDURE) {
                /* Straight to Stage 2 (PROCEDURE), bypassing the Stage 1 delay. */
                if (g_stage == FAILSAFE_STAGE_IDLE) {
                    g_held_thr = failsafe_capture_throttle();
                }
                failsafe_enter(now_ms, FAILSAFE_STAGE_PROCEDURE);
                g_manual_latched = true;
                if (g_action == FAILSAFE_ACTION_DROP) {
                    arming_disarm();
                }
            }
        }
        if (g_manual_latched && arming_state() != ARM_ARMED && !manual) {
            /* Disarmed and switch released: end the manual procedure. */
            g_manual_latched = false;
            if (!g_never_seen && g_stage != FAILSAFE_STAGE_IDLE) {
                failsafe_enter(now_ms, FAILSAFE_STAGE_IDLE);
            }
        }
    }
    if (g_never_seen) {
        /* Boot state: active (arming blocked) until a first frame. */
        return;
    }

    if (g_stage == FAILSAFE_STAGE_IDLE) {
        if ((now_ms - g_last_rx_ms) > FAILSAFE_RX_TIMEOUT_MS) {
            g_held_thr = failsafe_capture_throttle();
            failsafe_enter(now_ms, FAILSAFE_STAGE_HOLD);
        }
    }

    if (g_stage == FAILSAFE_STAGE_HOLD) {
        if (manual_failsafe_switch() && arming_state() == ARM_ARMED) {
            return; /* handled above next tick */
        }
        if ((now_ms - g_stage_ms) >= g_hold_ms) {
            failsafe_enter(now_ms, FAILSAFE_STAGE_PROCEDURE);
            if (g_action == FAILSAFE_ACTION_DROP) {
                arming_disarm();
            }
        }
        return;
    }

    /* Only PROCEDURE runs an action. A healthy link (IDLE) must never reach
     * the LAND timer or the HOLD cap: g_stage_ms is 0 at boot and holds the
     * recovery time after failsafe ends, so either would disarm a craft whose
     * link is fine. */
    if (g_stage != FAILSAFE_STAGE_PROCEDURE) {
        return;
    }

    /* FAILSAFE_STAGE_PROCEDURE */
    if (g_action == FAILSAFE_ACTION_LAND &&
        (now_ms - g_stage_ms) >= g_land_ms) {
        arming_disarm();
    }
    /* F6: HOLD rides in PROCEDURE until a frame brings the link back, but
     * only up to FAILSAFE_HOLD_MAX_MS; then it disarms like LAND's timer. */
    if (g_action == FAILSAFE_ACTION_HOLD &&
        (now_ms - g_stage_ms) >= FAILSAFE_HOLD_MAX_MS) {
        arming_disarm();
    }
}

bool failsafe_command_override(float sticks[4])
{
    if (!sticks || g_stage == FAILSAFE_STAGE_IDLE) {
        return false;
    }
    sticks[0] = 0.f; /* level attitude: no roll demand */
    sticks[1] = 0.f; /* no pitch demand */
    sticks[2] = 0.f; /* no yaw demand */
    if (g_stage == FAILSAFE_STAGE_PROCEDURE && g_action == FAILSAFE_ACTION_LAND) {
        sticks[3] = g_land_thr;
    } else {
        sticks[3] = g_held_thr;
    }
    return true;
}
