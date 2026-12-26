/* Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0 */
/**
 * P5 motor output limit (schema 14, append-only, layout 688 -> 700): one key per PID profile.
 *   motor_output_limit  25..100  default 100  integer %; armed flight motor outputs are scaled by
 *                       limit/100 and clamped to [0, limit/100]. 100 = no limit.
 * P5 firmware appends ,motor_output_limit after ,throttle_shaping in the storage scope.
 */
export const MOTOR_OUTPUT_LIMIT_KEY = 'motor_output_limit' as const;
export const MOTOR_OUTPUT_LIMIT_DEFAULT = 100;
export const MOTOR_OUTPUT_LIMIT_BOUNDS = { min: 25, max: 100 } as const;

export function scopeHasMotorOutputLimit(scope: string | undefined): boolean {
  return (scope ?? '').split(',').includes('motor_output_limit');
}

/** Domain check: whole number 25..100. */
export function validateMotorOutputLimitValue(value: number): boolean {
  return Number.isInteger(value) && value >= MOTOR_OUTPUT_LIMIT_BOUNDS.min && value <= MOTOR_OUTPUT_LIMIT_BOUNDS.max;
}

/** Fail-closed check for one exported motor_output_limit value token (FW spelling: plain integer, no sign, fraction, exponent or leading zeros). */
export function motorOutputLimitExportValueValid(value: string): boolean {
  return /^(?:0|[1-9]\d*)$/.test(value) && validateMotorOutputLimitValue(Number(value));
}

/** P5 CLI lines the Configurator may send: get motor_output_limit and set motor_output_limit 25..100. */
export function isMotorOutputLimitCliCommand(cmd: string): boolean {
  if (cmd === 'get motor_output_limit') return true;
  const s = /^set motor_output_limit (\S+)$/.exec(cmd);
  return !!s && motorOutputLimitExportValueValid(s[1]);
}
