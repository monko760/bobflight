/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * Mock FW for the N12 PID extras keys (same wire as drivers/pid_extras_cli.h).
 *   get pid_roll_f | pid_pitch_f | pid_yaw_f | tpa_rate | tpa_breakpoint | iterm_relax | iterm_relax_cutoff_hz -> <key>=<value>
 *   set refused while armed: "set failed: armed"; during a bench motor test: the
 *   bench/calibration refusal; bad value: "set failed".
 * Floats are stored as binary32 and printed with the FW %.9g spelling.
 * `defaults pid|rates|filters` never touch these keys.
 */
import { PID_EXTRAS_DEFAULTS, PID_EXTRAS_KEYS, pidExtrasExportValueValid, type PidExtrasKey } from "./storage";
import { formatFw9g } from "./level-tuning-mock";

export class MockPidExtras {
  private v: Record<PidExtrasKey, number> = { ...PID_EXTRAS_DEFAULTS };
  isDefault(key: PidExtrasKey): boolean { return Math.fround(this.v[key]) === Math.fround(PID_EXTRAS_DEFAULTS[key]); }
  exportValue(key: PidExtrasKey): string { return formatFw9g(this.v[key]); }
  value(key: PidExtrasKey): number { return this.v[key]; }
  setValue(key: PidExtrasKey, value: number): void { this.v[key] = Math.fround(value); }
  reset(): void { this.v = { ...PID_EXTRAS_DEFAULTS }; }
  handle(line: string, armed: boolean, benchActive = false): string | null {
    const g = /^get (\S+)$/.exec(line);
    if (g && (PID_EXTRAS_KEYS as readonly string[]).includes(g[1])) return g[1] + "=" + formatFw9g(this.v[g[1] as PidExtrasKey]) + "\r\n";
    if (!/^set (?:pid_(?:roll|pitch|yaw)_f|tpa_(?:rate|breakpoint)|iterm_relax(?:_cutoff_hz)?)(?:\s|$)/.test(line)) return null;
    if (armed) return "set failed: armed\r\n";
    if (benchActive) return "set failed: finish motor tests/calibration first\r\n";
    const m = /^set (\S+)(?: (\S+))?$/.exec(line);
    if (!m || m[2] === undefined) return "set failed\r\n";
    if (!(PID_EXTRAS_KEYS as readonly string[]).includes(m[1]) || !pidExtrasExportValueValid(m[1], m[2])) return "set failed\r\n";
    const k = m[1] as PidExtrasKey;
    this.v[k] = Math.fround(Number(m[2]));
    return "ok " + k + "=" + formatFw9g(this.v[k]) + "\r\n";
  }
}
