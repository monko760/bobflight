/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * Read-only settings comparison for BobFlight configuration exports.
 *
 * Validation reuses `parseBackupFile` / `parseConfigurationExport` so schema
 * lists, command allowlists, and `CONFIG_EXPORT_MAX_BYTES` stay in storage.ts
 * and backup-restore.ts. Restore-only notch-off insertions from
 * `parseBackupFile().commands` are not used: comparison reads the original
 * export command lines.
 */
import { BackupFileError, parseBackupFile, type ParsedBackupFile } from "./backup-restore";
import { profileSelectorFor, type ProfileSelector } from "./storage";

export const SETTINGS_DIFF_GROUPS = [
  "PID",
  "Rates",
  "Filters/Notches/RPM",
  "Receiver/Modes",
  "Motors/DShot",
  "Power",
  "Board Alignment",
  "Other",
] as const;

export type SettingsDiffGroup = (typeof SETTINGS_DIFF_GROUPS)[number];

export const SETTINGS_DIFF_READ_ONLY_NOTICE =
  "Read-only comparison — never changes controller RAM or flash";

export const SETTINGS_DIFF_CALIBRATION_NOTE =
  "Calibration lines in exports are diagnostic metadata, not compared or replayed.";

export const SETTINGS_DIFF_BACKUP_NOTE =
  "This file is a diff backup. Settings omitted from a diff export were at firmware defaults when it was saved; those omissions are not deletions.";

export const SETTINGS_DIFF_EMPTY_TEXT = "No settings differ from defaults.";

export interface SettingsDiffRow {
  /** Unique per row. P2: settings of profiles 2 and 3 carry the profile, e.g. `PID profile 2: set pid_roll_p`. */
  key: string;
  command: string;
  value: string;
  raw: string;
  group: SettingsDiffGroup;
}

export interface ChangedSettingsResult {
  mode: "changed-vs-defaults";
  board: string;
  firmware: string;
  schema: string;
  kind: "diff" | "dump";
  rows: SettingsDiffRow[];
  groups: Record<SettingsDiffGroup, SettingsDiffRow[]>;
  total: number;
  empty: boolean;
}

export interface SettingsDiffIdentity {
  board: string;
  firmware: string;
  schema: string;
  kind: "diff" | "dump";
}

export interface SettingsDiffChangedEntry {
  entry: string;
  currentValue: string;
  backupValue: string;
  group: SettingsDiffGroup;
  currentRaw: string;
  backupRaw: string;
}

export interface SettingsDiffSideEntry {
  entry: string;
  value: string;
  group: SettingsDiffGroup;
  raw: string;
}

export interface ConfigurationExportDiff {
  mode: "backup-vs-controller";
  controller: SettingsDiffIdentity;
  backup: SettingsDiffIdentity;
  boardMismatch: boolean;
  firmwareMismatch: boolean;
  schemaMismatch: boolean;
  mismatchNotices: string[];
  isDiffBackup: boolean;
  diffBackupNote: string | null;
  calibrationNote: string;
  changed: SettingsDiffChangedEntry[];
  onlyInBackup: SettingsDiffSideEntry[];
  onlyOnController: SettingsDiffSideEntry[];
  unchangedCount: number;
}

export type SettingsDiffReportInput = ChangedSettingsResult | ConfigurationExportDiff;

interface NormalizedEntry {
  /** P2: "PID profile 2: " / "Rate profile 3: " for settings of those profiles; "" for profile 1 and shared settings. */
  scope: string;
  entry: string;
  value: string;
  raw: string;
  group: SettingsDiffGroup;
}

function emptyGroups(): Record<SettingsDiffGroup, SettingsDiffRow[]> {
  return {
    PID: [],
    Rates: [],
    "Filters/Notches/RPM": [],
    "Receiver/Modes": [],
    "Motors/DShot": [],
    Power: [],
    "Board Alignment": [],
    Other: [],
  };
}

/** Original export command lines, without restore-only notch-off insertions. */
export function exportCommandLines(raw: string): string[] {
  const lines = raw.trim().split(/\r?\n/);
  return lines.slice(1, -1).filter((line) => line.length > 0 && !line.startsWith("# "));
}

function setKey(line: string): string | null {
  if (!line.startsWith("set ")) return null;
  const key = line.split(" ")[1];
  return key || null;
}

export function settingsDiffGroup(line: string): SettingsDiffGroup {
  const key = setKey(line);
  if (key) {
    if (key.startsWith("pid_") || key === "min_throttle" || key === "airmode") return "PID";
    if (key.startsWith("rate_")) return "Rates";
    if (
      key === "gyro_lpf_hz" ||
      key === "dterm_lpf_hz" ||
      key.startsWith("gyro_notch") ||
      key.startsWith("rpm_filter_") ||
      key === "motor_poles"
    ) {
      return "Filters/Notches/RPM";
    }
    if (key === "motor_direction" || key === "loop_rate_hz") {
      return key === "motor_direction" ? "Motors/DShot" : "Other";
    }
    if (key.startsWith("align_board_")) return "Board Alignment";
    return "Other";
  }
  if (
    line.startsWith("receiver_uart ") ||
    line === "receiver_uart" ||
    line.startsWith("receiver_map ") ||
    line === "receiver_map" ||
    line.startsWith("mode_range ") ||
    line.startsWith("control_mode ") ||
    line === "control_mode" ||
    line.startsWith("control_source ") ||
    line === "control_source"
  ) {
    return "Receiver/Modes";
  }
  if (line.startsWith("dshot ") || line === "dshot") return "Motors/DShot";
  if (line.startsWith("power_config ") || line === "power_config") return "Power";
  return "Other";
}

/**
 * Normalize one export command into a comparable key and value.
 * Unknown valid lines stay deterministic: the whole line is the key and the
 * value is empty, so nothing is dropped or crashed on.
 */
export function normalizeExportEntry(line: string): Omit<NormalizedEntry, "scope"> {
  const raw = line;
  const group = settingsDiffGroup(line);
  const parts = line.split(" ");
  if (parts[0] === "set" && parts.length >= 3) {
    return { entry: `set ${parts[1]}`, value: parts.slice(2).join(" "), raw, group };
  }
  if (parts[0] === "receiver_uart" && parts.length >= 2) {
    return { entry: "receiver_uart", value: parts.slice(1).join(" "), raw, group };
  }
  if (parts[0] === "receiver_map" && parts.length >= 2) {
    return { entry: "receiver_map", value: parts.slice(1).join(" "), raw, group };
  }
  if (parts[0] === "mode_range" && parts.length >= 6) {
    return { entry: `mode_range ${parts[1]} ${parts[2]}`, value: parts.slice(3).join(" "), raw, group };
  }
  if (parts[0] === "control_mode" && parts.length >= 2) {
    return { entry: "control_mode", value: parts.slice(1).join(" "), raw, group };
  }
  if (parts[0] === "control_source" && parts.length >= 2) {
    return { entry: "control_source", value: parts.slice(1).join(" "), raw, group };
  }
  if (parts[0] === "power_config" && parts.length >= 2) {
    return { entry: "power_config", value: parts.slice(1).join(" "), raw, group };
  }
  if (parts[0] === "dshot" && parts.length >= 2) {
    return { entry: "dshot", value: parts.slice(1).join(" "), raw, group };
  }
  return { entry: line, value: "", raw, group };
}

function identityOf(parsed: ParsedBackupFile): SettingsDiffIdentity {
  return { board: parsed.board, firmware: parsed.firmware, schema: parsed.schema, kind: parsed.kind };
}

function parseExport(raw: string): ParsedBackupFile {
  try {
    return parseBackupFile(raw);
  } catch (e) {
    if (e instanceof BackupFileError) throw e;
    throw new BackupFileError(e instanceof Error ? e.message : String(e));
  }
}

const PROFILE_LABEL: Record<ProfileSelector, string> = { pid_profile: "PID profile", rate_profile: "Rate profile" };

/**
 * P2: export lines as comparable settings. A selector line only says which profile the
 * lines after it belong to, so each selector becomes one entry: the profile left active
 * at the end. Settings of profile 1 keep their plain name, so a backup made before
 * profiles existed compares with profile 1.
 */
function profileEntries(raw: string): NormalizedEntry[] {
  const active: Record<ProfileSelector, string> = { pid_profile: "1", rate_profile: "1" };
  const last = new Map<ProfileSelector, NormalizedEntry>();
  const out: NormalizedEntry[] = [];
  for (const line of exportCommandLines(raw)) {
    const normalized = normalizeExportEntry(line);
    const key = setKey(line);
    if (key === "pid_profile" || key === "rate_profile") {
      active[key] = normalized.value;
      last.set(key, { ...normalized, scope: "" });
      continue;
    }
    const owner = key ? profileSelectorFor(key) : null;
    const scope = owner && active[owner] !== "1" ? `${PROFILE_LABEL[owner]} ${active[owner]}: ` : "";
    out.push({ ...normalized, scope, entry: `${scope}${normalized.entry}` });
  }
  return [...out, ...last.values()];
}

function entriesFrom(parsed: ParsedBackupFile): Map<string, NormalizedEntry> {
  return new Map(profileEntries(parsed.raw).map((e) => [e.entry, e]));
}

/** Parse live `diff all` output into grouped changed-vs-defaults rows. */
export function parseChangedSettings(diffRaw: string): ChangedSettingsResult {
  const parsed = parseExport(diffRaw);
  // A selector left at 1 is the default: it only closed the profile blocks of the export.
  const rows: SettingsDiffRow[] = profileEntries(parsed.raw)
    .filter((e) => !(parsed.kind === "diff" && /^set (?:pid|rate)_profile 1$/.test(e.raw)))
    .map((e) => ({ key: e.entry, command: `${e.scope}${e.raw}`, value: e.value, raw: e.raw, group: e.group }));
  const groups = emptyGroups();
  for (const row of rows) groups[row.group].push(row);
  return {
    mode: "changed-vs-defaults",
    board: parsed.board,
    firmware: parsed.firmware,
    schema: parsed.schema,
    kind: parsed.kind,
    rows,
    groups,
    total: rows.length,
    empty: rows.length === 0,
  };
}

function mismatchNotices(controller: SettingsDiffIdentity, backup: SettingsDiffIdentity): {
  boardMismatch: boolean;
  firmwareMismatch: boolean;
  schemaMismatch: boolean;
  notices: string[];
} {
  const boardMismatch = controller.board !== backup.board;
  const firmwareMismatch = controller.firmware !== backup.firmware;
  const schemaMismatch = controller.schema !== backup.schema;
  const notices: string[] = [];
  if (boardMismatch) {
    notices.push(`Board mismatch: backup ${backup.board || "(missing)"} vs controller ${controller.board || "(missing)"}. Read-only inspection is still shown.`);
  }
  if (firmwareMismatch) {
    notices.push(`Firmware mismatch: backup ${backup.firmware || "(missing)"} vs controller ${controller.firmware || "(missing)"}. Read-only inspection is still shown.`);
  }
  if (schemaMismatch) {
    notices.push(`Schema mismatch: backup schema ${backup.schema || "(missing)"} vs controller schema ${controller.schema || "(missing)"}. Schema 13 backups can be inspected against a schema 14 controller.`);
  }
  return { boardMismatch, firmwareMismatch, schemaMismatch, notices };
}

/**
 * Compare a live controller `dump all` against a chosen `.txt` backup (`dump` or `diff`).
 * Invalid or oversized files throw `BackupFileError` before any comparison.
 */
export function diffConfigurationExports(controllerDumpRaw: string, backupRaw: string): ConfigurationExportDiff {
  const backup = parseExport(backupRaw);
  const controller = parseExport(controllerDumpRaw);
  const backupEntries = entriesFrom(backup);
  const controllerEntries = entriesFrom(controller);
  const keys = [...new Set([...controllerEntries.keys(), ...backupEntries.keys()])].sort();
  const changed: SettingsDiffChangedEntry[] = [];
  const onlyInBackup: SettingsDiffSideEntry[] = [];
  const onlyOnController: SettingsDiffSideEntry[] = [];
  let unchangedCount = 0;
  for (const key of keys) {
    const current = controllerEntries.get(key);
    const saved = backupEntries.get(key);
    if (current && saved) {
      if (current.value === saved.value) unchangedCount++;
      else {
        changed.push({
          entry: key,
          currentValue: current.value,
          backupValue: saved.value,
          group: current.group,
          currentRaw: current.raw,
          backupRaw: saved.raw,
        });
      }
    } else if (saved && !current) {
      onlyInBackup.push({ entry: key, value: saved.value, group: saved.group, raw: `${saved.scope}${saved.raw}` });
    } else if (current && !saved) {
      onlyOnController.push({ entry: key, value: current.value, group: current.group, raw: `${current.scope}${current.raw}` });
    }
  }
  const controllerId = identityOf(controller);
  const backupId = identityOf(backup);
  const mismatch = mismatchNotices(controllerId, backupId);
  const isDiffBackup = backup.kind === "diff";
  return {
    mode: "backup-vs-controller",
    controller: controllerId,
    backup: backupId,
    boardMismatch: mismatch.boardMismatch,
    firmwareMismatch: mismatch.firmwareMismatch,
    schemaMismatch: mismatch.schemaMismatch,
    mismatchNotices: mismatch.notices,
    isDiffBackup,
    diffBackupNote: isDiffBackup ? SETTINGS_DIFF_BACKUP_NOTE : null,
    calibrationNote: SETTINGS_DIFF_CALIBRATION_NOTE,
    changed,
    onlyInBackup,
    onlyOnController,
    unchangedCount,
  };
}

function identityLine(label: string, id: SettingsDiffIdentity): string {
  return `${label}: board ${id.board} · firmware ${id.firmware} · schema ${id.schema} · kind ${id.kind}`;
}

/** Equal setting rows say nothing about identity, calibration or restore eligibility. */
export function settingsDiffSummary(input: ConfigurationExportDiff): string | null {
  if (input.changed.length || input.onlyInBackup.length || input.onlyOnController.length) return null;
  return input.unchangedCount === 0
    ? "No settings to compare."
    : "Compared settings match. This does not verify restore compatibility.";
}

/** Plain-text report for clipboard copy, covering both comparison modes. */
export function formatSettingsDiffReport(input: SettingsDiffReportInput): string {
  const lines: string[] = ["BobFlight settings diff", SETTINGS_DIFF_READ_ONLY_NOTICE, ""];
  if (input.mode === "changed-vs-defaults") {
    lines.push("Mode: changed settings vs defaults");
    lines.push(identityLine("Controller", { board: input.board, firmware: input.firmware, schema: input.schema, kind: input.kind }));
    lines.push(`Changed settings: ${input.total}`);
    if (input.empty) {
      lines.push(SETTINGS_DIFF_EMPTY_TEXT);
    } else {
      for (const group of SETTINGS_DIFF_GROUPS) {
        const rows = input.groups[group];
        if (rows.length === 0) continue;
        lines.push("");
        lines.push(group);
        for (const row of rows) lines.push(`  ${row.command}`);
      }
    }
    return `${lines.join("\n")}\n`;
  }
  lines.push("Mode: backup file vs connected controller");
  lines.push(identityLine("Controller", input.controller));
  lines.push(identityLine("Backup", input.backup));
  if (input.mismatchNotices.length) {
    lines.push("");
    for (const notice of input.mismatchNotices) lines.push(notice);
  }
  lines.push("");
  lines.push(`Changed: ${input.changed.length}`);
  lines.push(`Only in backup: ${input.onlyInBackup.length}`);
  lines.push(`Only on controller: ${input.onlyOnController.length}`);
  lines.push(`Unchanged: ${input.unchangedCount}`);
  if (input.diffBackupNote) {
    lines.push("");
    lines.push(input.diffBackupNote);
  }
  lines.push(input.calibrationNote);
  if (input.changed.length) {
    lines.push("");
    lines.push("Changed");
    for (const row of input.changed) {
      lines.push(`  [${row.group}] ${row.entry}: controller ${row.currentValue} · backup ${row.backupValue}`);
    }
  }
  if (input.onlyInBackup.length) {
    lines.push("");
    lines.push("Only in backup");
    for (const row of input.onlyInBackup) lines.push(`  [${row.group}] ${row.raw}`);
  }
  if (input.onlyOnController.length) {
    lines.push("");
    lines.push("Only on controller");
    for (const row of input.onlyOnController) lines.push(`  [${row.group}] ${row.raw}`);
  }
  const summary = settingsDiffSummary(input);
  if (summary) {
    lines.push("");
    lines.push(summary);
  }
  return `${lines.join("\n")}\n`;
}
