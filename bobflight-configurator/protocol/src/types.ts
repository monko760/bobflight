/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 */

/** USB CDC / serial port summary for enumeratePorts(). */
export interface PortInfo {
  path: string;
  manufacturer?: string;
  serialNumber?: string;
  vendorId?: string;
  productId?: string;
  pnpId?: string;
  friendlyName?: string;
}

/** High-level connection lifecycle (never implies armed). */
export type ConnectionStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "error";

/** Integer bench pulse percent; runtime guards enforce the same 0–100 range. */
export type MotorPulsePercent = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26 | 27 | 28 | 29 | 30 | 31 | 32 | 33 | 34 | 35 | 36 | 37 | 38 | 39 | 40 | 41 | 42 | 43 | 44 | 45 | 46 | 47 | 48 | 49 | 50 | 51 | 52 | 53 | 54 | 55 | 56 | 57 | 58 | 59 | 60 | 61 | 62 | 63 | 64 | 65 | 66 | 67 | 68 | 69 | 70 | 71 | 72 | 73 | 74 | 75 | 76 | 77 | 78 | 79 | 80 | 81 | 82 | 83 | 84 | 85 | 86 | 87 | 88 | 89 | 90 | 91 | 92 | 93 | 94 | 95 | 96 | 97 | 98 | 99 | 100;

/** Exact FW CLI commands (lowercase; only explicitly listed arguments). */
export type CliCommand =
  | "storage" | "save" | "diff all" | "dump all"
  | "ports" | "modes"
  | `mode_range ${"ARM" | "ANGLE" | "ACRO" | "HORIZON" | "BEEPER" | "PREARM" | "AIRMODE" | "FAILSAFE"} ${0 | 1} ${number} ${number} ${number}`
  | `control_source ${"manual" | "aux"}`
  | "help"
  | "version"
  | "status"
  | "receiver"
  | "receiver_map AETR"
  | "receiver_map TAER"
  | "pid_diag" | "pid_diag status" | "pid_diag start" | "pid_diag start rx" | "pid_diag stop"
  | "blackbox start" | "blackbox stop" | "blackbox status"
  | "blackbox destination" | "blackbox destination sd" | "blackbox destination nor"
  | "blackbox nor prepare" | "blackbox nor cancel"
  | `blackbox nor open ${number}` | `blackbox nor next ${number} ${number}`
  | "sd probe" | "sd status" | "sd cancel" | `sd read ${number}`
  | "timing_profile"
  | "timing_profile start"
  | "timing_profile stop"
  | "timing"
  | "power"
  | `power_config ${number} ${number} ${number} ${number} ${number} ${number} ${number}`
  | "arm"
  | "bench_switch"
  | "bench_stop"
  | "bench_status"
  | "disarm"
  | "reboot"
  | "bl" | "bl discard"
  | "barometer" | "flash_info"
  | "sensors"
  | `get align_board_${"roll"|"pitch"|"yaw"}`
  | `set align_board_${"roll"|"pitch"|"yaw"} ${number}`
  | "calibration"
  | "calibration_cancel"
  | "calibrate_accel level"
  | "calibrate_accel start"
  | "calibrate_accel apply"
  | "calibrate_accel cancel"
  | `calibrate_accel ${"+x" | "-x" | "+y" | "-y" | "+z" | "-z"}`
  | "calibrate_gyro"
  | "motor_seq"
  | "dshot"
  | "dshot 300"
  | "dshot 600"
  | `receiver_uart ${1 | 2 | 3 | 4 | 6 | 7}`
  | `motor_test ${0 | 1 | 2 | 3 | 4}`
  | `motor_pulse ${1 | 2 | 3 | 4} ${MotorPulsePercent}`
  // R0b DShot bidir / eRPM (RAM; FW PR #49) — patterned allow, not every get/set
  | `get erpm_m${1 | 2 | 3 | 4}`
  | `get dshot_telem_m${1 | 2 | 3 | 4}`
  | "get dshot_bidir"
  | "set dshot_bidir on"
  | "set dshot_bidir off"
  // Persisted loop rate (FW config schema 7; exact values only, see loop-rate-setting.ts)
  | "get loop_rate_hz"
  | "set loop_rate_hz 1000"
  | "set loop_rate_hz 4000"
  | "set loop_rate_hz 8000"
  | "loop_rate"
  // Manual gyro notches (FW config schema 8; see gyro-notch.ts isGyroNotchCliCommand)
  | "filters"
  | `get gyro_notch${1 | 2}_hz`
  | `get gyro_notch${1 | 2}_cutoff_hz`
  | `set gyro_notch${1 | 2}_hz ${number}`
  | `set gyro_notch${1 | 2}_cutoff_hz ${number}`
  // RPM notch filter (FW config schema 9; see rpm-filter.ts isRpmFilterCliCommand)
  | "rpm_filter"
  | `get ${"rpm_filter_harmonics" | "rpm_filter_min_hz" | "rpm_filter_q_x100" | "motor_poles"}`
  | `set ${"rpm_filter_harmonics" | "rpm_filter_min_hz" | "rpm_filter_q_x100" | "motor_poles"} ${number}`
  // Motor direction (FW config schema 10; see motor-direction.ts). Only the two known tokens.
  | "get motor_direction"
  | "set motor_direction props-out"
  | "set motor_direction props-in"
  | "mixer"
  // Scoped defaults (D1; see defaults-scoped.ts). Bare `defaults` is not a UI command.
  | "defaults pid"
  | "defaults rates"
  | "defaults filters";

export interface ConnectOptions {
  path: string;
  /** Default 115200; USB CDC often ignores baud. */
  baudRate?: number;
  /** Use in-process MockSerial (path mock://... or transport: mock). */
  transport?: "serial" | "mock" | "webserial";
}

export interface SendCommandOptions {
  timeoutMs?: number;
  /** Quiet window after last byte before treating response as complete. */
  idleMs?: number;
  /** Reply size cap in characters (default 65536); `sd read` uses 16384. */
  maxResponseChars?: number;
  /**
   * Awaited before this line is written. A host CommandGate passes its yield-to-urgent hook here so
   * a compound call (getAllSettings, restoreDefaults, saveSettings) lets a waiting Stop go on the
   * wire between two of its lines. Still one line on the wire at a time; framing is unchanged.
   */
  beforeSend?: () => Promise<void>;
}

/** Parsed `status` key:value lines (fail-closed markers noted in README). */
export interface ParsedStatus {
  raw: string;
  flight_mode?: string;
  gyro_calibrated?: string;
  gyro_dps?: string;
  accel_g?: string;
  attitude_deg?: string;
  rx_uart?: string;
  rx_fresh?: string;
  rx_frames?: string;
  channels?: string;
  motor_output?: string;

  board?: string;
  ir?: string;
  mcu?: string;
  gyro_ok?: "yes" | "no" | string;
  gyro_bind?: string;
  dshot_bound?: string;
  rx?: string;
  mmio?: string;
  arm?: "armed" | "disarmed" | string;
  /**
   * N2+ firmware: `check` (CLI `arm` never arms). Absent on older firmware,
   * and undefined when the line is repeated. Verbatim otherwise; only the
   * exact value `check` enables Arm check (armCliIsCheckOnly).
   */
  arm_cli?: "check" | string;
  failsafe?: "ACTIVE" | "ok" | string;
  /**
   * F2 (Audit 2): `yes~ | ~no~. ~no~ while the saved settings failed to load at
   * boot (controller runs defaults, arming blocked: settings-not-loaded).
   * Absent on older firmware.
   */
  settings_ok?: "yes" | "no" | string;
  loop?: string;
  /** True when Arm is blocked: gyro_ok:no and/or failsafe:ACTIVE (Lead). */
  failClosed: boolean;
  failClosedReasons: string[];
}

export interface ReconnectOptions {
  enabled?: boolean;
  maxAttempts?: number;
  delayMs?: number;
}
