/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * Mock FW for the N7 Angle/Horizon tuning keys (same wire as drivers/level_cli.h).
 *   get angle_limit_deg | angle_strength | angle_max_rate_dps | horizon_transition_pct -> <key>=<value>
 *   set refused while armed: "set failed: armed"; during a bench motor test: the
 *   bench/calibration refusal; bad value: "set failed".
 * Values are stored as binary32 and printed with the FW %.9g spelling.
 */
import { LEVEL_TUNING_DEFAULTS, LEVEL_TUNING_KEYS, levelTuningExportValueValid, type LevelTuningKey } from "./storage";

/** C printf "%.9g": 9 significant digits, trailing zeros removed (the FW get/ok/export spelling). */
export function formatFw9g(n: number): string {
  const f = Math.fround(n);
  if (Number.isInteger(f) && Math.abs(f) < 1e9) return String(f);
  let s = f.toExponential(8);
  const m = /^(-?)(\d)\.?(\d*)e([+-]\d+)$/.exec(s)!;
  const exp = Number(m[4]);
  if (exp < -4 || exp >= 9) return m[1] + m[2] + (m[3] ? "." + m[3].replace(/0+$/, "") : "") + "e" + (exp < 0 ? "-" : "+") + String(Math.abs(exp)).padStart(2, "0");
  s = f.toFixed(Math.max(0, 8 - exp));
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}

export class MockLevelTuning {
  private v: Record<LevelTuningKey, number> = { ...LEVEL_TUNING_DEFAULTS };
  snapshot(): Record<LevelTuningKey, string> {
    const out = {} as Record<LevelTuningKey, string>;
    for (const k of LEVEL_TUNING_KEYS) out[k] = formatFw9g(this.v[k]);
    return out;
  }
  isDefault(key: LevelTuningKey): boolean { return Math.fround(this.v[key]) === Math.fround(LEVEL_TUNING_DEFAULTS[key]); }
  exportValue(key: LevelTuningKey): string { return formatFw9g(this.v[key]); }
  reset(): void { this.v = { ...LEVEL_TUNING_DEFAULTS }; }
  handle(line: string, armed: boolean, benchActive = false): string | null {
    const g = /^get (\S+)$/.exec(line);
    if (g && (LEVEL_TUNING_KEYS as readonly string[]).includes(g[1])) return g[1] + "=" + formatFw9g(this.v[g[1] as LevelTuningKey]) + "\r\n";
    if (!/^set (?:angle_|horizon_transition_pct(?:\s|$))/.test(line)) return null;
    if (armed) return "set failed: armed\r\n";
    if (benchActive) return "set failed: finish motor tests/calibration first\r\n";
    const m = /^set (\S+)(?: (\S+))?$/.exec(line);
    if (!m || m[2] === undefined) return "set failed\r\n";
    if (!(LEVEL_TUNING_KEYS as readonly string[]).includes(m[1]) || !levelTuningExportValueValid(m[1], m[2])) return "set failed\r\n";
    const k = m[1] as LevelTuningKey;
    this.v[k] = Math.fround(Number(m[2]));
    return "ok " + k + "=" + formatFw9g(this.v[k]) + "\r\n";
  }
}
