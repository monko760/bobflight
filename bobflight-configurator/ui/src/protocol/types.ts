import {isBoardAlignmentCommand,isSettingsKey,validateSettingValue} from "@bobflight/protocol";
/**
 * Re-export protocol types; keep BobFlightHost + ALLOWED_CLI_COMMANDS for UI.
 */
export type {
  PortInfo,
  ConnectionStatus,
  CliCommand,
  MotorPulsePercent,
  ConnectOptions,
  ParsedStatus,
  SettingsKey,
} from "@bobflight/protocol";

export type { WebSerialRequestPortOptions } from "@bobflight/protocol";

export { SETTINGS_KEYS } from "@bobflight/protocol";

import type { CliCommand, SdReadResult } from "@bobflight/protocol";
import type {
  ConnectOptions,
  ConnectionStatus,
  ParsedStatus,
  PortInfo,
  SettingsKey,
  WebSerialRequestPortOptions,
  DefaultsGroup,
  DefaultsGroupResult,
} from "@bobflight/protocol";

export const ALLOWED_CLI_COMMANDS: readonly CliCommand[] = [
  "help", "ports", "modes", "storage", "save", "diff all", "dump all",
  "version", "sd probe", "sd status", "sd cancel",
  "blackbox start", "blackbox stop", "blackbox status",
  "pid_diag", "pid_diag status", "pid_diag start", "pid_diag start rx", "pid_diag stop",
  "barometer", "flash_info", "timing", "timing_profile", "timing_profile start", "timing_profile stop", "status", "sensors", "calibration", "calibration_cancel", "calibrate_gyro",
  "calibrate_accel level", "calibrate_accel start", "calibrate_accel apply", "calibrate_accel cancel",
  "calibrate_accel +x", "calibrate_accel -x", "calibrate_accel +y",
  "calibrate_accel -y", "calibrate_accel +z", "calibrate_accel -z",
  "arm",
  "bench_switch",
  "bench_stop",
  "bench_status",
  "receiver",
  "disarm",
  "reboot", "bl", "bl discard",
  "get loop_rate_hz", "set loop_rate_hz 1000", "set loop_rate_hz 4000", "set loop_rate_hz 8000", "loop_rate",
  "filters", "get gyro_notch1_hz", "get gyro_notch1_cutoff_hz", "get gyro_notch2_hz", "get gyro_notch2_cutoff_hz",
  "rpm_filter", "get rpm_filter_harmonics", "get rpm_filter_min_hz", "get rpm_filter_q_x100", "get motor_poles",
  // Schema 10 motor_direction: exactly the two known tokens (an unknown token is never sent).
  "get motor_direction", "set motor_direction props-out", "set motor_direction props-in", "mixer",
] as const;

/** Exact single-line UI input; preserve complete arguments, never just a verb. */
export function parseCliInput(raw: string): CliCommand | null {
  if (/[\x00-\x1f\x7f]/.test(raw)) return null; // reject multiline/control injection
  const cmd = raw.trim().toLowerCase().replace(/ +/g, " ");
  if(isBoardAlignmentCommand(cmd))return cmd as CliCommand;
  const rateGet=/^get (rate_(?:max|center|expo)_(?:roll|pitch|yaw))$/.exec(cmd);
  if(rateGet&&isSettingsKey(rateGet[1]))return cmd as CliCommand;
  const rateSet=/^set (rate_(?:max|center|expo)_(?:roll|pitch|yaw)) (-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)$/.exec(cmd);
  if(rateSet&&isSettingsKey(rateSet[1])&&validateSettingValue(rateSet[1],Number(rateSet[2])))return cmd as CliCommand;
  // Preserve the existing explicit bench command spelling restriction.
  if ((cmd === "bench_switch" || cmd === "bench_stop") && raw.trim() !== cmd) return null;
  if (/^sd read (?:0|[1-9][0-9]{0,9})$/.test(cmd) && Number(cmd.slice(8)) <= 4294967295) return cmd as CliCommand;
  // R0b patterned allow (FW PR #49): get erpm/telem m1..4, get/set dshot_bidir on|off
  if (
    /^get erpm_m[1-4]$/.test(cmd) ||
    /^get dshot_telem_m[1-4]$/.test(cmd) ||
    cmd === "get dshot_bidir" ||
    cmd === "set dshot_bidir on" ||
    cmd === "set dshot_bidir off"
  ) {
    return cmd as CliCommand;
  }
  // Schema 8 gyro notches: plain decimal values only (FW decides validity).
  if (/^set gyro_notch[12]_(?:cutoff_)?hz (?:0|[1-9]\d{0,3})(?:\.\d{1,6})?$/.test(cmd)) return cmd as CliCommand;
  // Schema 9 RPM filter: plain whole numbers only (FW decides validity).
  if (/^set (?:rpm_filter_(?:harmonics|min_hz|q_x100)|motor_poles) (?:0|[1-9]\d{0,3})$/.test(cmd)) return cmd as CliCommand;
  return (ALLOWED_CLI_COMMANDS as readonly string[]).includes(cmd) ? cmd as CliCommand : null;
}

/** Lines a StoragePanel storage sequence may send (load, save, export). */
export type StorageSequenceCommand = "storage" | "save" | "diff all" | "dump all";
export function isStorageSequenceCommand(cmd: string): cmd is StorageSequenceCommand {
  return cmd === "storage" || cmd === "save" || cmd === "diff all" || cmd === "dump all";
}

export function isBootloaderCommand(cmd: CliCommand): boolean {
  return cmd === "bl" || cmd === "bl discard";
}

/** Per-call options for gated host commands (P1 CommandGate FIFO). */
export interface HostCallOptions {
  /** Abort drops the command while it is still waiting in the shared CommandGate queue (unmount / tab leave). */
  signal?: AbortSignal;
}

/** Thin host surface — mirrors BobFlightCliClient for screens. */
export interface BobFlightHost {
  enumeratePorts(): Promise<PortInfo[]>;
  /** Browser user-gesture: navigator.serial.requestPort via Protocol. */
  requestWebSerialPort?(opts?: {
    filters?: Array<{ usbVendorId?: number; usbProductId?: number }>;
  }): Promise<PortInfo>;
  connect(options: ConnectOptions): Promise<void>;
  disconnect(): Promise<void>;
  sendCommand(cmd: CliCommand, opts?: HostCallOptions): Promise<string>;
  getVersion(opts?: HostCallOptions): Promise<string>;
  getStatus(opts?: HostCallOptions): Promise<ParsedStatus>;
  getConnectionStatus(): ConnectionStatus;
  /** True ONLY when currently connected via real WebSerial/serial transport (not mock). */
  isLiveConnection?(): boolean;
  onLine(cb: (line: string) => void): () => void;
  onStatus(cb: (s: ConnectionStatus) => void): () => void;
  getLastError(): string | null;
  /**
   * One `sd read <N>` through the shared CommandGate (protocol SdSectorReader):
   * the gate is held until `sd_data_end: 1` for that sector arrives; never
   * pipelined. Optional: hosts without it cannot download from the SD card.
   */
  readSdSector?(sector: number): Promise<SdReadResult>;
  /**
   * True while a settings storage action (flash save, `defaults`, `storage`
   * read such as the StoragePanel refresh) is in flight on any page.
   * Optional: hosts without it report no storage activity.
   */
  storageActionPending?(): boolean;
  /**
   * Runs one StoragePanel storage sequence (load, save or export) holding the
   * shared CommandGate for the WHOLE sequence, not per command. With the P1
   * FIFO gate it waits in the queue like any command (save: write priority)
   * and rejects with the gate's busy refusal (queue full), queue timeout or
   * cancel before anything is sent. Optional: hosts without it run the lines
   * one by one.
   */
  runStorageSequence?<T>(work: (send: (cmd: StorageSequenceCommand) => Promise<string>) => Promise<T>, opts?: HostCallOptions & { priority?: "write" | "normal" }): Promise<T>;
  /** Called when `storageActionPending()` may have changed; returns an unsubscribe. */
  onStorageActivity?(cb: () => void): () => void;

  /**
   * Chrome/Edge Web Serial picker (user gesture). Registers port and returns
   * PortInfo with a `webserial:` path. Not available on mock-only hosts.
   */
  requestPort(opts?: WebSerialRequestPortOptions): Promise<PortInfo>;

  /** Optional: refresh already-granted Web Serial ports via getPorts(). */
  refreshWebSerialPorts?(): Promise<PortInfo[]>;

  /** Settings — mirrors BobFlightCliClient (FW-locked first-12 keys). */
  getSetting(key: SettingsKey, opts?: HostCallOptions): Promise<{ key: SettingsKey; value: string }>;
  setSetting(
    key: SettingsKey,
    value: string,
    opts?: HostCallOptions,
  ): Promise<{ key: SettingsKey; value: string }>;
  saveSettings(opts?: HostCallOptions): Promise<void>;
  /** Bare `defaults`: FW with scoped defaults refuses it (`defaults_error: group_required ...`). The UI does not call it. */
  restoreDefaults(opts?: HostCallOptions): Promise<Record<SettingsKey, string>>;
  /**
   * Scoped defaults `defaults pid|rates|filters` through the shared
   * CommandGate (write class, tracked as a storage action). Nothing is saved.
   * Resolves with the parsed FW reply; throws only when nothing was sent
   * (isGateNotSent: busy, queue timeout, cancel, disconnect, session change)
   * or the transport failed (outcome unknown). Optional: hosts without it
   * cannot restore per-tab defaults.
   */
  restoreDefaultsGroup?(group: DefaultsGroup, opts?: HostCallOptions): Promise<DefaultsGroupResult>;
  getAllSettings(opts?: HostCallOptions): Promise<Record<SettingsKey, string>>;
  /**
   * Send one already-validated backup command through the shared CommandGate.
   * Uses the client's free-form path so export `set` lines can be replayed.
   * Never used for `save`. Optional: hosts without it cannot restore a backup.
   */
  sendBackupCommand?(cmd: string, opts?: HostCallOptions): Promise<string>;
}
