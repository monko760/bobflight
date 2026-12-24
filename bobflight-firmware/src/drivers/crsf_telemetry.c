/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * N9 CRSF telemetry TX (see crsf_telemetry.h). Round-robin slot 0 Battery,
 * slot 1 Attitude, slot 2 Flight Mode; at most one frame per 100 ms. A slot
 * whose precondition is not met is skipped, so each frame type goes out at
 * most every 300 ms. Gated on crsf_telemetry == 1, a bound receiver UART, a
 * valid TX pin, fresh RX, no bench motor test and no manual gyro calibration.
 */
#include "drivers/crsf_telemetry.h"
#include "drivers/crsf.h"
#include "drivers/rx.h"
#include "drivers/rx_internal.h"
#include "drivers/power.h"
#include "flight/attitude.h"
#include "flight/arming.h"
#include "flight/failsafe.h"
#include "flight/config.h"
#include "sched/tasks.h"
#include "drivers/gyro.h"
#include "board/board.h"
#include "hal/hal.h"

#include <math.h>
#include <string.h>

#define CRSF_SYNC_FC 0xC8u
#define DEG_TO_RAD 0.017453292519943295f

/* Weak hooks: host unit tests that link rx.c/crsf.c without the runtime keep
 * the pre-N9 behaviour (no TX, counters 0). */
__attribute__((weak)) bool config_crsf_telemetry(void) { return false; }
__attribute__((weak)) const char *control_effective_name(void) { return "angle"; }

hal_uart_t *crsf_uart_handle(void);

static uint32_t g_last_tick;
static bool g_tick_started;
static unsigned g_slot;
static uint32_t g_tx_frames, g_tx_errors;

uint32_t crsf_telemetry_tx_frames(void) { return g_tx_frames; }
uint32_t crsf_telemetry_tx_errors(void) { return g_tx_errors; }

void crsf_telemetry_reset(void)
{
    g_last_tick = 0;
    g_tick_started = false;
    g_slot = 0;
    g_tx_frames = 0;
    g_tx_errors = 0;
}

size_t crsf_telemetry_frame(uint8_t type, const uint8_t *payload, size_t payload_len, uint8_t *out, size_t cap)
{
    if (!out || (!payload && payload_len) || payload_len > 60u || cap < payload_len + 4u) return 0;
    out[0] = CRSF_SYNC_FC;
    out[1] = (uint8_t)(payload_len + 2u);
    out[2] = type;
    if (payload_len) memcpy(out + 3, payload, payload_len);
    out[3 + payload_len] = crsf_crc8(out + 2, payload_len + 1u);
    return payload_len + 4u;
}

/* round(v) saturated to [0, max]; negative, NaN -> 0; +Inf -> max. */
static double sat_round(float v, double max)
{
    if (isnan(v) || v <= 0.f) return 0.0;
    if (isinf(v)) return max;
    double r = floor((double)v + 0.5);
    return r > max ? max : r;
}

bool crsf_telemetry_battery_payload(const power_state_t *power, unsigned capacity_mah, uint8_t out[8])
{
    if (!power || !out || !power->valid || !power->present) return false;
    const uint16_t voltage = (uint16_t)sat_round(power->voltage * 10.f, 65535.0);
    const uint16_t current = power->current_valid ? (uint16_t)sat_round(power->amps * 10.f, 65535.0) : 0u;
    uint32_t consumed = 0u;
    uint8_t remaining = 0u;
    if (power->consumption_valid) {
        consumed = (uint32_t)sat_round(power->consumed_mah, 16777215.0);
        if (capacity_mah > 0u) {
            const float pct = 100.f * (1.f - power->consumed_mah / (float)capacity_mah);
            if (isfinite(pct)) {
                double r = pct <= 0.f ? 0.0 : floor((double)pct + 0.5);
                remaining = (uint8_t)(r > 100.0 ? 100.0 : r);
            }
        }
    }
    out[0] = (uint8_t)(voltage >> 8); out[1] = (uint8_t)voltage;
    out[2] = (uint8_t)(current >> 8); out[3] = (uint8_t)current;
    out[4] = (uint8_t)(consumed >> 16); out[5] = (uint8_t)(consumed >> 8); out[6] = (uint8_t)consumed;
    out[7] = remaining;
    return true;
}

static int16_t rad_units(float deg)
{
    if (!isfinite(deg)) return 0;
    const float units = deg * DEG_TO_RAD * 10000.f;
    if (units >= 32767.f) return 32767;
    if (units <= -32768.f) return -32768;
    return (int16_t)lrintf(units);
}

void crsf_telemetry_attitude_payload(const float deg[3], uint8_t out[6])
{
    /* CRSF order: pitch, roll, yaw. attitude_degrees() is roll, pitch. */
    const int16_t v[3] = { rad_units(deg[1]), rad_units(deg[0]), rad_units(deg[2]) };
    for (unsigned i = 0; i < 3; i++) {
        const uint16_t u = (uint16_t)v[i];
        out[2 * i] = (uint8_t)(u >> 8);
        out[2 * i + 1] = (uint8_t)u;
    }
}

size_t crsf_telemetry_flight_mode_payload(const char *mode, uint8_t *out, size_t cap)
{
    const size_t n = strlen(mode) + 1u;
    if (n > cap) return 0;
    memcpy(out, mode, n);
    return n;
}

static const char *flight_mode_text(void)
{
    if (failsafe_active() || failsafe_stage() != FAILSAFE_STAGE_IDLE) return "FS";
    if (arming_state() != ARM_ARMED) return "DISARM";
    const char *m = control_effective_name();
    if (!strcmp(m, "acro")) return "ACRO";
    if (!strcmp(m, "horizon")) return "HORIZON";
    return "ANGLE";
}

/* Build the frame for one slot; returns its length, or 0 when skipped. */
static size_t build_slot(unsigned slot, uint8_t *frame, size_t cap)
{
    uint8_t payload[12];
    size_t n = 0;
    uint8_t type;
    if (slot == 0u) {
        if (!crsf_telemetry_battery_payload(power_state(), power_config()->capacity_mah, payload)) return 0;
        n = 8u; type = CRSF_TELEM_TYPE_BATTERY;
    } else if (slot == 1u) {
        if (attitude_state() != ATTITUDE_VALID) return 0;
        const float *a = attitude_degrees();
        const float deg[3] = { a[0], a[1], a[2] };
        crsf_telemetry_attitude_payload(deg, payload);
        n = 6u; type = CRSF_TELEM_TYPE_ATTITUDE;
    } else {
        n = crsf_telemetry_flight_mode_payload(flight_mode_text(), payload, sizeof payload);
        type = CRSF_TELEM_TYPE_FLIGHT_MODE;
    }
    return crsf_telemetry_frame(type, payload, n, frame, cap);
}

void crsf_telemetry_poll(void)
{
    const uint32_t now = hal_millis();
    if (g_tick_started && (uint32_t)(now - g_last_tick) < CRSF_TELEM_TICK_MS) return;
    g_tick_started = true;
    g_last_tick = now;

    const unsigned slot = g_slot;
    g_slot = (g_slot + 1u) % 3u;

    if (!config_crsf_telemetry()) return;
    const board_t *b = board_get();
    hal_uart_t *u = crsf_uart_handle();
    if (!b || !u || !rx_uart_bound() || !hal_pin_valid(b->tx_pin)) return;
    if (!rx_frame_fresh() || bench_motor_active() || gyro_manual_calibration_active()) return;

    uint8_t frame[CRSF_TELEM_MAX_FRAME];
    const size_t len = build_slot(slot, frame, sizeof frame);
    if (!len) return; /* slot precondition not met: skipped */
    if (hal_uart_write(u, frame, len) == len) g_tx_frames++;
    else g_tx_errors++;
}
