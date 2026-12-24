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
  parseConfigurationExport,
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
  modeCount: 2 | 4;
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
const UNSAFE_RESTORE = /^(?:save|reboot|arm|motor(?:_|$)|bench|bl)(?:\s|$)/;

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
  for (const line of lines.slice(1, -1)) {
    if (!line.startsWith("# ")) commands.push(line);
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
    if (command === "save" || UNSAFE_RESTORE.test(command)) {
      return { status: "refused", reason: `Restore refused: unsafe command ${JSON.stringify(command)} is not applied.`, appliedCount: 0, total };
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
      return {
        status: "error",
        appliedCount,
        total,
        index,
        command,
        reply: message,
        reason: `Restore stopped at command ${index} of ${total}: ${command}. Controller reply: ${message}. ${appliedCount} command${appliedCount === 1 ? "" : "s"} already applied to RAM; nothing was saved to flash.`,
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
