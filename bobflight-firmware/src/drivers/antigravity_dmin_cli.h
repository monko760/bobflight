/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * P3 Anti-Gravity and D-Min CLI (schema 14, append-only; LAYOUT_BYTES 544 -> 628).
 * Private; included by cli.c (uses its cli_write_str).
 *   get antigravity_gain       -> antigravity_gain=<1..10>        (%.9g)
 *   get antigravity_cutoff_hz  -> antigravity_cutoff_hz=<1..50>   (integer)
 *   get d_min_roll|pitch|yaw   -> <key>=<0..0.05>                 (%.9g)
 *   get d_min_gain             -> d_min_gain=<0..100>             (integer)
 *   get d_min_advance          -> d_min_advance=<0..200>          (integer)
 *   set <key> <value>  -> ok <key>=<value> | set failed | set failed: armed
 *                      | set failed: finish motor tests/calibration first
 * Always the ACTIVE PID profile (P2). Strict spelling as the N12 PID extras: floats are
 * plain decimals, optionally with the exponent %.9g prints (5e-05); whole-number keys
 * have no fraction ("5.0" refused); no sign, hex, inf/nan; no leading zeros ("05").
 * Disarmed only, refused during a bench motor test or manual gyro calibration.
 * A successful set changes the stored image, so storage reports dirty.
 * Like the N12 extras, outside the defaults pid|rates|filters groups.
 */
#ifndef BOBFLIGHT_ANTIGRAVITY_DMIN_CLI_H
#define BOBFLIGHT_ANTIGRAVITY_DMIN_CLI_H
#include "flight/config.h"
#include "flight/arming.h"
#include "drivers/gyro.h"
#include "sched/tasks.h"
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <math.h>

static bool cmd_get_antigravity_dmin(const char *key)
{
    char buf[64];
    float v = 0.f;
    if (!config_is_antigravity_dmin_key(key) || !config_antigravity_dmin_get(key, &v)) return false;
    snprintf(buf, sizeof buf, "%s=%.9g\r\n", key, (double)v);
    cli_write_str(buf);
    return true;
}

static bool antigravity_dmin_cli_parse_number(const char *t, bool integer_only, float *out)
{
    if (!t || !*t) return false;
    bool digit = false, dot = false;
    for (const char *p = t; *p; p++) {
        if (*p >= '0' && *p <= '9') { digit = true; continue; }
        if (*p == '.' && !dot && !integer_only) { dot = true; continue; }
        /* %.9g spells values below 1e-4 with an exponent: accept what get/dump print. */
        if ((*p == 'e' || *p == 'E') && digit && !integer_only) {
            p++;
            if (*p == '+' || *p == '-') p++;
            if (!*p) return false;
            for (; *p; p++) if (*p < '0' || *p > '9') return false;
            break;
        }
        return false;
    }
    if (!digit) return false;
    if (t[0] == '0' && t[1] >= '0' && t[1] <= '9') return false;
    char *end = NULL;
    float v = strtof(t, &end);
    if (end == t || *end || !isfinite(v)) return false;
    *out = v;
    return true;
}

static bool cmd_set_antigravity_dmin(const char *key, const char *valstr)
{
    char buf[72];
    float v = 0.f;
    if (!config_is_antigravity_dmin_key(key)) return false;
    if (arming_state() == ARM_ARMED) { cli_write_str("set failed: armed\r\n"); return true; }
    if (bench_motor_active() || gyro_manual_calibration_active()) {
        cli_write_str("set failed: finish motor tests/calibration first\r\n");
        return true;
    }
    if (!antigravity_dmin_cli_parse_number(valstr, !config_antigravity_dmin_key_is_float(key), &v) ||
        !config_antigravity_dmin_set(key, v)) {
        cli_write_str("set failed\r\n");
        return true;
    }
    (void)config_antigravity_dmin_get(key, &v);
    snprintf(buf, sizeof buf, "ok %s=%.9g\r\n", key, (double)v);
    cli_write_str(buf);
    return true;
}
#endif
