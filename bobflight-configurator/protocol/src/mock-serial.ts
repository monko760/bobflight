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
  /** dshot_bidir after power-up (RAM-only): the RPM scenario's when one is given, else the loop-rate scenario's. */
  private bootBidir(): boolean {
    return this.rpmFilterScenario !== undefined ? MockRpmFilter.scenarioBidir(this.rpmFilterScenario) : mockLoopRateBidir(this.loopRateScenario);
  }
  /** Numeric store mirroring bf_config_t floats. */
  private settings: Record<SettingsKey, number>;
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
    this.blackbox = new MockOnboardBlackbox(opts.blackboxCard ?? "none");
    this.gyroNotch = new MockGyroNotch(opts.gyroNotchScenario ?? "off");
    // The RPM mock reads this transport's dshot_bidir, so the report and `get dshot_bidir` never disagree.
    this.rpmFilter = new MockRpmFilter(opts.rpmFilterScenario ?? "off", () => this.dshotBidir);
    this.rpmFilterScenario = opts.rpmFilterScenario;
    this.motorDirection = new MockMotorDirection(opts.motorDirectionScenario ?? "props-out");
    this.modesPorts.reset();
    this.dshotBidir = this.bootBidir();
    this.settings = cloneDefaultSettingValues();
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
    if(line === "pid_diag" || line.startsWith("pid_diag ")){this.emitData("pid_diag_available: no\r\nreason: mock-no-hardware\r\nmotor_output: disabled\r\npid_diag_end: 1\r\n");return;}
    {const bb=this.blackbox.handle(line,this.armed);if(bb!==null){this.emitData(bb);return;}}
    if(line.startsWith("sd read")){this.emitData("sd_data_error: unavailable-mock\r\nsd_data_end: 1\r\n");return;}
    if(line === "sd probe" || line === "sd status" || line === "sd cancel"){this.emitData("sd_state: unavailable-mock\r\nsd_write_enabled: no\r\nsd_end: 1\r\n");return;}
    if(line === "timing_profile" || line === "timing_profile start" || line === "timing_profile stop"){
      const reply="timing_profile_available: no\r\ntiming_profile_refused: mock-no-hardware\r\ntiming_profile_end: 1\r\n";
      this.emitData(reply);return;
    }
    if(line === "timing"){this.emitData("timing_available: no\r\ntimebase: mock-no-hardware\r\ntiming_end: 1\r\n");return;}
    {const lr=this.loopRateSetting.handle(line,this.armed);if(lr!==null){this.emitData(lr);return;}}
    {const gn=this.gyroNotch.handle(line,this.armed);if(gn!==null){this.emitData(gn);return;}}
    {const rf=this.rpmFilter.handle(line,this.armed);if(rf!==null){this.emitData(rf);return;}}
    {const md=this.motorDirection.handle(line,this.armed,this.bench.active);if(md!==null){this.emitData(md);return;}}
    const pm = this.modesPorts.handle(line,this.armed,this.bench.active);
    if(pm!==null){this.emitData(pm);return;}
    const sensorReply = mockSensorReply(line, this.armed);
    if (sensorReply !== null) { this.emitData(sensorReply); return; }
    const benchReply = this.bench.handle(line, this.armed);
    if (line==="reboot") this.receiver.reset();
    const receiverReply = this.receiver.handle(line,this.armed,this.bench.active);
    if(receiverReply!==null) { this.emitData(receiverReply);return; }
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
      this.emitData("saved\r\n");
    } else if (line === "defaults" || line.startsWith("defaults ")) {
      // D1 scoped defaults (frozen FW shape; see defaults-scoped.ts). Bare `defaults` -> group_required.
      this.emitData(this.scopedDefaults(line === "defaults" ? "" : line.slice(9).trim()));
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
