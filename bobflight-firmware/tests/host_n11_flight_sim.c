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
bool gyro_sample(float g[3]) { memcpy(g, gyro_vec, sizeof(gyro_vec)); return gyro_ok; }
void gyro_filter(const float in[3], float out[3]) { memcpy(out, in, 3 * sizeof(float)); }
const float *gyro_accel_g(void) { return accel_null ? NULL : accel_vec; }

void __real_dshot_write(const float motor[4]);
void __wrap_dshot_write(const float motor[4])
{
    for (int i = 0; i < 4; i++) motors_cmd[i] = motor[i];
    __real_dshot_write(motor);
}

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
    char metrics[400];
    bool pass;
} result_t;
static result_t results[9];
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
static void angle_case_pitch(float limit, float max_rate, float *plateau, float *overshoot, float *peak_rate, float *ret, float *cross_roll)
{
    boot(CONTROL_MODE_ANGLE);
    CHECK(config_level_set("angle_limit_deg", limit));
    CHECK(config_level_set("angle_max_rate_dps", max_rate));
    takeoff_hover();
    run_s(1.5f);
    rc_cmd[1] = 1.0f;
    float pk = 0.f, pr = 0.f, cr = 0.f;
    for (int i = 0; i < (int)(2.0f * 4000); i++) {
        sim_tick();
        float e[3], g[3];
        sim_plant_euler_deg(&plant, e);
        sim_plant_gyro_dps(&plant, g);
        if (fabsf(e[1]) > pk) pk = fabsf(e[1]);
        if (fabsf(g[1]) > pr) pr = fabsf(g[1]);
        if (fabsf(e[0]) > cr) cr = fabsf(e[0]);
    }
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
    for (int i = 0; i < (int)(2.0f * 4000); i++) {
        sim_tick();
        float e[3], g[3];
        sim_plant_euler_deg(&plant, e);
        sim_plant_gyro_dps(&plant, g);
        if (e[0] > pk) pk = e[0];
        if (fabsf(g[0]) > pr) pr = fabsf(g[0]);
    }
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
    angle_case(45.f, 120.f, &p2, &o2, &r2, &b2);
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
    angle_case_pitch(45.f, 120.f, &q2, &v2, &s2, &c2, &x2);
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

static void sc_pid_extras(void)
{
    int before = g_fail;
    float a0, e0, r0, m0, a1, e1, r1, m1;
    uint32_t h0, h1;
    extras_flight(false, &a0, &e0, &r0, &m0, &h0);
    extras_flight(true, &a1, &e1, &r1, &m1, &h1);
    record("n12_pid_extras", g_fail == before,
           "defaults: max|rate| %.1f dps, max motor %.3f, final tilt %.2f deg, steady hash %08x | FF 0.005 + TPA 30@50 + relax: max|rate| %.1f dps, max motor %.3f, final tilt %.2f deg",
           r0, m0, e0, h0, r1, m1, e1);
}

typedef void (*scenario_fn)(void);
static const scenario_fn fns[9] = {sc_hover, sc_acro, sc_angle, sc_horizon, sc_airmode, sc_drop, sc_land, sc_disturb, sc_pid_extras};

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
    for (int i = 0; i < 9; i++) fns[i]();
    return snapshot_hash();
}

int main(int argc, char **argv)
{
    for (int i = 1; i < argc; i++) if (!strcmp(argv[i], "--verbose")) g_verbose = true;
    const uint32_t h1 = run_all();
    result_t first[9];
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
