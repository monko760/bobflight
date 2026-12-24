/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * F5 bench safety: Status page Disarm is always available while connected and
 * idle, whatever the cached status says (it used to be disabled unless the
 * cached status.arm was exactly "armed", so a stale or missing status could
 * lock Disarm out). Checks against the real StatusPage in the fakeDom harness:
 *  - connected, idle: Disarm enabled when status === null, when the cached
 *    status says disarmed, and when it says armed; confirming sends "disarm";
 *  - disconnected: Disarm disabled;
 *  - busy (a confirmed command still in flight): Disarm disabled.
 */
import assert from "node:assert/strict";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { StatusPage } from "../src/pages/StatusPage";
import { MockBobFlightHost } from "../src/protocol/mockHost";
import { parseStatus } from "../src/protocol/parseStatus";
import type { CliCommand } from "../src/protocol/types";

const { container } = installFakeDom();
const isEl = (n: unknown): n is FakeElement => !!n && (n as { nodeType?: number }).nodeType === 1;
function visibleText(n: FakeElement): string {
  if (n.hasAttribute("hidden")) return "";
  return n.childNodes.map((c) => (isEl(c) ? visibleText(c) : (c as unknown as { textContent: string }).textContent)).join("");
}
const isDisabled = (e: FakeElement) => e.disabled || e.hasAttribute("disabled");
function button(text: string): FakeElement {
  const b = container.findAll((e) => e.tagName === "BUTTON" && visibleText(e).trim() === text)[0];
  assert.ok(b, "button \"" + text + "\"");
  return b;
}
function reactProps(e: FakeElement): Record<string, (ev: unknown) => void> {
  const k = Object.keys(e).find((x) => x.startsWith("__reactProps$"));
  assert.ok(k, "React props on the node");
  return (e as unknown as Record<string, Record<string, (ev: unknown) => void>>)[k];
}
function click(text: string) { const b = button(text); assert.ok(!isDisabled(b), "\"" + text + "\" enabled"); flushSync(() => reactProps(b).onClick({})); }
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, ms = 2000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(10); }
  return pred();
}
let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try { await fn(); } catch (e) { console.log("FAIL " + name); throw e; }
  passed++; console.log("PASS " + name);
}

interface Rig { mock: MockBobFlightHost; sent: string[]; root: Root; ctx: Record<string, unknown>; render(): void; release: (() => void) | null }
async function rig(opts: { connected?: boolean; status: "none" | "live"; holdDisarm?: boolean }): Promise<Rig> {
  const mock = new MockBobFlightHost({ connectDelayMs: 0, gyroHealthy: true });
  await mock.connect({ path: "mock://bobflight", baudRate: 115200 } as never);
  const sent: string[] = [];
  const root: Root = createRoot(container as never);
  const r = { release: null } as unknown as Rig;
  const host = {
    getConnectionStatus: () => (opts.connected === false ? "disconnected" : mock.getConnectionStatus()),
    sendCommand: async (cmd: CliCommand) => {
      sent.push(cmd);
      if (opts.holdDisarm && cmd === "disarm") await new Promise<void>((res) => { r.release = res; });
      return mock.sendCommand(cmd);
    },
  };
  const ctx: Record<string, unknown> = {
    host, connectionStatus: opts.connected === false ? "disconnected" : "connected", version: "BobFlight test", status: null,
    cliLines: [] as string[],
    appendCli: (l: string) => { (ctx.cliLines as string[]).push(l); },
    refreshStatus: async () => { ctx.status = parseStatus(await mock.sendCommand("status" as CliCommand)); r.render(); },
    setLastError: () => {},
  };
  (globalThis as Record<string, unknown>).__setupTestHost = ctx;
  Object.assign(r, { mock, sent, root, ctx, render: () => flushSync(() => root.render(<StatusPage />)) });
  if (opts.status === "live") await (ctx.refreshStatus as () => Promise<void>)();
  r.render();
  return r;
}
function done(r: Rig) { flushSync(() => r.root.unmount()); }

async function disarmAndConfirm(r: Rig) {
  const before = r.sent.filter((c) => c === "disarm").length;
  click("Disarm\u2026");
  assert.equal(r.sent.filter((c) => c === "disarm").length, before, "nothing sent before confirmation");
  click("Send disarm");
}

async function main() {
  await test("connected, status === null: Disarm enabled; confirming sends disarm", async () => {
    const r = await rig({ status: "none" });
    assert.equal(r.ctx.status, null);
    assert.ok(!isDisabled(button("Disarm\u2026")), "Disarm enabled with no cached status");
    await disarmAndConfirm(r);
    assert.ok(await waitFor(() => r.sent.includes("disarm")), "disarm sent");
    assert.deepEqual(r.sent.filter((c) => c === "disarm"), ["disarm"]);
    done(r);
  });

  await test("connected, cached status says disarmed: Disarm enabled; confirming sends disarm", async () => {
    const r = await rig({ status: "live" });
    assert.equal((r.ctx.status as { arm?: string }).arm, "disarmed");
    assert.ok(!isDisabled(button("Disarm\u2026")), "Disarm enabled while cached status is disarmed");
    await disarmAndConfirm(r);
    assert.ok(await waitFor(() => r.sent.includes("disarm")), "disarm sent");
    done(r);
  });

  await test("connected, cached status says armed: Disarm still enabled", async () => {
    const r = await rig({ status: "live" });
    r.ctx.status = { ...(r.ctx.status as object), arm: "armed" };
    r.render();
    assert.ok(!isDisabled(button("Disarm\u2026")));
    done(r);
  });

  await test("disconnected: Disarm disabled (with and without cached status)", async () => {
    for (const status of ["none", "live"] as const) {
      const r = await rig({ connected: false, status });
      assert.ok(isDisabled(button("Disarm\u2026")), "Disarm disabled when disconnected (" + status + ")");
      done(r);
    }
  });

  await test("busy: Disarm disabled while a confirmed disarm is in flight, enabled again after", async () => {
    const r = await rig({ status: "live", holdDisarm: true });
    await disarmAndConfirm(r);
    assert.ok(await waitFor(() => r.release !== null), "disarm in flight");
    assert.ok(isDisabled(button("Disarm\u2026")), "Disarm disabled while busy");
    r.release!();
    assert.ok(await waitFor(() => !isDisabled(button("Disarm\u2026"))), "Disarm enabled after the command finished");
    done(r);
  });

  console.log("PASS status page F5 disarm availability: " + passed + " tests");
}
const guard = setTimeout(() => { console.error("timeout"); process.exit(1); }, 60000);
main().then(() => clearTimeout(guard)).catch((e) => { clearTimeout(guard); console.error(e); process.exit(1); });
