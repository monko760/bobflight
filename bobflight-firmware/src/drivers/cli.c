/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 */
#include "drivers/cli.h"
#include "drivers/gyro.h"
#include "drivers/dshot.h"
#include "drivers/rx.h"
#include "drivers/crsf.h"
#include "drivers/persist.h"
#include "drivers/power.h"
#include "flight/arming.h"
#include "flight/failsafe.h"
#include "flight/config.h"
#include "board/board.h"
#include "board/pins_generated.h"
#include "sched/scheduler.h"
#include "sched/loop_rate.h"
#include "sched/loop_rate_setting.h"
#include "hal/hal.h"
#include "flight/attitude.h"
#include "sched/tasks.h"
#include "drivers/bench_parse.h"
#include "bobflight/version.h"
#include "flight/mode_range.h"

#include <stdio.h>
#include <string.h>
#include <stdint.h>
#include <stdlib.h>

static char g_line[128];
static unsigned g_len;
static bool g_discard_line;

static void cli_write_str(const char *s)
{
    if (!s) {
        return;
    }
    hal_usb_cdc_write((const uint8_t *)s, strlen(s));
}

#include "drivers/sensor_cli.h"
#include "drivers/timing_cli.h"
#include "drivers/timing_profile_cli.h"
#include "drivers/loop_status_cli.h"
#include "drivers/ports_modes_cli.h"
#include "drivers/storage_cli.h"
#include "drivers/bootloader_cli.h"
#include "drivers/pid_diag_cli.h"
#include "drivers/sd_cli.h"
#include "drivers/blackbox_cli.h"
#include "drivers/nor_probe_cli.h"
#include "drivers/barometer_cli.h"
#include "drivers/filters_cli.h"
#include "drivers/rpm_filter_cli.h"
#include "drivers/motor_direction_cli.h"
#include "drivers/failsafe_cli.h"
#include "drivers/beacon_cli.h"
#include "drivers/level_cli.h"
#include "drivers/telemetry_cli.h"
#include "drivers/pid_extras_cli.h"
#include "drivers/antigravity_dmin_cli.h"
#include "drivers/throttle_shaping_cli.h"
#include "drivers/motor_output_limit_cli.h"
#include "drivers/profiles_cli.h"
#include "drivers/crsf_telemetry.h"
#include "drivers/defaults_cli.h"

static void cmd_control_mode(void)
{
    cli_write_str("control_mode_version: 1\r\ncontrol_mode: ");
    cli_write_str(control_mode_name());
    cli_write_str("\r\ncontrol_mode_storage: explicit-save\r\n"
                  "control_mode_experimental: yes\r\ncontrol_mode_end: 1\r\n");
}

static void cmd_help(void)
{
    cli_write_str(
        "BobFlight CLI\r\n"
        "  blackbox start | blackbox stop | blackbox status - onboard FAT32 recording\r\n"
        "  sd read <sector> - guarded read-only USB extraction after sd probe\r\n"
        "  sd probe | sd status | sd cancel - read-only SD capacity/filesystem diagnostic\r\n"
        "  help     - this text\r\n"
        "  control_mode [angle|acro|horizon] - manual control mode selection (explicit save available)\r\n"
        "  control_source manual - manual-only mode routing (aux retired)\r\n"
        "  version  - firmware version\r\n"
        "  status   - MCU, loops, arm, gyro, board\r\n"
        "  ports    - UART/USB pin mapping & roles\r\n"
        "  modes    - ARM & ANGLE mode ranges & active status\r\n"
        "  mode_range <ARM|ANGLE|ACRO|HORIZON|BEEPER|PREARM|AIRMODE|FAILSAFE> <0|1> <1..12> <min> <max> - configure mode range\r\n"
        "  power - battery readings and configuration\r\n"
        "  power_config <divider> <mV/A or 0> <offset_mV> <cells or 0> <warn_V> <critical_V> <mAh> - until reboot\r\n"
        "  get      - get <key> (incl. erpm_m1..m4, dshot_telem_m1..m4, dshot_bidir)\r\n"
        "  set      - set <key> <value> (dshot_bidir on|off is RAM-only)\r\n"
        "  get|set pid_profile / rate_profile <1|2|3> - active PID / rate profile (disarmed; PID and rate keys act on it)\r\n"
        "  storage  - backend, dirty state and verified-save status\r\n"
        "  save     - verify/write supported settings to controller flash\r\n"
        "  diff all / dump all - export changed / all supported settings\r\n"
        "  defaults pid|rates|filters - reset one tab group (no auto-save; keeps calibration)\r\n"
        "  sensors / calibration - live samples / calibration diagnostics\r\n"
        "  calibrate_gyro - stationary bias calibration (RAM until reboot)\r\n"
        "  calibrate_accel <level|start|+x|-x|+y|-y|+z|-z|apply|cancel> - level offset or advanced six-face calibration\r\n"
        "  calibration_cancel - cancel, retaining applied coefficients\r\n"
        "  receiver_uart <1|2|3|4|6|7> - apply port; explicit save for persistence\r\n"
        "  receiver - CRSF diagnostics and 16 mapped controls\r\n"
        "  receiver_map <AETR|TAER> - apply input order; explicit save\r\n"
        "  motor_test <0..4> - 0 stop; one-second 8% props-off pulse\r\n"
        "  motor_pulse <1..4> <0..100> - one-second adjustable props-off pulse\r\n"
        "  motor_seq - spin motors in order RR FR RL FL (1s each)\r\n"
        "  dshot [300|600] - show or switch DShot bit rate\r\n"
        "  arm      - arm check only: prints the first blocking check (arming needs the radio ARM switch)\r\n"
        "  disarm   - disarm\r\n"
        "  pid_diag [status|start|start rx|stop] - 60s zero-output rate/PID diagnostic\r\n"
        "  timing   - read clock and scheduler task health (not sensor sample rate)\r\n"
        "  timing_profile [start|stop] - optional 3s disarmed stage capture\r\n"
        "  loop_rate - loop-rate policy: setting, pending reboot, active gyro/denom and fallback reason\r\n"
        "  filters  - gyro notch runtime state (active, reason) at the actual filter rate\r\n"
        "  rpm_filter - RPM notch state: reason, harmonics active, per-motor Hz from bidir eRPM\r\n"
        "  mixer - motor_direction the mixer applies and its yaw sign per motor\r\n"
        "  bl / BL  - ST ROM bootloader; bl discard explicitly loses unsaved RAM changes\r\n"
        "  reboot   - soft reset (host: exit loop flag)\r\n");
}

static void cmd_version(void)
{
    char buf[96];
    /* Existing line: byte-identical to main, including the pre-existing 96-byte
     * truncation on long version strings (tests/host_board_id_cli.py). */
    int n = snprintf(buf, sizeof(buf), "%s %s\r\n", BOBFLIGHT_PRODUCT_NAME, BOBFLIGHT_VERSION_STRING);
    cli_write_str(buf);
    /* Additive board identity, generated from boards/<board_id>.yaml. A truncated
     * line above lost its CRLF, so terminate it first to keep these keys on their own lines. */
    if (n < 0 || (size_t)n >= sizeof(buf)) cli_write_str("\r\n");
    cli_write_str("board_id: " BOARD_GENERATED_IDENT_ID "\r\n"
                  "board_target: " BOARD_GENERATED_IDENT_TARGET "\r\n"
                  "board_mcu: " BOARD_GENERATED_IDENT_MCU "\r\n");
}

static void cmd_status(void)
{
    const board_t *b = board_get();
    const scheduler_stats_t *st = scheduler_stats();
    char buf[1200], loop_lines[128], gyro_lines[96];
    if (loop_status_lines(loop_lines, sizeof loop_lines, hal_micros()) < 0) loop_lines[0] = '\0';
    /* gyro_ok, gyro_health, gyro_sat_count: gyro_ok is "no" whenever health is not ok. */
    if (gyro_status_lines(gyro_lines, sizeof gyro_lines) < 0) snprintf(gyro_lines, sizeof gyro_lines, "gyro_ok: no\r\n");
    const float *rates=gyro_latest_dps(),*acc=gyro_accel_g(),*angles=attitude_degrees(),*rc=rx_channels();
    const char *flight="bench-only";
#if defined(BOBFLIGHT_FLIGHT_ENABLE) && BOBFLIGHT_FLIGHT_ENABLE
    flight="closed-loop-development";
#endif
    const char *irlab = "none";
    if (b && b->ir_verified) {
        irlab = "verified";
    } else if (b && b->ir_bf_derived) {
        irlab = "bf-derived";
    } else if (b && b->is_dummy) {
        irlab = "dummy";
    }
    snprintf(buf, sizeof(buf),
             "board: %s\r\n"
             "ir: %s\r\n"
             "mcu: %s hse_mhz=%lu\r\n"
             "usb_clk: %s\r\n"
             "%s"
             "gyro_bind: %s\r\n"
             /* Additive W4-001 field: MPU6000 | BMI270 | ICM42688 | unknown. */
             "gyro_type: %s\r\n"
             "dshot_bound: %u/4\r\n"
             "rx: %s %s\r\n"
             "mmio: %s\r\n"
             "arm: %s\r\n"
             /* N2 capability: CLI `arm` is check-only on this firmware (never
              * arms). Configurators send `arm` only when they see this line. */
             "arm_cli: check\r\n"
             "failsafe: %s\r\n"
             /* F2: no while the saved settings failed to load (arming blocked: settings-not-loaded). */
             "settings_ok: %s\r\n"
             "loop: gyro=%lu Hz denom=%lu cascade=%lu bg=%lu\r\n"
             "%s"
             "flight_mode: %s\r\n"
             "gyro_calibrated: %s\r\n"
             "gyro_dps: %.2f %.2f %.2f\r\n"
             "accel_g: %.3f %.3f %.3f\r\n"
             "attitude_deg: %.2f %.2f\r\n"
             "rx_uart: %u\r\n"
             "rx_fresh: %s\r\n"
             "rx_frames: %lu\r\n"
             "channels: %.3f %.3f %.3f %.3f %.3f %.3f %.3f %.3f\r\n"
             "motor_output: %s\r\n",
             b ? b->board_id : "?",
             irlab,
             b ? b->mcu_family : "?",
             (unsigned long)(b ? b->hse_mhz : 0),
             hal_clock_usb_src(),
             gyro_lines,
             gyro_bind_state(),
             gyro_type_name(),
             dshot_bound_count(),
             rx_protocol_name(),
             rx_uart_bound() ? "bound" : "unbound",
             board_mmio_permitted() ? (b && b->ir_bf_derived && !b->ir_verified ? "allowed (bf-derived)" : "allowed") : "denied",
             arming_state() == ARM_ARMED ? "armed" : "disarmed",
             failsafe_active() ? "ACTIVE" : "ok",
             persist_load_failed() ? "no" : "yes",
             (unsigned long)(st ? st->gyro_hz : 0),
             (unsigned long)(st ? st->pid_process_denom : 0),
             (unsigned long)(st ? st->cascade_runs : 0),
             (unsigned long)(st ? st->bg_runs : 0),loop_lines,flight,gyro_calibrated()?"yes":"no",
             (double)rates[0],(double)rates[1],(double)rates[2],(double)acc[0],(double)acc[1],(double)acc[2],
             (double)angles[0],(double)angles[1],b?b->rx_uart:0,rx_frame_fresh()?"yes":"no",(unsigned long)rx_frame_count(),
             (double)rc[0],(double)rc[1],(double)rc[2],(double)rc[3],(double)rc[4],(double)rc[5],(double)rc[6],(double)rc[7],
             dshot_is_healthy()?"DShot300 ready":"unavailable");
    cli_write_str(buf);
}

static void cmd_receiver(void)
{
    const board_t *b=board_get();
    const float *ch=rx_channels();
    uint32_t age=rx_frame_age_ms();
    char buf[896], lq[16];
    const int link_lq=rx_link_lq();
    if(link_lq>=0)snprintf(lq,sizeof lq,"%d",link_lq); else snprintf(lq,sizeof lq,"unavailable");
    const char *link=!rx_uart_bound()?"unbound":age==UINT32_MAX?"waiting":rx_frame_fresh()?"live":"lost";
    snprintf(buf,sizeof(buf),
        "receiver_api: 1\r\nprotocol: CRSF\r\nuart: %u\r\nmap: %s\r\nlink: %s\r\n"
        "age_ms: %ld\r\nframes: %lu\r\ncrc_errors: %lu\r\nstream_resets: %lu\r\n"
        "armed: %u\r\nbench_active: %u\r\nfailsafe: %u\r\n"
        "channels: %.3f %.3f %.3f %.3f %.3f %.3f %.3f %.3f %.3f %.3f %.3f %.3f %.3f %.3f %.3f %.3f\r\n"
        "persistence: %s\r\n"
        "rx_link_stats: %s\r\nrx_link_lq: %s\r\nrx_loss_reason: %s\r\n"
        /* Additive (N9): CRSF telemetry TX state and counters, before the end marker. */
        "telemetry_enabled: %u\r\ntelemetry_tx_frames: %lu\r\ntelemetry_tx_errors: %lu\r\n"
        "receiver_end: 1\r\n",
        b?b->rx_uart:0,crsf_map(),link,age==UINT32_MAX?-1L:(long)(age>2147483647u?2147483647u:age),
        (unsigned long)rx_frame_count(),(unsigned long)crsf_crc_errors(),(unsigned long)crsf_stream_resets(),
        arming_state()==ARM_ARMED,bench_motor_active(),failsafe_active(),
        (double)ch[0],(double)ch[1],(double)ch[2],(double)ch[3],(double)ch[4],(double)ch[5],(double)ch[6],(double)ch[7],
        (double)ch[8],(double)ch[9],(double)ch[10],(double)ch[11],(double)ch[12],(double)ch[13],(double)ch[14],(double)ch[15],persist_backend(),
        rx_link_stats_present()?"present":"absent",lq,rx_loss_reason_name(rx_loss_reason()),
        config_crsf_telemetry()?1u:0u,(unsigned long)crsf_telemetry_tx_frames(),(unsigned long)crsf_telemetry_tx_errors());
    cli_write_str(buf);
}

static void cmd_power(void)
{
    power_expire(hal_millis());
    const power_state_t *s=power_state();
    const power_config_t *c=power_config();
    char buf[640];
    snprintf(buf,sizeof(buf),
        "power_api: 1\r\nvalid: %u\r\npresent: %u\r\ncurrent_valid: %u\r\nconsumption_valid: %u\r\n"
        "voltage: %.3f\r\namps: %.3f\r\nconsumed_mah: %.3f\r\nwarning: %s\r\n"
        "voltage_scale: %.6g\r\ncurrent_mv_per_amp: %.6g\r\ncurrent_offset_mv: %.6g\r\n"
        "cells: %u\r\nwarning_cell_v: %.3f\r\ncritical_cell_v: %.3f\r\ncapacity_mah: %u\r\n"
        "raw_voltage: %u\r\nraw_current: %u\r\npersistence: %s\r\npower_end: 1\r\n",
        s->valid,s->present,s->current_valid,s->consumption_valid,(double)s->voltage,(double)s->amps,
        (double)s->consumed_mah,power_warning(),(double)c->voltage_scale,(double)c->current_mv_per_amp,
        (double)c->current_offset_mv,c->cells,(double)c->warning_cell_v,(double)c->critical_cell_v,
        c->capacity_mah,s->raw_voltage,s->raw_current,persist_backend());
    cli_write_str(buf);
}

static const char *dshot_telem_status_name(dshot_telem_status_t st)
{
    switch (st) {
    case DSHOT_TELEM_OK: return "ok";
    case DSHOT_TELEM_CRC_FAIL: return "crc_fail";
    case DSHOT_TELEM_INVALID: return "invalid";
    case DSHOT_TELEM_TIMEOUT: return "timeout";
    case DSHOT_TELEM_STALE: return "stale";
    case DSHOT_TELEM_NONE:
    default: return "none";
    }
}

/* Map erpm_mN / dshot_telem_mN → motor index 0..3; -1 if not a match. */
static int dshot_cli_motor_index(const char *key, const char *prefix)
{
    size_t n;
    char digit;
    if (!key || !prefix) {
        return -1;
    }
    n = strlen(prefix);
    if (strncmp(key, prefix, n) != 0) {
        return -1;
    }
    digit = key[n];
    if (digit < '1' || digit > '4' || key[n + 1] != '\0') {
        return -1;
    }
    return (int)(digit - '1');
}

static void cmd_get(const char *key)
{
    float v;
    char buf[64];
    int motor;
    if (!key) {
        cli_write_str("unknown key\r\n");
        return;
    }
    /* R0c DShot bidir / M1–M4 eRPM — RAM-only; not config schema. */
    motor = dshot_cli_motor_index(key, "erpm_m");
    if (motor >= 0) {
        if (dshot_telem_status((unsigned)motor) == DSHOT_TELEM_OK) {
            snprintf(buf, sizeof(buf), "erpm_m%u=%lu\r\n",
                     (unsigned)motor + 1u,
                     (unsigned long)dshot_erpm((unsigned)motor));
            cli_write_str(buf);
        } else {
            snprintf(buf, sizeof(buf), "erpm_m%u=none\r\n",
                     (unsigned)motor + 1u);
            cli_write_str(buf);
        }
        return;
    }
    motor = dshot_cli_motor_index(key, "dshot_telem_m");
    if (motor >= 0) {
        snprintf(buf, sizeof(buf), "%s\r\n",
                 dshot_telem_status_name(dshot_telem_status((unsigned)motor)));
        cli_write_str(buf);
        return;
    }
    if (strcmp(key, "dshot_bidir") == 0) {
        cli_write_str(dshot_bidir_enabled() ? "dshot_bidir=on\r\n" : "dshot_bidir=off\r\n");
        return;
    }
    if (cmd_get_motor_direction(key)) {
        return;
    }
    if (cmd_get_failsafe(key)) {
        return;
    }
    if (cmd_get_beacon(key)) {
        return;
    }
    /* N7 Angle/Horizon tuning keys. */
    if (cmd_get_level(key)) {
        return;
    }
    /* N9 CRSF telemetry enable. */
    if (cmd_get_crsf_telemetry(key)) {
        return;
    }
    /* N12 PID extras keys. */
    if (cmd_get_pid_extras(key)) {
        return;
    }
    /* P3 Anti-Gravity and D-Min keys (active PID profile). */
    if (cmd_get_antigravity_dmin(key)) {
        return;
    }
    /* P4 throttle shaping and limit keys (active rate profile). */
    if (cmd_get_throttle_shaping(key)) {
        return;
    }
    /* P5 motor output limit (active PID profile). */
    if (cmd_get_motor_output_limit(key)) {
        return;
    }
    /* P2 active PID / rate profile. */
    if (cmd_get_profile(key)) {
        return;
    }
    if (strcmp(key, "loop_rate_hz") == 0) {
        snprintf(buf, sizeof(buf), "loop_rate_hz=%lu\r\n", (unsigned long)loop_rate_setting_get());
        cli_write_str(buf);
        return;
    }
    if (!config_get_key(key, &v)) {
        cli_write_str("unknown key\r\n");
        return;
    }
    setting_format_line(buf, sizeof(buf), "", key, v);
    cli_write_str(buf);
}

static void cmd_set(const char *key, const char *valstr)
{
    char *end = NULL;
    float v;
    char buf[72];
    if(arming_state()==ARM_ARMED){cli_write_str("set failed: armed\r\n");return;}
    if (!key) {
        cli_write_str("unknown key\r\n");
        return;
    }
    if(!strncmp(key,"align_board_",12)){
        if(bench_motor_active()||gyro_manual_calibration_active()){cli_write_str("set failed: finish motor tests/calibration first\r\n");return;}
        if(!valstr||!*valstr){cli_write_str("set failed\r\n");return;}
        v=strtof(valstr,&end);
        if(end==valstr||*end||!config_board_alignment_value_valid(v)||!config_set_key(key,v)){
            cli_write_str("set failed: alignment must be whole degrees -180..180\r\n");return;
        }
        snprintf(buf,sizeof(buf),"ok %s=%.0f\r\n",key,(double)v);cli_write_str(buf);
        cli_write_str("note: mounting takes effect after save + reboot; recalibrate afterward\r\n");return;
    }
    /* N4 failsafe settings: token / strict decimal checks, disarmed only. */
    if (cmd_set_failsafe(key, valstr)) {
        return;
    }
    /* N8 DShot beacon settings: strict integer checks, disarmed only. */
    if (cmd_set_beacon(key, valstr)) {
        return;
    }
    /* N7 Angle/Horizon tuning: integer/float bounds, disarmed, no bench test, no gyro calibration. */
    if (cmd_set_level(key, valstr)) {
        return;
    }
    /* N9 CRSF telemetry: strict 0|1, disarmed, no bench test, no gyro calibration. */
    if (cmd_set_crsf_telemetry(key, valstr)) {
        return;
    }
    /* N12 PID extras: strict float/integer/0|1 checks, disarmed, no bench test, no gyro calibration. */
    if (cmd_set_pid_extras(key, valstr)) {
        return;
    }
    /* P3 Anti-Gravity and D-Min: strict float/integer checks, disarmed, no bench test, no gyro calibration. */
    if (cmd_set_antigravity_dmin(key, valstr)) {
        return;
    }
    /* P4 throttle shaping and limit: strict integer / off|scale|clip checks, disarmed, no bench test, no gyro calibration. */
    if (cmd_set_throttle_shaping(key, valstr)) {
        return;
    }
    /* P5 motor output limit: strict integer 25..100, disarmed, no bench test, no gyro calibration. */
    if (cmd_set_motor_output_limit(key, valstr)) {
        return;
    }
    /* P2 active PID / rate profile: exactly 1|2|3, disarmed, no bench test, no gyro calibration. */
    if (cmd_set_profile(key, valstr)) {
        return;
    }
    /* motor_direction (schema 10): motor-test refusal and token check. */
    if (cmd_set_motor_direction(key, valstr)) {
        return;
    }
    if (!valstr || !*valstr) {
        cli_write_str("set failed\r\n");
        return;
    }
    /* R0c: dshot_bidir on|off (RAM). Bad token → set failed. */
    if (strcmp(key, "dshot_bidir") == 0) {
        bool on;
        if (strcmp(valstr, "on") == 0) {
            on = true;
        } else if (strcmp(valstr, "off") == 0) {
            on = false;
        } else {
            cli_write_str("set failed\r\n");
            return;
        }
        /* Matek TX is implemented; its capture backend is not. Never claim RPM support. */
#if defined(BOBFLIGHT_MCU)
        const board_t *bidir_board=board_get();
        /* Refuse bidir only when the board's generated motor timers are not the
         * capture backend layout (M1/M2 TIM3 CH3/4, M3/M4 TIM1 CH1/2). */
        if(on&&bidir_board&&!board_dshot_bidir_capture_layout(bidir_board)){cli_write_str("set failed: bidirectional DShot unavailable on this target\r\n");return;}
#endif
        dshot_bidir_set_enabled(on);
        snprintf(buf, sizeof(buf), "ok dshot_bidir=%s\r\n", on ? "on" : "off");
        cli_write_str(buf);
        return;
    }
    /* Persisted loop rate: exactly 1000|4000|8000, applied at boot only. */
    if (strcmp(key, "loop_rate_hz") == 0) {
        uint32_t hz = 0;
        const board_t *b = board_get();
        char msg[160];
        if (!loop_rate_setting_parse(valstr, &hz)) {
            cli_write_str("set failed: loop_rate_hz must be 1000, 4000 or 8000\r\n");
            return;
        }
        if (loop_rate_setting_unsupported_reason(hz)) {
            snprintf(msg, sizeof(msg), "set failed: loop_rate_hz %lu not supported on %s (no 8 kHz gyro path)\r\n",
                     (unsigned long)hz, b ? b->board_id : "unknown");
            cli_write_str(msg);
            return;
        }
        (void)loop_rate_setting_set(hz);
        snprintf(msg, sizeof(msg), "ok loop_rate_hz=%lu\r\nnote: loop_rate_hz takes effect after save + reboot\r\n",
                 (unsigned long)loop_rate_setting_get());
        cli_write_str(msg);
        return;
    }
    /* Manual gyro notches: pair rule + actual-loop-rate Nyquist limit. */
    if (cmd_set_notch(key, valstr)) {
        return;
    }
    /* RPM filter (schema 9): whole numbers with named ranges. */
    if (cmd_set_rpm(key, valstr)) {
        return;
    }
    v = strtof(valstr, &end);
    if (end == valstr || (!strncmp(key,"rate_",5) && *end)) {
        cli_write_str("set failed\r\n");
        return;
    }
    if (!config_set_key(key, v)) {
        /* distinguish unknown vs invalid */
        float tmp;
        if (!config_get_key(key, &tmp)) {
            cli_write_str("unknown key\r\n");
        } else {
            cli_write_str("set failed\r\n");
        }
        return;
    }
    (void)config_get_key(key, &v);
    snprintf(buf, sizeof(buf), "ok %s=%.6g\r\n", key, (double)v);
    cli_write_str(buf);
}

static volatile bool g_reboot_req;
static uint32_t reboot_generation;

/* Only the current verified persistence snapshot can authorize a restart.
 * "saved" includes the dirty comparison. An empty load can leave an older
 * RAM snapshot intact, so also require a successful last operation. */
static bool reboot_storage_clean(void)
{
#if defined(BOBFLIGHT_USB_ONLY)
    return false; /* diagnostic main skips persistence and has no reboot consumer */
#else
    return !persist_load_failed() && !strcmp(persist_last_error(), "none") &&
           !strcmp(persist_state(), "saved");
#endif
}

bool cli_reboot_requested(void)
{
    /* The scheduler and main loop can poll the CLI before this check. */
    if (g_reboot_req && (arming_state() == ARM_ARMED || bench_motor_active() ||
                         gyro_manual_calibration_active() || !reboot_storage_clean() ||
                         persist_generation() != reboot_generation)) {
        g_reboot_req = false;
        cli_write_str("reboot cancelled: safety or settings state changed\r\n");
    }
    return g_reboot_req;
}

static void handle_line(char *line)
{
    while (*line == ' ' || *line == '\t') {
        line++;
    }
    char *end = line + strlen(line);
    while (end > line && (end[-1] == '\r' || end[-1] == '\n' || end[-1] == ' ')) {
        *--end = '\0';
    }
    if (*line == '\0') {
        return;
    }

    if (bl_pending) return; /* Do not execute buffered arm/motor/config commands while exiting. */
    nor_cli_before_command();
    if (cmd_nor_probe(line)) return;
    if (cmd_barometer(line)) return;
    if (blackbox_cli_filter(line)) return;
    if (cmd_blackbox(line)) return;
    if (cmd_bootloader(line)) return;
    if (cmd_sd(line)) return;

    if (strcmp(line, "storage") == 0) {
        cmd_storage();
    } else if (strcmp(line, "diff") == 0 || strcmp(line, "diff all") == 0) {
        cmd_config_export(false);
    } else if (strcmp(line, "dump") == 0 || strcmp(line, "dump all") == 0) {
        cmd_config_export(true);
    } else if (strcmp(line, "help") == 0) {
        cmd_help();
    } else if (strcmp(line, "version") == 0) {
        cmd_version();
    } else if (cmd_pid_diag_command(line)) {
        /* Diagnostic response is framed and never sends motor output. */
    } else if (cmd_ports_modes_command(line)) {
        /* Handled ports, modes, mode_range, or receiver_uart */
    } else if (strcmp(line, "timing_profile") == 0) {
        cmd_timing_profile("");
    } else if (strncmp(line, "timing_profile ",15) == 0) {
        cmd_timing_profile(line+15);
    } else if (strcmp(line, "timing") == 0) {
        cmd_timing();
    } else if (strcmp(line, "loop_rate") == 0) {
        cmd_loop_rate();
    } else if (strcmp(line, "filters") == 0) {
        cmd_filters();
    } else if (strcmp(line, "rpm_filter") == 0) {
        cmd_rpm_filter();
    } else if (strcmp(line, "mixer") == 0) {
        cmd_mixer();
    } else if (strncmp(line, "control_source ", 15) == 0) {
        const char *arg=line+15;
        bool valid=strcmp(arg,"manual")==0 || strcmp(arg,"aux")==0;
        if(valid && control_source_set(strcmp(arg,"aux")==0))cmd_modes();
        else cli_write_str("control_source refused: manual only; disarm, stop motors and calibration\r\n");
    } else if (strcmp(line, "control_mode") == 0) {
        cmd_control_mode();
    } else if (strncmp(line, "control_mode ", 13) == 0) {
        const char *arg = line + 13;
        bool valid = strcmp(arg, "angle") == 0 || strcmp(arg, "acro") == 0 || strcmp(arg, "horizon") == 0;
        control_mode_t mode = strcmp(arg, "acro") == 0 ? CONTROL_MODE_ACRO : strcmp(arg, "horizon") == 0 ? CONTROL_MODE_HORIZON : CONTROL_MODE_ANGLE;
        if (valid && control_mode_set(mode)) cmd_control_mode();
        else cli_write_str("control_mode refused: angle|acro|horizon; disarmed, motors stopped, "
                           "no calibration; acro/horizon require bench build\r\n");
    } else if (strcmp(line,"bench_switch")==0) {
        cli_write_str(bench_switch_start()?"AUX1 bench enabled: switch low then high; all motors 8%, 3 seconds max; session 60 seconds; bench_stop cancels\r\n":"bench_switch refused: bench build, USB, fresh RX, AUX1 low, throttle low, motors stopped, no calibration required\r\n");
        cli_write_str("bench_switch_state: ");cli_write_str(bench_switch_status());cli_write_str("\r\n");
    } else if (strcmp(line,"bench_status")==0) {
        cli_write_str("bench_switch_state: ");cli_write_str(bench_switch_status());cli_write_str("\r\n");
    } else if (strcmp(line,"bench_stop")==0) {
        (void)bench_motor_test(0);cli_write_str("bench stopped\r\n");
    } else if (strcmp(line, "status") == 0) {
        cmd_status();
    } else if (strcmp(line, "receiver") == 0) {
        cmd_receiver();
    } else if (strncmp(line, "receiver_map ", 13) == 0) {
        if (arming_state() != ARM_ARMED && !bench_motor_active() && crsf_set_map(line + 13)) {
            failsafe_reset_rx_link(); rx_init(); cmd_receiver();
        } else cli_write_str("receiver map refused: AETR/TAER, disarmed and motors stopped required\r\n");
    } else if (strcmp(line, "power") == 0) {
        cmd_power();
    } else if (strncmp(line, "power_config ", 13) == 0) {
        power_config_t c; char extra;
        if (arming_state() == ARM_ARMED || bench_motor_active()) {
            cli_write_str("power_config refused: stop motors and disarm\r\n");
        } else if (sscanf(line + 13, "%f %f %f %u %f %f %u %c", &c.voltage_scale,
            &c.current_mv_per_amp, &c.current_offset_mv, &c.cells, &c.warning_cell_v,
            &c.critical_cell_v, &c.capacity_mah, &extra) == 7 && power_configure(&c)) {
            cmd_power();
        } else cli_write_str("power_config refused: invalid values\r\n");
    } else if (strncmp(line, "get ", 4) == 0) {
        cmd_get(line + 4);
    } else if (strncmp(line, "set ", 4) == 0) {
        char *key = line + 4;
        char *sp = strchr(key, ' ');
        if (!sp) {
            cli_write_str("set failed\r\n");
        } else {
            *sp = '\0';
            cmd_set(key, sp + 1);
        }
    } else if (strcmp(line, "save") == 0) {
        cmd_save_config();
    } else if (cmd_defaults(line)) {
        /* D1: `defaults pid|rates|filters` resets that group only (RAM, no save). */
    } else if (strcmp(line, "arm") == 0) {
        /* N2: same gate as the ARM switch; USB never arms by itself. */
        cli_write_str("arm refused: ");
        cli_write_str(arm_cli_refusal());
        cli_write_str("\r\n");
    } else if (strcmp(line, "disarm") == 0) {
        (void)bench_motor_test(0);
        arming_disarm();
        cli_write_str("disarmed\r\n");
    } else if (cmd_sensor_command(line)) {
        /* sensor handler performed a bounded read or nonblocking action */
    } else if (strncmp(line, "motor_pulse ", 12) == 0) {
        unsigned motor, percent;
        if (bench_parse_pulse(line + 12, &motor, &percent) && bench_motor_pulse(motor, percent))
            cli_write_str("motor pulse accepted (one second maximum)\r\n");
        else cli_write_str("motor pulse refused\r\n");
    } else if (strncmp(line, "motor_test ", 11) == 0) {
        unsigned motor = 99;
        if (bench_parse_motor(line + 11, &motor) && bench_motor_test(motor))
            cli_write_str("motor test accepted (one second maximum)\r\n");
        else cli_write_str("motor test refused\r\n");
    } else if (strcmp(line, "motor_seq") == 0) {
        if (bench_motor_seq_start()) cli_write_str("sequence running: RR FR RL FL, 1s each - watch spin direction\r\n");
        else cli_write_str("motor_seq refused (disarmed, USB CDC and healthy DShot required)\r\n");
    } else if (strcmp(line, "beacon") == 0 || strncmp(line, "beacon ", 7) == 0) {
        /* N8: `beacon test [1..5]`, disarmed-only DShot beacon pulse. */
        (void)cmd_beacon(line);
    } else if (strcmp(line, "dshot") == 0) {
        char buf[48];
        snprintf(buf, sizeof(buf), "dshot: %u kbps\r\n", dshot_speed_kbps());
        cli_write_str(buf);
    } else if (strncmp(line, "dshot ", 6) == 0) {
        unsigned kbps = 0; char extra;
        if (sscanf(line + 6, "%u %c", &kbps, &extra) == 1 && dshot_set_speed_kbps(kbps)) {
            char buf[48];
            snprintf(buf, sizeof(buf), "dshot: switched to %u kbps\r\n", dshot_speed_kbps());
            cli_write_str(buf);
        } else cli_write_str("dshot speed refused (300 or 600, disarmed, bench stopped only)\r\n");
    } else if (strcmp(line, "reboot") == 0) {
        /* F5 bench safety: never reset an armed aircraft from the CLI. */
        if (arming_state() == ARM_ARMED) {
            cli_write_str("reboot refused: armed\r\n");
        } else if (bench_motor_active() || gyro_manual_calibration_active()) {
            cli_write_str("reboot refused: bench or calibration active\r\n");
        } else if (!reboot_storage_clean()) {
            cli_write_str("reboot refused: settings not verified clean\r\n");
        } else {
            reboot_generation = persist_generation();
            cli_write_str("reboot...\r\n");
            g_reboot_req = true;
        }
    } else {
        cli_write_str("unknown — try help\r\n");
    }
}

void cli_init(void)
{
    g_len = 0;
    g_discard_line = false;
    g_reboot_req = false;
    bl_pending = bl_discard = false;
    bl_started = 0;
    cli_write_str("\r\n" BOBFLIGHT_PRODUCT_NAME " " BOBFLIGHT_VERSION_STRING " ready\r\n");
}

void cli_poll(void)
{
    /* Keep TinyUSB / CDC alive on MCU (bg_cli_poll path). Host HAL no-op. */
    hal_usb_cdc_poll();
    power_poll();
    sd_cli_poll();
    blackbox_cli_poll();
    nor_cli_poll();
    barometer_poll();
    /* Background only (bg_cli_poll): bounded gyro chip-ID / config readback, one
     * register at most every GYRO_HEALTH_PERIOD_MS, inside the time left before
     * the next gyro slot. */
    gyro_health_poll(scheduler_bg_budget_us(hal_micros()));
    /* A second poll must not consume commands before main checks the request. */
    if (g_reboot_req) return;
    uint8_t buf[32];
    size_t n = hal_usb_cdc_read(buf, sizeof(buf));
    for (size_t i = 0; i < n; i++) {
        char c = (char)buf[i];
        if (bl_pending) {
            /* Drop input while exiting, including a partial line crossing a
             * cancelled request. Never execute a buffered suffix afterward. */
            g_len = 0;
            g_discard_line = c != '\n' && c != '\r';
            continue;
        }
        if (c == '\n' || c == '\r') {
            g_line[g_len] = '\0';
            if (g_discard_line) cli_write_str("invalid CLI line refused\r\n");
            else handle_line(g_line);
            g_len = 0;
            g_discard_line = false;
            /* If main cancels, do not parse a discarded partial line's suffix. */
            if (g_reboot_req) {
                g_discard_line = buf[n-1] != '\n' && buf[n-1] != '\r';
                break;
            }
        } else if (g_discard_line) {
            /* Discard the WHOLE invalid line, never execute its suffix. */
        } else if (c == '\0') {
            g_discard_line = true;
        } else if (g_len + 1 < sizeof(g_line)) {
            g_line[g_len++] = c;
        } else {
            g_discard_line = true;
        }
    }
    bootloader_poll();
}
