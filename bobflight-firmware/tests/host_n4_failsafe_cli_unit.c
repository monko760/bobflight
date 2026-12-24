/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * N4: drivers/failsafe_cli.h unit test with the real config. Armed refusal
 * ("set failed: armed", value unchanged) for all four keys, token and bounds
 * rejection, and the defaults groups leaving failsafe alone.
 */
#include <assert.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include "flight/arming.h"
#include "sched/tasks.h"
static char output[4096];
static bool armed;
static void cli_write_str(const char *s) { assert(strlen(output) + strlen(s) < sizeof output); strcat(output, s); }
arm_state_t arming_state(void) { return armed ? ARM_ARMED : ARM_DISARMED; }
bool bench_motor_active(void) { return false; }
bool gyro_manual_calibration_active(void) { return false; }
#include "drivers/failsafe_cli.h"
#include "drivers/defaults_cli.h"

static const char *set(const char *k, const char *v) { output[0] = 0; assert(cmd_set_failsafe(k, v)); return output; }
static const char *get(const char *k) { output[0] = 0; assert(cmd_get_failsafe(k)); return output; }

int main(void)
{
    config_init();
    assert(!cmd_set_failsafe("min_throttle", "0.1") && !cmd_get_failsafe("motor_direction"));
    assert(!strcmp(get("failsafe_procedure"), "failsafe_procedure=drop\r\n"));
    assert(!strcmp(get("failsafe_delay_ms"), "failsafe_delay_ms=0\r\n"));
    assert(!strcmp(get("failsafe_off_delay_ms"), "failsafe_off_delay_ms=3000\r\n"));
    assert(!strcmp(get("failsafe_throttle"), "failsafe_throttle=0.35\r\n"));
    assert(!strcmp(set("failsafe_procedure", "land"), "ok failsafe_procedure=land\r\n"));
    assert(!strcmp(set("failsafe_delay_ms", "5000"), "ok failsafe_delay_ms=5000\r\n"));
    assert(!strcmp(set("failsafe_off_delay_ms", "10000"), "ok failsafe_off_delay_ms=10000\r\n"));
    assert(!strcmp(set("failsafe_throttle", "0.8"), "ok failsafe_throttle=0.8\r\n"));
    assert(!strcmp(set("failsafe_procedure", "hold"), "set failed\r\n"));
    assert(!strcmp(set("failsafe_throttle", "0.5"), "ok failsafe_throttle=0.5\r\n"));

    /* Armed: every key refused with the existing line, even with a bad value. */
    armed = true;
    assert(!strcmp(set("failsafe_procedure", "drop"), "set failed: armed\r\n"));
    assert(!strcmp(set("failsafe_delay_ms", "0"), "set failed: armed\r\n"));
    assert(!strcmp(set("failsafe_off_delay_ms", "1"), "set failed: armed\r\n"));
    assert(!strcmp(set("failsafe_throttle", "0.1"), "set failed: armed\r\n"));
    assert(!strcmp(set("failsafe_throttle", "nan"), "set failed: armed\r\n"));
    armed = false;
    assert(config_failsafe_procedure() == FAILSAFE_PROCEDURE_LAND);
    assert(!strcmp(get("failsafe_delay_ms"), "failsafe_delay_ms=5000\r\n"));
    assert(!strcmp(get("failsafe_off_delay_ms"), "failsafe_off_delay_ms=10000\r\n"));
    assert(!strcmp(get("failsafe_throttle"), "failsafe_throttle=0.5\r\n"));

    /* defaults pid|rates|filters do not reset failsafe. */
    static const char *const groups[] = {"defaults pid", "defaults rates", "defaults filters"};
    for (unsigned i = 0; i < 3; i++) { output[0] = 0; assert(cmd_defaults(groups[i])); }
    output[0] = 0; assert(cmd_defaults("defaults failsafe"));
    assert(!strcmp(output, "defaults_error: unknown_group\r\n"));
    assert(config_failsafe_procedure() == FAILSAFE_PROCEDURE_LAND);
    assert(!strcmp(get("failsafe_delay_ms"), "failsafe_delay_ms=5000\r\n"));
    assert(!strcmp(get("failsafe_throttle"), "failsafe_throttle=0.5\r\n"));
    puts("PASS N4 failsafe CLI unit: armed refusal on all four keys, hold rejected, defaults groups untouched");
    return 0;
}
