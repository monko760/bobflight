/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * N4 adjustable failsafe settings (schema 14, append-only; LAYOUT_BYTES 276).
 * Private; included by cli.c (uses its cli_write_str).
 *   get failsafe_procedure     -> failsafe_procedure=drop|land
 *   get failsafe_delay_ms      -> failsafe_delay_ms=<0..5000>
 *   get failsafe_off_delay_ms  -> failsafe_off_delay_ms=<0..10000>
 *   get failsafe_throttle      -> failsafe_throttle=<0..0.8>   (normalized, like min_throttle)
 *   set failsafe_* <value>     -> ok <key>=<value> | set failed | set failed: armed
 * Disarmed only (cmd_set refuses every key while armed first). `defaults` stays
 * pid|rates|filters and never touches these keys.
 */
#ifndef BOBFLIGHT_FAILSAFE_CLI_H
#define BOBFLIGHT_FAILSAFE_CLI_H
#include "flight/config.h"
#include "flight/arming.h"
#include "drivers/setting_format.h"
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <math.h>

static bool failsafe_cli_key(const char *key)
{
    return key && (!strcmp(key, "failsafe_procedure") || config_is_failsafe_numeric_key(key));
}

/* Returns true if key was a failsafe key (reply written). */
static bool cmd_get_failsafe(const char *key)
{
    char buf[64];
    if (!failsafe_cli_key(key)) return false;
    if (!strcmp(key, "failsafe_procedure")) {
        snprintf(buf, sizeof buf, "failsafe_procedure=%s\r\n",
                 config_failsafe_procedure_name(config_failsafe_procedure()));
    } else {
        float v = 0.f;
        (void)config_failsafe_get(key, &v);
        setting_format_line(buf, sizeof buf, "", key, v);
    }
    cli_write_str(buf);
    return true;
}

/* Strict decimal: digits with an optional fraction; no sign, no exponent, no
 * hex, no inf/nan. Range/whole-number rules are config_failsafe_value_valid. */
static bool failsafe_cli_parse_number(const char *t, float *out)
{
    if (!t || !*t) return false;
    bool digit = false, dot = false;
    for (const char *p = t; *p; p++) {
        if (*p >= '0' && *p <= '9') { digit = true; continue; }
        if (*p == '.' && !dot) { dot = true; continue; }
        return false;
    }
    if (!digit) return false;
    char *end = NULL;
    float v = strtof(t, &end);
    if (end == t || *end || !isfinite(v)) return false;
    *out = v;
    return true;
}

/* Returns true if key was a failsafe key (reply written). */
static bool cmd_set_failsafe(const char *key, const char *valstr)
{
    char buf[72];
    if (!failsafe_cli_key(key)) return false;
    /* cmd_set already refuses every key while armed; repeated so this is safe alone. */
    if (arming_state() == ARM_ARMED) { cli_write_str("set failed: armed\r\n"); return true; }
    if (!valstr || !*valstr) { cli_write_str("set failed\r\n"); return true; }
    if (!strcmp(key, "failsafe_procedure")) {
        failsafe_procedure_t p;
        if (!config_failsafe_procedure_parse(valstr, &p) || !config_set_failsafe_procedure(p)) {
            cli_write_str("set failed\r\n");
            return true;
        }
        snprintf(buf, sizeof buf, "ok failsafe_procedure=%s\r\n",
                 config_failsafe_procedure_name(config_failsafe_procedure()));
        cli_write_str(buf);
        return true;
    }
    float v = 0.f;
    if (!failsafe_cli_parse_number(valstr, &v) || !config_failsafe_set(key, v)) {
        cli_write_str("set failed\r\n");
        return true;
    }
    (void)config_failsafe_get(key, &v);
    snprintf(buf, sizeof buf, "ok %s=%.6g\r\n", key, (double)v);
    cli_write_str(buf);
    return true;
}
#endif
