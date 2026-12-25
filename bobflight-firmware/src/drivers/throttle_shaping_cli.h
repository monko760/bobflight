/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * P4 throttle shaping and limit CLI (schema 14, append-only; LAYOUT_BYTES 628 -> 688).
 * Private; included by cli.c (uses its cli_write_str).
 *   get throttle_mid | throttle_expo | throttle_limit_percent | throttle_boost -> <key>=<integer>
 *   get throttle_limit_type -> throttle_limit_type=<off|scale|clip>
 *   set <key> <value>  -> ok <key>=<value> | set failed | set failed: armed
 *                      | set failed: finish motor tests/calibration first
 * Always the ACTIVE rate profile (P2). Strict spelling: whole numbers only, no sign,
 * fraction, exponent, hex or leading zeros; the limit type is exactly off, scale or clip.
 * Disarmed only, refused during a bench motor test or manual gyro calibration.
 */
#ifndef BOBFLIGHT_THROTTLE_SHAPING_CLI_H
#define BOBFLIGHT_THROTTLE_SHAPING_CLI_H
#include "flight/config.h"
#include "flight/arming.h"
#include "drivers/gyro.h"
#include "sched/tasks.h"
#include <string.h>
#include <stdio.h>

static bool cmd_get_throttle_shaping(const char *key)
{
    char buf[64];
    float v = 0.f;
    if (!config_is_throttle_shaping_key(key) || !config_throttle_shaping_get(key, &v)) return false;
    if (config_throttle_shaping_key_is_enum(key))
        snprintf(buf, sizeof buf, "%s=%s\r\n", key, config_throttle_limit_type_name((unsigned)v));
    else
        snprintf(buf, sizeof buf, "%s=%u\r\n", key, (unsigned)v);
    cli_write_str(buf);
    return true;
}

static bool throttle_shaping_cli_parse_uint(const char *t, unsigned *out)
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

static bool cmd_set_throttle_shaping(const char *key, const char *valstr)
{
    char buf[72];
    float v = 0.f;
    if (!config_is_throttle_shaping_key(key)) return false;
    if (arming_state() == ARM_ARMED) { cli_write_str("set failed: armed\r\n"); return true; }
    if (bench_motor_active() || gyro_manual_calibration_active()) {
        cli_write_str("set failed: finish motor tests/calibration first\r\n");
        return true;
    }
    bool parsed;
    if (config_throttle_shaping_key_is_enum(key)) {
        unsigned t = 0u;
        parsed = config_throttle_limit_type_parse(valstr, &t);
        v = (float)t;
    } else {
        unsigned n = 0u;
        parsed = throttle_shaping_cli_parse_uint(valstr, &n);
        v = (float)n;
    }
    if (!parsed || !config_throttle_shaping_set(key, v)) {
        cli_write_str("set failed\r\n");
        return true;
    }
    (void)config_throttle_shaping_get(key, &v);
    if (config_throttle_shaping_key_is_enum(key))
        snprintf(buf, sizeof buf, "ok %s=%s\r\n", key, config_throttle_limit_type_name((unsigned)v));
    else
        snprintf(buf, sizeof buf, "ok %s=%u\r\n", key, (unsigned)v);
    cli_write_str(buf);
    return true;
}
#endif
