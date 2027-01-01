/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * F4 + N5 + AirMode warning on the PID page (fakeDom harness, real host adapter
 * with CommandGate, client and MockSerial):
 *  - Min throttle label/bounds are 0.01..0.2; 0 and 0.009 are invalid, the
 *    binary32 %.9g spellings 0.00999999978 / 0.200000003 are valid;
 *  - AirMode on: airmode-warning shown, high-idle-warning hidden;
 *  - AirMode off + min_throttle > 0.10: high-idle-warning shown;
 *  - AirMode off + min_throttle <= 0.10: neither warning;
 *  - invalid min_throttle hides the high-idle warning;
 *  - neither warning blocks Save.
 */
import assert from "node:assert/strict";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { PidPage } from "../src/pages/PidPage";
import { createHost } from "../src/protocol/createHost";
import type { BobFlightHost } from "../src/protocol/types";
import { STORAGE_SCOPE_V14, type BobFlightCliClient, type MockSerial } from "@bobflight/protocol";

const { container } = installFakeDom();
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, ms = 8000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(10); }
  return pred();
}
const isEl = (n: unknown): n is FakeElement => !!n && (n as FakeElement).nodeType === 1;
function visibleText(n: FakeElement): string {
  if (n.hasAttribute("hidden")) return "";
  return n.childNodes.map((c) => (isEl(c) ? visibleText(c) : c.textContent)).join("");
}
const pageText = () => visibleText(container);
const isDisabled = (e: FakeElement) => e.disabled || e.hasAttribute("disabled");
function reactProps(e: FakeElement): Record<string, (ev: unknown) => void> {
  const k = Object.keys(e).find((x) => x.startsWith("__reactProps$"));
  assert.ok(k, "React props on the node");
  return (e as unknown as Record<string, Record<string, (ev: unknown) => void>>)[k];
}
function input(id: string): FakeElement {
  const el = container.findAll((e) => e.tagName === "INPUT" && e.getAttribute("id") === id)[0];
  assert.ok(el, "input #" + id + "; text: " + pageText().slice(0, 240));
  return el;
}
function button(label: string): FakeElement {
  const b = container.findAll((e) => e.tagName === "BUTTON" && visibleText(e).trim() === label)[0];
  assert.ok(b, "button " + label);
  return b;
}
function typeInto(id: string, value: string) {
  flushSync(() => reactProps(input(id)).onChange({ target: { value, checked: false } }));
}
function setAirmode(on: boolean) {
  flushSync(() => reactProps(input("airmode")).onChange({ target: { checked: on, value: "on" } }));
}
const has = (id: string) => container.findAll((e) => e.getAttribute("data-testid") === id).length > 0;
let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try { await fn(); } catch (e) { console.log("FAIL " + name); throw e; }
  passed++; console.log("PASS " + name);
}

function storageReply(): string {
  return ["storage_api: 1", "backend: flash", "schema: 14", "state: saved", "dirty: 0", "generation: 2",
    "last_error: none", "scope: " + STORAGE_SCOPE_V14, "armed: 0", "bench_active: 0", "calibration_active: 0", "flight_enabled: 0", "accel_cal_saved: no", "stored_schema: 14", "storage_end: 1"]
    .map((l) => l + "\r\n").join("");
}
async function rig(minThrottle: string, airmode: string) {
  const host = createHost("mock");
  await host.connect({ path: "mock://bobflight", baudRate: 115200, transport: "mock" });
  const client = (host as unknown as { getClient(): BobFlightCliClient }).getClient();
  const port = (client as unknown as { port: MockSerial }).port;
  const write = port.write.bind(port);
  (port as unknown as { write: (d: string | Buffer) => boolean }).write = (data) => {
    const line = String(data).trim();
    if (line === "storage") { setTimeout(() => port.emit("data", Buffer.from(storageReply())), 1); return true; }
    return write(data);
  };
  await host.setSetting("min_throttle", minThrottle);
  await host.setSetting("airmode", airmode);
  (globalThis as Record<string, unknown>).__setupTestHost = {
    host, connectionStatus: "connected", postFlashGate: false, version: "BobFlight test", status: null,
    refreshStatus: async () => {}, pollAfterConnect: async () => {}, setLastError: () => {},
  };
  const root: Root = createRoot(container as never);
  flushSync(() => root.render(<PidPage />));
  assert.ok(await waitFor(() => !isDisabled(button("Defaults…")) && input("min_throttle").value === String(Number(minThrottle))),
    "PID page loaded; text: " + pageText().slice(0, 300));
  return { host, client, done: async () => { flushSync(() => root.unmount()); await host.disconnect(); } };
}

await test("label and bounds are 0.01..0.2; defaults hide both warnings", async () => {
  const r = await rig("0.05", "0");
  const label = container.findAll((e) => e.tagName === "LABEL" && e.getAttribute("for") === "min_throttle")[0];
  assert.ok(label && visibleText(label).includes("Min throttle (motor idle after arming) 0.01..0.2"), "label: " + (label && visibleText(label)));
  assert.equal(input("min_throttle").getAttribute("min"), "0.01");
  assert.equal(input("min_throttle").getAttribute("max"), "0.2");
  assert.ok(pageText().includes("While armed, motors keep spinning at or above the Min throttle idle; disarmed motors stay at 0."));
  assert.ok(pageText().includes("With AirMode off, P and D still run at low throttle and only the I-term is zeroed."));
  assert.ok(!has("airmode-warning") && !has("high-idle-warning"));
  await r.done();
});

await test("AirMode on shows the AirMode warning and hides the high-idle warning", async () => {
  const r = await rig("0.15", "1");
  assert.ok(has("airmode-warning"));
  assert.ok(!has("high-idle-warning"));
  const w = container.findAll((e) => e.getAttribute("data-testid") === "airmode-warning")[0];
  assert.ok(/Remove props/.test(visibleText(w)) && /disarm immediately after landing/.test(visibleText(w)));
  typeInto("pid_roll_p", "300");
  assert.ok(await waitFor(() => !isDisabled(button("Save"))), "AirMode warning does not block Save");
  setAirmode(false);
  assert.ok(!has("airmode-warning") && has("high-idle-warning"), "turning AirMode off at 0.15 shows high idle");
  await r.done();
});

await test("AirMode off with min_throttle > 0.10 shows the high-idle warning; <= 0.10 hides both", async () => {
  const r = await rig("0.05", "0");
  typeInto("min_throttle", "0.15");
  assert.ok(has("high-idle-warning") && !has("airmode-warning"));
  assert.ok(await waitFor(() => !isDisabled(button("Save"))), "high-idle warning does not block Save");
  typeInto("min_throttle", "0.1");
  assert.ok(!has("high-idle-warning") && !has("airmode-warning"), "0.10 is not high idle");
  typeInto("min_throttle", "0.10001");
  assert.ok(has("high-idle-warning"));
  typeInto("min_throttle", "0.2");
  assert.ok(has("high-idle-warning"));
  typeInto("min_throttle", "0.200000003");
  assert.ok(has("high-idle-warning"), "binary32 0.2f spelling is valid and high idle");
  assert.notEqual(input("min_throttle").getAttribute("aria-invalid"), "true");
  await r.done();
});

await test("F4 bounds: 0 and 0.009 invalid, 0.00999999978 valid; invalid min_throttle hides high-idle warning", async () => {
  const r = await rig("0.15", "0");
  assert.ok(has("high-idle-warning"));
  for (const bad of ["0", "0.009", "0.0099", "0.21", "-0.01"]) {
    typeInto("min_throttle", bad);
    assert.equal(input("min_throttle").getAttribute("aria-invalid"), "true", "invalid " + bad);
    assert.ok(!has("high-idle-warning"), "invalid " + bad + " hides high-idle warning");
    assert.ok(isDisabled(button("Save")), "invalid " + bad + " disables Save");
  }
  typeInto("min_throttle", "0.00999999978");
  assert.notEqual(input("min_throttle").getAttribute("aria-invalid"), "true", "binary32 0.01f spelling valid");
  assert.ok(!has("high-idle-warning"));
  await r.done();
});

console.log("PASS F4/N5 PID page: " + passed + "/4 (0.01..0.2 bounds, AirMode and high-idle warnings, warnings never block Save)");
