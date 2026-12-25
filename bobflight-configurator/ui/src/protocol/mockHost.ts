import { MockFailsafeSettings } from "../../../protocol/src/failsafe-mock";
import { MockBeaconSettings } from "../../../protocol/src/beacon-mock";
import { MockLevelTuning } from "../../../protocol/src/level-tuning-mock";
import { MockCrsfTelemetry } from "../../../protocol/src/crsf-telemetry-mock";
import { MockPidExtras } from "../../../protocol/src/pid-extras-mock";
import { MockProfiles } from "../../../protocol/src/profiles-mock";
/* Copyright 2026 Robert Leclercq. SPDX-License-Identifier: Apache-2.0 */
import { boardIdMockVersion, type BoardIdMockScenario } from "@bobflight/protocol";
import { ARM_REFUSED_PREFIX, mockArmRefusal, mockArmSwitchEdge, mockLegacyArm, type ArmCliMockScenario, type MockArmGateState } from "@bobflight/protocol";
import { MockPortsModes, isModeRangeCommand, isControlSourceCommand, mockGyroHealthLines, mockGyroHealthForcesUnhealthy, type GyroHealthMockScenario } from "@bobflight/protocol";
/**
 * Browser-safe mock host matching BobFlightCliClient surface.
 * Same FW CLI contract as Protocol MockSerial (banner, status keys,
 * arm refuse, reboot disconnect) without Node deps.
 *
 * Primary path is ProtocolHostAdapter + MockTransportFactory; this host
 * remains for legacy smoke / offline UI experiments.
 */

import {
  SETTINGS_KEYS,
  MockMotorBench,
  MockOnboardBlackbox,
  mockSensorReply,
  cloneDefaultSettings,
  mockLoopStatusLines,
  mockLoopRateBidir,
  MockLoopRateSetting,
  MockGyroNotch,
  isGyroNotchKey,
  isGyroNotchCliCommand,
  type GyroNotchMockScenario,
  MockRpmFilter,
  isRpmFilterKey,
  isRpmFilterCliCommand,
  isFailsafeCliCommand,
  isBeaconCliCommand,
  isLevelTuningCliCommand,
  isCrsfTelemetryCliCommand,
  isPidExtrasCliCommand,
  isProfileCliCommand,
  isPidExtrasKey,
  PID_EXTRAS_DEFAULTS,
  formatFwFloat,
  type RpmFilterMockScenario,
  MockMotorDirection,
  type MotorDirectionMockScenario,
  type LoopRateMockScenario,
  type ReceiverLinkMockScenario,
  type SettingsKey,
  DEFAULTS_GROUP_KEYS,
  DEFAULTS_MOCK_ERROR_LINES,
  mockDefaultsReply,
  parseDefaultsGroupReply,
  type DefaultsGroup,
  type DefaultsGroupResult,
  assertSafeBackupCommand,
} from "@bobflight/protocol";
import type {
  BobFlightHost,
  CliCommand,
  ConnectOptions,
  ConnectionStatus,
  ParsedStatus,
  PortInfo,
} from "./types";
import { ALLOWED_CLI_COMMANDS } from "./types";
import { parseStatus, parseVersionLine } from "./parseStatus";

const MOCK_BANNER = "BobFlight 0.1.0-skeleton ready";

const MOCK_PORTS: PortInfo[] = [
  {
    path: "mock://bobflight",
    manufacturer: "BobFlight",
    friendlyName: "BobFlight Mock CDC",
    serialNumber: "MOCK-001",
  },
  {
    path: "mock://bobflight-alt",
    manufacturer: "BobFlight",
    friendlyName: "BobFlight Mock CDC (alt)",
    serialNumber: "MOCK-002",
  },
];

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export class MockBobFlightHost implements BobFlightHost {
  private status: ConnectionStatus = "disconnected";
  private lastError: string | null = null;
  private lineListeners = new Set<(line: string) => void>();
  private statusListeners = new Set<(s: ConnectionStatus) => void>();
  private dshotBidir = false;
  private armed = false;
  /** N2: simulated radio ARM switch (off at connect); the only way this mock arms, as on the FC. */
  private armSwitchOn = false;
  /** N2: "check" = N2+ firmware (`arm_cli: check`, `arm` never arms); "old-fc" = pre-N2 (no key, `arm` really arms). */
  private armCli: ArmCliMockScenario = "check";
  /** MCU-order receiver-stale check for `arm` (no receiver frames on a USB bench board); off = host build order. */
  private receiverStale = false;
  /** F2: saved settings failed to load (settings_ok: no). */
  private settingsLoadError = false;
  /** Every CLI line this mock received, in order (tests assert `arm` is never sent to old-fc). */
  readonly commandLog: string[] = [];
  private bench = new MockMotorBench();
  /** Onboard Blackbox (status api 2). Default "none": honest no-SD-card reply. */
  readonly blackbox = new MockOnboardBlackbox("none");
  private gyroHealthy = false;
  private failsafeActive = false;
  private connectDelayMs: number;
  private settings: Record<SettingsKey, string> = cloneDefaultSettings();

  /** `status` loop-rate keys; default "missing" (older FC). */
  private loopRateScenario: LoopRateMockScenario;
  /** `status` gyro_health / gyro_sat_count; default "missing" (older FC). Non-ok health forces gyro_ok: no. */
  private gyroHealthScenario: GyroHealthMockScenario;
  /** `get/set loop_rate_hz` + `loop_rate` (same wire as protocol MockSerial). */
  private readonly loopRateSetting = new MockLoopRateSetting(() => this.loopRateScenario);

  /** Manual gyro notches (schema 8; same wire as protocol MockSerial). */
  private readonly gyroNotch: MockGyroNotch;

  /** RPM notch filter (schema 9; same wire as protocol MockSerial). Its bidir state IS dshotBidir. */
  private readonly rpmFilter: MockRpmFilter;
  /** RPM scenario given by the test/demo (seeds dshotBidir on connect); undefined = loop-rate default. */
  private rpmFilterScenario: RpmFilterMockScenario | undefined;

  /** motor_direction + `mixer` (schema 10; same wire as protocol MockSerial). A running bench test refuses sets. */
  private readonly motorDirection: MockMotorDirection;
  private readonly failsafeSettings = new MockFailsafeSettings();
  private readonly beaconSettings = new MockBeaconSettings();
  private readonly levelTuning = new MockLevelTuning();
  private readonly crsfTelemetry = new MockCrsfTelemetry();
  private readonly pidExtras = new MockPidExtras();
  /** P2 PID and rate profiles; the live values stay in settings / pidExtras. */
  private readonly profiles = new MockProfiles({
    read: (k) => (isPidExtrasKey(k) ? this.pidExtras.value(k) : Number(this.settings[k as SettingsKey])),
    write: (k, v) => { if (isPidExtrasKey(k)) this.pidExtras.setValue(k, v); else this.settings[k as SettingsKey] = formatFwFloat(v); },
    defaultValue: (k) => (isPidExtrasKey(k) ? PID_EXTRAS_DEFAULTS[k] : Number(cloneDefaultSettings()[k as SettingsKey])),
    format: (_k, v) => formatFwFloat(v),
  });

  constructor(opts?: { connectDelayMs?: number; gyroHealthy?: boolean; loopRateScenario?: LoopRateMockScenario; gyroNotchScenario?: GyroNotchMockScenario; rpmFilterScenario?: RpmFilterMockScenario; motorDirectionScenario?: MotorDirectionMockScenario; receiverLinkScenario?: ReceiverLinkMockScenario; gyroHealthScenario?: GyroHealthMockScenario; boardIdScenario?: BoardIdMockScenario; armCli?: ArmCliMockScenario }) {
    this.armCli = opts?.armCli ?? "check";
    /* An explicit receiver link scenario also sets the status failsafe line it implies (FW: every loss reason runs the failsafe). */
    if (opts?.receiverLinkScenario) { this.receiver.setScenario(opts.receiverLinkScenario); this.failsafeActive = this.receiver.failsafeActive(); }
    this.motorDirection = new MockMotorDirection(opts?.motorDirectionScenario ?? "props-out");
    this.gyroNotch = new MockGyroNotch(opts?.gyroNotchScenario ?? "off");
    this.rpmFilter = new MockRpmFilter(opts?.rpmFilterScenario ?? "off", () => this.dshotBidir);
    this.rpmFilterScenario = opts?.rpmFilterScenario;
    this.connectDelayMs = opts?.connectDelayMs ?? 180;
    this.gyroHealthy = opts?.gyroHealthy ?? false;
    this.loopRateScenario = opts?.loopRateScenario ?? "missing";
    this.gyroHealthScenario = opts?.gyroHealthScenario ?? "missing";
    this.boardIdScenario = opts?.boardIdScenario;
  }
  private boardIdScenario?: BoardIdMockScenario;

  getLastError(): string | null {
    return this.lastError;
  }

  getConnectionStatus(): ConnectionStatus {
    return this.status;
  }

  onLine(cb: (line: string) => void): () => void {
    this.lineListeners.add(cb);
    return () => {
      this.lineListeners.delete(cb);
    };
  }

  onStatus(cb: (s: ConnectionStatus) => void): () => void {
    this.statusListeners.add(cb);
    cb(this.status);
    return () => {
      this.statusListeners.delete(cb);
    };
  }

  private setStatus(s: ConnectionStatus): void {
    if (this.status === s) return;
    if(s==="disconnected")this.modesPorts.reset();
    this.status = s;
    for (const cb of this.statusListeners) {
      try {
        cb(s);
      } catch {
        /* ignore */
      }
    }
  }

  private emitLine(line: string): void {
    for (const cb of this.lineListeners) {
      try {
        cb(line);
      } catch {
        /* ignore */
      }
    }
  }

  private requireConnected(): void {
    if (this.status !== "connected") {
      throw new Error("not connected");
    }
  }

  async enumeratePorts(): Promise<PortInfo[]> {
    return [...MOCK_PORTS];
  }

  async requestPort(): Promise<PortInfo> {
    throw new Error(
      "Web Serial requestPort is not available on MockBobFlightHost",
    );
  }

  async connect(options: ConnectOptions): Promise<void> {
    if (this.status === "connected") {
      await this.disconnect();
    }
    this.lastError = null;
    this.armed = false;
    this.armSwitchOn = false;
    this.dshotBidir = mockLoopRateBidir(this.loopRateScenario); // RAM-only; bidir scenarios start on
    if (this.rpmFilterScenario !== undefined) this.dshotBidir = MockRpmFilter.scenarioBidir(this.rpmFilterScenario);
    this.bench.reset();
    this.setStatus("connecting");
    await delay(this.connectDelayMs);
    if (!options.path) {
      this.lastError = "No port selected";
      this.setStatus("error");
      throw new Error(this.lastError);
    }
    this.setStatus("connected");
    // SAFETY: never auto-arm — banner only.
    void delay(10).then(() => {
      if (this.status === "connected") this.emitLine(MOCK_BANNER);
    });
  }

  async disconnect(): Promise<void> {
    this.setStatus("disconnected");
    this.bench.disconnect();
    this.armed = false;
    this.dshotBidir = false;
  }

  async sendCommand(cmd: CliCommand): Promise<string> {
    if (/[\r\n]/.test(cmd)) throw new Error(`unsupported CLI command: ${String(cmd)}`);
    if (!isModeRangeCommand(cmd) && !isControlSourceCommand(cmd) && !ALLOWED_CLI_COMMANDS.includes(cmd) && !/^(receiver|receiver_map (?:AETR|TAER)|receiver_uart [123467]|motor_test [0-4]|motor_pulse [1-4] (?:[0-9]|[1-9][0-9]|100)|motor_seq|dshot(?: (?:300|600))?)$/.test(cmd) && !/^(get erpm_m[1-4]|get dshot_telem_m[1-4]|get dshot_bidir|set dshot_bidir (?:on|off))$/.test(cmd) && !isGyroNotchCliCommand(cmd) && !isRpmFilterCliCommand(cmd) && !isFailsafeCliCommand(cmd) && !isBeaconCliCommand(cmd) && !isLevelTuningCliCommand(cmd) && !isCrsfTelemetryCliCommand(cmd) && !isPidExtrasCliCommand(cmd) && !isProfileCliCommand(cmd)) {
      throw new Error(`unsupported CLI command: ${String(cmd)}`);
    }
    if (this.status !== "connected") {
      throw new Error("not connected");
    }
    this.commandLog.push(cmd);
    this.emitLine(`> ${cmd}`);
    const response = this.handle(cmd);
    for (const line of response.split(/\r?\n/)) {
      if (line.length) this.emitLine(line);
    }
    if (cmd === "reboot") {
      await delay(30);
      await this.disconnect();
    }
    return response;
  }

  async sendBackupCommand(cmd: string): Promise<string> {
    assertSafeBackupCommand(cmd);
    if (this.status !== "connected") throw new Error("not connected");
    this.commandLog.push(cmd);
    this.emitLine(`> ${cmd}`);
    const response = this.handle(cmd as CliCommand);
    for (const line of response.split(/\r?\n/)) {
      if (line.length) this.emitLine(line);
    }
    return response;
  }

  async getVersion(): Promise<string> {
    const raw = await this.sendCommand("version");
    return parseVersionLine(raw);
  }

  async getStatus(): Promise<ParsedStatus> {
    const raw = await this.sendCommand("status");
    return parseStatus(raw);
  }

  async getSetting(
    key: SettingsKey,
  ): Promise<{ key: SettingsKey; value: string }> {
    this.requireConnected();
    if (!(SETTINGS_KEYS as readonly string[]).includes(key)) {
      throw new Error("unknown key");
    }
    if (isRpmFilterKey(key)) {
      const reply = this.rpmFilter.handle(`get ${key}`, this.armed)!.trim();
      const idx = reply.indexOf("=");
      if (idx <= 0) throw new Error(reply);
      return { key, value: reply.slice(idx + 1) };
    }
    if (isGyroNotchKey(key)) {
      const reply = this.gyroNotch.handle(`get ${key}`, this.armed)!.trim();
      const idx = reply.indexOf("=");
      if (idx <= 0) throw new Error(reply);
      return { key, value: reply.slice(idx + 1) };
    }
    return { key, value: this.settings[key] };
  }

  async setSetting(
    key: SettingsKey,
    value: string,
  ): Promise<{ key: SettingsKey; value: string }> {
    this.requireConnected();
    if (!(SETTINGS_KEYS as readonly string[]).includes(key)) {
      throw new Error("unknown key");
    }
    if (isRpmFilterKey(key)) {
      // FW-identical reply; refusals surface the FW line verbatim.
      const reply = this.rpmFilter.handle(`set ${key} ${value}`, this.armed)!.trim();
      const m = /^ok ([a-z0-9_]+)=(\S+)$/.exec(reply);
      if (!m) throw new Error(reply);
      return { key, value: m[2] };
    }
    if (isGyroNotchKey(key)) {
      // FW-identical reply; refusals surface the FW line verbatim.
      const reply = this.gyroNotch.handle(`set ${key} ${value}`, this.armed)!.trim();
      const m = /^ok ([a-z0-9_]+)=(\S+)$/.exec(reply);
      if (!m) throw new Error(reply);
      return { key, value: m[2] };
    }
    if (!Number.isFinite(Number(value))) {
      throw new Error("set failed");
    }
    this.settings[key] = value;
    return { key, value: this.settings[key] };
  }

  async saveSettings(): Promise<void> { throw new Error("Demo/RAM settings are not stored on a controller"); }

  /**
   * Test hook: models a flash-verified save of the loop-rate setting (the value
   * the next reboot applies). The demo host's saveSettings() still refuses, so
   * in demo mode a reboot drops an unsaved loop-rate change, as on the FC.
   */
  simulateVerifiedSave(): void { this.loopRateSetting.save(); }

  /** Bare `defaults`: FW with scoped defaults (D1) refuses it. */
  async restoreDefaults(): Promise<Record<SettingsKey, string>> {
    this.requireConnected();
    throw new Error(DEFAULTS_MOCK_ERROR_LINES.group_required);
  }

  /** `defaults pid|rates|filters` (D1): resets only that group's keys, nothing saved; FW reply shape. */
  async restoreDefaultsGroup(group: DefaultsGroup): Promise<DefaultsGroupResult> {
    this.requireConnected();
    if (this.armed) return parseDefaultsGroupReply(`${DEFAULTS_MOCK_ERROR_LINES.armed}\r\n`, group);
    const defaults = cloneDefaultSettings();
    for (const k of DEFAULTS_GROUP_KEYS[group]) this.settings[k] = defaults[k];
    if (group === "filters") { this.gyroNotch.defaults(); this.rpmFilter.defaultsFilterKeys(); }
    return parseDefaultsGroupReply(mockDefaultsReply(group, "ok"), group);
  }

  async getAllSettings(): Promise<Record<SettingsKey, string>> {
    this.requireConnected();
    const out = { ...this.settings } as Record<string, string>;
    // Notch keys come from the FC mock; an older FC omits them (shown unknown, never 0).
    for (const k of Object.keys(out)) if (isGyroNotchKey(k) || isRpmFilterKey(k)) delete out[k];
    if (this.gyroNotch.supported) Object.assign(out, this.gyroNotch.snapshot());
    if (this.rpmFilter.supported) Object.assign(out, this.rpmFilter.snapshot());
    return out as Record<SettingsKey, string>;
  }

  private modesPorts = new MockPortsModes();
  private receiver = new MockReceiver();
  private handle(cmd: CliCommand): string {
    // RPM filter scenario "off-erpm-live" answers live eRPM itself (null otherwise).
    if (/^get erpm_m[1-4]$/.test(cmd)) { const rf = this.rpmFilter.handle(cmd, this.armed); if (rf !== null) return rf; }
    // R0c: M1–M4 first-class (FW PR #52). Same wire as protocol MockSerial.
    {
      const erpm = /^get erpm_m([1-4])$/.exec(cmd);
      if (erpm) {
        const m = Number(erpm[1]);
        const st = this.r0cTelemStatus(m as 1 | 2 | 3 | 4);
        if (st === "ok") {
          const fixtures: Record<number, number> = { 1: 24600, 2: 24700, 3: 24800, 4: 24900 };
          return `erpm_m${m}=${fixtures[m]}\r\n`;
        }
        return `erpm_m${m}=none\r\n`;
      }
      const telem = /^get dshot_telem_m([1-4])$/.exec(cmd);
      if (telem) {
        return `${this.r0cTelemStatus(Number(telem[1]) as 1 | 2 | 3 | 4)}\r\n`;
      }
    }
    if (cmd === "get dshot_bidir") {
      return this.dshotBidir ? "dshot_bidir=on\r\n" : "dshot_bidir=off\r\n";
    }
    if (cmd === "set dshot_bidir on") {
      this.dshotBidir = true;
      return "ok dshot_bidir=on\r\n";
    }
    if (cmd === "set dshot_bidir off") {
      this.dshotBidir = false;
      return "ok dshot_bidir=off\r\n";
    }
    if(cmd === "bl" || cmd === "bl discard") return "bl unavailable: mock transport has no ROM bootloader\r\n";
    const pm=this.modesPorts.handle(cmd,this.armed,this.bench.active);if(pm!==null)return pm;
    if(cmd === "pid_diag" || cmd.startsWith("pid_diag "))return "pid_diag_available: no\r\nreason: mock-no-hardware\r\nmotor_output: disabled\r\npid_diag_end: 1\r\n";
    {const bb=this.blackbox.handle(cmd,this.armed);if(bb!==null)return bb;}
    if(cmd.startsWith("sd read"))return "sd_data_error: unavailable-mock\r\nsd_data_end: 1\r\n";
    if(cmd === "sd probe" || cmd === "sd status" || cmd === "sd cancel")return "sd_state: unavailable-mock\r\nsd_write_enabled: no\r\nsd_end: 1\r\n";
    if(cmd === "timing_profile" || cmd === "timing_profile start" || cmd === "timing_profile stop"){
      const reply="timing_profile_available: no\r\ntiming_profile_refused: mock-no-hardware\r\ntiming_profile_end: 1\r\n";
      return reply;
    }
    if(cmd === "timing")return "timing_available: no\r\ntimebase: mock-no-hardware\r\ntiming_end: 1\r\n";
    {const lr=this.loopRateSetting.handle(cmd,this.armed);if(lr!==null)return lr;}
    {const gn=this.gyroNotch.handle(cmd,this.armed);if(gn!==null)return gn;}
    {const rf=this.rpmFilter.handle(cmd,this.armed);if(rf!==null)return rf;}
    {const fs=this.failsafeSettings.handle(cmd,this.armed);if(fs!==null)return fs;}
    {const bc=this.beaconSettings.handle(cmd,this.armed,this.bench.active);if(bc!==null)return bc;}
    {const lt=this.levelTuning.handle(cmd,this.armed,this.bench.active);if(lt!==null)return lt;}
    {const ct=this.crsfTelemetry.handle(cmd,this.armed,this.bench.active);if(ct!==null)return ct;}
    {const pe=this.pidExtras.handle(cmd,this.armed,this.bench.active);if(pe!==null)return pe;}
    {const pf=this.profiles.handle(cmd,this.armed,this.bench.active);if(pf!==null)return pf;}
    {const md=this.motorDirection.handle(cmd,this.armed,this.bench.active);if(md!==null)return md;}
    const sensorReply = mockSensorReply(cmd, this.armed);
    if (sensorReply !== null) return sensorReply;
    if(cmd==="reboot") this.receiver.reset();
    const receiverReply=this.receiver.handle(cmd,this.armed,this.bench.active);
    if(receiverReply!==null)return receiverReply.includes("receiver_end: 1") ? receiverReply.replace("receiver_end: 1", this.crsfTelemetry.receiverLines().join("\r\n") + "\r\nreceiver_end: 1") : receiverReply;
    const benchReply = this.bench.handle(cmd, this.armed);
    if (benchReply !== null) return benchReply;
    switch (cmd) {
      case "help":
        return [
          "BobFlight CLI",
          this.bench.help,
          "  help     - this text",
          "  version  - firmware version",
          "  status   - MCU, loops, arm, gyro, board",
          this.armCli === "check" ? "  arm      - arm check only: prints the first blocking check (arming needs the radio ARM switch)" : "  arm      - attempt arm (refuses if gyro unhealthy)",
          "  disarm   - disarm",
          "  reboot   - soft reset (host: exit loop flag)",
        ].join("\r\n");
      case "version":
        // Board auto-detect mocks (PR B). Without a scenario: the original pre-board-id reply.
        return this.boardIdScenario ? boardIdMockVersion(this.boardIdScenario) : "BobFlight 0.1.0-skeleton";
      case "status": {
        const gyroOk = this.gyroOk() ? "yes" : "no";
        const arm = this.armed ? "armed" : "disarmed";
        const failsafe = this.failsafeActive ? "ACTIVE" : "ok";
        return [
          "board: mock-board",
          "ir: dummy",
          "mcu: mock hse_mhz=8",
          `gyro_ok: ${gyroOk}`,
          ...mockGyroHealthLines(this.gyroHealthScenario),
          "gyro_bind: mock",
          "dshot_bound: 0/4",
          "motor_output: unavailable",
          "rx: none unbound",
          "mmio: denied",
          `arm: ${arm}`,
          ...(this.armCli === "check" ? ["arm_cli: check"] : []),
          `failsafe: ${failsafe}`,
          ...(this.armCli === "check" ? [`settings_ok: ${this.settingsLoadError ? "no" : "yes"}`] : []),
          ...mockLoopStatusLines(this.loopRateScenario),
        ].join("\r\n");
      }
      case "arm":
        if (this.armCli === "old-fc") {
          // Pre-N2 firmware really arms on `arm` (why the Configurator never sends it there).
          const r = mockLegacyArm(this.armGateState());
          this.armed = r.armed;
          return r.reply;
        }
        // N2 (FW tasks.c arm_cli_refusal): same gate as the ARM switch; never arms.
        return `${ARM_REFUSED_PREFIX}${mockArmRefusal(this.armGateState())}`;
      case "disarm":
        this.armed = false;
        return "disarmed";
      case "reboot": {
        this.armed = false;
        const next = this.loopRateSetting.reboot();
        if (next) this.loopRateScenario = next;
        return "reboot...";
      }
      default:
        return "unknown — try help";
    }
  }

  private armGateState(): MockArmGateState {
    return { armed: this.armed, benchActive: this.bench.active, gyroOk: this.gyroOk(), failsafeActive: this.failsafeActive, armSwitchOn: this.armSwitchOn, receiverStale: this.receiverStale, settingsLoadError: this.settingsLoadError };
  }

  /**
   * N2 test/demo hook: move the simulated radio ARM switch. Like the FC, only
   * an off-to-on edge arms, and only when the gate passes; off disarms.
   * Returns the armed state afterwards.
   */
  /** Swap the simulated firmware generation (e.g. reflashed/other board on the same port). */
  setArmCliScenario(s: ArmCliMockScenario): void {
    this.armCli = s;
  }

  simulateArmSwitch(on: boolean): boolean {
    this.armed = mockArmSwitchEdge(this.armGateState(), on);
    this.armSwitchOn = on;
    return this.armed;
  }

  /** FW contract: any non-ok gyro_health also makes gyro_ok no (and refuses arm). */
  private gyroOk(): boolean {
    return this.gyroHealthy && !mockGyroHealthForcesUnhealthy(this.gyroHealthScenario);
  }

  /** Match protocol MockSerial default fixtures when bidir on. */
  private r0cTelemStatus(motor: 1 | 2 | 3 | 4): "ok" | "crc_fail" | "invalid" | "timeout" | "stale" | "none" {
    if (!this.dshotBidir) return "none";
    const defaults: Record<1 | 2 | 3 | 4, "ok" | "crc_fail" | "invalid" | "timeout"> = {
      1: "ok",
      2: "crc_fail",
      3: "invalid",
      4: "timeout",
    };
    return defaults[motor];
  }

  setMockGates(opts: {
    gyroHealthy?: boolean;
    failsafeActive?: boolean;
    loopRateScenario?: LoopRateMockScenario;
    gyroNotchScenario?: GyroNotchMockScenario;
    rpmFilterScenario?: RpmFilterMockScenario;
    motorDirectionScenario?: MotorDirectionMockScenario;
    receiverLinkScenario?: ReceiverLinkMockScenario;
    gyroHealthScenario?: GyroHealthMockScenario;
    /** MCU bench board with no receiver: `arm` replies receiver-stale before gyro/failsafe. */
    receiverStale?: boolean;
    /** F2: saved settings failed to load (status settings_ok: no, arm refused: settings-not-loaded). */
    settingsLoadError?: boolean;
  }): void {
    if (opts.receiverStale !== undefined) this.receiverStale = opts.receiverStale;
    if (opts.settingsLoadError !== undefined) this.settingsLoadError = opts.settingsLoadError;
    if (opts.gyroHealthScenario !== undefined) this.gyroHealthScenario = opts.gyroHealthScenario;
    if (opts.receiverLinkScenario !== undefined) {
      this.receiver.setScenario(opts.receiverLinkScenario);
      if (opts.failsafeActive === undefined) this.failsafeActive = this.receiver.failsafeActive();
    }
    if (opts.motorDirectionScenario !== undefined) this.motorDirection.setScenario(opts.motorDirectionScenario);
    if (opts.loopRateScenario !== undefined) {
      this.loopRateScenario = opts.loopRateScenario;
      this.dshotBidir = mockLoopRateBidir(opts.loopRateScenario);
    }
    if (opts.gyroNotchScenario !== undefined) this.gyroNotch.setScenario(opts.gyroNotchScenario);
    if (opts.rpmFilterScenario !== undefined) {
      this.rpmFilterScenario = opts.rpmFilterScenario;
      this.rpmFilter.setScenario(opts.rpmFilterScenario);
      this.dshotBidir = MockRpmFilter.scenarioBidir(opts.rpmFilterScenario);
    }
    if (opts.gyroHealthy !== undefined) this.gyroHealthy = opts.gyroHealthy;
    if (opts.failsafeActive !== undefined) {
      this.failsafeActive = opts.failsafeActive;
    }
  }
}

import { MockReceiver } from "@bobflight/protocol";
