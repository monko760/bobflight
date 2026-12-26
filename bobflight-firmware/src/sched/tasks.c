/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * Cascade + background task bodies.
 */
#include "sched/tasks.h"
#include "sched/scheduler.h"
#include "drivers/gyro.h"
#include "drivers/dshot.h"
#include "drivers/beacon.h"
#include "drivers/rx.h"
#include "drivers/cli.h"
#include "flight/pid.h"
#if defined(BOBFLIGHT_MCU) || defined(BOBFLIGHT_CAPTURE_TASK_TEST)
#include "flight/blackbox_capture.h"
#include "flight/flight_recorder.h"
#include "drivers/blackbox_inputs.h"
#endif
#include "flight/pid_diag.h"
#include "flight/mixer.h"
#include "flight/config.h"
#include "flight/throttle_shaping.h"
#include "flight/motor_output_limit.h"
#include "flight/rates.h"
#include "flight/arming.h"
#include "flight/failsafe.h"
#include "hal/hal.h"
#include "flight/attitude.h"
#include "flight/horizon.h"
#include "flight/mode_range.h"
#include <math.h>
#include <stddef.h>
static uint64_t last_sample;
static bool have_sample_time;
static float sample_dt;
/* PID uses its own invocation clock, never the latest gyro sample interval. */
static uint64_t last_pid_us;
static bool have_pid_time;
/* Rate control needs valid gyro/time; leveled modes also need attitude and
 * fall back to rate control while it is unavailable (N1). */
static bool sample_ok,attitude_ok,arm_low_seen;
static uint32_t arm_revision_seen;
static unsigned bench_motor;
/* Remain busy until a cascade has actually submitted the stop frame. */
static bool bench_output_pending;
static bool switch_enabled,switch_low,switch_running;
static uint32_t switch_session_ms,switch_run_ms,switch_tick_ms;
static const char *switch_status="disabled";
const char *bench_switch_status(void){return switch_status;}
bool bench_motor_active(void){return bench_motor != 0u || bench_output_pending || switch_enabled;}
void bench_switch_stop(void){switch_enabled=false;switch_low=false;switch_running=false;switch_status="explicit-stop";}
static const char *switch_blocker(const float *rc){
    if(arming_state()==ARM_ARMED)return "flight-armed";
    if(!hal_usb_cdc_connected())return "usb-disconnected";
    if(!dshot_is_healthy())return "dshot-unhealthy";
    if(gyro_manual_calibration_active())return "manual-calibration";
    if(!rx_frame_fresh())return "receiver-stale";
    if(!rc)return "receiver-missing";
    if(!isfinite(rc[3])||rc[3]<0.f||rc[3]>0.05f)return "throttle-not-low";
    if(!isfinite(rc[4])||rc[4]<-1.f||rc[4]>1.f)return "aux1-invalid";
    return NULL;
}
bool bench_switch_start(void){
    const float *rc=rx_channels();
    if(bench_motor_active())return false; /* Do not overwrite an active session's state. */
    const char *reason=switch_blocker(rc);
    if(reason){switch_status=reason;return false;}
    if(rc[4]>=0.f){switch_status="aux1-not-low";return false;}
    switch_enabled=true;switch_low=false;switch_running=false;
    switch_status="waiting-for-low";
    switch_session_ms=switch_tick_ms=hal_millis();return true;
}
static float bench_switch_output(void){
    if(!switch_enabled)return 0.f;
    uint32_t now=hal_millis();const float *rc=rx_channels();
    const char *reason=switch_blocker(rc);
    if(!reason&&(uint32_t)(now-switch_session_ms)>=60000u)reason="session-expired";
    if(!reason&&(uint32_t)(now-switch_tick_ms)>20u)reason="mixer-gap-over-20ms";
    switch_tick_ms=now;
    if(reason){bench_switch_stop();switch_status=reason;return 0.f;}
    if(rc[4]<0.f){switch_low=true;switch_running=false;switch_status="waiting-for-high";return 0.f;}
    /* Preserve a witnessed low through a middle position or radio ramp.
     * Once consumed by a high edge it stays consumed until another low. */
    if(rc[4]<=0.5f){switch_running=false;switch_status=switch_low?"waiting-for-high":"waiting-for-low";return 0.f;}
    if(switch_low){switch_low=false;switch_running=true;switch_run_ms=now;switch_status="running-8-percent";}
    if(switch_running && (uint32_t)(now-switch_run_ms)>=3000u){switch_running=false;switch_status="run-limit-return-switch-low";}
    return switch_running?0.08f:0.f;
}
static control_mode_t g_control_mode = CONTROL_MODE_ANGLE;
static control_mode_t g_effective_mode = CONTROL_MODE_ANGLE;
/* N1: leveled control (Angle, Horizon, staged HOLD/LAND) without a trusted
 * attitude flies rate control on the valid gyro instead of disarming. */
static level_fallback_t g_level_fallback = LEVEL_FALLBACK_NONE;
static uint32_t g_level_fallback_count;
level_fallback_t control_level_fallback(void) { return g_level_fallback; }
const char *control_level_fallback_name(void) {
    return g_level_fallback == LEVEL_FALLBACK_ATTITUDE ? "attitude-invalid" :
        g_level_fallback == LEVEL_FALLBACK_GRAVITY ? "failsafe-gravity-unqualified" : "none";
}
uint32_t control_level_fallback_count(void) { return g_level_fallback_count; }
static bool g_control_aux;
static const char *mode_name(control_mode_t mode) {
    return mode == CONTROL_MODE_ACRO ? "acro" : mode == CONTROL_MODE_HORIZON ? "horizon" : "angle";
}
control_mode_t control_mode_get(void) { return g_control_mode; }
const char *control_mode_name(void) { return mode_name(g_control_mode); }
const char *control_source_name(void) { return g_control_aux ? "aux" : "manual"; }
const char *control_effective_name(void) { return mode_name(g_effective_mode); }
static bool control_edit_allowed(void) {
    return arming_state() != ARM_ARMED && !bench_motor_active() &&
        !gyro_manual_calibration_active();
}
bool control_mode_set(control_mode_t mode) {
    if (mode != CONTROL_MODE_ANGLE && mode != CONTROL_MODE_ACRO && mode != CONTROL_MODE_HORIZON) return false;
    if (!control_edit_allowed()) return false;
    /* All three modes are selectable; the mode-aware arming gate and staged
     * failsafe enforce accel/gravity requirements at arm time. */
    g_control_mode = mode;
    return true;
}
bool control_source_set(bool use_aux) {
    if (!control_edit_allowed()) return false;
    /* Manual selection only: AUX mode-range routing is retired. */
    if (use_aux) return false;
    g_control_aux = use_aux;
    return true;
}
static control_mode_t resolve_control_mode(bool *conflict) {
    /* Manual selection only: the mode ranges below ARM are configuration
     * storage, never runtime routing. */
    if(conflict)*conflict=false;
    return g_control_mode;
}
control_mode_t control_mode_requested(void) { return resolve_control_mode(NULL); }
bool arming_rate_only(void) { return control_mode_requested()==CONTROL_MODE_ACRO; }
const char *control_requested_name(void) { return mode_name(control_mode_requested()); }
bool control_mode_conflict(void) { bool conflict;resolve_control_mode(&conflict);return conflict; }
static uint32_t bench_started;
static unsigned bench_seq_step; /* 0 = single test; 1..4 = running sequence */
static float bench_throttle = 0.08f;
bool bench_motor_pulse(unsigned motor, unsigned percent){
    if(motor<1u || motor>4u || percent>BENCH_PULSE_MAX_PERCENT)return false;
    if(percent==0u){bench_motor=0;bench_seq_step=0;bench_switch_stop();return true;}
    if(switch_enabled)return false;
    if(arming_state()==ARM_ARMED || !hal_usb_cdc_connected() || !dshot_is_healthy() || gyro_manual_calibration_active())return false;
    bench_seq_step=0;bench_motor=motor;bench_throttle=(float)percent/100.f;
    bench_started=hal_millis();return true;
}
bool bench_motor_test(unsigned motor){
    if(motor==0u){bench_motor=0;bench_seq_step=0;bench_switch_stop();return true;}
    return bench_motor_pulse(motor,8u);
}

bool bench_motor_seq_start(void){
    if(switch_enabled)return false;
    if(arming_state()==ARM_ARMED || !hal_usb_cdc_connected() || !dshot_is_healthy() || gyro_manual_calibration_active())return false;
    bench_seq_step=1;bench_motor=1;bench_throttle=0.08f;bench_started=hal_millis();return true;
}

static float g_gyro_raw[3];
static float g_gyro_filt[3];
static float g_setpoint[3];
static float g_motors[MIXER_MOTOR_COUNT];
static pid_axis_out_t g_pid;

/* Nominal gyro slot period from the running scheduler (never a fixed
 * 1 kHz or 4 kHz constant). Before scheduler_init only host unit tests call
 * tasks; they get the scheduler's own fallback rate. */
static float nominal_gyro_dt(void)
{
    const scheduler_stats_t *st = scheduler_stats();
    const uint32_t hz = st && st->gyro_hz ? st->gyro_hz : SCHEDULER_DEFAULT_GYRO_HZ;
    return 1.f / (float)hz;
}

/* Nominal PID period: gyro slot period times the PID divider. */
static float nominal_pid_dt(void)
{
    const scheduler_stats_t *st = scheduler_stats();
    const uint32_t denom = st && st->pid_process_denom ? st->pid_process_denom : 1u;
    return nominal_gyro_dt() * (float)denom;
}

/* Weak: tasks-only unit tests without failsafe.c (N6 manual FAILSAFE lock). */
__attribute__((weak)) void failsafe_note_arm_attempt(void);
/* Weak: tasks-only unit tests without the N8 beacon runtime. */
__attribute__((weak)) void beacon_tick(uint32_t now_ms) { (void)now_ms; }

void loop_gyro(void)
{
    gyro_calibration_tick();
    uint64_t now=hal_micros();
    const bool first=!have_sample_time;
    const uint64_t elapsed=first?0u:now-last_sample;
    const bool time_ok=first || (now>last_sample && elapsed<=10000u);
    sample_dt=first?nominal_gyro_dt():(float)elapsed*0.000001f;
    last_sample=now;have_sample_time=true;
    sample_ok=gyro_sample(g_gyro_raw);
    if(!time_ok || !isfinite(sample_dt) || sample_dt<=0.f || sample_dt>0.01f)
        sample_ok=false;
    for(unsigned axis=0;axis<3;axis++)
        if(!isfinite(g_gyro_raw[axis]))sample_ok=false;
    /* Invalidate the last attitude on bad gyro/time without integrating it.
     * attitude_update rejects a null gyro before any estimator work. */
    attitude_ok=attitude_update(sample_ok?g_gyro_raw:NULL,gyro_accel_g(),sample_dt);
    if(!sample_ok){arming_disarm();arm_low_seen=false;}

}

void loop_filter(void)
{
    /* Safety S1: the scheduler calls this on every gyro sample, so the soft
     * gyro LPF + notches see every sample at the gyro period (1 / gyro_hz,
     * follows runtime rate changes). The PID reads the latest output. */
    gyro_filter_set_dt(nominal_gyro_dt());
    /* Rejected gyro/time must not poison persistent DSP state. An unavailable
     * accelerometer/Euler solution is NOT a rejected gyro sample in Acro. */
    if(!sample_ok){for(unsigned axis=0;axis<3;axis++)g_gyro_filt[axis]=0.f;return;}
    gyro_filter(g_gyro_raw, g_gyro_filt);
}

/* N2: the one arm gate. The radio ARM switch edge in loop_pid and the CLI
 * `arm` refusal both read it, so USB can never skip a check the switch needs.
 * Acro is rate-only: no attitude/tilt precondition. Leveled modes keep the
 * full attitude and tilt qualification. Returns the first failing check as a
 * stable token, or NULL when the switch edge may arm. */
static const char *arm_gate_block(void)
{
    if(!gyro_calibrated())return "gyro-not-calibrated";
    if(control_mode_requested()!=CONTROL_MODE_ACRO){
        if(!attitude_ready())return "attitude-not-ready";
        const float *angles=attitude_degrees();
        if(!(fabsf(angles[0])<20.f && fabsf(angles[1])<20.f))return "tilted";
    }
    return arming_block_reason();
}

/* CLI `arm`: loop_pid owns the arm state every PID cycle and disarms whenever
 * the ARM switch is invalid or inactive, and arms only on a fresh witnessed
 * inactive-to-active switch edge. A USB command cannot be that edge, so it
 * never arms: with the switch on it is refused (the old bypass), and with the
 * switch off any arm would be undone on the next PID cycle. It reports the
 * first check that blocks arming, in the order a pilot would fix them, and
 * "arm-switch-required" when only the switch edge is missing. */
const char *arm_cli_refusal(void)
{
    if(arming_state()==ARM_ARMED)return "already-armed";
    if(bench_motor_active())return "motors-active";
    if(gyro_manual_calibration_active())return "calibration-running";
    const char *why=arming_block_reason();
    if(why)return why;
    if(!dshot_is_healthy())return "dshot-unhealthy";
    bool arm_on=false;
    if(!mode_range_arm_input(&arm_on))return "arm-switch-unavailable";
    if(arm_on)return "arm-switch-on";
    why=arm_gate_block();
    if(why)return why;
    return "arm-switch-required";
}

void loop_pid(void)
{
    const uint64_t pid_now=hal_micros();
    /* Independent bench state only; never feeds g_pid, mixer, or arming. */
    pid_diag_update(pid_now, g_gyro_filt);
    const bool pid_first=!have_pid_time;
    const uint64_t pid_elapsed=pid_first?0:pid_now-last_pid_us;
    /* Match pid_set_dt's strict <20ms domain; never reuse stale dt on error. */
    const bool pid_time_ok=pid_first || (pid_now>last_pid_us && pid_elapsed<20000u);
    last_pid_us=pid_now;have_pid_time=true;
    const float *rc = rx_channels();
    float sticks[4] = {0.f, 0.f, 0.f, 0.f};
    if (rc) {
        sticks[0] = rc[0];
        sticks[1] = rc[1];
        sticks[2] = rc[2];
        sticks[3] = rc[3];
    }
    /* Failsafe owns RX-loss disarm timing (staged); cascade keeps flying
     * level commands from failsafe_command_override() while the window runs. */
    const bool fs_flying = failsafe_command_override(sticks);
    bool arm_requested = false;
    const bool arm_input_valid = mode_range_arm_input(&arm_requested);
    const uint32_t arm_revision = mode_range_arm_revision();
    if (arm_revision != arm_revision_seen) {
        arm_low_seen = false;
        arm_revision_seen = arm_revision;
        /* Normal configuration setters refuse edits while armed. */
        if (arming_state() == ARM_ARMED) arming_disarm();
    }
    const control_mode_t requested_mode=control_mode_requested();
    const bool needs_attitude=fs_flying || requested_mode!=CONTROL_MODE_ACRO;
    /* N1: leveled demand without trusted attitude becomes rate control. Staged
     * HOLD/LAND additionally keep the qualified-gravity check: leveling on an
     * unqualified accelerometer would be fake leveling, so they hold zero body
     * rates at the failsafe throttle instead (never a disarm in the air). */
    level_fallback_t fallback=LEVEL_FALLBACK_NONE;
    if(needs_attitude && !attitude_ok) fallback=LEVEL_FALLBACK_ATTITUDE;
    else if(fs_flying && !gyro_flight_ready()) fallback=LEVEL_FALLBACK_GRAVITY;
    /* Gyro/time faults still disarm every mode (#103); Acro needs only these. */
    if(!sample_ok || !dshot_is_healthy() || !pid_time_ok) {arming_disarm();arm_low_seen=false;}
    /* On the ground, leveled arming is still refused without attitude. */
    else if(fallback==LEVEL_FALLBACK_ATTITUDE && arming_state()!=ARM_ARMED) {arming_disarm();arm_low_seen=false;}
    /* Failsafe's own stage timers (DROP / land timer) are what stop motors on a
     * lost link. N6: the FAILSAFE switch also starts LAND on a healthy link, so a
     * fresh, valid ARM-off still disarms at once; stale input (RX loss) leaves
     * arm_input_valid false and RX-loss HOLD/LAND timing unchanged. */
    else if(fs_flying) {if(arm_input_valid && !arm_requested)arming_disarm();arm_low_seen=false;}
    /* HOLD/LAND above owns stale-link output. Otherwise an invalid input must
     * not create the inactive witness needed for a later arm request. */
    else if(!arm_input_valid || gyro_manual_calibration_active() ||
            (arming_state()!=ARM_ARMED && bench_motor_active())) {
        /* F3: an armed craft whose ARM switch input is invalid only because the
         * receiver frame went stale (age > 250 ms) has not seen the pilot turn
         * ARM off. rx_frame_fresh() and the failsafe tick read the clock at
         * different instants, so a PID cycle can see a stale frame while the
         * failsafe stage is still IDLE; disarming here skipped the staged
         * HOLD/LAND window. Keep flying and let failsafe own RX-loss disarm
         * timing. Stale input is never an inactive-switch witness. While
         * disarmed, or when the ARM mode is missing/unconfigured, calibration
         * runs, or bench output is active, invalid input still disarms. */
        const bool stale_link_armed = !arm_input_valid &&
            arming_state()==ARM_ARMED && !rx_frame_fresh() &&
            mode_range_arm_configured() && !gyro_manual_calibration_active();
        if(!stale_link_armed) arming_disarm();
        arm_low_seen=false;
    }
    else if(!arm_requested) {arming_disarm();arm_low_seen=true;}
    else if(arm_low_seen && arming_state()!=ARM_ARMED) {
        arm_low_seen=false; /* Every attempt requires a fresh valid inactive-to-active range edge. */
        /* N6: this fresh ARM edge releases the manual FAILSAFE lock (only if
         * the FAILSAFE switch is inactive); arming_block_reason() then decides. */
        if(failsafe_note_arm_attempt)failsafe_note_arm_attempt();
        if(arm_gate_block()==NULL)(void)arming_try_arm();
    }
    /* Preserve the existing leveling override during staged failsafe; any
     * leveled demand without attitude flies rate (Acro) until it recovers.
     * Failsafe sticks are centered, so its fallback holds zero body rates.
     * Only an armed craft flies the fallback; disarmed, the requested mode is
     * reported unchanged and arming stays refused above. */
    if(arming_state()!=ARM_ARMED) fallback=LEVEL_FALLBACK_NONE;
    if(fallback!=LEVEL_FALLBACK_NONE && g_level_fallback==LEVEL_FALLBACK_NONE) g_level_fallback_count++;
    g_level_fallback = fallback;
    g_effective_mode = fallback!=LEVEL_FALLBACK_NONE ? CONTROL_MODE_ACRO :
        fs_flying ? CONTROL_MODE_ANGLE : requested_mode;
    if (g_effective_mode == CONTROL_MODE_ACRO)
        rates_update(sticks,g_setpoint);
    else if (g_effective_mode == CONTROL_MODE_HORIZON)
        horizon_setpoint(sticks,g_setpoint);
    else
        attitude_setpoint(sticks,g_setpoint);
    /* R2 AirMode: always reset everything on disarm. N5: armed at idle throttle
     * with airmode off, P and D keep running (timing epoch and D history kept,
     * no re-prime when the stick crosses 5 %); only the I-term is held at 0 so
     * it cannot wind up on the ground or bounce on landing. */
    const bf_config_t *cfg = config_get();
    (void)cfg;
    const bool airmode_on = mode_range_airmode_effective(); /* N6: setting or AIRMODE switch */
    const bool idle_i_reset = arming_state()==ARM_ARMED && sticks[3]<0.05f && !airmode_on;
    if(arming_state()!=ARM_ARMED){
        pid_init();g_pid=(pid_axis_out_t){0};have_pid_time=false;
        throttle_shaping_reset(); /* P4: boost state never carries across a disarm */
    } else if(pid_first){
        /* Prime after startup/disarm/low-throttle (non-airmode); no invented first interval. */
        pid_init();g_pid=(pid_axis_out_t){0};
        throttle_shaping_reset(); /* P4 */
    } else {
        pid_set_dt((float)pid_elapsed*0.000001f);
        pid_set_d_dt_floor(nominal_pid_dt());
        pid_set_i_hold(idle_i_reset);
        if(idle_i_reset)pid_reset_i();
        pid_set_throttle(sticks[3]); /* N12 TPA: active normalized throttle (failsafe override included) */
        pid_update(g_gyro_filt,g_setpoint,&g_pid);
    }
}

void loop_mixer_dshot(void)
{
    float throttle = 0.f;
    const float *rc = rx_channels();
    if (rc) {
        throttle = rc[3];
    }

    /* Use the same failsafe throttle override as the PID task.
     * Receiver memory intentionally retains the last real pilot frame. */
    float failsafe_sticks[4] = {0.f, 0.f, 0.f, 0.f};
    const bool fs_throttle = failsafe_command_override(failsafe_sticks);
    if (fs_throttle) {
        throttle = failsafe_sticks[3];
        /* HOLD keeps the pilot's last stick: keep its curve and limit too (no boost),
         * so losing the link never raises motor output. LAND throttle stays as set. */
        if (failsafe_stage() == FAILSAFE_STAGE_HOLD)
            throttle = throttle_shape_limit(throttle);
    }

    /* P4 throttle shaping, limit and boost: live pilot throttle in normal flight only.
     * Never applied to the failsafe throttle override, and bench output below
     * replaces the mixer result, so neither is shaped. Disarmed, the state resets. */
    if (arming_state() == ARM_ARMED && !fs_throttle) {
        throttle = throttle_shaping_apply(throttle, nominal_pid_dt());
    } else if (arming_state() != ARM_ARMED || fs_throttle) {
        throttle_shaping_reset();
    }

    /* Failsafe's own disarm (DROP / land timer) is what stops motors;
     * PROCEDURE(LAND) must reach the mixer with its descent throttle. */
    if (arming_state() != ARM_ARMED) {
        for (int i = 0; i < MIXER_MOTOR_COUNT; i++) {
            g_motors[i] = 0.f;
        }
    } else {
        mixer_update(&g_pid, throttle, g_motors);
        /* P5: armed flight output (normal flight, failsafe HOLD and LAND). Bench tests and
         * switch output only run disarmed and replace the result below; disarmed / DROP are 0. */
        motor_output_limit_apply(g_motors);
    }
    if(bench_motor) {
        if(arming_state()==ARM_ARMED || !hal_usb_cdc_connected() || !dshot_is_healthy() || gyro_manual_calibration_active()) {bench_motor=0;bench_seq_step=0;}
        else {
            const uint32_t bench_dt=(uint32_t)(hal_millis()-bench_started);
            if(bench_dt<1000u) g_motors[bench_motor-1]=bench_throttle;
            else if(bench_seq_step==0u) bench_motor=0;      /* single test done */
            else if(bench_dt<1700u) { /* 0.7s all-off gap between motors */ }
            else if(bench_seq_step<4u) {bench_seq_step++;bench_motor=bench_seq_step;bench_started=hal_millis();}
            else {bench_motor=0;bench_seq_step=0;}
        }
    }
    const bool switch_was_enabled=switch_enabled;
    const float switch_output=bench_switch_output();
    if(switch_was_enabled)for(unsigned i=0;i<MIXER_MOTOR_COUNT;i++)g_motors[i]=switch_output;
    beacon_tick(hal_millis()); /* N8: RX-seen tracking + periodic RX_LOST beacon (queued for this frame) */
    dshot_write(g_motors);
#if defined(BOBFLIGHT_MCU) || defined(BOBFLIGHT_CAPTURE_TASK_TEST)
    if(recorder_active()){
        /* Cheap context every PID loop (events); eRPM/filter flags only for logged samples. */
        bb_capture_ctx_t bb_ctx;bb_inputs_context(&bb_ctx);
        bb_ctx.mixer_throttle=throttle;bb_ctx.mixer_throttle_valid=true;
        bb_capture_observe_ex(last_pid_us,g_gyro_raw,g_gyro_filt,g_setpoint,&g_pid,g_motors,rc,
            arming_state()==ARM_ARMED,(uint8_t)g_effective_mode,(uint8_t)failsafe_stage(),
            sample_ok,rx_frame_fresh(),dshot_is_healthy(),&bb_ctx);
    }
#endif
    bench_output_pending=false;
    for(unsigned i=0;i<MIXER_MOTOR_COUNT;i++)
        if(g_motors[i]>0.f)bench_output_pending=true;
}

void bg_rx_poll(void)
{
    rx_poll();
}

void bg_cli_poll(void)
{
    cli_poll();
}

void bg_failsafe_tick(void)
{
    failsafe_tick(hal_millis());
}
