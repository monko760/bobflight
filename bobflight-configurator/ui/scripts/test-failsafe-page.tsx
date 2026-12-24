/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * N4 Failsafe page render test (fakeDom harness, useHost stubbed):
 *  - pre-N4 firmware (storage scope without failsafe): honest-disabled, no failsafe get sent;
 *  - N4 firmware (scope ...,failsafe): loads all four settings, edits, applies with the
 *    normalized 0.0..0.8 wire value and a % hint, shows <StoragePanel requiredScope="failsafe" />;
 *  - validation errors disable Apply; firmware refusal lines are shown; armed locks editing.
 */
import assert from "node:assert/strict";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { FailsafePage } from "../src/pages/FailsafePage";
import { STORAGE_SCOPE_V14_PRE_N4, STORAGE_SCOPE_V14_N4 } from "../../protocol/src/storage";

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
  assert.ok(f, `field ${id}`);
  return f;
}
function reactProps(e: FakeElement): Record<string, (ev: unknown) => void> {
  const k = Object.keys(e).find((x) => x.startsWith("__reactProps$"));
  assert.ok(k, "React props");
  return (e as unknown as Record<string, Record<string, (ev: unknown) => void>>)[k];
}
function setValue(id: string, value: string) {
  const f = field(id);
  flushSync(() => reactProps(f).onChange({ target: { value } }));
}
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

interface Fc { scope: string; armed?: boolean; values: Record<string, string>; refuse?: Record<string, string> }
function storageReply(fc: Fc) {
  return ["storage_api: 1", "backend: flash", "schema: 14", "state: saved", "dirty: 0", "generation: 2", "last_error: none", `scope: ${fc.scope}`,
    `armed: ${fc.armed ? 1 : 0}`, "bench_active: 0", "calibration_active: 0", "flight_enabled: 1", "accel_cal_saved: no", "stored_schema: 14", "storage_end: 1", ""].join("\r\n");
}
async function mount(fc: Fc) {
  const sent: string[] = [];
  const host = {
    getConnectionStatus: () => "connected",
    sendCommand: async (cmd: string) => {
      sent.push(cmd);
      if (cmd === "storage") return storageReply(fc);
      let m = /^get (failsafe_\w+)$/.exec(cmd);
      if (m) return fc.scope === STORAGE_SCOPE_V14_N4 ? `${m[1]}=${fc.values[m[1]]}\r\n` : "unknown key\r\n";
      m = /^set (failsafe_\w+) (\S+)$/.exec(cmd);
      if (m) {
        if (fc.armed) return "set failed: armed\r\n";
        if (fc.refuse?.[cmd]) return fc.refuse[cmd];
        fc.values[m[1]] = m[2];
        return `ok ${m[1]}=${m[2]}\r\n`;
      }
      if (cmd === "status") return "";
      return "unknown — try help\r\n";
    },
  };
  (globalThis as Record<string, unknown>).__setupTestHost = {
    host, connectionStatus: "connected", status: { failsafe: "ok" }, postFlashGate: false,
    refreshStatus: async () => {}, setLastError: () => {},
  };
  const root: Root = createRoot(container as never);
  flushSync(() => root.render(<FailsafePage />));
  return { sent, root, rerender: () => flushSync(() => root.render(<FailsafePage />)) };
}
const defaults = () => ({ failsafe_procedure: "drop", failsafe_delay_ms: "0", failsafe_off_delay_ms: "3000", failsafe_throttle: "0.35" });

await test("pre-N4 firmware: honest-disabled, no failsafe reads", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_PRE_N4, values: defaults() });
  assert.ok(await waitFor(() => text().includes("does not advertise failsafe settings")), text());
  assert.ok(text().includes("Disabled:"));
  assert.equal(button("Apply failsafe settings"), undefined);
  assert.ok(!r.sent.some((c) => c.includes("failsafe_")), r.sent.join(","));
  assert.ok(!text().includes("Saved scope"), "no StoragePanel on the disabled page");
  flushSync(() => r.root.unmount());
});

await test("N4 firmware: load, edit, apply normalized wire value, % hint, StoragePanel", async () => {
  const fc: Fc = { scope: STORAGE_SCOPE_V14_N4, values: defaults() };
  const r = await mount(fc);
  assert.ok(await waitFor(() => !!button("Apply failsafe settings")), text());
  const sel = field("failsafe_procedure");
  const selected = sel.findAll((e) => e.tagName === "OPTION" && (e.hasAttribute("selected") || e.getAttribute("value") === "drop"))[0];
  assert.ok(selected && selected.getAttribute("value") === "drop", "procedure shows drop");
  for (const k of ["failsafe_delay_ms", "failsafe_off_delay_ms", "failsafe_throttle"]) assert.equal(field(k).value ?? field(k).getAttribute("value"), (defaults() as Record<string, string>)[k], k);
  assert.ok(text().includes("= 35% throttle"), text());
  assert.ok(await waitFor(() => text().includes("Saved scope")), "StoragePanel rendered");
  assert.ok(text().includes("failsafe"), "scope lists failsafe");
  assert.ok(isDisabled(button("Apply failsafe settings")!), "Apply disabled until something changes");
  setValue("failsafe_procedure", "land");
  setValue("failsafe_delay_ms", "500");
  setValue("failsafe_throttle", "0.5");
  assert.ok(text().includes("= 50% throttle"), text());
  const apply = button("Apply failsafe settings")!;
  assert.ok(!isDisabled(apply));
  flushSync(() => reactProps(apply).onClick({}));
  assert.ok(await waitFor(() => r.sent.includes("set failsafe_throttle 0.5") && text().includes("Applied to controller RAM")), r.sent.join(",") + "\n" + text());
  assert.deepEqual(r.sent.filter((c) => c.startsWith("set ")), ["set failsafe_procedure land", "set failsafe_delay_ms 500", "set failsafe_throttle 0.5"]);
  assert.equal(fc.values.failsafe_procedure, "land");
  flushSync(() => r.root.unmount());
});

await test("validation: out-of-range and hold disable Apply and show the problem", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N4, values: defaults() });
  assert.ok(await waitFor(() => !!button("Apply failsafe settings")), text());
  setValue("failsafe_throttle", "0.9");
  assert.ok(text().includes("failsafe_throttle must be normalized 0.0..0.8."));
  assert.ok(isDisabled(button("Apply failsafe settings")!));
  setValue("failsafe_throttle", "0.4");
  setValue("failsafe_delay_ms", "5001");
  assert.ok(text().includes("failsafe_delay_ms must be whole milliseconds 0..5000."));
  assert.ok(isDisabled(button("Apply failsafe settings")!));
  setValue("failsafe_delay_ms", "12.5");
  assert.ok(isDisabled(button("Apply failsafe settings")!));
  setValue("failsafe_delay_ms", "12");
  setValue("failsafe_off_delay_ms", "10001");
  assert.ok(isDisabled(button("Apply failsafe settings")!));
  setValue("failsafe_off_delay_ms", "10000");
  assert.ok(!isDisabled(button("Apply failsafe settings")!));
  assert.ok(!r.sent.some((c) => c.startsWith("set ")), "nothing sent while invalid");
  flushSync(() => r.root.unmount());
});

await test("binary32 0.8f printed as 0.800000012 loads and edits without a validation error", async () => {
  // QA PR #120: the controller may report the stored max 0.8f with extra binary32 digits.
  const r = await mount({ scope: STORAGE_SCOPE_V14_N4, values: { ...defaults(), failsafe_throttle: "0.800000012" } });
  assert.ok(await waitFor(() => !!button("Apply failsafe settings")), text());
  assert.equal(field("failsafe_throttle").value ?? field("failsafe_throttle").getAttribute("value"), "0.800000012");
  assert.ok(!text().includes("failsafe_throttle must be"), text());
  setValue("failsafe_procedure", "land");
  assert.ok(!text().includes("failsafe_throttle must be"), text());
  assert.ok(!isDisabled(button("Apply failsafe settings")!), "Apply not blocked by loaded 0.800000012");
  setValue("failsafe_throttle", "0.8");
  setValue("failsafe_throttle", "0.800000012");
  assert.ok(!text().includes("failsafe_throttle must be"), text());
  assert.ok(!isDisabled(button("Apply failsafe settings")!));
  setValue("failsafe_throttle", "0.8000001");
  assert.ok(text().includes("failsafe_throttle must be normalized 0.0..0.8."));
  assert.ok(isDisabled(button("Apply failsafe settings")!));
  setValue("failsafe_throttle", "0.81");
  assert.ok(text().includes("failsafe_throttle must be normalized 0.0..0.8."));
  assert.ok(isDisabled(button("Apply failsafe settings")!));
  setValue("failsafe_throttle", "0.800000012");
  flushSync(() => reactProps(button("Apply failsafe settings")!).onClick({}));
  assert.ok(await waitFor(() => r.sent.includes("set failsafe_procedure land") && text().includes("Applied to controller RAM")), r.sent.join(",") + "\n" + text());
  assert.deepEqual(r.sent.filter((c) => c.startsWith("set ")), ["set failsafe_procedure land"], "unchanged loaded throttle is not re-sent");
  flushSync(() => r.root.unmount());
});

await test("firmware refusal is shown verbatim", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N4, values: defaults(), refuse: { "set failsafe_delay_ms 700": "set failed\r\n" } });
  assert.ok(await waitFor(() => !!button("Apply failsafe settings")), text());
  setValue("failsafe_delay_ms", "700");
  flushSync(() => reactProps(button("Apply failsafe settings")!).onClick({}));
  assert.ok(await waitFor(() => text().includes("set failed")), text());
  flushSync(() => r.root.unmount());
});

await test("armed controller locks editing", async () => {
  const r = await mount({ scope: STORAGE_SCOPE_V14_N4, values: defaults(), armed: true });
  assert.ok(await waitFor(() => !!button("Apply failsafe settings")), text());
  assert.ok(text().includes("Disarm to change failsafe settings."));
  assert.ok(isDisabled(button("Apply failsafe settings")!));
  assert.ok(!r.sent.some((c) => c.startsWith("set ")));
  flushSync(() => r.root.unmount());
});

console.log(`PASS N4 Failsafe page: ${passed}/6`);
