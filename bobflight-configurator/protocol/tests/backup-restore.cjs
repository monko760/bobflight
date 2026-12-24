/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
const assert = require("node:assert/strict");
const p = require("../dist");

const fixture = (kind, extra = "", board = "kakute_f7_hdv") =>
  [
    "# bobflight_config: 1",
    "# schema: 13",
    `# board: ${board}`,
    "# firmware: test-fw",
    `# kind: ${kind}`,
    "# mode_count: 4",
    `# scope: ${p.STORAGE_SCOPE_V13}`,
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

const guards = (over = {}) => ({
  connected: true,
  postFlashGate: false,
  armed: false,
  benchActive: false,
  calibrationActive: false,
  backend: "flash",
  lastError: "none",
  backupBoard: "kakute_f7_hdv",
  connectedBoard: "kakute_f7_hdv",
  commandCount: 2,
  ...over,
});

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
  await withMock(async (client) => {
    await client.setSetting("rate_max_roll", "900");
    const diffRaw = await client.sendCommand("diff all");
    const dumpRaw = await client.sendCommand("dump all");
    const diff = p.parseBackupFile(diffRaw);
    const dump = p.parseBackupFile(dumpRaw);
    assert.equal(diff.kind, "diff");
    assert.equal(dump.kind, "dump");
    assert.equal(diff.board, "mock-board");
    assert.ok(diff.commands.includes("set rate_max_roll 900"));
    assert.ok(dump.commands.length > 0);
    assert.equal(diff.schema, "13");
    assert.equal(diff.accelCalibrated, "no");

    await client.setSetting("rate_max_roll", "800");
    const sent = [];
    const restored = await p.runRestoreSequence({
      send: async (cmd) => {
        sent.push(cmd);
        return client.sendRaw(cmd);
      },
      commands: diff.commands,
      guards: guards({ backupBoard: diff.board, connectedBoard: "mock-board", commandCount: diff.commands.length }),
    });
    assert.equal(restored.status, "ok", restored.reason);
    assert.equal((await client.getSetting("rate_max_roll")).value, "900");
    assert.ok(!sent.includes("save"), "diff restore never sends save");

    await client.sendRaw("defaults pid").catch(() => {});
    const dumpSent = [];
    const dumpRestore = await p.runRestoreSequence({
      send: async (cmd) => {
        dumpSent.push(cmd);
        return client.sendRaw(cmd);
      },
      commands: dump.commands,
      guards: guards({ backupBoard: dump.board, connectedBoard: "mock-board", commandCount: dump.commands.length }),
    });
    assert.equal(dumpRestore.status, "ok", dumpRestore.reason);
    assert.ok(!dumpSent.includes("save"), "dump restore never sends save");
    const storage = p.parseStorage(await client.sendCommand("storage"));
    assert.equal(storage.dirty, true);
    console.log("PASS mock round-trip for diff and dump; save never sent; storage dirty");
  });

  const good = fixture("diff", "set rate_max_roll 900");
  assert.throws(() => p.parseBackupFile("x".repeat(p.CONFIG_EXPORT_MAX_BYTES + 1)), /bytes/);
  const over = "é".repeat(Math.ceil((p.CONFIG_EXPORT_MAX_BYTES + 2) / 2));
  assert.ok(new TextEncoder().encode(over).length > p.CONFIG_EXPORT_MAX_BYTES);
  assert.throws(() => p.parseBackupFile(over), /bytes/);
  assert.throws(() => p.parseBackupFile(good.replace("# config_end: 1\n", "")), /Incomplete|kind|export/i);
  assert.throws(() => p.parseBackupFile(good.replace("# schema: 13", "# schema: 12")), /schema|Unsupported|Fresh/i);
  assert.throws(() => p.parseBackupFile(good.replace("# kind: diff\n", "")), /kind/);
  assert.throws(() => p.parseBackupFile(good.replace("# kind: diff", "# kind: DIFF")), /kind/);
  assert.throws(() => p.parseBackupFile(good.replace("# kind: diff", "# kind: both")), /kind/);
  for (const bad of ["save", "reboot", "arm", "motor_test 1", "bench_switch", "bl"]) {
    assert.throws(() => p.parseBackupFile(fixture("dump", bad)), /Unsupported|export|command/i, bad);
  }
  const parsed = p.parseBackupFile(good);
  assert.equal(parsed.commands.length, 1);
  const empty = p.parseBackupFile(fixture("diff"));
  assert.equal(empty.commands.length, 0);
  assert.equal(p.matchBackupBoard("kakute_f7_hdv", "matek_f722_px").ok, false);
  assert.match(p.matchBackupBoard("kakute_f7_hdv", "matek_f722_px").reason, /kakute_f7_hdv.*matek_f722_px/);
  assert.equal(p.matchBackupBoard("kakute_f7_hdv", "unknown").ok, false);
  assert.match(p.matchBackupBoard("kakute_f7_hdv", "").reason, /could not be verified/);
  console.log("PASS rejects oversized, truncated, bad-schema, unsafe, foreign/unverifiable boards, and reports empty diff");

  for (const reply of ["err nope", "error: bad line", "invalid value", "usage: set <key> <value>", "ERR timeout", "Error: refused later"]) {
    assert.equal(p.restoreReplyFailed(reply), true, reply);
  }
  assert.equal(p.restoreReplyFailed("ok rate_max_roll=900\r\n"), false);
  {
    const sent = [];
    const r = await p.runRestoreSequence({
      send: async (cmd) => {
        sent.push(cmd);
        if (cmd === "set rate_max_pitch 910") return "usage: set <key> <value>\r\n";
        return `ok ${cmd.slice(4)}\r\n`;
      },
      commands: ["set rate_max_roll 900", "set rate_max_pitch 910", "set rate_max_yaw 920"],
      guards: guards({ commandCount: 3 }),
    });
    assert.equal(r.status, "error");
    assert.equal(r.index, 2);
    assert.match(r.reply, /usage:/);
    assert.deepEqual(sent, ["set rate_max_roll 900", "set rate_max_pitch 910"]);
  }
  console.log("PASS err/error/invalid/usage first-line replies count as restore failures");

  const refuseCases = [
    [{ connected: false }, /not connected/],
    [{ postFlashGate: true }, /flashing/],
    [{ armed: true }, /disarm/],
    [{ benchActive: true }, /motor/],
    [{ calibrationActive: true }, /calibration/],
    [{ backend: "unsupported" }, /unsupported/],
    [{ lastError: "fresh_install_required" }, /fresh_install_required/],
    [{ lastError: "invalid_record" }, /invalid_record/],
    [{ lastError: "newer_settings" }, /newer_settings/],
    [{ connectedBoard: "unknown" }, /could not be verified/],
    [{ backupBoard: "matek_f722_px" }, /does not match/],
    [{ commandCount: 0 }, /0 commands/],
  ];
  for (const [over, re] of refuseCases) {
    const sent = [];
    const r = await p.runRestoreSequence({
      send: async (cmd) => {
        sent.push(cmd);
        return "ok";
      },
      commands: over.commandCount === 0 ? [] : ["set rate_max_roll 900", "set rate_max_pitch 900"],
      guards: guards(over),
    });
    assert.equal(r.status, "refused", JSON.stringify(over));
    assert.match(r.reason, re);
    assert.equal(sent.length, 0, "refused before any command");
    assert.equal(r.appliedCount, 0);
  }
  console.log("PASS fail-closed refusal guards send nothing");

  {
    const sent = [];
    const r = await p.runRestoreSequence({
      send: async (cmd) => {
        sent.push(cmd);
        if (cmd === "set rate_max_pitch 910") return "set failed: armed\r\n";
        return `ok ${cmd.slice(4)}\r\n`;
      },
      commands: ["set rate_max_roll 900", "set rate_max_pitch 910", "set rate_max_yaw 920"],
      guards: guards({ commandCount: 3 }),
    });
    assert.equal(r.status, "error");
    assert.equal(r.index, 2);
    assert.equal(r.total, 3);
    assert.equal(r.command, "set rate_max_pitch 910");
    assert.match(r.reply, /set failed: armed/);
    assert.equal(r.appliedCount, 1);
    assert.deepEqual(sent, ["set rate_max_roll 900", "set rate_max_pitch 910"]);
    assert.ok(!sent.includes("save"));
    console.log("PASS stop-on-first-error reports index, total, command, reply, appliedCount");
  }

  {
    const sent = [];
    let n = 0;
    const r = await p.runRestoreSequence({
      send: async (cmd) => {
        sent.push(cmd);
        n++;
        return `ok ${cmd.slice(4)}\r\n`;
      },
      commands: ["set rate_max_roll 900", "set rate_max_pitch 910", "set rate_max_yaw 920"],
      guards: guards({ commandCount: 3 }),
      shouldCancel: () => n >= 1,
    });
    assert.equal(r.status, "cancelled");
    assert.equal(r.appliedCount, 1);
    assert.equal(r.total, 3);
    assert.deepEqual(sent, ["set rate_max_roll 900"]);
    assert.match(r.reason, /1 of 3/);
    assert.match(r.reason, /RAM/);
    console.log("PASS cancel between commands leaves a partial RAM result");
  }

  console.log("PASS backup-restore protocol tests");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
