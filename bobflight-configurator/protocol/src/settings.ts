/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * FW-locked CLI settings (get/set/save/defaults) + Schema5 Filters R0 LPF + Schema6 Yaw D.
 * Reply shapes (exact, no spaces around '='):
 *   get ok:      `<key>=<value>\r\n`  — value via snprintf "%.6g"
 *   get unknown: `unknown key\r\n`
 *   set ok:      `ok <key>=<value>\r\n` — after config_set_key + re-get
 *   set unknown: `unknown key\r\n`
 *   set bad:     `set failed\r\n`
 *   save ok:     `saved\r\n` / host: `saved: flash verified\r\n`
 *   save fail:   `save failed\r\n`
 *   defaults:    scoped `defaults pid|rates|filters` (D1, see defaults-scoped.ts; does not auto-save);
 *                bare `defaults` -> `defaults_error: group_required ...` (older FW: `defaults restored`)
 *
 * Validation (config.c config_set_key):
 *   rate_max_*: 10..2000
 *   rate_expo_*: 0..1; rate_center_*: 0..2000
 *   other pid_*: 0..10, must be finite
 *   gyro_lpf_hz / dterm_lpf_hz: 0=off else 10..1000 — FW Lead+Flight lock 2026-09-22
 *   min_throttle: 0.01..0.2 (F4: no motor stop while armed); airmode: 0|1
 *
 * LOCKED Schema 6 / Yaw D (FW Lead freeze):
 *   key pid_yaw_d float; default 0 (was 0.00005 until 2026-11; owner-approved change,
 *     firmware DEF_KD_YAW); validate 0..10 finite (same as other pid_* D)
 *   schema 6 payload 188 bytes (was 184); pid_yaw_d LE @ 184..187
 *   migration schema5→6: write default 0.00005 at 184..187; keep reserved 165–175;
 *   do not touch LPF 176–183
 */

/** Filters R0 / Schema 5 float keys (no notches). FW Lead+Flight lock 2026-09-22. */
export const SCHEMA5_FLOAT_KEYS = ["gyro_lpf_hz", "dterm_lpf_hz"] as const;

export type Schema5FloatKey = (typeof SCHEMA5_FLOAT_KEYS)[number];

/** Schema 6 Yaw D float key. LOCKED: default 0.00005; validate 0..10; LE @ 184..187 / 188-byte payload. */
export const SCHEMA6_FLOAT_KEYS = ["pid_yaw_d"] as const;

export type Schema6FloatKey = (typeof SCHEMA6_FLOAT_KEYS)[number];

/**
 * Schema 8 manual gyro notch keys (frozen FW contract, see gyro-notch.ts).
 * Centre 0 = off, else 20..1000; 0 < cutoff < centre. Defaults 0. An older FC
 * answers "unknown key": getAllSettings omits these keys then (shown unknown).
 */
export const SCHEMA8_FLOAT_KEYS = ["gyro_notch1_hz", "gyro_notch1_cutoff_hz", "gyro_notch2_hz", "gyro_notch2_cutoff_hz"] as const;

export type Schema8FloatKey = (typeof SCHEMA8_FLOAT_KEYS)[number];

/**
 * Schema 9 RPM notch filter keys (whole numbers; frozen FW contract, see rpm-filter.ts).
 * Defaults 0 / 100 / 500 / 14. An older FC answers "unknown key" (omitted, shown unknown).
 */
export const SCHEMA9_INT_KEYS = ["rpm_filter_harmonics", "rpm_filter_min_hz", "rpm_filter_q_x100", "motor_poles"] as const;

export type Schema9IntKey = (typeof SCHEMA9_INT_KEYS)[number];

/** Keys an older FC may not have; a missing one is omitted, never defaulted. */
/** Actual per-axis profile; current firmware is required. */
export const ACTUAL_RATE_KEYS = ['rate_center_roll','rate_center_pitch','rate_center_yaw','rate_expo_roll','rate_expo_pitch','rate_expo_yaw'] as const;
export type ActualRateKey = (typeof ACTUAL_RATE_KEYS)[number];
export function isOptionalSettingsKey(k: string): k is Schema8FloatKey | Schema9IntKey {
  return (SCHEMA8_FLOAT_KEYS as readonly string[]).includes(k) || (SCHEMA9_INT_KEYS as readonly string[]).includes(k);
}

/**
 * Float get/set keys: first-12 PID/rate (+ yaw D) + Gate2 min_throttle/airmode + Schema5 LPF.
 */
export const SETTINGS_KEYS = [
  "rate_max_roll",
  "rate_max_pitch",
  "rate_max_yaw",
  "pid_roll_p",
  "pid_roll_i",
  "pid_roll_d",
  "pid_pitch_p",
  "pid_pitch_i",
  "pid_pitch_d",
  "pid_yaw_p",
  "pid_yaw_i",
  "pid_yaw_d",
  "min_throttle",
  "airmode",
  ...SCHEMA5_FLOAT_KEYS,
  ...SCHEMA8_FLOAT_KEYS,
  ...SCHEMA9_INT_KEYS,
  ...ACTUAL_RATE_KEYS,
] as const;

export type SettingsKey = (typeof SETTINGS_KEYS)[number];

export function isSettingsKey(k: string): k is SettingsKey {
  return (SETTINGS_KEYS as readonly string[]).includes(k);
}

/**
 * Approximate C `snprintf(..., "%.6g", n)` closely enough for FW values.
 */
export function formatFwFloat(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  if (n === 0) return "0";
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n); const precision = 6;
  let exp = Math.floor(Math.log10(abs)); let mant = abs * Math.pow(10, -exp);
  if (mant >= 10 - 1e-12) { mant /= 10; exp += 1; }
  else if (mant < 1) { mant *= 10; exp -= 1; }
  const roundFactor = Math.pow(10, precision - 1);
  let rMant = Math.round(mant * roundFactor) / roundFactor;
  if (rMant >= 10) { rMant /= 10; exp += 1; }
  const rounded = rMant * Math.pow(10, exp);
  if (exp < -4 || exp >= precision) {
    let mantStr = rMant.toFixed(precision - 1);
    if (mantStr.includes(".")) mantStr = mantStr.replace(/\.?0+$/, "");
    const expSign = exp >= 0 ? "+" : "-"; const expAbs = Math.abs(exp);
    const expStr = expAbs < 10 ? `0${expAbs}` : String(expAbs);
    return `${sign}${mantStr}e${expSign}${expStr}`;
  }
  const decimals = Math.max(0, precision - 1 - exp);
  let s = rounded.toFixed(decimals);
  if (s.includes(".")) s = s.replace(/\.?0+$/, "");
  return `${sign}${s}`;
}

/** Numeric DEF_* from FW config.c (store as numbers internally). */
export const DEFAULT_SETTING_VALUES: Readonly<Record<SettingsKey, number>> = {
  rate_center_roll:200,rate_center_pitch:200,rate_center_yaw:200,rate_expo_roll:.3,rate_expo_pitch:.3,rate_expo_yaw:.3,
  rate_max_roll: 800, rate_max_pitch: 800, rate_max_yaw: 800,
  pid_roll_p: 0.002, pid_roll_i: 0.001, pid_roll_d: 0.00005,
  pid_pitch_p: 0.002, pid_pitch_i: 0.001, pid_pitch_d: 0.00005,
  pid_yaw_p: 0.002, pid_yaw_i: 0.001, pid_yaw_d: 0,
  min_throttle: 0.05, airmode: 0, gyro_lpf_hz: 320, dterm_lpf_hz: 53,
  gyro_notch1_hz: 0, gyro_notch1_cutoff_hz: 0, gyro_notch2_hz: 0, gyro_notch2_cutoff_hz: 0,
  rpm_filter_harmonics: 0, rpm_filter_min_hz: 100, rpm_filter_q_x100: 500, motor_poles: 14,
};

export const DEFAULT_SETTINGS: Readonly<Record<SettingsKey, string>> = {
  rate_center_roll:"200",rate_center_pitch:"200",rate_center_yaw:"200",rate_expo_roll:"0.3",rate_expo_pitch:"0.3",rate_expo_yaw:"0.3",
  rate_max_roll: formatFwFloat(DEFAULT_SETTING_VALUES.rate_max_roll), rate_max_pitch: formatFwFloat(DEFAULT_SETTING_VALUES.rate_max_pitch), rate_max_yaw: formatFwFloat(DEFAULT_SETTING_VALUES.rate_max_yaw),
  pid_roll_p: formatFwFloat(DEFAULT_SETTING_VALUES.pid_roll_p), pid_roll_i: formatFwFloat(DEFAULT_SETTING_VALUES.pid_roll_i), pid_roll_d: formatFwFloat(DEFAULT_SETTING_VALUES.pid_roll_d), pid_pitch_p: formatFwFloat(DEFAULT_SETTING_VALUES.pid_pitch_p), pid_pitch_i: formatFwFloat(DEFAULT_SETTING_VALUES.pid_pitch_i), pid_pitch_d: formatFwFloat(DEFAULT_SETTING_VALUES.pid_pitch_d), pid_yaw_p: formatFwFloat(DEFAULT_SETTING_VALUES.pid_yaw_p), pid_yaw_i: formatFwFloat(DEFAULT_SETTING_VALUES.pid_yaw_i), pid_yaw_d: formatFwFloat(DEFAULT_SETTING_VALUES.pid_yaw_d), min_throttle: formatFwFloat(DEFAULT_SETTING_VALUES.min_throttle), airmode: formatFwFloat(DEFAULT_SETTING_VALUES.airmode), gyro_lpf_hz: formatFwFloat(DEFAULT_SETTING_VALUES.gyro_lpf_hz), dterm_lpf_hz: formatFwFloat(DEFAULT_SETTING_VALUES.dterm_lpf_hz),
  gyro_notch1_hz: "0", gyro_notch1_cutoff_hz: "0", gyro_notch2_hz: "0", gyro_notch2_cutoff_hz: "0",
  rpm_filter_harmonics: "0", rpm_filter_min_hz: "100", rpm_filter_q_x100: "500", motor_poles: "14",
};
export function cloneDefaultSettings(): Record<SettingsKey,string> { return { ...DEFAULT_SETTINGS }; }
export function cloneDefaultSettingValues(): Record<SettingsKey,number> { return { ...DEFAULT_SETTING_VALUES }; }
export function validateSettingValue(key: SettingsKey, value: number): boolean {
  if (!Number.isFinite(value)) return false;
  if(key.startsWith("rate_center_"))return value>=0&&value<=2000;
  if(key.startsWith("rate_expo_"))return value>=0&&value<=1;
  if (key.startsWith("rate_max_")) return value >= 10 && value <= 2000;
  /* F4: 0.01..0.2, compared at binary32 precision because FW stores float and prints %.9g
   * (0.01f -> 0.00999999978, 0.2f -> 0.200000003). Pre-F4 backups with min_throttle 0 fail closed. */
  if (key === "min_throttle") return Math.fround(value) >= Math.fround(0.01) && Math.fround(value) <= Math.fround(0.2);
  if (key === "airmode") return value === 0 || value === 1;
  if (key === "gyro_lpf_hz" || key === "dterm_lpf_hz") return value === 0 || (value >= 10 && value <= 1000);
  // Single-value domain only; the pair rule (cutoff < centre) is notchPairProblem in gyro-notch.ts.
  if (key === "gyro_notch1_hz" || key === "gyro_notch2_hz") return value === 0 || (value >= 20 && value <= 1000);
  if (key === "gyro_notch1_cutoff_hz" || key === "gyro_notch2_cutoff_hz") return value >= 0 && value < 1000;
  // Schema 9 RPM filter: whole numbers (FW config_rpm_value_valid).
  if (key === "rpm_filter_harmonics") return Number.isInteger(value) && value >= 0 && value <= 3;
  if (key === "rpm_filter_min_hz") return Number.isInteger(value) && value >= 50 && value <= 200;
  if (key === "rpm_filter_q_x100") return Number.isInteger(value) && value >= 100 && value <= 1000;
  if (key === "motor_poles") return Number.isInteger(value) && value >= 4 && value <= 36 && value % 2 === 0;
  return value >= 0 && value <= 10;
}
export function parseCliFloat(token: string): number | null {
  const s = token.trim(); if (!s.length) return null; const n = Number.parseFloat(s); return Number.isNaN(n) ? null : n;
}
export interface ParsedGetReply { ok:boolean; key?:string; value?:string; unknown?:boolean; raw:string; }
export interface ParsedSetReply { ok:boolean; key?:string; value?:string; unknown?:boolean; failed?:boolean; raw:string; }
export function parseGetReply(raw:string):ParsedGetReply { const text=raw.replace(/\r\n/g,"\n").trim(); if(text==="unknown key")return{ok:false,unknown:true,raw}; const m=/^([A-Za-z0-9_]+)=(.+)$/.exec(text); return m?{ok:true,key:m[1],value:m[2],raw}:{ok:false,raw}; }
export function parseSetReply(raw:string):ParsedSetReply { const text=raw.replace(/\r\n/g,"\n").trim(); if(text==="unknown key")return{ok:false,unknown:true,raw}; if(text==="set failed")return{ok:false,failed:true,raw}; const m=/^ok\s+([A-Za-z0-9_]+)=(.+)$/.exec(text); return m?{ok:true,key:m[1],value:m[2],raw}:{ok:false,raw}; }
export function parseSaveReply(raw:string):{ok:boolean;raw:string}{return{ok:raw.replace(/\r\n/g,"\n").trim()==="saved: flash verified",raw};}
export function parseDefaultsReply(raw:string):{ok:boolean;raw:string}{return{ok:raw.replace(/\r\n/g,"\n").trim()==="defaults restored",raw};}
