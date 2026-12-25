/* Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0 */
/**
 * Mock FW for the P5 motor output limit key (same wire as drivers/motor_output_limit_cli.h).
 *   get motor_output_limit           -> motor_output_limit=<25..100>
 *   set motor_output_limit <25..100> -> ok motor_output_limit=<n> | set failed
 *   set refused while armed: "set failed: armed"; during a bench motor test: the bench/calibration refusal.
 * The value is the active PID profile's; MockProfiles swaps it on a PID profile switch.
 */
import { MOTOR_OUTPUT_LIMIT_DEFAULT, motorOutputLimitExportValueValid } from "./motor-output-limit";

export class MockMotorOutputLimit {
  private v = MOTOR_OUTPUT_LIMIT_DEFAULT;
  value(): number { return this.v; }
  setValue(value: number): void { this.v = value; }
  reset(): void { this.v = MOTOR_OUTPUT_LIMIT_DEFAULT; }
  /** defaults pid: the active PID profile's motor_output_limit back to 100. */
  defaults(): void { this.reset(); }
  handle(line: string, armed: boolean, benchActive = false): string | null {
    if (line === 'get motor_output_limit') return 'motor_output_limit=' + this.v + '\r\n';
    if (!/^set motor_output_limit(?:\s|$)/.test(line)) return null;
    if (armed) return 'set failed: armed\r\n';
    if (benchActive) return 'set failed: finish motor tests/calibration first\r\n';
    const m = /^set motor_output_limit (\S+)$/.exec(line);
    if (!m || !motorOutputLimitExportValueValid(m[1])) return 'set failed\r\n';
    this.v = Number(m[1]);
    return 'ok motor_output_limit=' + this.v + '\r\n';
  }
}
