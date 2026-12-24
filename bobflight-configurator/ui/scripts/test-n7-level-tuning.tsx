/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * N7 Angle & Horizon section on the PID tab (fakeDom harness, useHost stubbed):
 *  - pre-N7 firmware (N6 scope ...,modes_aux): honestly disabled, none of the four N7 gets sent, PID still works;
 *  - N7 firmware: four controls loaded, client-side bounds (integers; strength 1..10), dirty-gated Save;
 *  - verified Save writes changed keys + save, reads back, calls refreshStatus (F2);
 *  - failed Save (refused set / unverified save) shows the reply and does NOT call refreshStatus;
 *  - armed controller locks the section Save.
 */
import assert from "node:assert/strict";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { PidPage } from "../src/pages/PidPage";
import { STORAGE_SCOPE_V14_N6, STORAGE_SCOPE_V14_N7 } from "../../protocol/src/storage";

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
const click = (label: string) => flushSync(() => reactProps(button(label)!).onClick({}));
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

const KEYS = ["angle_limit_deg", "angle_strength", "angle_max_rate_dps", "horizon_transition_pct"];
const PID: Record<string, string> = { pid_roll_p: "0.002", pid_roll_i: "0.001", pid_roll_d: "0.00005", pid_pitch_p: "0.002", pid_pitch_i: "0.001", pid_pitch_d: "0.00005", pid_yaw_p: "0.002", pid_yaw_i: "0.001", pid_yaw_d: "0", min_throttle: "0.05", airmode: "0" };
interface Fc { scope: string; armed?: boolean; values: Record<string, string>; refuse?: Record<string, string>; saveReply?: string }
function storageReply(fc: Fc) {
  return ["storage_api: 1", "backend: flash", "schema: 14", "state: saved", "dirty: 0", "generation: 2", "last_error: none", "scope: " + fc.scope,
    "armed: " + (fc.armed ? 1 : 0), "bench_active: 0", "calibration_active: 0", "flight_enabled: 1", "accel_cal_saved: no", "stored_schema: 14", "storage_end: 1", ""].join("\r\n");
}
async function mount(fc: Fc) {
  const sent: string[] = [];
  const stats = { refreshCalls: 0 };
  const host = {
    getConnectionStatus: () => "connected",
    connect: async () => {},
    sendCommand: async (cmd: string) => {
      sent.push(cmd);
      if (cmd === "storage") return storageReply(fc);
      let m = /^get (\w+)$/.exec(cmd);
      if (m) {
        if (KEYS.includes(m[1])) return fc.scope.includes("level_tuning") ? m[1] + "=" + fc.values[m[1]] + "\r\n" : "unknown key\r\n";
        if (m[1] in PID) return m[1] + "=" + PID[m[1]] + "\r\n";
        return "unknown key\r\n";
      }
      m = /^set (\w+) (\S+)$/.exec(cmd);
      if (m) {
        if (fc.refuse?.[cmd]) return fc.refuse[cmd];
        if (KEYS.includes(m[1])) { fc.values[m[1]] = m[2]; return "ok " + m[1] + "=" + m[2] + "\r\n"; }
        if (m[1] in PID) { PID[m[1]] = m[2]; return "ok " + m[1] + "=" + m[2] + "\r\n"; }
        return "unknown key\r\n";
      }
      if (cmd === "save") return (fc.saveReply ?? "saved: flash verified") + "\r\n";
      if (cmd.startsWith("defaults")) return "unknown command\r\n";
      return "unknown — try help\r\n";
    },
    getAllSettings: async () => { sent.push("<getAllSettings>"); return { ...PID }; },
    getSetting: async (k: string) => ({ key: k, value: PID[k] }),
    setSetting: async (k: string, v: string) => { sent.push("set " + k + " " + v); PID[k] = String(v); return "ok " + k + "=" + v; },
    saveSettings: async () => { sent.push("save"); return fc.saveReply ?? "saved: flash verified"; },
  };
  (globalThis as Record<string, unknown>).__setupTestHost = {
    host, connectionStatus: "connected", status: {}, postFlashGate: false,
    refreshStatus: async () => { stats.refreshCalls++; }, setLastError: () => {},
  };
  const root: Root = createRoot(container as never);
  flushSync(() => root.render(<PidPage />));
  return { sent, root, stats };
}
const defaults = () => ({ angle_limit_deg: "25", angle_strength: "4", angle_max_rate_dps: "200", horizon_transition_pct: "10" });
const n7Gets = (sent: string[]) => sent.filter((c) => KEYS.some((k) => c === "get " + k));

await test("pre-N7 firmware (N6 scope): Angle & Horizon honestly disabled, no N7 gets, PID loads", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N6, values: defaults() });
  assert.ok(await waitFor(() => text().includes("Requires newer firmware with Angle/Horizon tuning")), text());
  assert.ok(await waitFor(() => field("pid_roll_p").value === "0.002"), "PID loaded");
  assert.equal(n7Gets(r.sent).length, 0, r.sent.join(","));
  assert.equal(button("Save Angle & Horizon"), undefined);
  for (const k of KEYS) assert.equal(container.findAll((e) => e.getAttribute("id") === k).length, 0, k + " not rendered");
  assert.ok(text().includes("PID, AirMode and Min throttle keep working"));
  assert.ok(container.findAll((e) => e.getAttribute("id") === "airmode").length === 1 && container.findAll((e) => e.getAttribute("id") === "min_throttle").length === 1);
  flushSync(() => r.root.unmount());
});

await test("N7 firmware: loads four controls, validates bounds, dirty-gated Save", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N7, values: defaults() });
  assert.ok(await waitFor(() => !!button("Save Angle & Horizon") && field("angle_limit_deg").value === "25"), text());
  for (const k of KEYS) assert.equal(field(k).value, defaults()[k as keyof ReturnType<typeof defaults>], k);
  assert.equal(field("angle_strength").getAttribute("step"), "0.5");
  assert.equal(n7Gets(r.sent).length, 4, r.sent.join(","));
  assert.ok(text().includes("defaults pid resets the inner-loop PID and Flight readiness keys only (not Angle & Horizon)"));
  assert.ok(isDisabled(button("Save Angle & Horizon")!), "Save disabled until dirty");
  setValue("angle_limit_deg", "66");
  assert.ok(text().includes("Enter whole numbers within range"), text());
  assert.ok(isDisabled(button("Save Angle & Horizon")!), "out of range blocks Save");
  setValue("angle_limit_deg", "30.5");
  assert.ok(isDisabled(button("Save Angle & Horizon")!), "non-integer limit blocks Save");
  setValue("angle_limit_deg", "30");
  setValue("angle_strength", "10.5");
  assert.ok(isDisabled(button("Save Angle & Horizon")!), "strength > 10 blocks Save");
  setValue("angle_strength", "6.5");
  setValue("horizon_transition_pct", "91");
  assert.ok(isDisabled(button("Save Angle & Horizon")!), "pct > 90 blocks Save");
  setValue("horizon_transition_pct", "0");
  setValue("angle_max_rate_dps", "49");
  assert.ok(isDisabled(button("Save Angle & Horizon")!), "rate < 50 blocks Save");
  setValue("angle_max_rate_dps", "350");
  assert.ok(!isDisabled(button("Save Angle & Horizon")!), "valid dirty draft enables Save");
  flushSync(() => r.root.unmount());
});

await test("N7 verified Save: changed keys + save, readback, refreshStatus() runs", async () => {
  const fc: Fc = { scope: STORAGE_SCOPE_V14_N7, values: defaults() };
  const r = await mount(fc);
  assert.ok(await waitFor(() => !!button("Save Angle & Horizon") && field("angle_limit_deg").value === "25"), text());
  setValue("angle_limit_deg", "45");
  setValue("angle_strength", "6.5");
  const before = r.stats.refreshCalls;
  click("Save Angle & Horizon");
  assert.ok(await waitFor(() => text().includes("Angle & Horizon saved to controller flash and verified.")), text());
  assert.deepEqual(r.sent.filter((c) => c.startsWith("set ") || c === "save"), ["set angle_limit_deg 45", "set angle_strength 6.5", "save"]);
  assert.equal(fc.values.angle_limit_deg, "45");
  assert.ok(await waitFor(() => r.stats.refreshCalls > before), "refreshStatus after verified Save");
  assert.ok(await waitFor(() => isDisabled(button("Save Angle & Horizon")!)), "Save disabled again after save");
  flushSync(() => r.root.unmount());
});

await test("N7 failed Save (refused set): reply shown, no save, no refreshStatus()", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N7, values: defaults(), refuse: { "set angle_limit_deg 45": "set failed: armed\r\n" } });
  assert.ok(await waitFor(() => !!button("Save Angle & Horizon") && field("angle_limit_deg").value === "25"), text());
  setValue("angle_limit_deg", "45");
  const before = r.stats.refreshCalls;
  click("Save Angle & Horizon");
  assert.ok(await waitFor(() => text().includes("set failed: armed")), text());
  await sleep(200);
  assert.ok(!r.sent.includes("save"), "no save after refused set");
  assert.equal(r.stats.refreshCalls, before, "no refreshStatus after failed Save");
  flushSync(() => r.root.unmount());
});

await test("N7 failed Save (save not verified): no refreshStatus()", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N7, values: defaults(), saveReply: "save failed: storage_io" });
  assert.ok(await waitFor(() => !!button("Save Angle & Horizon") && field("angle_limit_deg").value === "25"), text());
  setValue("horizon_transition_pct", "30");
  const before = r.stats.refreshCalls;
  click("Save Angle & Horizon");
  assert.ok(await waitFor(() => text().includes("save failed: storage_io")), text());
  await sleep(200);
  assert.equal(r.stats.refreshCalls, before, "no refreshStatus after failed Save");
  assert.ok(!text().includes("Angle & Horizon saved to controller flash and verified."));
  flushSync(() => r.root.unmount());
});

await test("armed controller locks Save Angle & Horizon", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N7, values: defaults(), armed: true });
  assert.ok(await waitFor(() => !!button("Save Angle & Horizon") && field("angle_limit_deg").value === "25"), text());
  setValue("angle_limit_deg", "40");
  assert.ok(isDisabled(button("Save Angle & Horizon")!), "armed disables Save");
  assert.ok(text().includes("Disarm to change Angle & Horizon settings"));
  flushSync(() => r.root.unmount());
});

console.log("PASS N7 Angle & Horizon section: " + passed + "/6");
