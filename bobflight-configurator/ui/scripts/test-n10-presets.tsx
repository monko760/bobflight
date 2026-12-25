/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * N10 Presets tab (fakeDom harness, PresetsPage/StoragePanel useHost stubbed):
 *  - category chips and search filter the built-in list;
 *  - Preview Diff table (Setting / Current / After Preset), including the 0-change honest message;
 *  - incompatible presets (pre-N7 missing level_tuning, pre-N9 missing crsf_telemetry) stay disabled and send zero unsupported commands;
 *  - Apply to RAM never auto-saves, refreshes dump all + storage, and reports RAM-only until Save to controller;
 *  - backup restore onRestored reloads the preview;
 *  - verified Save calls refreshStatus; failed Save leaves settings-not-loaded active.
 */
import assert from "node:assert/strict";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { PresetsPage } from "../src/pages/PresetsPage";
import { SETTINGS_NOT_LOADED_BANNER } from "../src/App";
import {
  STORAGE_SCOPE_V14_N6,
  STORAGE_SCOPE_V14_N7,
  STORAGE_SCOPE_V14_N9,
} from "../../protocol/src/storage";
import type { CliCommand } from "../src/protocol/types";

const { container } = installFakeDom();
const isEl = (n: unknown): n is FakeElement => !!n && (n as { nodeType?: number }).nodeType === 1;
function visibleText(n: FakeElement): string {
  if (n.hasAttribute("hidden")) return "";
  return n.childNodes.map((c) => (isEl(c) ? visibleText(c) : (c as unknown as { textContent: string }).textContent)).join("\n");
}
const text = () => visibleText(container as unknown as FakeElement);
const byTestId = (id: string) => container.findAll((e) => e.getAttribute("data-testid") === id)[0];
const isDisabled = (e: FakeElement) => e.disabled || e.hasAttribute("disabled") || !!e.closest?.("fieldset[disabled]");
function button(label: string): FakeElement | undefined {
  return container.findAll((e) => e.tagName === "BUTTON" && visibleText(e).trim() === label)[0];
}
function reactProps(e: FakeElement): Record<string, (ev: unknown) => void> {
  const k = Object.keys(e).find((x) => x.startsWith("__reactProps$"));
  assert.ok(k, "React props");
  return (e as unknown as Record<string, Record<string, (ev: unknown) => void>>)[k];
}
const clickEl = (e: FakeElement) => flushSync(() => reactProps(e).onClick({}));
const click = (label: string) => {
  const b = button(label);
  assert.ok(b, `button "${label}" rendered; text: ${text().slice(0, 500)}`);
  clickEl(b);
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, ms = 4000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(10); }
  return pred();
}
let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try { await fn(); } catch (e) { console.log("FAIL " + name); throw e; }
  passed++; console.log("PASS " + name);
}

const DEFAULT_VALUES: Record<string, string> = {
  rate_max_roll: "800", rate_max_pitch: "800", rate_max_yaw: "800",
  pid_roll_p: "0.002", pid_roll_i: "0.001", pid_roll_d: "5e-05",
  pid_pitch_p: "0.002", pid_pitch_i: "0.001", pid_pitch_d: "5e-05",
  pid_yaw_p: "0.002", pid_yaw_i: "0.001", pid_yaw_d: "0",
  min_throttle: "0.05", airmode: "0", gyro_lpf_hz: "320", dterm_lpf_hz: "53",
  gyro_notch1_cutoff_hz: "0", gyro_notch1_hz: "0", gyro_notch2_cutoff_hz: "0", gyro_notch2_hz: "0",
  rpm_filter_harmonics: "0", rpm_filter_min_hz: "100", rpm_filter_q_x100: "500", motor_poles: "14",
  rate_center_roll: "200", rate_center_pitch: "200", rate_center_yaw: "200",
  rate_expo_roll: "0.3", rate_expo_pitch: "0.3", rate_expo_yaw: "0.3",
  failsafe_procedure: "drop", failsafe_delay_ms: "0", failsafe_off_delay_ms: "3000", failsafe_throttle: "0.35",
  dshot_beacon_tone: "0", dshot_beacon_rx_lost: "0", dshot_beacon_rx_set: "0",
  angle_limit_deg: "25", angle_strength: "4", angle_max_rate_dps: "200", horizon_transition_pct: "10",
  crsf_telemetry: "1",
  motor_direction: "props-out",
  align_board_roll: "0", align_board_pitch: "0", align_board_yaw: "0",
  loop_rate_hz: "4000",
};

function keysForScope(scope: string): string[] {
  const keys = Object.keys(DEFAULT_VALUES);
  return keys.filter((k) => {
    if (k.startsWith("failsafe_") && !scope.split(",").includes("failsafe")) return false;
    if (k.startsWith("dshot_beacon_") && !scope.split(",").includes("beacon")) return false;
    if ((k.startsWith("angle_") || k === "horizon_transition_pct") && !scope.split(",").includes("level_tuning")) return false;
    if (k === "crsf_telemetry" && !scope.split(",").includes("crsf_telemetry")) return false;
    return true;
  });
}

function dumpFor(scope: string, values: Record<string, string>): string {
  const modeCount = scope.split(",").includes("modes_aux") ? "8" : "4";
  const cmds = keysForScope(scope).map((k) => `set ${k} ${values[k]}`);
  cmds.push("receiver_map AETR");
  return [
    "# bobflight_config: 1", "# schema: 14", "# board: mock-board", "# firmware: 0.2.0", "# kind: dump", "# mode_count: " + modeCount,
    "# scope: " + scope, "# excludes: gyro_calibration", "# accel_calibrated: no", "# accel_bias: 0 0 0", "# accel_scale: 1 1 1",
    "# accel_storage: not-calibrated", "# calibration_restore: metadata-only-recalibrate-if-flash-lost",
    ...cmds, "# config_end: 1", "",
  ].join("\n");
}

interface Opts {
  scope?: string;
  connected?: boolean;
  armed?: boolean;
  benchActive?: boolean;
  calibrationActive?: boolean;
  saveReply?: string;
  settingsOk?: "yes" | "no";
  values?: Record<string, string>;
  refuseBackup?: Record<string, string>;
  holdBackup?: Promise<void>;
  holdBackupAfter?: number;
  storageUnreadableOnApply?: boolean;
}

async function mount(o: Opts = {}) {
  const scope = o.scope ?? STORAGE_SCOPE_V14_N9;
  const values = { ...DEFAULT_VALUES, ...(o.values ?? {}) };
  const sent: string[] = [];
  const stats = { refreshCalls: 0 };
  let dirty = false;
  let saved = true;
  let connected = o.connected !== false;
  let storageReads = 0;
  let holdBackup = o.holdBackup;
  let backupSends = 0;
  const storageReply = () => [
    "storage_api: 1", "backend: flash", "schema: 14",
    "state: " + (dirty ? "dirty" : "saved"),
    "dirty: " + (dirty ? 1 : 0),
    "generation: 2", "last_error: none", "scope: " + scope,
    "armed: " + (o.armed ? 1 : 0),
    "bench_active: " + (o.benchActive ? 1 : 0),
    "calibration_active: " + (o.calibrationActive ? 1 : 0),
    "flight_enabled: 0", "accel_cal_saved: no", "stored_schema: 14", "storage_end: 1", "",
  ].join("\r\n");
  const statusReply = () => [
    "board: mock-board", "mcu: mock", "gyro_ok: yes", "arm: disarmed", "failsafe: ok",
    "settings_ok: " + (o.settingsOk ?? "yes"), "",
  ].join("\r\n");

  const applySet = (cmd: string) => {
    const m = /^set (\S+) (\S+)$/.exec(cmd);
    if (!m) return "unknown key\r\n";
    if (!(m[1] in values) && !keysForScope(scope).includes(m[1])) return "unknown key\r\n";
    values[m[1]] = m[2];
    dirty = true;
    saved = false;
    return "ok " + m[1] + "=" + m[2] + "\r\n";
  };

  const host = {
    getConnectionStatus: () => (connected ? "connected" : "disconnected"),
    connect: () => Promise.resolve(),
    sendCommand: async (cmd: CliCommand) => {
      sent.push(String(cmd));
      const c = String(cmd);
      if (!connected) throw new Error("not connected");
      if (c === "storage") {
        storageReads++;
        if (o.storageUnreadableOnApply && storageReads > 2) return "storage_api: 1\r\nbackend: flash\r\n";
        return storageReply();
      }
      if (c === "dump all") return dumpFor(scope, values);
      if (c === "diff all") return dumpFor(scope, values).replace("# kind: dump", "# kind: diff");
      if (c === "status") return statusReply();
      if (c === "save") {
        const reply = o.saveReply ?? "saved: flash verified";
        if (reply === "saved: flash verified") { dirty = false; saved = true; }
        return reply + "\r\n";
      }
      const s = /^set (\S+) (\S+)$/.exec(c);
      if (s) return applySet(c);
      if (/^receiver_map (AETR|TAER)$/.test(c)) return "ok\r\n";
      return "unknown — try help\r\n";
    },
    sendBackupCommand: async (cmd: string, opts?: { signal?: AbortSignal }) => {
      sent.push("<backup> " + cmd);
      backupSends++;
      if (holdBackup && backupSends > (o.holdBackupAfter ?? 0)) await holdBackup;
      if (!connected || opts?.signal?.aborted) throw new Error("disconnected");
      if (o.refuseBackup?.[cmd]) return o.refuseBackup[cmd];
      if (/^receiver_map (AETR|TAER)$/.test(cmd)) return "ok\r\n";
      return applySet(cmd);
    },
    getVersion: async () => "BobFlight 0.2.0 board_id: mock-board\r\n",
    getStatus: async () => ({ board: "mock-board", settings_ok: o.settingsOk ?? "yes" }),
    saveSettings: async () => {},
    restoreDefaults: async () => ({}),
    getAllSettings: async () => ({}),
  };

  const ctx: Record<string, unknown> = {
    host,
    connectionStatus: connected ? "connected" : "disconnected",
    version: "BobFlight test",
    status: connected ? { board: "mock-board", settings_ok: o.settingsOk ?? "yes" } : null,
    refreshStatus: async () => {
      stats.refreshCalls++;
      if (saved && (o.saveReply ?? "saved: flash verified") === "saved: flash verified") {
        ctx.status = { board: "mock-board", settings_ok: "yes" };
      }
      rerender();
    },
    pollAfterConnect: async () => {},
    setLastError: () => {},
    postFlashGate: false,
  };
  (globalThis as Record<string, unknown>).__setupTestHost = ctx;
  const root: Root = createRoot(container as never);
  const view = () => (
    <div>
      {connected && (ctx.status as { settings_ok?: string } | null)?.settings_ok === "no" && (
        <div className="banner-warn" role="alert" data-testid="settings-not-loaded-banner">{SETTINGS_NOT_LOADED_BANNER}</div>
      )}
      <PresetsPage />
    </div>
  );
  const rerender = () => flushSync(() => root.render(view()));
  rerender();
  return {
    sent, root, stats, values, ctx, rerender, scope,
    setConnected(next: boolean) {
      connected = next;
      ctx.connectionStatus = next ? "connected" : "disconnected";
      rerender();
    },
    releaseBackup() { holdBackup = undefined; },
  };
}

async function done(r: { root: Root }) {
  flushSync(() => r.root.unmount());
}

await test("category chips and search filter the preset list", async () => {
  const r = await mount({ connected: false });
  assert.ok(byTestId("preset-list"), text());
  assert.ok(byTestId("preset-rates-smooth-cinematic"));
  assert.ok(byTestId("preset-radio-enable-crsf-telemetry"));
  clickEl(byTestId("preset-chip-rates"));
  assert.ok(byTestId("preset-rates-smooth-cinematic"));
  assert.ok(byTestId("preset-rates-balanced-freestyle"));
  assert.equal(byTestId("preset-tune-5in-freestyle"), undefined);
  assert.equal(byTestId("preset-radio-enable-crsf-telemetry"), undefined);
  clickEl(byTestId("preset-chip-all"));
  const search = byTestId("preset-search");
  flushSync(() => reactProps(search).onChange({ target: { value: "whoop" } }));
  assert.ok(byTestId("preset-tune-tiny-whoop"));
  assert.equal(byTestId("preset-rates-smooth-cinematic"), undefined);
  flushSync(() => reactProps(search).onChange({ target: { value: "no-such-preset" } }));
  assert.ok(text().includes("No presets match this filter."));
  await done(r);
});

await test("Preview Diff table renders Setting / Current / After Preset and highlights changes", async () => {
  const r = await mount();
  clickEl(byTestId("preset-rates-smooth-cinematic"));
  assert.ok(await waitFor(() => !!byTestId("preset-preview-table")), text());
  assert.ok(r.sent.includes("storage"));
  assert.ok(r.sent.includes("dump all"));
  assert.ok(r.sent.includes("status"));
  const table = visibleText(byTestId("preset-preview-table"));
  assert.ok(table.includes("Setting"));
  assert.ok(table.includes("Current"));
  assert.ok(table.includes("After Preset"));
  const row = byTestId("preset-preview-row-rate_max_roll");
  assert.ok(row);
  assert.equal(row.getAttribute("data-changed"), "yes");
  assert.ok(visibleText(row).includes("800"));
  assert.ok(visibleText(row).includes("450"));
  assert.ok(byTestId("preset-preview-counts"));
  await done(r);
});

await test("0-change preview honestly states the controller already matches", async () => {
  const r = await mount();
  clickEl(byTestId("preset-rates-balanced-freestyle"));
  assert.ok(await waitFor(() => !!byTestId("preset-already-matches")), text());
  assert.ok(visibleText(byTestId("preset-already-matches")).includes("The controller already matches this preset."));
  assert.ok(isDisabled(byTestId("preset-apply-ram")), "Apply disabled at 0 changes");
  await done(r);
});

await test("incompatible pre-N7 level preset is honestly disabled and sends zero unsupported commands", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N6 });
  assert.ok(await waitFor(() => !!byTestId("preset-incompatible-level-beginner-gentle")), text());
  assert.ok(visibleText(byTestId("preset-incompatible-level-beginner-gentle")).includes("level_tuning"));
  clickEl(byTestId("preset-level-beginner-gentle"));
  assert.ok(await waitFor(() => !!byTestId("preset-incompatible-selected")), text());
  assert.ok(isDisabled(byTestId("preset-apply-ram")));
  await sleep(200);
  assert.equal(r.sent.filter((c) => /angle_|horizon_transition_pct/.test(c)).length, 0, r.sent.join(","));
  await done(r);
});

await test("incompatible pre-N9 radio preset is honestly disabled and sends zero crsf_telemetry commands", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N7 });
  assert.ok(await waitFor(() => !!byTestId("preset-incompatible-radio-enable-crsf-telemetry")), text());
  clickEl(byTestId("preset-radio-enable-crsf-telemetry"));
  assert.ok(await waitFor(() => !!byTestId("preset-incompatible-selected")), text());
  assert.ok(isDisabled(byTestId("preset-apply-ram")));
  await sleep(200);
  assert.equal(r.sent.filter((c) => /crsf_telemetry/.test(c)).length, 0, r.sent.join(","));
  await done(r);
});

await test("Apply to RAM never auto-saves, refreshes dump all + storage, and shows RAM-only feedback", async () => {
  const r = await mount();
  clickEl(byTestId("preset-rates-smooth-cinematic"));
  assert.ok(await waitFor(() => !!byTestId("preset-preview-table") && !isDisabled(byTestId("preset-apply-ram"))), text());
  const dumpBefore = r.sent.filter((c) => c === "dump all").length;
  const storageBefore = r.sent.filter((c) => c === "storage").length;
  clickEl(byTestId("preset-apply-ram"));
  assert.ok(await waitFor(() => !!byTestId("preset-apply-message")), text());
  assert.ok(visibleText(byTestId("preset-apply-message")).includes("RAM only"));
  assert.ok(visibleText(byTestId("preset-apply-message")).includes("Save to controller"));
  assert.equal(r.sent.includes("save"), false, r.sent.join(","));
  assert.ok(r.sent.includes("<backup> set rate_max_roll 450"), r.sent.join(","));
  assert.equal(r.values.rate_max_roll, "450");
  assert.ok(r.sent.filter((c) => c === "dump all").length > dumpBefore, "dump all refreshed");
  assert.ok(r.sent.filter((c) => c === "storage").length > storageBefore, "storage refreshed");
  await done(r);
});

await test("armed controller disables Apply to RAM", async () => {
  const r = await mount({ armed: true });
  clickEl(byTestId("preset-rates-smooth-cinematic"));
  assert.ok(await waitFor(() => !!byTestId("preset-preview-table")), text());
  assert.ok(isDisabled(byTestId("preset-apply-ram")));
  assert.ok(text().includes("Disarm"));
  await done(r);
});

await test("backup restore onRestored reloads the current dump/preview", async () => {
  const r = await mount();
  clickEl(byTestId("preset-rates-smooth-cinematic"));
  assert.ok(await waitFor(() => !!byTestId("preset-preview-row-rate_max_roll")), text());
  assert.ok(await waitFor(() => !!byTestId("backup-restore-file")), text());
  const backup = dumpFor(STORAGE_SCOPE_V14_N9, { ...DEFAULT_VALUES, rate_max_roll: "910", rate_max_pitch: "910", rate_max_yaw: "910" });
  const input = byTestId("backup-restore-file");
  const file = { name: "n10-backup.txt", text: async () => backup };
  flushSync(() => reactProps(input).onChange({ target: { files: [file] }, currentTarget: { files: [file] } }));
  assert.ok(await waitFor(() => !!byTestId("backup-restore-preview")), text());
  await sleep(300);
  const apply = button("Apply backup to RAM");
  assert.ok(apply && !isDisabled(apply), "Apply backup enabled: " + text().slice(0, 800));
  clickEl(apply!);
  assert.ok(await waitFor(() => /Applied .* RAM only/.test(text()), 8000), text());
  assert.ok(await waitFor(() => visibleText(byTestId("preset-preview-row-rate_max_roll")).includes("910"), 4000), text());
  await done(r);
});

await test("verified Save calls refreshStatus and clears settings-not-loaded", async () => {
  const r = await mount({ settingsOk: "no" });
  assert.ok(byTestId("settings-not-loaded-banner"), text());
  clickEl(byTestId("preset-rates-smooth-cinematic"));
  assert.ok(await waitFor(() => !!byTestId("preset-preview-table") && !isDisabled(byTestId("preset-apply-ram"))), text());
  clickEl(byTestId("preset-apply-ram"));
  assert.ok(await waitFor(() => !!byTestId("preset-apply-message")), text());
  assert.ok(await waitFor(() => /Controller flash/.test(text()) && !!button("Save to controller") && !isDisabled(button("Save to controller")!), 4000), text());
  const before = r.stats.refreshCalls;
  click("Save to controller");
  assert.ok(await waitFor(() => /Saved to controller flash and verified/.test(text()), 4000), text());
  assert.ok(await waitFor(() => r.stats.refreshCalls > before), "refreshStatus after verified Save");
  assert.ok(await waitFor(() => !byTestId("settings-not-loaded-banner")), "banner cleared after verified Save");
  await done(r);
});

await test("failed Save leaves settings-not-loaded active and does not call refreshStatus", async () => {
  const r = await mount({ settingsOk: "no", saveReply: "save failed: storage_io" });
  assert.ok(byTestId("settings-not-loaded-banner"), text());
  clickEl(byTestId("preset-rates-smooth-cinematic"));
  assert.ok(await waitFor(() => !!byTestId("preset-preview-table") && !isDisabled(byTestId("preset-apply-ram"))), text());
  clickEl(byTestId("preset-apply-ram"));
  assert.ok(await waitFor(() => !!byTestId("preset-apply-message")), text());
  assert.ok(await waitFor(() => /Controller flash/.test(text()) && !!button("Save to controller") && !isDisabled(button("Save to controller")!), 4000), text());
  const before = r.stats.refreshCalls;
  click("Save to controller");
  assert.ok(await waitFor(() => /save failed: storage_io|did not confirm the save|storage_io/.test(text()), 4000), text());
  await sleep(300);
  assert.equal(r.stats.refreshCalls, before, "no refreshStatus after failed Save");
  assert.ok(byTestId("settings-not-loaded-banner"), "settings-not-loaded stays after failed Save");
  await done(r);
});

await test("Apply refusal on command 3 shows the error after the dump reload", async () => {
  const r = await mount({ refuseBackup: { "set rate_center_yaw 120": "set failed: armed\r\n" } });
  clickEl(byTestId("preset-rates-smooth-cinematic"));
  assert.ok(await waitFor(() => !!byTestId("preset-preview-table") && !isDisabled(byTestId("preset-apply-ram"))), text());
  clickEl(byTestId("preset-apply-ram"));
  assert.ok(await waitFor(() => !!byTestId("preset-error") && /set failed: armed/.test(visibleText(byTestId("preset-error"))), 4000), text());
  assert.ok(await waitFor(() => !!byTestId("preset-preview-table"), 4000), "preview reloaded after partial refusal");
  assert.ok(/set failed: armed/.test(visibleText(byTestId("preset-error"))), "refusal reason survives preview reload");
  assert.ok(r.sent.includes("<backup> set rate_center_roll 120"));
  assert.ok(r.sent.includes("<backup> set rate_center_pitch 120"));
  assert.equal(r.sent.includes("<backup> set rate_expo_roll 0.5"), false, r.sent.join(","));
  assert.equal(r.sent.includes("save"), false);
  assert.ok(await waitFor(() => !byTestId("preset-apply-cancel")), "Apply lock cleared after refusal");
  await done(r);
});

await test("Cancel partway shows the cancel reason and unlocks the page", async () => {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const r = await mount({ holdBackup: hold, holdBackupAfter: 1 });
  clickEl(byTestId("preset-rates-smooth-cinematic"));
  assert.ok(await waitFor(() => !!byTestId("preset-preview-table") && !isDisabled(byTestId("preset-apply-ram"))), text());
  clickEl(byTestId("preset-apply-ram"));
  assert.ok(await waitFor(() => r.values.rate_center_roll === "120" && !!byTestId("preset-apply-cancel")), text());
  clickEl(byTestId("preset-apply-cancel"));
  release();
  r.releaseBackup();
  assert.ok(await waitFor(() => !!byTestId("preset-error") && /cancelled/i.test(visibleText(byTestId("preset-error"))), 4000), text());
  assert.ok(await waitFor(() => !!byTestId("preset-preview-table"), 4000), "preview reloaded after partial cancel");
  assert.ok(/cancelled/i.test(visibleText(byTestId("preset-error"))), "cancel reason survives preview reload");
  assert.equal(r.sent.includes("save"), false);
  assert.ok(r.sent.filter((c) => c.startsWith("<backup> ")).length < 9, r.sent.join(","));
  assert.ok(await waitFor(() => !byTestId("preset-apply-cancel") && !!byTestId("preset-apply-ram")), text());
  await done(r);
});

await test("preset click during Apply is ignored and does not lock the page", async () => {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const r = await mount({ holdBackup: hold });
  clickEl(byTestId("preset-rates-smooth-cinematic"));
  assert.ok(await waitFor(() => !!byTestId("preset-preview-table") && !isDisabled(byTestId("preset-apply-ram"))), text());
  clickEl(byTestId("preset-apply-ram"));
  assert.ok(await waitFor(() => !!byTestId("preset-apply-cancel")), text());
  assert.ok(isDisabled(byTestId("preset-rates-crisp-racing")), "other presets disabled during Apply");
  clickEl(byTestId("preset-rates-crisp-racing"));
  assert.ok(text().includes("Preview Diff — Smooth Cinematic") || text().includes("Smooth Cinematic"), text());
  release();
  r.releaseBackup();
  assert.ok(await waitFor(() => !!byTestId("preset-apply-message")), text());
  assert.equal(r.values.rate_max_roll, "450");
  assert.equal(r.sent.includes("<backup> set rate_max_roll 1100"), false, r.sent.join(","));
  assert.ok(await waitFor(() => !byTestId("preset-apply-cancel")), text());
  await done(r);
});

await test("USB drop during Apply unlocks the page after reconnect", async () => {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const r = await mount({ holdBackup: hold, holdBackupAfter: 1 });
  clickEl(byTestId("preset-rates-smooth-cinematic"));
  assert.ok(await waitFor(() => !!byTestId("preset-preview-table") && !isDisabled(byTestId("preset-apply-ram"))), text());
  clickEl(byTestId("preset-apply-ram"));
  assert.ok(await waitFor(() => r.values.rate_center_roll === "120" && !!byTestId("preset-apply-cancel")), text());
  const sentAtDrop = r.sent.filter((c) => c.startsWith("<backup> ")).length;
  r.setConnected(false);
  release();
  r.releaseBackup();
  assert.ok(await waitFor(() => /Disconnected/.test(text()) && !byTestId("preset-apply-cancel"), 4000), text());
  await sleep(200);
  assert.equal(r.sent.filter((c) => c.startsWith("<backup> ")).length, sentAtDrop, "no remaining preset commands after USB drop: " + r.sent.join(","));
  r.setConnected(true);
  assert.ok(await waitFor(() => !!byTestId("preset-preview-table") && !byTestId("preset-apply-cancel"), 4000), text());
  clickEl(byTestId("preset-rates-smooth-cinematic"));
  assert.ok(await waitFor(() => !!byTestId("preset-apply-ram") && !isDisabled(byTestId("preset-rates-crisp-racing"))), text());
  await done(r);
});

await test("switching presets during backup restore reloads the newly selected preview", async () => {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const r = await mount({ holdBackup: hold });
  clickEl(byTestId("preset-rates-smooth-cinematic"));
  assert.ok(await waitFor(() => !!byTestId("preset-preview-row-rate_max_roll")), text());
  assert.ok(await waitFor(() => !!byTestId("backup-restore-file")), text());
  const backup = dumpFor(STORAGE_SCOPE_V14_N9, { ...DEFAULT_VALUES, rate_max_roll: "910", rate_max_pitch: "910", rate_max_yaw: "910" });
  const input = byTestId("backup-restore-file");
  const file = { name: "n10-switch-backup.txt", text: async () => backup };
  flushSync(() => reactProps(input).onChange({ target: { files: [file] }, currentTarget: { files: [file] } }));
  assert.ok(await waitFor(() => !!byTestId("backup-restore-preview")), text());
  await sleep(300);
  const apply = button("Apply backup to RAM");
  assert.ok(apply && !isDisabled(apply), "Apply backup enabled: " + text().slice(0, 800));
  clickEl(apply!);
  assert.ok(await waitFor(() => r.sent.some((c) => c.startsWith("<backup> ")), 4000), r.sent.join(","));
  clickEl(byTestId("preset-rates-crisp-racing"));
  assert.ok(await waitFor(() => text().includes("Preview Diff") && text().includes("Crisp Racing"), 4000), text());
  release();
  r.releaseBackup();
  assert.ok(await waitFor(() => /Applied .* RAM only/.test(text()), 8000), text());
  assert.ok(await waitFor(() => {
    const row = byTestId("preset-preview-row-rate_max_roll");
    return !!row && visibleText(row).includes("910") && visibleText(row).includes("1100");
  }, 4000), text());
  assert.equal(visibleText(byTestId("preset-preview-row-rate_max_roll")).includes("450"), false, text());
  await done(r);
});

await test("unreadable storage at Apply refuses and sends no preset commands", async () => {
  const r = await mount({ storageUnreadableOnApply: true });
  clickEl(byTestId("preset-rates-smooth-cinematic"));
  assert.ok(await waitFor(() => !!byTestId("preset-preview-table") && !isDisabled(byTestId("preset-apply-ram"))), text());
  const before = r.sent.filter((c) => c.startsWith("<backup> ")).length;
  clickEl(byTestId("preset-apply-ram"));
  assert.ok(await waitFor(() => !!byTestId("preset-error") && /storage status could not be read/.test(visibleText(byTestId("preset-error"))), 4000), text());
  assert.equal(r.sent.filter((c) => c.startsWith("<backup> ")).length, before);
  await done(r);
});


// P1 (QA follow-up): the RAM-only banner clears after a verified Save via StoragePanel,
// and stays visible when the Save fails.
await test("verified Save to controller clears the Applied-to-RAM banner", async () => {
  const r = await mount();
  clickEl(byTestId("preset-rates-smooth-cinematic"));
  assert.ok(await waitFor(() => !!byTestId("preset-preview-table") && !isDisabled(byTestId("preset-apply-ram"))), text());
  clickEl(byTestId("preset-apply-ram"));
  assert.ok(await waitFor(() => !!byTestId("preset-apply-message") && /Applied .* RAM only/.test(text())), text());
  assert.ok(await waitFor(() => /Controller flash/.test(text()) && !!button("Save to controller") && !isDisabled(button("Save to controller")!), 4000), text());
  click("Save to controller");
  assert.ok(await waitFor(() => /Saved to controller flash and verified/.test(text()), 4000), text());
  assert.ok(await waitFor(() => !byTestId("preset-apply-message"), 4000), "RAM-only banner cleared after verified Save: " + text());
  assert.equal(/Changes stay in RAM until you click Save to controller/.test(text()), false, text());
  await done(r);
});

await test("failed Save to controller keeps the Applied-to-RAM banner visible", async () => {
  const r = await mount({ saveReply: "save failed: storage_io" });
  clickEl(byTestId("preset-rates-smooth-cinematic"));
  assert.ok(await waitFor(() => !!byTestId("preset-preview-table") && !isDisabled(byTestId("preset-apply-ram"))), text());
  clickEl(byTestId("preset-apply-ram"));
  assert.ok(await waitFor(() => !!byTestId("preset-apply-message") && /Applied .* RAM only/.test(text())), text());
  assert.ok(await waitFor(() => /Controller flash/.test(text()) && !!button("Save to controller") && !isDisabled(button("Save to controller")!), 4000), text());
  click("Save to controller");
  assert.ok(await waitFor(() => /save failed: storage_io|did not confirm the save|storage_io/.test(text()), 4000), text());
  await sleep(400);
  assert.ok(byTestId("preset-apply-message"), "RAM-only banner still shown after failed Save: " + text());
  assert.ok(/Applied .* RAM only/.test(visibleText(byTestId("preset-apply-message"))), text());
  await done(r);
});

console.log("PASS N10 Presets tab: " + passed + " tests");
process.exit(0);
