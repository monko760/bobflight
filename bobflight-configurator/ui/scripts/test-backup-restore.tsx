/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * Backup / restore UI: preview card, board-match gate, mock export→restore
 * dirty storage, mid-restore error, cancel, and disabled states.
 */
import assert from "node:assert/strict";
import { act } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { StoragePanel } from "../src/components/StoragePanel";
import { PowerBatteryPage } from "../src/pages/PowerBatteryPage";
import { ModesPage } from "../src/pages/ModesPage";
import { MotorsPage } from "../src/pages/MotorsPage";
import { createHostWithTransport } from "../src/protocol/createHost";
import { parseStatus, assertSafeBackupCommand } from "@bobflight/protocol";
import { MockStorageFirmware, StorageSimTransportFactory, type StorageSimOptions } from "../../protocol/src/storage-sim";
import { parseBackupFile } from "../../protocol/src/backup-restore";

const { document, container } = installFakeDom();
const create = document.createElement.bind(document);
document.createElement = (tag: string) => {
  const el = create(tag);
  (el as unknown as { click: () => void }).click = () => {};
  return el;
};
(globalThis as Record<string, unknown>).document = document;
if (typeof URL.createObjectURL !== "function") {
  URL.createObjectURL = () => "blob:backup-restore";
  URL.revokeObjectURL = () => {};
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, ms = 6000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(10); }
  return pred();
}
let passed = 0;
async function test(name: string, fn: () => Promise<void>) { await fn(); passed++; console.log(`PASS ${name}`); }

const isEl = (n: unknown): n is FakeElement => !!n && (n as FakeElement).nodeType === 1;
function visibleText(n: FakeElement): string {
  return n.childNodes.map((c) => (isEl(c) ? visibleText(c) : c.textContent)).join("");
}
const pageText = () => visibleText(container);
const byTestId = (id: string) => container.findAll((e) => e.getAttribute("data-testid") === id)[0] ?? null;
const isDisabled = (e: FakeElement) => e.disabled || e.hasAttribute("disabled");
function button(text: string): FakeElement {
  const b = container.findAll((e) => e.tagName === "BUTTON" && visibleText(e).trim() === text)[0];
  assert.ok(b, `button "${text}"`);
  return b;
}
function reactProps(e: FakeElement): Record<string, (ev: unknown) => void> {
  const k = Object.keys(e).find((x) => x.startsWith("__reactProps$"));
  assert.ok(k, "React props");
  return (e as unknown as Record<string, Record<string, (ev: unknown) => void>>)[k];
}
function click(text: string) {
  const b = button(text);
  assert.ok(!isDisabled(b), `button "${text}" enabled`);
  flushSync(() => reactProps(b).onClick({}));
}

interface Rig {
  fw: MockStorageFirmware;
  host: ReturnType<typeof createHostWithTransport>;
  ctx: Record<string, unknown>;
  render(): void;
  unmount(): void;
  done(): Promise<void>;
}

async function rig(o: StorageSimOptions = {}, ctxOver: Record<string, unknown> = {}): Promise<Rig> {
  const fw = new MockStorageFirmware(o);
  const host = createHostWithTransport(new StorageSimTransportFactory(fw));
  await host.connect({ path: "sim://bobflight-storage", transport: "serial" });
  let root: Root | null = createRoot(container as never);
  const ctx: Record<string, unknown> = {
    host, connectionStatus: "connected", lastError: null, setLastError: () => {}, version: "BobFlight sim",
    status: parseStatus(await host.sendCommand("status")),
    cliLines: [], appendCli: () => {}, clearCli: () => {}, postFlashGate: false, setPostFlashGate: () => {},
    refreshStatus: async () => {}, pollAfterConnect: async () => {}, clearPostFlashGateAfterReconnect: async () => true,
    ...ctxOver,
  };
  (globalThis as Record<string, unknown>).__setupTestHost = ctx;
  return {
    fw, host, ctx,
    render() { flushSync(() => root!.render(<StoragePanel />)); },
    unmount() { if (root) { root.unmount(); root = null; } },
    async done() { if (root) root.unmount(); root = null; await host.disconnect(); await sleep(10); },
  };
}

function selectFile(file: { name: string; text(): Promise<string> } | undefined) {
  const input = byTestId("backup-restore-file");
  assert.ok(input, "file picker");
  const files = file ? [file] : [];
  flushSync(() => reactProps(input).onChange({ target: { files }, currentTarget: { files } }));
}

async function pick(raw: string, name = "backup.txt") {
  selectFile({ name, text: async () => raw });
  await waitFor(() => !!byTestId("backup-restore-preview") || !!byTestId("backup-restore-parse-error"));
  await waitFor(() => !!byTestId("backup-restore-board") || !!byTestId("backup-restore-block") || !!byTestId("backup-restore-parse-error"));
}

const emptyDiff = [
  "# bobflight_config: 1", "# schema: 13", "# board: mock-board", "# firmware: 0.1.0-skeleton",
  "# kind: diff", "# mode_count: 4",
  "# scope: pid_rates,receiver_uart,receiver_map,mode_ranges,control_selection,accel_calibration,power,dshot,min_throttle,airmode,gyro_lpf_hz,dterm_lpf_hz,pid_yaw_d,loop_rate_hz,gyro_notch1_hz,gyro_notch1_cutoff_hz,gyro_notch2_hz,gyro_notch2_cutoff_hz,rpm_filter_harmonics,rpm_filter_min_hz,rpm_filter_q_x100,motor_poles,motor_direction,align_board_roll,align_board_pitch,align_board_yaw,actual_rates",
  "# excludes: gyro_calibration", "# accel_calibrated: no", "# accel_bias: 0 0 0", "# accel_scale: 1 1 1",
  "# accel_storage: not-calibrated", "# calibration_restore: metadata-only-recalibrate-if-flash-lost",
  "# config_end: 1", "",
].join("\n");

/** P2: the same export as firmware without profiles writes it: profile 1's settings and no selector lines. */
function profileOneOnly(raw: string): string {
  const active: Record<string, string> = { pid: "1", rate: "1" };
  return raw.split("\n").filter((line) => {
    const selector = /^set (pid|rate)_profile ([123])/.exec(line);
    if (selector) { active[selector[1]] = selector[2]; return false; }
    if (/^set (?:rate_|throttle_)/.test(line)) return active.rate === "1";
    if (/^set (?:pid_|dterm_lpf_hz |tpa_|iterm_|antigravity_|d_min_)/.test(line)) return active.pid === "1";
    return true;
  }).join("\n");
}

async function main() {
  await test("restore history does not contradict a later verified Save", async () => {
    const r = await rig();
    try {
      r.render();
      assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
      await pick(emptyDiff.replace("# config_end: 1", "set rate_max_roll 900\n# config_end: 1"));
      click("Apply backup to RAM");
      assert.ok(await waitFor(() => !!byTestId("backup-restore-result") && !isDisabled(button("Save to controller"))));
      const history = visibleText(byTestId("backup-restore-result")!);
      assert.match(history, /Applied .* RAM only/);
      assert.equal(r.fw.count("save"), 0);
      const mark = r.fw.log.length;
      click("Save to controller");
      assert.ok(await waitFor(() => /Saved to controller flash and verified/.test(pageText())), pageText());
      assert.deepEqual(r.fw.log.slice(mark), ["storage", "save", "storage"]);
      assert.match(visibleText(byTestId("storage-status")!), /saved · no unsaved changes/);
      assert.equal(visibleText(byTestId("backup-restore-result")!), history);
      assert.doesNotMatch(visibleText(byTestId("backup-restore")!), /Nothing was saved to flash|click Save to controller/i);
      assert.match(history, /Restore does not save to flash/);
    } finally {
      await r.done();
    }
  });

  await test("unsupported backup schema never advises a fresh install or triggers a controller read", async () => {
    const r = await rig();
    try {
      r.render();
      assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
      const mark = r.fw.log.length;
      const valid = emptyDiff.replace("# config_end: 1", "set rate_center_roll 200\n# config_end: 1");
      assert.equal(parseBackupFile(valid).schema, "13");
      for (const schema of ["12", "15"]) {
        await pick(valid.replace("# schema: 13", "# schema: " + schema), "unsupported.txt");
        const message = visibleText(byTestId("backup-restore-parse-error")!);
        assert.doesNotMatch(message, /fresh install/i);
        assert.match(message, /Unsupported export schema.*13 or 14/);
        assert.equal(byTestId("backup-restore-preview"), null);
        assert.ok(isDisabled(button("Apply backup to RAM")));
      }
      assert.deepEqual(r.fw.log.slice(mark), []);
    } finally {
      await r.done();
    }
  });

  for (const scenario of ["bad replacement", "bad earlier file", "failed earlier read", "same name", "clear", "disconnect"]) {
    await test(`file selection: ${scenario} while an earlier read is pending`, async () => {
      const r = await rig();
      try {
        r.render();
        assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
        const valid = (value: number) => emptyDiff.replace("# config_end: 1", `set rate_max_roll ${value}\n# config_end: 1`);
        const malformed = '{"kind":"diff","commands":[';
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        let started = false;
        selectFile({ name: "first.txt", text: async () => {
          started = true;
          await held;
          if (scenario === "failed earlier read") throw new Error("synthetic read failure");
          return scenario === "bad earlier file" ? malformed : valid(900);
        } });
        assert.ok(started);
        assert.ok(isDisabled(button("Apply backup to RAM")));

        const name = scenario === "same name" ? "first.txt" : "latest.txt";
        if (scenario === "clear") selectFile(undefined);
        else if (scenario === "disconnect") {
          r.ctx.connectionStatus = "disconnected";
          r.render();
        } else if (scenario === "bad replacement") {
          await pick(malformed, name);
          assert.ok(byTestId("backup-restore-parse-error"));
        } else {
          await pick(valid(910), name);
          assert.ok(!isDisabled(button("Apply backup to RAM")));
        }

        // Flush the delayed file read and React updates without a timing guess.
        const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
        const previous = env.IS_REACT_ACT_ENVIRONMENT;
        try {
          env.IS_REACT_ACT_ENVIRONMENT = true;
          await act(async () => { release(); await held; });
        } finally {
          if (previous === undefined) delete env.IS_REACT_ACT_ENVIRONMENT;
          else env.IS_REACT_ACT_ENVIRONMENT = previous;
        }

        const error = byTestId("backup-restore-parse-error");
        if (scenario === "bad replacement") {
          assert.ok(error);
          assert.match(visibleText(error), /missing a # kind: diff or # kind: dump header/);
        } else assert.ok(!error, "unexpected error from superseded file");
        if (scenario === "bad replacement" || scenario === "clear") {
          assert.ok(!byTestId("backup-restore-preview"), "superseded preview returned");
          assert.ok(!byTestId("backup-restore-board"));
          assert.ok(isDisabled(button("Apply backup to RAM")));
        } else if (scenario === "disconnect") {
          // The file is still selected. Offline preview is allowed, Apply is not.
          assert.equal(visibleText(byTestId("backup-restore-filename")!), "File: first.txt");
          assert.match(visibleText(byTestId("backup-restore-commands")!), /set rate_max_roll 900/);
          assert.ok(isDisabled(button("Apply backup to RAM")));
          assert.ok(!byTestId("backup-restore-match-limit"));
          r.ctx.connectionStatus = "connected";
          r.render();
          assert.ok(await waitFor(() => !!byTestId("backup-restore-match-limit") && !isDisabled(button("Apply backup to RAM"))));
        } else {
          assert.equal(visibleText(byTestId("backup-restore-filename")!), "File: " + name);
          const commands = visibleText(byTestId("backup-restore-commands")!);
          assert.match(commands, /set rate_max_roll 910/);
          assert.doesNotMatch(commands, /set rate_max_roll 900/);
          assert.ok(!isDisabled(button("Apply backup to RAM")));
        }
        assert.deepEqual(r.fw.log.filter(line => !["status", "storage", "version"].includes(line)), []);
      } finally {
        await r.done();
      }
    });
  }

  for (const phase of ["preview", "apply"]) {
    for (const result of ["failed", "missing", "unknown", "other-board"]) {
      await test(`fresh identity: ${phase} refuses ${result} despite a cached match`, async () => {
        const r = await rig();
        const original = r.host.getStatus.bind(r.host);
        let reads = 0, attempts = 0;
        r.host.sendBackupCommand = async () => { attempts++; throw new Error("unexpected dispatch"); };
        r.host.getStatus = async () => {
          reads++;
          if (phase === "apply" && reads === 1) return original();
          if (result === "failed") throw new Error("synthetic status failure");
          return { ...await original(), board: result === "missing" ? undefined : result };
        };
        r.render();
        assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
        const raw = emptyDiff.replace("# config_end: 1", "set rate_max_roll 900\n# config_end: 1");
        await pick(raw);
        if (phase === "apply") {
          assert.match(pageText(), /Board match:/);
          assert.equal(visibleText(byTestId("backup-restore-match-limit")!).trim(), "A board ID match does not verify the physical revision, firmware compatibility or migration from another configurator.");
          click("Apply backup to RAM");
          assert.ok(await waitFor(() => !!byTestId("backup-identity-error")));
        }
        assert.equal(reads, phase === "preview" ? 1 : 2);
        assert.doesNotMatch(pageText(), /Board match:/);
        assert.match(pageText(), /could not be verified|does not match|identity conflict/);
        assert.ok(isDisabled(button("Apply backup to RAM")));
        assert.equal(byTestId("backup-restore-match-limit"), null);
        assert.equal(attempts, 0);
        assert.deepEqual(r.fw.log.filter(line => !["status", "storage", "version"].includes(line)), []);
        await r.done();
      });
    }
  }

  await test("fresh identity: a late match cannot replace a newer refusal", async () => {
    const r = await rig();
    const original = r.host.getStatus.bind(r.host);
    const reply = await original();
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    let reads = 0;
    r.host.getStatus = async () => {
      if (++reads === 1) { await hold; return reply; }
      if (reads === 2) throw new Error("synthetic failure");
      return original();
    };
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
    const raw = emptyDiff.replace("# config_end: 1", "set rate_max_roll 900\n# config_end: 1");
    const pending = pick(raw);
    assert.ok(await waitFor(() => reads === 1 && !!byTestId("backup-restore-checking")));
    assert.equal(byTestId("backup-restore-match-limit"), null);
    assert.ok(isDisabled(button("Apply backup to RAM")));
    r.ctx.connectionStatus = "disconnected";
    r.render();
    await pending;
    r.ctx.connectionStatus = "connected";
    r.render();
    assert.ok(await waitFor(() => reads === 2 && /could not be verified/.test(pageText())));
    release();
    await sleep(50);
    assert.doesNotMatch(pageText(), /Board match:/);
    assert.ok(isDisabled(button("Apply backup to RAM")));
    assert.equal(byTestId("backup-restore-match-limit"), null);
    await pick(raw, "fresh.txt");
    assert.equal(visibleText(byTestId("backup-restore-match-limit")!).trim(), "A board ID match does not verify the physical revision, firmware compatibility or migration from another configurator.");
    assert.equal(reads, 3);
    assert.match(pageText(), /Board match:/);
    assert.ok(!isDisabled(button("Apply backup to RAM")));
    assert.deepEqual(r.fw.log.filter(line => !["status", "storage", "version"].includes(line)), []);
    await r.done();
  });

  await test("preview card shows filename, kind, identity, commands, and honest notes; empty diff disables Apply", async () => {
    const r = await rig();
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
    const dump = await r.host.sendCommand("dump all");
    const parsed = parseBackupFile(dump);
    await pick(dump, "kakute-dump.txt");
    assert.equal(byTestId("backup-restore-filename") && visibleText(byTestId("backup-restore-filename")!), "File: kakute-dump.txt");
    assert.match(pageText(), /Kind: dump/);
    assert.match(pageText(), /Board: mock-board/);
    assert.match(pageText(), /Firmware: 0.1.0-skeleton/);
    assert.match(pageText(), /Schema: 14/);
    assert.equal(visibleText(byTestId("backup-restore-match-limit")!).trim(), "A board ID match does not verify the physical revision, firmware compatibility or migration from another configurator.");
    assert.match(pageText(), new RegExp(`${parsed.commands.length} commands will be sent`));
    for (const line of parsed.commands) assert.ok(visibleText(byTestId("backup-restore-commands")!).includes(line), line);
    assert.match(pageText(), /calibration is not replayed/);
    assert.match(pageText(), /diff backup overwrites settings that differed from defaults when exported/);
    assert.match(pageText(), /power_config and dshot shown in the preview/);
    assert.match(pageText(), /RAM only/);
    assert.match(pageText(), /Save to controller/);
    await pick(emptyDiff, "empty-diff.txt");
    assert.match(pageText(), /0 commands/);
    assert.doesNotMatch(visibleText(byTestId("backup-restore-preview")!), /then click Save/);
    assert.ok(isDisabled(button("Apply backup to RAM")));
    await r.done();
  });

  await test("board mismatch names both boards and disables Apply", async () => {
    const r = await rig();
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
    const dump = (await r.host.sendCommand("dump all")).replace("# board: mock-board", "# board: kakute_f7_hdv");
    await pick(dump, "foreign.txt");
    assert.equal(byTestId("backup-restore-match-limit"), null);
    assert.match(pageText(), /kakute_f7_hdv/);
    assert.match(pageText(), /mock-board/);
    assert.ok(isDisabled(button("Apply backup to RAM")));
    const preview = visibleText(byTestId("backup-restore-preview")!);
    assert.doesNotMatch(preview, /will be sent|then click Save/);
    assert.match(preview, /Preview only/);
    assert.match(pageText(), /does not match connected board/);
    assert.ok(visibleText(byTestId("backup-restore-commands")!).includes(parseBackupFile(dump).commands[0]));
    assert.deepEqual(r.fw.log.filter(line => !["status", "storage", "version", "dump all"].includes(line)), []);
    await r.done();
  });

  await test("held storage export only requests a runtime download, even with calibration metadata", async () => {
    const r = await rig({ newerSettings: true });
    try {
      r.render();
      assert.ok(await waitFor(() => !!byTestId("storage-hold")));
      const mark = r.fw.log.length;
      // The fake anchor click is a no-op. There is no file completion signal.
      const legacy = emptyDiff.replace("# accel_calibrated: no", "# accel_calibrated: yes")
        .replace("# accel_storage: not-calibrated", "# accel_storage: flash-verified");
      assert.equal(parseBackupFile(legacy).schema, "13");
      r.fw.replyOnce.set("diff all", [legacy.replaceAll("\n", "\r\n")]);
      click("Export changes");
      assert.ok(await waitFor(() => !!byTestId("storage-message")), pageText());
      assert.deepEqual(r.fw.log.slice(mark), ["diff all", "storage"]);
      assert.ok(byTestId("storage-hold"));
      assert.ok(isDisabled(button("Save to controller")));
      assert.ok(isDisabled(button("Apply backup to RAM")));
      const message = visibleText(byTestId("storage-message")!);
      assert.match(message, /Download requested.*runtime changes/i);
      assert.match(message, /held records are not included/i);
      assert.match(message, /calibration metadata cannot be replayed/i);
      assert.match(message, /restore compatibility is unverified/i);
    } finally {
      await r.done();
    }
  });

  await test("mock export diff and dump restore marks unsaved changes and never auto-saves", async () => {
    const r = await rig();
    r.render();
    assert.ok(await waitFor(() => /no unsaved changes/.test(pageText())));
    await r.host.sendBackupCommand!("set rate_max_roll 910");
    r.fw.markDirty();
    const diff = await r.host.sendCommand("diff all");
    const dump = await r.host.sendCommand("dump all");
    click("Export changes");
    assert.ok(await waitFor(() => /Download requested for runtime changes \(diff\)/.test(pageText()) && !isDisabled(button("Export full configuration"))), pageText());
    click("Export full configuration");
    assert.ok(await waitFor(() => /Download requested for runtime configuration \(dump\)/.test(pageText()) && !isDisabled(button("Export changes"))), pageText());
    await r.host.sendBackupCommand!("set rate_max_roll 800");
    const savesBefore = r.fw.count("save");
    await pick(diff, "round-diff.txt");
    assert.ok(!isDisabled(button("Apply backup to RAM")), pageText());
    click("Apply backup to RAM");
    assert.ok(await waitFor(() => /Applied .* RAM only/.test(pageText()), 8000), pageText());
    assert.ok(await waitFor(() => /unsaved changes/.test(pageText())));
    assert.equal(r.fw.count("save"), savesBefore);
    await pick(dump, "round-dump.txt");
    click("Apply backup to RAM");
    assert.ok(await waitFor(() => /Applied .* RAM only/.test(pageText()), 8000), pageText());
    assert.equal(r.fw.count("save"), savesBefore);
    assert.match(pageText(), /unsaved changes/);
    // N4: a schema 13 export has the pre-N4 scope (no ,failsafe) and no failsafe lines.
    const carry = profileOneOnly(dump).replace("# schema: 14", "# schema: 13").replace(",failsafe,beacon,modes_aux,level_tuning,crsf_telemetry,pid_extras,profiles,antigravity_dmin,throttle_shaping,motor_output_limit", "").replace("# mode_count: 8", "# mode_count: 4").split("\n").filter((l) => !l.startsWith("set failsafe_") && !l.startsWith("set dshot_beacon_") && !/^mode_range (BEEPER|PREARM|AIRMODE|FAILSAFE) /.test(l) && !/^set (angle_|horizon_transition_pct )/.test(l) && !l.startsWith("set crsf_telemetry") && !/^set (?:pid_(?:roll|pitch|yaw)_f|tpa_rate|tpa_breakpoint|iterm_relax|iterm_relax_cutoff_hz) /.test(l) && !/^set (?:antigravity_|d_min_)/.test(l) && !/^set throttle_/.test(l) && !l.startsWith("set motor_output_limit ")).join("\n");
    assert.equal(parseBackupFile(carry).schema, "13");
    await r.host.sendBackupCommand!("set rate_max_roll 800");
    await pick(carry, "schema13-carry.txt");
    assert.match(pageText(), /Schema: 13/);
    click("Apply backup to RAM");
    assert.ok(await waitFor(() => /Applied .* RAM only/.test(pageText()), 8000), pageText());
    assert.equal(r.fw.count("save"), savesBefore);
    await r.done();
  });

  await test("mid-restore error stops immediately, shows index/command/reply/applied count, refreshes storage", async () => {
    const r = await rig();
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
    const dump = await r.host.sendCommand("dump all");
    const parsed = parseBackupFile(dump);
    assert.ok(parsed.commands.length >= 2);
    r.fw.replyOnce.set(parsed.commands[1], ["set failed: armed\r\n"]);
    await pick(dump, "fail.txt");
    click("Apply backup to RAM");
    assert.ok(await waitFor(() => !!byTestId("backup-restore-error"), 8000), pageText());
    const err = visibleText(byTestId("backup-restore-error")!);
    assert.match(err, /command 2 of /);
    assert.ok(err.includes(parsed.commands[1]));
    assert.match(err, /set failed: armed/);
    assert.match(err, /1 command already applied to RAM/);
    assert.ok(r.fw.log.includes("storage"));
    await r.done();
  });

  await test("inactive calibration error holds preview until fresh recovery, then cancel before applying", async () => {
    const r = await rig();
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
    const dump = await r.host.sendCommand("dump all");
    r.fw.state = "error";
    r.fw.lastError = "calibration_active";
    assert.equal(r.fw.calibrationActive, false);
    await pick(dump, "held.txt");
    assert.ok(await waitFor(() => !!byTestId("storage-hold")), pageText());
    assert.ok(isDisabled(button("Apply backup to RAM")));
    assert.ok(isDisabled(button("Save to controller")));
    r.fw.state = "saved";
    r.fw.lastError = "none";
    click("Refresh storage");
    assert.ok(await waitFor(() => !byTestId("storage-hold")), pageText());
    await pick(dump, "fresh.txt");
    assert.ok(await waitFor(() => !isDisabled(button("Apply backup to RAM"))), pageText());
    r.fw.storageMs = 120;
    click("Apply backup to RAM");
    click("Cancel restore");
    assert.ok(await waitFor(() => /cancelled before any settings were sent/.test(pageText())), pageText());
    assert.ok(!r.fw.log.some(line => /^(save|set |power_config |mode )/.test(line)));
    await r.done();
  });

  await test("cancel mid-restore shows a partial RAM notice and refreshes storage", async () => {
    const r = await rig();
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
    const dump = await r.host.sendCommand("dump all");
    const parsed = parseBackupFile(dump);
    r.fw.storageMs = 1;
    const orig = r.host.sendBackupCommand!.bind(r.host);
    let n = 0;
    r.host.sendBackupCommand = async (cmd, opts) => {
      n++;
      if (n === 1) {
        const pending = orig(cmd, opts);
        await sleep(20);
        click("Cancel restore");
        return pending;
      }
      return orig(cmd, opts);
    };
    await pick(dump, "cancel.txt");
    click("Apply backup to RAM");
    assert.ok(await waitFor(() => /cancelled after/.test(pageText()) || /Cancel/.test(pageText()), 8000), pageText());
    assert.ok(await waitFor(() => /cancelled after \d+ of \d+ commands were applied to RAM/.test(pageText()), 8000), pageText());
    assert.match(pageText(), /Nothing was saved to flash/);
    await r.done();
  });

  for (const moment of ["preview", "apply", "failed preview"] as const) {
    await test("Held record or missing storage read at " + moment + " refuses same-board restore", async () => {
      const r = await rig();
      r.render();
      assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
      const dump = await r.host.sendCommand("dump all");
      const mark = r.fw.log.length;
      const hold = () => { r.fw.state = "error"; r.fw.lastError = "storage_identity_mismatch"; };
      if (moment === "preview") hold();
      if (moment === "failed preview") r.fw.replyOnce.set("storage", [r.fw.storageReply().replace("schema: 14", "schema: 15")]);
      await pick(dump);
      const apply = button("Apply backup to RAM");
      if (moment === "apply") {
        assert.ok(!isDisabled(apply));
        hold();
        click("Apply backup to RAM");
        assert.ok(await waitFor(() => !!byTestId("backup-restore-error")));
      }
      assert.ok(isDisabled(button("Apply backup to RAM")), pageText());
      if (moment !== "failed preview") {
        assert.match(pageText(), /storage_identity_mismatch/);
        assert.ok(isDisabled(button("Save to controller")));
        assert.doesNotMatch(pageText(), /then click Save|will be sent/);
      }
      assert.deepEqual(r.fw.log.slice(mark).filter(line => !["status","storage","version"].includes(line)), []);
      await r.done();
    });
  }

  await test("disabled states: disconnected, armed, postFlashGate, bench, calibration, blocked lastError, unsupported backend", async () => {
    const cases: Array<{ name: string; sim?: StorageSimOptions; ctx?: Record<string, unknown>; lastError?: string; backend?: MockStorageFirmware["backend"] }> = [
      { name: "disconnected", ctx: { connectionStatus: "disconnected" } },
      { name: "armed", sim: { armed: true } },
      { name: "postFlashGate", ctx: { postFlashGate: true } },
      { name: "bench", sim: { benchActive: true } },
      { name: "calibration", sim: { calibrationActive: true } },
      { name: "fresh_install_required", lastError: "fresh_install_required" },
      { name: "invalid_record", lastError: "invalid_record" },
      { name: "newer_settings", lastError: "newer_settings" },
      { name: "unsupported", backend: "unsupported" },
    ];
    for (const c of cases) {
      const r = await rig(c.sim ?? {}, c.ctx ?? {});
      if (c.lastError) r.fw.lastError = c.lastError;
      if (c.backend) { r.fw.backend = c.backend; r.fw.state = "unsupported"; }
      r.render();
      await sleep(40);
      let dump: string;
      try { dump = await r.host.sendCommand("dump all"); }
      catch { dump = emptyDiff.replace("# kind: diff", "# kind: dump") + ""; }
      if (c.name === "disconnected" || c.name === "postFlashGate") {
        await pick(emptyDiff.replace("# kind: diff", "# kind: dump").replace("# config_end: 1", "set rate_max_roll 900\n# config_end: 1"), `${c.name}.txt`);
      } else {
        try { await pick(dump.startsWith("# bobflight_config") ? dump : emptyDiff, `${c.name}.txt`); }
        catch { await pick(emptyDiff.replace("# kind: diff", "# kind: dump").replace("# config_end: 1", "power_config 11 0 0 4 3.5 3.3 1300\n# config_end: 1"), `${c.name}.txt`); }
      }
      assert.ok(isDisabled(button("Apply backup to RAM")), `${c.name}: ${pageText()}`);
      assert.doesNotMatch(visibleText(byTestId("backup-restore-preview")!), /will be sent|then click Save/, c.name);
      assert.ok(/Restore refused|not connected|0 commands|could not be verified|flashing|disarm|motor|calibration|unsupported|fresh_install|invalid_record|newer_settings/i.test(pageText()), `${c.name} reason: ${pageText()}`);
      await r.done();
    }
  });

  await test("unmount mid-restore aborts and stops sending remaining commands", async () => {
    const r = await rig();
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
    const dump = await r.host.sendCommand("dump all");
    const parsed = parseBackupFile(dump);
    const orig = r.host.sendBackupCommand!.bind(r.host);
    const sent: string[] = [];
    r.host.sendBackupCommand = async (cmd, opts) => {
      sent.push(cmd);
      if (sent.length === 1) {
        const pending = orig(cmd, opts);
        await sleep(20);
        r.unmount();
        return pending;
      }
      return orig(cmd, opts);
    };
    await pick(dump, "unmount.txt");
    click("Apply backup to RAM");
    assert.ok(await waitFor(() => sent.length >= 1, 4000), "first restore command started");
    await sleep(200);
    assert.ok(sent.length < parsed.commands.length, `unmount stopped remaining commands: ${sent.length}/${parsed.commands.length}`);
    assert.ok(!r.fw.log.includes("save"));
    await r.done();
  });

  await test("disconnect mid-restore aborts and stops sending remaining commands", async () => {
    const r = await rig();
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
    const dump = await r.host.sendCommand("dump all");
    const parsed = parseBackupFile(dump);
    const orig = r.host.sendBackupCommand!.bind(r.host);
    const sent: string[] = [];
    r.host.sendBackupCommand = async (cmd, opts) => {
      sent.push(cmd);
      if (sent.length === 1) {
        const pending = orig(cmd, opts);
        await sleep(20);
        r.ctx.connectionStatus = "disconnected";
        r.render();
        return pending;
      }
      return orig(cmd, opts);
    };
    await pick(dump, "disconnect.txt");
    click("Apply backup to RAM");
    assert.ok(await waitFor(() => sent.length >= 1, 4000), "first restore command started");
    await sleep(200);
    assert.ok(sent.length < parsed.commands.length, `disconnect stopped remaining commands: ${sent.length}/${parsed.commands.length}`);
    assert.ok(!r.fw.log.includes("save"));
    await r.done();
  });

  await test("picking a file while disconnected then connecting updates the board-match verdict without re-picking", async () => {
    const r = await rig({}, { connectionStatus: "disconnected", status: null });
    r.render();
    const dump = emptyDiff.replace("# kind: diff", "# kind: dump").replace("# config_end: 1", "set rate_max_roll 900\n# config_end: 1");
    await pick(dump, "later-connect.txt");
    assert.match(pageText(), /not connected|could not be verified/);
    assert.equal(byTestId("backup-restore-match-limit"), null);
    assert.ok(isDisabled(button("Apply backup to RAM")));
    r.ctx.connectionStatus = "connected";
    r.ctx.status = parseStatus(await r.host.sendCommand("status"));
    r.render();
    assert.ok(await waitFor(() => /Board match: backup mock-board matches connected mock-board/.test(pageText()), 4000), pageText());
    assert.ok(await waitFor(() => /Controller flash/.test(pageText()) && !isDisabled(button("Apply backup to RAM")), 4000), pageText());
    await r.done();
  });

  await test("reconnecting to a different board updates the board-match verdict without re-picking", async () => {
    const r = await rig();
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
    const dump = await r.host.sendCommand("dump all");
    await pick(dump, "board-change.txt");
    assert.match(pageText(), /Board match: backup mock-board matches connected mock-board/);
    assert.equal(visibleText(byTestId("backup-restore-match-limit")!).trim(), "A board ID match does not verify the physical revision, firmware compatibility or migration from another configurator.");
    r.ctx.status = { ...(r.ctx.status as object), board: "kakute_f7_hdv" };
    r.render();
    assert.ok(await waitFor(() => /does not match connected board kakute_f7_hdv|backup mock-board does not match/.test(pageText()) || /kakute_f7_hdv/.test(pageText()), 4000), pageText());
    assert.equal(byTestId("backup-restore-match-limit"), null);
    assert.ok(isDisabled(button("Apply backup to RAM")), pageText());
    await r.done();
  });

  await test("Save and Export stay disabled during restore and no save is sent", async () => {
    const r = await rig();
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText()) && !isDisabled(button("Save to controller"))), pageText());
    const dump = await r.host.sendCommand("dump all");
    const orig = r.host.sendBackupCommand!.bind(r.host);
    let release: (() => void) | null = null;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    let started = false;
    r.host.sendBackupCommand = async (cmd, opts) => {
      if (!started) {
        started = true;
        await hold;
      }
      return orig(cmd, opts);
    };
    r.fw.markDirty();
    r.render();
    await pick(dump, "save-during.txt");
    assert.ok(!isDisabled(button("Apply backup to RAM")), pageText());
    click("Apply backup to RAM");
    assert.ok(await waitFor(() => /Applying command/.test(pageText()), 4000), pageText());
    assert.ok(isDisabled(button("Save to controller")), pageText());
    assert.ok(isDisabled(button("Refresh storage")), pageText());
    assert.ok(isDisabled(button("Export changes")), pageText());
    assert.ok(isDisabled(button("Export full configuration")), pageText());
    flushSync(() => reactProps(button("Save to controller")).onClick({}));
    const saves = r.fw.count("save");
    release!();
    assert.ok(await waitFor(() => /Applied .* RAM only/.test(pageText()), 8000), pageText());
    assert.equal(r.fw.count("save"), saves);
    await r.done();
  });

  await test("sendBackupCommand rejects whitespace, motor, bench, defaults, save, bl, and reboot", async () => {
    const r = await rig();
    const rejected = [" save", " bl", " reboot", "save", "reboot", "bl", "motor_test 1", "motor_pulse 1 10", "motor_seq", "bench_switch", "defaults"];
    for (const cmd of rejected) {
      assert.throws(() => assertSafeBackupCommand(cmd), /refused backup command/, cmd);
      await assert.rejects(() => r.host.sendBackupCommand!(cmd), /refused backup command/, cmd);
    }
    await r.host.sendBackupCommand!("set rate_max_roll 905");
    await r.done();
  });

  await test("Power page re-reads restored 6-cell settings and does not lock Save on a stale draft", async () => {
    const r = await rig();
    r.unmount();
    let root: Root | null = createRoot(container as never);
    const render = () => flushSync(() => root!.render(<PowerBatteryPage />));
    render();
    assert.ok(await waitFor(() => /Cell count/.test(pageText()) && /Controller flash/.test(pageText()), 6000), pageText());
    const cells = () => container.findAll((e) => e.tagName === "INPUT" && (e as FakeElement & { value?: string }).value !== undefined)
      .map((e) => (e as FakeElement & { value: string }).value);
    assert.ok(await waitFor(() => cells().includes("4"), 4000), pageText());
    await r.host.sendBackupCommand!("power_config 11 0 0 6 3.5 3.3 1300");
    const dump = await r.host.sendCommand("dump all");
    await r.host.sendBackupCommand!("power_config 11 0 0 4 3.5 3.3 1300");
    render();
    assert.ok(await waitFor(() => cells().includes("4") && /Controller flash/.test(pageText()), 4000), pageText());
    await pick(dump, "power-6s.txt");
    click("Apply backup to RAM");
    assert.ok(await waitFor(() => /Applied .* RAM only/.test(pageText()), 8000), pageText());
    assert.ok(await waitFor(() => cells().includes("6"), 4000), pageText());
    assert.doesNotMatch(pageText(), /Apply all edits on this page before saving/);
    root!.unmount();
    root = null;
    await r.done();
  });

  await test("Modes page re-reads a restored ARM range", async () => {
    const r = await rig();
    r.unmount();
    let root: Root | null = createRoot(container as never);
    const render = () => flushSync(() => root!.render(<ModesPage />));
    render();
    assert.ok(await waitFor(() => /AUX1/.test(pageText()) && /Controller flash/.test(pageText()), 6000), pageText());
    await r.host.sendBackupCommand!("mode_range ARM 1 3 1800 2100");
    const dump = await r.host.sendCommand("dump all");
    await r.host.sendBackupCommand!("mode_range ARM 1 1 1751 2100");
    render();
    assert.ok(await waitFor(() => /AUX1/.test(pageText()) && /1751/.test(pageText()), 4000), pageText());
    await pick(dump, "modes-arm.txt");
    click("Apply backup to RAM");
    assert.ok(await waitFor(() => /Applied .* RAM only/.test(pageText()), 8000), pageText());
    assert.ok(await waitFor(() => /AUX3/.test(pageText()) && /1800/.test(pageText()), 4000), pageText());
    root!.unmount();
    root = null;
    await r.done();
  });

  await test("Motors page re-reads restored direction, yaw signs, and pole count", async () => {
    const r = await rig();
    r.unmount();
    let root: Root | null = createRoot(container as never);
    const render = () => flushSync(() => root!.render(<MotorsPage />));
    const held = (attr: string, value: string) => {
      const nodes = container.findAll((e) => e.getAttribute(attr) === value);
      return nodes.length === 1 ? nodes[0].textContent : "";
    };
    render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText()) && held("data-motor-direction", "held") === "props-out" && held("data-rpm", "motor_poles") === "14", 8000), pageText());
    await r.host.sendBackupCommand!("set motor_direction props-in");
    await r.host.sendBackupCommand!("set motor_poles 12");
    const dump = await r.host.sendCommand("dump all");
    await r.host.sendBackupCommand!("set motor_direction props-out");
    await r.host.sendBackupCommand!("set motor_poles 14");
    render();
    assert.ok(await waitFor(() => held("data-motor-direction", "held") === "props-out" && held("data-rpm", "motor_poles") === "14", 6000), pageText());
    await pick(dump, "motors-props-in.txt");
    click("Apply backup to RAM");
    // P2: a full backup holds six profiles, so the restore sends about 130 commands.
    assert.ok(await waitFor(() => /Applied .* RAM only/.test(pageText()), 20000), pageText());
    assert.ok(await waitFor(() => held("data-motor-direction", "held") === "props-in" && held("data-rpm", "motor_poles") === "12", 6000), pageText());
    assert.equal(held("data-motor-direction", "yaw-m1"), "+1");
    assert.equal(held("data-motor-direction", "yaw-m2"), "-1");
    assert.equal(held("data-motor-direction", "yaw-m3"), "-1");
    assert.equal(held("data-motor-direction", "yaw-m4"), "+1");
    root!.unmount();
    root = null;
    await r.done();
  });

  console.log(`PASS backup-restore UI: ${passed} tests`);
}

main().catch((e) => { console.error(e); process.exit(1); });
