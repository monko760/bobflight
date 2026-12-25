/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * P3 Anti-Gravity and D-Min section on the PID tab (fakeDom harness, useHost stubbed), over the real
 * BobFlightCliClient (createHostWithTransport) and the simulated controller. fw.log is every line on the wire.
 *  - loads the seven keys and saves edits (scientific notation floats) with a verified save;
 *  - reloads on a PID profile switch and after a StoragePanel backup restore;
 *  - pre-P3 firmware: disabled with "Requires newer firmware" and no P3 command;
 *  - board swap P3 -> pre-P3 and pre-P3 -> P3 with the tab open sends no P3 command to the pre-P3 board.
 */
import assert from "node:assert/strict";
import { cloneElement, type ReactElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { PidPage } from "../src/pages/PidPage";
import { StoragePanel } from "../src/components/StoragePanel";
import { createHostWithTransport } from "../src/protocol/createHost";
import { MockStorageFirmware, StorageSimTransportFactory, type StorageSimOptions } from "../../protocol/src/storage-sim";
import { STORAGE_SCOPE_V14_P2, STORAGE_SCOPE_V14_P3 } from "../../protocol/src/storage";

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
const KEYS = ["antigravity_gain", "antigravity_cutoff_hz", "d_min_roll", "d_min_pitch", "d_min_yaw", "d_min_gain", "d_min_advance"];
const isP3 = (l: string) => /^(?:get|set) (?:antigravity_|d_min_)/.test(l);
const num = (id: string) => Number(value(id));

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
  const page: ReactElement = <PidPage />;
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
const loaded = () => waitFor(() => !!byTestId("antigravity-dmin") && value("antigravity_gain") !== "", "P3 section loaded");

async function main() {
  await test("loads defaults for all seven keys", async () => {
    const r = await mount();
    await loaded();
    assert.equal(num("antigravity_gain"), 1);
    assert.equal(value("antigravity_cutoff_hz"), "5");
    for (const k of ["d_min_roll", "d_min_pitch", "d_min_yaw"]) assert.equal(num(k), 0, k);
    assert.equal(value("d_min_gain"), "37");
    assert.equal(value("d_min_advance"), "20");
    for (const k of KEYS) assert.ok(r.fw.log.includes("get " + k), "get " + k);
    await r.done();
  });

  await test("saves edits including scientific notation, verified readback", async () => {
    const r = await mount();
    await loaded();
    change("antigravity_gain", "2.5");
    change("d_min_roll", "5e-05");
    change("d_min_pitch", "0.00005");
    change("antigravity_cutoff_hz", "8");
    change("d_min_gain", "40");
    r.fw.log.length = 0;
    click("Save Anti-Gravity & D-Min");
    await waitFor(() => !!byTestId("antigravity-dmin-message"), "saved message");
    const sets = r.fw.log.filter((l) => l.startsWith("set "));
    assert.deepEqual(sets, ["set antigravity_gain 2.5", "set antigravity_cutoff_hz 8", "set d_min_roll 5e-05", "set d_min_pitch 0.00005", "set d_min_gain 40"]);
    assert.ok(r.fw.log.includes("save"));
    assert.ok(Math.abs(num("d_min_roll") - 5e-5) < 1e-10, value("d_min_roll"));
    assert.match(await r.host.sendCommand("get antigravity_gain" as never), /antigravity_gain=2.5/);
    await r.done();
  });

  await test("invalid drafts disable Save and send nothing", async () => {
    const r = await mount();
    await loaded();
    for (const [k, v] of [["antigravity_gain", "0.5"], ["antigravity_cutoff_hz", "5.5"], ["d_min_yaw", "0.06"], ["d_min_advance", "201"]]) {
      change(k, v);
      assert.ok(!!byTestId("antigravity-dmin-invalid"), k);
      assert.ok(isDisabled(button("Save Anti-Gravity & D-Min")!), k);
      change(k, k === "antigravity_gain" ? "1" : k === "antigravity_cutoff_hz" ? "5" : k === "d_min_yaw" ? "0" : "20");
    }
    assert.deepEqual(r.fw.log.filter((l) => l.startsWith("set ")), []);
    await r.done();
  });

  await test("reloads on a PID profile switch", async () => {
    const r = await mount();
    await loaded();
    for (const n of [2, 3]) {
      assert.match(await r.host.sendBackupCommand!("set pid_profile " + n), /^ok /);
      assert.match(await r.host.sendBackupCommand!("set antigravity_gain " + (n + 0.5)), /^ok /);
      assert.match(await r.host.sendBackupCommand!("set d_min_advance " + (20 * n)), /^ok /);
    }
    assert.match(await r.host.sendBackupCommand!("set pid_profile 1"), /^ok /);
    for (const n of [2, 3, 1]) {
      change("pid_profile", String(n));
      await waitFor(() => chosen("pid_profile") === String(n) && !!byTestId("antigravity-dmin") && num("antigravity_gain") === (n === 1 ? 1 : n + 0.5) && value("d_min_advance") === String(n === 1 ? 20 : 20 * n), "profile " + n + " P3 values");
    }
    await r.done();
  });

  await test("reloads after a StoragePanel backup restore", async () => {
    const r = await mount();
    await loaded();
    assert.match(await r.host.sendBackupCommand!("set antigravity_gain 4"), /^ok /);
    assert.match(await r.host.sendBackupCommand!("set d_min_gain 55"), /^ok /);
    const dump = await r.host.sendCommand("dump all");
    assert.match(await r.host.sendBackupCommand!("set antigravity_gain 1"), /^ok /);
    assert.match(await r.host.sendBackupCommand!("set d_min_gain 37"), /^ok /);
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
    await waitFor(() => !!byTestId("antigravity-dmin") && num("antigravity_gain") === 4 && value("d_min_gain") === "55", "restored P3 values");
    await r.done();
  });

  await test("pre-P3 firmware: honestly disabled, no P3 command", async () => {
    const r = await mount({ scope: STORAGE_SCOPE_V14_P2 });
    await waitFor(() => !!byTestId("antigravity-dmin-unsupported"), "unsupported note");
    assert.match(visibleText(byTestId("antigravity-dmin-unsupported")!), /Requires newer firmware/);
    await sleep(100);
    assert.deepEqual(r.fw.log.filter(isP3), []);
    assert.ok(!isDisabled(input("pid_roll_p")), "the rest of the PID page works");
    await r.done();
  });

  await test("board swap P3 -> pre-P3 and pre-P3 -> P3 with the tab open", async () => {
    const r = await mount();
    await loaded();
    await r.host.disconnect();
    r.set({ connectionStatus: "disconnected" });
    r.fw.mockOptions.scope = STORAGE_SCOPE_V14_P2;
    await r.connect();
    r.fw.log.length = 0;
    r.set({ connectionStatus: "connected" });
    await waitFor(() => !!byTestId("antigravity-dmin-unsupported"), "unsupported after swap to pre-P3");
    await sleep(100);
    assert.deepEqual(r.fw.log.filter(isP3), [], "no P3 command to the pre-P3 board");
    await r.host.disconnect();
    r.set({ connectionStatus: "disconnected" });
    r.fw.mockOptions.scope = STORAGE_SCOPE_V14_P3;
    await r.connect();
    assert.match(await r.host.sendBackupCommand!("set antigravity_gain 3"), /^ok /);
    r.set({ connectionStatus: "connected" });
    await waitFor(() => !!byTestId("antigravity-dmin") && num("antigravity_gain") === 3, "P3 board back, values loaded");
    await r.done();
  });

  console.log("PASS P3 Anti-Gravity/D-Min UI: " + passed + " tests");
}

main().catch((e) => { console.error(e); process.exit(1); });
