/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * N7 Angle/Horizon tuning CLI (schema 14, append-only; LAYOUT_BYTES 320 -> 336).
 * Private; included by cli.c (uses its cli_write_str).
 *   get angle_limit_deg         -> angle_limit_deg=<10..65>          (integer)
 *   get angle_strength          -> angle_strength=<1..10>           (%.9g)
 *   get angle_max_rate_dps      -> angle_max_rate_dps=<50..500>     (integer)
 *   get horizon_transition_pct  -> horizon_transition_pct=<0..90>   (integer)
 *   set <key> <value>           -> ok <key>=<value> | set failed | set failed: armed
 *                               | set failed: finish motor tests/calibration first
 * Disarmed only, and refused during a bench motor test or manual gyro calibration.
 * `defaults` stays pid|rates|filters and never touches these keys.
 */
#ifndef BOBFLIGHT_LEVEL_CLI_H
#define BOBFLIGHT_LEVEL_CLI_H
#include "flight/config.h"
#include "flight/arming.h"
#include "drivers/dshot.h"
#include "drivers/gyro.h"
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <math.h>

/* Returns true if key was an N7 key (reply written). */
static bool cmd_get_level(const char *key)
{
    char buf[64];
    float v = 0.f;
    if (!config_is_level_key(key) || !config_level_get(key, &v)) return false;
    snprintf(buf, sizeof buf, "%s=%.9g\r\n", key, (double)v);
    cli_write_str(buf);
    return true;
}

/* Strict decimal: digits with an optional fraction; no sign, exponent, hex, inf/nan.
 * integer_only additionally refuses any fraction ("25.0" included). */
static bool level_cli_parse_number(const char *t, bool integer_only, float *out)
{
    if (!t || !*t) return false;
    bool digit = false, dot = false;
    for (const char *p = t; *p; p++) {
        if (*p >= '0' && *p <= '9') { digit = true; continue; }
        if (*p == '.' && !dot && !integer_only) { dot = true; continue; }
        return false;
    }
    if (!digit) return false;
    char *end = NULL;
    float v = strtof(t, &end);
    if (end == t || *end || !isfinite(v)) return false;
    *out = v;
    return true;
}

/* Returns true if key was an N7 key (reply written). */
static bool cmd_set_level(const char *key, const char *valstr)
{
    char buf[72];
    float v = 0.f;
    if (!config_is_level_key(key)) return false;
    /* cmd_set already refuses every key while armed; repeated so this is safe alone. */
    if (arming_state() == ARM_ARMED) { cli_write_str("set failed: armed\r\n"); return true; }
    if (bench_motor_active() || gyro_manual_calibration_active()) {
        cli_write_str("set failed: finish motor tests/calibration first\r\n");
        return true;
    }
    if (!level_cli_parse_number(valstr, config_level_key_is_integer(key), &v) || !config_level_set(key, v)) {
        cli_write_str("set failed\r\n");
        return true;
    }
    (void)config_level_get(key, &v);
    snprintf(buf, sizeof buf, "ok %s=%.9g\r\n", key, (double)v);
    cli_write_str(buf);
    return true;
}
#endif
