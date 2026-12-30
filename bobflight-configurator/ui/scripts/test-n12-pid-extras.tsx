/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * N12 PID extras section on the PID tab (fakeDom harness, useHost stubbed):
 *  - pre-N12 firmware (N9 scope ...,crsf_telemetry): honestly disabled, none of the seven N12 gets sent, PID still works;
 *  - N12 firmware: seven controls loaded, client-side bounds (binary32 [0, 0.02] floats; strict integers; 0|1), dirty-gated Save;
 *  - verified Save writes changed keys + save, reads back, calls refreshStatus (F2);
 *  - failed Save (refused set / unverified save) shows the reply and does NOT call refreshStatus;
 *  - armed controller locks the section Save;
 *  - backup restore: restored values are re-read when the PID page reloads its storage snapshot
 *    (PidPage has no backup panel of its own; restore happens on the Storage tab / other tabs).
 */
import assert from "node:assert/strict";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { PidPage } from "../src/pages/PidPage";
import { STORAGE_SCOPE_V14_N9, STORAGE_SCOPE_V14_N12 } from "../../protocol/src/storage";
import { createHostWithTransport } from "../src/protocol/createHost";
import { MockStorageFirmware, StorageSimTransportFactory } from "../../protocol/src/storage-sim";
import { pidExtrasDraftValid } from "../src/components/PidExtrasSection";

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
  const f = container.findAll((e) => e.getAttribute("aria-label") === id)[0];
  assert.ok(f, "field " + id);
  return f;
}
function reactProps(e: FakeElement): Record<string, (ev: unknown) => void> {
  const k = Object.keys(e).find((x) => x.startsWith("__reactProps$"));
  assert.ok(k, "React props");
  return (e as unknown as Record<string, Record<string, (ev: unknown) => void>>)[k];
}
function setValue(id: string, value: string) { flushSync(() => reactProps(field(id)).onChange({ target: { value } })); }
function setChecked(checked: boolean) { flushSync(() => reactProps(field("iterm_relax")).onChange({ target: { checked } })); }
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

const KEYS = ["pid_roll_f", "pid_pitch_f", "pid_yaw_f", "tpa_rate", "tpa_breakpoint", "iterm_relax", "iterm_relax_cutoff_hz"];
const NUM = KEYS.filter((k) => k !== "iterm_relax");
const PID: Record<string, string> = { pid_roll_p: "0.002", pid_roll_i: "0.001", pid_roll_d: "0.00005", pid_pitch_p: "0.002", pid_pitch_i: "0.001", pid_pitch_d: "0.00005", pid_yaw_p: "0.002", pid_yaw_i: "0.001", pid_yaw_d: "0", min_throttle: "0.05", airmode: "0" };
const N7: Record<string, string> = { angle_limit_deg: "25", angle_strength: "4", angle_max_rate_dps: "200", horizon_transition_pct: "10" };
interface Fc { scope: string; armed?: boolean; values: Record<string, string>; refuse?: Record<string, string>; saveReply?: string; generation?: number }
function storageReply(fc: Fc) {
  return ["storage_api: 1", "backend: flash", "schema: 14", "state: saved", "dirty: 0", "generation: " + (fc.generation ?? 2), "last_error: none", "scope: " + fc.scope,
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
        if (KEYS.includes(m[1])) return fc.scope.split(",").includes("pid_extras") ? m[1] + "=" + fc.values[m[1]] + "\r\n" : "unknown key\r\n";
        if (m[1] in N7) return m[1] + "=" + N7[m[1]] + "\r\n";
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
  return { sent, root, stats, fc };
}
const defaults = () => ({ pid_roll_f: "0", pid_pitch_f: "0", pid_yaw_f: "0", tpa_rate: "0", tpa_breakpoint: "65", iterm_relax: "0", iterm_relax_cutoff_hz: "15" });
const n12Gets = (sent: string[]) => sent.filter((c) => KEYS.some((k) => c === "get " + k));


await test("pre-N12 firmware (N9 scope): PID extras honestly disabled, no N12 gets, PID loads", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N9, values: defaults() });
  assert.ok(await waitFor(() => text().includes("Requires newer firmware with PID extras")), text());
  assert.ok(await waitFor(() => container.findAll((e) => e.getAttribute("id") === "pid_roll_p")[0]?.value === "0.002"), "PID loaded");
  assert.equal(n12Gets(r.sent).length, 0, r.sent.join(","));
  assert.equal(r.sent.filter((c) => KEYS.some((k) => c.includes(k))).length, 0, "no N12 command at all: " + r.sent.join(","));
  assert.equal(button("Save PID extras"), undefined);
  for (const k of KEYS) assert.equal(container.findAll((e) => e.getAttribute("aria-label") === k).length, 0, k + " not rendered");
  assert.ok(container.findAll((e) => e.getAttribute("data-testid") === "pid-extras-unsupported").length === 1);
  assert.ok(text().includes("PID, AirMode, Min throttle and Angle & Horizon keep working"));
  flushSync(() => r.root.unmount());
});

await test("PID header describes only main fields while extras have their own Save", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N12, values: defaults() });
  try {
    assert.ok(await waitFor(() => !!button("Save PID extras") && field("tpa_breakpoint").value === "65"), text());
    const before = [...r.sent];
    setValue("tpa_breakpoint", "70");
    assert.equal(field("tpa_breakpoint").value, "70");
    assert.ok(isDisabled(button("Save")!));
    assert.ok(!isDisabled(button("Save PID extras")!));
    assert.doesNotMatch(text(), /No local PID edits/);
    assert.match(text(), /Main PID fields unchanged/);
    assert.match(text(), /Each section with its own Save button tracks edits separately/);
    const roll = container.findAll(e => e.getAttribute("id") === "pid_roll_p")[0];
    const editRoll = (value: string) => flushSync(() => reactProps(roll).onChange({ target: { value } }));
    editRoll("0.003");
    assert.match(text(), /Main PID fields edited/);
    assert.ok(!isDisabled(button("Save")!));
    editRoll("0.002");
    assert.ok(isDisabled(button("Save")!));
    assert.match(text(), /Main PID fields unchanged/);
    assert.equal(field("tpa_breakpoint").value, "70");
    assert.deepEqual(r.sent, before);
  } finally {
    flushSync(() => r.root.unmount());
  }
});

await test("N12 firmware: loads seven controls, validates binary32/strict-integer bounds, dirty-gated Save", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N12, values: defaults() });
  assert.ok(await waitFor(() => !!button("Save PID extras") && field("tpa_breakpoint").value === "65"), text());
  for (const k of NUM) assert.equal(field(k).value, defaults()[k as keyof ReturnType<typeof defaults>], k);
  assert.equal((field("iterm_relax") as unknown as { checked: boolean }).checked, false);
  assert.equal(n12Gets(r.sent).length, 7, r.sent.join(","));
  assert.ok(text().includes("defaults pid resets the inner-loop P/I/D gains"), text());
  assert.ok(isDisabled(button("Save PID extras")!), "Save disabled until dirty");
  setValue("pid_roll_f", "0.03");
  assert.ok(container.findAll((e) => e.getAttribute("data-testid") === "pid-extras-invalid").length === 1, "0.03 invalid");
  assert.ok(isDisabled(button("Save PID extras")!), "pid_roll_f > 0.02 blocks Save");
  setValue("pid_roll_f", "-0.001");
  assert.ok(isDisabled(button("Save PID extras")!), "negative feedforward blocks Save");
  setValue("pid_roll_f", "0.02");
  setValue("tpa_rate", "76");
  assert.ok(isDisabled(button("Save PID extras")!), "tpa_rate 76 blocks Save");
  setValue("tpa_rate", "30.5");
  assert.ok(isDisabled(button("Save PID extras")!), "non-integer tpa_rate blocks Save");
  setValue("tpa_rate", "30");
  setValue("tpa_breakpoint", "19");
  assert.ok(isDisabled(button("Save PID extras")!), "tpa_breakpoint 19 blocks Save");
  setValue("tpa_breakpoint", "96");
  assert.ok(isDisabled(button("Save PID extras")!), "tpa_breakpoint 96 blocks Save");
  setValue("tpa_breakpoint", "50");
  setValue("iterm_relax_cutoff_hz", "4");
  assert.ok(isDisabled(button("Save PID extras")!), "cutoff 4 blocks Save");
  setValue("iterm_relax_cutoff_hz", "51");
  assert.ok(isDisabled(button("Save PID extras")!), "cutoff 51 blocks Save");
  setValue("iterm_relax_cutoff_hz", "20");
  setChecked(true);
  assert.ok(!isDisabled(button("Save PID extras")!), "valid dirty draft enables Save");
  flushSync(() => r.root.unmount());
});

await test("N12 verified Save: changed keys + save, readback, refreshStatus() runs", async () => {
  const fc: Fc = { scope: STORAGE_SCOPE_V14_N12, values: defaults() };
  const r = await mount(fc);
  assert.ok(await waitFor(() => !!button("Save PID extras") && field("tpa_breakpoint").value === "65"), text());
  setValue("pid_pitch_f", "0.01");
  setValue("tpa_rate", "30");
  setChecked(true);
  const before = r.stats.refreshCalls;
  click("Save PID extras");
  assert.ok(await waitFor(() => text().includes("PID extras saved to controller flash and verified.")), text());
  assert.deepEqual(r.sent.filter((c) => c.startsWith("set ") || c === "save"), ["set pid_pitch_f 0.01", "set tpa_rate 30", "set iterm_relax 1", "save"]);
  assert.equal(fc.values.iterm_relax, "1");
  assert.ok(await waitFor(() => r.stats.refreshCalls > before), "refreshStatus after verified Save");
  assert.ok(await waitFor(() => isDisabled(button("Save PID extras")!)), "Save disabled again after save");
  flushSync(() => r.root.unmount());
});

await test("N12 failed Save (refused set): reply shown, no save, no refreshStatus()", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N12, values: defaults(), refuse: { "set tpa_rate 30": "set failed: armed\r\n" } });
  assert.ok(await waitFor(() => !!button("Save PID extras") && field("tpa_breakpoint").value === "65"), text());
  setValue("tpa_rate", "30");
  const before = r.stats.refreshCalls;
  click("Save PID extras");
  assert.ok(await waitFor(() => text().includes("set failed: armed")), text());
  await sleep(200);
  assert.ok(!r.sent.includes("save"), "no save after refused set");
  assert.equal(r.stats.refreshCalls, before, "no refreshStatus after failed Save");
  assert.ok(!text().includes("PID extras saved to controller flash and verified."));
  flushSync(() => r.root.unmount());
});

await test("N12 failed Save (save not verified): no refreshStatus()", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N12, values: defaults(), saveReply: "save failed: storage_io" });
  assert.ok(await waitFor(() => !!button("Save PID extras") && field("tpa_breakpoint").value === "65"), text());
  setValue("iterm_relax_cutoff_hz", "25");
  const before = r.stats.refreshCalls;
  click("Save PID extras");
  assert.ok(await waitFor(() => text().includes("save failed: storage_io")), text());
  await sleep(200);
  assert.equal(r.stats.refreshCalls, before, "no refreshStatus after failed Save");
  assert.ok(!text().includes("PID extras saved to controller flash and verified."));
  flushSync(() => r.root.unmount());
});

await test("armed controller locks Save PID extras", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N12, values: defaults(), armed: true });
  assert.ok(await waitFor(() => !!button("Save PID extras") && field("tpa_breakpoint").value === "65"), text());
  setValue("tpa_rate", "40");
  assert.ok(isDisabled(button("Save PID extras")!), "armed disables Save");
  assert.ok(text().includes("Disarm to change PID extras settings"));
  flushSync(() => r.root.unmount());
});

await test("backup restore reloads PID extras: restored values are re-read when the PID page reloads", async () => {
  const fc: Fc = { scope: STORAGE_SCOPE_V14_N12, values: { ...defaults(), pid_roll_f: "0.01", tpa_rate: "40", iterm_relax: "1" } };
  const r = await mount(fc);
  assert.ok(await waitFor(() => !!button("Save PID extras") && field("tpa_rate").value === "40"), text());
  assert.equal(field("pid_roll_f").value, "0.01");
  assert.equal((field("iterm_relax") as unknown as { checked: boolean }).checked, true);
  // A backup with the defaults is restored (RAM only) elsewhere; returning to / reloading the PID tab re-reads storage.
  Object.assign(fc.values, defaults());
  fc.generation = 3;
  const getsBefore = n12Gets(r.sent).length;
  flushSync(() => r.root.unmount());
  const root2: Root = createRoot(container as never);
  flushSync(() => root2.render(<PidPage />));
  assert.ok(await waitFor(() => !!button("Save PID extras") && field("tpa_rate").value === "0"), "restored TPA reloaded: " + text());
  assert.equal(field("pid_roll_f").value, "0", "restored feedforward reloaded");
  assert.equal((field("iterm_relax") as unknown as { checked: boolean }).checked, false, "restored iterm_relax reloaded");
  assert.ok(n12Gets(r.sent).length >= getsBefore + 7, "all seven N12 keys re-read after restore");
  flushSync(() => root2.unmount());
});

// QA PR #129 blocker 2: firmware %.9g spells feedforward <= 0.0001 with an exponent.
await test("exponent feedforward (4.99999987e-05) loads, is valid, and does not lock Save", async () => {
  for (const v of ["4.99999987e-05", "9.99999975e-05", "1e-2", "5E-5"]) assert.equal(pidExtrasDraftValid("pid_roll_f", v), true, v);
  for (const v of ["3e-2", "1e", "1e+", "e-05", "1e-5e-2", "-1e-05"]) assert.equal(pidExtrasDraftValid("pid_pitch_f", v), false, v);
  for (const k of ["tpa_rate", "tpa_breakpoint", "iterm_relax_cutoff_hz"]) assert.equal(pidExtrasDraftValid(k as never, "3e1"), false, k);
  const fc: Fc = { scope: STORAGE_SCOPE_V14_N12, values: { ...defaults(), pid_roll_f: "4.99999987e-05" } };
  const r = await mount(fc);
  assert.ok(await waitFor(() => !!button("Save PID extras") && field("pid_roll_f").value === "4.99999987e-05"), text());
  assert.equal(container.findAll((e) => e.getAttribute("data-testid") === "pid-extras-invalid").length, 0, "exponent value is not marked invalid");
  setValue("tpa_rate", "30");
  assert.ok(!isDisabled(button("Save PID extras")!), "Save for the other settings stays enabled");
  const before = r.stats.refreshCalls;
  click("Save PID extras");
  assert.ok(await waitFor(() => text().includes("PID extras saved to controller flash and verified.")), text());
  assert.deepEqual(r.sent.filter((c) => c.startsWith("set ") || c === "save"), ["set tpa_rate 30", "save"]);
  assert.ok(await waitFor(() => r.stats.refreshCalls > before), "refreshStatus after verified Save");
  assert.equal(field("pid_roll_f").value, "4.99999987e-05");
  assert.equal(container.findAll((e) => e.getAttribute("data-testid") === "pid-extras-invalid").length, 0);
  flushSync(() => r.root.unmount());
});

// QA PR #129 blocker 1: the real BobFlightCliClient allowlist (createHostWithTransport), not a stub host.
await test("real client (createHostWithTransport): PID extras loads, saves 0.00005 and reloads the exponent readback", async () => {
  const fw = new MockStorageFirmware({});
  const host = createHostWithTransport(new StorageSimTransportFactory(fw));
  await host.connect({ path: "sim://bobflight-storage", transport: "serial" });
  const stats = { refreshCalls: 0 };
  (globalThis as Record<string, unknown>).__setupTestHost = {
    host, connectionStatus: "connected", status: {}, postFlashGate: false,
    refreshStatus: async () => { stats.refreshCalls++; }, setLastError: () => {},
  };
  const root: Root = createRoot(container as never);
  flushSync(() => root.render(<PidPage />));
  assert.ok(await waitFor(() => !!button("Save PID extras") && field("tpa_breakpoint").value === "65", 8000), "section loaded through the real client: " + text());
  assert.ok(!text().includes("unsupported CLI command"), text());
  assert.equal(field("pid_roll_f").value, "0");
  setValue("pid_roll_f", "0.00005");
  setValue("tpa_rate", "30");
  assert.ok(!isDisabled(button("Save PID extras")!), "Save enabled");
  click("Save PID extras");
  assert.ok(await waitFor(() => text().includes("PID extras saved to controller flash and verified."), 8000), text());
  assert.ok(!text().includes("unsupported CLI command"), text());
  assert.equal((await host.sendCommand("get pid_roll_f" as never)).trim(), "pid_roll_f=4.99999987e-05");
  assert.ok(await waitFor(() => field("pid_roll_f").value === "4.99999987e-05"), "readback shows exponent spelling: " + field("pid_roll_f").value);
  assert.equal(container.findAll((e) => e.getAttribute("data-testid") === "pid-extras-invalid").length, 0, "exponent readback stays valid");
  setValue("tpa_breakpoint", "55");
  assert.ok(!isDisabled(button("Save PID extras")!), "Save not locked after verified Save of 0.00005");
  assert.ok(await waitFor(() => stats.refreshCalls > 0), "refreshStatus after verified Save");
  flushSync(() => root.unmount());
  await host.disconnect();
});


// P1 (QA PR #129 follow-up): swapping from an N12 board to a pre-N12 board while the PID
// tab stays open must not send a stale N12 get (which the old board answers "unknown key").
async function swapRig() {
  const sent: string[] = [];
  const state = { old: false, connected: true };
  const host = {
    getConnectionStatus: () => (state.connected ? "connected" : "disconnected"),
    connect: async () => {},
    sendCommand: async (cmd: string) => {
      sent.push(cmd);
      if (!state.connected) throw new Error("not connected");
      const scope = state.old ? STORAGE_SCOPE_V14_N9 : STORAGE_SCOPE_V14_N12;
      if (cmd === "storage") return storageReply({ scope, values: {} });
      const m = /^get (\w+)$/.exec(cmd);
      if (m) {
        if (KEYS.includes(m[1])) return state.old ? "unknown key\r\n" : m[1] + "=" + defaults()[m[1] as keyof ReturnType<typeof defaults>] + "\r\n";
        if (m[1] in N7) return m[1] + "=" + N7[m[1]] + "\r\n";
        if (m[1] in PID) return m[1] + "=" + PID[m[1]] + "\r\n";
        return "unknown key\r\n";
      }
      return "unknown — try help\r\n";
    },
    getAllSettings: async () => { sent.push("<getAllSettings>"); return { ...PID }; },
    getSetting: async (k: string) => ({ key: k, value: PID[k] }),
    setSetting: async (k: string, v: string) => "ok " + k + "=" + v,
    saveSettings: async () => "saved: flash verified",
  };
  const ctx: Record<string, unknown> = {
    host, connectionStatus: "connected", status: {}, postFlashGate: false,
    refreshStatus: async () => {}, setLastError: () => {},
  };
  (globalThis as Record<string, unknown>).__setupTestHost = ctx;
  const root: Root = createRoot(container as never);
  const rerender = () => flushSync(() => root.render(<PidPage />));
  rerender();
  return { sent, root, state, ctx, rerender };
}

await test("N12 -> pre-N12 board swap with the PID tab open sends no stale N12 get and shows no unknown key", async () => {
  const r = await swapRig();
  assert.ok(await waitFor(() => !!button("Save PID extras") && field("tpa_breakpoint").value === "65"), "N12 section loaded: " + text());
  r.state.connected = false; r.ctx.connectionStatus = "disconnected"; r.rerender();
  await sleep(50);
  const at = r.sent.length;
  r.state.old = true;
  r.state.connected = true; r.ctx.connectionStatus = "connected"; r.rerender();
  await sleep(800);
  const after = r.sent.slice(at);
  assert.equal(n12Gets(after).length, 0, "no N12 get after swap: " + after.join(","));
  assert.ok(!text().includes("unknown key"), "no unknown key flash: " + text());
  assert.equal(container.findAll((e) => e.getAttribute("data-testid") === "pid-extras-error").length, 0, text());
  assert.ok(container.findAll((e) => e.getAttribute("data-testid") === "pid-extras-unsupported").length === 1, "section honestly disabled: " + text());
  flushSync(() => r.root.unmount());
});

await test("N12 -> N12 reconnect with the PID tab open still reloads PID extras", async () => {
  const r = await swapRig();
  assert.ok(await waitFor(() => !!button("Save PID extras") && field("tpa_breakpoint").value === "65"), "N12 section loaded: " + text());
  r.state.connected = false; r.ctx.connectionStatus = "disconnected"; r.rerender();
  await sleep(50);
  const at = r.sent.length;
  r.state.connected = true; r.ctx.connectionStatus = "connected"; r.rerender();
  assert.ok(await waitFor(() => n12Gets(r.sent.slice(at)).length === 7, 4000), "seven N12 gets after N12 reconnect: " + r.sent.slice(at).join(","));
  assert.ok(await waitFor(() => !!button("Save PID extras") && field("tpa_breakpoint").value === "65"), text());
  flushSync(() => r.root.unmount());
});

console.log("PASS N12 PID extras section: " + passed + " tests");
