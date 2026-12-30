/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * F2 follow-up (QA): a verified Save clears the FC's load error (settings_ok: yes),
 * so every save path must re-read status. Drives the REAL StoragePanel, RatesPage,
 * PidPage and FiltersPage on the real host adapter over the storage simulator
 * (FC boot: saved settings failed to load, settings_ok: no), next to the real App
 * Shell banner. After the verified Save, refreshStatus() must run, the banner must
 * clear and status.settings_ok must read "yes" without a manual Refresh status.
 * A failed Save must not refresh and must leave the banner up.
 */
import assert from "node:assert/strict";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { ReactElement } from "react";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { StoragePanel } from "../src/components/StoragePanel";
import { RatesPage } from "../src/pages/RatesPage";
import { PidPage } from "../src/pages/PidPage";
import { FiltersPage } from "../src/pages/FiltersPage";
import { SetupPage } from "../src/pages/SetupPage";
import { BeeperPage } from "../src/pages/BeeperPage";
import { CliPage } from "../src/pages/CliPage";
import { Shell, SETTINGS_NOT_LOADED_BANNER } from "../src/App";
import { createHostWithTransport } from "../src/protocol/createHost";
import { parseStatus, type ParsedStatus } from "@bobflight/protocol";
import { MockStorageFirmware, StorageSimTransportFactory } from "../../protocol/src/storage-sim";

const { container } = installFakeDom();
(globalThis as Record<string, unknown>).document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, ms = 8000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(5); }
  return pred();
}
const isEl = (n: unknown): n is FakeElement => !!n && (n as FakeElement).nodeType === 1;
function visibleText(n: FakeElement): string {
  if (n.hasAttribute("hidden")) return "";
  return n.childNodes.map((c) => (isEl(c) ? visibleText(c) : c.textContent)).join("");
}
const pageText = () => visibleText(container);
const isDisabled = (e: FakeElement) => e.disabled || e.hasAttribute("disabled");
const findButton = (text: string) => container.findAll((e) => e.tagName === "BUTTON" && visibleText(e).trim() === text)[0] ?? null;
function reactProps(e: FakeElement): Record<string, (ev: unknown) => void> {
  const k = Object.keys(e).find((x) => x.startsWith("__reactProps$"));
  assert.ok(k, "React props on the node");
  return (e as unknown as Record<string, Record<string, (ev: unknown) => void>>)[k];
}
function click(text: string) {
  const b = findButton(text);
  assert.ok(b, `button "${text}" rendered; text: ${pageText().slice(0, 400)}`);
  assert.ok(!isDisabled(b), `button "${text}" is enabled; text: ${pageText().slice(0, 400)}`);
  flushSync(() => reactProps(b).onClick({}));
}
function typeInto(id: string, value: string) {
  const el = container.findAll((e) => e.tagName === "INPUT" && e.getAttribute("id") === id)[0];
  assert.ok(el, `input #${id}`);
  flushSync(() => reactProps(el).onChange({ target: { value, checked: false } }));
}
const banner = () => container.findAll((e) => e.getAttribute("data-testid") === "settings-not-loaded-banner")[0] ?? null;

type Path = "storage" | "rates" | "pid" | "filters";
const PAGE: Record<Path, () => ReactElement> = { storage: () => <StoragePanel />, rates: () => <RatesPage />, pid: () => <PidPage />, filters: () => <FiltersPage /> };
const SAVE_BUTTON: Record<Path, string> = { storage: "Save to controller", rates: "Save to controller", pid: "Save", filters: "Save" };
const SAVED_TEXT: Record<Path, RegExp> = {
  storage: /Saved to controller flash and verified/,
  rates: /Saved to controller flash and read back\./,
  pid: /Saved to controller flash and verified\./,
  filters: /saved/,
};

async function rig(failSave = false, loopRate = false) {
  // FC booted with saved settings that failed to load: status settings_ok: no.
  const fw = new MockStorageFirmware({ mock: { settingsLoadError: true, ...(loopRate ? { loopRateScenario: "8000/2" as const } : {}) } });
  if (failSave) fw.failNextSave = "storage_io";
  let verifiedSaves = 0;
  fw.afterReply = (line) => { if (line === "save" && fw.state === "saved" && fw.lastError === "none") verifiedSaves++; };
  const host = createHostWithTransport(new StorageSimTransportFactory(fw));
  await host.connect({ path: "sim://bobflight-storage", transport: "serial" });
  let root: Root | null = createRoot(container as never);
  let current: (() => ReactElement) | null = null;
  // Fresh elements each time: React bails out of re-rendering a referentially identical element.
  const rerender = () => { if (root && current) { const el = current(); flushSync(() => root!.render(el)); } };
  const stats = { refreshCalls: 0 };
  const ctx: Record<string, unknown> = {
    host, connectionStatus: "connected", lastError: null, setLastError: () => {}, version: "BobFlight sim", status: null,
    cliLines: [] as string[], appendCli: (l: string) => { (ctx.cliLines as string[]).push(l); }, clearCli: () => {}, postFlashGate: false, setPostFlashGate: () => {},
    refreshStatus: async () => {
      stats.refreshCalls++;
      // FW: a verified persist_save() clears load_error, so status reports settings_ok: yes from then on.
      const raw = String(await host.sendCommand("status")).replace(/settings_ok: (yes|no)/, `settings_ok: ${verifiedSaves > 0 ? "yes" : "no"}`);
      ctx.status = parseStatus(raw) as ParsedStatus;
      setTimeout(rerender, 0);
    },
    pollAfterConnect: async () => {}, clearPostFlashGateAfterReconnect: async () => true,
  };
  (globalThis as Record<string, unknown>).__setupTestHost = ctx;
  return {
    fw, host, ctx, stats,
    render(make: () => ReactElement) { current = make; rerender(); },
    async refresh() { await (ctx.refreshStatus as () => Promise<void>)(); },
    async done() { if (root) root.unmount(); root = null; await host.disconnect(); await sleep(10); },
  };
}

async function loadPage(r: Awaited<ReturnType<typeof rig>>, p: Path) {
  if (p === "storage") {
    assert.ok(await waitFor(() => /^Controller flash · /.test(container.findAll((e) => e.getAttribute("data-testid") === "storage-status").map(visibleText)[0] ?? "")), `storage loaded: ${pageText().slice(0, 300)}`);
    r.fw.markDirty();
    return;
  }
  const probe = p === "rates" ? "rate_max_pitch" : p === "pid" ? "pid_roll_p" : "gyro_lpf_hz";
  assert.ok(await waitFor(() => { const el = container.findAll((e) => e.tagName === "INPUT" && e.getAttribute("id") === probe)[0]; return !!el && el.value !== "" && Number(el.value) !== 0 && !!findButton(SAVE_BUTTON[p]); }), `${p} loaded: ${pageText().slice(0, 300)}`);
  await sleep(400);
  const el = container.findAll((e) => e.tagName === "INPUT" && e.getAttribute("id") === probe)[0];
  const cur = Number(el.value);
  typeInto(probe, String(p === "rates" ? cur + 50 : p === "pid" ? +(cur + 0.001).toFixed(4) : cur === 320 ? 300 : 320));
  await sleep(50);
}

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); } catch (e) { console.log("FAIL " + name); throw e; }
  passed++; console.log("PASS " + name);
}

async function main() {
  for (const p of ["storage", "rates", "pid", "filters"] as Path[]) {
    await test(`${p}: settings_ok no -> verified Save -> refreshStatus() runs -> settings-not-loaded banner clears, status.settings_ok yes`, async () => {
      const r = await rig();
      r.render(() => <div>{PAGE[p]()}<Shell /></div>);
      await r.refresh();
      assert.ok(await waitFor(() => !!banner()), `banner shown before Save; status ${JSON.stringify((r.ctx.status as ParsedStatus)?.settings_ok)}`);
      assert.equal(banner()!.getAttribute("role"), "alert");
      assert.equal(visibleText(banner()!).trim(), SETTINGS_NOT_LOADED_BANNER, "frozen banner copy unchanged");
      assert.equal((r.ctx.status as ParsedStatus).settings_ok, "no");
      await loadPage(r, p);
      const before = r.stats.refreshCalls;
      click(SAVE_BUTTON[p]);
      assert.ok(await waitFor(() => SAVED_TEXT[p].test(pageText()) && r.fw.count("save") >= 1), `${p} save verified: ${pageText().slice(-500)}`);
      assert.ok(await waitFor(() => r.stats.refreshCalls > before), `${p}: refreshStatus() ran after the verified Save`);
      assert.ok(await waitFor(() => banner() === null), `${p}: banner cleared without manual Refresh status`);
      assert.equal((r.ctx.status as ParsedStatus).settings_ok, "yes", `${p}: status.settings_ok updated to yes`);
      await r.done();
    });
  }

  await test("storage: failed Save -> no refreshStatus(), banner stays (settings_ok no)", async () => {
    const r = await rig(true);
    r.render(() => <div><StoragePanel /><Shell /></div>);
    await r.refresh();
    assert.ok(await waitFor(() => !!banner()), "banner shown");
    await loadPage(r, "storage");
    const before = r.stats.refreshCalls;
    click("Save to controller");
    assert.ok(await waitFor(() => r.fw.count("save") >= 1), "save sent");
    await sleep(600);
    assert.equal(r.stats.refreshCalls, before, "no status refresh after a failed Save");
    assert.equal(r.fw.count("save"), 1, "no automatic retry after refusal");
    assert.equal(r.fw.state, "error");
    assert.equal(r.fw.lastError, "storage_io");
    const feedback = (id: string) => container.findAll((e) => e.getAttribute("data-testid") === id).map(visibleText);
    assert.match(feedback("storage-error")[0] ?? "", /Save and restore are blocked/);
    assert.deepEqual(feedback("storage-error-detail"), ["Controller reply: save failed: storage_io"]);
    assert.doesNotMatch(pageText(), /Saved to controller flash and verified/i);
    assert.ok(banner(), "banner stays after a failed Save");
    assert.equal((r.ctx.status as ParsedStatus).settings_ok, "no");
    await r.done();
  });


  await test("setup: settings_ok no -> Save loop rate succeeds -> refreshStatus() runs -> settings-not-loaded banner clears, status.settings_ok yes", async () => {
    const r = await rig(false, true);
    r.render(() => <div><SetupPage /><Shell /></div>);
    await r.refresh();
    assert.ok(await waitFor(() => !!banner()), "banner shown before Save");
    assert.ok(await waitFor(() => { const b = findButton("Save loop rate"); return !!b && !isDisabled(b); }), `loop-rate setting available: ${pageText().slice(0, 400)}`);
    const before = r.stats.refreshCalls;
    click("Save loop rate");
    assert.ok(await waitFor(() => r.fw.count("save") >= 1 && /Saved to controller flash\. Reboot the controller/.test(pageText())), `loop rate saved: ${pageText().slice(-500)}`);
    assert.ok(await waitFor(() => r.stats.refreshCalls > before), "setup: refreshStatus() ran after the verified Save");
    assert.ok(await waitFor(() => banner() === null), "setup: banner cleared without manual Refresh status");
    assert.equal((r.ctx.status as ParsedStatus).settings_ok, "yes");
    await r.done();
  });

  await test("setup: failed Save loop rate -> no refreshStatus(), banner stays (settings_ok no)", async () => {
    const r = await rig(true, true);
    r.render(() => <div><SetupPage /><Shell /></div>);
    await r.refresh();
    assert.ok(await waitFor(() => !!banner()), "banner shown");
    assert.ok(await waitFor(() => { const b = findButton("Save loop rate"); return !!b && !isDisabled(b); }), "loop-rate setting available");
    const before = r.stats.refreshCalls;
    click("Save loop rate");
    assert.ok(await waitFor(() => r.fw.count("save") >= 1), "save sent");
    await sleep(800);
    assert.equal(r.stats.refreshCalls, before, "no status refresh after a failed loop-rate Save");
    assert.ok(banner(), "banner stays after a failed loop-rate Save");
    assert.equal((r.ctx.status as ParsedStatus).settings_ok, "no");
    await r.done();
  });

  async function cliSend(text: string) {
    const input = container.findAll((e) => e.tagName === "INPUT" && e.getAttribute("id") === "cli-input")[0];
    assert.ok(input, "CLI input");
    flushSync(() => reactProps(input).onChange({ target: { value: text } }));
    const form = container.findAll((e) => e.tagName === "FORM")[0];
    flushSync(() => reactProps(form).onSubmit({ preventDefault() {} }));
  }

  await test("cli: settings_ok no -> typed ` SAVE ` -> refreshStatus() runs -> settings-not-loaded banner clears, status.settings_ok yes", async () => {
    const r = await rig();
    r.render(() => <div><CliPage /><Shell /></div>);
    await r.refresh();
    assert.ok(await waitFor(() => !!banner()), "banner shown before save");
    const before = r.stats.refreshCalls;
    await cliSend(" SAVE ");
    assert.ok(await waitFor(() => r.fw.count("save") >= 1), "CLI save sent");
    assert.ok(await waitFor(() => r.stats.refreshCalls > before), "cli: refreshStatus() ran after save");
    assert.ok(await waitFor(() => banner() === null), "cli: banner cleared without manual Refresh status");
    assert.equal((r.ctx.status as ParsedStatus).settings_ok, "yes");
    await r.done();
  });

  await test("cli: a command that does not save (version) does not refresh status; banner stays", async () => {
    const r = await rig();
    r.render(() => <div><CliPage /><Shell /></div>);
    await r.refresh();
    assert.ok(await waitFor(() => !!banner()), "banner shown");
    const before = r.stats.refreshCalls;
    await cliSend("version");
    assert.ok(await waitFor(() => r.fw.log.includes("version")), "version sent");
    await sleep(400);
    assert.equal(r.stats.refreshCalls, before, "no refresh for version");
    assert.ok(banner(), "banner stays");
    await r.done();
  });

  async function beeperDirty() {
    assert.ok(await waitFor(() => { const el = container.findAll((e) => e.tagName === "SELECT" && e.getAttribute("id") === "dshot_beacon_tone")[0]; return !!el && !!findButton("Save"); }), "beeper loaded: " + pageText().slice(0, 400));
    await sleep(200);
    const sel = container.findAll((e) => e.tagName === "SELECT" && e.getAttribute("id") === "dshot_beacon_tone")[0];
    flushSync(() => reactProps(sel).onChange({ target: { value: "2" } }));
    await sleep(50);
  }

  await test("beeper: settings_ok no -> verified Save -> refreshStatus() runs -> settings-not-loaded banner clears, status.settings_ok yes", async () => {
    const r = await rig();
    r.render(() => <div><BeeperPage /><Shell /></div>);
    await r.refresh();
    assert.ok(await waitFor(() => !!banner()), "banner shown before Save");
    await beeperDirty();
    const before = r.stats.refreshCalls;
    click("Save");
    assert.ok(await waitFor(() => r.fw.count("save") >= 1 && /saved: /.test(pageText())), "beeper save verified: " + pageText().slice(-500));
    assert.ok(await waitFor(() => r.stats.refreshCalls > before), "beeper: refreshStatus() ran after the verified Save");
    assert.ok(await waitFor(() => banner() === null), "beeper: banner cleared without manual Refresh status");
    assert.equal((r.ctx.status as ParsedStatus).settings_ok, "yes");
    await r.done();
  });

  await test("beeper: failed Save -> no refreshStatus(), banner stays (settings_ok no)", async () => {
    const r = await rig(true);
    r.render(() => <div><BeeperPage /><Shell /></div>);
    await r.refresh();
    assert.ok(await waitFor(() => !!banner()), "banner shown");
    await beeperDirty();
    const before = r.stats.refreshCalls;
    click("Save");
    assert.ok(await waitFor(() => r.fw.count("save") >= 1 && /save failed/.test(pageText())), "beeper save failed: " + pageText().slice(-500));
    await sleep(800);
    assert.equal(r.stats.refreshCalls, before, "no status refresh after a failed Beeper Save");
    assert.ok(banner(), "banner stays after a failed Beeper Save");
    assert.equal((r.ctx.status as ParsedStatus).settings_ok, "no");
    await r.done();
  });

  console.log("PASS F2 post-Save status refresh: " + passed + " tests");
}
const guard = setTimeout(() => { console.error("timeout"); process.exit(1); }, 120000);
main().then(() => clearTimeout(guard)).catch((e) => { clearTimeout(guard); console.error(e); process.exit(1); });
