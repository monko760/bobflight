/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * N11 closed-loop flight simulator: the deterministic 6-DOF plant (sim/) drives
 * the REAL BobFlight scheduler, tasks, RX, failsafe, arming, attitude, rates,
 * horizon, PID and mixer; the mixer output (captured at dshot_write) drives the
 * plant. Hardware, the gyro driver and the CLI are mocked exactly like the
 * other host task-loop tests. Host evidence only; not flight-qualified.
 *
 * Usage: host_n11_flight_sim [--verbose]
 */
#include "sched/scheduler.h"
#include "sched/tasks.h"
#include "drivers/rx.h"
#include "drivers/rx_internal.h"
#include "drivers/dshot.h"
#include "drivers/gyro.h"
#include "flight/arming.h"
#include "flight/failsafe.h"
#include "flight/attitude.h"
#include "flight/config.h"
#include "flight/mode_range.h"
#include "flight/pid.h"
#include "flight/mixer.h"
#include "flight/rates.h"
#include "board/board.h"
#include "hal/hal.h"
#include "sim/sim_plant.h"

#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int g_fail;
static bool g_verbose;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); g_fail++; } } while (0)

/* ---------------- mocked hardware ---------------- */
static uint64_t now_us;
static float gyro_vec[3], accel_vec[3] = {0, 0, 1};
static bool gyro_ok = true, accel_null;
static float motors_cmd[4];
static board_t board;
struct hal_tim_dma { unsigned index; };
static struct hal_tim_dma slots[4];
static unsigned opens;

uint64_t hal_micros(void) { return now_us; }
uint32_t hal_millis(void) { return (uint32_t)(now_us / 1000); }
bool hal_usb_cdc_connected(void) { return true; }
const board_t *board_get(void) { return &board; }
bool board_pins_live(void) { return true; }
bool board_mmio_permitted(void) { return true; }
void hal_gpio_init(hal_pin_t p, hal_gpio_mode_t m) { (void)p; (void)m; }
void hal_gpio_write(hal_pin_t p, bool v) { (void)p; (void)v; }
bool hal_tim_dma_set_bit_rate(uint32_t h) { return h == 300000 || h == 600000; }
bool dshot_bidir_enabled(void) { return false; }
void dshot_telem_arm_listen(unsigned motor) { (void)motor; }
void dshot_telem_arm_listen_all(void) {}
void dshot_telem_poll_all(void) {}
hal_tim_dma_t *hal_tim_dma_open_cfg(const hal_tim_dma_cfg_t *c) { (void)c; if (opens >= 4) return NULL; slots[opens].index = opens; return &slots[opens++]; }
bool hal_tim_dma_start_burst(hal_tim_dma_t *s, const uint16_t *w, size_t n) { (void)s; (void)w; (void)n; return true; }
hal_uart_t *hal_uart_open_cfg(const hal_uart_cfg_t *c) { (void)c; return (hal_uart_t *)&board; }
size_t hal_uart_read(hal_uart_t *u, uint8_t *b, size_t n) { (void)u; (void)b; (void)n; return 0; }
void cli_poll(void) {}
void pid_diag_update(uint64_t t, const float g[3]) { (void)t; (void)g; }
void gyro_calibration_tick(void) {}
bool gyro_manual_calibration_active(void) { return false; }
bool gyro_calibrated(void) { return true; }
bool gyro_flight_ready(void) { return true; }
bool gyro_is_healthy(void) { return true; }
/* P3: deterministic gyro noise (dps), injected only while g_gyro_noise != 0. */
static float g_gyro_noise;
static uint32_t g_noise_rng = 0x2545f491u;
static float noise_step(void)
{
    g_noise_rng = g_noise_rng * 1664525u + 1013904223u;
    return ((float)(g_noise_rng >> 8) / 8388608.f - 1.f) * g_gyro_noise;
}

bool gyro_sample(float g[3]) { memcpy(g, gyro_vec, sizeof(gyro_vec)); if (g_gyro_noise != 0.f) for (int i = 0; i < 3; i++) g[i] += noise_step(); return gyro_ok; }
void gyro_filter(const float in[3], float out[3]) { memcpy(out, in, 3 * sizeof(float)); }
const float *gyro_accel_g(void) { return accel_null ? NULL : accel_vec; }

void __real_dshot_write(const float motor[4]);
void __wrap_dshot_write(const float motor[4])
{
    for (int i = 0; i < 4; i++) motors_cmd[i] = motor[i];
    __real_dshot_write(motor);
}

/* P1 hardening: the production PID trace (pid_trace_*, the same snapshot blackbox
 * records) lets the closed loop observe the N12 feedforward, TPA and I-term relax
 * contributions directly. Enabling it does not change any PID output. */
static pid_trace_t tr;
static bool tr_valid;
static void trace_sample(void) { tr_valid = pid_trace_read(&tr) && tr.valid; }

/* ---------------- simulation ---------------- */
static sim_plant_t plant;
static bool link_up = true;
static bool arm_switch_on;
static float rc_cmd[4]; /* roll, pitch, yaw, throttle */

static void rc_send(void)
{
    float c[16] = {0};
    for (int i = 0; i < 4; i++) c[i] = rc_cmd[i];
    c[4] = arm_switch_on ? 1.f : -1.f;
    if (link_up) rx_stub_set_channels(c, 16, true);
}

static bool finite3(const float *v, int n) { for (int i = 0; i < n; i++) if (!isfinite(v[i])) return false; return true; }

/* One 4 kHz cascade period = two 8 kHz gyro slots (default 8000/2). */
static void sim_tick(void)
{
    for (int slot = 0; slot < 2; slot++) {
        now_us += 125u;
        if ((now_us % 4000u) == 0u) rc_send(); /* 250 Hz RC frames while link up */
        sim_plant_gyro_dps(&plant, gyro_vec);
        sim_plant_accel_g(&plant, accel_vec);
        scheduler_run();
    }
    sim_plant_step(&plant, motors_cmd, SIM_PLANT_DT);
    trace_sample();
    float e[3];
    sim_plant_euler_deg(&plant, e);
    if (!finite3(e, 3) || !finite3(plant.omega, 3) || !finite3(plant.q, 4) || !finite3(motors_cmd, 4) ||
        !finite3(plant.motor, 4) || !finite3(plant.vel, 3)) {
        fprintf(stderr, "FAIL: NaN/Inf in plant or motor state\n");
        g_fail++;
        exit(1);
    }
}

static void run_s(float seconds) { int n = (int)lrintf(seconds * 4000.f); for (int i = 0; i < n; i++) sim_tick(); }

/* Arm switch low for 20 ms: the real loop_pid disarms, motors stop. */
static void disarm_end(void)
{
    link_up = true;
    arm_switch_on = false;
    for (int i = 0; i < 80; i++) sim_tick();
}

static void boot(control_mode_t mode)
{
    if (now_us < 1000000u) now_us = 1000000; /* never go backwards: scheduler slots */
    opens = 0;
    link_up = true;
    gyro_ok = true;
    accel_null = false;
    memset(motors_cmd, 0, sizeof(motors_cmd));
    memset(&board, 0, sizeof(board));
    strcpy(board.board_id, "kakute_f7_hdv");
    board.motor_count = 4;
    board.rx_uart = 4;
    board.rx_pin = HAL_PIN_PACK(0, 1);
    for (unsigned i = 0; i < 4; i++) board.motors[i] = (board_motor_ch_t){HAL_PIN_PACK(1, i), 3, i + 1};
    config_init();
    config_level_defaults(); /* no angle/horizon settings leak between scenarios */
    config_pid_extras_defaults(); /* N12: no PID extras leak between scenarios or runs */
    config_antigravity_dmin_defaults(); /* P3: neutral Anti-Gravity / D-Min unless a scenario sets them */
    config_throttle_shaping_defaults(); /* P4: neutral throttle shaping unless a scenario sets it */
    config_motor_output_limit_defaults(); /* P5: no motor output limit unless a scenario sets it */
    config_failsafe_defaults();
    mode_range_init();
    rx_init();
    failsafe_init();
    arming_init();
    arming_set_gyro_healthy(true);
    attitude_init();
    rates_init();
    pid_init();
    mixer_init();
    dshot_init();
    scheduler_init(8000, 2);
    pid_trace_enable(true);
    sim_plant_params_t p;
    sim_plant_default_params(&p);
    sim_plant_reset(&plant, &p, 0.f); /* on the ground, supported: accel reads 1 g */
    rc_cmd[0] = rc_cmd[1] = rc_cmd[2] = 0.f;
    rc_cmd[3] = 0.f;
    /* Disarmed ARM-low witness, then select mode, then ARM edge. */
    arm_switch_on = false;
    for (int i = 0; i < 40; i++) sim_tick();
    CHECK(arming_state() == ARM_DISARMED);
    CHECK(control_mode_set(mode));
    arm_switch_on = true;
    rc_send();
    for (int i = 0; i < 8; i++) sim_tick();
    CHECK(arming_state() == ARM_ARMED);
}

static float hover_throttle(void)
{
    /* Thrust ~ cmd^2, 4 * 5.5 N max, weight 0.65 * g. */
    return sqrtf(0.65f * 9.80665f / (4.f * 5.5f));
}

/* ---------------- reporting ---------------- */
typedef struct {
    const char *name;
    char metrics[900];
    bool pass;
} result_t;
static result_t results[12];
static int nresults;

static void record(const char *name, bool pass, const char *fmt, ...)
{
    result_t *r = &results[nresults++];
    va_list ap;
    r->name = name;
    r->pass = pass;
    va_start(ap, fmt);
    vsnprintf(r->metrics, sizeof(r->metrics), fmt, ap);
    va_end(ap);
}

/* Climb off the ground at 70 % throttle, then settle at hover throttle. */
static void takeoff_hover(void)
{
    rc_cmd[3] = 0.70f;
    for (int i = 0; i < 4000 * 3 && sim_plant_altitude_m(&plant) < 3.0f; i++) sim_tick();
    rc_cmd[3] = hover_throttle();
}

/* ---------------- scenarios ---------------- */
static void sc_hover(void)
{
    int before = g_fail;
    boot(CONTROL_MODE_ANGLE);
    takeoff_hover();
    float max_ang = 0.f, max_rate = 0.f, mmin = 1.f, mmax = 0.f;
    for (int i = 0; i < 3 * 4000; i++) {
        sim_tick();
        float e[3], g[3];
        sim_plant_euler_deg(&plant, e);
        sim_plant_gyro_dps(&plant, g);
        if (fabsf(e[0]) > max_ang) max_ang = fabsf(e[0]);
        if (fabsf(e[1]) > max_ang) max_ang = fabsf(e[1]);
        for (int a = 0; a < 3; a++) if (fabsf(g[a]) > max_rate) max_rate = fabsf(g[a]);
        for (int m = 0; m < 4; m++) { if (motors_cmd[m] < mmin) mmin = motors_cmd[m]; if (motors_cmd[m] > mmax) mmax = motors_cmd[m]; }
    }
    float spread = 0.f;
    for (int m = 0; m < 4; m++) for (int n = 0; n < 4; n++) if (fabsf(motors_cmd[m] - motors_cmd[n]) > spread) spread = fabsf(motors_cmd[m] - motors_cmd[n]);
    float e[3];
    sim_plant_euler_deg(&plant, e);
    CHECK(arming_state() == ARM_ARMED);
    CHECK(max_ang <= 1.5f);
    CHECK(max_rate <= 2.0f);
    CHECK(mmin >= 0.f && mmax <= 1.f);
    CHECK(spread < 0.02f);
    disarm_end();
    record("hover_stability", g_fail == before, "max|roll,pitch|=%.3f deg, max|rate|=%.3f dps, motors [%.3f, %.3f], spread %.4f, alt %.2f m",
           max_ang, max_rate, mmin, mmax, spread, sim_plant_altitude_m(&plant));
}

static float stick_for_rate(float dps)
{
    /* Inverse of actual rates with defaults: center 200, max 800, expo 0.30, deadband 0.02.
     * Solve by bisection on the real mapping. */
    float lo = 0.f, hi = 1.f;
    for (int i = 0; i < 40; i++) {
        float mid = 0.5f * (lo + hi);
        float rc[4] = {mid, 0, 0, 0}, out[3];
        rates_update(rc, out);
        if (out[0] < dps) lo = mid; else hi = mid;
    }
    return 0.5f * (lo + hi);
}

static void acro_axis(int ax)
{
    int before = g_fail;
    const int o1 = (ax + 1) % 3, o2 = (ax + 2) % 3;
    boot(CONTROL_MODE_ACRO);
    takeoff_hover();
    run_s(1.5f);
    const float stick = stick_for_rate(200.f);
    rc_cmd[ax] = stick;
    float sum = 0.f; int cnt = 0; float cross = 0.f, peak = 0.f;
    for (int i = 0; i < (int)(0.6f * 4000); i++) {
        sim_tick();
        float g[3];
        sim_plant_gyro_dps(&plant, g);
        if (g[ax] > peak) peak = g[ax];
        if (i >= (int)(0.3f * 4000)) { sum += g[ax]; cnt++; }
        if (fabsf(g[o1]) > cross) cross = fabsf(g[o1]);
        if (fabsf(g[o2]) > cross) cross = fabsf(g[o2]);
    }
    const float steady = sum / (float)cnt;
    rc_cmd[ax] = 0.f;
    float settle = -1.f, final_rate = 0.f;
    for (int i = 0; i < (int)(0.8f * 4000); i++) {
        sim_tick();
        float g[3];
        sim_plant_gyro_dps(&plant, g);
        if (settle < 0.f && fabsf(g[ax]) < 8.f) settle = (float)i / 4000.f;
        if (settle >= 0.f && fabsf(g[ax]) >= 8.f) settle = -2.f; /* left the band again */
        if (settle == -2.f && fabsf(g[ax]) < 8.f) settle = (float)i / 4000.f;
        final_rate = g[ax];
        if (fabsf(g[o1]) > cross) cross = fabsf(g[o1]);
        if (fabsf(g[o2]) > cross) cross = fabsf(g[o2]);
    }
    CHECK(fabsf(steady - 200.f) < 15.f);
    CHECK(fabsf(final_rate) < 8.f);
    CHECK(cross < 30.f);
    disarm_end();
    if (ax != 0) return; /* pitch/yaw: checked, roll row reported */
    record("acro_rate_step", g_fail == before, "stick %.3f, steady roll rate %.1f dps (cmd 200), peak %.1f, settle<8dps %.3f s, final %.2f dps, max cross-axis %.2f dps",
           stick, steady, peak, settle, final_rate, cross);
}

static void sc_acro(void)
{
    const int before = g_fail;
    acro_axis(1);
    acro_axis(2);
    acro_axis(0);
    if (g_fail != before) results[nresults - 1].pass = false;
}

/* Pitch: same step / limit / return check on the pitch stick (rc_cmd[1]).
 * Pitch Euler sign follows the plant sensor frame, so magnitudes are compared. */
static float g_angle_t90[2]; /* P1: time to 90 % of the limit, [roll, pitch] */

static void angle_case_pitch(float limit, float max_rate, float *plateau, float *overshoot, float *peak_rate, float *ret, float *cross_roll)
{
    boot(CONTROL_MODE_ANGLE);
    CHECK(config_level_set("angle_limit_deg", limit));
    CHECK(config_level_set("angle_max_rate_dps", max_rate));
    takeoff_hover();
    run_s(1.5f);
    rc_cmd[1] = 1.0f;
    float pk = 0.f, pr = 0.f, cr = 0.f;
    int t90 = -1;
    for (int i = 0; i < (int)(2.0f * 4000); i++) {
        sim_tick();
        float e[3], g[3];
        sim_plant_euler_deg(&plant, e);
        sim_plant_gyro_dps(&plant, g);
        if (fabsf(e[1]) > pk) pk = fabsf(e[1]);
        if (fabsf(g[1]) > pr) pr = fabsf(g[1]);
        if (fabsf(e[0]) > cr) cr = fabsf(e[0]);
        if (t90 < 0 && fabsf(e[1]) >= 0.9f * limit) t90 = i;
    }
    g_angle_t90[1] = t90 < 0 ? 99.f : (float)t90 / 4000.f;
    float e[3];
    sim_plant_euler_deg(&plant, e);
    *plateau = fabsf(e[1]);
    *overshoot = pk - limit;
    *peak_rate = pr;
    *cross_roll = cr;
    rc_cmd[1] = 0.f;
    run_s(2.0f);
    sim_plant_euler_deg(&plant, e);
    *ret = e[1];
    CHECK(arming_state() == ARM_ARMED);
}

static void angle_case(float limit, float max_rate, float *plateau, float *overshoot, float *peak_rate, float *ret)
{
    boot(CONTROL_MODE_ANGLE);
    CHECK(config_level_set("angle_limit_deg", limit));
    CHECK(config_level_set("angle_max_rate_dps", max_rate));
    takeoff_hover();
    run_s(1.5f);
    rc_cmd[0] = 1.0f;
    float pk = 0.f, pr = 0.f;
    int t90 = -1;
    for (int i = 0; i < (int)(2.0f * 4000); i++) {
        sim_tick();
        float e[3], g[3];
        sim_plant_euler_deg(&plant, e);
        sim_plant_gyro_dps(&plant, g);
        if (e[0] > pk) pk = e[0];
        if (fabsf(g[0]) > pr) pr = fabsf(g[0]);
        if (t90 < 0 && e[0] >= 0.9f * limit) t90 = i;
    }
    g_angle_t90[0] = t90 < 0 ? 99.f : (float)t90 / 4000.f;
    float e[3];
    sim_plant_euler_deg(&plant, e);
    *plateau = e[0];
    *overshoot = pk - limit;
    *peak_rate = pr;
    rc_cmd[0] = 0.f;
    run_s(2.0f);
    sim_plant_euler_deg(&plant, e);
    *ret = e[0];
}

static void sc_angle(void)
{
    int before = g_fail;
    float p1, o1, r1, b1, p2, o2, r2, b2;
    angle_case(25.f, 200.f, &p1, &o1, &r1, &b1);
    const float roll_t90_a = g_angle_t90[0], roll_peak_a = r1;
    angle_case(45.f, 120.f, &p2, &o2, &r2, &b2);
    const float roll_t90_b = g_angle_t90[0], roll_peak_b = r2;
    CHECK(fabsf(p1 - 25.f) < 2.5f);
    CHECK(o1 < 3.f);
    CHECK(r1 < 200.f * 1.15f);
    CHECK(fabsf(b1) < 2.f);
    CHECK(fabsf(p2 - 45.f) < 4.f);
    CHECK(o2 < 4.f);
    CHECK(r2 < 120.f * 1.15f);
    CHECK(fabsf(b2) < 2.f);
    /* N12 CI hardening (QA N11 follow-up): pitch step / limit coverage. */
    float q1, v1, s1, c1, x1, q2, v2, s2, c2, x2;
    angle_case_pitch(25.f, 200.f, &q1, &v1, &s1, &c1, &x1);
    const float pitch_t90_a = g_angle_t90[1], pitch_peak_a = s1;
    angle_case_pitch(45.f, 120.f, &q2, &v2, &s2, &c2, &x2);
    const float pitch_t90_b = g_angle_t90[1], pitch_peak_b = s2;
    /* P1 (QA follow-up): the airframe is symmetric in roll and pitch, so the pitch
     * step must rise like the roll step. A weakened pitch Angle strength (e.g.
     * halved) still reaches the limit but rises late with a lower peak rate. */
    CHECK(pitch_t90_a < roll_t90_a * 1.12f && pitch_t90_a > roll_t90_a * 0.88f);
    CHECK(pitch_t90_b < roll_t90_b * 1.12f && pitch_t90_b > roll_t90_b * 0.88f);
    CHECK(fabsf(pitch_peak_a - roll_peak_a) < 0.10f * roll_peak_a);
    CHECK(fabsf(pitch_peak_b - roll_peak_b) < 0.10f * roll_peak_b);
    CHECK(fabsf(q1 - 25.f) < 2.5f);
    CHECK(v1 < 3.f);
    CHECK(s1 < 200.f * 1.15f);
    CHECK(fabsf(c1) < 2.f);
    CHECK(x1 < 2.f);
    CHECK(fabsf(q2 - 45.f) < 4.f);
    CHECK(v2 < 4.f);
    CHECK(s2 < 120.f * 1.15f);
    CHECK(fabsf(c2) < 2.f);
    CHECK(x2 < 2.f);
    disarm_end();
    record("angle_step_and_limit", g_fail == before,
           "limit25: plateau %.2f deg, overshoot %.2f, peak rate %.1f dps, return %.2f | limit45/max120: plateau %.2f, overshoot %.2f, peak rate %.1f, return %.2f | pitch limit25: plateau %.2f, overshoot %.2f, peak rate %.1f, return %.2f, cross roll %.2f | pitch limit45/max120: plateau %.2f, overshoot %.2f, peak rate %.1f, return %.2f, cross roll %.2f",
           p1, o1, r1, b1, p2, o2, r2, b2, q1, v1, s1, c1, x1, q2, v2, s2, c2, x2);
}

static void sc_horizon(void)
{
    int before = g_fail;
    boot(CONTROL_MODE_HORIZON);
    takeoff_hover();
    run_s(1.5f);
    rc_cmd[0] = 0.20f;
    float small_max = 0.f;
    for (int i = 0; i < (int)(1.5f * 4000); i++) {
        sim_tick();
        float e[3];
        sim_plant_euler_deg(&plant, e);
        if (fabsf(e[0]) > small_max) small_max = fabsf(e[0]);
    }
    rc_cmd[0] = 0.f;
    run_s(1.5f);
    /* Full stick: integrate roll rotation. */
    rc_cmd[0] = 1.0f;
    float rot = 0.f;
    for (int i = 0; i < (int)(1.2f * 4000); i++) {
        sim_tick();
        float g[3];
        sim_plant_gyro_dps(&plant, g);
        rot += g[0] * SIM_PLANT_DT;
    }
    rc_cmd[0] = 0.f;
    float relvl = -1.f;
    for (int i = 0; i < (int)(2.5f * 4000); i++) {
        sim_tick();
        if (relvl < 0.f && sim_plant_tilt_deg(&plant) < 5.f && i > 400) relvl = (float)i / 4000.f;
    }
    const float tilt_end = sim_plant_tilt_deg(&plant);
    CHECK(small_max < 15.f && small_max > 1.f);
    CHECK(rot > 180.f);
    CHECK(tilt_end < 5.f);
    disarm_end();
    /* N12 CI hardening (QA N11 follow-up): pitch self-level and pitch flip coverage. */
    boot(CONTROL_MODE_HORIZON);
    takeoff_hover();
    run_s(1.5f);
    rc_cmd[1] = 0.20f;
    float p_small_max = 0.f;
    for (int i = 0; i < (int)(1.5f * 4000); i++) {
        sim_tick();
        float e[3];
        sim_plant_euler_deg(&plant, e);
        if (fabsf(e[1]) > p_small_max) p_small_max = fabsf(e[1]);
    }
    rc_cmd[1] = 0.f;
    run_s(1.5f);
    rc_cmd[1] = 1.0f;
    float p_rot = 0.f;
    for (int i = 0; i < (int)(1.2f * 4000); i++) {
        sim_tick();
        float g[3];
        sim_plant_gyro_dps(&plant, g);
        p_rot += g[1] * SIM_PLANT_DT;
    }
    rc_cmd[1] = 0.f;
    float p_relvl = -1.f;
    for (int i = 0; i < (int)(2.5f * 4000); i++) {
        sim_tick();
        float e[3];
        sim_plant_euler_deg(&plant, e);
        /* Level = roll and pitch near 0 (tilt_deg also counts yaw heading, which a flip may change). */
        if (p_relvl < 0.f && fabsf(e[0]) < 5.f && fabsf(e[1]) < 5.f && i > 400) p_relvl = (float)i / 4000.f;
    }
    float pe[3];
    sim_plant_euler_deg(&plant, pe);
    const float p_tilt_end = fmaxf(fabsf(pe[0]), fabsf(pe[1]));
    CHECK(p_small_max < 15.f && p_small_max > 1.f);
    CHECK(fabsf(p_rot) > 180.f);
    CHECK(p_tilt_end < 5.f);
    CHECK(arming_state() == ARM_ARMED);
    disarm_end();
    record("horizon_transition", g_fail == before, "20%% stick max roll %.2f deg (limit 25), full stick roll rotation %.0f deg, re-level to <5 deg in %.3f s, final tilt %.2f deg | pitch 20%% stick max %.2f deg, full stick pitch rotation %.0f deg, re-level in %.3f s, final tilt %.2f deg",
           small_max, rot, relvl, tilt_end, p_small_max, p_rot, p_relvl, p_tilt_end);
}

static void idle_disturb(bool airmode, float *peak_angle, float *end_angle, float *diff, float *iterm_peak)
{
    boot(CONTROL_MODE_ACRO);
    CHECK(config_set_key("airmode", airmode ? 1.f : 0.f));
    takeoff_hover();
    run_s(1.5f);
    rc_cmd[3] = 0.f;
    run_s(0.5f);
    plant.ext_torque_nm[0] = 0.02f;
    float pk = 0.f, dmax = 0.f, ipk = 0.f;
    pid_trace_enable(true);
    for (int i = 0; i < (int)(0.5f * 4000); i++) {
        sim_tick();
        float e[3];
        sim_plant_euler_deg(&plant, e);
        if (fabsf(e[0]) > pk) pk = fabsf(e[0]);
        float d = fabsf((motors_cmd[2] + motors_cmd[3]) - (motors_cmd[0] + motors_cmd[1]));
        if (d > dmax) dmax = d;
        pid_trace_t t;
        if (pid_trace_read(&t) && fabsf(t.i[0]) > ipk) ipk = fabsf(t.i[0]);
    }
    pid_trace_enable(false);
    plant.ext_torque_nm[0] = 0.f;
    float e[3];
    sim_plant_euler_deg(&plant, e);
    *peak_angle = pk;
    *end_angle = e[0];
    *diff = dmax;
    *iterm_peak = ipk;
}

static void sc_airmode(void)
{
    int before = g_fail;
    float p_on, e_on, d_on, i_on, p_off, e_off, d_off, i_off;
    idle_disturb(true, &p_on, &e_on, &d_on, &i_on);
    idle_disturb(false, &p_off, &e_off, &d_off, &i_off);
    CHECK(d_on > 0.01f);
    CHECK(p_on < p_off);
    CHECK(i_off == 0.f); /* N5: I held at 0 at idle with airmode off */
    CHECK(isfinite(p_off) && p_off < 180.f);
    disarm_end();
    record("low_throttle_airmode", g_fail == before,
           "airmode1: peak roll %.2f deg, end %.2f, max motor diff %.3f, |I|max %.4f | airmode0: peak %.2f, end %.2f, diff %.3f, |I|max %.4f",
           p_on, e_on, d_on, i_on, p_off, e_off, d_off, i_off);
}

static void sc_drop(void)
{
    int before = g_fail;
    boot(CONTROL_MODE_ANGLE);
    CHECK(config_set_failsafe_procedure(FAILSAFE_PROCEDURE_DROP));
    CHECK(config_failsafe_set("failsafe_delay_ms", 300.f));
    takeoff_hover();
    run_s(1.5f);
    CHECK(arming_state() == ARM_ARMED);
    link_up = false;
    const uint32_t t_lost = hal_millis();
    int t_cut = -1;
    float mmax_after = 0.f;
    for (int i = 0; i < (int)(2.0f * 4000); i++) {
        sim_tick();
        const bool zero = motors_cmd[0] == 0.f && motors_cmd[1] == 0.f && motors_cmd[2] == 0.f && motors_cmd[3] == 0.f;
        if (t_cut < 0 && zero && arming_state() != ARM_ARMED) t_cut = (int)(hal_millis() - t_lost);
        if (t_cut >= 0) for (int m = 0; m < 4; m++) if (motors_cmd[m] > mmax_after) mmax_after = motors_cmd[m];
    }
    CHECK(t_cut >= 250 + 300 && t_cut <= 250 + 300 + 5);
    CHECK(mmax_after == 0.f);
    CHECK(arming_state() != ARM_ARMED);
    disarm_end();
    record("failsafe_drop", g_fail == before, "delay 300 ms: motors cut %d ms after link loss (expect ~550), max motor after cut %.3f, alt %.2f m",
           t_cut, mmax_after, sim_plant_altitude_m(&plant));
}

static void sc_land(void)
{
    int before = g_fail;
    boot(CONTROL_MODE_ANGLE);
    CHECK(config_set_failsafe_procedure(FAILSAFE_PROCEDURE_LAND));
    CHECK(config_failsafe_set("failsafe_delay_ms", 200.f));
    CHECK(config_failsafe_set("failsafe_off_delay_ms", 2000.f));
    CHECK(config_failsafe_set("failsafe_throttle", 0.30f));
    takeoff_hover();
    run_s(1.5f);
    rc_cmd[0] = 0.8f; /* tilt to ~20 deg */
    run_s(0.7f);
    rc_cmd[0] = 0.f;
    float e[3];
    sim_plant_euler_deg(&plant, e);
    const float tilt0 = e[0];
    link_up = false;
    const uint32_t t_lost = hal_millis();
    int t_proc = -1, t_cut = -1;
    float roll_at_cut = 0.f, mean_thr = 0.f; int thr_n = 0;
    float mmax_after = 0.f, alt_proc = 0.f, alt_cut = 0.f;
    for (int i = 0; i < (int)(4.0f * 4000); i++) {
        sim_tick();
        if (t_proc < 0 && failsafe_stage() == FAILSAFE_STAGE_PROCEDURE) { t_proc = (int)(hal_millis() - t_lost); alt_proc = sim_plant_altitude_m(&plant); }
        const bool zero = motors_cmd[0] == 0.f && motors_cmd[1] == 0.f && motors_cmd[2] == 0.f && motors_cmd[3] == 0.f;
        if (t_proc >= 0 && t_cut < 0 && !zero) { mean_thr += 0.25f * (motors_cmd[0] + motors_cmd[1] + motors_cmd[2] + motors_cmd[3]); thr_n++; }
        if (t_cut < 0 && t_proc >= 0 && zero && arming_state() != ARM_ARMED) {
            t_cut = (int)(hal_millis() - t_lost);
            sim_plant_euler_deg(&plant, e);
            roll_at_cut = e[0];
            alt_cut = sim_plant_altitude_m(&plant);
        }
        if (t_cut >= 0) for (int m = 0; m < 4; m++) if (motors_cmd[m] > mmax_after) mmax_after = motors_cmd[m];
    }
    if (thr_n) mean_thr /= (float)thr_n;
    CHECK(fabsf(tilt0) > 12.f);
    CHECK(t_proc >= 250 + 200 - 2 && t_proc <= 250 + 200 + 5);
    CHECK(t_cut >= t_proc + 2000 - 3 && t_cut <= t_proc + 2000 + 5);
    CHECK(fabsf(roll_at_cut) < 3.f);
    CHECK(fabsf(mean_thr - 0.30f) < 0.02f);
    CHECK(alt_cut < alt_proc - 0.5f); /* LAND descends */
    CHECK(mmax_after == 0.f);
    disarm_end();
    record("failsafe_land", g_fail == before, "roll before loss %.2f deg, LAND procedure at %d ms, motors cut at %d ms, roll at cut %.2f deg, mean motor during descent %.3f (fs throttle 0.30)",
           tilt0, t_proc, t_cut, roll_at_cut, mean_thr);
}

static void sc_disturb(void)
{
    int before = g_fail;
    /* Same impulse on pitch and yaw: must recover, not diverge. */
    for (int ax = 1; ax < 3; ax++) {
        boot(CONTROL_MODE_ANGLE);
        takeoff_hover();
        run_s(1.5f);
        plant.ext_torque_nm[ax] = 0.40f;
        run_s(0.02f);
        plant.ext_torque_nm[ax] = 0.f;
        run_s(2.0f);
        float a[3], g[3];
        sim_plant_euler_deg(&plant, a);
        sim_plant_gyro_dps(&plant, g);
        CHECK(fabsf(a[0]) < 2.5f && fabsf(a[1]) < 2.5f);
        CHECK(fabsf(g[0]) < 5.f && fabsf(g[1]) < 5.f && fabsf(g[2]) < 5.f);
        disarm_end();
    }
    /* I-term: Acro holds zero rate against a constant torque. */
    boot(CONTROL_MODE_ACRO);
    takeoff_hover();
    run_s(1.5f);
    plant.ext_torque_nm[0] = 0.02f;
    run_s(6.0f);
    {
        float g[3];
        sim_plant_gyro_dps(&plant, g);
        CHECK(fabsf(g[0]) < 1.5f);
    }
    plant.ext_torque_nm[0] = 0.f;
    disarm_end();
    boot(CONTROL_MODE_ANGLE);
    takeoff_hover();
    run_s(1.5f);
    /* Impulse: 0.40 N m for 20 ms. */
    plant.ext_torque_nm[0] = 0.40f;
    run_s(0.02f);
    plant.ext_torque_nm[0] = 0.f;
    float pk = 0.f, settle = -1.f;
    for (int i = 0; i < (int)(2.0f * 4000); i++) {
        sim_tick();
        float e[3];
        sim_plant_euler_deg(&plant, e);
        if (fabsf(e[0]) > pk) pk = fabsf(e[0]);
        if (settle < 0.f && i > 80 && fabsf(e[0]) < 2.5f) settle = (float)i / 4000.f;
    }
    float e[3];
    sim_plant_euler_deg(&plant, e);
    const float rec = fabsf(e[0]);
    CHECK(pk > 1.f);
    CHECK(settle >= 0.f && settle < 1.5f);
    CHECK(rec < 2.5f);
    /* Part B: attitude loss in ANGLE while flying. */
    accel_null = true;
    float max_motor = 0.f, max_rate = 0.f, max_tilt = 0.f;
    bool saw_fallback = false;
    for (int i = 0; i < (int)(1.5f * 4000); i++) {
        sim_tick();
        if (control_level_fallback() != LEVEL_FALLBACK_NONE) saw_fallback = true;
        for (int m = 0; m < 4; m++) if (motors_cmd[m] > max_motor) max_motor = motors_cmd[m];
        float g[3];
        sim_plant_gyro_dps(&plant, g);
        for (int a = 0; a < 3; a++) if (fabsf(g[a]) > max_rate) max_rate = fabsf(g[a]);
        if (sim_plant_tilt_deg(&plant) > max_tilt) max_tilt = sim_plant_tilt_deg(&plant);
    }
    const char *st = attitude_state_name();
    CHECK(attitude_state() == ATTITUDE_ACCEL_INVALID);
    CHECK(saw_fallback);
    CHECK(arming_state() == ARM_ARMED); /* N1: never disarm in the air */
    CHECK(max_motor <= 1.f);
    CHECK(max_rate < 100.f);
    accel_null = false;
    disarm_end();
    record("disturbance_and_attitude_loss", g_fail == before,
           "impulse 0.40Nm/20ms: peak roll %.2f deg, settled <2.5 deg at %.3f s, final %.2f | accel lost: state %s, fallback %s, max motor %.3f, max rate %.1f dps, max tilt %.2f deg",
           pk, settle, rec, st, saw_fallback ? "yes" : "no", max_motor, max_rate, max_tilt);
}


/* N12 PID extras: (a) defaults fly exactly like the pre-N12 PID (bit-identical
 * outputs are proven against the pre-N12 reference in n12_pid_extras_runtime;
 * here the closed loop must stay at the pre-N12 hover numbers), and (b) with
 * non-default feedforward + TPA + I-term relax the closed loop stays stable and
 * bounded through hover, roll/pitch/yaw steps and a disturbance. */
static void extras_flight(bool on, float *max_ang, float *end_ang, float *max_rate, float *mmax, uint32_t *hash)
{
    boot(CONTROL_MODE_ACRO);
    if (on) {
        CHECK(config_pid_extras_set("pid_roll_f", 0.005f));
        CHECK(config_pid_extras_set("pid_pitch_f", 0.005f));
        CHECK(config_pid_extras_set("pid_yaw_f", 0.005f));
        CHECK(config_pid_extras_set("tpa_rate", 30.f));
        CHECK(config_pid_extras_set("tpa_breakpoint", 50.f));
        CHECK(config_pid_extras_set("iterm_relax", 1.f));
        CHECK(config_pid_extras_set("iterm_relax_cutoff_hz", 15.f));
    }
    takeoff_hover();
    run_s(1.5f);
    float ma = 0.f, mr = 0.f, mm = 0.f;
    uint32_t h = 2166136261u;
    const float steps[6][4] = {
        {0.5f, 0.f, 0.f, -1.f}, {-0.5f, 0.f, 0.f, -1.f},
        {0.f, 0.5f, 0.f, -1.f}, {0.f, -0.5f, 0.f, -1.f},
        {0.f, 0.f, 0.5f, -1.f}, {0.f, 0.f, 0.f, -1.f}};
    for (int k = 0; k < 6; k++) {
        rc_cmd[0] = steps[k][0]; rc_cmd[1] = steps[k][1]; rc_cmd[2] = steps[k][2];
        if (k == 5) rc_cmd[3] = 0.9f; /* high throttle: TPA active */
        for (int i = 0; i < (int)(0.5f * 4000); i++) {
            sim_tick();
            float g[3];
            sim_plant_gyro_dps(&plant, g);
            for (int a = 0; a < 3; a++) if (fabsf(g[a]) > mr) mr = fabsf(g[a]);
            for (int m = 0; m < 4; m++) { if (motors_cmd[m] > mm) mm = motors_cmd[m]; if (motors_cmd[m] < 0.f) mm = 2.f; }
            if (k == 5 && i > (int)(0.25f * 4000)) {
                const unsigned char *b = (const unsigned char *)motors_cmd;
                for (size_t j = 0; j < sizeof(motors_cmd); j++) { h ^= b[j]; h *= 16777619u; }
            }
        }
    }
    rc_cmd[3] = hover_throttle();
    plant.ext_torque_nm[0] = 0.30f;
    plant.ext_torque_nm[1] = -0.30f;
    run_s(0.02f);
    plant.ext_torque_nm[0] = 0.f;
    plant.ext_torque_nm[1] = 0.f;
    run_s(2.0f);
    float e[3], g[3];
    sim_plant_euler_deg(&plant, e);
    sim_plant_gyro_dps(&plant, g);
    for (int i = 0; i < 3 * 4000; i++) {
        sim_tick();
        sim_plant_euler_deg(&plant, e);
        if (fabsf(e[0]) > ma) ma = fabsf(e[0]);
        if (fabsf(e[1]) > ma) ma = fabsf(e[1]);
    }
    sim_plant_euler_deg(&plant, e);
    sim_plant_gyro_dps(&plant, g);
    CHECK(arming_state() == ARM_ARMED);
    CHECK(isfinite(mr) && mr < 1500.f);
    CHECK(mm <= 1.f);
    for (int a = 0; a < 3; a++) CHECK(fabsf(g[a]) < 10.f);
    *max_ang = ma;
    *end_ang = sim_plant_tilt_deg(&plant);
    *max_rate = mr;
    *mmax = mm;
    *hash = h;
    disarm_end();
}


/* ---------------- P1: N12 closed-loop fault detection ----------------
 * QA (#129) found the original n12_pid_extras scenario caught only 2 of 19
 * injected feedforward / TPA / I-term relax faults. The checks below fly the
 * real stack and read the production PID trace each 4 kHz tick:
 *   feedforward term = sum - P - I - D (sum is the unclamped PID sum),
 *   TPA scale        = P / error (and D against a PT1 model of -d(gyro)/dt),
 *   relax            = how much I accumulates right after a step.
 * Each check compares against the configured gains, so a wrong gain, sign,
 * filter, throttle source or axis mapping fails the scenario. */
/* onset FF / step (dps) / gain, roll axis, unfaulted firmware: 257.013 / 201.20 / 0.004 */
#define FF_STEP_GAIN 319.36f
static float tr_ff(int a) { return tr.sum[a] - tr.p[a] - tr.i[a] - tr.d[a]; }

typedef struct {
    float onset_ff;    /* FF term on the first tick of the step */
    float peak_ff;     /* largest |FF| during the hold, signed */
    float hold_ff;     /* FF term at the end of the hold */
    float release_ff;  /* FF term on the first tick after release */
    float step_dps;
} ff_obs_t;

static void ff_axis_step(int a, ff_obs_t *o)
{
    memset(o, 0, sizeof(*o));
    rc_cmd[a] = 0.5f;
    bool started = false, released = false;
    float prev_sp = 0.f;
    const int hold = (int)(0.3f * 4000);
    for (int i = 0; i < hold + (int)(0.3f * 4000); i++) {
        if (i == hold) rc_cmd[a] = 0.f;
        sim_tick();
        if (!tr_valid) continue;
        const float sp = tr.setpoint[a], ff = tr_ff(a);
        if (!started && fabsf(sp) > 1.f && fabsf(prev_sp) < 1.f) {
            started = true;
            o->onset_ff = ff;
            o->step_dps = sp;
        }
        if (started && !released && i < hold) {
            if (fabsf(ff) > fabsf(o->peak_ff)) o->peak_ff = ff;
            o->hold_ff = ff;
        }
        if (started && !released && i >= hold && fabsf(sp) < 1.f) {
            released = true;
            o->release_ff = ff;
        }
        prev_sp = sp;
    }
}

/* Feedforward: distinct gains per axis, steps on roll, pitch and yaw. */
static void check_feedforward(float *onset_out)
{
    const float gain[3] = {0.004f, 0.012f, 0.008f};
    boot(CONTROL_MODE_ACRO);
    CHECK(config_pid_extras_set("pid_roll_f", gain[0]));
    CHECK(config_pid_extras_set("pid_pitch_f", gain[1]));
    CHECK(config_pid_extras_set("pid_yaw_f", gain[2]));
    takeoff_hover();
    run_s(1.5f);
    ff_obs_t o[3];
    for (int a = 0; a < 3; a++) ff_axis_step(a, &o[a]);
    /* Reference: the roll onset FF for gain 0.004 is a fixed multiple of the step. */
    for (int a = 0; a < 3; a++) {
        const float expect = o[0].onset_ff * (gain[a] / gain[0]) * (o[a].step_dps / o[0].step_dps);
        /* sign and size follow this axis's own gain (pitch must not use the roll gain) */
        CHECK(o[a].onset_ff * o[a].step_dps > 0.f);
        CHECK(fabsf(o[a].onset_ff - expect) < 0.08f * fabsf(expect));
        /* absolute size: the filtered step response scales with this axis's gain
         * (FF_STEP_GAIN measured on the unfaulted firmware), so a uniformly
         * over/under-scaled feedforward is caught too. */
        CHECK(o[a].step_dps != 0.f &&
              fabsf(o[a].onset_ff / o[a].step_dps - FF_STEP_GAIN * gain[a]) < 0.08f * FF_STEP_GAIN * gain[a]);
        /* filtered: the peak is the onset value and it decays while the stick is held */
        CHECK(fabsf(o[a].peak_ff - o[a].onset_ff) < 0.02f * fabsf(o[a].onset_ff) + 1e-6f);
        CHECK(fabsf(o[a].hold_ff) < 0.02f * fabsf(o[a].onset_ff) + 1e-4f);
        /* release is a step the other way */
        CHECK(o[a].release_ff * o[a].step_dps < 0.f);
        CHECK(fabsf(fabsf(o[a].release_ff) - fabsf(o[a].onset_ff)) < 0.08f * fabsf(o[a].onset_ff));
        onset_out[a] = o[a].onset_ff;
    }
    CHECK(arming_state() == ARM_ARMED);
    disarm_end();
}

/* Feedforward decay shape: filtered FF falls to 10 % well after the step, unfiltered
 * FF is a one-tick impulse. Count ticks from onset until |FF| < 10 % of onset. */
static void check_feedforward_decay(int *decay_out)
{
    boot(CONTROL_MODE_ACRO);
    CHECK(config_pid_extras_set("pid_roll_f", 0.004f));
    takeoff_hover();
    run_s(1.5f);
    rc_cmd[0] = 0.5f;
    float onset = 0.f;
    int decay = -1, since = -1;
    float prev_sp = 0.f;
    for (int i = 0; i < (int)(0.3f * 4000); i++) {
        sim_tick();
        if (!tr_valid) continue;
        const float sp = tr.setpoint[0], ff = tr_ff(0);
        if (since < 0 && fabsf(sp) > 1.f && fabsf(prev_sp) < 1.f) { since = 0; onset = ff; }
        else if (since >= 0) {
            since++;
            if (decay < 0 && fabsf(ff) < 0.1f * fabsf(onset)) decay = since;
        }
        prev_sp = sp;
    }
    rc_cmd[0] = 0.f;
    run_s(0.3f);
    /* PT1 at dterm_lpf_hz 53 Hz: ~28 ticks. Unfiltered: 1 tick. */
    CHECK(decay >= 15 && decay <= 45);
    *decay_out = decay;
    disarm_end();
}

/* First PID tick after arming with the roll stick already deflected: feedforward
 * must be zero (no derivative kick from the zeroed previous setpoint). */
static void check_feedforward_first_tick(float *first_ff)
{
    if (now_us < 1000000u) now_us = 1000000;
    opens = 0;
    link_up = true;
    gyro_ok = true;
    accel_null = false;
    memset(motors_cmd, 0, sizeof(motors_cmd));
    memset(&board, 0, sizeof(board));
    strcpy(board.board_id, "kakute_f7_hdv");
    board.motor_count = 4;
    board.rx_uart = 4;
    board.rx_pin = HAL_PIN_PACK(0, 1);
    for (unsigned i = 0; i < 4; i++) board.motors[i] = (board_motor_ch_t){HAL_PIN_PACK(1, i), 3, i + 1};
    config_init();
    config_level_defaults();
    config_pid_extras_defaults();
    config_failsafe_defaults();
    mode_range_init();
    rx_init();
    failsafe_init();
    arming_init();
    arming_set_gyro_healthy(true);
    attitude_init();
    rates_init();
    pid_init();
    mixer_init();
    dshot_init();
    scheduler_init(8000, 2);
    pid_trace_enable(true);
    sim_plant_params_t p;
    sim_plant_default_params(&p);
    sim_plant_reset(&plant, &p, 0.f);
    CHECK(config_pid_extras_set("pid_roll_f", 0.01f));
    rc_cmd[0] = 0.5f;
    rc_cmd[1] = rc_cmd[2] = rc_cmd[3] = 0.f;
    arm_switch_on = false;
    for (int i = 0; i < 40; i++) sim_tick();
    CHECK(arming_state() == ARM_DISARMED);
    CHECK(control_mode_set(CONTROL_MODE_ACRO));
    arm_switch_on = true;
    rc_send();
    float first = 0.f;
    bool seen = false;
    for (int i = 0; i < 40; i++) {
        sim_tick();
        if (!seen && tr_valid && fabsf(tr.setpoint[0]) > 1.f) { seen = true; first = tr_ff(0); }
    }
    CHECK(arming_state() == ARM_ARMED);
    CHECK(seen);
    CHECK(fabsf(first) < 1e-3f);
    *first_ff = first;
    disarm_end();
}

/* TPA: returns mean P/error and the D ratio against a PT1 model, for roll steps
 * at the given throttle. */
static void tpa_measure(float throttle, float pitch_stick, float *p_ratio, float *d_ratio)
{
    rc_cmd[3] = throttle;
    rc_cmd[0] = 0.f;
    rc_cmd[1] = pitch_stick;
    run_s(0.8f);
    rc_cmd[0] = 0.3f;
    const float dt = 0.00025f;
    const float alpha = dt / (1.f / (2.f * 3.14159265f * 53.f) + dt);
    float df = 0.f, gp = 0.f;
    bool have = false;
    double num = 0.0, den = 0.0, pr = 0.0;
    int cnt = 0;
    for (int i = 0; i < (int)(0.3f * 4000); i++) {
        sim_tick();
        if (!tr_valid) continue;
        const float g = tr.gyro[0];
        float d = have ? -(g - gp) / dt : 0.f;
        gp = g;
        have = true;
        df = df + alpha * (d - df);
        const float model = 0.00005f * df;
        num += (double)tr.d[0] * model;
        den += (double)model * model;
        const float e = tr.setpoint[0] - tr.gyro[0];
        if (fabsf(e) > 5.f) { pr += (double)(tr.p[0] / e); cnt++; }
    }
    rc_cmd[0] = 0.f;
    run_s(0.3f);
    rc_cmd[1] = 0.f;
    *p_ratio = cnt ? (float)(pr / cnt) : 0.f;
    *d_ratio = den > 0.0 ? (float)(num / den) : 0.f;
}

static float tpa_expect(float thr, float rate, float bp)
{
    if (thr <= bp || bp >= 1.f) return 1.f;
    float s = 1.f - rate * ((thr - bp) / (1.f - bp));
    if (s < 1.f - rate) s = 1.f - rate;
    return s;
}

static void check_tpa(float *p_out, float *d_out)
{
    boot(CONTROL_MODE_ACRO);
    CHECK(config_pid_extras_set("tpa_rate", 40.f));
    CHECK(config_pid_extras_set("tpa_breakpoint", 50.f));
    takeoff_hover();
    run_s(1.0f);
    float p_lo, d_lo, p_mid, d_mid, p_hi, d_hi, p_pitch, d_pitch;
    tpa_measure(0.30f, 0.f, &p_lo, &d_lo);
    tpa_measure(0.75f, 0.f, &p_mid, &d_mid);
    tpa_measure(0.95f, 0.f, &p_hi, &d_hi);
    /* Low throttle with the pitch stick deflected: TPA must follow throttle, not pitch. */
    tpa_measure(0.30f, 0.8f, &p_pitch, &d_pitch);
    const float kp = 0.002f;
    CHECK(fabsf(p_lo - kp) < 0.02f * kp);
    CHECK(fabsf(d_lo - 1.f) < 0.03f);
    const float e_mid = tpa_expect(0.75f, 0.40f, 0.50f);
    const float e_hi = tpa_expect(0.95f, 0.40f, 0.50f);
    CHECK(fabsf(p_mid - kp * e_mid) < 0.02f * kp);
    CHECK(fabsf(p_hi - kp * e_hi) < 0.02f * kp);
    CHECK(fabsf(d_mid - e_mid) < 0.03f);
    CHECK(fabsf(d_hi - e_hi) < 0.03f);
    CHECK(fabsf(p_pitch - kp) < 0.02f * kp);
    p_out[0] = p_lo / kp; p_out[1] = p_mid / kp; p_out[2] = p_hi / kp; p_out[3] = p_pitch / kp;
    d_out[0] = d_lo; d_out[1] = d_mid; d_out[2] = d_hi;
    CHECK(arming_state() == ARM_ARMED);
    disarm_end();

    /* Breakpoint matters: with breakpoint 80 %, throttle 0.75 is below it (no cut)
     * and 0.95 is above it. */
    boot(CONTROL_MODE_ACRO);
    CHECK(config_pid_extras_set("tpa_rate", 40.f));
    CHECK(config_pid_extras_set("tpa_breakpoint", 80.f));
    takeoff_hover();
    run_s(1.0f);
    float p_a, d_a, p_b, d_b;
    tpa_measure(0.75f, 0.f, &p_a, &d_a);
    tpa_measure(0.95f, 0.f, &p_b, &d_b);
    CHECK(fabsf(p_a - kp) < 0.02f * kp);
    CHECK(fabsf(p_b - kp * tpa_expect(0.95f, 0.40f, 0.80f)) < 0.02f * kp);
    CHECK(fabsf(d_b - tpa_expect(0.95f, 0.40f, 0.80f)) < 0.03f);
    disarm_end();
}

/* I-term relax: I accumulated 10 and 40 ticks after a roll step, and 40 ticks
 * after a yaw step. */
static void relax_measure(bool on, float cutoff, float *di10, float *di40, float *yaw40)
{
    boot(CONTROL_MODE_ACRO);
    if (on) {
        CHECK(config_pid_extras_set("iterm_relax", 1.f));
        CHECK(config_pid_extras_set("iterm_relax_cutoff_hz", cutoff));
    }
    takeoff_hover();
    run_s(1.0f);
    float prev_sp = 0.f, i_before = 0.f;
    int since = -1;
    *di10 = *di40 = 0.f;
    for (int i = 0; i < (int)(0.3f * 4000); i++) {
        if (i == 4) rc_cmd[0] = 0.5f;
        const float before = tr.i[0];
        sim_tick();
        if (!tr_valid) continue;
        const float sp = tr.setpoint[0];
        if (since < 0 && fabsf(sp) > 1.f && fabsf(prev_sp) < 1.f) { since = 0; i_before = before; }
        else if (since >= 0) {
            since++;
            if (since == 20) *di10 = tr.i[0] - i_before;
            if (since == 160) *di40 = tr.i[0] - i_before;
        }
        prev_sp = sp;
    }
    rc_cmd[0] = 0.f;
    run_s(0.6f);
    prev_sp = 0.f; since = -1; *yaw40 = 0.f;
    for (int i = 0; i < (int)(0.3f * 4000); i++) {
        if (i == 4) rc_cmd[2] = 0.5f;
        const float before = tr.i[2];
        sim_tick();
        if (!tr_valid) continue;
        const float sp = tr.setpoint[2];
        if (since < 0 && fabsf(sp) > 1.f && fabsf(prev_sp) < 1.f) { since = 0; i_before = before; }
        else if (since >= 0) {
            since++;
            if (since == 40) *yaw40 = tr.i[2] - i_before;
        }
        prev_sp = sp;
    }
    rc_cmd[2] = 0.f;
    CHECK(arming_state() == ARM_ARMED);
    disarm_end();
}

static void check_relax(float *ratio_out)
{
    float off10, off40, offyaw, on10, on40, onyaw, c5_10, c5_40, c5_yaw, c50_10, c50_40, c50_yaw;
    relax_measure(false, 15.f, &off10, &off40, &offyaw);
    relax_measure(true, 15.f, &on10, &on40, &onyaw);
    relax_measure(true, 5.f, &c5_10, &c5_40, &c5_yaw);
    relax_measure(true, 50.f, &c50_10, &c50_40, &c50_yaw);
    CHECK(off10 > 0.0003f && off40 > 0.002f);
    /* 20 ticks after the step relax still holds I near zero; by 160 ticks it has
     * accumulated a fraction of the unrelaxed I, in the same direction. */
    const float r10 = off10 != 0.f ? on10 / off10 : 99.f;
    const float r40 = off40 != 0.f ? on40 / off40 : 99.f;
    CHECK(r10 < 0.20f && r10 > -0.05f);
    CHECK(r40 > 0.12f && r40 < 0.45f);
    /* yaw is never relaxed */
    CHECK(fabsf(onyaw - offyaw) < 0.05f * fabsf(offyaw));
    /* cutoff shapes the relax window: 5 Hz relaxes longer, 50 Hz shorter */
    CHECK(c5_40 < 0.30f * on40);
    CHECK(c50_40 > 1.8f * on40 && c50_40 < 0.90f * off40);
    ratio_out[0] = r10;
    ratio_out[1] = off40 != 0.f ? on40 / off40 : 0.f;
    ratio_out[2] = off40 != 0.f ? c5_40 / off40 : 0.f;
    ratio_out[3] = off40 != 0.f ? c50_40 / off40 : 0.f;
}

static void sc_pid_extras(void)
{
    int before = g_fail;
    float a0, e0, r0, m0, a1, e1, r1, m1;
    uint32_t h0, h1;
    extras_flight(false, &a0, &e0, &r0, &m0, &h0);
    extras_flight(true, &a1, &e1, &r1, &m1, &h1);
    /* P1: closed-loop detection of feedforward / TPA / I-term relax faults. */
    float ff[3] = {0}, tp[4] = {0}, td[3] = {0}, rr[4] = {0}, first_ff = 0.f;
    int decay = -1;
    check_feedforward(ff);
    check_feedforward_decay(&decay);
    check_feedforward_first_tick(&first_ff);
    check_tpa(tp, td);
    check_relax(rr);
    record("n12_pid_extras", g_fail == before,
           "defaults: max|rate| %.1f dps, max motor %.3f, final tilt %.2f deg, steady hash %08x | FF 0.005 + TPA 30@50 + relax: max|rate| %.1f dps, max motor %.3f, final tilt %.2f deg | FF onset r/p/y %.1f/%.1f/%.1f, decay %d ticks, first-tick FF %.4f | TPA P scale %.3f/%.3f/%.3f (low/75%%/95%%), pitch-stick low %.3f, D scale %.3f/%.3f/%.3f | relax I ratio @10 %.3f, @40 %.3f, cutoff5 %.3f, cutoff50 %.3f",
           r0, m0, e0, h0, r1, m1, e1, ff[0], ff[1], ff[2], decay, first_ff,
           tp[0], tp[1], tp[2], tp[3], td[0], td[1], td[2], rr[0], rr[1], rr[2], rr[3]);
}


/* ---------------- P3 Anti-Gravity and D-Min ---------------- */

/* Anti-Gravity: hover in angle mode, then a rapid throttle punch. A nose-down
 * disturbance torque proportional to the throttle above hover acts for 0.25 s.
 * Returns the peak pitch dip (deg) and the I-term boost ratio observed. */
static void ag_punch(control_mode_t mode, float gain, float *dip)
{
    boot(mode);
    CHECK(config_antigravity_dmin_set("antigravity_gain", gain));
    CHECK(config_antigravity_dmin_set("antigravity_cutoff_hz", 1.f));
    takeoff_hover();
    run_s(2.0f);
    const float hover = hover_throttle();
    float e0[3];
    sim_plant_euler_deg(&plant, e0);
    rc_cmd[3] = 1.0f;
    float peak = 0.f;
    const int n = (int)(1.2f * 4000);
    for (int i = 0; i < n; i++) {
        const float t = (float)i / 4000.f;
        plant.ext_torque_nm[1] = t < 0.6f ? -0.20f * (rc_cmd[3] - hover) / (1.f - hover) : 0.f;
        if (t >= 0.6f) rc_cmd[3] = hover; /* chop back to hover */
        sim_tick();
        float e[3];
        sim_plant_euler_deg(&plant, e);
        const float dip_now = fabsf(e[1] - e0[1]);
        if (dip_now > peak) peak = dip_now;
    }
    plant.ext_torque_nm[1] = 0.f;
    *dip = peak;
    CHECK(arming_state() == ARM_ARMED);
    disarm_end();
}

/* I output observation. Early: |pitch I| 40 ms after the throttle punch, while the
 * Anti-Gravity boost is active. Late: after the throttle has been back at hover for
 * 1.3 s, a small pitch torque is applied for 0.1 s and |pitch I| is read at its end;
 * with the boost decayed this matches the neutral run. */
static void ag_i_trace(float gain, bool steady, float *i_early, float *i_late)
{
    boot(CONTROL_MODE_ACRO);
    CHECK(config_antigravity_dmin_set("antigravity_gain", gain));
    CHECK(config_antigravity_dmin_set("antigravity_cutoff_hz", 1.f));
    takeoff_hover();
    run_s(2.0f);
    const float hover = hover_throttle();
    if (!steady) rc_cmd[3] = 1.0f;
    float early = 0.f, late = 0.f;
    for (int i = 0; i < (int)(1.7f * 4000); i++) {
        const float t = (float)i / 4000.f;
        if (!steady && t >= 0.3f) rc_cmd[3] = hover;
        plant.ext_torque_nm[1] = (!steady && t < 0.3f) ? -0.10f : (t >= 1.6f) ? -0.03f : 0.f;
        sim_tick();
        if (!tr_valid) continue;
        if (i == (int)(0.04f * 4000)) early = fabsf(tr.i[1]);
        late = fabsf(tr.i[1]);
    }
    plant.ext_torque_nm[1] = 0.f;
    *i_early = early;
    *i_late = late;
    disarm_end();
}

typedef struct { float quiet_d; float step_peak_d; float step_d_ratio; } dmin_obs_t;

/* D-Min: quiet hover with small gyro noise, then a sharp roll setpoint step.
 * d_ratio = |D| / |gyro derivative proxy| is not directly observable, so compare
 * the D output itself between runs that see the same plant (open differences are
 * small over a short window; the quiet window is compared as RMS D). */
static void dmin_run(float dmin, unsigned gain, unsigned advance, dmin_obs_t *o)
{
    boot(CONTROL_MODE_ACRO);
    CHECK(config_antigravity_dmin_set("d_min_roll", dmin));
    CHECK(config_antigravity_dmin_set("d_min_gain", (float)gain));
    CHECK(config_antigravity_dmin_set("d_min_advance", (float)advance));
    takeoff_hover();
    run_s(1.5f);
    g_noise_rng = 0x2545f491u;
    g_gyro_noise = 1.5f;
    double acc = 0.0;
    int cnt = 0;
    for (int i = 0; i < (int)(1.0f * 4000); i++) {
        sim_tick();
        if (tr_valid) { acc += (double)tr.d[0] * tr.d[0]; cnt++; }
    }
    o->quiet_d = cnt ? (float)sqrt(acc / cnt) : 0.f;
    g_gyro_noise = 0.f;
    rc_cmd[0] = 0.6f;
    float peak = 0.f;
    for (int i = 0; i < (int)(0.15f * 4000); i++) {
        sim_tick();
        if (tr_valid && fabsf(tr.d[0]) > peak) peak = fabsf(tr.d[0]);
    }
    o->step_peak_d = peak;
    rc_cmd[0] = 0.f;
    run_s(0.4f);
    disarm_end();
}

static void sc_p3(void)
{
    int before = g_fail;
    float dip_off = 0.f, dip_on = 0.f;
    ag_punch(CONTROL_MODE_ACRO, 1.0f, &dip_off);
    ag_punch(CONTROL_MODE_ACRO, 10.0f, &dip_on);
    CHECK(dip_off > 0.2f);            /* the disturbance actually moves the craft */
    CHECK(dip_on < 0.9f * dip_off);   /* boosted I reduces the attitude dip */

    float e_off = 0.f, l_off = 0.f, e_on = 0.f, l_on = 0.f, p = 0.f;
    ag_i_trace(1.0f, false, &e_off, &l_off);
    ag_i_trace(1.0f, true, &p, &l_off);
    ag_i_trace(10.0f, false, &e_on, &p);
    ag_i_trace(10.0f, true, &p, &l_on);
    CHECK(e_on > 1.2f * e_off);                       /* I output boosted during the punch */
    CHECK(fabsf(l_on - l_off) < 0.15f * l_off + 1e-6f); /* decayed back after the throttle settles */

    dmin_obs_t classic, low, hi_gain, no_gain, adv, no_adv;
    dmin_run(0.f, 37, 20, &classic);
    dmin_run(0.00002f, 37, 20, &low);
    /* Small gains keep the boost below saturation so gain and advance change the peak. */
    dmin_run(0.00002f, 12, 20, &hi_gain);
    dmin_run(0.00002f, 4, 20, &no_gain);
    dmin_run(0.00002f, 4, 200, &adv);
    dmin_run(0.00002f, 4, 0, &no_adv);
    CHECK(classic.quiet_d > 0.f);
    CHECK(low.quiet_d < 0.85f * classic.quiet_d);          /* resting D lower than kd */
    CHECK(low.step_peak_d > 0.8f * classic.step_peak_d);   /* boosted toward kd on the step */
    CHECK(hi_gain.step_peak_d > no_gain.step_peak_d * 1.05f); /* d_min_gain raises the boost */
    CHECK(adv.step_peak_d > no_adv.step_peak_d * 1.02f);   /* d_min_advance raises the boost */
    CHECK(no_gain.step_peak_d < classic.step_peak_d);
    CHECK(no_gain.quiet_d <= low.quiet_d * 1.001f);

    record("p3_antigravity_dmin", g_fail == before,
           "AG dip %.3f -> %.3f deg, I early %.5f -> %.5f, I late %.5f vs %.5f | D quiet rms %.3g -> %.3g, step peak %.3g vs %.3g, gain12 %.3g gain4 %.3g adv200/gain4 %.3g adv0/gain4 %.3g",
           dip_off, dip_on, e_off, e_on, l_off, l_on, classic.quiet_d, low.quiet_d, classic.step_peak_d, low.step_peak_d,
           hi_gain.step_peak_d, no_gain.step_peak_d, adv.step_peak_d, no_adv.step_peak_d);
}

/* ---------------- P4 throttle shaping and limit ---------------- */

static float motor_mean(void) { return 0.25f * (motors_cmd[0] + motors_cmd[1] + motors_cmd[2] + motors_cmd[3]); }

static void p4_set(const char *key, float v) { CHECK(config_throttle_shaping_set(key, v)); }

/* Steady mean motor output at stick throttle t (hover-height start, short window). */
static float p4_steady(float t, unsigned mid, unsigned expo, unsigned type, unsigned limit, unsigned boost, float *peak_out)
{
    boot(CONTROL_MODE_ACRO);
    p4_set("throttle_mid", (float)mid);
    p4_set("throttle_expo", (float)expo);
    p4_set("throttle_limit_type", (float)type);
    p4_set("throttle_limit_percent", (float)limit);
    p4_set("throttle_boost", (float)boost);
    takeoff_hover();
    run_s(1.0f);
    rc_cmd[3] = t;
    run_s(0.6f);
    double acc = 0.0;
    float peak = 0.f;
    for (int i = 0; i < 400; i++) {
        sim_tick();
        const float m = motor_mean();
        acc += m;
        if (m > peak) peak = m;
    }
    if (peak_out) *peak_out = peak;
    CHECK(arming_state() == ARM_ARMED);
    disarm_end();
    return (float)(acc / 400.0);
}

/* Rapid throttle punch from hover to full stick: peak mean motor output in the first
 * 60 ms (boost transient) and after 0.5 s (settled). */
static void p4_punch(unsigned type, unsigned limit, unsigned boost, float *early, float *settled)
{
    boot(CONTROL_MODE_ACRO);
    p4_set("throttle_limit_type", (float)type);
    p4_set("throttle_limit_percent", (float)limit);
    p4_set("throttle_boost", (float)boost);
    takeoff_hover();
    run_s(1.5f);
    rc_cmd[3] = 0.8f;
    float e = 0.f, s = 0.f;
    for (int i = 0; i < (int)(0.6f * 4000); i++) {
        sim_tick();
        const float m = motor_mean();
        if (i < (int)(0.06f * 4000) && m > e) e = m;
        if (i > (int)(0.5f * 4000)) s = m;
    }
    *early = e;
    *settled = s;
    CHECK(arming_state() == ARM_ARMED);
    disarm_end();
}

static void sc_p4(void)
{
    int before = g_fail;
    /* Mid/expo: flatter around throttle_mid, unchanged endpoints and unchanged at expo 0. */
    const float lin_mid = p4_steady(0.50f, 50, 0, 0, 100, 0, NULL);
    const float lin_up = p4_steady(0.56f, 50, 0, 0, 100, 0, NULL);
    const float ex_mid = p4_steady(0.50f, 50, 80, 0, 100, 0, NULL);
    const float ex_up = p4_steady(0.56f, 50, 80, 0, 100, 0, NULL);
    const float lin_full = p4_steady(1.0f, 50, 0, 0, 100, 0, NULL);
    const float ex_full = p4_steady(1.0f, 50, 80, 0, 100, 0, NULL);
    CHECK(lin_up - lin_mid > 0.03f);
    CHECK(ex_up - ex_mid < 0.6f * (lin_up - lin_mid));   /* hover sensitivity reduced */
    CHECK(ex_up > ex_mid);                               /* still monotonic */
    CHECK(fabsf(ex_mid - lin_mid) < 0.01f);              /* mid point maps to itself */
    CHECK(fabsf(ex_full - lin_full) < 0.01f);            /* endpoint 1 -> 1 */

    /* Limit: scale compresses proportionally, clip caps at the ceiling. */
    const float full_off = lin_full;
    const float half_off = p4_steady(0.5f, 50, 0, 0, 100, 0, NULL);
    const float full_scale = p4_steady(1.0f, 50, 0, 1, 60, 0, NULL);
    const float half_scale = p4_steady(0.5f, 50, 0, 1, 60, 0, NULL);
    const float full_clip = p4_steady(1.0f, 50, 0, 2, 60, 0, NULL);
    const float half_clip = p4_steady(0.5f, 50, 0, 2, 60, 0, NULL);
    const float low_clip = p4_steady(0.3f, 50, 0, 2, 60, 0, NULL);
    const float low_off = p4_steady(0.3f, 50, 0, 0, 100, 0, NULL);
    CHECK(full_scale < 0.75f * full_off);                 /* ceiling enforced */
    CHECK(fabsf(full_scale - half_scale - 0.6f * (full_off - half_off)) < 0.03f); /* proportional */
    CHECK(full_clip < 0.75f * full_off);
    CHECK(fabsf(half_clip - half_off) < 0.01f);          /* below the ceiling clip changes nothing */
    CHECK(fabsf(full_clip - full_scale) < 0.02f);         /* full stick reaches the same ceiling */
    CHECK(fabsf(low_clip - low_off) < 0.01f);             /* below the ceiling clip changes nothing */
    CHECK(half_scale < half_off - 0.1f);

    /* Boost: transient punch above the settled output, never above the active ceiling. */
    float e0 = 0.f, s0 = 0.f, e1 = 0.f, s1 = 0.f, e2 = 0.f, s2 = 0.f, e3 = 0.f, s3 = 0.f;
    p4_punch(0, 100, 0, &e0, &s0);
    p4_punch(0, 100, 100, &e1, &s1);
    p4_punch(2, 60, 0, &e2, &s2);
    p4_punch(2, 60, 100, &e3, &s3);
    CHECK(e1 > e0 + 0.02f);                               /* boost adds a transient */
    CHECK(fabsf(s1 - s0) < 0.02f);                        /* decays once the stick settles */
    CHECK(e3 <= s2 + 0.01f && e3 <= e2 + 0.01f);          /* clip ceiling holds during the punch */
    CHECK(fabsf(e2 - s2) < 0.01f);


    /* Failsafe HOLD keeps the pilot's shaped and limited throttle, without boost.
     * LAND keeps failsafe_throttle unshaped. DROP cuts the motors. */
    float hold_before[3] = {0}, hold_during[3] = {0};
    for (unsigned type = 0; type < 3; type++) {
        boot(CONTROL_MODE_ACRO);
        p4_set("throttle_mid", 50.f);
        p4_set("throttle_expo", 0.f);
        p4_set("throttle_limit_type", (float)type);
        p4_set("throttle_limit_percent", 40.f);
        p4_set("throttle_boost", 100.f);
        CHECK(config_set_failsafe_procedure(FAILSAFE_PROCEDURE_DROP));
        CHECK(config_failsafe_set("failsafe_delay_ms", 1000.f));
        takeoff_hover();
        run_s(1.0f);
        rc_cmd[3] = 0.9f;
        run_s(0.8f);
        double acc = 0.0;
        for (int i = 0; i < 200; i++) { sim_tick(); acc += motor_mean(); }
        hold_before[type] = (float)(acc / 200.0);
        link_up = false;
        int saw_hold = 0;
        acc = 0.0; int n = 0;
        for (int i = 0; i < (int)(0.9f * 4000); i++) {
            sim_tick();
            if (failsafe_stage() == FAILSAFE_STAGE_HOLD && (int)(hal_millis()) > 0) {
                saw_hold = 1;
                if (i > (int)(0.35f * 4000)) { acc += motor_mean(); n++; }
            }
        }
        CHECK(saw_hold);
        CHECK(failsafe_stage() == FAILSAFE_STAGE_HOLD);
        hold_during[type] = n ? (float)(acc / n) : -1.f;
        CHECK(fabsf(hold_during[type] - hold_before[type]) < 0.03f);
        if (type != 0) CHECK(hold_during[type] < 0.55f);
        link_up = true;
        disarm_end();
    }
    CHECK(fabsf(hold_before[0] - 0.9f) < 0.05f);

    /* LAND procedure throttle is the configured failsafe_throttle, not shaped. */
    boot(CONTROL_MODE_ACRO);
    p4_set("throttle_limit_type", 1.f);
    p4_set("throttle_limit_percent", 40.f);
    p4_set("throttle_expo", 0.f);
    CHECK(config_set_failsafe_procedure(FAILSAFE_PROCEDURE_LAND));
    CHECK(config_failsafe_set("failsafe_delay_ms", 200.f));
    CHECK(config_failsafe_set("failsafe_off_delay_ms", 2000.f));
    CHECK(config_failsafe_set("failsafe_throttle", 0.30f));
    takeoff_hover();
    run_s(1.0f);
    rc_cmd[3] = 0.9f;
    run_s(0.6f);
    link_up = false;
    float land_mean = 0.f; int land_n = 0;
    for (int i = 0; i < (int)(1.6f * 4000); i++) {
        sim_tick();
        if (failsafe_stage() == FAILSAFE_STAGE_PROCEDURE && arming_state() == ARM_ARMED) {
            land_mean += motor_mean(); land_n++;
        }
    }
    if (land_n) land_mean /= (float)land_n;
    CHECK(land_n > 100);
    CHECK(fabsf(land_mean - 0.30f) < 0.03f);
    link_up = true;
    disarm_end();

    /* DROP after the hold window cuts motors even with a throttle limit. */
    boot(CONTROL_MODE_ACRO);
    p4_set("throttle_limit_type", 2.f);
    p4_set("throttle_limit_percent", 40.f);
    CHECK(config_set_failsafe_procedure(FAILSAFE_PROCEDURE_DROP));
    CHECK(config_failsafe_set("failsafe_delay_ms", 300.f));
    takeoff_hover();
    run_s(1.0f);
    rc_cmd[3] = 0.9f;
    run_s(0.5f);
    link_up = false;
    float drop_max = 1.f;
    int drop_cut = 0;
    for (int i = 0; i < (int)(1.5f * 4000); i++) {
        sim_tick();
        if (arming_state() != ARM_ARMED) {
            drop_cut = 1;
            drop_max = 0.f;
            for (int m = 0; m < 4; m++) if (motors_cmd[m] > drop_max) drop_max = motors_cmd[m];
        }
    }
    CHECK(drop_cut);
    CHECK(drop_max == 0.f);
    link_up = true;
    disarm_end();
    /* Keep the next run on the same millisecond phase as the existing drop window. */
    run_s(0.25f);

    record("p4_throttle_shaping", g_fail == before,
           "expo80 hover step %.4f vs linear %.4f, mid %.4f/%.4f, full %.4f/%.4f | full off %.4f scale60 %.4f clip60 %.4f, half scale %.4f clip %.4f off %.4f | punch early %.4f -> boost %.4f, settled %.4f/%.4f, clip60 punch %.4f boost %.4f | HOLD off/scale/clip %.4f/%.4f/%.4f -> %.4f/%.4f/%.4f, LAND %.4f, DROP max %.4f",
           ex_up - ex_mid, lin_up - lin_mid, ex_mid, lin_mid, ex_full, lin_full, full_off, full_scale, full_clip, half_scale, half_clip, half_off,
           e0, e1, s0, s1, e2, e3,
           hold_before[0], hold_before[1], hold_before[2], hold_during[0], hold_during[1], hold_during[2], land_mean, drop_max);
}

/* ---------------- P5 motor output limit ---------------- */

static float motor_max(void) { float m = motors_cmd[0]; for (int i = 1; i < 4; i++) if (motors_cmd[i] > m) m = motors_cmd[i]; return m; }

/* Full throttle plus full roll/pitch/yaw stick demand (AirMode on), record the peak motor
 * and the peak of the four-motor mean while armed. */
static void p5_demand(unsigned limit, bool airmode, float *peak, float *peak_mean, float base[4])
{
    boot(CONTROL_MODE_ACRO);
    CHECK(config_motor_output_limit_set((float)limit));
    CHECK(config_set_key("airmode", airmode ? 1.f : 0.f));
    takeoff_hover();
    run_s(0.5f);
    rc_cmd[3] = 1.0f;
    rc_cmd[0] = 1.0f; rc_cmd[1] = -1.0f; rc_cmd[2] = 1.0f;
    float p = 0.f, pm = 0.f;
    for (int i = 0; i < (int)(0.5f * 4000); i++) {
        sim_tick();
        if (arming_state() != ARM_ARMED) continue;
        if (motor_max() > p) p = motor_max();
        if (motor_mean() > pm) pm = motor_mean();
        if (base && i == (int)(0.5f * 4000) - 1) for (int m = 0; m < 4; m++) base[m] = motors_cmd[m];
    }
    *peak = p;
    *peak_mean = pm;
    rc_cmd[0] = rc_cmd[1] = rc_cmd[2] = 0.f;
    disarm_end();
}

static void sc_p5(void)
{
    int before = g_fail;
    /* Full demand: unlimited reaches near full output; limit 50 / 25 caps every motor. */
    float p100 = 0.f, m100 = 0.f, p50 = 0.f, m50 = 0.f, p25 = 0.f, m25 = 0.f;
    float p100a = 0.f, m100a = 0.f, p50a = 0.f, m50a = 0.f;
    p5_demand(100, false, &p100, &m100, NULL);
    p5_demand(50, false, &p50, &m50, NULL);
    p5_demand(25, false, &p25, &m25, NULL);
    p5_demand(100, true, &p100a, &m100a, NULL);
    p5_demand(50, true, &p50a, &m50a, NULL);
    CHECK(p100 > 0.9f);                       /* the demand really saturates the motors */
    CHECK(p50 <= 0.5f + 1e-6f);
    CHECK(p25 <= 0.25f + 1e-6f);
    CHECK(p50 > 0.4f && p25 > 0.2f);          /* scaled, not cut to idle */
    CHECK(fabsf(m50 - 0.5f * m100) < 0.02f);  /* proportional scaling */
    CHECK(fabsf(m25 - 0.25f * m100) < 0.02f);
    CHECK(p100a > 0.9f);
    CHECK(p50a <= 0.5f + 1e-6f);

    /* Per PID profile: profile 2 at 40 %, profile 1 stays 100 %. */
    boot(CONTROL_MODE_ACRO);
    CHECK(config_profile_set(2, "motor_output_limit", 40.f));
    CHECK(config_pid_profile_select(2) && config_motor_output_limit() == 40u);
    takeoff_hover();
    rc_cmd[3] = 1.0f;
    float p2 = 0.f;
    for (int i = 0; i < (int)(0.4f * 4000); i++) { sim_tick(); if (motor_max() > p2) p2 = motor_max(); }
    CHECK(p2 <= 0.4f + 1e-6f && p2 > 0.3f);
    disarm_end();

    /* Failsafe HOLD keeps the pilot throttle, limited. */
    float hold_peak[2] = {0.f, 0.f};
    for (unsigned k = 0; k < 2; k++) {
        boot(CONTROL_MODE_ACRO);
        CHECK(config_motor_output_limit_set(k ? 50.f : 100.f));
        CHECK(config_set_failsafe_procedure(FAILSAFE_PROCEDURE_DROP));
        CHECK(config_failsafe_set("failsafe_delay_ms", 1000.f));
        takeoff_hover();
        run_s(1.0f);
        rc_cmd[3] = 0.9f;
        run_s(0.8f);
        link_up = false;
        int saw_hold = 0;
        for (int i = 0; i < (int)(0.9f * 4000); i++) {
            sim_tick();
            if (failsafe_stage() == FAILSAFE_STAGE_HOLD) {
                saw_hold = 1;
                if (i > (int)(0.3f * 4000) && motor_max() > hold_peak[k]) hold_peak[k] = motor_max();
            }
        }
        CHECK(saw_hold);
        CHECK(failsafe_stage() == FAILSAFE_STAGE_HOLD);
        link_up = true;
        disarm_end();
    }
    CHECK(hold_peak[0] > 0.6f);
    CHECK(hold_peak[1] <= 0.5f + 1e-6f);
    CHECK(fabsf(hold_peak[1] - 0.5f * hold_peak[0]) < 0.02f);

    /* Failsafe LAND descent throttle is limited too (still armed). */
    float land_peak[2] = {0.f, 0.f};
    for (unsigned k = 0; k < 2; k++) {
        boot(CONTROL_MODE_ACRO);
        CHECK(config_motor_output_limit_set(k ? 50.f : 100.f));
        CHECK(config_set_failsafe_procedure(FAILSAFE_PROCEDURE_LAND));
        CHECK(config_failsafe_set("failsafe_delay_ms", 200.f));
        CHECK(config_failsafe_set("failsafe_off_delay_ms", 3000.f));
        CHECK(config_failsafe_set("failsafe_throttle", 0.60f));
        takeoff_hover();
        run_s(1.0f);
        rc_cmd[3] = 0.9f;
        run_s(0.6f);
        link_up = false;
        int land_n = 0;
        for (int i = 0; i < (int)(1.6f * 4000); i++) {
            sim_tick();
            if (failsafe_stage() == FAILSAFE_STAGE_PROCEDURE && arming_state() == ARM_ARMED) {
                land_n++;
                if (land_n > 200 && motor_max() > land_peak[k]) land_peak[k] = motor_max();
            }
        }
        CHECK(land_n > 300);
        link_up = true;
        disarm_end();
    }
    CHECK(land_peak[0] > 0.5f);
    CHECK(land_peak[1] <= 0.5f + 1e-6f);
    CHECK(fabsf(land_peak[1] - 0.5f * land_peak[0]) < 0.02f);

    /* DROP cuts motors to 0 even with a limit set. */
    boot(CONTROL_MODE_ACRO);
    CHECK(config_motor_output_limit_set(50.f));
    CHECK(config_set_failsafe_procedure(FAILSAFE_PROCEDURE_DROP));
    CHECK(config_failsafe_set("failsafe_delay_ms", 300.f));
    takeoff_hover();
    run_s(1.0f);
    rc_cmd[3] = 0.9f;
    run_s(0.5f);
    link_up = false;
    float drop_max = 1.f;
    int drop_cut = 0;
    for (int i = 0; i < (int)(1.5f * 4000); i++) {
        sim_tick();
        if (arming_state() != ARM_ARMED) {
            drop_cut = 1;
            drop_max = 0.f;
            for (int m = 0; m < 4; m++) if (motors_cmd[m] > drop_max) drop_max = motors_cmd[m];
        }
    }
    CHECK(drop_cut);
    CHECK(drop_max == 0.f);
    link_up = true;
    disarm_end();
    /* Disarmed output stays 0. */
    for (int m = 0; m < 4; m++) CHECK(motors_cmd[m] == 0.f);
    /* No trailing pad: this scenario ends on the same millisecond phase the next run's drop window expects. */

    record("p5_motor_output_limit", g_fail == before,
           "full demand peak 100/50/25 %.4f/%.4f/%.4f, mean %.4f/%.4f/%.4f | airmode peak %.4f/%.4f | profile2 40%% peak %.4f | HOLD peak %.4f -> %.4f | LAND peak %.4f -> %.4f | DROP max %.4f",
           p100, p50, p25, m100, m50, m25, p100a, p50a, p2, hold_peak[0], hold_peak[1], land_peak[0], land_peak[1], drop_max);
}

typedef void (*scenario_fn)(void);
static const scenario_fn fns[12] = {sc_hover, sc_acro, sc_angle, sc_horizon, sc_airmode, sc_drop, sc_land, sc_disturb, sc_pid_extras, sc_p3, sc_p4, sc_p5};

static uint32_t snapshot_hash(void)
{
    uint32_t h = 2166136261u;
    const unsigned char *b = (const unsigned char *)&plant;
    for (size_t i = 0; i < sizeof(plant); i++) { h ^= b[i]; h *= 16777619u; }
    b = (const unsigned char *)motors_cmd;
    for (size_t i = 0; i < sizeof(motors_cmd); i++) { h ^= b[i]; h *= 16777619u; }
    return h;
}

static uint32_t run_all(void)
{
    nresults = 0;
    for (int i = 0; i < 12; i++) fns[i]();
    return snapshot_hash();
}

int main(int argc, char **argv)
{
    for (int i = 1; i < argc; i++) if (!strcmp(argv[i], "--verbose")) g_verbose = true;
    const uint32_t h1 = run_all();
    result_t first[12];
    int first_fail = g_fail;
    memcpy(first, results, sizeof(first));
    const int n1 = nresults;
    g_fail = 0;
    const uint32_t h2 = run_all();
    const bool deterministic = h1 == h2 && first_fail == g_fail;
    int failed = first_fail + g_fail + (deterministic ? 0 : 1);
    if (g_verbose || failed) {
        printf("N11 closed-loop flight simulator (real BobFlight stack, 6-DOF plant, RK4 @ 4 kHz)\n");
        printf("%-32s %-6s %s\n", "scenario", "result", "metrics");
        for (int i = 0; i < n1; i++)
            printf("%-32s %-6s %s\n", first[i].name, first[i].pass ? "PASS" : "FAIL", first[i].metrics);
        printf("determinism: run1 hash %08x, run2 hash %08x -> %s\n", h1, h2, deterministic ? "identical" : "MISMATCH");
    }
    printf("%s N11 flight sim: %d scenarios, %d failures\n", failed ? "FAIL" : "PASS", n1, failed);
    return failed ? 1 : 0;
}
