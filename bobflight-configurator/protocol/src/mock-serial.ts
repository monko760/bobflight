import { MockPortsModes } from "./ports-modes-mock";
/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 */

import { EventEmitter } from "events";
import { MockMotorBench } from "./bench-mock";
import { mockSensorReply } from "./sensor-mock";
import { MockReceiver } from "./receiver-mock";
import { MockOnboardBlackbox, type MockBlackboxCard } from "./blackbox-mock";
import { mockLoopStatusLines, mockLoopRateBidir, MockLoopRateSetting, type LoopRateMockScenario } from "./loop-rate-mock";
import { mockGyroHealthLines, mockGyroHealthForcesUnhealthy, type GyroHealthMockScenario } from "./gyro-health";
import { ARM_REFUSED_PREFIX, mockArmRefusal, mockArmSwitchEdge, mockLegacyArm, type ArmCliMockScenario, type MockArmGateState } from "./arm-gate";
import type { PortInfo } from "./types";
import {
  cloneDefaultSettingValues,
  formatFwFloat,
  isSettingsKey,
  parseCliFloat,
  validateSettingValue,
  type SettingsKey,
} from "./settings";
import { MockGyroNotch, type GyroNotchMockScenario } from "./gyro-notch-mock";
import { isGyroNotchKey } from "./gyro-notch";
import { MockRpmFilter, type RpmFilterMockScenario } from "./rpm-filter-mock";
import { MockMotorDirection, type MotorDirectionMockScenario } from "./motor-direction-mock";
import { isRpmFilterKey } from "./rpm-filter";
import { DEFAULTS_GROUP_KEYS, isDefaultsGroup } from "./defaults-scoped";
import { DEFAULTS_MOCK_ERROR_LINES, MOCK_BARE_DEFAULTS_REPLY, type DefaultsMockScenario } from "./defaults-scoped-mock";
import { STORAGE_SCOPE_V14, isBoardAlignmentCommand } from "./storage";
import { MockFailsafeSettings } from "./failsafe-mock";
import { MockBeaconSettings } from "./beacon-mock";
import { MockLevelTuning } from "./level-tuning-mock";
import { MockCrsfTelemetry } from "./crsf-telemetry-mock";
import { MockPidExtras } from "./pid-extras-mock";
import { MockProfiles } from "./profiles-mock";
import { MockAntigravityDmin } from "./antigravity-dmin-mock";
import { MockThrottleShaping, throttleShapingDefaultValue, formatThrottleShapingValue } from "./throttle-shaping-mock";
import { isThrottleShapingKey, scopeHasThrottleShaping } from "./throttle-shaping";
import { MockMotorOutputLimit } from "./motor-output-limit-mock";
import { scopeHasMotorOutputLimit, MOTOR_OUTPUT_LIMIT_DEFAULT } from "./motor-output-limit";
import { formatFw9g } from "./level-tuning-mock";
import { PID_EXTRAS_DEFAULTS, PID_EXTRAS_KEYS, isPidExtrasKey, profileSelectorFor, scopeHasProfiles, scopeHasAntigravityDmin, isAntigravityDminKey, ANTIGRAVITY_DMIN_DEFAULTS } from "./storage";
import { LEVEL_TUNING_KEYS } from "./storage";
import { DEFAULT_SETTING_VALUES } from "./settings";
import { restoreReplyFailed } from "./backup-restore";

/** Path prefix for MockSerial ports (enumerate + connect). */
export const MOCK_PORT_PATH = "mock://bobflight";

const PRODUCT = "BobFlight";
const VERSION = "0.1.0-skeleton";

/** FW `dshot_telem_status_name` tokens (R0c / PR #52). */
export type DshotTelemStatus =
  | "ok"
  | "crc_fail"
  | "invalid"
  | "timeout"
  | "stale"
  | "none";

export const DSHOT_TELEM_STATUSES: readonly DshotTelemStatus[] = [
  "ok",
  "crc_fail",
  "invalid",
  "timeout",
  "stale",
  "none",
] as const;

export interface MockSerialOptions {
  /** gyro_ok yes when true; default false (fail-closed). N2: `arm` never arms; see simulateArmSwitch. */
  gyroHealthy?: boolean;
  /** N2: simulated radio ARM switch position at connect (default off). */
  armSwitchOn?: boolean;
  /** N2: "check" (default, N2+ firmware: `status` has `arm_cli: check`, `arm` never arms) or "old-fc" (pre-N2: no key, `arm` really arms). */
  armCli?: ArmCliMockScenario;
  /** MCU bench board with no receiver: `arm` replies receiver-stale before gyro/failsafe (default false = host order). */
  receiverStale?: boolean;
  /** F2: saved settings failed to load (`settings_ok: no`, `arm` -> settings-not-loaded). Default false. */
  settingsLoadError?: boolean;
  failsafeActive?: boolean;
  boardId?: string;
  /** `storage` / export scope (default: current firmware). A scope without `profiles` models pre-P2 firmware: no profile commands. */
  scope?: string;
  /** Explicit simulation only; default output-unavailable mock stays fail closed. */
  benchReady?: boolean;
  /**
   * R0c smoke: optional per-motor telem overrides (1..4) when bidir is on.
   * Does not invent live eRPM; erpm is emitted only when status is `ok`.
   */
  dshotTelemByMotor?: Partial<Record<1 | 2 | 3 | 4, DshotTelemStatus>>;
  /** `status` loop-rate keys; default "missing" (older FC: no loop_target_hz/actual/overruns). */
  loopRateScenario?: LoopRateMockScenario;
  /** `status` gyro_health / gyro_sat_count; default "missing" (older FC). Non-ok health forces gyro_ok: no. */
  gyroHealthScenario?: GyroHealthMockScenario;
  /**
   * Onboard Blackbox simulation (firmware status api 2). Default "none" keeps
   * the honest "no physical SD card" reply; "ok"/"slow" are explicit sims.
   */
  blackboxCard?: MockBlackboxCard;
  /** Manual gyro notches (schema 8): off (default) | ok | above-nyquist | invalid | old-fc. */
  gyroNotchScenario?: GyroNotchMockScenario;
  /** Scoped defaults (D1) reply: "ok" (default, frozen FW shape) or a fixture error/malformed scenario. */
  defaultsScenario?: DefaultsMockScenario;
  /** RPM notch filter (schema 9): off (default) | ok | bidir-off | erpm-unavailable | trimmed-1k | old-fc | off-erpm-live. */
  rpmFilterScenario?: RpmFilterMockScenario;
  /** motor_direction (schema 10): props-out (default) | props-in | refused-armed | refused-motor-test | unknown-token | old-fc. */
  motorDirectionScenario?: MotorDirectionMockScenario;
}

/**
 * In-process serial that speaks the exact BobFlight FW CLI contract
 * (source: bobflight-firmware/src/drivers/cli.c + flight/config.c).
 */
export class MockSerial extends EventEmitter {
  readonly path: string;
  readonly baudRate: number;
  isOpen = false;

  private lineBuf = "";
  private bench: MockMotorBench;
  private modesPorts = new MockPortsModes();
  private receiver = new MockReceiver();
  private blackbox: MockOnboardBlackbox;
  private armed = false;
  /** N2: simulated radio ARM switch; the only way this mock arms, as on the FC. */
  private armSwitchOn: boolean;
  private readonly armCli: ArmCliMockScenario;
  private readonly receiverStaleArm: boolean;
  private readonly settingsLoadError: boolean;
  private rebootRequested = false;
  /** R0c RAM-only bidir flag (default off). */
  private dshotBidir = false;
  /** Optional telem overrides when bidir on (smoke fixtures). */
  private readonly telemByMotor: Partial<Record<1 | 2 | 3 | 4, DshotTelemStatus>>;
  private loopRateScenario: LoopRateMockScenario;
  private gyroHealthScenario: GyroHealthMockScenario;
  /** `get/set loop_rate_hz` + `loop_rate`, derived from loopRateScenario (missing = older FC). */
  private readonly loopRateSetting = new MockLoopRateSetting(() => this.loopRateScenario);
  /** `get/set gyro_notch*` + `filters` (schema 8 notches; old-fc = older firmware). */
  private readonly gyroNotch: MockGyroNotch;
  /** `get/set rpm_filter_* / motor_poles` + `rpm_filter` (schema 9; old-fc = older firmware). */
  private readonly rpmFilter: MockRpmFilter;
  private readonly rpmFilterScenario: RpmFilterMockScenario | undefined;
  /** `get/set motor_direction` + `mixer` (schema 10; old-fc = older firmware). */
  private readonly motorDirection: MockMotorDirection;
  /** N4 failsafe settings (schema 14, scope ...,failsafe). */
  private readonly failsafeSettings = new MockFailsafeSettings();
  /** N8 DShot beacon settings (schema 14, scope ...,failsafe,beacon). */
  private readonly beaconSettings = new MockBeaconSettings();
  private readonly levelTuning = new MockLevelTuning();
  /** N9 CRSF telemetry (schema 14, scope ...,level_tuning,crsf_telemetry). */
  private readonly crsfTelemetry = new MockCrsfTelemetry();
  /** N12 PID extras (schema 14, scope ...,crsf_telemetry,pid_extras). */
  private readonly pidExtras = new MockPidExtras();
  /** P3 Anti-Gravity and D-Min (schema 14, scope ...,profiles,antigravity_dmin). Live = active PID profile. */
  private readonly antigravityDmin = new MockAntigravityDmin();
  /** P4 throttle shaping (schema 14, scope ...,antigravity_dmin,throttle_shaping). Live = active rate profile. */
  private readonly throttleShaping = new MockThrottleShaping();
  /** P5 motor output limit (schema 14, scope ...,throttle_shaping,motor_output_limit). Live = active PID profile. */
  private readonly motorOutputLimit = new MockMotorOutputLimit();
  /** P2 PID and rate profiles (schema 14, scope ...,pid_extras,profiles). The live values stay in settings / pidExtras. */
  private readonly profiles = new MockProfiles({
    read: (k) => (k === 'motor_output_limit' ? this.motorOutputLimit.value() : isThrottleShapingKey(k) ? this.throttleShaping.value(k) : isAntigravityDminKey(k) ? this.antigravityDmin.value(k) : isPidExtrasKey(k) ? this.pidExtras.value(k) : this.settings[k as SettingsKey]),
    write: (k, v) => { if (k === 'motor_output_limit') this.motorOutputLimit.setValue(v); else if (isThrottleShapingKey(k)) this.throttleShaping.setValue(k, v); else if (isAntigravityDminKey(k)) this.antigravityDmin.setValue(k, v); else if (isPidExtrasKey(k)) this.pidExtras.setValue(k, v); else this.settings[k as SettingsKey] = v; },
    defaultValue: (k) => (k === 'motor_output_limit' ? MOTOR_OUTPUT_LIMIT_DEFAULT : isThrottleShapingKey(k) ? throttleShapingDefaultValue(k) : isAntigravityDminKey(k) ? ANTIGRAVITY_DMIN_DEFAULTS[k] : isPidExtrasKey(k) ? PID_EXTRAS_DEFAULTS[k] : DEFAULT_SETTING_VALUES[k as SettingsKey]),
    format: (k, v) => (k === 'motor_output_limit' ? String(Math.round(v)) : isThrottleShapingKey(k) ? formatThrottleShapingValue(k, v) : isAntigravityDminKey(k) || isPidExtrasKey(k) ? formatFw9g(v) : formatFwFloat(v)),
  });
  private readonly scopeText: string;
  private scope(): string { return this.scopeText; }
  /** dshot_bidir after power-up (RAM-only): the RPM scenario's when one is given, else the loop-rate scenario's. */
  private bootBidir(): boolean {
    return this.rpmFilterScenario !== undefined ? MockRpmFilter.scenarioBidir(this.rpmFilterScenario) : mockLoopRateBidir(this.loopRateScenario);
  }
  /** Numeric store mirroring bf_config_t floats. */
  private settings: Record<SettingsKey, number>;
  /** Mock RAM storage (host_sim: not physical flash). */
  private storageState: "saved" | "dirty" = "saved";
  private storageGeneration = 1;
  private dshotKbps: 300 | 600 = 300;
  private align = { roll: 0, pitch: 0, yaw: 0 };
  private power = { voltage_scale: 11, current_mv_per_amp: 0, current_offset_mv: 0, cells: 4, warning_cell_v: 3.5, critical_cell_v: 3.3, capacity_mah: 1300 };
  private readonly opts: Required<
    Pick<MockSerialOptions, "gyroHealthy" | "failsafeActive" | "boardId">
  >;
  /** Scoped defaults scenario (tests may switch it between commands). */
  defaultsScenario: DefaultsMockScenario;

  constructor(
    path: string = MOCK_PORT_PATH,
    baudRate = 115200,
    opts: MockSerialOptions = {}
  ) {
    super();
    this.armSwitchOn = opts.armSwitchOn ?? false;
    this.armCli = opts.armCli ?? "check";
    this.receiverStaleArm = opts.receiverStale ?? false;
    this.settingsLoadError = opts.settingsLoadError ?? false;
    this.bench = new MockMotorBench(opts.benchReady ?? false);
    this.path = path;
    this.baudRate = baudRate;
    this.opts = {
      gyroHealthy: opts.gyroHealthy ?? false,
      failsafeActive: opts.failsafeActive ?? false,
      boardId: opts.boardId ?? "mock-board",
    };
    this.defaultsScenario = opts.defaultsScenario ?? "ok";
    this.telemByMotor = { ...(opts.dshotTelemByMotor ?? {}) };
    this.loopRateScenario = opts.loopRateScenario ?? "missing";
    this.gyroHealthScenario = opts.gyroHealthScenario ?? "missing";
    this.scopeText = opts.scope ?? STORAGE_SCOPE_V14;
    this.blackbox = new MockOnboardBlackbox(opts.blackboxCard ?? "none");
    this.gyroNotch = new MockGyroNotch(opts.gyroNotchScenario ?? "off");
    // The RPM mock reads this transport's dshot_bidir, so the report and `get dshot_bidir` never disagree.
    this.rpmFilter = new MockRpmFilter(opts.rpmFilterScenario ?? "off", () => this.dshotBidir);
    this.rpmFilterScenario = opts.rpmFilterScenario;
    this.motorDirection = new MockMotorDirection(opts.motorDirectionScenario ?? "props-out");
    this.modesPorts.reset();
    this.dshotBidir = this.bootBidir();
    this.settings = cloneDefaultSettingValues();
    this.storageState = "saved";
    this.storageGeneration = 1;
    this.dshotKbps = 300;
    this.align = { roll: 0, pitch: 0, yaw: 0 };
    this.power = { voltage_scale: 11, current_mv_per_amp: 0, current_offset_mv: 0, cells: 4, warning_cell_v: 3.5, critical_cell_v: 3.3, capacity_mah: 1300 };
  }

  private markDirty(): void { this.storageState = "dirty"; }

  private storageReply(): string {
    return [
      "storage_api: 1", "backend: host_sim", "schema: 14", `state: ${this.storageState}`, `dirty: ${this.storageState === "dirty" ? 1 : 0}`,
      `generation: ${this.storageGeneration}`, "last_error: none", `scope: ${this.scope()}`,
      `armed: ${this.armed ? 1 : 0}`, `bench_active: ${this.bench.active ? 1 : 0}`, "calibration_active: 0",
      "flight_enabled: 0", "accel_cal_saved: no", "stored_schema: 14", "storage_end: 1",
    ].join("\r\n") + "\r\n";
  }

  private powerReply(): string {
    const p = this.power;
    return [
      "power_api: 1", "valid: 1", "present: 1", "current_valid: 0", "consumption_valid: 0",
      "voltage: 16.400", "amps: 0.000", "consumed_mah: 0.000", "warning: ok",
      `voltage_scale: ${p.voltage_scale}`, `current_mv_per_amp: ${p.current_mv_per_amp}`, `current_offset_mv: ${p.current_offset_mv}`,
      `cells: ${p.cells}`, `warning_cell_v: ${p.warning_cell_v.toFixed(3)}`, `critical_cell_v: ${p.critical_cell_v.toFixed(3)}`,
      `capacity_mah: ${p.capacity_mah}`, "raw_voltage: 1830", "raw_current: 0", "persistence: host_sim", "power_end: 1",
    ].join("\r\n") + "\r\n";
  }

  /** Schema 14 `diff all` / `dump all` in the firmware export shape. Mock has no RX UART, so receiver_uart is omitted. */
  private configExport(full: boolean): string {
    const board = this.opts.boardId;
    const lines = [
      "# bobflight_config: 1",
      "# schema: 14",
      `# board: ${board}`,
      `# firmware: ${VERSION}`,
      `# kind: ${full ? "dump" : "diff"}`,
      "# mode_count: 8",
      `# scope: ${this.scope()}`,
      "# excludes: gyro_calibration",
      "# accel_calibrated: no",
      "# accel_bias: 0 0 0",
      "# accel_scale: 1 1 1",
      "# accel_storage: not-calibrated",
      "# calibration_restore: metadata-only-recalibrate-if-flash-lost",
    ];
    const p = this.power;
    const powerDefault = p.voltage_scale === 11 && p.current_mv_per_amp === 0 && p.current_offset_mv === 0 && p.cells === 4 && p.warning_cell_v === 3.5 && p.critical_cell_v === 3.3 && p.capacity_mah === 1300;
    if (full || !powerDefault) lines.push(`power_config ${p.voltage_scale} ${p.current_mv_per_amp} ${p.current_offset_mv} ${p.cells} ${p.warning_cell_v} ${p.critical_cell_v} ${p.capacity_mah}`);
    if (full || this.dshotKbps !== 300) lines.push(`dshot ${this.dshotKbps}`);
    const settingValue = (key: SettingsKey): number => {
      if (isGyroNotchKey(key) && this.gyroNotch.supported) return Number(this.gyroNotch.snapshot()[key]);
      if (isRpmFilterKey(key) && this.rpmFilter.supported) return Number(this.rpmFilter.snapshot()[key]);
      return this.settings[key];
    };
    const settingDefault = (key: SettingsKey): number => DEFAULT_SETTING_VALUES[key];
    const ordered: SettingsKey[] = [
      "rate_max_roll", "rate_max_pitch", "rate_max_yaw",
      "pid_roll_p", "pid_roll_i", "pid_roll_d", "pid_pitch_p", "pid_pitch_i", "pid_pitch_d", "pid_yaw_p", "pid_yaw_i", "pid_yaw_d",
      "min_throttle", "airmode", "gyro_lpf_hz", "dterm_lpf_hz",
      "gyro_notch1_cutoff_hz", "gyro_notch1_hz", "gyro_notch2_cutoff_hz", "gyro_notch2_hz",
      "rpm_filter_harmonics", "rpm_filter_min_hz", "rpm_filter_q_x100", "motor_poles",
      "rate_center_roll", "rate_center_pitch", "rate_center_yaw", "rate_expo_roll", "rate_expo_pitch", "rate_expo_yaw",
    ];
    const profiles = scopeHasProfiles(this.scope());
    for (const key of ordered) {
      if (profiles && profileSelectorFor(key)) continue; // listed per profile below
      if ((isGyroNotchKey(key) && !this.gyroNotch.supported) || (isRpmFilterKey(key) && !this.rpmFilter.supported)) continue;
      const value = settingValue(key);
      if (full || value !== settingDefault(key)) lines.push(`set ${key} ${formatFwFloat(value)}`);
    }
    /* N4 failsafe settings: dump lists all four; diff only non-default ones. */
    {
      const fs = this.failsafeSettings;
      if (full || !fs.isDefault("failsafe_procedure")) lines.push(`set failsafe_procedure ${fs.exportValue("failsafe_procedure")}`);
      for (const k of ["failsafe_delay_ms", "failsafe_off_delay_ms", "failsafe_throttle"] as const) {
        if (full || !fs.isDefault(k)) lines.push(`set ${k} ${fs.exportValue(k)}`);
      }
    }
    /* N8 DShot beacon settings: dump lists all three; diff only non-default ones. */
    {
      const bc = this.beaconSettings;
      for (const k of ["dshot_beacon_tone", "dshot_beacon_rx_lost", "dshot_beacon_rx_set"] as const) {
        if (full || !bc.isDefault(k)) lines.push(`set ${k} ${bc.exportValue(k)}`);
      }
    }
    /* N7 Angle/Horizon tuning: dump lists all four; diff only non-default ones. */
    {
      const lt = this.levelTuning;
      for (const k of LEVEL_TUNING_KEYS) {
        if (full || !lt.isDefault(k)) lines.push(`set ${k} ${lt.exportValue(k)}`);
      }
    }
    /* N9 CRSF telemetry: dump lists it; diff only when disabled (default 1). */
    if (full || !this.crsfTelemetry.isDefault()) lines.push(`set crsf_telemetry ${this.crsfTelemetry.value()}`);
    /* N12 PID extras: dump lists all seven; diff only non-default ones. */
    for (const k of profiles ? [] : PID_EXTRAS_KEYS) {
      if (full || !this.pidExtras.isDefault(k)) lines.push(`set ${k} ${this.pidExtras.exportValue(k)}`);
    }
    if (this.motorDirection.supported) {
      const dir = this.motorDirection.value() ?? "props-out";
      if (full || dir !== "props-out") lines.push(`set motor_direction ${dir}`);
    }
    for (const axis of ["roll", "pitch", "yaw"] as const) {
      if (full || this.align[axis] !== 0) lines.push(`set align_board_${axis} ${this.align[axis]}`);
    }
    const loop = this.loopRateSetting.current();
    if (loop && (full || loop !== "4000")) lines.push(`set loop_rate_hz ${loop}`);
    const map = this.receiver.currentMap();
    if (full || map !== "AETR") lines.push(`receiver_map ${map}`);
    const modes = this.modesPorts.snapshot();
    if (full || modes.mode !== "angle") lines.push(`control_mode ${modes.mode}`);
    if (full) lines.push("control_source manual");
    const defaults = ["ARM,1,1,1751,2100", "ANGLE,1,2,900,2100", "ACRO,0,2,900,2100", "HORIZON,0,2,900,2100", "BEEPER,0,1,1700,2100", "PREARM,0,1,1700,2100", "AIRMODE,0,1,1700,2100", "FAILSAFE,0,1,1700,2100"];
    modes.rows.forEach((row, i) => {
      const parts = row.split(",");
      const cmd = `mode_range ${parts[0]} ${parts[1]} ${parts[2]} ${parts[3]} ${parts[4]}`;
      const baseline = defaults[i];
      const current = `${parts[0]},${parts[1]},${parts[2]},${parts[3]},${parts[4]}`;
      if (full || current !== baseline) lines.push(cmd);
    });
    /* P2: all six profiles, then the active selectors, as the last block. */
    /* P3 keys are listed only when the scope advertises antigravity_dmin (pre-P3 firmware has none). */
    if (profiles) lines.push(...this.profiles.exportLines(full).filter((l) => (scopeHasAntigravityDmin(this.scope()) || !/^set (?:antigravity_|d_min_)/.test(l)) && (scopeHasThrottleShaping(this.scope()) || !/^set throttle_/.test(l)) && (scopeHasMotorOutputLimit(this.scope()) || !/^set motor_output_limit /.test(l))));
    lines.push("# config_end: 1");
    return lines.join("\r\n") + "\r\n";
  }

  static list(): Promise<PortInfo[]> {
    return Promise.resolve([
      {
        path: MOCK_PORT_PATH,
        manufacturer: "BobFlight",
        friendlyName: "BobFlight Mock CDC (outputs unavailable)",
        serialNumber: "MOCK-001",
      },
      { path: "mock://bobflight-bench", manufacturer: "BobFlight", friendlyName: "Motor bench demo — SIMULATED", serialNumber: "MOCK-BENCH" },
      { path: "mock://bobflight-sd", manufacturer: "BobFlight", friendlyName: "Onboard Blackbox SD card demo — SIMULATED", serialNumber: "MOCK-SD" },
      { path: "mock://bobflight-sd-slow", manufacturer: "BobFlight", friendlyName: "Onboard Blackbox slow SD card demo (auto-lowered rate) — SIMULATED", serialNumber: "MOCK-SD-SLOW" },
      { path: "mock://bobflight-sd-api1", manufacturer: "BobFlight", friendlyName: "Onboard Blackbox older firmware (api 1) demo — SIMULATED", serialNumber: "MOCK-SD-API1" },
      { path: "mock://bobflight-notch-ok", manufacturer: "BobFlight", friendlyName: "Gyro notch active (200 Hz) demo — SIMULATED", serialNumber: "MOCK-NOTCH-OK" },
      { path: "mock://bobflight-notch-nyquist", manufacturer: "BobFlight", friendlyName: "Gyro notch above Nyquist (600 Hz at 1 kHz loop) demo — SIMULATED", serialNumber: "MOCK-NOTCH-NYQ" },
      { path: "mock://bobflight-notch-invalid", manufacturer: "BobFlight", friendlyName: "Gyro notch reported invalid demo — SIMULATED", serialNumber: "MOCK-NOTCH-INV" },
      { path: "mock://bobflight-notch-old", manufacturer: "BobFlight", friendlyName: "Older firmware without gyro notches demo — SIMULATED", serialNumber: "MOCK-NOTCH-OLD" },
      { path: "mock://bobflight-rpm-ok", manufacturer: "BobFlight", friendlyName: "RPM filter tracking 4 motors demo — SIMULATED", serialNumber: "MOCK-RPM-OK" },
      { path: "mock://bobflight-rpm-bidir-off", manufacturer: "BobFlight", friendlyName: "RPM filter with bidir DShot off demo — SIMULATED", serialNumber: "MOCK-RPM-BIDIR" },
      { path: "mock://bobflight-rpm-no-erpm", manufacturer: "BobFlight", friendlyName: "RPM filter without eRPM telemetry demo — SIMULATED", serialNumber: "MOCK-RPM-NOERPM" },
      { path: "mock://bobflight-rpm-1k", manufacturer: "BobFlight", friendlyName: "RPM filter trimmed to 1 harmonic at 1 kHz demo — SIMULATED", serialNumber: "MOCK-RPM-1K" },
      { path: "mock://bobflight-rpm-old", manufacturer: "BobFlight", friendlyName: "Older firmware without RPM filter demo — SIMULATED", serialNumber: "MOCK-RPM-OLD" },
    ]);
  }

  private armGateState(): MockArmGateState {
    return { armed: this.armed, benchActive: this.bench.active, gyroOk: this.gyroOk(), failsafeActive: this.opts.failsafeActive, armSwitchOn: this.armSwitchOn, receiverStale: this.receiverStaleArm, settingsLoadError: this.settingsLoadError };
  }

  /**
   * N2 test hook: move the simulated radio ARM switch. Like the FC, only an
   * off-to-on edge arms, and only when the gate passes; off disarms.
   * Returns the armed state afterwards.
   */
  simulateArmSwitch(on: boolean): boolean {
    this.armed = mockArmSwitchEdge(this.armGateState(), on);
    this.armSwitchOn = on;
    return this.armed;
  }

  open(): Promise<void> {
    if (this.isOpen) return Promise.resolve();
    this.isOpen = true;
    this.lineBuf = "";
    this.bench.reset();
    this.armed = false;
    this.rebootRequested = false;
    // Fresh session: reset settings store to defaults (disconnect reset).
    this.modesPorts.reset();
    this.settings = cloneDefaultSettingValues();
    this.pidExtras.reset();
    this.antigravityDmin.reset();
    this.throttleShaping.reset();
    this.motorOutputLimit.reset();
    this.profiles.reset();
    this.storageState = "saved";
    this.dshotKbps = 300;
    this.align = { roll: 0, pitch: 0, yaw: 0 };
    this.power = { voltage_scale: 11, current_mv_per_amp: 0, current_offset_mv: 0, cells: 4, warning_cell_v: 3.5, critical_cell_v: 3.3, capacity_mah: 1300 };
    this.receiver.reset();
    // cli_init banner — exact contract
    // Defer past attachPort() in BobFlightCliClient.connect (macrotask).
    setTimeout(() => {
      if (!this.isOpen) return;
      this.emitData(`\r\n${PRODUCT} ${VERSION} ready\r\n`);
    }, 0);
    return Promise.resolve();
  }

  close(): Promise<void> {
    if (!this.isOpen) return Promise.resolve();
    this.isOpen = false;
    this.bench.disconnect();
    this.emit("close");
    return Promise.resolve();
  }

  write(data: string | Buffer, encoding?: BufferEncoding): boolean {
    if (!this.isOpen) {
      this.emit("error", new Error("MockSerial is not open"));
      return false;
    }
    const text =
      typeof data === "string"
        ? data
        : data.toString(encoding ?? "utf8");
    for (const ch of text) {
      if (ch === "\n" || ch === "\r") {
        const line = this.lineBuf;
        this.lineBuf = "";
        this.handleLine(line);
      } else {
        this.lineBuf += ch;
      }
    }
    return true;
  }

  /** `defaults <group>`: resets only that group's keys (no save), then answers in the frozen FW shape. */
  private scopedDefaults(group: string): string {
    const scenario = this.defaultsScenario;
    // Same order as FW cmd_defaults: armed, bench, calibration, then the group checks.
    if (this.armed) return `${DEFAULTS_MOCK_ERROR_LINES.armed}\r\n`;
    if (this.bench.active) return `${DEFAULTS_MOCK_ERROR_LINES.bench_active}\r\n`;
    if (group === "") return MOCK_BARE_DEFAULTS_REPLY;
    if (!isDefaultsGroup(group)) return `${DEFAULTS_MOCK_ERROR_LINES.unknown_group}\r\n`;
    if (scenario === "unsupported") return "unknown — try help\r\n";
    if (DEFAULTS_MOCK_ERROR_LINES[scenario] !== undefined) return `${DEFAULTS_MOCK_ERROR_LINES[scenario]}\r\n`;
    const defaults = cloneDefaultSettingValues();
    if (group === "filters") { this.gyroNotch.defaults(); this.rpmFilter.defaultsFilterKeys(); }
    /* P4: defaults rates also resets the active rate profile's throttle shaping keys (not listed in the reply). */
    if (group === "rates" && scopeHasThrottleShaping(this.scope())) this.throttleShaping.defaults();
    /* P5: defaults pid also resets the active PID profile's motor_output_limit (not listed in the reply). */
    if (group === "pid" && scopeHasMotorOutputLimit(this.scope())) this.motorOutputLimit.defaults();
    for (const k of DEFAULTS_GROUP_KEYS[group]) if (k in this.settings) this.settings[k] = defaults[k];
    const value = (k: SettingsKey) => (isGyroNotchKey(k) || isRpmFilterKey(k)) ? formatFwFloat(defaults[k]) : formatFwFloat(this.settings[k]);
    const keys = DEFAULTS_GROUP_KEYS[group].map((k) => `defaults_key: ${k}=${value(k)}\r\n`);
    const head = `defaults_group: ${group}\r\n`;
    if (scenario === "missing_end") return head + keys.join("");
    if (scenario === "count_mismatch") return head + keys.slice(0, -1).join("") + `defaults_end: ${group} ${keys.length}\r\n`;
    if (scenario === "group_mismatch") return `defaults_group: ${group === "pid" ? "rates" : "pid"}\r\n` + keys.join("") + `defaults_end: ${group} ${keys.length}\r\n`;
    return head + keys.join("") + `defaults_end: ${group} ${keys.length}\r\n`;
  }

  /** FW contract: any non-ok gyro_health also makes gyro_ok no (and refuses arm). */
  private gyroOk(): boolean {
    return this.opts.gyroHealthy && !mockGyroHealthForcesUnhealthy(this.gyroHealthScenario);
  }

  private emitData(s: string): void {
    this.emit("data", Buffer.from(s, "utf8"));
  }

  private handleLine(raw: string): void {
    let line = raw;
    while (line.startsWith(" ") || line.startsWith("\t")) {
      line = line.slice(1);
    }
    while (
      line.endsWith(" ") ||
      line.endsWith("\r") ||
      line.endsWith("\n")
    ) {
      line = line.slice(0, -1);
    }
    if (line.length === 0) return;
    if(line === "bl" || line === "bl discard"){this.emitData("bl unavailable: mock transport has no ROM bootloader\r\n");return;}
    if(line === "storage"){this.emitData(this.storageReply());return;}
    if(line === "diff all" || line === "diff"){this.emitData(this.configExport(false));return;}
    if(line === "dump all" || line === "dump"){this.emitData(this.configExport(true));return;}
    if(line === "dshot"){this.emitData(`dshot: ${this.dshotKbps} kbps\r\n`);return;}
    if(line === "dshot 300" || line === "dshot 600"){
      if(this.armed||this.bench.active){this.emitData("dshot speed refused (300 or 600, disarmed, bench stopped only)\r\n");return;}
      this.dshotKbps = line === "dshot 600" ? 600 : 300; this.markDirty();
      this.emitData(`dshot: switched to ${this.dshotKbps} kbps\r\n`);return;
    }
    if(line.startsWith("power_config ")){
      if(this.armed||this.bench.active){this.emitData("power_config refused: stop motors and disarm\r\n");return;}
      const v=line.slice(13).trim().split(/\s+/).map(Number);
      if(v.length!==7||v.some(x=>!Number.isFinite(x))){this.emitData("power_config refused: invalid values\r\n");return;}
      this.power={voltage_scale:v[0],current_mv_per_amp:v[1],current_offset_mv:v[2],cells:v[3],warning_cell_v:v[4],critical_cell_v:v[5],capacity_mah:v[6]};
      this.markDirty(); this.emitData(this.powerReply());return;
    }
    if(line === "power"){this.emitData(this.powerReply());return;}
    {const align=/^(get|set) align_board_(roll|pitch|yaw)(?: (-?(?:0|[1-9]\d{0,2})))?$/.exec(line);
      if(align){
        if(!isBoardAlignmentCommand(line) && line.startsWith("set ")){this.emitData("set failed: alignment must be whole degrees -180..180\r\n");return;}
        const axis=align[2] as "roll"|"pitch"|"yaw";
        if(align[1]==="get"){this.emitData(`align_board_${axis}=${this.align[axis]}\r\n`);return;}
        if(this.armed){this.emitData("set failed: armed\r\n");return;}
        this.align[axis]=Number(align[3]); this.markDirty();
        this.emitData(`ok align_board_${axis}=${this.align[axis]}\r\n`);return;
      }
    }
    if(line === "pid_diag" || line.startsWith("pid_diag ")){this.emitData("pid_diag_available: no\r\nreason: mock-no-hardware\r\nmotor_output: disabled\r\npid_diag_end: 1\r\n");return;}
    {const bb=this.blackbox.handle(line,this.armed);if(bb!==null){this.emitData(bb);return;}}
    if(line.startsWith("sd read")){this.emitData("sd_data_error: unavailable-mock\r\nsd_data_end: 1\r\n");return;}
    if(line === "sd probe" || line === "sd status" || line === "sd cancel"){this.emitData("sd_state: unavailable-mock\r\nsd_write_enabled: no\r\nsd_end: 1\r\n");return;}
    if(line === "timing_profile" || line === "timing_profile start" || line === "timing_profile stop"){
      const reply="timing_profile_available: no\r\ntiming_profile_refused: mock-no-hardware\r\ntiming_profile_end: 1\r\n";
      this.emitData(reply);return;
    }
    if(line === "timing"){this.emitData("timing_available: no\r\ntimebase: mock-no-hardware\r\ntiming_end: 1\r\n");return;}
    {const lr=this.loopRateSetting.handle(line,this.armed);if(lr!==null){if(line.startsWith("set ")&&!restoreReplyFailed(lr))this.markDirty();this.emitData(lr);return;}}
    {const gn=this.gyroNotch.handle(line,this.armed);if(gn!==null){if(line.startsWith("set ")&&!restoreReplyFailed(gn))this.markDirty();this.emitData(gn);return;}}
    {const rf=this.rpmFilter.handle(line,this.armed);if(rf!==null){if(line.startsWith("set ")&&!restoreReplyFailed(rf))this.markDirty();this.emitData(rf);return;}}
    {const fs=this.failsafeSettings.handle(line,this.armed);if(fs!==null){if(line.startsWith("set ")&&!restoreReplyFailed(fs))this.markDirty();this.emitData(fs);return;}}
    {const bc=this.beaconSettings.handle(line,this.armed,this.bench.active);if(bc!==null){if(line.startsWith("set ")&&!restoreReplyFailed(bc))this.markDirty();this.emitData(bc);return;}}
    {const lt=this.levelTuning.handle(line,this.armed,this.bench.active);if(lt!==null){if(line.startsWith("set ")&&!restoreReplyFailed(lt))this.markDirty();this.emitData(lt);return;}}
    {const ct=this.crsfTelemetry.handle(line,this.armed,this.bench.active);if(ct!==null){if(line.startsWith("set ")&&!restoreReplyFailed(ct))this.markDirty();this.emitData(ct);return;}}
    if(scopeHasMotorOutputLimit(this.scope())){const mo=this.motorOutputLimit.handle(line,this.armed,this.bench.active);if(mo!==null){if(line.startsWith("set ")&&!restoreReplyFailed(mo))this.markDirty();this.emitData(mo);return;}}
    if(scopeHasThrottleShaping(this.scope())){const ts=this.throttleShaping.handle(line,this.armed,this.bench.active);if(ts!==null){if(line.startsWith("set ")&&!restoreReplyFailed(ts))this.markDirty();this.emitData(ts);return;}}
    if(scopeHasAntigravityDmin(this.scope())){const ag=this.antigravityDmin.handle(line,this.armed,this.bench.active);if(ag!==null){if(line.startsWith("set ")&&!restoreReplyFailed(ag))this.markDirty();this.emitData(ag);return;}}
    {const pe=this.pidExtras.handle(line,this.armed,this.bench.active);if(pe!==null){if(line.startsWith("set ")&&!restoreReplyFailed(pe))this.markDirty();this.emitData(pe);return;}}
    if(scopeHasProfiles(this.scope())){const pf=this.profiles.handle(line,this.armed,this.bench.active);if(pf!==null){if(line.startsWith("set ")&&!restoreReplyFailed(pf))this.markDirty();this.emitData(pf);return;}}
    {const md=this.motorDirection.handle(line,this.armed,this.bench.active);if(md!==null){if(line.startsWith("set ")&&!restoreReplyFailed(md))this.markDirty();this.emitData(md);return;}}
    const pm = this.modesPorts.handle(line,this.armed,this.bench.active);
    if(pm!==null){if(/^(mode_range |control_)/.test(line)&&!restoreReplyFailed(pm))this.markDirty();this.emitData(pm);return;}
    const sensorReply = mockSensorReply(line, this.armed);
    if (sensorReply !== null) { this.emitData(sensorReply); return; }
    const benchReply = this.bench.handle(line, this.armed);
    if (line==="reboot") this.receiver.reset();
    const receiverReply = this.receiver.handle(line,this.armed,this.bench.active);
    if(receiverReply!==null) { if(line.startsWith("receiver_map ")&&!restoreReplyFailed(receiverReply))this.markDirty(); this.emitData(receiverReply.includes("receiver_end: 1") ? receiverReply.replace("receiver_end: 1", this.crsfTelemetry.receiverLines().join("\r\n") + "\r\nreceiver_end: 1") : receiverReply);return; }
    if (benchReply !== null) { this.emitData(benchReply); return; }

    if (line === "help") {
      this.emitData(
        "BobFlight CLI\r\n" + this.bench.help +
          "  help     - this text\r\n" +
          "  version  - firmware version\r\n" +
          "  status   - MCU, loops, arm, gyro, board\r\n" +
          (this.armCli === "check" ? "  arm      - arm check only: prints the first blocking check (arming needs the radio ARM switch)\r\n" : "  arm      - attempt arm (refuses if gyro unhealthy)\r\n") +
          "  disarm   - disarm\r\n" +
          "  reboot   - soft reset (host: exit loop flag)\r\n" +
          "  get      - get <key>\r\n" +
          "  set      - set <key> <value>\r\n" +
          "  save     - persist settings\r\n" +
          "  defaults pid|rates|filters - restore one group's defaults (not auto-saved)\r\n"
      );
    } else if (line === "version") {
      this.emitData(`${PRODUCT} ${VERSION}\r\n`);
    } else if (line === "status") {
      const gyroOk = this.gyroOk() ? "yes" : "no";
      const arm = this.armed ? "armed" : "disarmed";
      const failsafe = this.opts.failsafeActive ? "ACTIVE" : "ok";
      this.emitData(
        `board: ${this.opts.boardId}\r\n` +
          `ir: dummy\r\n` +
          `mcu: mock hse_mhz=8\r\n` +
          `gyro_ok: ${gyroOk}\r\n` +
          mockGyroHealthLines(this.gyroHealthScenario).map((l) => `${l}\r\n`).join("") +
          `gyro_bind: mock\r\n` +
          `dshot_bound: ${this.bench.ready ? "4/4" : "0/4"}\r\n` +
          `motor_output: ${this.bench.ready ? "DShot300 ready" : "unavailable"}\r\n` +
          `rx: none unbound\r\n` +
          `mmio: ${this.bench.ready ? "allowed (simulated)" : "denied"}\r\n` +
          `arm: ${arm}\r\n` +
          (this.armCli === "check" ? "arm_cli: check\r\n" : "") +
          `failsafe: ${failsafe}\r\n` +
          (this.armCli === "check" ? `settings_ok: ${this.settingsLoadError ? "no" : "yes"}\r\n` : "") +
          mockLoopStatusLines(this.loopRateScenario).map((l) => `${l}\r\n`).join("")
      );
    } else if (line === "arm") {
      if (this.armCli === "old-fc") {
        // Pre-N2 firmware really arms on `arm` (why the Configurator never sends it there).
        const r = mockLegacyArm(this.armGateState());
        this.armed = r.armed;
        this.emitData(`${r.reply}\r\n`);
      } else {
        // N2 (FW tasks.c arm_cli_refusal): same gate as the ARM switch; never arms.
        this.emitData(`${ARM_REFUSED_PREFIX}${mockArmRefusal(this.armGateState())}\r\n`);
      }
    } else if (line === "disarm") {
      this.armed = false;
      this.emitData("disarmed\r\n");
    } else if (line === "reboot") {
      this.emitData("reboot...\r\n");
      this.rebootRequested = true;
      { const next = this.loopRateSetting.reboot(); if (next) this.loopRateScenario = next; this.dshotBidir = this.bootBidir(); }
      queueMicrotask(() => {
        void this.close();
      });
    } else if (line === "save") {
      // Mock always succeeds (in-memory ack). The loop-rate value booted next is the saved one.
      this.loopRateSetting.save();
      this.storageState = "saved";
      this.storageGeneration++;
      this.emitData("saved\r\n");
    } else if (line === "defaults" || line.startsWith("defaults ")) {
      // D1 scoped defaults (frozen FW shape; see defaults-scoped.ts). Bare `defaults` -> group_required.
      const reply = this.scopedDefaults(line === "defaults" ? "" : line.slice(9).trim());
      if (!restoreReplyFailed(reply) && line.startsWith("defaults ")) this.markDirty();
      this.emitData(reply);
    } else if (line.startsWith("get ") || line === "get") {
      const key = line === "get" ? "" : line.slice(4).trim();
      // R0c: M1–M4 first-class (FW PR #52). Wire:
      //   get erpm_mN → erpm_mN=<n> if telem OK else erpm_mN=none
      //   get dshot_telem_mN → ok|crc_fail|invalid|timeout|stale|none
      const erpmMotor = /^erpm_m([1-4])$/.exec(key);
      if (erpmMotor) {
        const m = Number(erpmMotor[1]) as 1 | 2 | 3 | 4;
        const st = this.r0cTelemStatus(m);
        if (st === "ok") {
          // Deterministic mock fixture only — not a live invent path.
          this.emitData(`erpm_m${m}=${this.r0cMockErpm(m)}\r\n`);
        } else {
          this.emitData(`erpm_m${m}=none\r\n`);
        }
        return;
      }
      const telemMotor = /^dshot_telem_m([1-4])$/.exec(key);
      if (telemMotor) {
        const m = Number(telemMotor[1]) as 1 | 2 | 3 | 4;
        // FW returns status token only (no key= prefix) for telem.
        this.emitData(`${this.r0cTelemStatus(m)}\r\n`);
        return;
      }
      if (key === "dshot_bidir") {
        this.emitData(this.dshotBidir ? "dshot_bidir=on\r\n" : "dshot_bidir=off\r\n");
        return;
      }
      if (!isSettingsKey(key)) {
        this.emitData("unknown key\r\n");
      } else {
        // snprintf("%s=%.6g\r\n", key, v)
        this.emitData(`${key}=${formatFwFloat(this.settings[key])}\r\n`);
      }
    } else if (line.startsWith("set ") || line === "set") {
      const rest = line === "set" ? "" : line.slice(4).trim();
      const sp = rest.indexOf(" ");
      if (sp <= 0) {
        this.emitData("set failed\r\n");
        return;
      }
      const key = rest.slice(0, sp).trim();
      const valueTok = rest.slice(sp + 1).trim();
      if (key === "dshot_bidir") {
        if (valueTok === "on") {
          this.dshotBidir = true;
          this.emitData("ok dshot_bidir=on\r\n");
        } else if (valueTok === "off") {
          this.dshotBidir = false;
          this.emitData("ok dshot_bidir=off\r\n");
        } else {
          this.emitData("set failed\r\n");
        }
        return;
      }
      if (!isSettingsKey(key)) {
        this.emitData("unknown key\r\n");
        return;
      }
      const parsed = parseCliFloat(valueTok);
      if (parsed === null) {
        this.emitData("set failed\r\n");
        return;
      }
      if (!validateSettingValue(key, parsed)) {
        this.emitData("set failed\r\n");
        return;
      }
      this.settings[key] = parsed;
      this.markDirty();
      // ok after successful config_set_key + re-get
      this.emitData(`ok ${key}=${formatFwFloat(this.settings[key])}\r\n`);
    } else {
      this.emitData("unknown — try help\r\n");
    }
  }

  /** Default bidir-on fixtures: cover ok/crc_fail/invalid/timeout; override for stale. */
  private r0cTelemStatus(motor: 1 | 2 | 3 | 4): DshotTelemStatus {
    if (!this.dshotBidir) return "none";
    const forced = this.telemByMotor[motor];
    if (forced) return forced;
    const defaults: Record<1 | 2 | 3 | 4, DshotTelemStatus> = {
      1: "ok",
      2: "crc_fail",
      3: "invalid",
      4: "timeout",
    };
    return defaults[motor];
  }

  /** Mock eRPM fixture when status is ok (never invent for non-ok). */
  private r0cMockErpm(motor: 1 | 2 | 3 | 4): number {
    const fixtures: Record<1 | 2 | 3 | 4, number> = {
      1: 24600,
      2: 24700,
      3: 24800,
      4: 24900,
    };
    return fixtures[motor];
  }

  /** Test helper: whether reboot was requested (mirrors FW flag). */
  wasRebootRequested(): boolean {
    return this.rebootRequested;
  }

  /** Test helper: snapshot of in-memory settings as FW %.6g strings. */
  getSettingsSnapshot(): Record<SettingsKey, string> {
    const out = {} as Record<SettingsKey, string>;
    for (const key of Object.keys(this.settings) as SettingsKey[]) {
      if (isGyroNotchKey(key) || isRpmFilterKey(key)) continue;
      out[key] = formatFwFloat(this.settings[key]);
    }
    if (this.gyroNotch.supported) Object.assign(out, this.gyroNotch.snapshot());
    if (this.rpmFilter.supported) Object.assign(out, this.rpmFilter.snapshot());
    return out;
  }
}
