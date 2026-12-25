/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * P5 motor output limit (schema 14, append-only; LAYOUT_BYTES 688 -> 700).
 * Private; included by sched/tasks.c. Per PID profile (P2).
 *
 * Armed flight motor outputs (normal flight, failsafe HOLD and LAND), after the mixer
 * and before DShot encoding, when motor_output_limit < 100:
 *   limit = motor_output_limit / 100
 *   motor[i] = clamp(motor[i] * limit, 0, limit)      (non-finite -> 0)
 * The mixer already floors motors at min_throttle, so the scaled floor is
 * min_throttle * limit <= limit. At 100 the outputs are left untouched (bit-identical
 * to firmware without P5). Never called for disarmed output, failsafe DROP (both are
 * motor stop) or bench motor tests / switch output, which replace the mixer result.
 */
#ifndef BOBFLIGHT_MOTOR_OUTPUT_LIMIT_H
#define BOBFLIGHT_MOTOR_OUTPUT_LIMIT_H
#include "flight/config.h"
#include "flight/mixer.h"
#include <math.h>

static __attribute__((unused)) void motor_output_limit_apply(float motor_out[MIXER_MOTOR_COUNT])
{
    const unsigned pct = config_motor_output_limit();
    if (!motor_out || pct >= 100u) return;
    const float limit = (float)(pct < 25u ? 25u : pct) / 100.f;
    for (int i = 0; i < MIXER_MOTOR_COUNT; i++) {
        float m = motor_out[i];
        if (!isfinite(m) || !isfinite(limit)) { motor_out[i] = 0.f; continue; }
        m *= limit;
        if (!isfinite(m) || m < 0.f) m = 0.f;
        if (m > limit) m = limit;
        motor_out[i] = m;
    }
}
#endif
