/* Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0 */
import { storageHeld } from "./storage";
/**
 * P7 Pre-Flight / Bring-Up Readiness: pure evaluator over read-only CLI replies.
 *
 * Inputs are the raw replies of read-only commands only:
 *   status, storage, receiver, calibration, dump all, get motor_direction,
 *   and get motor_output_limit (sent only when the storage scope advertises motor_output_limit).
 * Nothing here sends a command; the UI panel owns the reads.
 *
 * Eight checks: settings storage, unsaved RAM changes, gyro & accel calibration,
 * receiver link, failsafe configuration, arming blockers, motor direction & output
 * limit, beacon / beeper. A field the firmware does not report is UNKNOWN
 * ("Unknown (not reported by firmware)"), never a PASS.
 *
 * Arming blockers are derived from the read-only reports (the CLI `arm` check is
 * never sent by this panel). BobFlight has no USB/CLI arming blocker: USB never
 * arms, and the radio ARM switch is the only way to arm. The bench-only state
 * "disarmed, waiting for the radio ARM switch" is therefore reported as PASS with
 * the note that it clears once the ARM switch is flipped after USB is unplugged.
 */

export type PreflightStatus = "pass" | "warn" | "fail" | "unknown";

export type PreflightCheckId =
  | "settings_storage"
  | "unsaved_changes"
  | "calibration"
  | "receiver_link"
  | "failsafe"
  | "arming_blockers"
  | "motor_direction_limit"
  | "beacon";

export interface PreflightCheckRow {
  id: PreflightCheckId;
  label: string;
  status: PreflightStatus;
  /** One-line result. */
  summary: string;
  /** Extra explanation (bench notes, idle scaling note). */
  detail?: string;
  /** Tab to open for a WARN/FAIL item. */
  tabHint?: string;
}

export interface PreflightReadinessSummary {
  overall: PreflightStatus;
  counts: Record<PreflightStatus, number>;
  headline: string;
}

export interface PreflightReadinessReport extends PreflightReadinessSummary {
  checks: PreflightCheckRow[];
}

/** Raw replies; null/undefined = not read or the read failed. */
export interface PreflightReadinessInput {
  status?: string | null;
  storage?: string | null;
  receiver?: string | null;
  calibration?: string | null;
  dump?: string | null;
  motorDirection?: string | null;
  motorOutputLimit?: string | null;
}

export const PREFLIGHT_UNKNOWN_TEXT = "Unknown (not reported by firmware)";
export const PREFLIGHT_BENCH_ARM_NOTE =
  "Bench only: connected over USB/CLI and disarmed. USB never arms; arming needs the radio ARM switch (off, then on) after USB is unplugged.";
export const PREFLIGHT_RX_BENCH_NOTE =
  "On the bench this is expected while the transmitter is off or out of range; turn the transmitter on and refresh.";
export const PREFLIGHT_LIMIT_IDLE_NOTE =
  "motor_output_limit also scales the armed idle min_throttle, so idle is lower too.";

export const PREFLIGHT_READ_COMMANDS = [
  "status",
  "storage",
  "receiver",
  "calibration",
  "dump all",
  "get motor_direction",
] as const;

/** key: value lines (status, receiver, calibration). A repeated key is not trusted. */
function kvLines(raw: string | null | undefined): Map<string, string> | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const map = new Map<string, string>();
  const dup = new Set<string>();
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    const i = t.indexOf(":");
    if (i <= 0) continue;
    const k = t.slice(0, i).trim();
    if (map.has(k)) dup.add(k);
    map.set(k, t.slice(i + 1).trim());
  }
  for (const k of dup) map.delete(k);
  return map;
}

function getSet(raw: string | null | undefined, key: string): string | null {
  if (typeof raw !== "string") return null;
  const re = new RegExp("^" + key + "=(\\S+)$");
  const hits = raw.split(/\r?\n/).map((l) => l.trim()).map((l) => re.exec(l)).filter((m): m is RegExpExecArray => !!m);
  return hits.length === 1 ? hits[0][1] : null;
}

interface DumpView {
  scope: string | null;
  accelCalibrated: string | null;
  values: Map<string, string[]>;
  /** motor_output_limit of the PID profile active at the end of the dump. */
  activeMotorOutputLimit: string | null;
  controlMode: string | null;
  /** mode_range lines: [enabled, aux, min_us, max_us]. */
  modes: Map<string, [number, number, number, number]>;
}

function parseDump(raw: string | null | undefined): DumpView | null {
  if (typeof raw !== "string") return null;
  const lines = raw.trim().split(/\r?\n/).map((l) => l.trim());
  if (lines[0] !== "# bobflight_config: 1" || lines[lines.length - 1] !== "# config_end: 1") return null;
  const view: DumpView = { scope: null, accelCalibrated: null, values: new Map(), activeMotorOutputLimit: null, controlMode: null, modes: new Map() };
  let pidProfile = "1";
  const mol = new Map<string, string>();
  for (const l of lines.slice(1, -1)) {
    let m = /^# scope: (\S+)$/.exec(l);
    if (m) { view.scope = m[1]; continue; }
    m = /^# accel_calibrated: (\S+)$/.exec(l);
    if (m) { view.accelCalibrated = m[1]; continue; }
    m = /^control_mode (\S+)$/.exec(l);
    if (m) { view.controlMode = m[1]; continue; }
    m = /^mode_range ([A-Z]+) ([01]) (\d+) (\d+) (\d+)$/.exec(l);
    if (m) { view.modes.set(m[1], [Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])]); continue; }
    m = /^set (pid_profile) ([123])$/.exec(l);
    if (m) { pidProfile = m[2]; continue; }
    m = /^set ([a-z0-9_]+) (\S+)$/.exec(l);
    if (!m) continue;
    const list = view.values.get(m[1]) ?? [];
    list.push(m[2]);
    view.values.set(m[1], list);
    if (m[1] === "motor_output_limit") mol.set(pidProfile, m[2]);
  }
  view.activeMotorOutputLimit = mol.get(pidProfile) ?? null;
  return view;
}

function dumpValue(d: DumpView | null, key: string): string | null {
  const list = d?.values.get(key);
  return list && list.length === 1 ? list[0] : null;
}

function scopeTokens(...scopes: (string | null | undefined)[]): Set<string> | null {
  for (const s of scopes) if (typeof s === "string" && s) return new Set(s.split(","));
  return null;
}

const row = (id: PreflightCheckId, label: string, status: PreflightStatus, summary: string, extra: Partial<PreflightCheckRow> = {}): PreflightCheckRow =>
  ({ id, label, status, summary, ...extra });

function checkSettings(status: Map<string, string> | null, storage: Map<string, string> | null): PreflightCheckRow {
  const id = "settings_storage", label = "Settings storage";
  const ok = status?.get("settings_ok");
  const state = storage?.get("state");
  const lastError = storage?.get("last_error");
  if (ok === "no") return row(id, label, "fail", "Settings are unverified (settings_ok: no).", { tabHint: "Check Storage" });
  if (state === "error" || (storage && storage.get("backend") === "unsupported"))
    return row(id, label, "fail", `Storage reports ${state ?? "?"} (last_error: ${lastError ?? "?"}).`, { tabHint: "Check Storage" });
  if (ok === "yes") return row(id, label, "pass", "Saved settings loaded (settings_ok: yes).");
  if (ok !== undefined) return row(id, label, "unknown", `Unexpected settings_ok value "${ok}".`);
  if (state === "saved" || state === "dirty" || state === "defaults")
    return row(id, label, "pass", `Storage state: ${state} (status settings_ok not reported).`);
  return row(id, label, "unknown", PREFLIGHT_UNKNOWN_TEXT);
}


function checkUnsaved(storage: Map<string, string> | null): PreflightCheckRow {
  const id = "unsaved_changes", label = "Unsaved RAM changes";
  if (storageHeld(storage?.get("last_error"), storage?.get("state"))) return row(id, label, "unknown", "Storage is held. RAM differences do not establish what is saved.", { tabHint: "Check Storage" });
  const dirty = storage?.get("dirty");
  if (dirty === "0") return row(id, label, "pass", "No unsaved changes (dirty: 0).");
  if (dirty === "1") return row(id, label, "warn", "Unsaved changes in RAM (dirty: 1). Save before unplugging, or they are lost.", { tabHint: "Save on the Storage panel" });
  return row(id, label, "unknown", PREFLIGHT_UNKNOWN_TEXT);
}

function checkCalibration(status: Map<string, string> | null, cal: Map<string, string> | null, dump: DumpView | null): PreflightCheckRow {
  const id = "calibration", label = "Gyro & accel calibration";
  const pick = (k: string) => cal?.get(k) ?? status?.get(k);
  const gyroOk = pick("gyro_ok");
  const gyroCal = pick("gyro_calibrated");
  const accelCal = cal?.get("accel_calibrated") ?? dump?.accelCalibrated ?? undefined;
  const health = status?.get("gyro_health");
  const fails: string[] = [];
  if (gyroOk === "no") fails.push(`gyro unhealthy (gyro_ok: no${health ? `, gyro_health: ${health}` : ""})`);
  if (gyroCal === "no") fails.push("gyro not calibrated (gyro_calibrated: no)");
  if (fails.length) return row(id, label, "fail", fails.join("; ") + ".", { tabHint: "Sensors tab: keep the craft still; gyro calibrates at boot" });
  if (gyroOk === undefined && gyroCal === undefined && accelCal === undefined) return row(id, label, "unknown", PREFLIGHT_UNKNOWN_TEXT);
  if (gyroOk !== "yes" && gyroCal !== "yes") return row(id, label, "unknown", PREFLIGHT_UNKNOWN_TEXT);
  if (accelCal === "no") return row(id, label, "warn", "Gyro healthy and calibrated; accelerometer not calibrated (accel_calibrated: no). Angle/Horizon need it.", { tabHint: "Sensors tab: calibrate_accel level" });
  if (accelCal === "yes") return row(id, label, "pass", "Gyro healthy and calibrated; accelerometer calibrated.");
  return row(id, label, "unknown", `Gyro ${gyroCal === "yes" ? "calibrated" : "ok"}; accelerometer calibration ${PREFLIGHT_UNKNOWN_TEXT.toLowerCase()}.`, { tabHint: "Sensors tab" });
}

function checkReceiver(status: Map<string, string> | null, rx: Map<string, string> | null): PreflightCheckRow {
  const id = "receiver_link", label = "Receiver link (CRSF)";
  const link = rx?.get("link");
  const fresh = status?.get("rx_fresh");
  const fsActive = status?.get("failsafe") === "ACTIVE" || rx?.get("failsafe") === "1";
  const lq = rx?.get("rx_link_lq");
  if (link === undefined && fresh === undefined) return row(id, label, "unknown", PREFLIGHT_UNKNOWN_TEXT);
  if (link !== undefined && !["live", "lost", "waiting", "unbound"].includes(link))
    return row(id, label, "unknown", `Unexpected receiver link value "${link}".`);
  const live = link !== undefined ? link === "live" : fresh === "yes";
  if (live && !fsActive && fresh !== "no")
    return row(id, label, "pass", `Receiver link live${lq && /^\d+$/.test(lq) ? ` (LQ ${lq})` : ""}.`);
  const why = fsActive ? "failsafe active" : link !== undefined ? `link ${link}` : "receiver data stale (rx_fresh: no)";
  return row(id, label, "fail", `No active receiver link: ${why}.`, { detail: PREFLIGHT_RX_BENCH_NOTE, tabHint: "Receiver tab" });
}

function checkFailsafe(status: Map<string, string> | null, rx: Map<string, string> | null, dump: DumpView | null, scope: Set<string> | null): PreflightCheckRow {
  const id = "failsafe", label = "Failsafe configuration";
  const fs = status?.get("failsafe");
  const active = fs === "ACTIVE" || rx?.get("failsafe") === "1";
  if (active) return row(id, label, "fail", "Failsafe is active now (receiver lost or not seen since boot, or FAILSAFE switch).", { detail: PREFLIGHT_RX_BENCH_NOTE, tabHint: "Receiver / Failsafe tabs" });
  const proc = dumpValue(dump, "failsafe_procedure");
  const supported = scope ? scope.has("failsafe") : proc !== null;
  if (!supported) return row(id, label, "unknown", `Failsafe settings ${PREFLIGHT_UNKNOWN_TEXT.toLowerCase()}.`);
  if (proc === null) return row(id, label, "unknown", "Failsafe procedure not read.");
  if (proc !== "drop" && proc !== "land") return row(id, label, "fail", `Invalid failsafe_procedure "${proc}".`, { tabHint: "Failsafe tab" });
  if (fs !== undefined && fs !== "ok") return row(id, label, "unknown", `Unexpected status failsafe value "${fs}".`);
  if (fs === undefined && rx?.get("failsafe") !== "0") return row(id, label, "unknown", `Failsafe active state ${PREFLIGHT_UNKNOWN_TEXT.toLowerCase()}; procedure ${proc}.`);
  if (proc === "drop") return row(id, label, "warn", "Failsafe configured: drop (motors stop on signal loss). Not active.", { detail: "Drop is valid; choose land on the Failsafe tab if a controlled descent is wanted.", tabHint: "Failsafe tab" });
  return row(id, label, "pass", "Failsafe configured: land. Not active.");
}

/** "a b c" -> finite numbers, or null when missing/short/malformed. */
function numbers(raw: string | undefined, min: number): number[] | null {
  const v = raw?.split(/\s+/).map(Number);
  return v && v.length >= min && v.every(Number.isFinite) ? v : null;
}

/** Same rule as firmware mode_range.c range_input(): AUXn = channel 3+n, us = 1500 + v * 500. */
function rangeActive([, aux, min, max]: [number, number, number, number], ch: number[]): boolean | null {
  const v = ch[3 + aux];
  if (v === undefined || v < -1 || v > 1) return null;
  const us = Math.round(1500 + v * 500);
  return us >= min && us <= max;
}

/** Mirrors the firmware arm gate (arming_block_reason, arm_gate_block, arm_cli_refusal) from read-only reports. */
function checkArming(status: Map<string, string> | null, storage: Map<string, string> | null, cal: Map<string, string> | null, rx: Map<string, string> | null, dump: DumpView | null): PreflightCheckRow {
  const id = "arming_blockers", label = "Arming blockers";
  if (!status) return row(id, label, "unknown", PREFLIGHT_UNKNOWN_TEXT);
  // First: an armed craft also reports bench_active: 1 (firmware bench_motor_active() is true while any motor output is above 0).
  if (status.get("arm") === "armed" || storage?.get("armed") === "1") return row(id, label, "warn", "The craft is ARMED. Disarm before handling it.", { tabHint: "Disarm with the radio ARM switch" });
  const blockers: string[] = [];
  const missing = ["settings_ok", "rx_fresh", "gyro_ok", "gyro_calibrated", "failsafe"].filter((k) => !status.has(k));
  if (status.get("flight_mode") === "bench-only") blockers.push("bench-build (flight arming disabled)");
  if (status.get("settings_ok") === "no") blockers.push("settings-not-loaded (SETTINGS_BAD)");
  if (status.get("rx_fresh") === "no") blockers.push("receiver-stale (NO_RX)");
  if (status.get("gyro_ok") === "no") blockers.push("gyro-unhealthy");
  if (status.get("gyro_calibrated") === "no") blockers.push("gyro-not-calibrated (GYRO_CAL)");
  if (status.get("failsafe") === "ACTIVE") blockers.push("failsafe (FAILSAFE)");
  if (storage?.get("bench_active") === "1") blockers.push("motors-active (bench motor test running)");
  if (storage?.get("calibration_active") === "1" || cal?.get("cal_manual") === "yes") blockers.push("calibration-running");
  if (status.get("motor_output") === "unavailable") blockers.push("dshot-unhealthy");
  // Angle/Horizon also need a calibrated accelerometer, a valid attitude and less than 20 degrees of tilt.
  if (!dump?.controlMode) missing.push("control_mode");
  else if (dump.controlMode !== "acro") {
    const accel = cal?.get("accel_calibrated") ?? dump.accelCalibrated;
    const angles = numbers(status.get("attitude_deg"), 2);
    if (accel === "no") blockers.push("gravity-not-ready (accelerometer not calibrated; needed in " + dump.controlMode + " mode)");
    else if (accel !== "yes") missing.push("accel_calibrated");
    else if (cal?.get("attitude_ready") === "no") blockers.push("attitude-not-ready");
    else if (!angles) missing.push("attitude_deg");
    else if (!(Math.abs(angles[0]) < 20 && Math.abs(angles[1]) < 20)) blockers.push("tilted (more than 20 degrees)");
  }
  const armRange = dump?.modes.get("ARM"), prearm = dump?.modes.get("PREARM");
  let prearmOff = false;
  if (!armRange) missing.push("mode_range ARM");
  else if (!armRange[0]) blockers.push("arm-switch-unavailable (ARM mode range is disabled)");
  if (status.get("rx_fresh") === "yes") {
    const ch = numbers(rx?.get("channels"), 16);
    if (!ch) missing.push("channels");
    else {
      if (!(ch[3] >= 0 && ch[3] <= 0.05)) blockers.push("throttle-not-low");
      const on = armRange?.[0] ? rangeActive(armRange, ch) : false;
      if (on === null) blockers.push("arm-switch-unavailable (no valid ARM channel value)");
      else if (on) blockers.push("arm-switch-on (switch it off, then on)");
      prearmOff = !!prearm?.[0] && rangeActive(prearm, ch) !== true;
    }
  }
  if (blockers.length) return row(id, label, "fail", `Arming blocked: ${[...blockers, ...(prearmOff ? ["prearm (switch off)"] : [])].join(", ")}.`, { tabHint: "Fix each listed blocker" });
  if (missing.length) return row(id, label, "unknown", `Some arming inputs ${PREFLIGHT_UNKNOWN_TEXT.toLowerCase()} (missing: ${missing.join(", ")}).`);
  if (prearmOff) return row(id, label, "warn", "PREARM switch is off: hold it on before the ARM switch, or arming is refused.", { detail: PREFLIGHT_BENCH_ARM_NOTE, tabHint: "Modes tab" });
  return row(id, label, "pass", "No arming blockers in these reports.", { detail: PREFLIGHT_BENCH_ARM_NOTE });
}

function checkMotors(dump: DumpView | null, dirRaw: string | null | undefined, limitRaw: string | null | undefined, scope: Set<string> | null): PreflightCheckRow {
  const id = "motor_direction_limit", label = "Motor direction & output limit";
  const dir = getSet(dirRaw, "motor_direction") ?? dumpValue(dump, "motor_direction");
  const dirText = dir === "props-in" ? "Props-In" : dir === "props-out" ? "Props-Out" : dir ? `motor_direction ${dir}` : null;
  const limitSupported = scope ? scope.has("motor_output_limit") : null;
  let limit: string | null = null;
  if (limitSupported) limit = getSet(limitRaw, "motor_output_limit") ?? dump?.activeMotorOutputLimit ?? null;
  const limitOk = limit !== null && /^(?:0|[1-9]\d*)$/.test(limit) && Number(limit) >= 25 && Number(limit) <= 100;
  const dirPart = dirText ? `${dirText} (${dir})` : `motor direction ${PREFLIGHT_UNKNOWN_TEXT.toLowerCase()}`;
  if (!limitSupported || !limitOk) {
    const why = limitSupported === false ? `motor_output_limit ${PREFLIGHT_UNKNOWN_TEXT.toLowerCase()}` : "motor_output_limit not read";
    return row(id, label, "unknown", `${dirPart}; ${why}.`, { tabHint: "Motors tab" });
  }
  const n = Number(limit);
  if (n < 100) return row(id, label, "warn", `${dirPart}; motor output limit ${n}% is active (active PID profile).`, { detail: PREFLIGHT_LIMIT_IDLE_NOTE, tabHint: "Motors tab" });
  if (!dirText) return row(id, label, "unknown", `${dirPart}; motor output limit 100% (no limit).`, { tabHint: "Motors tab" });
  return row(id, label, "pass", `${dirPart}; motor output limit 100% (no limit).`);
}

function checkBeacon(dump: DumpView | null, scope: Set<string> | null): PreflightCheckRow {
  const id = "beacon", label = "Beacon / beeper";
  const supported = scope ? scope.has("beacon") : false;
  if (!supported) return row(id, label, "unknown", `Beacon settings ${PREFLIGHT_UNKNOWN_TEXT.toLowerCase()}.`);
  const tone = dumpValue(dump, "dshot_beacon_tone");
  const lost = dumpValue(dump, "dshot_beacon_rx_lost");
  const set = dumpValue(dump, "dshot_beacon_rx_set");
  if (tone === null || lost === null || set === null) return row(id, label, "unknown", "Beacon settings not read.");
  if (![tone, lost, set].every((v) => /^\d+$/.test(v))) return row(id, label, "fail", "Beacon settings are malformed.", { tabHint: "Beeper tab" });
  const t = Number(tone);
  if (t < 1 || t > 5) return row(id, label, "warn", `DShot beacon tone is off (dshot_beacon_tone: ${tone}); no beacon sound.`, { tabHint: "Beeper tab" });
  if (lost === "0" && set === "0") return row(id, label, "warn", `Beacon tone ${t} set, but rx_lost and rx_set triggers are both off.`, { tabHint: "Beeper tab" });
  return row(id, label, "pass", `DShot beacon tone ${t}; rx_lost ${lost === "1" ? "on" : "off"}, rx_set ${set === "1" ? "on" : "off"}.`);
}

export function summarizePreflightChecks(checks: readonly PreflightCheckRow[]): PreflightReadinessSummary {
  const counts: Record<PreflightStatus, number> = { pass: 0, warn: 0, fail: 0, unknown: 0 };
  for (const c of checks) counts[c.status]++;
  const overall: PreflightStatus = counts.fail ? "fail" : counts.warn ? "warn" : counts.unknown || checks.length === 0 ? "unknown" : "pass";
  const parts = [`${counts.pass} pass`, `${counts.warn} warn`, `${counts.fail} fail`, `${counts.unknown} unknown`];
  const headline =
    overall === "fail" ? `Not ready: ${counts.fail} check${counts.fail === 1 ? "" : "s"} failed (${parts.join(", ")})`
    : overall === "warn" ? `Ready with warnings (${parts.join(", ")})`
    : overall === "unknown" ? `Incomplete: some checks are unknown (${parts.join(", ")})`
    : `Ready: all ${counts.pass} checks pass`;
  return { overall, counts, headline };
}

export function evaluatePreflightReadiness(input: PreflightReadinessInput): PreflightReadinessReport {
  const status = kvLines(input.status);
  const storage = kvLines(input.storage);
  const rx = kvLines(input.receiver);
  const cal = kvLines(input.calibration);
  const dump = parseDump(input.dump);
  const scope = scopeTokens(storage?.get("scope"), dump?.scope);
  const checks = [
    checkSettings(status, storage),
    checkUnsaved(storage),
    checkCalibration(status, cal, dump),
    checkReceiver(status, rx),
    checkFailsafe(status, rx, dump, scope),
    checkArming(status, storage, cal, rx, dump),
    checkMotors(dump, input.motorDirection, input.motorOutputLimit, scope),
    checkBeacon(dump, scope),
  ];
  return { ...summarizePreflightChecks(checks), checks };
}
