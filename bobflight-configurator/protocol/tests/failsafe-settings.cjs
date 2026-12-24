/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/* N4 failsafe settings: storage/export scope compatibility (pre-N4 and N4 schema 14)
 * and fail-closed `set failsafe_*` parsing, plus the protocol mock FC. */
const assert = require("node:assert/strict");
const p = require("../dist");
const PRE = p.STORAGE_SCOPE_V14_PRE_N4, N4 = p.STORAGE_SCOPE_V14_N4;
assert.equal(N4, PRE + ",failsafe");
assert.equal(p.STORAGE_SCOPE_V14, p.STORAGE_SCOPE_V14_N12, "mock/current schema 14 scope is N12 (N9 + ,pid_extras)");

function storage(scope, schema = 14) {
  return `storage_api: 1\nbackend: flash\nschema: ${schema}\nstate: saved\ndirty: 0\ngeneration: 2\nlast_error: none\nscope: ${scope}\narmed: 0\nbench_active: 0\ncalibration_active: 0\nflight_enabled: 0\naccel_cal_saved: no\nstored_schema: 14\nstorage_end: 1\n`;
}
assert.equal(p.parseStorage(storage(PRE)).scope, PRE, "pre-N4 schema 14 storage accepted");
assert.equal(p.parseStorage(storage(N4)).scope, N4, "N4 schema 14 storage accepted");
assert.equal(p.scopeHasFailsafe(p.parseStorage(storage(PRE)).scope), false);
assert.equal(p.scopeHasFailsafe(p.parseStorage(storage(N4)).scope), true);
for (const bad of [PRE + ",failsafe,extra", PRE + ",failsaf", "failsafe", N4 + ","]) assert.throws(() => p.parseStorage(storage(bad)), /scope/, bad);

const exp = (scope, cmds, schema = "14") => [
  "# bobflight_config: 1", `# schema: ${schema}`, "# board: kakute_f7_hdv", "# firmware: test-fw", "# kind: dump", "# mode_count: 4",
  `# scope: ${scope}`, "# excludes: gyro_calibration", "# accel_calibrated: no", "# accel_bias: 0 0 0", "# accel_scale: 1 1 1",
  "# accel_storage: not-calibrated", "# calibration_restore: metadata-only-recalibrate-if-flash-lost", ...cmds, "# config_end: 1", "",
].join("\n");
assert.equal(p.parseConfigurationExport(exp(PRE, ["set rate_max_roll 670"]), "dump").kind, "dump", "pre-N4 export");
assert.equal(p.parseConfigurationExport(exp(N4, ["set failsafe_procedure land", "set failsafe_delay_ms 5000", "set failsafe_off_delay_ms 10000", "set failsafe_throttle 0.8"]), "dump").kind, "dump", "N4 export");
for (const ok of ["set failsafe_procedure drop", "set failsafe_delay_ms 0", "set failsafe_off_delay_ms 0", "set failsafe_throttle 0", "set failsafe_throttle 0.35", "set failsafe_throttle .5", "set failsafe_throttle 0.349999994"])
  assert.doesNotThrow(() => p.parseConfigurationExport(exp(N4, [ok]), "dump"), ok);
for (const bad of ["set failsafe_procedure hold", "set failsafe_procedure HOLD", "set failsafe_procedure", "set failsafe_delay_ms -1", "set failsafe_delay_ms 5001",
  "set failsafe_delay_ms 1.5", "set failsafe_delay_ms nan", "set failsafe_off_delay_ms 10001", "set failsafe_off_delay_ms -5", "set failsafe_throttle 0.9",
  "set failsafe_throttle -0.1", "set failsafe_throttle inf", "set failsafe_throttle nan", "set failsafe_throttle 35%", "set failsafe_unknown 1", "set failsafe_throttle 0.5 1"])
  assert.throws(() => p.parseConfigurationExport(exp(N4, [bad]), "dump"), /failsafe|Unsupported/, bad);
/* failsafe lines are refused when the export scope does not advertise failsafe. */
assert.throws(() => p.parseConfigurationExport(exp(PRE, ["set failsafe_procedure drop"]), "dump"), /failsafe/);
assert.throws(() => p.parseConfigurationExport(exp(PRE, ["set failsafe_delay_ms 100"]), "dump"), /failsafe/);
assert.throws(() => p.parseConfigurationExport(exp(PRE, ["set failsafe_procedure land"]), "dump", "13"), /failsafe|Unsupported/);
/* schema 13 export with an N4 scope is not accepted. */
assert.throws(() => p.parseConfigurationExport(exp(N4, [], "13"), "dump"), /Unsupported export identity/);

/* QA PR #120: FW stores binary32 0.8f and prints it as 0.800000012 (%.9g). That spelling
 * is the stored max and must be accepted everywhere; values above binary32 0.8f stay rejected. */
for (const ok of ["set failsafe_throttle 0.800000012", "set failsafe_throttle 0.80000003"]) {
  assert.ok(p.failsafeExportValueValid("failsafe_throttle", ok.split(" ")[2]), ok);
  assert.doesNotThrow(() => p.parseConfigurationExport(exp(N4, [ok]), "dump"), ok);
  assert.doesNotThrow(() => p.parseBackupFile(exp(N4, [ok])), ok);
  assert.doesNotThrow(() => p.assertSafeBackupCommand(ok), ok);
  assert.ok(!p.isUnsafeBackupCommand(ok), ok);
}
for (const bad of ["set failsafe_throttle 0.80000005", "set failsafe_throttle 0.8000001", "set failsafe_throttle 0.81",
  "set failsafe_throttle +0.800000012", "set failsafe_throttle 8.00000012e-1", "set failsafe_throttle 0.800000012f"]) {
  assert.throws(() => p.parseConfigurationExport(exp(N4, [bad]), "dump"), /failsafe|Unsupported/, bad);
  assert.throws(() => p.parseBackupFile(exp(N4, [bad])), bad);
  assert.ok(p.isUnsafeBackupCommand(bad), bad);
}
{
  const m = new p.MockFailsafeSettings();
  assert.equal(m.handle("set failsafe_throttle 0.8", false), "ok failsafe_throttle=0.8\r\n");
  assert.equal(m.exportValue("failsafe_throttle"), "0.800000012", "mock dump spelling of 0.8f");
  assert.equal(m.handle("set failsafe_throttle " + m.exportValue("failsafe_throttle"), false), "ok failsafe_throttle=0.8\r\n", "mock restore of dumped 0.8f");
  assert.equal(m.handle("set failsafe_throttle 0.8000001", false), "set failed\r\n");
}

/* Backup restore: same allowlist. */
assert.doesNotThrow(() => p.parseBackupFile(exp(N4, ["set failsafe_procedure land", "set failsafe_throttle 0.5"])));
assert.throws(() => p.parseBackupFile(exp(PRE, ["set failsafe_procedure land"])));
assert.throws(() => p.parseBackupFile(exp(N4, ["set failsafe_throttle 0.9"])));
assert.doesNotThrow(() => p.assertSafeBackupCommand("set failsafe_procedure land"));
assert.ok(p.isUnsafeBackupCommand("set failsafe_procedure hold"));

/* CLI allow predicate. */
for (const c of ["get failsafe_procedure", "set failsafe_throttle 0.8", "set failsafe_delay_ms 5000"]) assert.ok(p.isFailsafeCliCommand(c), c);
for (const c of ["set failsafe_procedure hold", "set failsafe_throttle 0.9", "get failsafe_x", "set failsafe_delay_ms 5001"]) assert.ok(!p.isFailsafeCliCommand(c), c);

/* Protocol mock FC. */
(async () => {
  const lines = [];
  const m = new p.MockFailsafeSettings();
  assert.equal(m.handle("get failsafe_procedure", false), "failsafe_procedure=drop\r\n");
  assert.equal(m.handle("get failsafe_throttle", false), "failsafe_throttle=0.35\r\n");
  assert.equal(m.handle("set failsafe_procedure land", false), "ok failsafe_procedure=land\r\n");
  assert.equal(m.handle("set failsafe_procedure hold", false), "set failed\r\n");
  assert.equal(m.handle("set failsafe_throttle 0.9", false), "set failed\r\n");
  assert.equal(m.handle("set failsafe_delay_ms 10", true), "set failed: armed\r\n");
  assert.equal(m.handle("get failsafe_procedure", false), "failsafe_procedure=land\r\n");
  assert.equal(m.handle("get min_throttle", false), null);
  void lines;
  console.log("PASS N4 failsafe protocol: pre-N4 + N4 scopes accepted, fail-closed set failsafe_* parsing, binary32 0.800000012 throttle round trip, backup restore, mock");
})().catch((e) => { console.error(e); process.exit(1); });
