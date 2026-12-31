/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 */
#include "flight/arming.h"
#include "drivers/calibration_policy.h"
#include "flight/failsafe.h"
#include "drivers/gyro.h"
#include "drivers/rx.h"
#include "flight/mode_range.h"
#include <math.h>

/* Weak: arming-only unit tests link arming.c without mode_range.c; then PREARM
 * is never enabled. */
__attribute__((weak)) bool mode_range_prearm_required(void);
__attribute__((weak)) bool mode_range_is_active(mode_id_t mode);
#include <stddef.h>

static arm_state_t g_arm = ARM_DISARMED;
static bool g_gyro_ok = false;
/* F2: false while persisted settings failed to load (persist.c). Starts true so
 * builds/tests that never load settings keep their previous behaviour. */
static bool g_settings_ok = true;

void arming_init(void)
{
    g_arm = ARM_DISARMED;
    g_gyro_ok = false;
    g_settings_ok = true;
}

arm_state_t arming_state(void)
{
    return g_arm;
}

void arming_set_gyro_healthy(bool healthy)
{
    g_gyro_ok = healthy;
    if (!healthy && g_arm == ARM_ARMED) {
        g_arm = ARM_DISARMED;
    }
}

void arming_set_settings_ok(bool ok)
{
    g_settings_ok = ok;
    if (!ok && g_arm == ARM_ARMED) {
        g_arm = ARM_DISARMED;
    }
}

/* N2: every check arming_try_arm() applies, as the first failing token
 * (NULL when it would arm). Pure: never changes the arm state. The switch
 * path (tasks.c loop_pid) and the CLI `arm` refusal both read this, so the
 * two can never disagree about what blocks arming. */
const char *arming_block_reason(void)
{
/* W4-005 (owner decision 2026-12-31 UTC): the relaxed host-test accel policy no
 * longer refuses arming with "bench-build". MCU images never set it. */
#if defined(BOBFLIGHT_MCU)
    /* Only sensor-only images (no motor backend, BOBFLIGHT_FLIGHT_ENABLE unset)
     * cannot arm. Every flashable main board with motor output defines it. */
#if !defined(BOBFLIGHT_FLIGHT_ENABLE) || !BOBFLIGHT_FLIGHT_ENABLE
    return "no-motor-output";
#endif
#endif
    /* F2: checked on MCU and host builds, after no-motor-output. */
    if (!g_settings_ok) return "settings-not-loaded";
#if defined(BOBFLIGHT_MCU)
    if(!rx_frame_fresh())return "receiver-stale";
    /* Mode-aware readiness: Acro is rate-only and never needs the accelerometer.
     * Angle/Horizon still require qualified gravity for leveling. */
    if(!arming_rate_only()){ if(!gyro_flight_ready())return "gravity-not-ready"; }
    else { if(!gyro_rate_ready())return "gyro-not-ready"; }
#endif
    if (!gyro_is_healthy() || !g_gyro_ok) {
        return "gyro-unhealthy";
    }
    if (failsafe_active()) {
        return "failsafe";
    }
    /* N6 PREARM: when the PREARM range is enabled, the arm transition also needs
     * the PREARM switch active. Releasing PREARM once armed does not disarm
     * (loop_pid only disarms on the ARM switch / faults). */
    if (mode_range_prearm_required && mode_range_is_active &&
        mode_range_prearm_required() && !mode_range_is_active(MODE_PREARM)) {
        return "prearm";
    }
    {
        const float *rc = rx_channels();
        float thr = rc ? rc[3] : 1.f; /* missing RX → refuse */
        if (!isfinite(thr) || thr < 0.f || thr > ARMING_THROTTLE_MAX) {
            return "throttle-not-low";
        }
    }
    return NULL;
}

bool arming_try_arm(void)
{
    if (arming_block_reason() != NULL) {
        return false;
    }
    g_arm = ARM_ARMED;
    return true;
}

void arming_disarm(void)
{
    g_arm = ARM_DISARMED;
}
