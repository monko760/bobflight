/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * N10 built-in BobFlight presets (clean-room Apache-2.0).
 *
 * Catalog commands are real BobFlight CLI `set` lines only. Apply writes RAM
 * and never sends `save`. Validation reuses `parseConfigurationExport` so
 * schema 14 / STORAGE_SCOPE_V14 bounds stay in storage.ts.
 */
import { restoreReplyFailed } from "./backup-restore";
import {
  STORAGE_SCOPE_V14,
  parseConfigurationExport,
  profileSelectorFor,
  type ProfileSelector,
} from "./storage";

export const PRESET_CATEGORIES = ["rates", "tune", "level", "safety", "radio"] as const;
export type PresetCategory = (typeof PRESET_CATEGORIES)[number];

export const PRESET_FORBIDDEN_COMMANDS = [
  "save",
  "reboot",
  "defaults",
  "receiver_uart",
  "motor_direction",
  "align_board_roll",
  "align_board_pitch",
  "align_board_yaw",
  "accel_calibration",
  "power_config",
] as const;

export interface BobFlightPreset {
  id: string;
  title: string;
  category: PresetCategory;
  summary: string;
  requiredScopes: readonly string[];
  commands: readonly string[];
}

export interface PresetCompatibility {
  compatible: boolean;
  missingScopes: string[];
}

export interface PresetPreviewRow {
  key: string;
  command: string;
  currentValue: string | null;
  nextValue: string;
  changed: boolean;
}

export interface PresetPreview {
  rows: PresetPreviewRow[];
  changedCount: number;
  unchangedCount: number;
}

export interface ApplyPresetGuardState {
  connected: boolean;
  postFlashGate: boolean;
  armed: boolean;
  benchActive: boolean;
  calibrationActive: boolean;
}

export interface ApplyPresetProgress {
  index: number;
  total: number;
  command: string;
}

export interface ApplyPresetSequenceOptions {
  send: (command: string) => Promise<string>;
  preset: BobFlightPreset;
  guards: ApplyPresetGuardState;
  storageScope: string | null | undefined;
  signal?: AbortSignal;
  shouldCancel?: () => boolean;
  onProgress?: (progress: ApplyPresetProgress) => void;
}

export type ApplyPresetSequenceResult =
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

function rates(
  center: string,
  expo: string,
  max: string,
): string[] {
  return [
    `set rate_center_roll ${center}`,
    `set rate_center_pitch ${center}`,
    `set rate_center_yaw ${center}`,
    `set rate_expo_roll ${expo}`,
    `set rate_expo_pitch ${expo}`,
    `set rate_expo_yaw ${expo}`,
    `set rate_max_roll ${max}`,
    `set rate_max_pitch ${max}`,
    `set rate_max_yaw ${max}`,
  ];
}

/** Built-in catalog. Every command is a firmware-bounded `set` line. */
export const BOBFLIGHT_PRESETS: readonly BobFlightPreset[] = [
  {
    id: "rates-smooth-cinematic",
    title: "Smooth Cinematic",
    category: "rates",
    summary: "Lower max rates, higher expo, and softer center sensitivity for smooth camera moves.",
    requiredScopes: [],
    commands: rates("120", "0.5", "450"),
  },
  {
    id: "rates-balanced-freestyle",
    title: "Balanced Freestyle",
    category: "rates",
    summary: "Firmware Actual-rate defaults: 200 deg/s center, 0.3 expo, 800 deg/s max on every axis.",
    requiredScopes: [],
    commands: rates("200", "0.3", "800"),
  },
  {
    id: "rates-crisp-racing",
    title: "Crisp Racing",
    category: "rates",
    summary: "Higher center and max rates with lower expo for quicker stick response.",
    requiredScopes: [],
    commands: rates("280", "0.15", "1100"),
  },
  {
    id: "tune-5in-freestyle",
    title: "5-inch Freestyle Baseline",
    category: "tune",
    summary: "Slightly firmer 5-inch PIDs with gyro/D-term LPF and a 2-harmonic RPM filter.",
    requiredScopes: [],
    commands: [
      "set pid_roll_p 0.0024",
      "set pid_roll_i 0.0012",
      "set pid_roll_d 0.00006",
      "set pid_pitch_p 0.0024",
      "set pid_pitch_i 0.0012",
      "set pid_pitch_d 0.00006",
      "set pid_yaw_p 0.0022",
      "set pid_yaw_i 0.0012",
      "set pid_yaw_d 0",
      "set gyro_lpf_hz 280",
      "set dterm_lpf_hz 50",
      "set rpm_filter_harmonics 2",
      "set rpm_filter_min_hz 80",
      "set rpm_filter_q_x100 500",
    ],
  },
  {
    id: "tune-5in-noisy",
    title: "5-inch Noisy Build",
    category: "tune",
    summary: "Lower D, stronger gyro/D-term filtering, and a 3-harmonic RPM filter for noisy 5-inch builds.",
    requiredScopes: [],
    commands: [
      "set pid_roll_p 0.0018",
      "set pid_roll_i 0.001",
      "set pid_roll_d 0.00003",
      "set pid_pitch_p 0.0018",
      "set pid_pitch_i 0.001",
      "set pid_pitch_d 0.00003",
      "set pid_yaw_p 0.0018",
      "set pid_yaw_i 0.001",
      "set pid_yaw_d 0",
      "set gyro_lpf_hz 180",
      "set dterm_lpf_hz 40",
      "set rpm_filter_harmonics 3",
      "set rpm_filter_min_hz 70",
      "set rpm_filter_q_x100 600",
    ],
  },
  {
    id: "tune-tiny-whoop",
    title: "Tiny Whoop / Micro Baseline",
    category: "tune",
    summary: "Softer micro PIDs, lighter filtering, and RPM filter off for ducted whoops.",
    requiredScopes: [],
    commands: [
      "set pid_roll_p 0.0014",
      "set pid_roll_i 0.0008",
      "set pid_roll_d 0.00004",
      "set pid_pitch_p 0.0014",
      "set pid_pitch_i 0.0008",
      "set pid_pitch_d 0.00004",
      "set pid_yaw_p 0.0016",
      "set pid_yaw_i 0.0008",
      "set pid_yaw_d 0",
      "set gyro_lpf_hz 400",
      "set dterm_lpf_hz 70",
      "set rpm_filter_harmonics 0",
      "set rpm_filter_min_hz 100",
      "set rpm_filter_q_x100 500",
    ],
  },
  {
    id: "level-beginner-gentle",
    title: "Beginner Gentle Level",
    category: "level",
    summary: "Lower Angle limit, strength, and max rate, with a wider full-Angle stick zone for first flights.",
    requiredScopes: ["level_tuning"],
    commands: [
      "set angle_limit_deg 20",
      "set angle_strength 3",
      "set angle_max_rate_dps 150",
      "set horizon_transition_pct 25",
    ],
  },
  {
    id: "level-trainer-snappy",
    title: "Trainer Snappy Level",
    category: "level",
    summary: "Higher Angle limit, strength, and max rate with a tighter Horizon blend for trainers.",
    requiredScopes: ["level_tuning"],
    commands: [
      "set angle_limit_deg 45",
      "set angle_strength 6",
      "set angle_max_rate_dps 320",
      "set horizon_transition_pct 5",
    ],
  },
  {
    id: "safety-drop-failsafe-beacon",
    title: "Drop Failsafe + DShot Beacon",
    category: "safety",
    summary: "Drop on RX loss, 200 ms recovery window, and a DShot beacon on RX lost.",
    requiredScopes: ["failsafe", "beacon"],
    commands: [
      "set failsafe_procedure drop",
      "set failsafe_delay_ms 200",
      "set failsafe_off_delay_ms 3000",
      "set dshot_beacon_tone 2",
      "set dshot_beacon_rx_lost 1",
      "set dshot_beacon_rx_set 0",
    ],
  },
  {
    id: "radio-enable-crsf-telemetry",
    title: "Enable CRSF Telemetry",
    category: "radio",
    summary: "Turns CRSF telemetry on (crsf_telemetry 1).",
    requiredScopes: ["crsf_telemetry"],
    commands: ["set crsf_telemetry 1"],
  },
];

export function presetById(id: string): BobFlightPreset | undefined {
  return BOBFLIGHT_PRESETS.find((p) => p.id === id);
}

export function filterBobFlightPresets(
  presets: readonly BobFlightPreset[],
  category: PresetCategory | "all",
  query: string,
): BobFlightPreset[] {
  const q = query.trim().toLowerCase();
  return presets.filter((p) => {
    if (category !== "all" && p.category !== category) return false;
    if (!q) return true;
    return (
      p.title.toLowerCase().includes(q) ||
      p.summary.toLowerCase().includes(q) ||
      p.category.toLowerCase().includes(q) ||
      p.id.toLowerCase().includes(q)
    );
  });
}

function scopeTokens(scope: string | null | undefined): string[] {
  return (scope ?? "").split(",").map((t) => t.trim()).filter((t) => t.length > 0);
}

/** True when every `requiredScopes` token is present on the connected firmware. */
export function checkPresetCompatibility(
  preset: BobFlightPreset,
  storageScope: string | null | undefined,
): PresetCompatibility {
  const tokens = new Set(scopeTokens(storageScope));
  const missingScopes = preset.requiredScopes.filter((s) => !tokens.has(s));
  return { compatible: missingScopes.length === 0, missingScopes };
}

function commandExport(cmd: string): string {
  return [
    "# bobflight_config: 1",
    "# schema: 14",
    "# board: preset-check",
    "# firmware: preset-check",
    "# kind: dump",
    "# mode_count: 8",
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

export function presetDumpExport(preset: BobFlightPreset): string {
  return [
    "# bobflight_config: 1",
    "# schema: 14",
    "# board: preset-check",
    "# firmware: preset-check",
    "# kind: dump",
    "# mode_count: 8",
    `# scope: ${STORAGE_SCOPE_V14}`,
    "# excludes: gyro_calibration",
    "# accel_calibrated: no",
    "# accel_bias: 0 0 0",
    "# accel_scale: 1 1 1",
    "# accel_storage: not-calibrated",
    "# calibration_restore: metadata-only-recalibrate-if-flash-lost",
    ...preset.commands,
    "# config_end: 1",
    "",
  ].join("\n");
}

function commandHasForbiddenToken(cmd: string): boolean {
  const lower = cmd.toLowerCase();
  const parts = lower.split(/\s+/);
  for (const token of PRESET_FORBIDDEN_COMMANDS) {
    if (token.startsWith("align_board")) {
      if (parts.some((p) => p.startsWith("align_board_"))) return true;
      continue;
    }
    if (parts.includes(token) || lower.includes(token)) return true;
  }
  return false;
}

/** Fail-closed check for one preset CLI line: exact `set <key> <value>`, parser-accepted, no forbidden verbs. */
export function assertSafePresetCommand(cmd: string): void {
  if (typeof cmd !== "string" || cmd.length === 0) throw new Error(`refused preset command: ${JSON.stringify(cmd)}`);
  if (cmd !== cmd.trim()) throw new Error(`refused preset command: ${JSON.stringify(cmd)}`);
  if (/[\x00-\x1f\x7f;]/.test(cmd)) throw new Error(`refused preset command: ${JSON.stringify(cmd)}`);
  if (commandHasForbiddenToken(cmd)) throw new Error(`refused preset command: ${JSON.stringify(cmd)}`);
  if (!/^set [a-z][a-z0-9_]* \S+$/.test(cmd)) throw new Error(`refused preset command: ${JSON.stringify(cmd)}`);
  try {
    parseConfigurationExport(commandExport(cmd), "dump");
  } catch (e) {
    throw new Error(`refused preset command: ${JSON.stringify(cmd)}${e instanceof Error ? ` (${e.message})` : ""}`);
  }
}

export function isUnsafePresetCommand(cmd: string): boolean {
  try {
    assertSafePresetCommand(cmd);
    return false;
  } catch {
    return true;
  }
}

function parseSetLine(line: string): { key: string; value: string } | null {
  const m = /^set ([a-z][a-z0-9_]*) (\S+)$/.exec(line);
  return m ? { key: m[1], value: m[2] } : null;
}

/**
 * Current value of each setting in a `dump all`. The dump lists PID and rate settings
 * once per profile and ends with the active selectors; a preset is applied to the active
 * profile, so only that profile's values count. Dumps without selectors are profile 1.
 */
function dumpSetMap(raw: string): Map<string, string> {
  const parsed = parseConfigurationExport(raw, "dump");
  const profile: Record<ProfileSelector, string> = { pid_profile: "1", rate_profile: "1" };
  const lines: { key: string; value: string; owner: ProfileSelector | null; profile: string }[] = [];
  for (const line of parsed.raw.trim().split(/\r?\n/)) {
    const set = parseSetLine(line);
    if (!set) continue;
    if (set.key === "pid_profile" || set.key === "rate_profile") profile[set.key] = set.value;
    const owner = profileSelectorFor(set.key);
    lines.push({ ...set, owner, profile: owner ? profile[owner] : "" });
  }
  // `profile` now holds the active profiles.
  return new Map(lines.filter((l) => !l.owner || l.profile === profile[l.owner]).map((l) => [l.key, l.value]));
}

function valuesEqual(current: string | null, next: string): boolean {
  if (current === null) return false;
  if (current === next) return true;
  const a = Number(current);
  const b = Number(next);
  if (Number.isFinite(a) && Number.isFinite(b) && current !== "" && next !== "") {
    return a === b || Math.fround(a) === Math.fround(b);
  }
  return false;
}

/**
 * Compare each preset `set <key> <value>` against the connected board's current
 * `dump all`. Missing keys are reported with `currentValue: null` and `changed: true`.
 */
export function buildPresetPreview(preset: BobFlightPreset, currentDumpRaw: string): PresetPreview {
  const current = dumpSetMap(currentDumpRaw);
  const rows: PresetPreviewRow[] = [];
  for (const command of preset.commands) {
    assertSafePresetCommand(command);
    const parsed = parseSetLine(command);
    if (!parsed) throw new Error(`refused preset command: ${JSON.stringify(command)}`);
    const currentValue = current.has(parsed.key) ? current.get(parsed.key)! : null;
    const changed = !valuesEqual(currentValue, parsed.value);
    rows.push({
      key: parsed.key,
      command,
      currentValue,
      nextValue: parsed.value,
      changed,
    });
  }
  const changedCount = rows.filter((r) => r.changed).length;
  return { rows, changedCount, unchangedCount: rows.length - changedCount };
}

export function applyPresetRefusalReason(
  preset: BobFlightPreset,
  guards: ApplyPresetGuardState,
  storageScope: string | null | undefined,
): string | null {
  if (!guards.connected) return "Preset apply refused: not connected.";
  if (guards.postFlashGate) return "Preset apply refused: reconnect and verify the controller after flashing first.";
  if (guards.armed) return "Preset apply refused: disarm before applying a preset.";
  if (guards.benchActive) return "Preset apply refused: stop motor tests before applying a preset.";
  if (guards.calibrationActive) return "Preset apply refused: finish calibration before applying a preset.";
  const compat = checkPresetCompatibility(preset, storageScope);
  if (!compat.compatible) {
    return `Preset apply refused: firmware is missing ${compat.missingScopes.join(", ")}.`;
  }
  if (preset.commands.length === 0) return "Preset apply refused: this preset has 0 commands, so there is nothing to apply.";
  return null;
}

function cancelled(o: ApplyPresetSequenceOptions): boolean {
  return !!o.signal?.aborted || !!o.shouldCancel?.();
}

/**
 * Apply preset `set` commands sequentially to RAM. Refuses fail-closed before
 * any send. Stops on the first error or cancel. Never sends `save`.
 */
export async function applyPresetSequence(o: ApplyPresetSequenceOptions): Promise<ApplyPresetSequenceResult> {
  const total = o.preset.commands.length;
  const refusal = applyPresetRefusalReason(o.preset, o.guards, o.storageScope);
  if (refusal) return { status: "refused", reason: refusal, appliedCount: 0, total };
  for (const command of o.preset.commands) {
    try {
      assertSafePresetCommand(command);
    } catch (e) {
      return {
        status: "refused",
        reason: e instanceof Error ? e.message : `Preset apply refused: unsafe command ${JSON.stringify(command)} is not applied.`,
        appliedCount: 0,
        total,
      };
    }
  }

  let appliedCount = 0;
  for (let i = 0; i < o.preset.commands.length; i++) {
    if (cancelled(o)) {
      return {
        status: "cancelled",
        appliedCount,
        total,
        reason: `Preset apply cancelled after ${appliedCount} of ${total} commands were applied to RAM. Nothing was saved to flash.`,
      };
    }
    const command = o.preset.commands[i];
    const index = i + 1;
    o.onProgress?.({ index, total, command });
    let reply = "";
    try {
      reply = await o.send(command);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const disconnected = /disconnected|port closed/i.test(message);
      const noReply = disconnected || /timed out|empty response|not connected|port closed/i.test(message);
      return {
        status: "error",
        appliedCount,
        total,
        index,
        command,
        reply: message,
        reason: noReply
          ? `Preset apply stopped at command ${index} of ${total}: ${command}. ${disconnected ? "Transport/connection error" : "No reply was received from the controller"}; the command may or may not have been applied to RAM. ${appliedCount} command${appliedCount === 1 ? "" : "s"} already applied to RAM; nothing was saved to flash.`
          : `Preset apply stopped at command ${index} of ${total}: ${command}. Controller reply: ${message}. ${appliedCount} command${appliedCount === 1 ? "" : "s"} already applied to RAM; nothing was saved to flash.`,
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
        reason: `Preset apply stopped at command ${index} of ${total}: ${command}. Controller reply: ${shown}. ${appliedCount} command${appliedCount === 1 ? "" : "s"} already applied to RAM; nothing was saved to flash.`,
      };
    }
    appliedCount++;
  }
  return { status: "ok", appliedCount, total };
}
