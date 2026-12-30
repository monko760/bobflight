/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * N8 Beeper page render test (fakeDom harness, useHost stubbed):
 *  - pre-N8 firmware (N4 scope ...,failsafe, no beacon): honest-disabled, no beacon get sent;
 *  - N8 firmware: tone select + RX lost / RX set toggles, dirty-gated Save, StoragePanel requiredScope beacon;
 *  - Test Beacon sends `beacon test <draftTone>`, shows the verbatim reply, 1 s cooldown, disabled for tone 0;
 *  - armed locks Save and Test; firmware refusal lines are shown verbatim; hardware buzzer honestly unavailable.
 */
import assert from "node:assert/strict";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { BeeperPage } from "../src/pages/BeeperPage";
import { STORAGE_SCOPE_V14_N4, STORAGE_SCOPE_V14_N8 } from "../../protocol/src/storage";

const { container } = installFakeDom();
const isEl = (n: unknown): n is FakeElement => !!n && (n as { nodeType?: number }).nodeType === 1;
function visibleText(n: FakeElement): string {
  if (n.hasAttribute("hidden")) return "";
  return n.childNodes.map((c) => (isEl(c) ? visibleText(c) : (c as unknown as { textContent: string }).textContent)).join("");
}
const text = () => visibleText(container as unknown as FakeElement);
const isDisabled = (e: FakeElement) => e.disabled || e.hasAttribute("disabled") || !!e.closest?.("fieldset[disabled]");
function button(label: string): FakeElement | undefined {
  return container.findAll((e) => e.tagName === "BUTTON" && visibleText(e).trim() === label)[0];
}
function field(id: string): FakeElement {
  const f = container.findAll((e) => e.getAttribute("id") === id)[0];
  assert.ok(f, "field " + id);
  return f;
}
function reactProps(e: FakeElement): Record<string, (ev: unknown) => void> {
  const k = Object.keys(e).find((x) => x.startsWith("__reactProps$"));
  assert.ok(k, "React props");
  return (e as unknown as Record<string, Record<string, (ev: unknown) => void>>)[k];
}
function setValue(id: string, value: string) { flushSync(() => reactProps(field(id)).onChange({ target: { value } })); }
function setChecked(id: string, checked: boolean) { flushSync(() => reactProps(field(id)).onChange({ target: { checked } })); }
const click = (label: string) => flushSync(() => reactProps(button(label)!).onClick({}));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, ms = 2500): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(10); }
  return pred();
}
let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try { await fn(); } catch (e) { console.log("FAIL " + name); throw e; }
  passed++; console.log("PASS " + name);
}

interface Fc { heldAt?: number; reason?: string; scope: string; armed?: boolean; values: Record<string, string>; refuse?: Record<string, string>; testReply?: string }
function storageReply(fc: Fc) {
  return ["storage_api: 1", "backend: flash", "schema: 14", "state: saved", "dirty: 0", "generation: 2", "last_error: none", "scope: " + fc.scope,
    "armed: " + (fc.armed ? 1 : 0), "bench_active: 0", "calibration_active: 0", "flight_enabled: 1", "accel_cal_saved: no", "stored_schema: 14", "storage_end: 1", ""].join("\r\n");
}
async function mount(fc: Fc) {
  const sent: string[] = [];
  const host = {
    getConnectionStatus: () => "connected",
    sendCommand: async (cmd: string) => {
      sent.push(cmd);
      if (cmd === "storage") return fc.heldAt === sent.filter(line => line === "storage").length
        ? storageReply(fc).replace("state: saved", "state: error").replace("last_error: none", "last_error: " + fc.reason)
        : storageReply(fc);
      let m = /^get (dshot_beacon_\w+)$/.exec(cmd);
      if (m) return fc.scope === STORAGE_SCOPE_V14_N8 ? m[1] + "=" + fc.values[m[1]] + "\r\n" : "unknown key\r\n";
      m = /^set (dshot_beacon_\w+) (\S+)$/.exec(cmd);
      if (m) {
        if (fc.refuse?.[cmd]) return fc.refuse[cmd];
        fc.values[m[1]] = m[2];
        return "ok " + m[1] + "=" + m[2] + "\r\n";
      }
      if (cmd === "save") return "saved: flash verified\r\n";
      if (cmd.startsWith("beacon")) return (fc.testReply ?? "ok: beacon tone " + cmd.split(" ")[2]) + "\r\n";
      return "unknown — try help\r\n";
    },
  };
  (globalThis as Record<string, unknown>).__setupTestHost = {
    host, connectionStatus: "connected", status: {}, postFlashGate: false,
    refreshStatus: async () => {}, setLastError: () => {},
  };
  const root: Root = createRoot(container as never);
  flushSync(() => root.render(<BeeperPage />));
  return { sent, root };
}
const defaults = () => ({ dshot_beacon_tone: "0", dshot_beacon_rx_lost: "0", dshot_beacon_rx_set: "0" });
const buzzerUnavailable = () => {
  assert.ok(container.findAll((e) => e.getAttribute("data-hardware-buzzer") === "unavailable").length === 1, "hardware buzzer section");
  assert.ok(text().includes("no hardware buzzer pin is defined"), text());
};

for (const reason of ["ambiguous_settings", "dshot_restore_failed", "invalid_uart", "control_mode_failed", "control_source_failed", "calibration_active"]) for (const heldAt of [1, 2]) {
  await test(reason + " on storage read " + heldAt + " disables independent Save", async () => {
    const r = await mount({ scope: STORAGE_SCOPE_V14_N8, values: defaults(), reason, heldAt });
    assert.ok(await waitFor(() => !!button("Save") && /Saved scope|Storage held/.test(text())));
    setChecked("dshot_beacon_rx_lost", true);
    assert.ok(text().includes("Unsaved beacon edits"));
    assert.ok(isDisabled(button("Save")!));
    assert.ok(isDisabled(button("Save to controller")!));
    assert.ok(r.sent.every(cmd => cmd === "storage" || cmd.startsWith("get ")));
    flushSync(() => r.root.unmount());
  });
}

await test("pre-N8 firmware (N4 scope without beacon): honest-disabled, no beacon reads, buzzer unavailable", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N4, values: defaults() });
  assert.ok(await waitFor(() => text().includes("does not advertise the DShot beacon")), text());
  assert.equal(button("Save"), undefined);
  assert.equal(button("Test Beacon"), undefined);
  assert.ok(!r.sent.some((c) => c.includes("beacon")), r.sent.join(","));
  buzzerUnavailable();
  flushSync(() => r.root.unmount());
});

// The panel defers its own storage read. "Saved scope" also appears in static help.
// Wait for the report and the parent eligibility update before staging edits.
async function waitForSaveEligibility() {
  assert.ok(await waitFor(() => text().includes("Saved scope:") &&
    text().includes("Save writes beacon edits to the controller.")), text());
}

await test("N8 firmware: load tone/toggles, dirty-gated Save writes changed keys + save, StoragePanel", async () => {
  const fc: Fc = { scope: STORAGE_SCOPE_V14_N8, values: defaults() };
  const r = await mount(fc);
  assert.ok(await waitFor(() => !!button("Save")), text());
  const opts = field("dshot_beacon_tone").findAll((e) => e.tagName === "OPTION").map((o) => visibleText(o));
  assert.deepEqual(opts, ["Off (0)", "Tone 1", "Tone 2", "Tone 3", "Tone 4", "Tone 5"]);
  assert.ok(text().includes("RX Lost Beacon") && text().includes("RX Set (AUX Switch) Beacon"));
  assert.ok(text().includes("assign the BEEPER switch to an AUX channel on the Modes tab"), "RX set N6 note points to Modes tab");
  assert.ok(text().includes("only while disarmed"), "RX lost note");
  assert.ok(text().includes("Props off"), "props-off note");
  assert.ok(await waitFor(() => text().includes("Saved scope")), "StoragePanel rendered");
  await waitForSaveEligibility();
  assert.ok(isDisabled(button("Save")!), "Save disabled until dirty");
  assert.ok(isDisabled(button("Test Beacon")!), "Test disabled for tone 0");
  setValue("dshot_beacon_tone", "3");
  setChecked("dshot_beacon_rx_lost", true);
  assert.ok(!isDisabled(button("Save")!));
  assert.ok(!isDisabled(button("Test Beacon")!), "Test uses draft tone");
  click("Save");
  assert.ok(await waitFor(() => r.sent.includes("save") && text().includes("saved: flash verified")), r.sent.join(",") + "\n" + text());
  assert.deepEqual(r.sent.filter((c) => c.startsWith("set ") || c === "save"), ["set dshot_beacon_tone 3", "set dshot_beacon_rx_lost 1", "save"]);
  assert.equal(fc.values.dshot_beacon_tone, "3");
  assert.ok(await waitFor(() => isDisabled(button("Save")!)), "Save disabled again after save");
  buzzerUnavailable();
  flushSync(() => r.root.unmount());
});

await test("Test Beacon: sends beacon test <draftTone>, shows verbatim reply, 1 s cooldown", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N8, values: { ...defaults(), dshot_beacon_tone: "2" } });
  assert.ok(await waitFor(() => !!button("Test Beacon")), text());
  assert.ok(!isDisabled(button("Test Beacon")!));
  setValue("dshot_beacon_tone", "4");
  click("Test Beacon");
  assert.ok(await waitFor(() => text().includes("ok: beacon tone 4")), text());
  assert.deepEqual(r.sent.filter((c) => c.startsWith("beacon")), ["beacon test 4"]);
  assert.ok(!r.sent.some((c) => c.startsWith("set ")), "Test does not save the draft");
  assert.ok(isDisabled(button("Test Beacon")!), "cooldown disables Test");
  await sleep(1100);
  assert.ok(await waitFor(() => !isDisabled(button("Test Beacon")!)), "Test re-enabled after cooldown");
  setValue("dshot_beacon_tone", "0");
  assert.ok(isDisabled(button("Test Beacon")!), "tone 0 disables Test");
  flushSync(() => r.root.unmount());
});

await test("Test Beacon firmware error shown verbatim", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N8, values: { ...defaults(), dshot_beacon_tone: "2" }, testReply: "error: beacon_cooldown" });
  assert.ok(await waitFor(() => !!button("Test Beacon")), text());
  click("Test Beacon");
  assert.ok(await waitFor(() => text().includes("error: beacon_cooldown")), text());
  flushSync(() => r.root.unmount());
});

await test("Save firmware refusal shown verbatim", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N8, values: defaults(), refuse: { "set dshot_beacon_rx_set 1": "set failed: armed\r\n" } });
  assert.ok(await waitFor(() => !!button("Save")), text());
  await waitForSaveEligibility();
  setChecked("dshot_beacon_rx_set", true);
  assert.ok(!isDisabled(button("Save")!), "Save enabled before simulated refusal");
  click("Save");
  assert.ok(await waitFor(() => text().includes("set failed: armed")), text());
  assert.deepEqual(r.sent.filter(cmd => cmd.startsWith("set ")), ["set dshot_beacon_rx_set 1"]);
  assert.ok(!r.sent.includes("save"), "no save after refused set");
  flushSync(() => r.root.unmount());
});

await test("armed controller locks Save and Test Beacon", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N8, values: { ...defaults(), dshot_beacon_tone: "2" }, armed: true });
  assert.ok(await waitFor(() => !!button("Save")), text());
  assert.ok(text().includes("Disarm to change beeper settings"));
  assert.ok(isDisabled(button("Save")!));
  assert.ok(isDisabled(button("Test Beacon")!));
  assert.ok(container.findAll((e) => e.tagName === "FIELDSET" && (e.disabled || e.hasAttribute("disabled"))).length === 1, "controls fieldset disabled while armed");
  assert.ok(!r.sent.some((c) => c.startsWith("set ") || c.startsWith("beacon")));
  flushSync(() => r.root.unmount());
});

console.log("PASS N8 Beeper page: " + passed + " tests");
