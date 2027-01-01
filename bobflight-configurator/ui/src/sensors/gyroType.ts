/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * W4-001 additive firmware field (bobflight-firmware gyro_type_name()):
 *
 *   gyro_type: MPU6000 | BMI270 | ICM42688 | unknown
 *
 * Printed in the CLI `status` reply right after `gyro_bind`, and in the
 * `sensors` and `calibration` replies right before sensors_end /
 * calibration_end. Display only: nothing here gates arming or flashing.
 *
 * Rules: a missing key (older firmware), an empty value, a key sent twice, or
 * any token this Configurator does not know shows "unknown".
 */
export type GyroType = "MPU6000" | "BMI270" | "ICM42688" | "unknown";
export const GYRO_TYPES: readonly GyroType[] = ["MPU6000", "BMI270", "ICM42688"];

export function parseGyroType(raw: string | null | undefined): GyroType {
  if (!raw) return "unknown";
  let found: string | undefined;
  for (const line of raw.split(/\r?\n/)) {
    const m = /^\s*gyro_type\s*:\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    if (found !== undefined) return "unknown";
    found = m[1];
  }
  return (GYRO_TYPES as readonly string[]).includes(found ?? "") ? (found as GyroType) : "unknown";
}
