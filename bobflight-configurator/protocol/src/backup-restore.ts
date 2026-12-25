/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * Backup / restore of BobFlight configuration exports (`diff all` / `dump all`).
 *
 * Parsing delegates every header and command line to `parseConfigurationExport`
 * so schema lists and command allowlists stay in storage.ts. Restore applies
 * commands to RAM only and never sends `save`.
 */
import {
  CONFIG_EXPORT_MAX_BYTES,
  STORAGE_SCOPE_V14,
  PROFILE_SELECTORS,
  parseConfigurationExport,
  profileSelectorFor,
  scopeHasProfiles,
  scopeHasAntigravityDmin,
  scopeHasThrottleShaping,
  isAntigravityDminKey,
  isThrottleShapingKey,
  scopeHasMotorOutputLimit,
  type ConfigurationExport,
} from "./storage";

export const BACKUP_BLOCKED_LAST_ERRORS = ["fresh_install_required", "invalid_record", "newer_settings"] as const;
export type BackupBlockedLastError = (typeof BACKUP_BLOCKED_LAST_ERRORS)[number];

export class BackupFileError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "BackupFileError";
  }
}

export interface ParsedBackupFile {
  board: string;
  firmware: string;
  schema: string;
  kind: "diff" | "dump";
  modeCount: 2 | 4 | 8;
  accelCalibrated: "yes" | "no" | null;
  commands: string[];
  raw: string;
}

export interface BoardMatchResult {
  ok: boolean;
  reason: string;
  backupBoard: string;
  connectedBoard: string;
}

export interface RestoreGuardState {
  connected: boolean;
  postFlashGate: boolean;
  armed: boolean;
  benchActive: boolean;
  calibrationActive: boolean;
  backend: string | null | undefined;
  lastError: string | null | undefined;
  backupBoard: string | null | undefined;
  connectedBoard: string | null | undefined;
  commandCount: number;
}

export interface RestoreProgress {
  index: number;
  total: number;
  command: string;
}

export interface RestoreSequenceOptions {
  send: (command: string) => Promise<string>;
  commands: readonly string[];
  guards: RestoreGuardState;
  signal?: AbortSignal;
  shouldCancel?: () => boolean;
  onProgress?: (progress: RestoreProgress) => void;
}

export type RestoreSequenceResult =
  | { status: "refused"; reason: string; appliedCount: 0; total: number }
  | { status: "ok"; appliedCount: number; total: number }
  | { status: "cancelled"; reason: string; appliedCount: number; total: number }
  | {
      status: "error";
      reason: string;
      appliedCount: number;
      total: number;
      index: number;
      command: string;
      reply: string;
    };

const KIND_LINE = /^# kind: (diff|dump)$/;

function commandExport(cmd: string): string {
  return [
    "# bobflight_config: 1",
    "# schema: 14",
    "# board: restore-check",
    "# firmware: restore-check",
    "# kind: dump",
    "# mode_count: 4",
    `# scope: ${STORAGE_SCOPE_V14}`,
    "# excludes: gyro_calibration",
    "# accel_calibrated: no",
    "# accel_bias: 0 0 0",
    "# accel_scale: 1 1 1",
    "# accel_storage: not-calibrated",
    "# calibration_restore: metadata-only-recalibrate-if-flash-lost",
    cmd,
    "# config_end: 1",
    "",
  ].join("\n");
}

/**
 * Fail-closed check for one restore CLI line. The raw line must already be
 * trimmed, must not contain control characters or semicolons, and must be a
 * command `parseConfigurationExport` accepts. `storage.ts` stays the allowlist.
 */
export function assertSafeBackupCommand(cmd: string): void {
  if (typeof cmd !== "string" || cmd.length === 0) throw new Error(`refused backup command: ${JSON.stringify(cmd)}`);
  if (cmd !== cmd.trim()) throw new Error(`refused backup command: ${JSON.stringify(cmd)}`);
  if (/[\x00-\x1f\x7f;]/.test(cmd)) throw new Error(`refused backup command: ${JSON.stringify(cmd)}`);
  try {
    parseConfigurationExport(commandExport(cmd), "dump");
  } catch (e) {
    throw new Error(`refused backup command: ${JSON.stringify(cmd)}${e instanceof Error ? ` (${e.message})` : ""}`);
  }
}

/** True when a restore line is not an exact, parser-accepted backup command. */
export function isUnsafeBackupCommand(cmd: string): boolean {
  try {
    assertSafeBackupCommand(cmd);
    return false;
  } catch {
    return true;
  }
}

function utf8Bytes(raw: string): number {
  return new TextEncoder().encode(raw).length;
}

function headerMap(raw: string): Map<string, string> {
  const headers = new Map<string, string>();
  for (const line of raw.trim().split(/\r?\n/)) {
    if (!line.startsWith("# ")) continue;
    const m = /^# ([a-z_]+): (.+)$/.exec(line);
    if (m) headers.set(m[1], m[2]);
  }
  return headers;
}

function commandLines(raw: string): string[] {
  const lines = raw.trim().split(/\r?\n/);
  const commands: string[] = [];
  const notchOff = new Set<string>();
  for (const line of lines.slice(1, -1)) {
    if (line.startsWith("# ")) continue;
    // Firmware checks each notch line against the current other half. Export order
    // (cutoff, then centre) is only safe onto defaults. Turn the centre off first
    // so a restore onto a board that already has the notch on can apply the pair.
    const cutoff = /^set gyro_notch([12])_cutoff_hz /.exec(line);
    const off = cutoff ? `set gyro_notch${cutoff[1]}_hz 0` : "";
    if (cutoff && !notchOff.has(cutoff[1]) && commands.at(-1) !== off) {
      commands.push(off);
      notchOff.add(cutoff[1]);
    } else if (cutoff) {
      notchOff.add(cutoff[1]);
    }
    commands.push(line);
  }
  return commands;
}

function detectKind(raw: string): "diff" | "dump" {
  const lines = raw.trim().split(/\r?\n/);
  const hits = lines.filter((l) => l.startsWith("# kind:") || l.startsWith("# kind "));
  if (hits.length === 0) throw new BackupFileError("Backup file is missing a # kind: diff or # kind: dump header.");
  if (hits.length > 1) throw new BackupFileError("Backup file has more than one kind header.");
  const m = KIND_LINE.exec(hits[0]);
  if (!m) throw new BackupFileError(`Backup file kind header is malformed: ${JSON.stringify(hits[0])}. Expected # kind: diff or # kind: dump.`);
  return m[1] as "diff" | "dump";
}

/** Parse a `.txt` backup. Size is UTF-8 bytes; command safety is delegated to parseConfigurationExport. */
export function parseBackupFile(raw: string): ParsedBackupFile {
  if (typeof raw !== "string") throw new BackupFileError("Backup file could not be read as text.");
  const bytes = utf8Bytes(raw);
  if (bytes > CONFIG_EXPORT_MAX_BYTES) {
    throw new BackupFileError(`Backup file is ${bytes} bytes; the limit is ${CONFIG_EXPORT_MAX_BYTES} bytes.`);
  }
  const kind = detectKind(raw);
  let parsed: ConfigurationExport;
  try {
    parsed = parseConfigurationExport(raw, kind);
  } catch (e) {
    throw new BackupFileError(e instanceof Error ? e.message : String(e));
  }
  const headers = headerMap(parsed.raw);
  const schema = headers.get("schema") ?? "";
  const accel = headers.get("accel_calibrated");
  return {
    board: parsed.board,
    firmware: parsed.firmware,
    schema,
    kind: parsed.kind,
    modeCount: parsed.modeCount,
    accelCalibrated: accel === "yes" || accel === "no" ? accel : null,
    commands: commandLines(parsed.raw),
    raw: parsed.raw,
  };
}

export const RESTORE_NEEDS_ANTIGRAVITY_DMIN_TEXT =
  "Restore refused: this backup contains Anti-Gravity / D-Min settings, and the connected firmware has none. Requires newer firmware. Nothing was sent.";
export const RESTORE_NEEDS_THROTTLE_SHAPING_TEXT =
  "Restore refused: this backup contains throttle shaping settings, and the connected firmware has none. Requires newer firmware. Nothing was sent.";

export const RESTORE_NEEDS_MOTOR_OUTPUT_LIMIT_TEXT =
  "Restore refused: this backup contains motor output limit settings, and the connected firmware has none. Requires newer firmware. Nothing was sent.";

export const RESTORE_NEEDS_PROFILES_TEXT =
  "Restore refused: this backup selects PID or rate profiles, and the connected firmware has none. Requires newer firmware.";

/**
 * The commands to send for this backup on the connected firmware (P2 profiles).
 *
 * A backup without selector lines (older firmware, or a diff where only profile 1 was
 * tuned) means profile 1. On firmware with profiles, `set <selector> 1` is put before
 * the first such setting, so the tune never lands in whichever profile is active.
 * A backup with selector lines is refused as a whole on firmware without profiles.
 * `liveScope` is the `storage` scope just read; without it nothing is added.
 */
export function planRestoreCommands(commands: readonly string[], liveScope: string | null | undefined): { commands: string[]; refusal: string | null } {
  const selects = (line: string) => PROFILE_SELECTORS.some((s) => line.startsWith(`set ${s} `));
  if (!liveScope) return { commands: [...commands], refusal: null };
  /* P3 / P4: refuse the whole restore up front when the backup carries keys the connected
   * firmware does not have, so no earlier command is applied before the unknown key fails. */
  const setKey = (line: string) => /^set (\S+) /.exec(line)?.[1] ?? "";
  if (!scopeHasMotorOutputLimit(liveScope) && commands.some((line) => setKey(line) === "motor_output_limit")) {
    return { commands: [...commands], refusal: RESTORE_NEEDS_MOTOR_OUTPUT_LIMIT_TEXT };
  }
  if (!scopeHasThrottleShaping(liveScope) && commands.some((line) => isThrottleShapingKey(setKey(line)))) {
    return { commands: [...commands], refusal: RESTORE_NEEDS_THROTTLE_SHAPING_TEXT };
  }
  if (!scopeHasAntigravityDmin(liveScope) && commands.some((line) => isAntigravityDminKey(setKey(line)))) {
    return { commands: [...commands], refusal: RESTORE_NEEDS_ANTIGRAVITY_DMIN_TEXT };
  }
  if (!scopeHasProfiles(liveScope)) {
    return { commands: [...commands], refusal: commands.some(selects) ? RESTORE_NEEDS_PROFILES_TEXT : null };
  }
  const chosen = new Set<string>();
  const out: string[] = [];
  for (const line of commands) {
    const key = /^set (\S+) /.exec(line)?.[1] ?? "";
    const owner = profileSelectorFor(key);
    if (owner && !chosen.has(owner)) {
      out.push(`set ${owner} 1`);
      chosen.add(owner);
    }
    if (selects(line)) chosen.add(key);
    out.push(line);
  }
  return { commands: out, refusal: null };
}

function verifiedBoard(value: string | null | undefined): string | null {
  if (value == null) return null;
  const token = value.trim();
  if (!token || token.toLowerCase() === "unknown") return null;
  return token;
}

/** Fail-closed board match: missing, blank, unknown, or unequal boards refuse. */
export function matchBackupBoard(backupBoard: string | null | undefined, connectedBoard: string | null | undefined): BoardMatchResult {
  const backup = verifiedBoard(backupBoard);
  const connected = verifiedBoard(connectedBoard);
  const backupLabel = backup ?? (backupBoard == null || String(backupBoard).trim() === "" ? "(missing)" : String(backupBoard).trim());
  const connectedLabel = connected ?? (connectedBoard == null || String(connectedBoard).trim() === "" ? "(missing)" : String(connectedBoard).trim());
  if (!connected) {
    return {
      ok: false,
      backupBoard: backupLabel,
      connectedBoard: connectedLabel,
      reason: `Restore refused: the connected controller's board could not be verified (reported ${connectedLabel}). Backup board: ${backupLabel}.`,
    };
  }
  if (!backup) {
    return {
      ok: false,
      backupBoard: backupLabel,
      connectedBoard: connectedLabel,
      reason: `Restore refused: the backup board could not be verified (reported ${backupLabel}). Connected board: ${connectedLabel}.`,
    };
  }
  if (backup !== connected) {
    return {
      ok: false,
      backupBoard: backup,
      connectedBoard: connected,
      reason: `Restore refused: backup board ${backup} does not match connected board ${connected}.`,
    };
  }
  return { ok: true, backupBoard: backup, connectedBoard: connected, reason: `Board match: backup ${backup} matches connected ${connected}.` };
}

export function restoreRefusalReason(g: RestoreGuardState): string | null {
  if (!g.connected) return "Restore refused: not connected.";
  if (g.postFlashGate) return "Restore refused: reconnect and verify the controller after flashing first.";
  if (g.armed) return "Restore refused: disarm before restoring settings.";
  if (g.benchActive) return "Restore refused: stop motor tests before restoring settings.";
  if (g.calibrationActive) return "Restore refused: finish calibration before restoring settings.";
  if (g.backend !== "flash" && g.backend !== "host_sim") {
    return `Restore refused: unsupported storage backend${g.backend ? ` (${g.backend})` : ""}.`;
  }
  if (g.lastError && (BACKUP_BLOCKED_LAST_ERRORS as readonly string[]).includes(g.lastError)) {
    return `Restore refused: controller storage last_error is ${g.lastError}.`;
  }
  const boards = matchBackupBoard(g.backupBoard, g.connectedBoard);
  if (!boards.ok) return boards.reason;
  if (g.commandCount === 0) return "Restore refused: this backup has 0 commands, so there is nothing to apply.";
  return null;
}

/** True when a controller reply is an error, refusal, unknown command, or empty. */
export function restoreReplyFailed(reply: string): boolean {
  const text = String(reply ?? "").replace(/\r\n/g, "\n").trim();
  if (!text) return true;
  const first = text.split("\n")[0].trim();
  if (first === "unknown key" || first === "unknown — try help") return true;
  if (/^set failed\b/.test(first)) return true;
  if (/^(?:err(?:or)?|invalid|usage)\b/i.test(first)) return true;
  if (/\brefused\b/i.test(first) || /\bfailed\b/i.test(first)) return true;
  return false;
}

function cancelled(o: RestoreSequenceOptions): boolean {
  return !!o.signal?.aborted || !!o.shouldCancel?.();
}

/**
 * Apply backup commands sequentially. Refuses fail-closed before any send.
 * Stops on the first error or cancel. Never sends `save`.
 */
export async function runRestoreSequence(o: RestoreSequenceOptions): Promise<RestoreSequenceResult> {
  const total = o.commands.length;
  const refusal = restoreRefusalReason({ ...o.guards, commandCount: total });
  if (refusal) return { status: "refused", reason: refusal, appliedCount: 0, total };
  for (const command of o.commands) {
    try {
      assertSafeBackupCommand(command);
    } catch (e) {
      return { status: "refused", reason: e instanceof Error ? e.message : `Restore refused: unsafe command ${JSON.stringify(command)} is not applied.`, appliedCount: 0, total };
    }
  }

  let appliedCount = 0;
  for (let i = 0; i < o.commands.length; i++) {
    if (cancelled(o)) {
      return {
        status: "cancelled",
        appliedCount,
        total,
        reason: `Restore cancelled after ${appliedCount} of ${total} commands were applied to RAM. Nothing was saved to flash.`,
      };
    }
    const command = o.commands[i];
    const index = i + 1;
    o.onProgress?.({ index, total, command });
    let reply = "";
    try {
      reply = await o.send(command);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const disconnected = /disconnected/i.test(message);
      const noReply = disconnected || /timed out|empty response|not connected/i.test(message);
      return {
        status: "error",
        appliedCount,
        total,
        index,
        command,
        reply: message,
        reason: noReply
          ? `Restore stopped at command ${index} of ${total}: ${command}. ${disconnected ? "Transport/connection error" : "No reply was received from the controller"}; the command may or may not have been applied to RAM. ${appliedCount} command${appliedCount === 1 ? "" : "s"} already applied to RAM; nothing was saved to flash.`
          : `Restore stopped at command ${index} of ${total}: ${command}. Controller reply: ${message}. ${appliedCount} command${appliedCount === 1 ? "" : "s"} already applied to RAM; nothing was saved to flash.`,
      };
    }
    if (restoreReplyFailed(reply)) {
      const shown = reply.trim() || "(empty reply)";
      return {
        status: "error",
        appliedCount,
        total,
        index,
        command,
        reply: shown,
        reason: `Restore stopped at command ${index} of ${total}: ${command}. Controller reply: ${shown}. ${appliedCount} command${appliedCount === 1 ? "" : "s"} already applied to RAM; nothing was saved to flash.`,
      };
    }
    appliedCount++;
  }
  return { status: "ok", appliedCount, total };
}
