/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * N12 PID extras CLI (schema 14, append-only; LAYOUT_BYTES 340 -> 356).
 * Private; included by cli.c (uses its cli_write_str).
 *   get pid_roll_f | pid_pitch_f | pid_yaw_f   -> <key>=<0..0.02>   (%.9g)
 *   get tpa_rate                               -> tpa_rate=<0..75>          (integer)
 *   get tpa_breakpoint                         -> tpa_breakpoint=<20..95>   (integer)
 *   get iterm_relax                            -> iterm_relax=<0|1>
 *   get iterm_relax_cutoff_hz                  -> iterm_relax_cutoff_hz=<5..50> (integer)
 *   set <key> <value>  -> ok <key>=<value> | set failed | set failed: armed
 *                      | set failed: finish motor tests/calibration first
 * Strict spelling: floats are plain decimals (no sign, exponent, hex, inf/nan);
 * whole-number keys have no fraction ("65.0" refused); iterm_relax is exactly
 * "0" or "1" ("01", "2", "-1", "1.0" refused); no leading zeros ("065").
 * Disarmed only, refused during a bench motor test or manual gyro calibration.
 * A successful set changes the stored image, so storage reports dirty.
 * `defaults` stays pid|rates|filters and never touches these keys.
 */
#ifndef BOBFLIGHT_PID_EXTRAS_CLI_H
#define BOBFLIGHT_PID_EXTRAS_CLI_H
#include "flight/config.h"
#include "flight/arming.h"
#include "drivers/dshot.h"
#include "drivers/gyro.h"
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <math.h>

static bool cmd_get_pid_extras(const char *key)
{
    char buf[64];
    float v = 0.f;
    if (!config_is_pid_extras_key(key) || !config_pid_extras_get(key, &v)) return false;
    snprintf(buf, sizeof buf, "%s=%.9g\r\n", key, (double)v);
    cli_write_str(buf);
    return true;
}

/* Strict number text: digits with an optional fraction for floats only; no sign,
 * exponent, hex, inf/nan; no leading zeros ("0", "0.5", ".5" ok; "01", "065" refused). */
static bool pid_extras_cli_parse_number(const char *t, bool integer_only, float *out)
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

static bool cmd_set_pid_extras(const char *key, const char *valstr)
{
    char buf[72];
    float v = 0.f;
    if (!config_is_pid_extras_key(key)) return false;
    if (arming_state() == ARM_ARMED) { cli_write_str("set failed: armed\r\n"); return true; }
    if (bench_motor_active() || gyro_manual_calibration_active()) {
        cli_write_str("set failed: finish motor tests/calibration first\r\n");
        return true;
    }
    bool ok;
    if (config_pid_extras_key_is_bool(key)) {
        ok = valstr && (!strcmp(valstr, "0") || !strcmp(valstr, "1"));
        if (ok) v = valstr[0] == '1' ? 1.f : 0.f;
    } else {
        ok = pid_extras_cli_parse_number(valstr, !config_pid_extras_key_is_float(key), &v);
    }
    if (!ok || !config_pid_extras_set(key, v)) { cli_write_str("set failed\r\n"); return true; }
    (void)config_pid_extras_get(key, &v);
    snprintf(buf, sizeof buf, "ok %s=%.9g\r\n", key, (double)v);
    cli_write_str(buf);
    return true;
}
#endif
