/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * P5 Motors tab: Motor Output Limit section and Props-In / Props-Out diagram helper
 * (fakeDom harness, useHost stubbed), over the real BobFlightCliClient and the simulated controller.
 * fw.log is every line on the wire.
 */
import assert from "node:assert/strict";
import { cloneElement, type ReactElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { MotorsPage } from "../src/pages/MotorsPage";
import { DIAGRAM_MOTORS, expectedSpin } from "../src/motors/MotorDiagramHelper";
import { createHostWithTransport } from "../src/protocol/createHost";
import { MockStorageFirmware, StorageSimTransportFactory, type StorageSimOptions } from "../../protocol/src/storage-sim";
import { STORAGE_SCOPE_V14_P4, STORAGE_SCOPE_V14_P5, STORAGE_SCOPE_V14_P2 } from "../../protocol/src/storage";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
const change = (id: string, v: string) => flushSync(() => reactProps(input(id)).onChange({ target: { value: v }, currentTarget: { value: v } }));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, what: string, ms = 10000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (pred()) return; } catch { /* not rendered yet */ } await sleep(5); }
  const all = container.findAll(() => true).map((e) => e.getAttribute("data-testid") + "=" + e.getAttribute("data-spin")).filter((x) => x.startsWith("motor")); assert.fail("timed out: " + what + "\n" + all.join(" | ") + "\n" + text().slice(-1500));
}
const isP5 = (l: string) => /^(?:get|set) motor_output_limit\b/.test(l);
const spin = (m: number) => byTestId("motor-diagram-m" + m)?.getAttribute("data-spin");

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); } catch (e) { console.log("FAIL " + name); throw e; }
  passed++; console.log("PASS " + name);
}

async function mount(o: StorageSimOptions = {}) {
  (globalThis as Record<string, unknown>).document = { hidden: false, addEventListener() {}, removeEventListener() {}, querySelector: (sel: string) => { const m = /^\[([a-z-]+)="([^"]+)"\]$/.exec(sel); return m ? container.findAll((e) => e.getAttribute(m[1]) === m[2])[0] ?? null : null; } };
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
  const page: ReactElement = <MotorsPage />;
  const render = () => flushSync(() => root.render(cloneElement(page)));
  render();
  return {
    fw, host, connect, render,
    set(next: Record<string, unknown>) { Object.assign(ctx, next); render(); },
    async done() { root.unmount(); await host.disconnect(); await sleep(10); },
  };
}
const loaded = () => waitFor(() => !!byTestId("motor-output-limit") && value("motor_output_limit") !== "", "P5 section loaded");

async function main() {
  await test("diagram positions and spins match mixer.c Quad-X signs", async () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const mixer = fs.readFileSync(path.resolve(here, "../../../bobflight-firmware/src/flight/mixer.c"), "utf8");
    const lines = mixer.split("\n").map((l) => l.trim()).filter((l) => /^u\[\d\] = /.test(l)).map((l) => {
      const body = l.slice(0, l.indexOf(";"));
      const comment = l.slice(l.indexOf("/*") + 2, l.indexOf("*/")).trim();
      const tok = body.replace(/^u\[/, "").split(/\s+/);
      /* tok: "0]", "=", "-roll", "+", "pitch", "-", "yaw" */
      return [l, tok[0].replace("]", ""), tok[2][0], tok[3], tok[5], comment] as const;
    });
    assert.equal(lines.length, 4, "four QUADX lines");
    const posOf = (roll: string, pitch: string) => (pitch === "-" ? "front" : "rear") + "-" + (roll === "-" ? "right" : "left");
    for (const m of DIAGRAM_MOTORS) {
      const line = lines[m.motor - 1];
      assert.equal(posOf(line[2], line[3]), m.position, "M" + m.motor);
      assert.equal(Number(line[4] + "1"), m.yawSignOut, "M" + m.motor + " yaw sign");
      assert.equal(line[0].replace(/\s+/g, " ").replace(/;.*$/, ""), m.mixer.replace(/\s+/g, " "));
    }
    const table = /k_quadx_yaw\[MIXER_MOTOR_COUNT\] = \{([^}]*)\}/.exec(mixer);
    assert.ok(table);
    assert.deepEqual(table![1].split(",").map((s) => Number(s.trim())), [-1, 1, 1, -1]);
    const want: Record<string, Record<number, string>> = {
      "props-out": { 1: "CCW", 2: "CW", 3: "CW", 4: "CCW" },
      "props-in": { 1: "CW", 2: "CCW", 3: "CCW", 4: "CW" },
    };
    for (const layout of ["props-out", "props-in"] as const)
      for (const m of DIAGRAM_MOTORS) assert.equal(expectedSpin(m, layout), want[layout][m.motor], layout + " M" + m.motor);
    assert.deepEqual(DIAGRAM_MOTORS.map((m) => [m.motor, m.cx < 130 ? "left" : "right", m.cy < 140 ? "front" : "rear"]), [
      [4, "left", "front"], [2, "right", "front"], [3, "left", "rear"], [1, "right", "rear"],
    ]);
  });

  await test("diagram follows motor_direction props-out and props-in", async () => {
    const r = await mount();
    await waitFor(() => spin(2) === "CW", "props-out diagram");
    assert.equal(spin(1), "CCW"); assert.equal(spin(3), "CW"); assert.equal(spin(4), "CCW");
    assert.match(visibleText(byTestId("motor-diagram-layout")!), /Props-Out/);
    assert.ok(byTestId("motor-diagram-front"), "front arrow");
    assert.match(visibleText(byTestId("motor-diagram-verify")!), /props off/);
    await waitFor(() => !isDisabled(input("motor-direction-fc")), "direction selector enabled");
    change("motor-direction-fc", "props-in");
    click("Set direction on controller");
    await sleep(800); // console.log("HELD", container.findAll((e) => e.getAttribute("data-motor-direction") === "held").map((e) => visibleText(e)), "LOG", r.fw.log.filter((l) => l.includes("motor_direction")));
    await waitFor(() => spin(2) === "CCW", "props-in diagram");
    assert.equal(spin(1), "CW"); assert.equal(spin(3), "CCW"); assert.equal(spin(4), "CW");
    assert.match(visibleText(byTestId("motor-diagram-layout")!), /Props-In/);
    await r.done();
  });

  await test("loads default 100 and shows the active PID profile", async () => {
    const r = await mount();
    await loaded();
    assert.equal(value("motor_output_limit"), "100");
    assert.match(visibleText(byTestId("motor-output-limit-profile")!), /PID Profile 1/);
    assert.ok(r.fw.log.includes("get motor_output_limit"));
    assert.ok(r.fw.log.includes("get pid_profile"));
    await r.done();
  });

  await test("saves an edit with verified readback and reloads the active PID profile value", async () => {
    const r = await mount();
    await loaded();
    change("motor_output_limit", "66");
    r.fw.log.length = 0;
    click("Save Motor Output Limit");
    await waitFor(() => !!byTestId("motor-output-limit-message"), "saved message");
    assert.deepEqual(r.fw.log.filter((l) => l.startsWith("set ")), ["set motor_output_limit 66"]);
    assert.ok(r.fw.log.includes("save"));
    assert.match(await r.host.sendCommand("get motor_output_limit" as never), /motor_output_limit=66/);
    assert.match(await r.host.sendBackupCommand!("set pid_profile 2"), /^ok /);
    assert.match(await r.host.sendBackupCommand!("set motor_output_limit 40"), /^ok /);
    click("Reload Motor Output Limit");
    await waitFor(() => value("motor_output_limit") === "40" && /PID Profile 2/.test(text()), "profile 2 value");
    await r.done();
  });

  await test("invalid drafts disable Save and send nothing", async () => {
    const r = await mount();
    await loaded();
    for (const v of ["24", "101", "66.5", "066", "abc", ""]) {
      change("motor_output_limit", v);
      assert.ok(!!byTestId("motor-output-limit-invalid"), v);
      assert.ok(isDisabled(button("Save Motor Output Limit")!), v);
    }
    assert.deepEqual(r.fw.log.filter((l) => l.startsWith("set motor_output_limit")), []);
    await r.done();
  });

  await test("mutually locked with motor_direction while the limit saves", async () => {
    const r = await mount({ saveMs: 300 });
    await loaded();
    await waitFor(() => !isDisabled(input("motor-direction-fc")), "direction enabled");
    change("motor_output_limit", "70");
    click("Save Motor Output Limit");
    await waitFor(() => r.fw.log.some((l) => l.startsWith("set motor_output_limit")), "limit set");
    assert.ok(isDisabled(input("motor-direction-fc")), "motor_direction locked during limit save");
    await waitFor(() => !!byTestId("motor-output-limit-message"), "limit save finished");
    await waitFor(() => !isDisabled(input("motor-direction-fc")), "direction unlocked after save");
    await r.done();
  });

  await test("post-flash gate refuses the limit save", async () => {
    const r = await mount();
    await loaded();
    change("motor_output_limit", "80");
    r.set({ postFlashGate: true });
    assert.ok(isDisabled(button("Save Motor Output Limit")!), "save disabled after flash");
    assert.deepEqual(r.fw.log.filter((l) => l.startsWith("set motor_output_limit")), []);
    await r.done();
  });

  await test("pre-P5 firmware: honestly disabled, no motor_output_limit command", async () => {
    const r = await mount({ scope: STORAGE_SCOPE_V14_P4 });
    await waitFor(() => !!byTestId("motor-output-limit-unsupported"), "unsupported note");
    assert.match(visibleText(byTestId("motor-output-limit-unsupported")!), /Requires newer firmware/);
    await sleep(150);
    assert.deepEqual(r.fw.log.filter(isP5), []);
    await r.done();
  });

  await test("board swap P5 -> pre-P5 and pre-P5 -> P5 with the tab open", async () => {
    const r = await mount();
    await loaded();
    await r.host.disconnect();
    r.set({ connectionStatus: "disconnected" });
    r.fw.mockOptions.scope = STORAGE_SCOPE_V14_P4;
    await r.connect();
    r.fw.log.length = 0;
    r.set({ connectionStatus: "connected" });
    await waitFor(() => !!byTestId("motor-output-limit-unsupported"), "unsupported after swap to pre-P5");
    await sleep(150);
    assert.deepEqual(r.fw.log.filter(isP5), [], "no P5 command to the pre-P5 board");
    await r.host.disconnect();
    r.set({ connectionStatus: "disconnected" });
    r.fw.mockOptions.scope = STORAGE_SCOPE_V14_P5;
    await r.connect();
    assert.match(await r.host.sendBackupCommand!("set motor_output_limit 55"), /^ok /);
    r.set({ connectionStatus: "connected" });
    await waitFor(() => !!byTestId("motor-output-limit") && value("motor_output_limit") === "55", "P5 board back, value loaded");
    await r.done();
  });

  await test("reloads after a StoragePanel backup restore", async () => {
    const r = await mount();
    await loaded();
    assert.match(await r.host.sendBackupCommand!("set motor_output_limit 45"), /^ok /);
    const dump = await r.host.sendCommand("dump all");
    assert.match(dump, /set motor_output_limit 45/);
    assert.match(await r.host.sendBackupCommand!("set motor_output_limit 100"), /^ok /);
    click("Reload Motor Output Limit");
    await waitFor(() => value("motor_output_limit") === "100", "back to 100");
    const file = byTestId("backup-restore-file");
    assert.ok(file, "file picker");
    flushSync(() => reactProps(file!).onChange({ target: { files: [{ name: "b.txt", text: async () => dump }] }, currentTarget: { files: [] } }));
    await waitFor(() => !!button("Apply backup to RAM") && !isDisabled(button("Apply backup to RAM")!), "preview");
    click("Apply backup to RAM");
    await waitFor(() => /Applied .* RAM only/.test(text()), "applied", 20000);
    await waitFor(() => value("motor_output_limit") === "45", "limit reloaded after restore");
    await r.done();
  });

  console.log("PASS P5 motor output limit UI: " + passed + " tests");
}
main().catch((e) => { console.error(e); process.exit(1); });
