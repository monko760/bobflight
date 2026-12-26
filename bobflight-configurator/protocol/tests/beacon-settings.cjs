/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/* N8 DShot beacon settings: storage/export scope compatibility (pre-N4, N4 and N8 schema 14),
 * fail-closed set dshot_beacon_* parsing, beacon test rejection in backups, older-firmware
 * detection, and the protocol mock FC. */
const assert = require("node:assert/strict");
const p = require("../dist");
const PRE = p.STORAGE_SCOPE_V14_PRE_N4, N4 = p.STORAGE_SCOPE_V14_N4, N8 = p.STORAGE_SCOPE_V14_N8;
assert.equal(N8, N4 + ",beacon");
assert.equal(p.STORAGE_SCOPE_V14, p.STORAGE_SCOPE_V14_P5, "mock/current schema 14 scope is P2 (N12 + ,profiles)");
assert.equal(p.STORAGE_SCOPE_V14_N6, N8 + ",modes_aux");
assert.deepEqual([...p.BEACON_SETTING_KEYS], ["dshot_beacon_tone", "dshot_beacon_rx_lost", "dshot_beacon_rx_set"]);
assert.deepEqual({ ...p.BEACON_DEFAULTS }, { dshot_beacon_tone: 0, dshot_beacon_rx_lost: 0, dshot_beacon_rx_set: 0 });
assert.equal(p.scopeHasBeacon(PRE), false);
assert.equal(p.scopeHasBeacon(N4), false);
assert.equal(p.scopeHasBeacon(N8), true);
assert.equal(p.scopeHasBeacon(undefined), false);
assert.equal(p.scopeHasFailsafe(N8), true, "N8 keeps failsafe");

function storage(scope, schema = 14) {
  return "storage_api: 1\nbackend: flash\nschema: " + schema + "\nstate: saved\ndirty: 0\ngeneration: 2\nlast_error: none\nscope: " + scope + "\narmed: 0\nbench_active: 0\ncalibration_active: 0\nflight_enabled: 0\naccel_cal_saved: no\nstored_schema: 14\nstorage_end: 1\n";
}
for (const s of [PRE, N4, N8]) assert.equal(p.parseStorage(storage(s)).scope, s, "accepted scope " + s);
for (const bad of [N8 + ",extra", N4 + ",beacn", PRE + ",beacon", N4 + ",beacon,failsafe", N8 + ","]) assert.throws(() => p.parseStorage(storage(bad)), /scope/, bad);
assert.throws(() => p.parseStorage(storage(N8, 13)), /schema/);

const exp = (scope, cmds, schema = "14") => [
  "# bobflight_config: 1", "# schema: " + schema, "# board: kakute_f7_hdv", "# firmware: test-fw", "# kind: dump", "# mode_count: 4",
  "# scope: " + scope, "# excludes: gyro_calibration", "# accel_calibrated: no", "# accel_bias: 0 0 0", "# accel_scale: 1 1 1",
  "# accel_storage: not-calibrated", "# calibration_restore: metadata-only-recalibrate-if-flash-lost", ...cmds, "# config_end: 1", "",
].join("\n");
assert.equal(p.parseConfigurationExport(exp(PRE, ["set rate_max_roll 670"]), "dump").kind, "dump", "pre-N4 export");
assert.equal(p.parseConfigurationExport(exp(N4, ["set failsafe_procedure land"]), "dump").kind, "dump", "N4 export");
assert.equal(p.parseConfigurationExport(exp(N8, ["set failsafe_procedure land", "set dshot_beacon_tone 5", "set dshot_beacon_rx_lost 1", "set dshot_beacon_rx_set 1"]), "dump").kind, "dump", "N8 export with failsafe + beacon");
for (const ok of ["set dshot_beacon_tone 0", "set dshot_beacon_tone 5", "set dshot_beacon_rx_lost 0", "set dshot_beacon_rx_lost 1", "set dshot_beacon_rx_set 1"]) {
  assert.doesNotThrow(() => p.parseConfigurationExport(exp(N8, [ok]), "dump"), ok);
  assert.doesNotThrow(() => p.parseBackupFile(exp(N8, [ok])), ok);
  assert.doesNotThrow(() => p.assertSafeBackupCommand(ok), ok);
}
for (const bad of ["set dshot_beacon_tone 6", "set dshot_beacon_tone -1", "set dshot_beacon_tone 1.0", "set dshot_beacon_tone 01", "set dshot_beacon_tone nan",
  "set dshot_beacon_rx_lost 2", "set dshot_beacon_rx_set 2", "set dshot_beacon_rx_set on", "set dshot_beacon_unknown 1", "set dshot_beacon_tone", "set dshot_beacon_tone 1 1", "set dshot_beacon_tone +1"]) {
  assert.throws(() => p.parseConfigurationExport(exp(N8, [bad]), "dump"), /beacon|Unsupported/, bad);
  assert.ok(p.isUnsafeBackupCommand(bad), bad);
}
/* beacon lines refused when the export scope does not advertise beacon. */
for (const s of [PRE, N4]) {
  assert.throws(() => p.parseConfigurationExport(exp(s, ["set dshot_beacon_tone 1"]), "dump"), /beacon/);
  assert.throws(() => p.parseBackupFile(exp(s, ["set dshot_beacon_tone 1"])));
}
/* beacon test is never a backup command. */
for (const c of ["beacon test", "beacon test 1", "beacon test 5", "beacon"]) {
  assert.throws(() => p.parseConfigurationExport(exp(N8, [c]), "dump"), /Unsupported/, c);
  assert.throws(() => p.parseBackupFile(exp(N8, [c])), c);
  assert.ok(p.isUnsafeBackupCommand(c), c);
}
assert.throws(() => p.parseConfigurationExport(exp(N8, [], "13"), "dump"), /Unsupported export identity/);

/* CLI allow predicate. */
for (const c of ["get dshot_beacon_tone", "set dshot_beacon_rx_set 1", "beacon test", "beacon test 3"]) assert.ok(p.isBeaconCliCommand(c), c);
for (const c of ["set dshot_beacon_tone 6", "beacon test 6", "beacon test 0", "beacon test x", "get dshot_beacon_x", "beacon stop"]) assert.ok(!p.isBeaconCliCommand(c), c);

/* older-firmware: expected scope is the N8 scope. */
const live = (scope, schema = 14) => p.readVerifiedLiveStorage(storage(scope, schema).replace(/\n/g, "\r\n"));
assert.deepEqual(p.detectOlderFirmware(live(N8)).missingScopes, ["modes_aux", "level_tuning", "crsf_telemetry", "pid_extras", "profiles", "antigravity_dmin", "throttle_shaping", "motor_output_limit"], "N8 schema 14 flagged missing modes_aux");
assert.deepEqual(p.detectOlderFirmware(live(p.STORAGE_SCOPE_V14_N6)).missingScopes, ["level_tuning", "crsf_telemetry", "pid_extras", "profiles", "antigravity_dmin", "throttle_shaping", "motor_output_limit"], "pre-N7 (N6) schema 14 flagged missing level_tuning");
assert.deepEqual(p.detectOlderFirmware(live(p.STORAGE_SCOPE_V14_N7)).missingScopes, ["crsf_telemetry", "pid_extras", "profiles", "antigravity_dmin", "throttle_shaping", "motor_output_limit"], "pre-N9 (N7) schema 14 flagged missing crsf_telemetry");
assert.deepEqual(p.detectOlderFirmware(live(N4)).missingScopes, ["beacon", "modes_aux", "level_tuning", "crsf_telemetry", "pid_extras", "profiles", "antigravity_dmin", "throttle_shaping", "motor_output_limit"], "N4 schema 14 flagged missing beacon");
assert.deepEqual(p.detectOlderFirmware(live(PRE)).missingScopes, ["failsafe", "beacon", "modes_aux", "level_tuning", "crsf_telemetry", "pid_extras", "profiles", "antigravity_dmin", "throttle_shaping", "motor_output_limit"], "pre-N4 schema 14 flagged");
assert.equal(p.detectOlderFirmware(live(N4)).expectedScope, p.STORAGE_SCOPE_V14_P5);

/* Protocol mock FC. */
(async () => {
  let t = 10000;
  const m = new p.MockBeaconSettings(() => t);
  assert.equal(m.handle("get dshot_beacon_tone", false), "dshot_beacon_tone=0\r\n");
  assert.equal(m.handle("set dshot_beacon_tone 5", false), "ok dshot_beacon_tone=5\r\n");
  assert.equal(m.handle("set dshot_beacon_tone 6", false), "set failed\r\n");
  assert.equal(m.handle("set dshot_beacon_rx_lost 1", true), "set failed: armed\r\n");
  assert.equal(m.handle("get dshot_beacon_tone", false), "dshot_beacon_tone=5\r\n");
  assert.equal(m.handle("beacon test", false), "ok: beacon tone 5\r\n");
  assert.equal(m.handle("beacon test 2", false), "error: beacon_cooldown\r\n");
  t += 1000;
  assert.equal(m.handle("beacon test 2", false), "ok: beacon tone 2\r\n");
  t += 1000;
  assert.equal(m.handle("beacon test 2", true), "error: armed\r\n");
  assert.equal(m.handle("beacon test 2", false, true), "error: motor_test_active\r\n");
  assert.equal(m.handle("beacon test 9", false), "error: invalid_tone\r\n");
  assert.equal(m.handle("beacon", false), "error: invalid_tone\r\n");
  assert.equal(m.handle("set dshot_beacon_tone 0", false), "ok dshot_beacon_tone=0\r\n");
  assert.equal(m.handle("beacon test", false), "error: beacon_disabled\r\n");
  assert.equal(m.handle("get min_throttle", false), null);

  console.log("PASS N8 beacon protocol: pre-N4 + N4 + N8 scopes accepted, fail-closed set dshot_beacon_*, beacon test rejected in backups, older-firmware missing beacon, scopeHasBeacon, mock");
})().catch((e) => { console.error(e); process.exit(1); });
