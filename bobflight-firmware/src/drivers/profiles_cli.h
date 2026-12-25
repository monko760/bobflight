/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * P2 PID and rate profile selectors (schema 14, append-only; LAYOUT_BYTES 356 -> 544).
 * Private; included by cli.c (uses its cli_write_str).
 *   get pid_profile | rate_profile      -> <key>=<1|2|3>
 *   set pid_profile | rate_profile <n>  -> ok <key>=<n> | set failed | set failed: armed
 *                                        | set failed: finish motor tests/calibration first
 * The value is exactly "1", "2" or "3": no sign, leading zero, fraction, exponent or
 * trailing text. Disarmed only, refused during a bench motor test or manual gyro
 * calibration; a refusal changes nothing (checked before anything is written).
 * The selected profile is live at once. The `get`/`set`/`defaults` commands for the
 * PID and rate keys always act on the active profile. Explicit `save` stores all six
 * profiles and both selectors.
 */
#ifndef BOBFLIGHT_PROFILES_CLI_H
#define BOBFLIGHT_PROFILES_CLI_H
#include "flight/config.h"
#include "flight/arming.h"
#include "drivers/gyro.h"
#include "sched/tasks.h"
#include <string.h>
#include <stdio.h>

static bool profiles_cli_key(const char *key)
{
    return key && (!strcmp(key, "pid_profile") || !strcmp(key, "rate_profile"));
}

static bool cmd_get_profile(const char *key)
{
    char buf[32];
    if (!profiles_cli_key(key)) return false;
    snprintf(buf, sizeof buf, "%s=%u\r\n", key, key[0] == 'p' ? config_pid_profile() : config_rate_profile());
    cli_write_str(buf);
    return true;
}

static bool cmd_set_profile(const char *key, const char *valstr)
{
    char buf[40];
    if (!profiles_cli_key(key)) return false;
    if (arming_state() == ARM_ARMED) { cli_write_str("set failed: armed\r\n"); return true; }
    if (bench_motor_active() || gyro_manual_calibration_active()) {
        cli_write_str("set failed: finish motor tests/calibration first\r\n");
        return true;
    }
    if (!valstr || valstr[0] < '1' || valstr[0] > '3' || valstr[1] != '\0') {
        cli_write_str("set failed\r\n");
        return true;
    }
    const unsigned n = (unsigned)(valstr[0] - '0');
    const bool ok = key[0] == 'p' ? config_pid_profile_select(n) : config_rate_profile_select(n);
    if (!ok) { cli_write_str("set failed\r\n"); return true; }
    snprintf(buf, sizeof buf, "ok %s=%u\r\n", key, n);
    cli_write_str(buf);
    return true;
}
#endif
