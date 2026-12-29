/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
const assert = require("node:assert/strict");
const p = require("../dist");

const fixture = (kind, extra = "", board = "kakute_f7_hdv", schema = "14",
  scope = schema === "13" ? p.STORAGE_SCOPE_V13 : p.STORAGE_SCOPE_V14) =>
  [
    "# bobflight_config: 1",
    `# schema: ${schema}`,
    `# board: ${board}`,
    "# firmware: test-fw",
    `# kind: ${kind}`,
    "# mode_count: 4",
    `# scope: ${scope}`,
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

// Synthetic native files only. Stop at the plan, before any transport or restore.
for (const kind of ["diff", "dump"]) {
  const parse = (lines, schema, scope) =>
    p.parseBackupFile(fixture(kind, lines.join("\n"), "mock-board", schema, scope)).commands;
  const globalLine = "set gyro_lpf_hz 200";
  const rate = "set rate_max_roll 640";
  const pid = "set pid_roll_p 0.0033";
  const pitch = "set rate_max_pitch 620";
  const selectRate = "set rate_profile 2";
  const selectPid = "set pid_profile 3";

  for (const [schema, scope] of [["13", p.STORAGE_SCOPE_V13], ["14", p.STORAGE_SCOPE_V14_N12]]) {
    for (const selector of [selectRate, selectPid]) {
      assert.throws(() => parse([selector], schema, scope), /profile selector/);
    }
    const lines = [globalLine, rate, pid, pitch];
    const parsed = parse(lines, schema, scope);
    assert.deepEqual(parsed, lines);
    assert.deepEqual(p.planRestoreCommands(parsed, scope), { commands: lines, refusal: null });
    assert.deepEqual(p.planRestoreCommands(parsed, p.STORAGE_SCOPE_V14), {
      commands: [globalLine, "set rate_profile 1", rate, "set pid_profile 1", pid, pitch],
      refusal: null,
    });
  }

  for (const [lines, expected] of [
    [[selectRate, rate, selectPid, pid], [selectRate, rate, selectPid, pid]],
    [[selectRate, rate, pid], [selectRate, rate, "set pid_profile 1", pid]],
    [[selectPid, pid, rate], [selectPid, pid, "set rate_profile 1", rate]],
    [[selectRate, rate], [selectRate, rate]],
  ]) {
    const parsed = parse(lines, "14", p.STORAGE_SCOPE_V14);
    assert.deepEqual(parsed, lines);
    assert.deepEqual(p.planRestoreCommands(parsed, p.STORAGE_SCOPE_V14), { commands: expected, refusal: null });
    for (const scope of [p.STORAGE_SCOPE_V13, p.STORAGE_SCOPE_V14_N12]) {
      assert.equal(p.planRestoreCommands(parsed, scope).refusal, p.RESTORE_NEEDS_PROFILES_TEXT);
    }
  }
  console.log(`PASS ${kind} native backup profile parsing and restore planning`);
}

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
    assert.ok(dump.commands.includes("set gyro_notch1_hz 0"), "restore turns notch1 off before its cutoff");
    assert.ok(dump.commands.indexOf("set gyro_notch1_hz 0") < dump.commands.findIndex((c) => c.startsWith("set gyro_notch1_cutoff_hz ")));
    const offThenCut = dump.commands.filter((c, i, all) => c === "set gyro_notch1_hz 0" && all[i + 1]?.startsWith("set gyro_notch1_cutoff_hz "));
    assert.equal(offThenCut.length, 1, "do not duplicate an immediately preceding notch-off");
    assert.equal(diff.schema, "14");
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
    await client.sendRaw("set gyro_notch1_cutoff_hz 150");
    await client.sendRaw("set gyro_notch1_hz 200");
    const notchRestore = await p.runRestoreSequence({
      send: async (cmd) => client.sendRaw(cmd),
      commands: dump.commands,
      guards: guards({ backupBoard: dump.board, connectedBoard: "mock-board", commandCount: dump.commands.length }),
    });
    assert.equal(notchRestore.status, "ok", notchRestore.reason);
    console.log("PASS mock round-trip for diff and dump; save never sent; storage dirty; notch-on board accepts dump");
  });

  const good = fixture("diff", "set rate_max_roll 900");
  assert.throws(() => p.parseBackupFile("x".repeat(p.CONFIG_EXPORT_MAX_BYTES + 1)), /bytes/);
  const over = "é".repeat(Math.ceil((p.CONFIG_EXPORT_MAX_BYTES + 2) / 2));
  assert.ok(new TextEncoder().encode(over).length > p.CONFIG_EXPORT_MAX_BYTES);
  assert.throws(() => p.parseBackupFile(over), /bytes/);
  assert.throws(() => p.parseBackupFile(good.replace("# config_end: 1\n", "")), /Incomplete|kind|export/i);
  assert.throws(() => p.parseBackupFile(good.replace("# schema: 14", "# schema: 12")), /schema|Unsupported|Fresh/i);
  const carry = p.parseBackupFile(fixture("dump", "set rate_max_roll 880", "mock-board", "13"));
  assert.equal(carry.schema, "13");
  assert.ok(carry.commands.includes("set rate_max_roll 880"));
  await withMock(async (client) => {
    await client.setSetting("rate_max_roll", "800");
    const restored = await p.runRestoreSequence({
      send: async (cmd) => client.sendRaw(cmd),
      commands: carry.commands,
      guards: guards({ backupBoard: carry.board, connectedBoard: "mock-board", commandCount: carry.commands.length }),
    });
    assert.equal(restored.status, "ok", restored.reason);
    assert.equal((await client.getSetting("rate_max_roll")).value, "880");
  });
  console.log("PASS schema 13 carry-over backup imports and restores onto schema 14 mock storage");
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

  {
    const allowed = ["set rate_max_roll 900", "power_config 11 0 0 6 3.5 3.3 1300", "dshot 300", "set gyro_notch1_hz 0", "mode_range ARM 1 3 1800 2100"];
    for (const cmd of allowed) p.assertSafeBackupCommand(cmd);
    const rejected = [" save", "save ", " bl", " reboot", "save", "reboot", "bl", "motor_test 1", "motor_pulse 1 10", "motor_seq", "bench_switch", "defaults", "set rate_max_roll 900;save", "set rate_max_roll 900\n", "\tset rate_max_roll 900"];
    for (const cmd of rejected) {
      assert.throws(() => p.assertSafeBackupCommand(cmd), /refused backup command/, JSON.stringify(cmd));
      assert.equal(p.isUnsafeBackupCommand(cmd), true, JSON.stringify(cmd));
    }
    console.log("PASS assertSafeBackupCommand allowlist rejects whitespace, control chars, and unsafe CLI lines");
  }

  {
    const r = await p.runRestoreSequence({
      send: async () => {
        throw new Error("CLI command timed out with empty response");
      },
      commands: ["set rate_max_roll 900"],
      guards: guards({ commandCount: 1 }),
    });
    assert.equal(r.status, "error");
    assert.match(r.reason, /No reply was received from the controller/);
    assert.match(r.reason, /may or may not have been applied to RAM/);
    assert.doesNotMatch(r.reason, /Controller reply:/);
    console.log("PASS timeout wording does not label a missing reply as a controller reply");
  }

  {
    const r = await p.runRestoreSequence({
      send: async () => {
        throw new Error("disconnected");
      },
      commands: ["set rate_max_roll 900"],
      guards: guards({ commandCount: 1 }),
    });
    assert.equal(r.status, "error");
    assert.match(r.reason, /Transport\/connection error/);
    assert.match(r.reason, /may or may not have been applied to RAM/);
    assert.doesNotMatch(r.reason, /Controller reply:/);
    console.log("PASS disconnect wording reports a transport/connection error, not a controller reply");
  }

  await withMock(async (client) => {
    async function setNotch(center, cutoff) {
      const off = await client.sendRaw("set gyro_notch1_hz 0");
      assert.doesNotMatch(off, /set failed/, off);
      const cut = await client.sendRaw("set gyro_notch1_cutoff_hz " + cutoff);
      assert.doesNotMatch(cut, /set failed/, cut);
      if (Number(center) !== 0) {
        const hz = await client.sendRaw("set gyro_notch1_hz " + center);
        assert.doesNotMatch(hz, /set failed/, hz);
      }
    }
    async function readNotch() {
      const hz = await client.sendRaw("get gyro_notch1_hz");
      const cut = await client.sendRaw("get gyro_notch1_cutoff_hz");
      return { hz: hz.trim(), cut: cut.trim() };
    }
    async function exportBoth() {
      return { diff: p.parseBackupFile(await client.sendCommand("diff all")), dump: p.parseBackupFile(await client.sendCommand("dump all")) };
    }
    async function restoreOnto(backup, boardCenter, boardCutoff) {
      await setNotch(boardCenter, boardCutoff);
      const result = await p.runRestoreSequence({
        send: async (cmd) => client.sendRaw(cmd),
        commands: backup.commands,
        guards: guards({ backupBoard: backup.board, connectedBoard: "mock-board", commandCount: backup.commands.length }),
      });
      assert.equal(result.status, "ok", result.reason);
    }

    await setNotch(0, 0);
    const offDump = p.parseBackupFile(await client.sendCommand("dump all"));
    const offDiff = p.parseBackupFile(fixture("diff", "set gyro_notch1_cutoff_hz 0\nset gyro_notch1_hz 0", "mock-board"));
    const off = { diff: offDiff, dump: offDump };
    await setNotch(300, 220);
    const high = await exportBoth();
    await setNotch(150, 100);
    const low = await exportBoth();

    for (const kind of ["diff", "dump"]) {
      await restoreOnto(off[kind], 200, 150);
      assert.match((await readNotch()).hz, /gyro_notch1_hz=0/);
      assert.match((await readNotch()).cut, /gyro_notch1_cutoff_hz=0/);

      await restoreOnto(high[kind], 200, 150);
      assert.match((await readNotch()).hz, /gyro_notch1_hz=300/);
      assert.match((await readNotch()).cut, /gyro_notch1_cutoff_hz=220/);

      await restoreOnto(low[kind], 300, 220);
      assert.match((await readNotch()).hz, /gyro_notch1_hz=150/);
      assert.match((await readNotch()).cut, /gyro_notch1_cutoff_hz=100/);
    }
    console.log("PASS mock notch restore: off, 300/220 and 150/100 for both diff and dump onto an active pair");
  });

  {
    const fs = require("node:fs");
    const path = require("node:path");
    const { spawnSync } = require("node:child_process");
    const binary = process.env.BOBFLIGHT_HOST_BIN
      ? path.resolve(process.env.BOBFLIGHT_HOST_BIN)
      : path.join(__dirname, "../../../bobflight-firmware/build-contract/bobflight_host");
    if (!fs.existsSync(binary)) {
      console.log(`skip real host firmware notch restore (no ${binary})`);
    } else {
      const host = (cmds) => {
        const r = spawnSync(binary, [], { input: cmds.join("\n") + "\n", encoding: "utf8", maxBuffer: 1 << 20 });
        assert.equal(r.status, 0, r.stderr);
        return r.stdout;
      };
      const board = /# board: (\S+)/.exec(host(["dump all"]))[1];
      const cases = [
        { name: "off onto 200/150", exportCmds: ["defaults filters"], board: ["set gyro_notch1_cutoff_hz 150", "set gyro_notch1_hz 200"], expectHz: "0", expectCut: "0", craftOffDiff: true },
        { name: "300/220 onto 200/150", exportCmds: ["set gyro_notch1_cutoff_hz 220", "set gyro_notch1_hz 300"], board: ["set gyro_notch1_cutoff_hz 150", "set gyro_notch1_hz 200"], expectHz: "300", expectCut: "220" },
        { name: "150/100 onto 300/220", exportCmds: ["set gyro_notch1_cutoff_hz 100", "set gyro_notch1_hz 150"], board: ["set gyro_notch1_cutoff_hz 220", "set gyro_notch1_hz 300"], expectHz: "150", expectCut: "100" },
      ];
      for (const kind of ["diff", "dump"]) {
        for (const c of cases) {
          let backup;
          if (kind === "diff" && c.craftOffDiff) {
            backup = p.parseBackupFile(fixture("diff", "set gyro_notch1_cutoff_hz 0\nset gyro_notch1_hz 0", board));
          } else {
            const exported = host(["defaults filters", ...c.exportCmds, `${kind} all`]);
            const start = exported.indexOf("# bobflight_config: 1");
            const end = exported.indexOf("# config_end: 1");
            assert.ok(start >= 0 && end > start, exported);
            backup = p.parseBackupFile(exported.slice(start, end + "# config_end: 1".length).replace(/\r\n/g, "\n") + "\n");
          }
          assert.equal(backup.board, board);
          const lines = [...c.board, ...backup.commands, "get gyro_notch1_hz", "get gyro_notch1_cutoff_hz"];
          const out = host(lines);
          assert.doesNotMatch(out, /set failed: gyro_notch1_cutoff_hz/, `${kind} ${c.name}: ${out}`);
          assert.match(out, new RegExp(`gyro_notch1_hz=${c.expectHz}`), `${kind} ${c.name}: ${out}`);
          assert.match(out, new RegExp(`gyro_notch1_cutoff_hz=${c.expectCut}`), `${kind} ${c.name}: ${out}`);
        }
      }
      console.log("PASS real host firmware notch restore for diff and dump");
    }
  }

  console.log("PASS backup-restore protocol tests");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
