/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * P4 throttle shaping and limit (schema 14, append-only; LAYOUT_BYTES 628 -> 688).
 * Private; included by sched/tasks.c. Per RATE profile (P2), defaults are neutral so the
 * mixer sees the pilot throttle bit for bit as before P4.
 *
 * Curve (t in [0, 1], m = throttle_mid / 100, e = throttle_expo / 100):
 *   expo 0            -> t (exact identity)
 *   t <= m (m > 0)    -> cubic Hermite on [0, m]  from (0, 0) to (m, m), end slopes 1+e and 1-e
 *   t >  m (m < 1)    -> cubic Hermite on [m, 1]  from (m, m) to (1, 1), end slopes 1-e and 1+e
 * Each piece has delta = 1 and end slopes in [0, 2], so alpha^2 + beta^2 <= 8 < 9
 * (Fritsch-Carlson): strictly increasing for every (mid, expo) in [0..100]^2, with
 * exact endpoints 0 -> 0 and 1 -> 1, and slope 1-e at the mid point (flatter hover).
 * Limit: off -> shaped; scale -> shaped * limit/100; clip -> min(shaped, limit/100).
 * Boost: PT1-filtered derivative (high-pass) of the shaped throttle, scaled by
 * throttle_boost/100 * THROTTLE_BOOST_SECONDS, added and clamped to [0, active ceiling].
 */
#ifndef BOBFLIGHT_THROTTLE_SHAPING_H
#define BOBFLIGHT_THROTTLE_SHAPING_H
#include "flight/config.h"
#include <math.h>

#define THROTTLE_BOOST_CUTOFF_HZ 10.f
/* Seconds of throttle derivative that full boost (100) adds at a unit derivative. */
#define THROTTLE_BOOST_SECONDS 0.05f

static float ts_hermite(float u, float y0, float y1, float h, float s0, float s1)
{
    const float u2 = u * u, u3 = u2 * u;
    return (2.f * u3 - 3.f * u2 + 1.f) * y0 + (u3 - 2.f * u2 + u) * h * s0
         + (-2.f * u3 + 3.f * u2) * y1 + (u3 - u2) * h * s1;
}

/** Mid/expo shaping of normalized throttle t. */
static __attribute__((unused)) float throttle_shape_curve(float t, unsigned mid_pct, unsigned expo_pct)
{
    if (!isfinite(t)) return 0.f;
    if (t <= 0.f) return 0.f;
    if (t >= 1.f) return 1.f;
    if (expo_pct == 0u) return t;
    const float e = (float)(expo_pct > 100u ? 100u : expo_pct) / 100.f;
    const float m = (float)(mid_pct > 100u ? 100u : mid_pct) / 100.f;
    float y;
    if (t <= m && m > 0.f) y = ts_hermite(t / m, 0.f, m, m, 1.f + e, 1.f - e);
    else if (m < 1.f) y = ts_hermite((t - m) / (1.f - m), m, 1.f, 1.f - m, 1.f - e, 1.f + e);
    else y = t;
    if (!isfinite(y)) return t;
    return y < 0.f ? 0.f : y > 1.f ? 1.f : y;
}

/** Active ceiling: limit/100 when scale or clip is selected, else 1. */
static __attribute__((unused)) float throttle_active_ceiling(void)
{
    const unsigned type = config_throttle_limit_type();
    if (type == CONFIG_THROTTLE_LIMIT_OFF) return 1.f;
    return (float)config_throttle_limit_percent() / 100.f;
}

/** Shaped and limited throttle (no boost). */
static __attribute__((unused)) float throttle_shape_limit(float t)
{
    const float shaped = throttle_shape_curve(t, config_throttle_mid(), config_throttle_expo());
    const unsigned type = config_throttle_limit_type();
    const float ceiling = throttle_active_ceiling();
    float y = shaped;
    if (type == CONFIG_THROTTLE_LIMIT_SCALE) y = shaped * ceiling;
    else if (type == CONFIG_THROTTLE_LIMIT_CLIP) y = shaped < ceiling ? shaped : ceiling;
    if (!isfinite(y)) return 0.f;
    return y < 0.f ? 0.f : y > ceiling ? ceiling : y;
}

static float ts_prev, ts_hp;
static int ts_init;
static unsigned ts_profile;

static __attribute__((unused)) void throttle_shaping_reset(void) { ts_prev = 0.f; ts_hp = 0.f; ts_init = 0; ts_profile = config_rate_profile(); }

/**
 * Live pilot throttle in normal flight -> shaped, limited and boosted throttle.
 * dt: seconds since the previous call (nominal PID period when unknown).
 */
static __attribute__((unused)) float throttle_shaping_apply(float t, float dt)
{
    if (!isfinite(t)) { throttle_shaping_reset(); return 0.f; }
    if (t < 0.f) t = 0.f;
    if (t > 1.f) t = 1.f;
    if (config_rate_profile() != ts_profile) throttle_shaping_reset();
    const float shaped = throttle_shape_curve(t, config_throttle_mid(), config_throttle_expo());
    float limited = throttle_shape_limit(t);
    const float ceiling = throttle_active_ceiling();
    const unsigned boost = config_throttle_boost();
    if (boost == 0u) { ts_prev = shaped; ts_hp = 0.f; ts_init = 1; return limited; }
    if (!isfinite(dt) || dt <= 0.f || dt >= 0.02f) dt = 0.00025f;
    if (!ts_init) { ts_prev = shaped; ts_hp = 0.f; ts_init = 1; }
    else {
        const float d = (shaped - ts_prev) / dt;
        ts_prev = shaped;
        const float rc = 1.f / (6.283185307179586f * THROTTLE_BOOST_CUTOFF_HZ);
        const float alpha = dt / (rc + dt);
        ts_hp += alpha * (d - ts_hp);
        if (!isfinite(ts_hp)) ts_hp = 0.f;
    }
    float y = limited + ((float)boost / 100.f) * THROTTLE_BOOST_SECONDS * ts_hp;
    if (!isfinite(y)) y = limited;
    if (y < 0.f) y = 0.f;
    if (y > ceiling) y = ceiling;
    if (y > 1.f) y = 1.f;
    return y;
}
#endif
