/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
const assert = require("node:assert/strict");
const p = require("../dist");

function storageReply(schema, scope, extra = []) {
  return [
    "storage_api: 1",
    "backend: flash",
    `schema: ${schema}`,
    "state: saved",
    "dirty: 0",
    "generation: 2",
    "last_error: none",
    `scope: ${scope}`,
    "armed: 0",
    "bench_active: 0",
    "calibration_active: 0",
    "flight_enabled: 0",
    ...extra,
    "storage_end: 1",
  ].join("\r\n") + "\r\n";
}

function detectRaw(raw) {
  return p.detectOlderFirmware(p.readVerifiedLiveStorage(raw));
}

const current = storageReply(14, p.STORAGE_SCOPE_V14, ["accel_cal_saved: no", "stored_schema: 14"]);
assert.equal(p.STORAGE_SCHEMA, 14);
assert.equal(detectRaw(current), null, "current schema + full scope is silent");
assert.equal(p.detectOlderFirmware(p.parseStorage(current)), null, "verified StorageSnapshot of current firmware is silent");
console.log("PASS current N8 schema 14 + full scope (with ,failsafe,beacon) → silent");

const preN4 = storageReply(14, p.STORAGE_SCOPE_V14_PRE_N4, ["accel_cal_saved: no", "stored_schema: 14"]);
const preN4Notice = detectRaw(preN4);
assert.ok(preN4Notice, "pre-N4 schema 14 without ,failsafe is flagged");
assert.equal(preN4Notice.reportedSchema, 14);
assert.equal(preN4Notice.expectedSchema, 14);
assert.equal(preN4Notice.schemaOlder, false);
assert.deepEqual(preN4Notice.missingScopes, ["failsafe", "beacon", "modes_aux", "level_tuning", "crsf_telemetry", "pid_extras", "profiles", "antigravity_dmin", "throttle_shaping", "motor_output_limit"]);
assert.equal(preN4Notice.reportedScope, p.STORAGE_SCOPE_V14_PRE_N4);
assert.equal(preN4Notice.expectedScope, p.STORAGE_SCOPE_V14);
assert.deepEqual(p.detectOlderFirmware(p.parseStorage(preN4)).missingScopes, ["failsafe", "beacon", "modes_aux", "level_tuning", "crsf_telemetry", "pid_extras", "profiles", "antigravity_dmin", "throttle_shaping", "motor_output_limit"], "parsed pre-N4 StorageSnapshot is flagged too");
assert.deepEqual(detectRaw(storageReply(14, p.STORAGE_SCOPE_V14_N8)).missingScopes, ["modes_aux", "level_tuning", "crsf_telemetry", "pid_extras", "profiles", "antigravity_dmin", "throttle_shaping", "motor_output_limit"], "pre-N6 (N8) schema 14 is flagged missing modes_aux");
assert.deepEqual(detectRaw(storageReply(14, p.STORAGE_SCOPE_V14_N6)).missingScopes, ["level_tuning", "crsf_telemetry", "pid_extras", "profiles", "antigravity_dmin", "throttle_shaping", "motor_output_limit"], "pre-N7 (N6) schema 14 is flagged missing level_tuning");
assert.deepEqual(detectRaw(storageReply(14, p.STORAGE_SCOPE_V14_N7)).missingScopes, ["crsf_telemetry", "pid_extras", "profiles", "antigravity_dmin", "throttle_shaping", "motor_output_limit"], "pre-N9 (N7) schema 14 flagged missing crsf_telemetry");
const n4Notice = detectRaw(storageReply(14, p.STORAGE_SCOPE_V14_N4, ["accel_cal_saved: no", "stored_schema: 14"]));
assert.ok(n4Notice, "N4 schema 14 without ,beacon is flagged");
assert.deepEqual(n4Notice.missingScopes, ["beacon", "modes_aux", "level_tuning", "crsf_telemetry", "pid_extras", "profiles", "antigravity_dmin", "throttle_shaping", "motor_output_limit"]);
assert.equal(n4Notice.expectedScope, p.STORAGE_SCOPE_V14);
console.log("PASS pre-N4 schema 14 missing ,failsafe → detected with missingScopes [failsafe]; N4 schema 14 silent");

const older13 = storageReply(13, p.STORAGE_SCOPE);
const olderNotice = detectRaw(older13);
assert.ok(olderNotice, "schema 13 is older firmware");
assert.equal(olderNotice.reportedSchema, 13);
assert.equal(olderNotice.expectedSchema, 14);
assert.equal(olderNotice.schemaOlder, true);
assert.deepEqual(olderNotice.missingScopes, ["failsafe", "beacon", "modes_aux", "level_tuning", "crsf_telemetry", "pid_extras", "profiles", "antigravity_dmin", "throttle_shaping", "motor_output_limit"]);
assert.equal(olderNotice.reportedScope, p.STORAGE_SCOPE);
console.log("PASS older schema 13 vs current 14 → detected with accurate reported/expected schema");

const missingOne = p.STORAGE_SCOPE.split(",").filter((token) => token !== "actual_rates").join(",");
const missingNotice = detectRaw(storageReply(14, missingOne, ["accel_cal_saved: no", "stored_schema: 14"]));
assert.ok(missingNotice, "missing scope token is detected");
assert.equal(missingNotice.reportedSchema, 14);
assert.equal(missingNotice.expectedSchema, 14);
assert.equal(missingNotice.schemaOlder, false);
assert.deepEqual(missingNotice.missingScopes, ["actual_rates", "failsafe", "beacon", "modes_aux", "level_tuning", "crsf_telemetry", "pid_extras", "profiles", "antigravity_dmin", "throttle_shaping", "motor_output_limit"]);
console.log("PASS missing advertised capability scope token → detected with exact missing token");

const missingTwo = p.STORAGE_SCOPE.split(",").filter((token) => token !== "dshot" && token !== "motor_direction").join(",");
const missingTwoNotice = detectRaw(storageReply(14, missingTwo, ["accel_cal_saved: no", "stored_schema: 14"]));
assert.ok(missingTwoNotice);
assert.deepEqual(missingTwoNotice.missingScopes, ["dshot", "motor_direction", "failsafe", "beacon", "modes_aux", "level_tuning", "crsf_telemetry", "pid_extras", "profiles", "antigravity_dmin", "throttle_shaping", "motor_output_limit"]);
console.log("PASS missing multiple scope tokens → exact missing tokens in STORAGE_SCOPE order");

const both = detectRaw(storageReply(13, missingOne));
assert.ok(both, "older schema and missing scope are both reported");
assert.equal(both.reportedSchema, 13);
assert.equal(both.expectedSchema, 14);
assert.equal(both.schemaOlder, true);
assert.deepEqual(both.missingScopes, ["actual_rates", "failsafe", "beacon", "modes_aux", "level_tuning", "crsf_telemetry", "pid_extras", "profiles", "antigravity_dmin", "throttle_shaping", "motor_output_limit"]);
console.log("PASS older schema and missing scope tokens → both reported honestly");

const future = detectRaw(storageReply(15, p.STORAGE_SCOPE, ["accel_cal_saved: no", "stored_schema: 14"]));
assert.equal(future, null, "schema 15 is not older firmware");
const futureMissing = detectRaw(storageReply(15, missingOne, ["accel_cal_saved: no", "stored_schema: 14"]));
assert.equal(futureMissing, null, "newer schema is not mislabeled as older even with a different scope");
console.log("PASS future/newer schema 15 vs 14 → not mislabeled as older firmware");

assert.equal(p.detectOlderFirmware(null), null);
assert.equal(p.detectOlderFirmware(undefined), null);
assert.equal(p.detectOlderFirmware({}), null);
assert.equal(p.detectOlderFirmware({ schema: 13, scope: p.STORAGE_SCOPE, verified: false }), null);
assert.equal(p.detectOlderFirmware({ schema: 13, verified: true }), null);
assert.equal(p.readVerifiedLiveStorage(null), null);
assert.equal(p.readVerifiedLiveStorage(""), null);
assert.equal(p.readVerifiedLiveStorage("unknown — try help"), null);
assert.equal(p.readVerifiedLiveStorage(storageReply(13, p.STORAGE_SCOPE).replace("storage_end: 1\r\n", "")), null);
assert.equal(detectRaw("storage_api: 1\r\nschema: 13\r\nstorage_end: 1\r\n"), null, "missing scope is unverified");
console.log("PASS null/missing/unverified snapshot → silent");

assert.equal(JSON.stringify(olderNotice).includes("0.1.0"), false, "notice never invents a firmware version");
console.log("PASS older-firmware protocol helper");
