/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * F2 (Audit 2): saved settings failed to load -> arming blocked (settings-not-loaded),
 * status settings_ok: yes|no. Checks the protocol parser (settings_ok:no in
 * failClosedReasons, absent on older firmware), the frozen token order and
 * ARM_REFUSAL_TEXT, the mock FC, the StatusPage settings_ok card (status-card-warn)
 * and disabled Arm check reason, and the App Shell role="alert" banner with the
 * exact frozen copy on every tab.
 */
import assert from "node:assert/strict";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { ARM_REFUSAL_TOKENS, ARM_REFUSAL_TEXT, mockArmRefusal, mockArmSwitchEdge, parseStatus as parseProtocolStatus } from "@bobflight/protocol";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { StatusPage } from "../src/pages/StatusPage";
import { Shell, SETTINGS_NOT_LOADED_BANNER } from "../src/App";
import { MockBobFlightHost } from "../src/protocol/mockHost";
import { parseStatus, shouldDisableArm, statusArmRefusal } from "../src/protocol/parseStatus";
import type { CliCommand } from "../src/protocol/types";

const BANNER = "Saved settings failed to load at boot. The controller is running defaults and arming is blocked (settings-not-loaded). Check Storage for last_error and Save verified settings, or update firmware if settings were written by newer firmware.";
const REFUSAL_TEXT = "Saved settings failed to load at boot; controller is running defaults. Check Storage and Save (or update firmware) before arming.";

const { container } = installFakeDom();
const isEl = (n: unknown): n is FakeElement => !!n && (n as { nodeType?: number }).nodeType === 1;
function visibleText(n: FakeElement): string {
  if (n.hasAttribute("hidden")) return "";
  return n.childNodes.map((c) => (isEl(c) ? visibleText(c) : (c as unknown as { textContent: string }).textContent)).join("");
}
const byTestId = (id: string) => container.findAll((e) => e.getAttribute("data-testid") === id)[0] ?? null;
let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try { await fn(); } catch (e) { console.log("FAIL " + name); throw e; }
  passed++; console.log("PASS " + name);
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, ms = 2000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(10); }
  return pred();
}

function statusCards(): Map<string, FakeElement> {
  const m = new Map<string, FakeElement>();
  for (const e of container.findAll((c) => c.getAttribute("class")?.split(" ").includes("status-card") ?? false)) {
    const k = e.findAll((c) => c.getAttribute("class") === "k")[0];
    if (k) m.set(visibleText(k), e);
  }
  return m;
}

async function main() {
  await test("parser: settings_ok no -> failClosedReasons settings_ok:no; yes or absent (older firmware) -> not", () => {
    const base = "board: kakute_f7_hdv\r\ngyro_ok: yes\r\narm: disarmed\r\narm_cli: check\r\nfailsafe: ok\r\n";
    const no = parseProtocolStatus(base + "settings_ok: no\r\n");
    assert.equal(no.settings_ok, "no");
    assert.ok(no.failClosedReasons.includes("settings_ok:no"));
    assert.equal(no.failClosed, true);
    const yes = parseProtocolStatus(base + "settings_ok: yes\r\n");
    assert.equal(yes.settings_ok, "yes");
    assert.ok(!yes.failClosedReasons.includes("settings_ok:no"));
    const old = parseProtocolStatus(base);
    assert.equal(old.settings_ok, undefined, "absent on older firmware");
    assert.ok(!old.failClosedReasons.some((r) => r.startsWith("settings_ok")));
    assert.equal(old.failClosed, false);
    const ui = parseStatus(base + "settings_ok: no\r\n");
    assert.equal(shouldDisableArm(ui), true);
    assert.equal(statusArmRefusal(ui), "Disabled while status shows settings_ok: no");
    assert.equal(shouldDisableArm(parseStatus(base)), false);
    assert.equal(statusArmRefusal(parseStatus(base)), null);
  });

  await test("token: settings-not-loaded right after no-motor-output and before receiver-stale, frozen text", () => {
    const i = ARM_REFUSAL_TOKENS.indexOf("settings-not-loaded" as never);
    assert.ok(i > 0);
    assert.equal(ARM_REFUSAL_TOKENS[i - 1], "no-motor-output");
    assert.equal(ARM_REFUSAL_TOKENS[i + 1], "receiver-stale");
    assert.equal(ARM_REFUSAL_TOKENS.length, 19);
    assert.equal(ARM_REFUSAL_TEXT["settings-not-loaded"], REFUSAL_TEXT);
  });

  await test("mock FC: settingsLoadError -> status settings_ok: no, arm refused: settings-not-loaded, switch cannot arm; default yes", async () => {
    const mock = new MockBobFlightHost({ connectDelayMs: 0, gyroHealthy: true });
    await mock.connect({ path: "mock://bobflight", baudRate: 115200 } as never);
    mock.setMockGates({ failsafeActive: false });
    assert.match(String(await mock.sendCommand("status" as CliCommand)), /\r\nfailsafe: ok\r\nsettings_ok: yes\r\n/);
    mock.setMockGates({ settingsLoadError: true });
    assert.match(String(await mock.sendCommand("status" as CliCommand)), /\r\nfailsafe: ok\r\nsettings_ok: no\r\n/);
    assert.equal(String(await mock.sendCommand("arm" as CliCommand)), "arm refused: settings-not-loaded");
    const s = { armed: false, gyroOk: true, failsafeActive: false, armSwitchOn: false, settingsLoadError: true };
    assert.equal(mockArmRefusal(s), "settings-not-loaded");
    assert.equal(mockArmSwitchEdge(s, true), false);
    assert.equal(mockArmRefusal({ ...s, settingsLoadError: false }), "arm-switch-required");
    mock.setMockGates({ settingsLoadError: false });
    assert.match(String(await mock.sendCommand("status" as CliCommand)), /settings_ok: yes/);
    await mock.disconnect();
  });

  async function statusRig(settings: boolean) {
    const mock = new MockBobFlightHost({ connectDelayMs: 0, gyroHealthy: true });
    await mock.connect({ path: "mock://bobflight", baudRate: 115200 } as never);
    mock.setMockGates({ failsafeActive: false, settingsLoadError: settings });
    const root: Root = createRoot(container as never);
    const ctx: Record<string, unknown> = {
      host: { getConnectionStatus: () => mock.getConnectionStatus(), sendCommand: (cmd: CliCommand) => mock.sendCommand(cmd) },
      connectionStatus: "connected", version: "BobFlight test", status: null, cliLines: [],
      appendCli: () => {},
      refreshStatus: async () => { ctx.status = parseStatus(await mock.sendCommand("status" as CliCommand)); flushSync(() => root.render(<StatusPage />)); },
      setLastError: () => {},
    };
    (globalThis as Record<string, unknown>).__setupTestHost = ctx;
    await (ctx.refreshStatus as () => Promise<void>)();
    return { mock, root };
  }

  await test("StatusPage: settings_ok card right after failsafe, status-card-warn on no, Arm check disabled from status", async () => {
    const r = await statusRig(true);
    const cards = statusCards();
    const keys = [...cards.keys()];
    assert.equal(keys[keys.indexOf("failsafe") + 1], "settings_ok", keys.join(","));
    const card = cards.get("settings_ok")!;
    assert.equal(visibleText(card.findAll((c) => c.getAttribute("class") === "v")[0]), "no");
    assert.ok(card.getAttribute("class")!.split(" ").includes("status-card-warn"));
    const b = container.findAll((e) => e.tagName === "BUTTON" && visibleText(e).trim() === "Arm check…")[0];
    assert.ok(b && (b.disabled || b.hasAttribute("disabled")), "Arm check disabled");
    assert.equal(b.getAttribute("title"), "Disabled while status shows settings_ok: no");
    r.root.unmount(); await r.mock.disconnect();

    const ok = await statusRig(false);
    const c2 = statusCards().get("settings_ok")!;
    assert.equal(visibleText(c2.findAll((c) => c.getAttribute("class") === "v")[0]), "yes");
    assert.ok(!c2.getAttribute("class")!.split(" ").includes("status-card-warn"));
    ok.root.unmount(); await ok.mock.disconnect();
  });

  await test("App Shell: role=alert banner with the exact frozen copy iff connected and settings_ok no", async () => {
    assert.equal(SETTINGS_NOT_LOADED_BANNER, BANNER);
    const shellHost = new MockBobFlightHost({ connectDelayMs: 0, gyroHealthy: true });
    const root: Root = createRoot(container as never);
    const render = (connectionStatus: string, status: unknown) => {
      (globalThis as Record<string, unknown>).__setupTestHost = { connectionStatus, status, postFlashGate: false, host: shellHost, version: null, cliLines: [], lastError: null, refreshStatus: async () => {}, setLastError: () => {}, appendCli: () => {} };
      flushSync(() => root.render(<Shell />));
    };
    render("connected", parseStatus("gyro_ok: yes\r\nfailsafe: ok\r\nsettings_ok: no\r\n"));
    const banner = byTestId("settings-not-loaded-banner");
    assert.ok(banner, "banner shown");
    assert.equal(banner.getAttribute("role"), "alert");
    assert.equal(visibleText(banner).trim(), BANNER);
    // Visible on every tab: the banner sits outside <main>, above the tab pages.
    assert.equal(banner.parentNode && (banner.parentNode as unknown as FakeElement).getAttribute("class"), "app-shell");
    render("connected", parseStatus("gyro_ok: yes\r\nfailsafe: ok\r\nsettings_ok: yes\r\n"));
    assert.equal(byTestId("settings-not-loaded-banner"), null, "settings_ok yes: no banner");
    render("connected", parseStatus("gyro_ok: yes\r\nfailsafe: ok\r\n"));
    assert.equal(byTestId("settings-not-loaded-banner"), null, "older firmware (absent): no banner");
    render("disconnected", parseStatus("settings_ok: no\r\n"));
    assert.equal(byTestId("settings-not-loaded-banner"), null, "not connected: no banner");
    render("connected", null);
    assert.equal(byTestId("settings-not-loaded-banner"), null, "no status yet: no banner");
    root.unmount();
    await waitFor(() => true);
  });

  console.log("PASS F2 settings-not-loaded Configurator: " + passed + " tests");
}
const guard = setTimeout(() => { console.error("timeout"); process.exit(1); }, 60000);
main().then(() => clearTimeout(guard)).catch((e) => { clearTimeout(guard); console.error(e); process.exit(1); });
