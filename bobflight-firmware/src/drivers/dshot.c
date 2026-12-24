/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * DShot TX, selectable 300/600 kbps — public-protocol packet encode +
 * TIM+DMA bit-period burst. Encode is not Betaflight-derived. Burst only
 * if board_t gave a valid timer+pin (never on dummy IR). Motor count
 * capped at DSHOT_MOTOR_COUNT. Default 300 kbps (bench bring-up); the
 * header previously claimed DShot600 while the timers were 300k — the
 * rate is now an explicit, switchable setting.
 *
 * Bit timing (public DShot): bit period ~1.67 µs @ 600 kbit; logical 0/1
 * are ~1/3 and ~2/3 duty within that period. HAL programs ARR from bit_hz;
 * we emit CCR high-time ticks for each of the 16 packet bits (MSB first),
 * plus a trailing low slot as inter-frame idle.
 */
#include "drivers/dshot.h"
#include "drivers/dshot_telem.h"
#include "board/board.h"
#include "hal/hal.h"

#include <string.h>
#include <math.h>
#include "flight/arming.h"
#include "sched/tasks.h"
static bool g_output_ok;
/* F1 motor-output resilience. hal_tim_dma_start_burst() fails for one motor
 * submission when the previous burst is still running (transient: bursts
 * closer than one DShot frame, ~70 us at DShot300, e.g. a 65 us gap after a
 * late slot or a loop-rate fallback), on a DMA error flag, or when the stream
 * cannot be disabled (hardware fault). A failed submission drops that whole
 * frame; the previous frame stays on the wire. One dshot_write() is one frame
 * however many of its motor submissions fail.
 * A failed frame whose failure was only "previous burst still busy"
 * (hal_tim_dma_last_failure_busy()) is transient: it is counted, and
 * g_output_ok=false (plus disarm) is latched only after
 * DSHOT_FAIL_LATCH_FRAMES consecutive busy-dropped frames (2 ms at 8 kHz,
 * 4 ms at 4 kHz, 16 ms at 1 kHz motor updates), i.e. a stuck/hung DMA.
 * Any fully accepted frame resets the count. A failure that is not a busy
 * drop (DMA error flag, stream would not disable, backend without DMA) is a
 * hardware fault and latches immediately, as before. Latched until
 * dshot_init (reboot). */
__attribute__((weak)) bool hal_tim_dma_last_failure_busy(void) { return false; }
__attribute__((weak)) void hal_tim_dma_stop(void) { }
#define DSHOT_FAIL_LATCH_FRAMES 16u
static unsigned g_fail_frames;
static unsigned g_kbps = DSHOT_KBPS_300;

static hal_tim_dma_t *g_tim[DSHOT_MOTOR_COUNT];
static unsigned g_bound;
static uint16_t g_last_pkt[DSHOT_MOTOR_COUNT];
static uint16_t g_burst[DSHOT_MOTOR_COUNT][DSHOT_BURST_LEN];

uint16_t dshot_encode_packet_ex(uint16_t throttle11, bool request_telem)
{
    uint16_t value = (uint16_t)((throttle11 << 1) | (request_telem ? 1u : 0u));
    uint16_t crc = 0;
    uint16_t c = value;
    unsigned i;
    for (i = 0; i < 3u; i++) {
        crc ^= c;
        c = (uint16_t)(c >> 4);
    }
    crc &= 0xFu;
    return (uint16_t)((value << 4) | crc);
}

/* Bidirectional DShot (public BDShot): same 12-bit value, telemetry-request
 * bit 0 (that bit asks for the separate UART telemetry wire), and the CRC
 * nibble is inverted: ~(v ^ v>>4 ^ v>>8) & 0xF. Sent on an inverted line. */
uint16_t dshot_encode_packet_bidir(uint16_t throttle11)
{
    uint16_t pkt = dshot_encode_packet_ex(throttle11, false);
    return (uint16_t)(pkt ^ 0x000Fu);
}

/* N8 DShot beacon: public special command 1..5 with the telemetry-request bit
 * set. Unidirectional DShot: normal CRC. Bidirectional DShot: same value and
 * telemetry bit, inverted CRC nibble. Out-of-range tones encode command 0. */
uint16_t dshot_encode_beacon(unsigned tone, bool bidir)
{
    uint16_t pkt;
    if (tone < 1u || tone > 5u) {
        tone = 0u;
    }
    pkt = dshot_encode_packet_ex((uint16_t)tone, true);
    return bidir ? (uint16_t)(pkt ^ 0x000Fu) : pkt;
}

/* Weak: no beacon runtime linked (small unit tests) means normal frames. */
__attribute__((weak)) unsigned beacon_frame_command(void) { return 0u; }

uint16_t dshot_encode_packet(uint16_t throttle11)
{
    return dshot_encode_packet_ex(throttle11, false);
}

void dshot_expand_frame(uint16_t packet, uint16_t *out, size_t out_n)
{
    unsigned i;
    if (!out || out_n < DSHOT_BURST_LEN) {
        return;
    }
    for (i = 0; i < DSHOT_FRAME_BITS; i++) {
        /* MSB first */
        unsigned bit = (packet >> (15u - i)) & 1u;
        out[i] = (uint16_t)(bit ? DSHOT_BIT1_HIGH : DSHOT_BIT0_HIGH);
    }
    for(i=DSHOT_FRAME_BITS;i<DSHOT_BURST_LEN;i++)out[i]=0; /* idle / reset slot */
    (void)DSHOT_BIT_TICKS;
}

void dshot_init(void)
{
    const board_t *b = board_get();
    unsigned i;
    g_bound = 0;
    g_output_ok=true;
    g_fail_frames=0;
    for (i = 0; i < DSHOT_MOTOR_COUNT; i++) {
        g_tim[i] = NULL;
        g_last_pkt[i] = 0;
        memset(g_burst[i], 0, sizeof(g_burst[i]));
    }
    if (!b || !board_pins_live()) {
        return;
    }
    for (i = 0; i < b->motor_count && i < DSHOT_MOTOR_COUNT; i++) {
        hal_tim_dma_cfg_t cfg;
        if (!hal_pin_valid(b->motors[i].pin) ||
            b->motors[i].timer == 0 || b->motors[i].channel == 0) {
            continue;
        }
        cfg.tim = b->motors[i].timer;
        cfg.channel = b->motors[i].channel;
        cfg.pin = b->motors[i].pin;
        cfg.bit_hz = 1000u * g_kbps;
        g_tim[i] = hal_tim_dma_open_cfg(&cfg);
        if (g_tim[i]) {
            g_bound++;
        }
    }
}

void motor_safe_idle(void)
{
    const board_t *b = board_get();
    unsigned i;
    if (!b) {
        return;
    }
    for (i = 0; i < b->motor_count && i < DSHOT_MOTOR_COUNT; i++) {
        if (hal_pin_valid(b->motors[i].pin) && board_mmio_permitted()) {
            hal_gpio_init(b->motors[i].pin, HAL_GPIO_OUT);
            hal_gpio_write(b->motors[i].pin, false);
        }
    }
}

void dshot_write(const float motor[DSHOT_MOTOR_COUNT])
{
    unsigned i;
    bool bidir;
    if (!motor) {
        return;
    }
    bidir = dshot_bidir_enabled();
    /* N8: one queued beacon frame replaces this disarmed frame on every motor. */
    const unsigned beacon = beacon_frame_command();
    /* B2 pipeline (never blocks): harvest + decode the reply to the PREVIOUS
     * frame, captured by DMA while the gyro slot ran. */
    if (bidir) {
        dshot_telem_poll_all();
    }
    for (i = 0; i < DSHOT_MOTOR_COUNT; i++) {
        float n = motor[i];
        if(!isfinite(n) || !g_output_ok) n=0.f;
        uint16_t th;
        if (n < 0.f) {
            n = 0.f;
        }
        if (n > 1.f) {
            n = 1.f;
        }
        /* DShot throttle 48..2047; 0 = disarmed command. Dummy never bursts. */
        th = (n <= 0.f) ? 0u : (uint16_t)(48u + (unsigned)(n * (2047u - 48u)));
        /* F4: while armed never send the motor-stop command 0; floor at 48. */
        if (th == 0u && arming_state() == ARM_ARMED) {
            th = 48u;
        }
        g_last_pkt[i] = beacon ? dshot_encode_beacon(beacon, bidir)
                               : bidir ? dshot_encode_packet_bidir(th) : dshot_encode_packet_ex(th, false);
        if (g_tim[i]) {
            dshot_expand_frame(g_last_pkt[i], g_burst[i], DSHOT_BURST_LEN);
        }
    }
    /* Register THIS frame's capture buffers before the bursts fire, so the
     * TX DMA TC IRQ opens the window right after the frame. */
    if (bidir) {
        dshot_telem_arm_listen_all();
    }
    bool submitted = false;
    bool failed = false;
    bool hard = false;
    for (i = 0; i < DSHOT_MOTOR_COUNT; i++) {
        if (g_tim[i]) {
            submitted = true;
            if(!hal_tim_dma_start_burst(g_tim[i], g_burst[i], DSHOT_BURST_LEN)) {
                failed = true;
                if (!hal_tim_dma_last_failure_busy()) hard = true;
            }
        }
    }
    if (!submitted || !g_output_ok) {
        return; /* nothing bound, or already latched until reboot */
    }
    if (!failed) {
        g_fail_frames = 0; /* a successful frame ends any transient run */
        return;
    }
    if (g_fail_frames < DSHOT_FAIL_LATCH_FRAMES) {
        g_fail_frames++;
    }
    if (hard || g_fail_frames >= DSHOT_FAIL_LATCH_FRAMES) {
        g_output_ok = false; /* sustained: dshot_is_healthy() false, motors cut */
        if (!hard) {
            /* A busy-dropped frame leaves the previous burst running. Once the
             * run is sustained (hung DMA) nothing else stops it: later zero /
             * disarmed frames are dropped as busy too. Drive the outputs idle
             * (streams off, timers off, CCR=0). Hard faults already stopped. */
            hal_tim_dma_stop();
        }
        arming_disarm();
    }
}

uint16_t dshot_last_packet(unsigned motor)
{
    return motor < DSHOT_MOTOR_COUNT ? g_last_pkt[motor] : 0u;
}

bool dshot_set_speed_kbps(unsigned kbps)
{
    if (kbps != DSHOT_KBPS_300 && kbps != DSHOT_KBPS_600) {
        return false;
    }
    if (arming_state() == ARM_ARMED || bench_motor_active()) {
        return false; /* no re-timing in flight or during a bench pulse/sequence */
    }
    if (!hal_tim_dma_set_bit_rate(1000u * kbps)) {
        return false;
    }
    g_kbps = kbps;
    return true;
}

unsigned dshot_speed_kbps(void)
{
    return g_kbps;
}

unsigned dshot_bound_count(void)
{
    return g_bound;
}

bool dshot_is_healthy(void){return g_bound==4 && g_output_ok;}
