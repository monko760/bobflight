/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * N9 CRSF telemetry section on the Receiver tab (fakeDom harness, ReceiverPage useHost stubbed):
 *  - pre-N9 firmware (N7 scope ...,level_tuning): honestly disabled, get crsf_telemetry never sent, diagnostics still work;
 *  - N9 firmware: toggle loaded from get crsf_telemetry, counters read from the receiver report, dirty-gated Save;
 *  - verified Save: set + save + readback, refreshStatus() (F2); failed Save shows the reply, no refreshStatus, Save stays blocked;
 *  - armed controller locks Save; Power & Battery shows the read-only CRSF note only on N9 firmware.
 */
import assert from "node:assert/strict";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { ReceiverPage } from "../src/pages/ReceiverPage";
import { PowerBatteryPage } from "../src/pages/PowerBatteryPage";
import { MockBobFlightHost } from "../src/protocol/mockHost";
import { STORAGE_SCOPE_V14_N7, STORAGE_SCOPE_V14_N9 } from "../../protocol/src/storage";
import type { CliCommand } from "../src/protocol/types";

const { container } = installFakeDom();
const isEl = (n: unknown): n is FakeElement => !!n && (n as { nodeType?: number }).nodeType === 1;
function visibleText(n: FakeElement): string {
  if (n.hasAttribute("hidden")) return "";
  return n.childNodes.map((c) => (isEl(c) ? visibleText(c) : (c as unknown as { textContent: string }).textContent)).join("\r\n");
}
const text = () => visibleText(container as unknown as FakeElement);
const byTestId = (id: string) => container.findAll((e) => e.getAttribute("data-testid") === id)[0];
const isDisabled = (e: FakeElement) => e.disabled || e.hasAttribute("disabled") || !!e.closest?.("fieldset[disabled]");
function button(label: string): FakeElement | undefined {
  return container.findAll((e) => e.tagName === "BUTTON" && visibleText(e).trim() === label)[0];
}
function checkbox(): FakeElement {
  const c = container.findAll((e) => e.tagName === "INPUT" && e.getAttribute("aria-label") === "crsf_telemetry")[0];
  assert.ok(c, "crsf_telemetry checkbox");
  return c;
}
function reactProps(e: FakeElement): Record<string, (ev: unknown) => void> {
  const k = Object.keys(e).find((x) => x.startsWith("__reactProps$"));
  assert.ok(k, "React props");
  return (e as unknown as Record<string, Record<string, (ev: unknown) => void>>)[k];
}
const click = (label: string) => flushSync(() => reactProps(button(label)!).onClick({}));
const toggle = () => { const c = checkbox(); flushSync(() => reactProps(c).onChange({ target: { checked: !c.checked } })); };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, ms = 3000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(10); }
  return pred();
}
let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try { await fn(); } catch (e) { console.log("FAIL " + name); throw e; }
  passed++; console.log("PASS " + name);
}

interface Opts { scope: string; value?: "0" | "1"; armed?: boolean; refuse?: Record<string, string>; saveReply?: string; page?: "receiver" | "power" }
async function mount(o: Opts) {
  const mock = new MockBobFlightHost({ connectDelayMs: 0, receiverLinkScenario: "present-ok" });
  await mock.connect({ path: "mock://bobflight", baudRate: 115200 } as never);
  const sent: string[] = [];
  const stats = { refreshCalls: 0 };
  let value = o.value ?? "1";
  const host = {
    getConnectionStatus: () => mock.getConnectionStatus(),
    connect: () => Promise.resolve(),
    sendCommand: async (cmd: CliCommand) => {
      sent.push(cmd);
      const c = String(cmd);
      if (o.refuse?.[c]) return o.refuse[c];
      if (c === "storage") {
        return ["storage_api: 1", "backend: flash", "schema: 14", "state: saved", "dirty: 0", "generation: 2", "last_error: none", "scope: " + o.scope,
          "armed: " + (o.armed ? 1 : 0), "bench_active: 0", "calibration_active: 0", "flight_enabled: 0", "accel_cal_saved: no", "stored_schema: 14", "storage_end: 1", ""].join("\r\n");
      }
      if (c === "get crsf_telemetry") return o.scope.includes("crsf_telemetry") ? "crsf_telemetry=" + value + "\r\n" : "unknown key\r\n";
      const s = /^set crsf_telemetry (\S+)$/.exec(c);
      if (s) { value = s[1] as "0" | "1"; return "ok crsf_telemetry=" + value + "\r\n"; }
      if (c === "save") return (o.saveReply ?? "saved: flash verified") + "\r\n";
      const raw = String(await mock.sendCommand(cmd));
      if (c === "receiver" && !o.scope.includes("crsf_telemetry")) return raw.replace(/^telemetry_.*\r?\n/gm, "");
      if (c === "receiver") return raw.replace(/telemetry_tx_frames: \d+/, "telemetry_tx_frames: 42").replace(/telemetry_tx_errors: \d+/, "telemetry_tx_errors: 3");
      return raw;
    },
    saveSettings: () => mock.saveSettings(), restoreDefaults: () => mock.restoreDefaults(),
    getVersion: async () => String(await mock.getVersion()),
    getStatus: async () => mock.getStatus(),
    sendBackupCommand: async (cmd: string) => {
      sent.push("<backup> " + cmd);
      const s = /^set crsf_telemetry (\S+)$/.exec(cmd);
      if (s) { value = s[1] as "0" | "1"; return "ok crsf_telemetry=" + value + "\r\n"; }
      return String(await mock.sendBackupCommand(cmd));
    },
  };
  (globalThis as Record<string, unknown>).__setupTestHost = {
    host, connectionStatus: "connected", version: "BobFlight test", status: null,
    refreshStatus: async () => { stats.refreshCalls++; }, pollAfterConnect: async () => {}, setLastError: () => {}, postFlashGate: false,
  };
  const root: Root = createRoot(container as never);
  flushSync(() => root.render(o.page === "power" ? <PowerBatteryPage /> : <ReceiverPage />));
  return { sent, root, stats, mock, value: () => value };
}
async function done(r: { root: Root; mock: MockBobFlightHost }) { flushSync(() => r.root.unmount()); await r.mock.disconnect(); }

await test("pre-N9 firmware (N7 scope): CRSF telemetry honestly disabled, no get crsf_telemetry, diagnostics keep working", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N7 });
  assert.ok(await waitFor(() => !!byTestId("crsf-telemetry-unsupported")), text());
  assert.ok(text().includes("Requires newer firmware with CRSF telemetry"));
  await sleep(300);
  assert.equal(r.sent.filter((c) => /crsf_telemetry/.test(c)).length, 0, r.sent.join(","));
  assert.equal(button("Save CRSF telemetry"), undefined);
  assert.equal(byTestId("crsf-telemetry"), undefined);
  assert.ok(await waitFor(() => r.sent.includes("receiver")), "receiver diagnostics still polled");
  assert.ok(text().includes("link quality"), "footer keeps RSSI/LQ honest");
  await done(r);
});

await test("N9 firmware: toggle loaded (default 1), live counters from receiver report, Save disabled until dirty", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N9 });
  assert.ok(await waitFor(() => !!byTestId("crsf-telemetry") && !!button("Save CRSF telemetry")), text());
  assert.ok(r.sent.includes("get crsf_telemetry"));
  assert.equal(checkbox().checked, true);
  assert.ok(isDisabled(button("Save CRSF telemetry")!), "not dirty");
  assert.ok(await waitFor(() => visibleText(byTestId("crsf-telemetry-counters")).replace(/\s+/g, " ").includes("Telemetry frames sent: 42") && visibleText(byTestId("crsf-telemetry-counters")).replace(/\s+/g, " ").includes("Telemetry TX errors: 3")), visibleText(byTestId("crsf-telemetry-counters")).replace(/\s+/g, " "));
  toggle();
  assert.equal(checkbox().checked, false);
  assert.ok(!isDisabled(button("Save CRSF telemetry")!), "dirty enables Save");
  await done(r);
});

await test("N9 verified Save: set + save + readback, refreshStatus() runs", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N9 });
  assert.ok(await waitFor(() => !!button("Save CRSF telemetry")), text());
  toggle();
  const before = r.stats.refreshCalls;
  click("Save CRSF telemetry");
  assert.ok(await waitFor(() => text().includes("CRSF telemetry saved to controller flash and verified.")), text());
  const i = r.sent.indexOf("set crsf_telemetry 0");
  assert.ok(i >= 0 && r.sent[i + 1] === "save", r.sent.join(","));
  assert.equal(r.value(), "0");
  assert.ok(await waitFor(() => r.stats.refreshCalls > before), "refreshStatus after verified Save");
  assert.ok(await waitFor(() => isDisabled(button("Save CRSF telemetry")!)), "Save disabled after save");
  await done(r);
});

await test("N9 failed Save (refused set): reply shown, no save, no refreshStatus(), Save blocked until reload", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N9, refuse: { "set crsf_telemetry 0": "set failed: armed\r\n" } });
  assert.ok(await waitFor(() => !!button("Save CRSF telemetry")), text());
  toggle();
  const before = r.stats.refreshCalls;
  click("Save CRSF telemetry");
  assert.ok(await waitFor(() => !!byTestId("crsf-telemetry-error") && visibleText(byTestId("crsf-telemetry-error")).includes("set failed: armed")), text());
  await sleep(200);
  assert.ok(!r.sent.includes("save"), "no save after refused set");
  assert.equal(r.stats.refreshCalls, before, "no refreshStatus after failed Save");
  assert.ok(isDisabled(button("Save CRSF telemetry")!), "blocked until reload");
  await done(r);
});

await test("N9 failed Save (save not verified): no refreshStatus()", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N9, saveReply: "save failed: storage_io" });
  assert.ok(await waitFor(() => !!button("Save CRSF telemetry")), text());
  toggle();
  const before = r.stats.refreshCalls;
  click("Save CRSF telemetry");
  assert.ok(await waitFor(() => !!byTestId("crsf-telemetry-error") && visibleText(byTestId("crsf-telemetry-error")).includes("save failed: storage_io")), text());
  await sleep(200);
  assert.equal(r.stats.refreshCalls, before, "no refreshStatus after failed Save");
  assert.ok(!text().includes("CRSF telemetry saved to controller flash and verified."));
  await done(r);
});

await test("armed controller locks Save CRSF telemetry", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N9, armed: true });
  assert.ok(await waitFor(() => !!button("Save CRSF telemetry")), text());
  toggle();
  assert.ok(isDisabled(button("Save CRSF telemetry")!), "armed disables Save");
  assert.ok(text().includes("Disarm to change CRSF telemetry."));
  await done(r);
});

await test("Power & Battery: read-only CRSF Battery note only on N9 firmware", async () => {
  const n9 = await mount({ scope: STORAGE_SCOPE_V14_N9, page: "power" });
  assert.ok(await waitFor(() => !!byTestId("power-crsf-telemetry-note")), text());
  assert.ok(visibleText(byTestId("power-crsf-telemetry-note")).includes("CRSF Battery (0x08)"));
  await done(n9);
  const pre = await mount({ scope: STORAGE_SCOPE_V14_N7, page: "power" });
  await sleep(400);
  assert.ok(!byTestId("power-crsf-telemetry-note"), "no note on pre-N9");
  assert.equal(pre.sent.filter((c) => /crsf_telemetry/.test(c)).length, 0);
  await done(pre);
});

await test("backup restore with set crsf_telemetry 0 reloads the CRSF telemetry toggle (1 -> 0), Save stays disabled", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N9 });
  assert.ok(await waitFor(() => !!byTestId("crsf-telemetry") && !!button("Save CRSF telemetry")), text());
  assert.equal(checkbox().checked, true);
  const version = String(await r.mock.sendCommand("version" as CliCommand));
  const board = (/board_id:\s*(\S+)/.exec(version) ?? [])[1] ?? "mock-board";
  const backup = ["# bobflight_config: 1", "# schema: 14", "# board: " + board, "# firmware: 0.2.0", "# kind: dump", "# mode_count: 8",
    "# scope: " + STORAGE_SCOPE_V14_N9, "# excludes: gyro_calibration", "# accel_calibrated: no", "# accel_bias: 0 0 0", "# accel_scale: 1 1 1",
    "# accel_storage: not-calibrated", "# calibration_restore: metadata-only-recalibrate-if-flash-lost", "set crsf_telemetry 0", "# config_end: 1", ""].join("\n");
  const input = byTestId("backup-restore-file");
  assert.ok(input, "file picker");
  const file = { name: "n9-backup.txt", text: async () => backup };
  flushSync(() => reactProps(input).onChange({ target: { files: [file] }, currentTarget: { files: [file] } }));
  assert.ok(await waitFor(() => !!byTestId("backup-restore-preview")), text());
  await sleep(300);
  const apply = button("Apply backup to RAM")!;
  assert.ok(apply && !isDisabled(apply), "Apply enabled: " + text().slice(0, 600));
  flushSync(() => reactProps(apply).onClick({}));
  assert.ok(await waitFor(() => /Applied .* RAM only/.test(text()), 8000), text());
  assert.ok(r.sent.includes("<backup> set crsf_telemetry 0"), r.sent.join(","));
  assert.equal(r.value(), "0");
  assert.ok(await waitFor(() => !!byTestId("crsf-telemetry") && !checkbox().checked, 4000), "toggle follows restored crsf_telemetry 0");
  assert.ok(isDisabled(button("Save CRSF telemetry")!), "Save disabled when clean after restore");
  await done(r);
});

console.log("PASS N9 CRSF telemetry section: " + passed + "/8");
process.exit(0);
