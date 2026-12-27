/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 */
#include "flight/mode_range.h"
#include "flight/arming.h"
#include "drivers/rx.h"
#include "drivers/gyro.h"
#include "sched/tasks.h"
#include "flight/config.h"

#include <math.h>

/* Weak: mode_range-only unit tests link without config.c (then no airmode setting). */
__attribute__((weak)) const bf_config_t *config_get(void);
#include <string.h>

static mode_config_t g_modes[MODE_COUNT];
static uint32_t g_arm_revision;
uint32_t mode_range_arm_revision(void) { return g_arm_revision; }

/* N3: the one mode-range defaults table (fresh boot, reset and export diff).
 * ARM on AUX1 high (1751..2100); ANGLE on AUX2 full range (900..2100); others off. */
static const mode_config_t g_mode_defaults[MODE_COUNT]={
    [MODE_ARM]={true,1,1751,2100},
    [MODE_ANGLE]={true,2,900,2100},
    [MODE_ACRO]={false,2,900,2100},
    [MODE_HORIZON]={false,2,900,2100},
    /* N6: BEEPER, PREARM, AIRMODE, FAILSAFE disabled by default. */
    [MODE_BEEPER]={false,1,1700,2100},
    [MODE_PREARM]={false,1,1700,2100},
    [MODE_AIRMODE]={false,1,1700,2100},
    [MODE_FAILSAFE]={false,1,1700,2100},
};
static const char *const g_mode_names[MODE_COUNT]={
    "ARM","ANGLE","ACRO","HORIZON","BEEPER","PREARM","AIRMODE","FAILSAFE"
};
const char *mode_range_name(mode_id_t mode)
{
    if ((unsigned)mode >= (unsigned)MODE_COUNT) return NULL;
    return g_mode_names[mode];
}
const mode_config_t *mode_range_default(mode_id_t mode)
{
    if ((unsigned)mode >= (unsigned)MODE_COUNT) return NULL;
    return &g_mode_defaults[mode];
}

void mode_range_reset(void)
{
    ++g_arm_revision;
    memcpy(g_modes, g_mode_defaults, sizeof(g_modes));
}

void mode_range_init(void)
{
    mode_range_reset();
}

const mode_config_t *mode_range_get(mode_id_t mode)
{
    if ((unsigned)mode >= (unsigned)MODE_COUNT) {
        return NULL;
    }
    return &g_modes[mode];
}

bool mode_range_set(mode_id_t mode, bool enabled, uint8_t aux, uint16_t min_us, uint16_t max_us)
{
    if ((unsigned)mode >= (unsigned)MODE_COUNT) {
        return false;
    }
    if (arming_state() == ARM_ARMED || bench_motor_active() || gyro_manual_calibration_active()) {
        return false;
    }
    if (aux < 1 || aux > 12) {
        return false;
    }
    if (min_us < 900 || min_us > 2100 || max_us < 900 || max_us > 2100) {
        return false;
    }
    if (min_us >= max_us) {
        return false;
    }

    /* Every accepted ARM apply invalidates a prior switch-edge witness. */
    if (mode == MODE_ARM) ++g_arm_revision;
    g_modes[mode].enabled = enabled;
    g_modes[mode].aux_channel = aux;
    g_modes[mode].min_us = min_us;
    g_modes[mode].max_us = max_us;

    /* ARM feeds guarded runtime input; control ranges still require AUX opt-in. */
    return true;
}

static bool range_input(mode_id_t mode, bool *active)
{
    *active = false;
    if ((unsigned)mode >= (unsigned)MODE_COUNT) return false;
    const mode_config_t *cfg = &g_modes[mode];
    if (!cfg->enabled || cfg->min_us < 900 || cfg->max_us > 2100 ||
        cfg->min_us >= cfg->max_us) {
        return false;
    }
    if (!rx_frame_fresh()) {
        return false;
    }
    const float *rc = rx_channels();
    if (!rc) {
        return false;
    }

    if (cfg->aux_channel < 1 || cfg->aux_channel > 12) {
        return false;
    }
    unsigned idx = 3u + cfg->aux_channel;
    if (idx >= 16u) {
        return false;
    }
    float val = rc[idx];
    if (!isfinite(val) || val < -1.0f || val > 1.0f) {
        return false;
    }

    uint16_t us = (uint16_t)lroundf(1500.0f + val * 500.0f);
    *active = (us >= cfg->min_us && us <= cfg->max_us);
    return true;
}

/* Invalid/disabled/stale input is NOT an observed inactive switch. Runtime input
 * deliberately ignores bench-output masking: flight output also sets that flag. */
bool mode_range_arm_input(bool *active)
{
    if (!active) return false;
    return range_input(MODE_ARM, active);
}
bool mode_range_is_active(mode_id_t mode)
{
    bool active = false;
    if (mode == MODE_ARM && arming_state() != ARM_ARMED && bench_motor_active()) return false;
    return range_input(mode, &active) && active;
}

/* F3: true when the ARM mode itself is usable (enabled, valid AUX and range),
 * independent of whether the receiver frame is fresh. Lets loop_pid tell a
 * stale link (failsafe owns disarm timing) from a missing/unconfigured ARM
 * mode (must disarm at once). Mirrors the configuration checks in range_input. */
bool mode_range_arm_configured(void)
{
    const mode_config_t *cfg = &g_modes[MODE_ARM];
    if (!cfg->enabled || cfg->min_us < 900 || cfg->max_us > 2100 ||
        cfg->min_us >= cfg->max_us) {
        return false;
    }
    if (cfg->aux_channel < 1 || cfg->aux_channel > 12) {
        return false;
    }
    return 3u + cfg->aux_channel < 16u;
}

bool mode_range_prearm_required(void)
{
    return g_modes[MODE_PREARM].enabled;
}

bool mode_range_airmode_effective(void)
{
    const bf_config_t *cfg = config_get ? config_get() : NULL;
    if (cfg && cfg->airmode) return true;
    return rx_frame_fresh() && mode_range_is_active(MODE_AIRMODE);
}

bool mode_range_failsafe_switch_active(void)
{
    return rx_frame_fresh() && mode_range_is_active(MODE_FAILSAFE);
}
