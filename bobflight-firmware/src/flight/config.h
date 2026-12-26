/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * Runtime rates/PID config for CLI get/set/save/defaults.
 */
#ifndef BOBFLIGHT_CONFIG_H
#define BOBFLIGHT_CONFIG_H

#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    float rate_max_roll;
    float rate_max_pitch;
    float rate_max_yaw;
    float pid_roll_p;
    float pid_roll_i;
    float pid_roll_d;
    float pid_pitch_p;
    float pid_pitch_i;
    float pid_pitch_d;
    float pid_yaw_p;
    float pid_yaw_i;
    float pid_yaw_d;
    float min_throttle; /* armed idle floor 0.01..0.2 (F4: no motor stop while armed); default 0.05 */
    uint8_t airmode;    /* 0=off (bench-safe), 1=keep I integrating at idle */
    float gyro_lpf_hz;  /* soft gyro LPF; 0=off, else 10..1000; default 320 */
    float dterm_lpf_hz; /* soft D-term LPF; 0=off, else 10..1000; default 53 */
    /* Manual gyro notches (schema 8). Centre 0 = off, else 20..1000 Hz with
     * 0 < cutoff < centre (cutoff = lower -3 dB edge). Defaults 0/0. The
     * sample-rate (Nyquist) limit is not a stored-setting property: the CLI
     * refuses it at `set`, and the filter disables an out-of-range notch at
     * runtime (reported by `filters`) without touching these values. */
    float gyro_notch1_hz;
    float gyro_notch1_cutoff_hz;
    float gyro_notch2_hz;
    float gyro_notch2_cutoff_hz;
    /* RPM notch filter (schema 9), whole numbers stored as floats:
     * rpm_filter_harmonics 0..3 (0 = off, default 0), rpm_filter_min_hz
     * 50..200 (default 100), rpm_filter_q_x100 100..1000 (Q x 100, default 500),
     * motor_poles even 4..36 (default 14). See docs/RPM-FILTER.md. */
    float rpm_filter_harmonics;
    float rpm_filter_min_hz;
    float rpm_filter_q_x100;
    float motor_poles;
    float align_board_roll,align_board_pitch,align_board_yaw; /* whole degrees, -180..180; boot applied */
    /* Actual rates fields (schema 12) */
    float rate_center_roll;  /* deg/s, default 200 */
    float rate_center_pitch; /* deg/s, default 200 */
    float rate_center_yaw;   /* deg/s, default 200 */
    float rate_expo_roll;   /* 0..1, default 0.30 */
    float rate_expo_pitch;  /* 0..1, default 0.30 */
    float rate_expo_yaw;    /* 0..1, default 0.30 */
} bf_config_t;

bool config_board_alignment_value_valid(float degrees);
const float *config_board_alignment_active(void);
bool config_board_alignment_pending(void);
/* Boot only, after persist_load and before the first IMU sample. */
void config_board_alignment_activate(void);
void config_board_alignment_apply(float vector[3]);
void config_init(void);
/* Boot only (config_init): every config key plus motor_direction. The CLI never
 * calls this; `defaults <group>` uses config_defaults_group(). */
void config_defaults(void);
/* D1 scoped defaults (frozen tokens pid|rates|filters). Returns the group's key
 * list in reply order and its length, or NULL (count 0) for any other token. */
const char *const *config_defaults_group_keys(const char *group, size_t *count);
/* Resets only that group's keys to their defaults. Never touches align_*,
 * motor_direction, motor_poles, loop rate or any non-config setting. Returns
 * false with no change for an unknown group. */
bool config_defaults_group(const char *group);
const bf_config_t *config_get(void);
bool config_get_key(const char *key, float *out);
bool config_set_key(const char *key, float value);
size_t config_key_count(void);
const char *config_key_name(size_t index);
bool config_get_default_key(const char *key, float *out);
bool config_get_default(const char *key, float *out);
const bf_config_t *config_blob(void);
/** Static notch pair rule: centre 0 (cutoff 0..<1000), or 20..1000 with 0 < cutoff < centre. */
bool config_gyro_notch_pair_valid(float center_hz, float cutoff_hz);
/** Set notch idx (1 or 2) centre+cutoff together (persist restore); false leaves both unchanged. */
bool config_set_gyro_notch(unsigned idx, float center_hz, float cutoff_hz);
/** Schema 9 RPM filter keys: true for rpm_filter_harmonics/min_hz/q_x100 and motor_poles. */
bool config_is_rpm_key(const char *key);
/** Static domain of one schema 9 RPM key (whole number in range; motor_poles even). */
bool config_rpm_value_valid(const char *key, float value);
void config_load_blob(const bf_config_t *src);

/* Motor direction (schema 10, CLI `motor_direction`): tells the mixer which way
 * the props spin. It does NOT change the spin direction in the ESC.
 *   props-out (default) = the QUADX yaw signs in flight/mixer.c unchanged
 *   props-in            = the yaw term negated on all four motors
 * Kept outside bf_config_t (a token, not a float key). See docs/MOTOR-DIRECTION.md. */
typedef enum { MOTOR_DIRECTION_PROPS_OUT = 0, MOTOR_DIRECTION_PROPS_IN = 1 } motor_direction_t;
motor_direction_t config_motor_direction(void);
/** Valid value: stored (applies at the next mixer call) and true; otherwise unchanged and false. */
bool config_set_motor_direction(motor_direction_t direction);
/** "props-out" | "props-in" (NULL for an invalid value). */
const char *config_motor_direction_name(motor_direction_t direction);
/* N8 DShot beacon settings (schema 14, append-only; LAYOUT_BYTES 276 -> 288).
 *   dshot_beacon_tone     0..5  0 = off, 1..5 = DShot BEACON1..BEACON5
 *   dshot_beacon_rx_lost  0|1   periodic beacon while disarmed after a seen RX link is lost
 *   dshot_beacon_rx_set   0|1   persisted now; wired to the AUX BEEPER mode in N6 */
bool config_is_beacon_key(const char *key);
bool config_beacon_get(const char *key, uint32_t *out);
bool config_beacon_default(const char *key, uint32_t *out);
/** Whole number within the key's domain. */
bool config_beacon_value_valid(const char *key, float value);
bool config_beacon_set(const char *key, float value);
unsigned config_beacon_tone(void);
bool config_beacon_rx_lost(void);
bool config_beacon_rx_set(void);
void config_beacon_defaults(void);

/** Exact token "props-out" | "props-in" (case-sensitive, no spaces). */
bool config_motor_direction_parse(const char *text, motor_direction_t *out);

/* N4 adjustable failsafe settings (schema 14, append-only; LAYOUT_BYTES 260 -> 276).
 * Kept outside bf_config_t (failsafe_procedure is a token). failsafe_throttle is a
 * normalized 0..0.8 value, the same convention as min_throttle (not PWM).
 *   failsafe_procedure    drop | land   (HOLD stays an internal action, never a setting)
 *   failsafe_delay_ms     0..5000   Stage 1 HOLD recovery window after the 250 ms RX-stale timeout
 *   failsafe_off_delay_ms 0..10000  Stage 2 LAND duration before the motor cut
 *   failsafe_throttle     0.0..0.8  LAND descent throttle */
typedef enum { FAILSAFE_PROCEDURE_DROP = 0, FAILSAFE_PROCEDURE_LAND = 1 } failsafe_procedure_t;
#define CONFIG_FAILSAFE_DELAY_MAX_MS 5000u
#define CONFIG_FAILSAFE_OFF_DELAY_MAX_MS 10000u
#define CONFIG_FAILSAFE_THROTTLE_MAX 0.8f
failsafe_procedure_t config_failsafe_procedure(void);
/** drop | land only; false leaves the value unchanged. */
bool config_set_failsafe_procedure(failsafe_procedure_t procedure);
/** "drop" | "land" (NULL for an invalid value). */
const char *config_failsafe_procedure_name(failsafe_procedure_t procedure);
/** Exact token "drop" | "land" (case-sensitive); "hold" is rejected. */
bool config_failsafe_procedure_parse(const char *text, failsafe_procedure_t *out);
/** Current value of failsafe_delay_ms | failsafe_off_delay_ms | failsafe_throttle. */
bool config_failsafe_get(const char *key, float *out);
/** Default of any of the four failsafe keys (procedure as 0 = drop). */
bool config_failsafe_default(const char *key, float *out);
/** True for the three numeric failsafe keys. */
bool config_is_failsafe_numeric_key(const char *key);
/** Domain check: whole ms in range; throttle finite within 0..0.8. */
bool config_failsafe_value_valid(const char *key, float value);
/** Valid value stored and true; otherwise unchanged and false. */
bool config_failsafe_set(const char *key, float value);
/** Reset the four failsafe settings to defaults. */
void config_failsafe_defaults(void);
/** Increments on every accepted change of a failsafe setting or defaults reset. */
uint32_t config_failsafe_revision(void);

/* N7 Angle/Horizon tuning (schema 14, append-only; LAYOUT_BYTES 320 -> 336).
 * Defaults reproduce the pre-N7 hardcoded attitude_setpoint / horizon_rate_weight.
 *   angle_limit_deg         10..65   default 25   integer; max commanded roll/pitch tilt at full stick
 *   angle_strength          1..10    default 4    float; deg/s per deg of tilt error
 *   angle_max_rate_dps      50..500  default 200  integer; roll/pitch rate-demand clamp (yaw stays +/-200)
 *   horizon_transition_pct  0..90    default 10   integer; % roll/pitch stick deflection kept 100% Angle
 * Outside any defaults pid|rates|filters group. */
#define CONFIG_ANGLE_LIMIT_DEFAULT_DEG 25.f
#define CONFIG_ANGLE_STRENGTH_DEFAULT 4.f
#define CONFIG_ANGLE_MAX_RATE_DEFAULT_DPS 200.f
#define CONFIG_HORIZON_TRANSITION_DEFAULT_PCT 10.f
bool config_is_level_key(const char *key);
/** True for the three whole-number N7 keys (not angle_strength). */
bool config_level_key_is_integer(const char *key);
bool config_level_get(const char *key, float *out);
bool config_level_default(const char *key, float *out);
bool config_level_value_valid(const char *key, float value);
bool config_level_set(const char *key, float value);
void config_level_defaults(void);
float config_angle_limit_deg(void);
float config_angle_strength(void);
float config_angle_max_rate_dps(void);
float config_horizon_transition_pct(void);

/* N9 CRSF telemetry TX (schema 14, append-only; LAYOUT_BYTES 336 -> 340).
 *   crsf_telemetry  0|1  default 1: send Battery (0x08), Attitude (0x1E), Flight Mode (0x21) */
bool config_crsf_telemetry(void);
bool config_crsf_telemetry_set(unsigned v);
void config_crsf_telemetry_defaults(void);

/* N12 PID extras (schema 14, append-only; LAYOUT_BYTES 340 -> 356).
 * Defaults reproduce the pre-N12 PID output bit for bit.
 *   pid_roll_f, pid_pitch_f, pid_yaw_f  0.0..0.02  default 0.0  float; setpoint feedforward gain
 *   tpa_rate                            0..75     default 0    integer; % P/D attenuation at full throttle (0 = off)
 *   tpa_breakpoint                      20..95    default 65   integer; % throttle where TPA starts
 *   iterm_relax                         0|1       default 0    roll/pitch I-term relax on fast setpoint moves
 *   iterm_relax_cutoff_hz               5..50     default 15   integer; setpoint low-pass for the relax detector
 * Outside any defaults pid|rates|filters group. */
#define CONFIG_PID_EXTRAS_COUNT 7u
bool config_is_pid_extras_key(const char *key);
/** True for the float keys pid_*_f (the other four are whole numbers / 0|1). */
bool config_pid_extras_key_is_float(const char *key);
/** True for iterm_relax (exactly 0 or 1). */
bool config_pid_extras_key_is_bool(const char *key);
const char *config_pid_extras_key_name(unsigned index);
bool config_pid_extras_get(const char *key, float *out);
bool config_pid_extras_default(const char *key, float *out);
bool config_pid_extras_value_valid(const char *key, float value);
bool config_pid_extras_set(const char *key, float value);
void config_pid_extras_defaults(void);
float config_pid_feedforward(unsigned axis);
unsigned config_tpa_rate(void);
unsigned config_tpa_breakpoint(void);
bool config_iterm_relax(void);
unsigned config_iterm_relax_cutoff_hz(void);

/* P2 PID and rate profiles (schema 14, append-only; LAYOUT_BYTES 356 -> 544).
 * Three PID profiles and three rate profiles, each with its own active selector
 * (pid_profile, rate_profile: 1..3, default 1). config_get(), config_get_key(),
 * config_set_key(), config_pid_extras_*() and config_defaults_group() always act on
 * the ACTIVE profiles, so every pre-P2 reader and command keeps working. Selecting a
 * profile stores the live values in the profile being left and makes the selected
 * one live at once (the PID and rate code read the live values on every update).
 *   PID profile  : pid_{roll,pitch,yaw}_{p,i,d}, dterm_lpf_hz, the seven N12 PID
 *                  extras (feedforward, TPA, I-term relax) and the seven P3
 *                  Anti-Gravity / D-Min keys. The I-term limit is a
 *                  fixed constant in pid.c, not a setting, so it is the same in all.
 *   rate profile : rate_{max,center,expo}_{roll,pitch,yaw}
 * min_throttle, airmode and every other setting are shared by all profiles. */
#define CONFIG_PROFILE_COUNT 3u
#define CONFIG_PID_PROFILE_KEY_COUNT 25u /* 17 PID + 7 P3 + 1 P5 motor_output_limit */
#define CONFIG_RATE_PROFILE_KEY_COUNT 14u /* 9 rates + 5 P4 throttle shaping keys */
/** Active profile, 1..3. */
unsigned config_pid_profile(void);
unsigned config_rate_profile(void);
/** Make profile 1..3 active; false (nothing changed) for any other number. The caller checks armed / motor test. */
bool config_pid_profile_select(unsigned profile);
bool config_rate_profile_select(unsigned profile);
/** Member keys in export order: P/I/D x 9, dterm_lpf_hz, PID extras x 7 | max x 3, center x 3, expo x 3 (NULL past the end). */
const char *config_pid_profile_key_name(unsigned index);
const char *config_rate_profile_key_name(unsigned index);
/** Read or write one member key of profile 1..3, active or not. Same domain checks as config_set_key / config_pid_extras_set. */
bool config_profile_get(unsigned profile, const char *key, float *out);
bool config_profile_set(unsigned profile, const char *key, float value);
/** Default of a member key (the same defaults table as config_get_default_key / config_pid_extras_default). */
bool config_profile_default(const char *key, float *out);

/* P3 Anti-Gravity and D-Min (schema 14, append-only; LAYOUT_BYTES 544 -> 628).
 * Per PID profile, stored after the P2 profiles. Defaults reproduce the pre-P3 PID
 * output bit for bit.
 *   antigravity_gain       1.0..10.0  default 1.0  float; max I-term boost on fast throttle changes (1 = off)
 *   antigravity_cutoff_hz  1..50      default 5    integer; PT1 cutoff tracking the throttle baseline
 *   d_min_roll/pitch/yaw   0.0..0.05  default 0.0  float; resting D gain (0 = off: D stays at pid_*_d;
 *                                     also off when d_min >= pid_*_d)
 *   d_min_gain             0..100     default 37   integer; gyro / setpoint demand boost gain
 *   d_min_advance          0..200     default 20   integer; setpoint-derivative advance weight (%)
 * Like the N12 PID extras, outside any defaults pid|rates|filters group. */
#define CONFIG_ANTIGRAVITY_DMIN_COUNT 7u
bool config_is_antigravity_dmin_key(const char *key);
/** True for the float keys antigravity_gain and d_min_roll/pitch/yaw. */
bool config_antigravity_dmin_key_is_float(const char *key);
const char *config_antigravity_dmin_key_name(unsigned index);
bool config_antigravity_dmin_get(const char *key, float *out);
bool config_antigravity_dmin_default(const char *key, float *out);
bool config_antigravity_dmin_value_valid(const char *key, float value);
bool config_antigravity_dmin_set(const char *key, float value);
void config_antigravity_dmin_defaults(void);
float config_antigravity_gain(void);
unsigned config_antigravity_cutoff_hz(void);
/** d_min of axis 0..2 (roll, pitch, yaw); 0 outside. */
float config_d_min(unsigned axis);
unsigned config_d_min_gain(void);
unsigned config_d_min_advance(void);

/* P4 throttle shaping and limit (schema 14, append-only; LAYOUT_BYTES 628 -> 688).
 * Per RATE profile, stored after the P3 blocks. Defaults are neutral: the mixer
 * receives the pilot throttle exactly as before P4.
 *   throttle_mid           0..100    default 50   integer %; centre m where expo flattens
 *   throttle_expo          0..100    default 0    integer %; 0 = linear identity
 *   throttle_limit_type    off|scale|clip default off (stored 0|1|2)
 *   throttle_limit_percent 25..100   default 100  integer %; ceiling for scale / clip
 *   throttle_boost         0..100    default 0    integer; transient boost on rapid stick moves (0 = off)
 * defaults rates resets the five keys of the active rate profile (the frozen
 * defaults_key reply list is unchanged); config_defaults() resets all three. */
#define CONFIG_THROTTLE_SHAPING_COUNT 5u
#define CONFIG_THROTTLE_LIMIT_OFF 0u
#define CONFIG_THROTTLE_LIMIT_SCALE 1u
#define CONFIG_THROTTLE_LIMIT_CLIP 2u
bool config_is_throttle_shaping_key(const char *key);
/** True for throttle_limit_type (CLI value is the token off|scale|clip). */
bool config_throttle_shaping_key_is_enum(const char *key);
const char *config_throttle_shaping_key_name(unsigned index);
bool config_throttle_shaping_get(const char *key, float *out);
bool config_throttle_shaping_default(const char *key, float *out);
bool config_throttle_shaping_value_valid(const char *key, float value);
bool config_throttle_shaping_set(const char *key, float value);
/** Reset the five keys of the active rate profile. */
void config_throttle_shaping_defaults(void);
const char *config_throttle_limit_type_name(unsigned type);
bool config_throttle_limit_type_parse(const char *token, unsigned *out);
unsigned config_throttle_mid(void);
unsigned config_throttle_expo(void);
unsigned config_throttle_limit_type(void);
unsigned config_throttle_limit_percent(void);
unsigned config_throttle_boost(void);

/* P5 motor output limit (schema 14, append-only; LAYOUT_BYTES 688 -> 700).
 * Per PID profile, stored after the P4 blocks. Default 100 = no limit: the mixer
 * output reaches DShot bit for bit as before P5.
 *   motor_output_limit  25..100  default 100  integer %; armed flight motor outputs
 *                       (normal flight, failsafe HOLD and LAND) are scaled by limit/100
 *                       and clamped to [0, limit/100] before DShot encoding.
 * No scoped defaults group touches it (Motors tab setting); config_defaults() resets all three. */
bool config_is_motor_output_limit_key(const char *key);
bool config_motor_output_limit_get(float *out);
bool config_motor_output_limit_default(float *out);
bool config_motor_output_limit_value_valid(float value);
bool config_motor_output_limit_set(float value);
/** Reset motor_output_limit of the active PID profile. */
void config_motor_output_limit_defaults(void);
unsigned config_motor_output_limit(void);

/* Upper bound of one `dump all` / `diff all` reply, also CONFIG_EXPORT_MAX_BYTES in the
 * Configurator (protocol/src/storage.ts). The USB CDC transmit FIFO holds a whole one. */
#define CONFIG_EXPORT_MAX_BYTES 8192u

#ifdef __cplusplus
}
#endif

#endif
