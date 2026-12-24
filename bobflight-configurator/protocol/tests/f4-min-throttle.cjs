/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/* F4 no motor stop while armed: min_throttle is 0.01..0.2, compared at binary32
 * precision so FW %.9g spellings of the bounds (0.01f -> 0.00999999978,
 * 0.2f -> 0.200000003) round-trip. Pre-F4 backups with "set min_throttle 0"
 * are rejected fail-closed by export, backup file and restore command checks. */
const assert = require("node:assert/strict");
const p = require("../dist");
const N4 = p.STORAGE_SCOPE_V14_N4;
const exp = (cmds) => [
  "# bobflight_config: 1", "# schema: 14", "# board: kakute_f7_hdv", "# firmware: test-fw", "# kind: dump", "# mode_count: 4",
  "# scope: " + N4, "# excludes: gyro_calibration", "# accel_calibrated: no", "# accel_bias: 0 0 0", "# accel_scale: 1 1 1",
  "# accel_storage: not-calibrated", "# calibration_restore: metadata-only-recalibrate-if-flash-lost", ...cmds, "# config_end: 1", "",
].join("\n");

const okValues = [0.01, 0.05, 0.1, 0.2, Number("0.00999999978"), Number("0.200000003"), Math.fround(0.01), Math.fround(0.2)];
for (const v of okValues) assert.equal(p.validateSettingValue("min_throttle", v), true, "accept " + v);
const badValues = [0, 0.009, 0.0099, 0.005, 0.2001, 0.21, -0.01, -1, NaN, Infinity, -Infinity, 0.009999999];
for (const v of badValues) assert.equal(p.validateSettingValue("min_throttle", v), false, "reject " + v);

for (const ok of ["set min_throttle 0.01", "set min_throttle 0.00999999978", "set min_throttle 0.05", "set min_throttle 0.2", "set min_throttle 0.200000003"]) {
  assert.doesNotThrow(() => p.parseConfigurationExport(exp([ok]), "dump"), ok);
  assert.doesNotThrow(() => p.parseBackupFile(exp([ok])), ok);
  assert.doesNotThrow(() => p.assertSafeBackupCommand(ok), ok);
  assert.equal(p.isUnsafeBackupCommand(ok), false, ok);
}
for (const bad of ["set min_throttle 0", "set min_throttle 0.0", "set min_throttle 0.009", "set min_throttle 0.0099",
  "set min_throttle 0.2001", "set min_throttle 0.21", "set min_throttle -0.01"]) {
  assert.throws(() => p.parseConfigurationExport(exp([bad]), "dump"), /Invalid exported setting|Unsupported/, bad);
  assert.throws(() => p.parseBackupFile(exp([bad])), bad);
  assert.throws(() => p.assertSafeBackupCommand(bad), /refused backup command/, bad);
  assert.equal(p.isUnsafeBackupCommand(bad), true, bad);
}
console.log("PASS F4 min_throttle protocol: 0.01..0.2 binary32-safe bounds, %.9g boundary spellings round-trip, pre-F4 min_throttle 0 backups fail closed");
