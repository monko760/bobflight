/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * P5 motor output limit CLI (schema 14, append-only; LAYOUT_BYTES 688 -> 700).
 * Private; included by cli.c (uses its cli_write_str).
 *   get motor_output_limit          -> motor_output_limit=<25..100>
 *   set motor_output_limit <25..100> -> ok motor_output_limit=<n> | set failed | set failed: armed
 *                                    | set failed: finish motor tests/calibration first
 * Always the ACTIVE PID profile (P2). Strict spelling: whole numbers only, no sign,
 * fraction, exponent, hex or leading zeros. Disarmed only, refused during a bench
 * motor test or manual gyro calibration, with zero mutation.
 */
#ifndef BOBFLIGHT_MOTOR_OUTPUT_LIMIT_CLI_H
#define BOBFLIGHT_MOTOR_OUTPUT_LIMIT_CLI_H
#include "flight/config.h"
#include "flight/arming.h"
#include "drivers/gyro.h"
#include "sched/tasks.h"
#include <string.h>
#include <stdio.h>

static bool cmd_get_motor_output_limit(const char *key)
{
    char buf[64];
    float v = 0.f;
    if (!config_is_motor_output_limit_key(key) || !config_motor_output_limit_get(&v)) return false;
    snprintf(buf, sizeof buf, "%s=%u\r\n", key, (unsigned)v);
    cli_write_str(buf);
    return true;
}

static bool motor_output_limit_cli_parse_uint(const char *t, unsigned *out)
{
    if (!t || !*t) return false;
    size_t n = strlen(t);
    if (n > 3u) return false;
    for (size_t i = 0; i < n; i++) if (t[i] < '0' || t[i] > '9') return false;
    if (n > 1u && t[0] == '0') return false;
    unsigned v = 0u;
    for (size_t i = 0; i < n; i++) v = v * 10u + (unsigned)(t[i] - '0');
    *out = v;
    return true;
}

static bool cmd_set_motor_output_limit(const char *key, const char *valstr)
{
    char buf[72];
    float v = 0.f;
    if (!config_is_motor_output_limit_key(key)) return false;
    if (arming_state() == ARM_ARMED) { cli_write_str("set failed: armed\r\n"); return true; }
    if (bench_motor_active() || gyro_manual_calibration_active()) {
        cli_write_str("set failed: finish motor tests/calibration first\r\n");
        return true;
    }
    unsigned n = 0u;
    if (!motor_output_limit_cli_parse_uint(valstr, &n) || !config_motor_output_limit_set((float)n)) {
        cli_write_str("set failed\r\n");
        return true;
    }
    (void)config_motor_output_limit_get(&v);
    snprintf(buf, sizeof buf, "ok %s=%u\r\n", key, (unsigned)v);
    cli_write_str(buf);
    return true;
}
#endif
