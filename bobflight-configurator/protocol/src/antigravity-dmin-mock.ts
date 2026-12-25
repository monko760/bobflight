/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * Mock FW for the P3 Anti-Gravity and D-Min keys (same wire as drivers/antigravity_dmin_cli.h).
 *   get antigravity_gain | antigravity_cutoff_hz | d_min_roll | d_min_pitch | d_min_yaw | d_min_gain | d_min_advance -> <key>=<value>
 *   set refused while armed: "set failed: armed"; during a bench motor test: the
 *   bench/calibration refusal; bad value: "set failed".
 * Floats are stored as binary32 and printed with the FW %.9g spelling.
 * The values are the active PID profile's; MockProfiles swaps them on a PID profile switch.
 */
import {
  ANTIGRAVITY_DMIN_DEFAULTS,
  antigravityDminExportValueValid,
  isAntigravityDminKey,
  type AntigravityDminKey,
} from "./storage";
import { formatFw9g } from "./level-tuning-mock";

export class MockAntigravityDmin {
  private v: Record<AntigravityDminKey, number> = { ...ANTIGRAVITY_DMIN_DEFAULTS };
  value(key: AntigravityDminKey): number { return this.v[key]; }
  setValue(key: AntigravityDminKey, value: number): void { this.v[key] = Math.fround(value); }
  reset(): void { this.v = { ...ANTIGRAVITY_DMIN_DEFAULTS }; }
  handle(line: string, armed: boolean, benchActive = false): string | null {
    const g = /^get (\S+)$/.exec(line);
    if (g && isAntigravityDminKey(g[1])) return g[1] + "=" + formatFw9g(this.v[g[1]]) + "\r\n";
    if (!/^set (?:antigravity_(?:gain|cutoff_hz)|d_min_(?:roll|pitch|yaw|gain|advance))(?:\s|$)/.test(line)) return null;
    if (armed) return "set failed: armed\r\n";
    if (benchActive) return "set failed: finish motor tests/calibration first\r\n";
    const m = /^set (\S+)(?: (\S+))?$/.exec(line);
    if (!m || m[2] === undefined) return "set failed\r\n";
    if (!isAntigravityDminKey(m[1]) || !antigravityDminExportValueValid(m[1], m[2])) return "set failed\r\n";
    this.v[m[1]] = Math.fround(Number(m[2]));
    return "ok " + m[1] + "=" + formatFw9g(this.v[m[1]]) + "\r\n";
  }
}
