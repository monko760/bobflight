/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 */
#include "drivers/rx.h"
#include "drivers/rx_internal.h"
#include "drivers/crsf.h"
#include "drivers/crsf_telemetry.h"
#include "flight/failsafe.h"
#include "hal/hal.h"
#include "board/board.h"

#include <string.h>
#include <math.h>

static float g_channels[RX_CHANNEL_COUNT];
static bool g_fresh;
static uint32_t g_last_frame;
static uint32_t g_frames;
static const rx_protocol_t *g_proto;
/* LINK_STATISTICS gate (see rx.h). */
static bool g_stats_seen,g_signal_stats_seen;
static crsf_link_stats_t g_stats;
static uint32_t g_stats_ms;
/* Last valid RC frame, accepted or held back by the link gate. */
static bool g_raw_seen;
static uint32_t g_last_raw_frame;
/* Arrival times of the last RX_LINK_RATE_FRAMES valid RC frames (accepted or
 * held back), newest at g_rate_head-1; g_rate_count saturates at the size. */
static uint32_t g_rate_ms[RX_LINK_RATE_FRAMES];
static unsigned g_rate_head, g_rate_count;

static void note_raw_frame(uint32_t now)
{
    g_raw_seen = true; g_last_raw_frame = now;
    g_rate_ms[g_rate_head] = now;
    g_rate_head = (g_rate_head + 1u) % RX_LINK_RATE_FRAMES;
    if (g_rate_count < RX_LINK_RATE_FRAMES) g_rate_count++;
}

/* Slow (~4 Hz) link: the last RX_LINK_RATE_FRAMES valid RC frames span more
 * than RX_LINK_RATE_SPAN_MS. Until that many frames have arrived since rx_init()
 * the rate is unknown and treated as slow (fail closed). Measured from the
 * frames themselves, never from the CRSF rf_mode byte, which is not a rate:
 * TBS uses 0 for 4 fps while ExpressLRS 4.x uses 0 for 25 Hz (900 MHz). */
static bool link_rate_low(void)
{
    if (g_rate_count < RX_LINK_RATE_FRAMES) return true;
    /* Full ring: the oldest entry is at g_rate_head, the newest just before it. */
    const uint32_t oldest = g_rate_ms[g_rate_head];
    const uint32_t newest = g_rate_ms[(g_rate_head + RX_LINK_RATE_FRAMES - 1u) % RX_LINK_RATE_FRAMES];
    return (uint32_t)(newest - oldest) > RX_LINK_RATE_SPAN_MS;
}

static rx_loss_reason_t link_gate(uint32_t now)
{
    if (!g_stats_seen) return RX_LOSS_NONE; /* absent: frames-only, as before */
    if ((uint32_t)(now - g_stats_ms) > RX_LINK_STATS_STALE_MS) return RX_LOSS_STATS_STALE;
    if (g_stats.uplink_lq == 0u) return RX_LOSS_LQ_ZERO;
    /* rf_mode is reported only (receiver/blackbox); it never closes the gate. */
    if (link_rate_low()) return RX_LOSS_LINK_RATE_LOW;
    return RX_LOSS_NONE;
}

void rx_init(void)
{
    memset(g_channels, 0, sizeof(g_channels));
    g_fresh = false;
    g_last_frame=0; g_frames=0;
    g_stats_seen=false;g_signal_stats_seen=false;
    memset(&g_stats, 0, sizeof(g_stats));
    g_stats_ms=0;
    g_raw_seen=false; g_last_raw_frame=0;
    memset(g_rate_ms, 0, sizeof(g_rate_ms)); g_rate_head=0; g_rate_count=0;
    g_proto = &rx_crsf;
    if (g_proto->init) {
        (void)g_proto->init();
    }
}

/* Weak: host unit tests linking rx.c without crsf_telemetry.c. */
__attribute__((weak)) void crsf_telemetry_poll(void) {}

void rx_poll(void)
{
    if (g_proto && g_proto->poll) {
        g_proto->poll();
    }
    crsf_telemetry_poll(); /* N9: at most one telemetry frame per 100 ms */
}

const float *rx_channels(void)
{
    return g_channels;
}

bool rx_frame_fresh(void)
{
    return g_fresh && (uint32_t)(hal_millis()-g_last_frame)<=250u;
}

uint32_t rx_frame_age_ms(void)
{
    return g_fresh ? (uint32_t)(hal_millis()-g_last_frame) : UINT32_MAX;
}

/* Shared with crsf stub for writing channels */
void rx_stub_set_channels(const float *ch, unsigned n, bool fresh)
{
    if (!ch) {
        return;
    }
    /* Partial or invalid controls must never reset the receiver-loss timer. */
    if (fresh) {
        if (n != RX_CHANNEL_COUNT) return;
        for (unsigned i=0;i<n;i++) {
            if (!isfinite(ch[i]) || ch[i] < (i==3 ? 0.f : -1.f) || ch[i]>1.f) return;
        }
    }
    if (fresh) {
        const uint32_t now = hal_millis();
        note_raw_frame(now);
        /* Stats say the link is gone: a valid-looking frame (e.g. a receiver
         * repeating held or preset controls) must not refresh anything. */
        if (link_gate(now) != RX_LOSS_NONE) return;
    }
    if (n > RX_CHANNEL_COUNT) {
        n = RX_CHANNEL_COUNT;
    }
    memcpy(g_channels, ch, n * sizeof(float));
    g_fresh = fresh;
    if (fresh) {
        g_last_frame=hal_millis();g_frames++;
        failsafe_note_rx_frame(hal_millis());
    }
}

bool rx_uart_bound(void)
{
    return crsf_uart_bound();
}

const char *rx_protocol_name(void)
{
    const board_t *b = board_get();
    if (g_proto && g_proto->name) {
        return g_proto->name;
    }
    return (b && b->rx_protocol[0]) ? b->rx_protocol : "none";
}

uint32_t rx_frame_count(void){return g_frames;}

void rx_link_note_stats_full(const crsf_link_stats_t *stats)
{
    if (!stats || stats->uplink_lq > 100u || stats->active_antenna > 1u) return;
    g_stats_seen = true;
    g_signal_stats_seen=true;g_stats = *stats;
    g_stats_ms = hal_millis();
}

void rx_link_note_stats(uint8_t lq,uint8_t rf)
{
 if(lq>100u)return;
 g_stats_seen=true;g_signal_stats_seen=false;
 memset(&g_stats,0,sizeof g_stats);g_stats.uplink_lq=lq;g_stats.rf_mode=rf;g_stats_ms=hal_millis();
}

bool rx_link_stats_present(void) { return g_stats_seen; }

int rx_link_lq(void)
{
    return (g_stats_seen && link_gate(hal_millis()) != RX_LOSS_STATS_STALE) ? (int)g_stats.uplink_lq : -1;
}

rx_loss_reason_t rx_loss_reason(void)
{
    const uint32_t now = hal_millis();
    if (!g_raw_seen || (uint32_t)(now - g_last_raw_frame) > 250u) return RX_LOSS_NO_FRAMES;
    return link_gate(now);
}

const char *rx_loss_reason_name(rx_loss_reason_t reason)
{
    switch (reason) {
    case RX_LOSS_NONE: return "none";
    case RX_LOSS_NO_FRAMES: return "no-frames";
    case RX_LOSS_LQ_ZERO: return "lq-zero";
    case RX_LOSS_STATS_STALE: return "stats-stale";
    case RX_LOSS_LINK_RATE_LOW: return "link-rate-low";
    default: return "no-frames";
    }
}

bool rx_link_stats_snapshot(rx_link_stats_snapshot_t *out)
{
    if (!out) return false;
    uint32_t now = hal_millis();
    out->valid = g_signal_stats_seen;
    if (!g_signal_stats_seen) {
        out->fresh = false;
        out->age_ms = UINT32_MAX;
        out->rssi1_dbm = 0;
        out->rssi2_dbm = 0;
        out->uplink_lq = 0;
        out->uplink_snr = 0;
        out->active_antenna = 0;
        out->rf_mode = 0;
        return false;
    }
    out->age_ms = (uint32_t)(now - g_stats_ms);
    out->fresh = (out->age_ms <= RX_LINK_STATS_STALE_MS);
    out->rssi1_dbm = g_stats.rssi1_dbm;
    out->rssi2_dbm = g_stats.rssi2_dbm;
    out->uplink_lq = g_stats.uplink_lq;
    out->uplink_snr = g_stats.uplink_snr;
    out->active_antenna = g_stats.active_antenna;
    out->rf_mode = g_stats.rf_mode;
    return out->fresh;
}
