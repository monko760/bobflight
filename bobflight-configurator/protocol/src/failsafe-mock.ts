/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * Mock FW for the N4 failsafe settings (same wire as drivers/failsafe_cli.h).
 *   get failsafe_procedure -> failsafe_procedure=drop|land
 *   get failsafe_delay_ms / failsafe_off_delay_ms / failsafe_throttle -> <key>=<value>
 *   set refused while armed: "set failed: armed"; bad value: "set failed".
 * The mock mirrors the FW only to produce FW-identical replies.
 */
import { failsafeExportValueValid } from "./storage";

export interface FailsafeMockValues { failsafe_procedure: string; failsafe_delay_ms: string; failsafe_off_delay_ms: string; failsafe_throttle: string }
const DEFAULTS: FailsafeMockValues = { failsafe_procedure: "drop", failsafe_delay_ms: "0", failsafe_off_delay_ms: "3000", failsafe_throttle: "0.35" };

/** C snprintf("%.6g") for the mock's stored decimal text. */
function g6(text: string): string {
  const n = Number(text);
  if (n === 0) return "0";
  return String(Number(n.toPrecision(6)));
}

export class MockFailsafeSettings {
  private v: FailsafeMockValues = { ...DEFAULTS };
  snapshot(): FailsafeMockValues { return { ...this.v }; }
  isDefault(key: keyof FailsafeMockValues): boolean {
    return key === "failsafe_procedure" ? this.v[key] === DEFAULTS[key] : Number(this.v[key]) === Number(DEFAULTS[key]);
  }
  /** Export text as FW `%.9g` would print the stored binary32 value. */
  exportValue(key: keyof FailsafeMockValues): string {
    if (key === "failsafe_procedure") return this.v[key];
    const f = Math.fround(Number(this.v[key]));
    return String(Number(f.toPrecision(9)));
  }
  handle(line: string, armed: boolean): string | null {
    const g = /^get (failsafe_[a-z_]+)$/.exec(line);
    if (g) {
      const k = g[1] as keyof FailsafeMockValues;
      if (!(k in this.v)) return "unknown key\r\n";
      return `${k}=${k === "failsafe_procedure" ? this.v[k] : g6(this.v[k])}\r\n`;
    }
    if (!/^set failsafe_/.test(line)) return null;
    if (armed) return "set failed: armed\r\n";
    const m = /^set (failsafe_[a-z_]+)(?: (.*))?$/.exec(line);
    if (!m || m[2] === undefined || m[2].trim() === "") return "set failed\r\n";
    const k = m[1] as keyof FailsafeMockValues;
    const value = m[2].trim();
    if (!(k in this.v) || !failsafeExportValueValid(k, value)) return "set failed\r\n";
    this.v[k] = value;
    return `ok ${k}=${k === "failsafe_procedure" ? value : g6(value)}\r\n`;
  }
}
