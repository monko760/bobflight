/* Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0 */
/**
 * P4 throttle shaping and limit (schema 14, append-only, layout 628 -> 688): five keys per
 * RATE profile. P4 firmware appends `,throttle_shaping` after `,antigravity_dmin`.
 *   throttle_mid           0..100    default 50   integer %
 *   throttle_expo          0..100    default 0    integer % (0 = linear)
 *   throttle_limit_type    off|scale|clip default off (token, never a number)
 *   throttle_limit_percent 25..100   default 100  integer %
 *   throttle_boost         0..100    default 0    integer
 */

export const THROTTLE_SHAPING_KEYS = ['throttle_mid', 'throttle_expo', 'throttle_limit_type', 'throttle_limit_percent', 'throttle_boost'] as const;
export type ThrottleShapingKey = typeof THROTTLE_SHAPING_KEYS[number];
export const THROTTLE_LIMIT_TYPES = ['off', 'scale', 'clip'] as const;
export type ThrottleLimitType = typeof THROTTLE_LIMIT_TYPES[number];
export const THROTTLE_SHAPING_DEFAULTS = { throttle_mid: 50, throttle_expo: 0, throttle_limit_type: 'off', throttle_limit_percent: 100, throttle_boost: 0 } as const;
export const THROTTLE_SHAPING_BOUNDS = { throttle_mid: { min: 0, max: 100 }, throttle_expo: { min: 0, max: 100 }, throttle_limit_percent: { min: 25, max: 100 }, throttle_boost: { min: 0, max: 100 } } as const;

export function scopeHasThrottleShaping(scope: string | undefined): boolean { return (scope ?? '').split(',').includes('throttle_shaping'); }
export function isThrottleShapingKey(key: string): key is ThrottleShapingKey { return (THROTTLE_SHAPING_KEYS as readonly string[]).includes(key); }
export function isThrottleLimitType(token: string): token is ThrottleLimitType { return (THROTTLE_LIMIT_TYPES as readonly string[]).includes(token); }

/** Fail-closed check for one exported P4 value token (FW spelling: plain integer without sign or leading zeros; limit type exactly off|scale|clip). */
export function throttleShapingExportValueValid(key: string, value: string): boolean {
  if (!isThrottleShapingKey(key)) return false;
  if (key === 'throttle_limit_type') return isThrottleLimitType(value);
  if (!/^(?:0|[1-9]\d*)$/.test(value)) return false;
  const n = Number(value);
  const b = THROTTLE_SHAPING_BOUNDS[key];
  return n >= b.min && n <= b.max;
}

/** P4 CLI lines the Configurator may send: get and set of the five P4 keys. */
export function isThrottleShapingCliCommand(cmd: string): boolean {
  const g = /^get ([a-z_]+)$/.exec(cmd); if (g) return isThrottleShapingKey(g[1]);
  const s = /^set ([a-z_]+) (\S+)$/.exec(cmd); return !!s && throttleShapingExportValueValid(s[1], s[2]);
}

export interface ThrottleCurveSettings {
  throttle_mid: number;
  throttle_expo: number;
  throttle_limit_type: ThrottleLimitType | string;
  throttle_limit_percent: number;
}

function hermite(u: number, y0: number, y1: number, h: number, s0: number, s1: number): number {
  const u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * y0 + (u3 - 2 * u2 + u) * h * s0 + (-2 * u3 + 3 * u2) * y1 + (u3 - u2) * h * s1;
}

/** Mid/expo shaping, the firmware's float32 math (throttle_shape_curve in flight/throttle_shaping.h). t in [0, 1]. */
export function shapeThrottle(t: number, midPct: number, expoPct: number): number {
  const f = Math.fround;
  if (!Number.isFinite(t)) return 0;
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  if (expoPct === 0) return t;
  const e = f(f(expoPct > 100 ? 100 : expoPct) / 100);
  const m = f(f(midPct > 100 ? 100 : midPct) / 100);
  let y: number;
  if (t <= m && m > 0) y = hermite(f(t / m), 0, m, m, f(1 + e), f(1 - e));
  else if (m < 1) y = hermite(f(f(t - m) / f(1 - m)), m, 1, f(1 - m), f(1 - e), f(1 + e));
  else y = t;
  y = f(y);
  if (!Number.isFinite(y)) return t;
  return y < 0 ? 0 : y > 1 ? 1 : y;
}

/** Active ceiling: limit/100 for scale or clip, else 1. */
export function throttleActiveCeiling(s: Pick<ThrottleCurveSettings, 'throttle_limit_type' | 'throttle_limit_percent'>): number {
  if (s.throttle_limit_type === 'off') return 1;
  return Math.fround(s.throttle_limit_percent / 100);
}

/**
 * Shaped and limited throttle (without the dynamic boost), matching firmware throttle_shape_limit.
 * scale: shaped * limit/100; clip: min(shaped, limit/100); off: shaped.
 */
export function evaluateThrottleCurve(t: number, s: ThrottleCurveSettings): number {
  const f = Math.fround;
  const shaped = shapeThrottle(f(t), s.throttle_mid, s.throttle_expo);
  const ceiling = throttleActiveCeiling(s);
  let y = shaped;
  if (s.throttle_limit_type === 'scale') y = f(shaped * ceiling);
  else if (s.throttle_limit_type === 'clip') y = shaped < ceiling ? shaped : ceiling;
  if (!Number.isFinite(y)) return 0;
  return y < 0 ? 0 : y > ceiling ? ceiling : y;
}
