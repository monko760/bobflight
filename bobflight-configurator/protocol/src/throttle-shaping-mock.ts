/* Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0 */
/**
 * Mock FW for the P4 throttle shaping keys (same wire as drivers/throttle_shaping_cli.h).
 *   get throttle_mid | throttle_expo | throttle_limit_percent | throttle_boost -> <key>=<integer>
 *   get throttle_limit_type -> throttle_limit_type=<off|scale|clip>
 *   set refused while armed: "set failed: armed"; during a bench motor test: the bench/calibration refusal.
 * Values are numbers; throttle_limit_type is 0 off, 1 scale, 2 clip, printed as its token.
 * The values are the active rate profile's; MockProfiles swaps them on a rate profile switch.
 */
import {
  THROTTLE_SHAPING_DEFAULTS,
  THROTTLE_LIMIT_TYPES,
  isThrottleShapingKey,
  throttleShapingExportValueValid,
  type ThrottleShapingKey,
} from "./throttle-shaping";

export function throttleShapingDefaultValue(key: ThrottleShapingKey): number {
  if (key === 'throttle_limit_type') return 0;
  return THROTTLE_SHAPING_DEFAULTS[key];
}
export function formatThrottleShapingValue(key: string, value: number): string {
  return key === 'throttle_limit_type' ? THROTTLE_LIMIT_TYPES[Math.round(value)] ?? 'off' : String(Math.round(value));
}

export class MockThrottleShaping {
  private v: Record<ThrottleShapingKey, number> = { throttle_mid: 50, throttle_expo: 0, throttle_limit_type: 0, throttle_limit_percent: 100, throttle_boost: 0 };
  value(key: ThrottleShapingKey): number { return this.v[key]; }
  setValue(key: ThrottleShapingKey, value: number): void { this.v[key] = value; }
  reset(): void { this.v = { throttle_mid: 50, throttle_expo: 0, throttle_limit_type: 0, throttle_limit_percent: 100, throttle_boost: 0 }; }
  /** defaults rates: the active rate profile's five keys back to defaults. */
  defaults(): void { this.reset(); }
  handle(line: string, armed: boolean, benchActive = false): string | null {
    const g = /^get (\S+)$/.exec(line);
    if (g && isThrottleShapingKey(g[1])) return g[1] + "=" + formatThrottleShapingValue(g[1], this.v[g[1]]) + "\r\n";
    if (!/^set throttle_(?:mid|expo|limit_type|limit_percent|boost)(?:\s|$)/.test(line)) return null;
    if (armed) return "set failed: armed\r\n";
    if (benchActive) return "set failed: finish motor tests/calibration first\r\n";
    const m = /^set (\S+)(?: (\S+))?$/.exec(line);
    if (!m || m[2] === undefined) return "set failed\r\n";
    if (!isThrottleShapingKey(m[1]) || !throttleShapingExportValueValid(m[1], m[2])) return "set failed\r\n";
    this.v[m[1]] = m[1] === 'throttle_limit_type' ? (THROTTLE_LIMIT_TYPES as readonly string[]).indexOf(m[2]) : Number(m[2]);
    return "ok " + m[1] + "=" + formatThrottleShapingValue(m[1], this.v[m[1]]) + "\r\n";
  }
}
