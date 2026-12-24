/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 */
#ifndef BOBFLIGHT_MODE_RANGE_H
#define BOBFLIGHT_MODE_RANGE_H

#include <stdint.h>
#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    MODE_ARM = 0,
    MODE_ANGLE = 1,
    MODE_ACRO = 2,
    MODE_HORIZON = 3,
    /* N6 radio-switch modes (disabled by default). */
    MODE_BEEPER = 4,
    MODE_PREARM = 5,
    MODE_AIRMODE = 6,
    MODE_FAILSAFE = 7,
    MODE_COUNT = 8
} mode_id_t;

typedef struct {
    bool enabled;
    uint8_t aux_channel; /* 1..12 */
    uint16_t min_us;    /* 900..2100 */
    uint16_t max_us;    /* 900..2100 */
} mode_config_t;

void mode_range_init(void);
void mode_range_reset(void);
const mode_config_t *mode_range_get(mode_id_t mode);
/* The single default row for a mode (fresh boot, reset, export diff); NULL if out of range. */
const mode_config_t *mode_range_default(mode_id_t mode);
bool mode_range_set(mode_id_t mode, bool enabled, uint8_t aux, uint16_t min_us, uint16_t max_us);
bool mode_range_is_active(mode_id_t mode);
/* Returns input validity separately from the active range match. */
bool mode_range_arm_input(bool *active);
/* F3: ARM mode enabled with a valid AUX/range (ignores receiver freshness). */
bool mode_range_arm_configured(void);
/* Invalidates cached switch edges after ARM edits/reset, including A->B->A. */
uint32_t mode_range_arm_revision(void);
/* CLI / export name of a mode ("ARM".."FAILSAFE"); NULL if out of range. */
const char *mode_range_name(mode_id_t mode);
/* N6 PREARM: true when the PREARM range is enabled (two-switch arming gate on). */
bool mode_range_prearm_required(void);
/* N6 AIRMODE: effective AirMode = set airmode 1, or (fresh RX and AIRMODE switch
 * active). The one helper used by tasks.c (PID I-hold) and mixer.c (airmode shift). */
bool mode_range_airmode_effective(void);
/* N6 FAILSAFE: manual failsafe switch enabled, RX fresh and switch in range. */
bool mode_range_failsafe_switch_active(void);

#ifdef __cplusplus
}
#endif

#endif /* BOBFLIGHT_MODE_RANGE_H */
