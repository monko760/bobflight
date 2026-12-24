/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * N4: the staged failsafe uses the live failsafe_* settings (flight/config.c):
 * boot defaults, after `set`-equivalent config changes, custom Stage 1 window,
 * LAND off-delay 0, custom LAND throttle, healthy link stays armed (F6 guard),
 * and the internal HOLD action keeps its fixed 3000 ms cap.
 */
#include "flight/arming.h"
#include "flight/failsafe.h"
#include "flight/config.h"
#include <stdio.h>
#include <stdlib.h>

static float g_rc[16];
const float *rx_channels(void) { return g_rc; }
bool gyro_is_healthy(void) { return true; }

static int failures;
#define CHECK(c,msg) do{ if(!(c)){ fprintf(stderr,"FAIL %s:%d: %s\n",__FILE__,__LINE__,msg); failures++; } }while(0)

static void fresh(void) { config_init(); config_failsafe_defaults(); arming_init(); failsafe_init(); g_rc[3] = 0.f; }
static void arm_at(uint32_t t)
{
    arming_set_gyro_healthy(true);
    g_rc[3] = 0.f;
    failsafe_note_rx_frame(t);
    CHECK(arming_try_arm() && arming_state() == ARM_ARMED, "helper arm");
}
static void set_land(float delay, float off, float thr)
{
    CHECK(config_set_failsafe_procedure(FAILSAFE_PROCEDURE_LAND), "set land");
    CHECK(config_failsafe_set("failsafe_delay_ms", delay), "set delay");
    CHECK(config_failsafe_set("failsafe_off_delay_ms", off), "set off");
    CHECK(config_failsafe_set("failsafe_throttle", thr), "set thr");
}

int main(void)
{
    float s[4];

    /* Boot defaults: DROP, delay 0 -> stale link disarms at once (baseline). */
    fresh(); arm_at(1000);
    failsafe_tick(1251);
    CHECK(arming_state() == ARM_DISARMED && failsafe_stage() == FAILSAFE_STAGE_PROCEDURE, "default drop");

    /* delay 1000: Stage 1 HOLD lasts 1000 ms after the 250 ms stale timeout. */
    fresh(); CHECK(config_failsafe_set("failsafe_delay_ms", 1000), "delay 1000"); arm_at(1000);
    failsafe_tick(1251);
    CHECK(failsafe_stage() == FAILSAFE_STAGE_HOLD && arming_state() == ARM_ARMED, "delay>0 enters HOLD");
    failsafe_tick(2250);
    CHECK(failsafe_stage() == FAILSAFE_STAGE_HOLD && arming_state() == ARM_ARMED, "HOLD until delay elapsed");
    failsafe_note_rx_frame(2000);
    CHECK(failsafe_stage() == FAILSAFE_STAGE_IDLE && arming_state() == ARM_ARMED, "recovery inside custom window");
    failsafe_tick(2251);
    CHECK(arming_state() == ARM_ARMED, "healthy after recovery");
    failsafe_note_rx_frame(2251);
    failsafe_tick(2251 + 251);
    failsafe_tick(2251 + 251 + 999);
    CHECK(failsafe_stage() == FAILSAFE_STAGE_HOLD && arming_state() == ARM_ARMED, "second loss HOLD");
    failsafe_tick(2251 + 251 + 1000);
    CHECK(failsafe_stage() == FAILSAFE_STAGE_PROCEDURE && arming_state() == ARM_DISARMED, "delay elapsed -> DROP");

    /* LAND with off delay 0 disarms immediately on entering PROCEDURE. */
    fresh(); set_land(0, 0, 0.35f); arm_at(1000);
    failsafe_tick(1251);
    CHECK(failsafe_stage() == FAILSAFE_STAGE_PROCEDURE, "land enters PROCEDURE");
    failsafe_tick(1251);
    CHECK(arming_state() == ARM_DISARMED, "land off delay 0 disarms at once");

    /* LAND with custom off delay and throttle: outputs failsafe_throttle, then disarms. */
    fresh(); set_land(200, 5000, 0.2f); arm_at(10000);
    g_rc[3] = 0.7f;
    failsafe_tick(10251);
    CHECK(failsafe_stage() == FAILSAFE_STAGE_HOLD, "land custom HOLD");
    s[3] = 9.f; CHECK(failsafe_command_override(s) && s[3] > 0.699f && s[3] < 0.701f, "HOLD keeps held throttle");
    failsafe_tick(10451);
    CHECK(failsafe_stage() == FAILSAFE_STAGE_PROCEDURE && arming_state() == ARM_ARMED, "land PROCEDURE");
    s[3] = 9.f; CHECK(failsafe_command_override(s) && s[3] > 0.199f && s[3] < 0.201f, "LAND outputs failsafe_throttle 0.2");
    failsafe_tick(15450);
    CHECK(arming_state() == ARM_ARMED, "LAND armed before off delay");
    failsafe_tick(15451);
    CHECK(arming_state() == ARM_DISARMED, "LAND disarms after off delay");

    /* Healthy link: custom LAND/HOLD settings never disarm while frames arrive (F6 guard). */
    fresh(); set_land(500, 100, 0.3f); arm_at(0);
    for (uint32_t t = 0; t <= 12000; t += 10) { failsafe_note_rx_frame(t); failsafe_tick(t); }
    CHECK(arming_state() == ARM_ARMED && failsafe_stage() == FAILSAFE_STAGE_IDLE, "healthy link stays armed");

    /* Change after a healthy period applies live: switch to LAND mid-session. */
    set_land(0, 1000, 0.5f);
    failsafe_note_rx_frame(12010);
    failsafe_tick(12010 + 251);
    CHECK(failsafe_stage() == FAILSAFE_STAGE_PROCEDURE && arming_state() == ARM_ARMED, "live LAND applied");
    s[3] = 9.f; CHECK(failsafe_command_override(s) && s[3] > 0.499f && s[3] < 0.501f, "live throttle 0.5");
    failsafe_tick(12010 + 251 + 1000);
    CHECK(arming_state() == ARM_DISARMED, "live off delay 1000");

    /* Internal HOLD action keeps its fixed 3000 ms cap regardless of off delay. */
    fresh(); CHECK(config_failsafe_set("failsafe_off_delay_ms", 10000), "off 10000");
    failsafe_set_action(FAILSAFE_ACTION_HOLD);
    arm_at(3000);
    failsafe_tick(3251); failsafe_tick(3252);
    CHECK(failsafe_stage() == FAILSAFE_STAGE_PROCEDURE && arming_state() == ARM_ARMED, "internal HOLD in PROCEDURE");
    failsafe_tick(3251 + 2999);
    CHECK(arming_state() == ARM_ARMED, "HOLD before cap");
    failsafe_tick(3251 + 3000);
    CHECK(arming_state() == ARM_DISARMED, "HOLD cap 3000 unchanged");

    if (failures) { fprintf(stderr, "%d failure(s)\n", failures); return 1; }
    puts("PASS N4 failsafe runtime: live settings, custom Stage 1 window, LAND off delay 0, custom LAND throttle/off delay, healthy link, internal HOLD cap");
    return 0;
}
