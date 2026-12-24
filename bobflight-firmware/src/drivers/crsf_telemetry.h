/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * N9 CRSF telemetry TX: Battery Sensor (0x08), Attitude (0x1E), Flight Mode (0x21).
 * Clean-room from public CRSF protocol docs (sync 0xC8, length = type + payload +
 * CRC, CRC8 poly 0xD5 over type + payload). Full-duplex TX on the configured
 * receiver UART via hal_uart_write.
 */
#ifndef BOBFLIGHT_CRSF_TELEMETRY_H
#define BOBFLIGHT_CRSF_TELEMETRY_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "drivers/power.h"

#ifdef __cplusplus
extern "C" {
#endif

#define CRSF_TELEM_TYPE_BATTERY 0x08u
#define CRSF_TELEM_TYPE_ATTITUDE 0x1Eu
#define CRSF_TELEM_TYPE_FLIGHT_MODE 0x21u
#define CRSF_TELEM_MAX_FRAME 16u
#define CRSF_TELEM_TICK_MS 100u

/**
 * Frame one telemetry frame: [0xC8][payload_len + 2][type][payload...][crc8].
 * Returns the total frame length, or 0 if out is too small or payload_len > 60.
 */
size_t crsf_telemetry_frame(uint8_t type, const uint8_t *payload, size_t payload_len, uint8_t *out, size_t cap);

/**
 * Battery Sensor payload (8 bytes). Returns false (no frame) unless
 * power->valid && power->present.
 */
bool crsf_telemetry_battery_payload(const power_state_t *power, unsigned capacity_mah, uint8_t out[8]);

/**
 * Attitude payload: pitch, roll, yaw each int16 BE in 0.0001 rad, from degrees.
 * Non-finite values encode 0; values saturate to [-32768, 32767].
 */
void crsf_telemetry_attitude_payload(const float deg[3], uint8_t out[6]);

/** Flight Mode payload: NUL-terminated ASCII. Returns payload length incl. NUL. */
size_t crsf_telemetry_flight_mode_payload(const char *mode, uint8_t *out, size_t cap);

/** Scheduler state: timer, slot, counters. Called from crsf_init (boot, UART/map change, load). */
void crsf_telemetry_reset(void);
/** Called from rx_poll(); sends at most one frame per CRSF_TELEM_TICK_MS. */
void crsf_telemetry_poll(void);

uint32_t crsf_telemetry_tx_frames(void);
uint32_t crsf_telemetry_tx_errors(void);

#ifdef __cplusplus
}
#endif

#endif /* BOBFLIGHT_CRSF_TELEMETRY_H */
