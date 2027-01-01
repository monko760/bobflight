/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/* W4-001: gyro_type parser + Sensors/Setup render of the detected gyro type. */
import assert from "node:assert/strict";
import { parseGyroType } from "../src/sensors/gyroType";
import { parseKeyValueSnapshot } from "../src/sensors/telemetry";

let checks = 0;
const eq = (a: unknown, b: unknown, msg?: string) => { checks++; assert.equal(a, b, msg); };

// Parser
eq(parseGyroType("gyro_bind: ok\r\ngyro_type: MPU6000\r\n"), "MPU6000");
eq(parseGyroType("gyro_type: BMI270\r\n"), "BMI270");
eq(parseGyroType("gyro_type: ICM42688\n"), "ICM42688");
eq(parseGyroType("gyro_type: unknown\r\n"), "unknown");
eq(parseGyroType("gyro_bind: ok\r\n"), "unknown", "older firmware without the key");
eq(parseGyroType(null), "unknown");
eq(parseGyroType(""), "unknown");
eq(parseGyroType("gyro_type: MPU6500\r\n"), "unknown", "unrecognised token");
eq(parseGyroType("gyro_type:\r\n"), "unknown", "empty value");
eq(parseGyroType("gyro_type: BMI270\r\ngyro_type: BMI270\r\n"), "unknown", "duplicate key");
eq(parseGyroType("gyro_type: bmi270\r\n"), "unknown", "case-sensitive token");
eq(parseGyroType("xgyro_type: BMI270\r\n"), "unknown", "key must be the whole key");

// The additive line does not break the strict sensors/calibration parser.
const sensors = [
  "sensors_version: 1", "sample_seq: 100", "sample_ms: 12000", "sensor_age_ms: 10",
  "gyro_ok: yes", "gyro_calibrated: yes", "accel_calibrated: no",
  "gyro_dps: 0.1 -0.2 0.05", "accel_g: 0 0 1", "accel_raw_g: 0.01 -0.02 0.99",
  "attitude_deg: 1.5 -2 0", "attitude_ready: yes", "arm: disarmed", "motor_active: no",
  "sensor_config_ok: yes", "cal_manual: no", "cal_state: idle", "cal_samples: 0",
  "cal_required: 0", "cal_faces: 0", "cal_face: -1", "cal_reason: none",
  "calibration_storage: ram-only", "gyro_type: ICM42688", "sensors_end: 1", "",
].join("\r\n");
const snap = parseKeyValueSnapshot(sensors, "sensors");
assert.ok(snap, "sensors reply with gyro_type parses"); checks++;
eq(parseGyroType(snap!.rawText), "ICM42688");

console.log(`PASS gyro_type parser: ${checks} checks`);
