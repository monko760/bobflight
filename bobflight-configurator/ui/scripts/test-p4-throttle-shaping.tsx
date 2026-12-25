/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * P4 throttle shaping section on the Rates tab (fakeDom harness, useHost stubbed), over the real
 * BobFlightCliClient and the simulated controller. fw.log is every line on the wire.
 *  - loads the five keys, shows the SVG curve, saves edits with a verified save;
 *  - reloads on a rate profile switch and after a StoragePanel backup restore;
 *  - pre-P4 firmware: disabled with "Requires newer firmware" and no P4 command;
 *  - board swap P4 -> pre-P4 and pre-P4 -> P4 with the tab open sends no P4 command to the pre-P4 board.
 */
import assert from "node:assert/strict";
import { cloneElement, type ReactElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { RatesPage } from "../src/pages/RatesPage";
import { StoragePanel } from "../src/components/StoragePanel";
import { createHostWithTransport } from "../src/protocol/createHost";
import { MockStorageFirmware, StorageSimTransportFactory, type StorageSimOptions } from "../../protocol/src/storage-sim";
import { STORAGE_SCOPE_V14_P3, STORAGE_SCOPE_V14_P4 } from "../../protocol/src/storage";

const { container } = installFakeDom();
const isEl = (n: unknown): n is FakeElement => !!n && (n as { nodeType?: number }).nodeType === 1;
function visibleText(n: FakeElement): string {
  if (n.hasAttribute("hidden")) return "";
  return n.childNodes.map((c) => (isEl(c) ? visibleText(c) : (c as unknown as { textContent: string }).textContent)).join("");
}
const text = () => visibleText(container as unknown as FakeElement);
const byAttr = (attr: string, value: string) => container.findAll((e) => e.getAttribute(attr) === value)[0] as FakeElement | undefined;
const byTestId = (id: string) => byAttr("data-testid", id);
function isDisabled(e: FakeElement): boolean {
  for (let n: FakeElement | null = e; n; n = n.parentNode as FakeElement | null) {
    if ((n === e || n.tagName === "FIELDSET") && (n.disabled || n.hasAttribute?.("disabled"))) return true;
  }
  return false;
}
const button = (label: string) => container.findAll((e) => e.tagName === "BUTTON" && visibleText(e).trim() === label)[0] as FakeElement | undefined;
function reactProps(e: FakeElement): Record<string, (ev: unknown) => void> {
  const k = Object.keys(e).find((x) => x.startsWith("__reactProps$"));
  assert.ok(k, "react props");
  return (e as unknown as Record<string, Record<string, (ev: unknown) => void>>)[k];
}
function click(label: string) {
  const b = button(label);
  assert.ok(b, "button " + label);
  assert.ok(!isDisabled(b), label + " is enabled");
  flushSync(() => reactProps(b).onClick({}));
}
const input = (id: string): FakeElement => { const e = byAttr("id", id) ?? byAttr("aria-label", id); assert.ok(e, "field " + id); return e; };
const value = (id: string) => String((input(id) as unknown as { value: unknown }).value);
const chosen = (id: string) => String((reactProps(input(id)) as unknown as { value: string }).value);
const change = (id: string, v: string) => flushSync(() => reactProps(input(id)).onChange({ target: { value: v }, currentTarget: { value: v } }));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, what: string, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (pred()) return; } catch { /* not rendered yet */ } await sleep(5); }
  assert.fail("timed out: " + what + "\n" + text().slice(0, 1500));
}
const KEYS = ["throttle_mid", "throttle_expo", "throttle_limit_type", "throttle_limit_percent", "throttle_boost"];
const isP4 = (l: string) => /^(?:get|set) throttle_/.test(l);

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); } catch (e) { console.log("FAIL " + name); throw e; }
  passed++; console.log("PASS " + name);
}

async function mount(o: StorageSimOptions = {}) {
  const fw = new MockStorageFirmware(o);
  const host = createHostWithTransport(new StorageSimTransportFactory(fw));
  const connect = async () => { await host.connect({ path: "sim://bobflight-storage", transport: "serial" }); await sleep(20); };
  await connect();
  fw.log.length = 0;
  const ctx: Record<string, unknown> = {
    host, connectionStatus: "connected", lastError: null, setLastError: () => {}, version: "BobFlight sim", status: null,
    cliLines: [], appendCli: () => {}, clearCli: () => {}, postFlashGate: false, setPostFlashGate: () => {},
    refreshStatus: async () => {},
  };
  (globalThis as Record<string, unknown>).__setupTestHost = ctx;
  let root: Root = createRoot(container as never);
  const page: ReactElement = <RatesPage />;
  const render = () => flushSync(() => root.render(cloneElement(page)));
  render();
  return {
    fw, host, connect, render,
    set(next: Record<string, unknown>) { Object.assign(ctx, next); render(); },
    leave() { root.unmount(); },
    open() { root = createRoot(container as never); render(); },
    async done() { root.unmount(); await host.disconnect(); await sleep(10); },
  };
}
const loaded = () => waitFor(() => !!byTestId("throttle-shaping") && value("throttle_mid") !== "", "P4 section loaded");

async function main() {
  await test("loads defaults and draws the throttle curve", async () => {
    const r = await mount();
    await loaded();
    assert.equal(value("throttle_mid"), "50");
    assert.equal(value("throttle_expo"), "0");
    assert.equal(chosen("throttle_limit_type"), "off");
    assert.equal(value("throttle_limit_percent"), "100");
    assert.equal(value("throttle_boost"), "0");
    assert.ok(byTestId("throttle-curve"), "curve preview");
    assert.ok(byTestId("throttle-curve-linear"), "linear reference");
    assert.ok(byTestId("throttle-curve-mid"), "mid marker");
    assert.ok(byTestId("throttle-curve-shaped"), "shaped curve");
    for (const k of KEYS) assert.ok(r.fw.log.includes("get " + k), "get " + k);
    await r.done();
  });

  await test("saves edits including the enum token, verified readback", async () => {
    const r = await mount();
    await loaded();
    change("throttle_mid", "40");
    change("throttle_expo", "80");
    change("throttle_limit_type", "clip");
    change("throttle_limit_percent", "60");
    change("throttle_boost", "25");
    r.fw.log.length = 0;
    click("Save Throttle Shaping");
    await waitFor(() => !!byTestId("throttle-shaping-message"), "saved message");
    const sets = r.fw.log.filter((l) => l.startsWith("set "));
    assert.deepEqual(sets, ["set throttle_mid 40", "set throttle_expo 80", "set throttle_limit_type clip", "set throttle_limit_percent 60", "set throttle_boost 25"]);
    assert.ok(r.fw.log.includes("save"));
    assert.equal(chosen("throttle_limit_type"), "clip");
    assert.match(await r.host.sendCommand("get throttle_limit_type" as never), /throttle_limit_type=clip/);
    await r.done();
  });

  await test("invalid drafts disable Save and send nothing", async () => {
    const r = await mount();
    await loaded();
    for (const [k, v, back] of [["throttle_mid", "101", "50"], ["throttle_expo", "5.5", "0"], ["throttle_limit_percent", "24", "100"], ["throttle_boost", "01", "0"]]) {
      change(k, v);
      assert.ok(!!byTestId("throttle-shaping-invalid"), k);
      assert.ok(isDisabled(button("Save Throttle Shaping")!), k);
      change(k, back);
    }
    assert.deepEqual(r.fw.log.filter((l) => l.startsWith("set ")), []);
    await r.done();
  });

  await test("reloads on a rate profile switch", async () => {
    const r = await mount();
    await loaded();
    for (const n of [2, 3]) {
      assert.match(await r.host.sendBackupCommand!("set rate_profile " + n), /^ok /);
      assert.match(await r.host.sendBackupCommand!("set throttle_mid " + (20 * n)), /^ok /);
      assert.match(await r.host.sendBackupCommand!("set throttle_limit_type " + (n === 2 ? "scale" : "clip")), /^ok /);
    }
    assert.match(await r.host.sendBackupCommand!("set rate_profile 1"), /^ok /);
    for (const n of [2, 3, 1]) {
      change("rate_profile", String(n));
      await waitFor(() => chosen("rate_profile") === String(n) && !!byTestId("throttle-shaping") && value("throttle_mid") === String(n === 1 ? 50 : 20 * n) && chosen("throttle_limit_type") === (n === 1 ? "off" : n === 2 ? "scale" : "clip"), "profile " + n + " P4 values");
    }
    await r.done();
  });

  await test("reloads after a StoragePanel backup restore", async () => {
    const r = await mount();
    await loaded();
    assert.match(await r.host.sendBackupCommand!("set throttle_expo 70"), /^ok /);
    assert.match(await r.host.sendBackupCommand!("set throttle_limit_type scale"), /^ok /);
    const dump = await r.host.sendCommand("dump all");
    assert.match(dump, /set throttle_limit_type scale/);
    assert.match(await r.host.sendBackupCommand!("set throttle_expo 0"), /^ok /);
    assert.match(await r.host.sendBackupCommand!("set throttle_limit_type off"), /^ok /);
    r.leave();
    const root = createRoot(container as never);
    flushSync(() => root.render(<StoragePanel />));
    await waitFor(() => !!byTestId("backup-restore-file"), "file picker");
    flushSync(() => reactProps(byTestId("backup-restore-file")!).onChange({ target: { files: [{ name: "b.txt", text: async () => dump }] }, currentTarget: { files: [] } }));
    await waitFor(() => !!button("Apply backup to RAM") && !isDisabled(button("Apply backup to RAM")!), "preview");
    click("Apply backup to RAM");
    await waitFor(() => /Applied .* RAM only/.test(text()), "applied", 20000);
    root.unmount();
    r.open();
    await waitFor(() => !!byTestId("throttle-shaping") && value("throttle_expo") === "70" && chosen("throttle_limit_type") === "scale", "restored P4 values");
    await r.done();
  });

  await test("pre-P4 firmware: honestly disabled, no P4 command", async () => {
    const r = await mount({ scope: STORAGE_SCOPE_V14_P3 });
    await waitFor(() => !!byTestId("throttle-shaping-unsupported"), "unsupported note");
    assert.match(visibleText(byTestId("throttle-shaping-unsupported")!), /Requires newer firmware/);
    await sleep(100);
    assert.deepEqual(r.fw.log.filter(isP4), []);
    await r.done();
  });

  await test("board swap P4 -> pre-P4 and pre-P4 -> P4 with the tab open", async () => {
    const r = await mount();
    await loaded();
    await r.host.disconnect();
    r.set({ connectionStatus: "disconnected" });
    r.fw.mockOptions.scope = STORAGE_SCOPE_V14_P3;
    await r.connect();
    r.fw.log.length = 0;
    r.set({ connectionStatus: "connected" });
    await waitFor(() => !!byTestId("throttle-shaping-unsupported"), "unsupported after swap to pre-P4");
    await sleep(100);
    assert.deepEqual(r.fw.log.filter(isP4), [], "no P4 command to the pre-P4 board");
    await r.host.disconnect();
    r.set({ connectionStatus: "disconnected" });
    r.fw.mockOptions.scope = STORAGE_SCOPE_V14_P4;
    await r.connect();
    assert.match(await r.host.sendBackupCommand!("set throttle_mid 35"), /^ok /);
    r.set({ connectionStatus: "connected" });
    await waitFor(() => !!byTestId("throttle-shaping") && value("throttle_mid") === "35", "P4 board back, values loaded");
    await r.done();
  });


  await test("profile switch is disabled while throttle shaping saves", async () => {
    const r = await mount({ saveMs: 250 });
    await loaded();
    change("throttle_mid", "40");
    change("throttle_expo", "80");
    change("throttle_limit_type", "scale");
    change("throttle_limit_percent", "60");
    change("throttle_boost", "25");
    r.fw.log.length = 0;
    click("Save Throttle Shaping");
    await waitFor(() => r.fw.log.some((l) => l.startsWith("set throttle_")), "first throttle set");
    assert.ok(isDisabled(input("rate_profile")), "rate profile selector disabled during throttle save");
    change("rate_profile", "2");
    await waitFor(() => !!byTestId("throttle-shaping-message"), "throttle save finished", 8000);
    const sets = r.fw.log.filter((l) => l.startsWith("set "));
    assert.ok(!sets.includes("set rate_profile 2"), "switch during save must not be sent: " + sets.join(", "));
    assert.deepEqual(sets.filter((l) => l.startsWith("set throttle_")), [
      "set throttle_mid 40", "set throttle_expo 80", "set throttle_limit_type scale", "set throttle_limit_percent 60", "set throttle_boost 25",
    ]);
    assert.equal((await r.host.sendCommand("get rate_profile")).trim(), "rate_profile=1");
    assert.match(await r.host.sendCommand("get throttle_limit_type" as never), /throttle_limit_type=scale/);
    await r.done();
  });

  await test("Save Throttle Shaping is disabled while a rate profile switch runs", async () => {
    const r = await mount();
    await loaded();
    change("throttle_mid", "40");
    change("throttle_limit_type", "clip");
    change("throttle_limit_percent", "60");
    r.fw.log.length = 0;
    change("rate_profile", "2");
    const save = button("Save Throttle Shaping");
    assert.ok(save, "Save Throttle Shaping stays visible during a switch");
    assert.ok(isDisabled(save), "Save Throttle Shaping disabled during profile switch");
    flushSync(() => reactProps(save).onClick({}));
    await waitFor(() => chosen("rate_profile") === "2" && !isDisabled(input("rate_profile")), "switch finished");
    await sleep(80);
    assert.deepEqual(r.fw.log.filter((l) => l.startsWith("set throttle_")), [], "profile 1 edits must not be written during the switch");
    await r.done();
  });

  console.log("PASS P4 throttle shaping UI: " + passed + " tests");
}

main().catch((e) => { console.error(e); process.exit(1); });
