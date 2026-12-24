/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * N8 DShot beacon CLI (schema 14, append-only; LAYOUT_BYTES 276 -> 288).
 * Private; included by cli.c (uses its cli_write_str).
 *   get dshot_beacon_tone     -> dshot_beacon_tone=<0..5>
 *   get dshot_beacon_rx_lost  -> dshot_beacon_rx_lost=<0|1>
 *   get dshot_beacon_rx_set   -> dshot_beacon_rx_set=<0|1>
 *   set dshot_beacon_* <n>    -> ok <key>=<n> | set failed | set failed: armed
 *   beacon test [1..5]        -> ok: beacon tone <1..5>
 *                             | error: armed | error: motor_test_active
 *                             | error: beacon_disabled | error: beacon_cooldown
 *                             | error: invalid_tone
 * Disarmed only. `defaults` stays pid|rates|filters and never touches these keys.
 */
#ifndef BOBFLIGHT_BEACON_CLI_H
#define BOBFLIGHT_BEACON_CLI_H
#include "drivers/beacon.h"
#include "flight/config.h"
#include "flight/arming.h"
#include <stdio.h>
#include <string.h>

/* Returns true if key was a beacon key (reply written). */
static bool cmd_get_beacon(const char *key)
{
    char buf[64];
    uint32_t v = 0u;
    if (!config_is_beacon_key(key)) return false;
    (void)config_beacon_get(key, &v);
    snprintf(buf, sizeof buf, "%s=%lu\r\n", key, (unsigned long)v);
    cli_write_str(buf);
    return true;
}

/* Strict unsigned decimal integer (no sign, dot, exponent or junk). */
static bool beacon_cli_parse_uint(const char *t, unsigned long *out)
{
    unsigned long v = 0ul;
    if (!t || !*t) return false;
    for (const char *p = t; *p; p++) {
        if (*p < '0' || *p > '9') return false;
        v = v * 10ul + (unsigned long)(*p - '0');
        if (v > 1000000ul) return false;
    }
    *out = v;
    return true;
}

/* Returns true if key was a beacon key (reply written). */
static bool cmd_set_beacon(const char *key, const char *valstr)
{
    char buf[72];
    unsigned long v = 0ul;
    if (!config_is_beacon_key(key)) return false;
    if (arming_state() == ARM_ARMED) { cli_write_str("set failed: armed\r\n"); return true; }
    if (!beacon_cli_parse_uint(valstr, &v) || !config_beacon_set(key, (float)v)) {
        cli_write_str("set failed\r\n");
        return true;
    }
    uint32_t stored = 0u;
    (void)config_beacon_get(key, &stored);
    snprintf(buf, sizeof buf, "ok %s=%lu\r\n", key, (unsigned long)stored);
    cli_write_str(buf);
    return true;
}

/* `beacon ...` lines. Returns true (reply written). */
static bool cmd_beacon(const char *line)
{
    char buf[48];
    unsigned tone = 0u;
    const char *arg = NULL;
    if (strcmp(line, "beacon test") == 0) {
        arg = NULL;
    } else if (strncmp(line, "beacon test ", 12) == 0) {
        arg = line + 12;
    } else {
        cli_write_str("error: invalid_tone\r\n");
        return true;
    }
    if (arg) {
        unsigned long v = 0ul;
        if (!beacon_cli_parse_uint(arg, &v) || v < 1ul || v > 5ul) {
            /* Syntax is checked before state so malformed input is never a beacon. */
            if (arming_state() == ARM_ARMED) { cli_write_str("error: armed\r\n"); return true; }
            cli_write_str("error: invalid_tone\r\n");
            return true;
        }
        tone = (unsigned)v;
    }
    beacon_result_t r = beacon_test(tone);
    if (r != BEACON_OK) {
        snprintf(buf, sizeof buf, "error: %s\r\n", beacon_result_name(r));
        cli_write_str(buf);
        return true;
    }
    snprintf(buf, sizeof buf, "ok: beacon tone %u\r\n", tone ? tone : config_beacon_tone());
    cli_write_str(buf);
    return true;
}
#endif
