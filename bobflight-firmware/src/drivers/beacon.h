/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * N8 DShot beacon (DShot-only: no board definition has a buzzer/beeper pin).
 * Public DShot special commands 1..5 (BEACON1..BEACON5), sent with the
 * telemetry-request bit set. Strictly disarmed-only and never while a bench
 * motor test is active or pending. At least BEACON_COOLDOWN_MS between beacon
 * frames. RX_LOST repeats every BEACON_RX_LOST_PERIOD_MS while disarmed, once
 * an RX link was seen since boot and is now lost.
 */
#ifndef BOBFLIGHT_BEACON_H
#define BOBFLIGHT_BEACON_H
#include <stdint.h>
#include <stdbool.h>
#ifdef __cplusplus
extern "C" {
#endif

#define DSHOT_CMD_BEACON1 1u
#define DSHOT_CMD_BEACON5 5u
#define BEACON_COOLDOWN_MS 1000u
#define BEACON_RX_LOST_PERIOD_MS 1200u
#define BEACON_TONE_MAX 5u

typedef enum {
    BEACON_OK = 0,
    BEACON_ERR_ARMED,
    BEACON_ERR_MOTOR_TEST,
    BEACON_ERR_DISABLED,
    BEACON_ERR_COOLDOWN,
    BEACON_ERR_INVALID_TONE
} beacon_result_t;

/** Manual `beacon test`: tone 1..5, or 0 = use configured dshot_beacon_tone.
 * On BEACON_OK one beacon frame is queued for the next motor output frame. */
beacon_result_t beacon_test(unsigned tone);
const char *beacon_result_name(beacon_result_t r);
/** Called once per motor output frame (loop_mixer_dshot) before dshot_write.
 * Tracks RX-seen-since-boot and queues the periodic RX_LOST beacon. */
void beacon_tick(uint32_t now_ms);
/** Called by dshot_write for each motor frame. Returns 1..5 when this frame
 * must carry that beacon command (consumes the queued request), else 0. */
unsigned beacon_frame_command(void);
/** Observations (host tests): beacon frames emitted, last tone, last packet. */
uint32_t beacon_emit_count(void);
unsigned beacon_last_tone(void);
uint16_t beacon_last_packet(void);
bool beacon_rx_seen_since_boot(void);

#ifdef __cplusplus
}
#endif
#endif
