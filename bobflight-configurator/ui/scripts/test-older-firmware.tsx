/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * Older-firmware notice UI: honest banner copy from a verified live storage
 * snapshot, Firmware Flasher navigation, per-session dismiss, and silence on
 * disconnect, loading, storage errors, and stale async replies.
 */
import assert from "node:assert/strict";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { STORAGE_SCOPE, STORAGE_SCOPE_V14, STORAGE_SCOPE_V14_N4 } from "@bobflight/protocol";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { Shell } from "../src/App";
import {
  OLDER_FIRMWARE_STILL_WORKS,
  OLDER_FIRMWARE_UPDATE_TEXT,
} from "../src/components/OlderFirmwareBanner";

const { container } = installFakeDom();
const isEl = (n: unknown): n is FakeElement => !!n && (n as FakeElement).nodeType === 1;
function visibleText(n: FakeElement): string {
  if (n.hasAttribute("hidden")) return "";
  return n.childNodes.map((c) => (isEl(c) ? visibleText(c) : c.textContent)).join("");
}
const pageText = () => visibleText(container);
const byTestId = (id: string) => container.findAll((e) => e.getAttribute("data-testid") === id)[0] ?? null;
const banner = () => byTestId("older-firmware-banner");
function reactProps(e: FakeElement): Record<string, (ev: unknown) => void> {
  const k = Object.keys(e).find((x) => x.startsWith("__reactProps$"));
  assert.ok(k, "React props");
  return (e as unknown as Record<string, Record<string, (ev: unknown) => void>>)[k];
}
function clickTestId(id: string) {
  const el = byTestId(id);
  assert.ok(el, id);
  flushSync(() => reactProps(el).onClick({}));
}
function clickNav(label: string) {
  const b = container.findAll((e) => e.tagName === "BUTTON" && visibleText(e).trim() === label)[0];
  assert.ok(b, `nav "${label}"`);
  flushSync(() => reactProps(b).onClick({}));
}
function navActive(label: string): boolean {
  const b = container.findAll((e) => e.tagName === "BUTTON" && visibleText(e).replace(" 🔒", "").trim() === label)[0];
  return !!b && (b.getAttribute("class") ?? "").split(" ").includes("active");
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, ms = 4000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(10); }
  return pred();
}
let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); } catch (e) { console.log("FAIL " + name); throw e; }
  passed++; console.log("PASS " + name);
}

function storageReply(schema: number, scope: string): string {
  return [
    "storage_api: 1",
    "backend: flash",
    `schema: ${schema}`,
    "state: saved",
    "dirty: 0",
    "generation: 2",
    "last_error: none",
    `scope: ${scope}`,
    "armed: 0",
    "bench_active: 0",
    "calibration_active: 0",
    "flight_enabled: 0",
    ...(schema === 14 ? ["accel_cal_saved: no", "stored_schema: 14"] : []),
    "storage_end: 1",
  ].join("\r\n") + "\r\n";
}

interface HostRig {
  host: {
    sendCommand: (cmd: string, opts?: { signal?: AbortSignal }) => Promise<string>;
    getConnectionStatus: () => string;
    getLastError: () => string | null;
    enumeratePorts: () => Promise<unknown[]>;
  };
  sent: string[];
  setReply: (raw: string | Error | Promise<string>) => void;
  setConnected: (on: boolean) => void;
}

function makeHost(initial: string | Error | Promise<string> = storageReply(14, STORAGE_SCOPE_V14)): HostRig {
  let reply: string | Error | Promise<string> = initial;
  let connected = true;
  const sent: string[] = [];
  return {
    sent,
    setReply(next) { reply = next; },
    setConnected(on) { connected = on; },
    host: {
      getConnectionStatus: () => (connected ? "connected" : "disconnected"),
      getLastError: () => null,
      enumeratePorts: async () => [],
      sendCommand: async (cmd) => {
        sent.push(String(cmd));
        if (cmd === "version") return "BobFlight test";
        if (cmd === "status") return "board: mock-board\r\ngyro_ok: yes\r\narm: disarmed\r\nfailsafe: ok\r\n";
        if (cmd !== "storage") return "ok";
        const current = reply;
        if (current instanceof Promise) return current;
        if (current instanceof Error) throw current;
        return current;
      },
    },
  };
}

interface ShellRig {
  ctx: Record<string, unknown>;
  hostRig: HostRig;
  root: Root;
  render(): void;
  unmount(): void;
}

function shellRig(hostRig: HostRig, over: Record<string, unknown> = {}): ShellRig {
  const root = createRoot(container as never);
  const ctx: Record<string, unknown> = {
    host: hostRig.host,
    connectionStatus: "connected",
    lastError: null,
    setLastError: () => {},
    version: "BobFlight test",
    status: null,
    cliLines: [],
    appendCli: () => {},
    clearCli: () => {},
    postFlashGate: false,
    setPostFlashGate: () => {},
    refreshStatus: async () => {},
    pollAfterConnect: async () => {},
    clearPostFlashGateAfterReconnect: async () => true,
    ...over,
  };
  (globalThis as Record<string, unknown>).__setupTestHost = ctx;
  return {
    ctx,
    hostRig,
    root,
    render() { flushSync(() => root.render(<Shell />)); },
    unmount() { root.unmount(); },
  };
}

function assertHonestOlderCopy(text: string) {
  assert.match(text, /storage schema 13/);
  assert.match(text, /schema 14/);
  assert.match(text, /Existing tabs plus Backup, Restore, and Settings diff still work/);
  assert.match(text, /Newer controls stay disabled until the controller is updated via the Firmware Flasher tab/);
  assert.match(text, /never flashes firmware/);
  assert.doesNotMatch(text, /0\.1\.0|firmware version|BobFlight \d/i);
}

// The banner reads storage. The mounted Flasher may also request board identity.
function assertOlderFirmwareReads(sent: readonly string[]) {
  assert.ok(sent.includes("storage"), `Missing storage read: ${JSON.stringify(sent)}`);
  for (const cmd of sent) {
    assert.ok(cmd === "storage" || cmd === "version", `Unexpected command: ${JSON.stringify(cmd)}`);
  }
}

async function main() {
  await test("schema 13 history rejects missing storage and unexpected commands", async () => {
    assert.throws(() => assertOlderFirmwareReads([]), /Missing storage read/);
    assert.throws(() => assertOlderFirmwareReads(["version"]), /Missing storage read/);
    assert.throws(() => assertOlderFirmwareReads(["storage", "synthetic-unexpected"]), /Unexpected command/);
  });

  await test("current N8 schema 14 + full scope (with ,failsafe,beacon) → banner silent", async () => {
    const r = shellRig(makeHost(storageReply(14, STORAGE_SCOPE_V14)));
    r.render();
    assert.ok(await waitFor(() => r.hostRig.sent.includes("storage")), r.hostRig.sent.join(","));
    await sleep(40);
    assert.equal(banner(), null, pageText());
    r.unmount();
  });

  await test("older schema 13 → banner shown with honest copy", async () => {
    const r = shellRig(makeHost(storageReply(13, STORAGE_SCOPE)));
    r.render();
    assert.ok(await waitFor(() => !!banner()), pageText());
    const text = visibleText(banner()!);
    assertHonestOlderCopy(text);
    assert.equal(byTestId("older-firmware-still-works") && visibleText(byTestId("older-firmware-still-works")!), OLDER_FIRMWARE_STILL_WORKS);
    assert.equal(byTestId("older-firmware-update") && visibleText(byTestId("older-firmware-update")!), OLDER_FIRMWARE_UPDATE_TEXT);
    assertOlderFirmwareReads(r.hostRig.sent);
    assert.equal(r.hostRig.sent.filter((c) => /^(save|set |flash)/.test(c)).length, 0);
    r.unmount();
  });

  await test("N4 schema 14 missing ,beacon → banner shown naming beacon", async () => {
    const r = shellRig(makeHost(storageReply(14, STORAGE_SCOPE_V14_N4)));
    r.render();
    assert.ok(await waitFor(() => !!banner()), pageText());
    assert.match(visibleText(banner()!), /storage scope is missing: beacon, modes_aux, level_tuning, crsf_telemetry, pid_extras, profiles, antigravity_dmin, throttle_shaping, motor_output_limit\./);
    r.unmount();
  });

  await test("pre-N4 schema 14 missing ,failsafe → banner shown naming failsafe, beacon", async () => {
    const r = shellRig(makeHost(storageReply(14, STORAGE_SCOPE)));
    r.render();
    assert.ok(await waitFor(() => !!banner()), pageText());
    const text = visibleText(banner()!);
    assert.match(text, /storage scope is missing: failsafe, beacon, modes_aux, level_tuning, crsf_telemetry, pid_extras, profiles, antigravity_dmin, throttle_shaping, motor_output_limit\./);
    assert.match(text, /storage schema 14; this Configurator expects schema 14/);
    assert.equal(byTestId("older-firmware-still-works") && visibleText(byTestId("older-firmware-still-works")!), OLDER_FIRMWARE_STILL_WORKS);
    assert.equal(byTestId("older-firmware-update") && visibleText(byTestId("older-firmware-update")!), OLDER_FIRMWARE_UPDATE_TEXT);
    assert.doesNotMatch(text, /0\.1\.0|firmware version|BobFlight \d/i);
    assert.equal(r.hostRig.sent.filter((c) => /^(save|set |flash)/.test(c)).length, 0);
    r.unmount();
  });

  await test("missing scope token(s) → banner shown naming the missing scope token(s)", async () => {
    const scope = STORAGE_SCOPE.split(",").filter((token) => token !== "actual_rates" && token !== "dshot").join(",");
    const r = shellRig(makeHost(storageReply(14, scope)));
    r.render();
    assert.ok(await waitFor(() => !!banner()), pageText());
    const text = visibleText(banner()!);
    const reported = byTestId("older-firmware-reported");
    assert.ok(reported);
    // Pin the complete list independently of the production scope detector.
    assert.deepEqual(visibleText(reported).match(/missing: (.+)\.$/)?.[1].split(", "), [
      "dshot", "actual_rates", "failsafe", "beacon", "modes_aux", "level_tuning",
      "crsf_telemetry", "pid_extras", "profiles", "antigravity_dmin", "throttle_shaping", "motor_output_limit",
    ]);
    assert.match(text, /storage schema 14/);
    r.unmount();
  });

  await test("Firmware Flasher button navigates to the Firmware Flasher tab and never auto-flashes", async () => {
    const r = shellRig(makeHost(storageReply(13, STORAGE_SCOPE)));
    r.render();
    assert.ok(await waitFor(() => !!banner()), pageText());
    clickNav("Connect");
    assert.equal(navActive("Connect"), true);
    assert.equal(navActive("Flasher"), false);
    clickTestId("older-firmware-flasher");
    assert.equal(navActive("Flasher"), true, pageText());
    assert.equal(r.hostRig.sent.filter((c) => /^(bl|save|reboot)/.test(c)).length, 0, r.hostRig.sent.join(","));
    r.unmount();
  });

  await test("Dismiss hides the banner for the current session; disconnect/reconnect re-shows it", async () => {
    const hostRig = makeHost(storageReply(13, STORAGE_SCOPE));
    const r = shellRig(hostRig);
    r.render();
    assert.ok(await waitFor(() => !!banner()), pageText());
    clickTestId("older-firmware-dismiss");
    assert.equal(banner(), null, "dismissed for this session");
    hostRig.setConnected(false);
    r.ctx.connectionStatus = "disconnected";
    r.render();
    await sleep(20);
    assert.equal(banner(), null, "disconnected stays silent");
    hostRig.setConnected(true);
    r.ctx.connectionStatus = "connected";
    r.render();
    assert.ok(await waitFor(() => !!banner()), "reconnect re-evaluates and re-shows: " + pageText());
    r.unmount();
  });

  await test("host change resets dismissal and re-shows the banner", async () => {
    const first = makeHost(storageReply(13, STORAGE_SCOPE));
    const r = shellRig(first);
    r.render();
    assert.ok(await waitFor(() => !!banner()), pageText());
    clickTestId("older-firmware-dismiss");
    assert.equal(banner(), null);
    const second = makeHost(storageReply(13, STORAGE_SCOPE));
    r.ctx.host = second.host;
    r.render();
    assert.ok(await waitFor(() => !!banner()), "host change re-shows: " + pageText());
    r.unmount();
  });

  await test("storage read error / transient CLI failure → banner stays silent", async () => {
    const r = shellRig(makeHost(new Error("CLI timeout")));
    r.render();
    assert.ok(await waitFor(() => r.hostRig.sent.includes("storage")), r.hostRig.sent.join(","));
    await sleep(40);
    assert.equal(banner(), null, pageText());
    r.unmount();
  });

  await test("disconnected and loading states → banner stays silent", async () => {
    const disconnected = shellRig(makeHost(storageReply(13, STORAGE_SCOPE)), { connectionStatus: "disconnected" });
    disconnected.hostRig.setConnected(false);
    disconnected.render();
    await sleep(40);
    assert.equal(banner(), null, "disconnected");
    assert.equal(disconnected.hostRig.sent.includes("storage"), false, "no storage read while disconnected");
    disconnected.unmount();

    let release: ((raw: string) => void) | null = null;
    const pending = new Promise<string>((resolve) => { release = resolve; });
    const loading = shellRig(makeHost(pending));
    loading.render();
    assert.ok(await waitFor(() => loading.hostRig.sent.includes("storage")));
    assert.equal(banner(), null, "loading stays silent");
    release!(storageReply(13, STORAGE_SCOPE));
    assert.ok(await waitFor(() => !!banner()), pageText());
    loading.unmount();
  });

  await test("stale async response after disconnect or host change is ignored", async () => {
    let release: ((raw: string) => void) | null = null;
    const pending = new Promise<string>((resolve) => { release = resolve; });
    const first = makeHost(pending);
    const r = shellRig(first);
    r.render();
    assert.ok(await waitFor(() => first.sent.includes("storage")));
    first.setConnected(false);
    r.ctx.connectionStatus = "disconnected";
    r.render();
    release!(storageReply(13, STORAGE_SCOPE));
    await sleep(50);
    assert.equal(banner(), null, "stale reply after disconnect must not show: " + pageText());

    let releaseHost: ((raw: string) => void) | null = null;
    const pendingHost = new Promise<string>((resolve) => { releaseHost = resolve; });
    const slow = makeHost(pendingHost);
    r.ctx.host = slow.host;
    r.ctx.connectionStatus = "connected";
    slow.setConnected(true);
    r.render();
    assert.ok(await waitFor(() => slow.sent.includes("storage")));
    const current = makeHost(storageReply(14, STORAGE_SCOPE_V14));
    r.ctx.host = current.host;
    r.render();
    releaseHost!(storageReply(13, STORAGE_SCOPE));
    assert.ok(await waitFor(() => current.sent.includes("storage")));
    await sleep(50);
    assert.equal(banner(), null, "stale older-firmware reply after host change must not stick: " + pageText());
    r.unmount();
  });

  console.log(`PASS older-firmware UI: ${passed} tests`);
}

main().catch((e) => { console.error(e); process.exit(1); });
