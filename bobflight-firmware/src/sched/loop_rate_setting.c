/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
#include "sched/loop_rate_setting.h"
#include "sched/loop_rate.h"
#include <string.h>

/* 0 = board default (resolved on read, so defaults follow the board). */
static uint32_t g_setting_hz;

uint32_t loop_rate_setting_default_hz(void)
{
    return loop_rate_board_default_fast(board_get()) ? LOOP_RATE_SETTING_4K : LOOP_RATE_SETTING_1K;
}

/* Only these requests have a lossless legacy encoding. Never infer a pair
 * from an arbitrary integer divider or include the guard-only 4000/2000. */
static uint32_t requested_gyro_hz(uint32_t hz)
{
    switch (hz) {
    case LOOP_RATE_SETTING_1K: return LOOP_RATE_LEGACY_GYRO_HZ;
    case LOOP_RATE_SETTING_4K:
    case LOOP_RATE_SETTING_8K: return LOOP_RATE_FAST_GYRO_HZ;
    default: return 0u;
    }
}

bool loop_rate_setting_allowed(uint32_t hz)
{
    return requested_gyro_hz(hz) != 0u;
}

bool loop_rate_setting_wants_8k_gyro(uint32_t hz)
{
    return requested_gyro_hz(hz) == LOOP_RATE_FAST_GYRO_HZ;
}

const char *loop_rate_setting_unsupported_reason(uint32_t hz)
{
    if (!loop_rate_setting_allowed(hz)) return "not-1000-4000-8000";
    if (loop_rate_setting_wants_8k_gyro(hz) && !loop_rate_board_fast(board_get()))
        return "board-has-no-8k-gyro-path";
    return NULL;
}

bool loop_rate_request_decode(uint32_t setting_hz, loop_rate_request_t *out)
{
    if (!out || loop_rate_setting_unsupported_reason(setting_hz)) return false;
    *out = (loop_rate_request_t){requested_gyro_hz(setting_hz), setting_hz};
    return true;
}

bool loop_rate_request_encode(loop_rate_request_t request, uint32_t *setting_hz)
{
    loop_rate_request_t canonical;
    if (!setting_hz || !loop_rate_request_decode(request.pid_hz, &canonical) ||
        canonical.gyro_task_hz != request.gyro_task_hz) return false;
    *setting_hz = canonical.pid_hz;
    return true;
}

bool loop_rate_setting_parse(const char *text, uint32_t *out)
{
    static const struct { const char *text; uint32_t hz; } k[] = {
        {"1000", LOOP_RATE_SETTING_1K}, {"4000", LOOP_RATE_SETTING_4K}, {"8000", LOOP_RATE_SETTING_8K}};
    if (!text || !out) return false;
    for (unsigned i = 0; i < sizeof k / sizeof k[0]; ++i) {
        if (strcmp(text, k[i].text) == 0) { *out = k[i].hz; return true; }
    }
    return false;
}

bool loop_rate_setting_set(uint32_t hz)
{
    if (loop_rate_setting_unsupported_reason(hz)) return false;
    g_setting_hz = hz;
    return true;
}

uint32_t loop_rate_setting_get(void)
{
    return g_setting_hz ? g_setting_hz : loop_rate_setting_default_hz();
}

void loop_rate_setting_defaults(void) { g_setting_hz = 0u; }
