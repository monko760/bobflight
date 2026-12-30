/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const p = require("../dist");

const fixture = (kind, extra = "", board = "kakute_f7_hdv", schema = "14", firmware = "test-fw") =>
  [
    "# bobflight_config: 1",
    `# schema: ${schema}`,
    `# board: ${board}`,
    `# firmware: ${firmware}`,
    `# kind: ${kind}`,
    "# mode_count: 4",
    `# scope: ${schema === "13" ? p.STORAGE_SCOPE_V13 : p.STORAGE_SCOPE_V14}`,
    "# excludes: gyro_calibration",
    "# accel_calibrated: no",
    "# accel_bias: 0 0 0",
    "# accel_scale: 1 1 1",
    "# accel_storage: not-calibrated",
    "# calibration_restore: metadata-only-recalibrate-if-flash-lost",
    extra,
    "# config_end: 1",
    "",
  ].filter((l, i, a) => l !== "" || i === a.length - 1).join("\n");

async function withMock(fn) {
  const factory = new p.MockTransportFactory();
  const client = new p.BobFlightCliClient(factory);
  await client.connect({ path: p.MOCK_PORT_PATH, transport: "mock" });
  await new Promise((r) => setTimeout(r, 30));
  try {
    return await fn(client);
  } finally {
    await client.disconnect();
  }
}

(async () => {
  const empty = p.parseChangedSettings(fixture("diff"));
  assert.equal(empty.total, 0);
  assert.equal(empty.empty, true);
  assert.equal(empty.rows.length, 0);
  for (const group of p.SETTINGS_DIFF_GROUPS) assert.equal(empty.groups[group].length, 0);
  const emptyReport = p.formatSettingsDiffReport(empty);
  assert.match(emptyReport, /No settings differ from defaults/);
  assert.match(emptyReport, /Read-only comparison/);
  console.log("PASS 0-change diff all empty state");

  const noRows = p.diffConfigurationExports(fixture("dump"), fixture("diff"));
  assert.equal(p.settingsDiffSummary(noRows), "No settings to compare.");
  assert.match(p.formatSettingsDiffReport(noRows), /No settings to compare/);
  assert.doesNotMatch(p.formatSettingsDiffReport(noRows), /exports match|settings match/);

  const multi = p.parseChangedSettings(fixture("diff", [
    "set pid_roll_p 0.003",
    "set rate_max_roll 900",
    "set gyro_lpf_hz 200",
    "set gyro_notch1_hz 0",
    "set rpm_filter_min_hz 80",
    "receiver_map TAER",
    "mode_range ARM 1 3 1800 2100",
    "control_mode acro",
    "dshot 600",
    "set motor_direction props-in",
    "power_config 11 0 0 6 3.5 3.3 1300",
    "set align_board_yaw 10",
    "set loop_rate_hz 8000",
  ].join("\n")));
  assert.equal(multi.empty, false);
  assert.ok(multi.total >= 8);
  assert.ok(multi.groups.PID.some((r) => r.key === "set pid_roll_p" && r.value === "0.003"));
  assert.ok(multi.groups.Rates.some((r) => r.key === "set rate_max_roll" && r.value === "900"));
  assert.ok(multi.groups["Filters/Notches/RPM"].some((r) => r.key === "set gyro_lpf_hz"));
  assert.ok(multi.groups["Receiver/Modes"].some((r) => r.key === "receiver_map" && r.value === "TAER"));
  assert.ok(multi.groups["Receiver/Modes"].some((r) => r.key === "mode_range ARM 1" && r.value === "3 1800 2100"));
  assert.ok(multi.groups["Motors/DShot"].some((r) => r.key === "dshot" && r.value === "600"));
  assert.ok(multi.groups.Power.some((r) => r.key === "power_config"));
  assert.ok(multi.groups["Board Alignment"].some((r) => r.key === "set align_board_yaw" && r.value === "10"));
  assert.ok(multi.groups.Other.some((r) => r.key === "set loop_rate_hz" && r.value === "8000"));
  for (const row of multi.rows) {
    assert.equal(row.command, row.raw);
    assert.ok(row.group);
  }
  const multiReport = p.formatSettingsDiffReport(multi);
  for (const group of ["PID", "Rates", "Filters/Notches/RPM", "Receiver/Modes", "Motors/DShot", "Power", "Board Alignment", "Other"]) {
    assert.match(multiReport, new RegExp(group.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  console.log("PASS multi-group diff all rows across PID, Rates, Filters, Receiver/Modes, Motors/DShot, Power, Board Alignment, Other");

  await withMock(async (client) => {
    const dumpA = await client.sendCommand("dump all");
    const dumpB = await client.sendCommand("dump all");
    const same = p.diffConfigurationExports(dumpA, dumpB);
    assert.equal(same.changed.length, 0);
    assert.equal(same.onlyInBackup.length, 0);
    assert.equal(same.onlyOnController.length, 0);
    assert.ok(same.unchangedCount > 0);
    assert.equal(same.boardMismatch, false);
    const dumpParsed = p.parseBackupFile(dumpA);
    // P2: the selector lines that open each profile block are not settings; each selector counts once.
    const lines = p.exportCommandLines(dumpParsed.raw);
    const selectorLines = lines.filter((l) => /^set (?:pid|rate)_profile /.test(l)).length;
    assert.equal(selectorLines, 8);
    assert.equal(same.unchangedCount, lines.length - selectorLines + 2);

    await client.setSetting("rate_max_roll", "900");
    const liveDiff = p.parseChangedSettings(await client.sendCommand("diff all"));
    assert.ok(liveDiff.rows.some((r) => r.key === "set rate_max_roll" && r.value === "900"));
    const dumpNow = await client.sendCommand("dump all");
    const diffNow = await client.sendCommand("diff all");
    const vsDiff = p.diffConfigurationExports(dumpNow, diffNow);
    assert.equal(vsDiff.isDiffBackup, true);
    assert.match(vsDiff.diffBackupNote, /not deletions/);
    assert.ok(vsDiff.onlyOnController.length > 0, "dump has default settings omitted from the diff backup");
    assert.equal(vsDiff.changed.length, 0);
    console.log("PASS mock dump vs dump identical; dump vs diff reports omitted defaults as not deletions");
  });

  const dumpBase = fixture("dump", [
    "power_config 11 0 0 4 3.5 3.3 1300",
    "dshot 300",
    "set rate_max_roll 800",
    "set pid_roll_p 0.002",
    "receiver_uart 1",
    "receiver_map AETR",
    "control_mode angle",
    "control_source manual",
    "mode_range ARM 1 1 1751 2100",
  ].join("\n"));
  const dumpChanged = fixture("dump", [
    "power_config 11 0 0 6 3.5 3.3 1300",
    "dshot 600",
    "set rate_max_roll 900",
    "set pid_roll_p 0.003",
    "receiver_uart 2",
    "receiver_map TAER",
    "control_mode acro",
    "control_source aux",
    "mode_range ARM 1 3 1800 2100",
  ].join("\n"));
  const changed = p.diffConfigurationExports(dumpChanged, dumpBase);
  const keys = changed.changed.map((c) => c.entry).sort();
  for (const key of ["set rate_max_roll", "set pid_roll_p", "mode_range ARM 1", "power_config", "dshot", "receiver_uart", "receiver_map", "control_mode", "control_source"]) {
    assert.ok(keys.includes(key), key);
  }
  const rate = changed.changed.find((c) => c.entry === "set rate_max_roll");
  assert.equal(rate.currentValue, "900");
  assert.equal(rate.backupValue, "800");
  assert.equal(changed.unchangedCount, 0);
  const identical = p.diffConfigurationExports(dumpBase, dumpBase);
  assert.equal(identical.changed.length, 0);
  assert.equal(identical.unchangedCount, p.exportCommandLines(dumpBase).length);
  console.log("PASS changed values across set, mode_range, power_config, dshot, receiver_uart/map, control_mode/source; identical dumps have accurate unchangedCount");

  const foreign = p.diffConfigurationExports(dumpBase, dumpBase.replace("# board: kakute_f7_hdv", "# board: matek_f722_px"));
  assert.equal(foreign.boardMismatch, true);
  assert.match(foreign.mismatchNotices.join("\n"), /Board mismatch/);
  assert.equal(foreign.changed.length, 0);
  assert.equal(foreign.unchangedCount, identical.unchangedCount);
  const fw = p.diffConfigurationExports(dumpBase, dumpBase.replace("# firmware: test-fw", "# firmware: other-fw"));
  assert.equal(fw.firmwareMismatch, true);
  for (const result of [foreign, fw, identical]) {
    const report = p.formatSettingsDiffReport(result);
    assert.match(report, /Compared settings match/);
    assert.doesNotMatch(report, /Backup and controller exports match/);
    for (const notice of result.mismatchNotices) assert.ok(report.includes(notice));
  }
  assert.equal(p.settingsDiffSummary(changed), null);
  console.log("PASS board and firmware mismatch flagged while still returning the full read-only comparison");

  const schema13 = fixture("dump", "set rate_max_roll 880", "kakute_f7_hdv", "13");
  const carry = p.diffConfigurationExports(dumpBase, schema13);
  assert.equal(carry.schemaMismatch, true);
  assert.equal(carry.backup.schema, "13");
  assert.equal(carry.controller.schema, "14");
  assert.ok(carry.changed.some((c) => c.entry === "set rate_max_roll" && c.backupValue === "880" && c.currentValue === "800"));
  assert.match(carry.mismatchNotices.join("\n"), /Schema mismatch/);
  console.log("PASS schema 13 backup vs schema 14 controller is compared and flagged");

  assert.throws(() => p.diffConfigurationExports(dumpBase, "x".repeat(p.CONFIG_EXPORT_MAX_BYTES + 1)), /bytes/);
  const over = "é".repeat(Math.ceil((p.CONFIG_EXPORT_MAX_BYTES + 2) / 2));
  assert.ok(new TextEncoder().encode(over).length > p.CONFIG_EXPORT_MAX_BYTES);
  assert.throws(() => p.parseChangedSettings(over), /bytes/);
  assert.throws(() => p.diffConfigurationExports(dumpBase, dumpBase.replace("# config_end: 1\n", "")), /Incomplete|kind|export/i);
  assert.throws(() => p.parseChangedSettings("not an export"), /kind|Incomplete|export|Backup/i);
  console.log("PASS invalid and oversized files rejected cleanly");

  const unknown = p.normalizeExportEntry("future_cmd 1 2");
  assert.equal(unknown.entry, "future_cmd 1 2");
  assert.equal(unknown.group, "Other");
  const notchDump = fixture("dump", "set gyro_notch1_cutoff_hz 150\nset gyro_notch1_hz 200");
  const notchLines = p.exportCommandLines(notchDump);
  assert.deepEqual(notchLines, ["set gyro_notch1_cutoff_hz 150", "set gyro_notch1_hz 200"]);
  assert.ok(!notchLines.includes("set gyro_notch1_hz 0"), "comparison does not inject restore-only notch-off lines");
  console.log("PASS unknown lines stay deterministic and restore-only notch insertions are not compared");

  const src = fs.readFileSync(path.join(__dirname, "../src/settings-diff.ts"), "utf8");
  assert.doesNotMatch(src, /sendCommand|sendRaw|sendBackupCommand/);
  assert.doesNotMatch(src, /\bsave\b/);
  const report = p.formatSettingsDiffReport(changed);
  assert.match(report, /backup file vs connected controller/);
  assert.match(report, /Changed:/);
  assert.match(report, /controller 900 · backup 800/);
  const diffReport = p.formatSettingsDiffReport(p.diffConfigurationExports(dumpBase, fixture("diff", "set rate_max_roll 800")));
  assert.match(diffReport, /not deletions/);
  assert.match(diffReport, /Calibration lines in exports are diagnostic metadata/);
  console.log("PASS formatSettingsDiffReport covers both modes, identity, and the diff-backup note; protocol module sends no commands");

  console.log("PASS settings-diff protocol tests");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
