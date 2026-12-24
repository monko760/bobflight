/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * N9 CRSF telemetry CLI (schema 14, append-only; LAYOUT_BYTES 336 -> 340).
 * Private; included by cli.c (uses its cli_write_str).
 *   get crsf_telemetry    -> crsf_telemetry=<0|1>
 *   set crsf_telemetry 0|1 -> ok crsf_telemetry=<0|1> | set failed | set failed: armed
 *                          | set failed: finish motor tests/calibration first
 * Strictly the single character 0 or 1. Disarmed only, refused during a bench
 * motor test or manual gyro calibration. `defaults` stays pid|rates|filters.
 */
#ifndef BOBFLIGHT_TELEMETRY_CLI_H
#define BOBFLIGHT_TELEMETRY_CLI_H
#include "flight/config.h"
#include "flight/arming.h"
#include "drivers/gyro.h"
#include "sched/tasks.h"
#include <string.h>
#include <stdio.h>

static bool cmd_get_crsf_telemetry(const char *key)
{
    char buf[40];
    if (strcmp(key, "crsf_telemetry")) return false;
    snprintf(buf, sizeof buf, "crsf_telemetry=%u\r\n", config_crsf_telemetry() ? 1u : 0u);
    cli_write_str(buf);
    return true;
}

static bool cmd_set_crsf_telemetry(const char *key, const char *valstr)
{
    char buf[40];
    if (strcmp(key, "crsf_telemetry")) return false;
    if (arming_state() == ARM_ARMED) { cli_write_str("set failed: armed\r\n"); return true; }
    if (bench_motor_active() || gyro_manual_calibration_active()) {
        cli_write_str("set failed: finish motor tests/calibration first\r\n");
        return true;
    }
    if (!valstr || (strcmp(valstr, "0") && strcmp(valstr, "1"))) { cli_write_str("set failed\r\n"); return true; }
    (void)config_crsf_telemetry_set(valstr[0] == '1' ? 1u : 0u);
    snprintf(buf, sizeof buf, "ok crsf_telemetry=%u\r\n", config_crsf_telemetry() ? 1u : 0u);
    cli_write_str(buf);
    return true;
}
#endif
