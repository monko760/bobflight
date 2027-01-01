import {parseStorage,isVerifiedFlashSave,isBoardAlignmentCommand,isFailsafeCliCommand,isBeaconCliCommand,isLevelTuningCliCommand,isCrsfTelemetryCliCommand,isPidExtrasCliCommand,isProfileCliCommand,isAntigravityDminCliCommand,isThrottleShapingCliCommand,isMotorOutputLimitCliCommand} from "./storage";
import { isModeRangeCommand, isControlSourceCommand, isControlModeCommand } from "./parse-modes";
/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  CliCommand,
  ConnectOptions,
  ConnectionStatus,
  ParsedStatus,
  PortInfo,
  ReconnectOptions,
  SendCommandOptions,
} from "./types";
import {
  DEFAULT_IDLE_MS,
  DEFAULT_TIMEOUT_MS,
  LineBuffer,
  ResponseCollector,
  encodeCommand,
} from "./cli-framing";
import { parseStatus, parseVersionLine } from "./parse-status";
import { ARM_CLI_OLDER_FIRMWARE_TEXT, armCliIsCheckOnly } from "./arm-gate";
import type { SerialPortLike, TransportFactory } from "./transport";
import { DEFAULT_BAUD_RATE } from "./transport";
import { AutoTransportFactory } from "./serial-backend";
import { MOCK_PORT_PATH } from "./mock-serial";
import {
  SETTINGS_KEYS,
  isSettingsKey,
  isOptionalSettingsKey,
  parseDefaultsReply,
  parseGetReply,
  parseSetReply,
  type SettingsKey,
} from "./settings";
import { isGyroNotchCliCommand } from "./gyro-notch";
import { isRpmFilterCliCommand } from "./rpm-filter";
import {
  DEFAULTS_ERROR_PREFIX,
  isDefaultsGroup,
  isDefaultsReplyEnd,
  parseDefaultsGroupReply,
  type DefaultsGroup,
  type DefaultsGroupResult,
} from "./defaults-scoped";

/** Idle gap tolerated inside a scoped defaults reply before it counts as complete (the end line usually ends it first). */
export const DEFAULTS_REPLY_IDLE_MS = 300;
/** After an incomplete scoped-defaults reply: quiet time that ends the late-tail drain, and its hard cap. */
export const DEFAULTS_LATE_QUIET_MS = 1000;
export const DEFAULTS_LATE_MAX_MS = 5000;

/** R0b patterned CLI: get erpm_m1..4 / dshot_telem_m1..4 / get|set dshot_bidir on|off. */
export function isR0bDshotCliCommand(cmd: string): boolean {
  return (
    /^get erpm_m[1-4]$/.test(cmd) ||
    /^get dshot_telem_m[1-4]$/.test(cmd) ||
    cmd === "get dshot_bidir" ||
    cmd === "set dshot_bidir on" ||
    cmd === "set dshot_bidir off"
  );
}

// Canonical one-based record/token and zero-based byte offset, all uint32.
function isNorPull(cmd: string): boolean {
  return /^blackbox nor (?:open [1-9][0-9]{0,9}|next [1-9][0-9]{0,9} (?:0|[1-9][0-9]{0,9}))$/.test(cmd)
    && cmd.split(" ").slice(3).every(n => Number(n) <= 0xffffffff);
}

const ALLOWED_COMMANDS: readonly CliCommand[] = [
  "help", "ports", "modes", "storage", "save", "diff all", "dump all",
  "version", "sd probe", "sd status", "sd cancel",
  "blackbox start", "blackbox stop", "blackbox status",
  "blackbox destination", "blackbox destination sd", "blackbox destination nor",
  "blackbox nor prepare", "blackbox nor cancel",
  "status",
  "receiver",
  "receiver_map AETR",
  "receiver_map TAER",
  "pid_diag", "pid_diag status", "pid_diag start", "pid_diag start rx", "pid_diag stop",
  "timing", "timing_profile", "timing_profile start", "timing_profile stop",
  "power",
  "arm", "bench_switch", "bench_stop", "bench_status",
  "disarm",
  "reboot", "bl", "bl discard",
  "barometer", "flash_info", "calibrate_gyro", "sensors", "calibration", "calibration_cancel",
  "calibrate_accel level", "calibrate_accel start", "calibrate_accel apply", "calibrate_accel cancel",
  "calibrate_accel +x", "calibrate_accel -x", "calibrate_accel +y",
  "calibrate_accel -y", "calibrate_accel +z", "calibrate_accel -z",
  "motor_seq",
  "dshot",
  "dshot 300",
  "dshot 600",
  "get loop_rate_hz", "set loop_rate_hz 1000", "set loop_rate_hz 4000", "set loop_rate_hz 8000", "loop_rate",
  "get motor_direction", "set motor_direction props-out", "set motor_direction props-in", "mixer",
  // Scoped defaults (D1). Bare `defaults` stays reachable only through restoreDefaults() (FW: group_required).
  "defaults pid", "defaults rates", "defaults filters",
] as const;

/**
 * Host-side BobFlight CLI client (USB CDC / serial, line-oriented).
 *
 * Safety: connect() never sends `arm`. Arm/disarm/reboot are explicit
 * API calls for UI-confirmed actions only.
 */
export class BobFlightCliClient {
  private transportFactory: TransportFactory;
  private port: SerialPortLike | null = null;
  private status: ConnectionStatus = "disconnected";
  private lineBuf = new LineBuffer();
  private collector: ResponseCollector | null = null;
  /**
   * After an incomplete `defaults <group>` reply (idle gap, no end line) the
   * FC may still send the tail. Until it does (an end line) or the link stays
   * quiet for DEFAULTS_LATE_QUIET_MS, incoming bytes are discarded and the
   * next command waits, so the tail never lands in a later reply.
   */
  private lateDrain: { done: Promise<void>; finish: () => void; timer: ReturnType<typeof setTimeout> | null; cap: ReturnType<typeof setTimeout> | null } | null = null;
  private lineListeners = new Set<(line: string) => void>();
  private statusListeners = new Set<(s: ConnectionStatus) => void>();
  private lastConnect: ConnectOptions | null = null;
  private reconnectOpts: ReconnectOptions = {
    enabled: false,
    maxAttempts: 3,
    delayMs: 500,
  };
  private reconnectAttempt = 0;
  private intentionalClose = false;
  private dataHandler: ((chunk: Buffer) => void) | null = null;
  private closeHandler: (() => void) | null = null;
  private errorHandler: ((err: Error) => void) | null = null;
  /** Commands written this session (smoke asserts no auto-arm). */
  private readonly sentCommands: string[] = [];

  constructor(transportFactory?: TransportFactory) {
    this.transportFactory = transportFactory ?? new AutoTransportFactory();
  }

  /** Commands sent since last connect (or construct). For tests/smoke. */
  getSentCommands(): readonly string[] {
    return this.sentCommands;
  }

  clearSentCommands(): void {
    this.sentCommands.length = 0;
  }

  configureReconnect(opts: ReconnectOptions): void {
    this.reconnectOpts = { ...this.reconnectOpts, ...opts };
  }

  async enumeratePorts(): Promise<PortInfo[]> {
    return this.transportFactory.enumerate();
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
    this.status = s;
    for (const cb of this.statusListeners) {
      try {
        cb(s);
      } catch {
        /* listener errors must not break transport */
      }
    }
  }

  /**
   * Open serial / mock. Does NOT send arm (or any command except listening
   * for the FW connect banner).
   */
  async connect(options: ConnectOptions): Promise<void> {
    if (this.port?.isOpen) {
      await this.disconnect();
    }
    this.intentionalClose = false;
    this.reconnectAttempt = 0;
    this.clearSentCommands();
    this.lastConnect = { ...options };
    this.setStatus("connecting");

    const path =
      options.transport === "mock"
        ? options.path || MOCK_PORT_PATH
        : options.path;
    const baudRate = options.baudRate ?? DEFAULT_BAUD_RATE;

    try {
      this.port = await this.transportFactory.open({ path, baudRate });
      this.attachPort(this.port);
      this.setStatus("connected");
      // SAFETY: never auto-arm on connect. Banner arrives async from FW/mock.
    } catch (err) {
      this.setStatus("error");
      this.port = null;
      throw err;
    }
  }

  async disconnect(): Promise<void> {
    this.intentionalClose = true;
    this.lateDrain?.finish();
    if (this.collector) {
      this.collector.cancel(new Error("disconnected"));
      this.collector = null;
    }
    const p = this.port;
    this.port = null;
    this.detachPort(p);
    if (p?.isOpen) {
      await p.close();
    }
    this.lineBuf.clear();
    this.setStatus("disconnected");
  }

  private attachPort(port: SerialPortLike): void {
    this.dataHandler = (chunk: Buffer) => this.onData(chunk);
    this.closeHandler = () => {
      void this.onPortClosed();
    };
    this.errorHandler = () => {
      this.setStatus("error");
    };
    port.on("data", this.dataHandler);
    port.on("close", this.closeHandler);
    port.on("error", this.errorHandler);
  }

  private detachPort(port: SerialPortLike | null): void {
    if (!port) return;
    const off = port.removeListener?.bind(port) ?? port.off?.bind(port);
    if (off && this.dataHandler) off("data", this.dataHandler);
    if (off && this.closeHandler) off("close", this.closeHandler);
    if (off && this.errorHandler) off("error", this.errorHandler);
    this.dataHandler = null;
    this.closeHandler = null;
    this.errorHandler = null;
  }

  private onData(chunk: Buffer): void {
    const text = chunk.toString("utf8");
    if (this.collector) {
      this.collector.push(text);
    }
    const lines = this.lineBuf.push(text);
    if (this.lateDrain) this.armLateDrain(lines.some((l) => isDefaultsReplyEnd(l)));
    for (const line of lines) {
      for (const cb of this.lineListeners) {
        try {
          cb(line);
        } catch {
          /* ignore */
        }
      }
    }
  }

  private async onPortClosed(): Promise<void> {
    this.detachPort(this.port);
    this.port = null;
    if (this.collector) {
      this.collector.cancel(new Error("port closed"));
      this.collector = null;
    }
    if (this.intentionalClose) {
      this.setStatus("disconnected");
      return;
    }
    if (
      this.reconnectOpts.enabled &&
      this.lastConnect &&
      this.reconnectAttempt < (this.reconnectOpts.maxAttempts ?? 3)
    ) {
      this.setStatus("reconnecting");
      this.reconnectAttempt++;
      const delay = this.reconnectOpts.delayMs ?? 500;
      await new Promise((r) => setTimeout(r, delay));
      if (this.intentionalClose || !this.lastConnect) return;
      try {
        await this.connect(this.lastConnect);
      } catch {
        this.setStatus("error");
      }
      return;
    }
    this.setStatus("disconnected");
  }

  /**
   * Send an exact CLI command and collect the full response until idle/timeout.
   * Exact allowlisted commands only; motor starts are explicit, never retried.
   */
  async sendCommand(
    cmd: CliCommand,
    opts?: SendCommandOptions
  ): Promise<string> {
    if (/[\r\n]/.test(cmd)) throw new Error(`unsupported CLI command: ${String(cmd)}`);
    if (!(/^sd read (?:0|[1-9][0-9]{0,9})$/.test(cmd) && Number(cmd.slice(8)) <= 4294967295) && !isNorPull(cmd) && !isModeRangeCommand(cmd) && !isControlSourceCommand(cmd) && !isControlModeCommand(cmd) && !ALLOWED_COMMANDS.includes(cmd) && !/^(receiver_uart [123467]|motor_test [0-4]|motor_pulse [1-4] (?:[0-9]|[1-9][0-9]|100))$/.test(cmd) && !/^power_config(?: [0-9]+(?:\.[0-9]+)?){7}$/.test(cmd) && !isR0bDshotCliCommand(cmd) && !isGyroNotchCliCommand(cmd) && !isRpmFilterCliCommand(cmd) && !isBoardAlignmentCommand(cmd) && !isFailsafeCliCommand(cmd) && !isBeaconCliCommand(cmd) && !isLevelTuningCliCommand(cmd) && !isCrsfTelemetryCliCommand(cmd) && !isPidExtrasCliCommand(cmd) && !isProfileCliCommand(cmd) && !isAntigravityDminCliCommand(cmd) && !isThrottleShapingCliCommand(cmd) && !isMotorOutputLimitCliCommand(cmd)) {
      throw new Error(`unsupported CLI command: ${String(cmd)}`);
    }
    return this.sendRaw(cmd, opts);
  }

  /** Starts (or extends) the late-tail drain; `ended`: the tail's end line arrived. */
  private armLateDrain(ended = false): void {
    if (!this.lateDrain) {
      let finish!: () => void;
      const done = new Promise<void>((r) => { finish = r; });
      const d = { done, finish: () => {}, timer: null as ReturnType<typeof setTimeout> | null, cap: null as ReturnType<typeof setTimeout> | null };
      d.finish = () => { if (d.timer) clearTimeout(d.timer); if (d.cap) clearTimeout(d.cap); if (this.lateDrain === d) this.lateDrain = null; finish(); };
      d.cap = setTimeout(d.finish, DEFAULTS_LATE_MAX_MS);
      this.lateDrain = d;
    }
    const d = this.lateDrain;
    if (ended) { d.finish(); return; }
    if (d.timer) clearTimeout(d.timer);
    d.timer = setTimeout(d.finish, DEFAULTS_LATE_QUIET_MS);
  }

  /**
   * Send a free-form CLI line (settings get/set/save/defaults, etc.).
   * Does not widen CliCommand; dedicated settings methods prefer this.
   */
  async sendRaw(line: string, opts?: SendCommandOptions): Promise<string> {
    if (opts?.beforeSend) await opts.beforeSend();
    if (this.lateDrain && !this.collector) await this.lateDrain.done;
    if (!this.port?.isOpen || this.status !== "connected") {
      throw new Error("not connected");
    }
    if (this.collector) {
      throw new Error("another command is in flight");
    }

    const scopedDefaults = /^defaults (?:pid|rates|filters)$/.test(line.trim());
    const idleMs = opts?.idleMs ?? (scopedDefaults ? DEFAULTS_REPLY_IDLE_MS : DEFAULT_IDLE_MS);
    const timeoutMs = opts?.timeoutMs ?? (line === "save" ? 15000 : DEFAULT_TIMEOUT_MS);

    const responsePromise = new Promise<string>((resolve, reject) => {
      this.collector = new ResponseCollector(
        (text) => {
          this.collector = null;
          // Idle gap without the end line: the tail may still come; drain it before the next command.
          if (scopedDefaults && !text.split(/\r?\n/).some((l) => isDefaultsReplyEnd(l))) this.armLateDrain();
          resolve(text);
        },
        (err) => {
          this.collector = null;
          if (scopedDefaults) this.armLateDrain(); // the reply may still arrive late
          // A truncated framed snapshot can leave late USB bytes in flight.
          // Reconnect rather than risk attributing them to a later command.
          if (line === "save" || ((line === "pid_diag" || line.startsWith("pid_diag ") || line === "barometer" || line === "storage" || line === "flash_info" || line.startsWith("sd ") || line.startsWith("blackbox ") || line === "diff all" || line === "dump all" || line === "sensors" || line === "calibration" || line === "timing" || line === "timing_profile" || line.startsWith("timing_profile ") || line === "loop_rate" || line === "mixer" || line === "ports" || line === "modes" || (line.startsWith("mode_range ") || line.startsWith("control_source "))) && /terminator missing/.test(err.message))) void this.disconnect();
          reject(err);
        },
        { idleMs, timeoutMs, maxChars: opts?.maxResponseChars, endLine: scopedDefaults ? isDefaultsReplyEnd : undefined,
          endMarker: (line === "timing_profile" || line.startsWith("timing_profile ")) ? "timing_profile_end: 1" : line === "barometer" ? "barometer_end: 1" : line === "flash_info" ? "flash_info_end: 1" : line.startsWith("sd read") ? "sd_data_end: 1" : line.startsWith("blackbox ") ? "blackbox_end: 1" : line.startsWith("sd ") ? "sd_end: 1" : (line === "pid_diag" || line.startsWith("pid_diag ")) ? "pid_diag_end: 1" : line === "storage" ? "storage_end: 1" : (line === "diff all" || line === "dump all") ? "# config_end: 1" : line === "ports" ? "ports_end: 1" : (line === "modes" || (line.startsWith("mode_range ") || line.startsWith("control_source "))) ? "modes_end: 1" : line === "timing" ? "timing_end: 1" : line === "loop_rate" ? "loop_rate_end: 1" : line === "mixer" ? "mixer_end: 1" : line === "sensors" ? "sensors_end: 1" : line === "calibration" ? "calibration_end: 1" : undefined }
      );
    });

    const wireCmd = line.trim();
    this.sentCommands.push(wireCmd);
    const wire = encodeCommand(wireCmd);
    try {
      this.port.write(wire);
    } catch (e) {
      // A throwing write must not leave a stale collector behind (every later command would be "in flight").
      const c = this.collector as ResponseCollector | null;
      this.collector = null;
      void responsePromise.catch(() => {});
      c?.cancel(e instanceof Error ? e : new Error(String(e)));
      if (scopedDefaults) this.armLateDrain(); // part of the line may have gone out
      throw e;
    }

    return responsePromise;
  }

  async getVersion(opts?: SendCommandOptions): Promise<string> {
    const raw = await this.sendCommand("version", opts);
    return parseVersionLine(raw);
  }

  async getStatus(opts?: SendCommandOptions): Promise<ParsedStatus> {
    const raw = await this.sendCommand("status", opts);
    return parseStatus(raw);
  }

  /**
   * UI-confirmed arm check only — never called from connect(). N2: re-reads
   * `status` and sends `arm` only when it reports `arm_cli: check`; firmware
   * without it really arms on `arm`, so this throws and sends nothing.
   */
  async arm(opts?: SendCommandOptions): Promise<string> {
    if (!armCliIsCheckOnly(await this.getStatus(opts))) throw new Error(ARM_CLI_OLDER_FIRMWARE_TEXT);
    return this.sendCommand("arm", opts);
  }

  async disarm(opts?: SendCommandOptions): Promise<string> {
    return this.sendCommand("disarm", opts);
  }

  async reboot(opts?: SendCommandOptions): Promise<string> {
    return this.sendCommand("reboot", opts);
  }

  // --- Settings (FW-locked first-12 keys) ---

  async getSetting(
    key: SettingsKey,
    opts?: SendCommandOptions
  ): Promise<{ key: SettingsKey; value: string }> {
    if (!isSettingsKey(key)) {
      throw new Error(`unsupported settings key: ${String(key)}`);
    }
    const raw = await this.sendRaw(`get ${key}`, opts);
    const parsed = parseGetReply(raw);
    if (!parsed.ok || parsed.key !== key || parsed.value === undefined) {
      throw new Error(
        `get ${key} failed: ${JSON.stringify(raw.trim())}`
      );
    }
    return { key, value: parsed.value };
  }

  async setSetting(
    key: SettingsKey,
    value: string,
    opts?: SendCommandOptions
  ): Promise<{ key: SettingsKey; value: string }> {
    if (!isSettingsKey(key)) {
      throw new Error(`unsupported settings key: ${String(key)}`);
    }
    const raw = await this.sendRaw(`set ${key} ${value}`, opts);
    const parsed = parseSetReply(raw);
    if (!parsed.ok || parsed.key !== key || parsed.value === undefined) {
      // FW refusal lines ("set failed…", "unknown key") are surfaced verbatim.
      const first = raw.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
      if (/^set failed\b/.test(first) || first === "unknown key") throw new Error(first);
      throw new Error(
        `set ${key} failed: ${JSON.stringify(raw.trim())}`
      );
    }
    return { key, value: parsed.value };
  }

  async saveSettings(opts?: SendCommandOptions): Promise<void> {
    const before=parseStorage(await this.sendCommand("storage",opts));
    if(before.backend!=="flash"||before.armed||before.benchActive||before.calibrationActive)throw new Error("Controller flash save unavailable: disarm and stop bench motors; mock/RAM save is not durable");
    const raw=await this.sendRaw("save",opts);
    if(!isVerifiedFlashSave(raw))throw new Error(`Save was not verified: ${raw.trim()}`);
    const after=parseStorage(await this.sendCommand("storage",opts));
    if(after.backend!=="flash"||after.dirty||after.state!=="saved")throw new Error("Post-save verification failed");
  }

  /**
   * Scoped defaults (D1): `defaults pid|rates|filters`. Nothing is saved (FC
   * storage goes dirty). Returns the parsed reply; an FC error line, an older
   * FC or an incomplete frame are results, not exceptions. Transport errors
   * (timeout, disconnect, size cap) throw: the outcome is then unknown.
   */
  async restoreDefaultsGroup(group: DefaultsGroup, opts?: SendCommandOptions): Promise<DefaultsGroupResult> {
    if (!isDefaultsGroup(group)) throw new Error(`unsupported defaults group: ${String(group)}`);
    const raw = await this.sendCommand(`defaults ${group}`, opts);
    return parseDefaultsGroupReply(raw, group);
  }

  /**
   * Bare `defaults`. FW with scoped defaults answers `defaults_error:
   * group_required ...` (thrown verbatim); only older FW answers
   * `defaults restored`. Does not auto-save. The UI no longer sends it.
   */
  async restoreDefaults(
    opts?: SendCommandOptions
  ): Promise<Record<SettingsKey, string>> {
    const raw = await this.sendRaw("defaults", opts);
    const err = raw.split(/\r?\n/).map((l) => l.trim()).find((l) => l.startsWith(DEFAULTS_ERROR_PREFIX));
    if (err) throw new Error(err);
    const parsed = parseDefaultsReply(raw);
    if (!parsed.ok) {
      throw new Error(
        `defaults failed: ${JSON.stringify(raw.trim())}`
      );
    }
    return this.getAllSettings(opts);
  }

  async getAllSettings(
    opts?: SendCommandOptions
  ): Promise<Record<SettingsKey, string>> {
    const out = {} as Record<SettingsKey, string>;
    for (const key of SETTINGS_KEYS) {
      if (isOptionalSettingsKey(key)) {
        // Schema 8 notch / schema 9 RPM keys: an older FC answers "unknown key" -> omitted (unknown), never defaulted.
        const raw = await this.sendRaw(`get ${key}`, opts);
        const parsed = parseGetReply(raw);
        if (parsed.unknown) continue;
        if (!parsed.ok || parsed.key !== key || parsed.value === undefined) throw new Error(`get ${key} failed: ${JSON.stringify(raw.trim())}`);
        out[key] = parsed.value;
        continue;
      }
      const { value } = await this.getSetting(key, opts);
      out[key] = value;
    }
    return out;
  }
}

/** Convenience: enumerate via default AutoTransportFactory. */
export async function enumeratePorts(): Promise<PortInfo[]> {
  return new AutoTransportFactory().enumerate();
}
