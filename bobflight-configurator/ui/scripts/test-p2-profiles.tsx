/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * P2 profile selectors on the PID and Rates tabs (fakeDom harness, useHost stubbed), over the real
 * BobFlightCliClient (createHostWithTransport) and the simulated controller. `fw.log` is every line on the wire.
 *  - a switch sends one `set`, then re-reads all values, extras and the rate curve;
 *  - armed, motor bench, post-flash gate, a pending save or switch: selector disabled, nothing sent;
 *  - a refused switch keeps the page's edits; Save after a switch writes the new profile only;
 *  - pre-P2 firmware: disabled with "Requires newer firmware" and no *_profile command,
 *    also after swapping a P2 board for a pre-P2 board with the tab open;
 *  - a restored backup shows the restored profile and its values;
 *  - the Presets tab previews and applies against the active profile.
 */
import assert from "node:assert/strict";
import { cloneElement, type ReactElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { PidPage } from "../src/pages/PidPage";
import { PresetsPage } from "../src/pages/PresetsPage";
import { RatesPage } from "../src/pages/RatesPage";
import { StoragePanel } from "../src/components/StoragePanel";
import { createHostWithTransport } from "../src/protocol/createHost";
import { MockStorageFirmware, StorageSimTransportFactory, type StorageSimOptions } from "../../protocol/src/storage-sim";
import { STORAGE_SCOPE_V14_N12, STORAGE_SCOPE_V14_P2 } from "../../protocol/src/storage";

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
/** The value React renders for the select (the fake DOM has no option matching of its own). */
const chosen = (id: string) => String((reactProps(input(id)) as unknown as { value: string }).value);
const change = (id: string, v: string) => flushSync(() => reactProps(input(id)).onChange({ target: { value: v }, currentTarget: { value: v } }));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, what: string, ms = 6000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (pred()) return; } catch { /* not rendered yet */ } await sleep(5); }
  assert.fail(`timed out: ${what}\n${text().slice(0, 1500)}`);
}
const curve = (axis: string) => String(container.findAll((e) => e.getAttribute("data-axis") === axis)[0]?.getAttribute("d"));

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); } catch (e) { console.log("FAIL " + name); throw e; }
  passed++; console.log("PASS " + name);
}

type Selector = "pid_profile" | "rate_profile";
interface PageCase { selector: Selector; page: ReactElement; id: string; /** field shown for the profile */ field: string; key: string; values: [string, string, string]; saveLabel: string }
const CASES: PageCase[] = [
  { selector: "pid_profile", page: <PidPage />, id: "pid-profile", field: "tpa_rate", key: "tpa_rate", values: ["11", "22", "33"], saveLabel: "Save" },
  { selector: "rate_profile", page: <RatesPage />, id: "rate-profile", field: "rate_max_roll", key: "rate_max_roll", values: ["610", "720", "830"], saveLabel: "Save to controller" },
];
const isProfile = (l: string) => /_profile\b/.test(l);

async function mount(c: PageCase, o: StorageSimOptions = {}, over: Record<string, unknown> = {}, { tuned = true } = {}) {
  const fw = new MockStorageFirmware(o);
  const host = createHostWithTransport(new StorageSimTransportFactory(fw));
  const connect = async () => { await host.connect({ path: "sim://bobflight-storage", transport: "serial" }); await sleep(20); };
  await connect();
  /** Three different profiles, profile 1 active. */
  const tune = async () => {
    for (const n of [3, 2, 1]) {
      assert.match(await host.sendCommand(`set ${c.selector} ${n}` as never), /^ok /);
      assert.match(await host.sendBackupCommand!(`set ${c.key} ${c.values[n - 1]}`), /^ok /);
    }
    fw.state = "saved";
  };
  if (tuned) await tune();
  fw.log.length = 0;
  let refreshes = 0;
  const ctx: Record<string, unknown> = {
    host, connectionStatus: "connected", lastError: null, setLastError: () => {}, version: "BobFlight sim", status: null,
    cliLines: [], appendCli: () => {}, clearCli: () => {}, postFlashGate: false, setPostFlashGate: () => {},
    refreshStatus: async () => { refreshes++; }, ...over,
  };
  (globalThis as Record<string, unknown>).__setupTestHost = ctx;
  let root: Root = createRoot(container as never);
  // A new element each time, so a changed context is seen (as the real provider would do).
  const render = () => flushSync(() => root.render(cloneElement(c.page)));
  render();
  return {
    fw, host, ctx, tune, connect, render, refreshes: () => refreshes,
    set(next: Record<string, unknown>) { Object.assign(ctx, next); render(); },
    /** The page finished loading and shows this profile. */
    shows: (n: 1 | 2 | 3) => waitFor(() => chosen(c.selector) === String(n) && value(c.field) === c.values[n - 1] && !isDisabled(input(c.selector)), `${c.selector} ${n} with ${c.values[n - 1]}`),
    leave() { root.unmount(); },
    open() { root = createRoot(container as never); render(); },
    async done() { root.unmount(); await host.disconnect(); await sleep(10); },
  };
}

async function main() {
  await test("Rates reload protects rate, throttle, mixed and preview drafts with one confirmation", async () => {
    const c = CASES.find(item => item.selector === "rate_profile")!;
    const r = await mount(c);
    const throttle = "throttle_mid";
    const loaded = async () => {
      await r.shows(1);
      await waitFor(() => !!byAttr("id", throttle) && value(throttle) !== "", "throttle readback");
    };
    const original = window.confirm;
    const prompts: string[] = [];
    let accept = false;
    window.confirm = message => { prompts.push(String(message)); return accept; };
    try {
      await loaded();
      const initial = value(throttle);
      const edited = initial === "65" ? "60" : "65";
      const calls: string[] = [];
      // Keep the host identity stable so the observer cannot start another load.
      for (const key of ["getAllSettings", "sendCommand", "setSetting", "saveSettings"] as const) {
        const fn = r.host[key];
        Object.defineProperty(r.host, key, {value: (...args: unknown[]) => {
          calls.push(key);
          return Reflect.apply(fn, r.host, args);
        }});
      }
      calls.length = r.fw.log.length = 0;
      click("Reload controller");
      await loaded();
      assert.deepEqual(prompts, []);
      const reads = [...r.fw.log];
      assert.ok(reads.includes("storage") && !reads.some(line => /^(set |save)/.test(line)));
      const cancel = async (draft: string, mid?: string) => {
        calls.length = r.fw.log.length = 0;
        click("Reload controller");
        await sleep(30);
        assert.deepEqual(calls, []);
        assert.deepEqual(r.fw.log, []);
        assert.equal(value(c.field), draft);
        if (mid !== undefined) assert.equal(value(throttle), mid);
        assert.deepEqual(prompts.splice(0), ["Discard the edits on this page that were not sent to the FC?"]);
      };
      change(throttle, edited);
      await cancel(c.values[0], edited);
      change(throttle, "");
      await cancel(c.values[0], "");
      change(throttle, initial);
      change(c.field, "740");
      await cancel("740", initial);
      change(c.field, "");
      await cancel("", initial);
      change(throttle, edited);
      await cancel("", edited);
      accept = true;
      click("Reload controller");
      await loaded();
      assert.equal(value(throttle), initial);
      assert.equal(prompts.splice(0).length, 1);
      assert.deepEqual(r.fw.log, reads);
      accept = false;
      click("Local preview");
      change(c.field, "780");
      await cancel("780");
    } finally {
      window.confirm = original;
      await r.done();
    }
  });

  for (const c of CASES) {
    const P = c.selector;

    await test(`${P}: 1 -> 2 -> 3 -> 1 sends one set each and re-reads every value`, async () => {
      const r = await mount(c);
      await r.shows(1);
      assert.deepEqual(container.findAll((e) => e.getAttribute("id") === P)[0].findAll((e) => e.tagName === "OPTION").map((e) => visibleText(e)), ["1", "2", "3"]);
      const page = visibleText(container as unknown as FakeElement);
      assert.ok(page.indexOf(P === "pid_profile" ? "PID profile" : "Rate profile") >= 0);
      let lastCurve = P === "rate_profile" ? curve("roll") : "";
      for (const n of [2, 3, 1] as const) {
        r.fw.log.length = 0;
        change(P, String(n));
        assert.ok(isDisabled(input(P)), "locked while switching");
        assert.ok(isDisabled(input(P === "pid_profile" ? "pid_roll_p" : c.field)), "fields locked while switching");
        await r.shows(n);
        assert.deepEqual(r.fw.log.filter((l) => l.startsWith("set ")), [`set ${P} ${n}`], "one set, nothing else");
        const after = r.fw.log.slice(r.fw.log.indexOf(`set ${P} ${n}`) + 1);
        const keys = P === "pid_profile"
          ? ["pid_roll_p", "pid_pitch_i", "pid_yaw_d", "pid_roll_f", "pid_pitch_f", "pid_yaw_f", "tpa_rate", "tpa_breakpoint", "iterm_relax", "iterm_relax_cutoff_hz"]
          : ["roll", "pitch", "yaw"].flatMap((a) => [`rate_center_${a}`, `rate_max_${a}`, `rate_expo_${a}`]);
        for (const k of keys) assert.ok(after.includes("get " + k), "re-read " + k);
        assert.ok(after.includes("storage") && after.includes("get " + P));
        assert.ok(byTestId(c.id + "-message"), "says it is not saved yet");
        if (P === "rate_profile") { assert.notEqual(curve("roll"), lastCurve, "the curve follows the profile"); lastCurve = curve("roll"); }
      }
      assert.equal(r.fw.count("save"), 0, "a switch never saves");
      await r.done();
    });

    await test(`${P}: Save after a switch keeps the other profiles`, async () => {
      const r = await mount(c);
      await r.shows(1);
      change(P, "2");
      await r.shows(2);
      await waitFor(() => !isDisabled(button(c.saveLabel)!), "Save offered after a switch");
      r.fw.log.length = 0;
      click(c.saveLabel);
      await waitFor(() => r.fw.count("save") === 1, "saved");
      await r.shows(2);
      assert.ok(!r.fw.log.some((l) => l.startsWith("set ") && isProfile(l)), "Save does not switch");
      for (const n of [1, 3, 2] as const) { change(P, String(n)); await r.shows(n); }
      await r.done();
    });

    await test(`${P}: armed, motor bench, calibration and post-flash gate disable the selector`, async () => {
      const blocked: [string, StorageSimOptions, Record<string, unknown>][] = [
        ["storage armed", { armed: true }, {}],
        ["status armed", {}, { status: { arm: "armed" } }],
        ["motor bench", { benchActive: true }, {}],
        ["calibration", { calibrationActive: true }, {}],
        ["post-flash gate", {}, { postFlashGate: true }],
      ];
      for (const [name, options, over] of blocked) {
        const r = await mount(c, options, over);
        await sleep(150);
        if (name !== "post-flash gate" || P === "pid_profile") await waitFor(() => !!byTestId(c.id + "-blocked"), name);
        assert.ok(isDisabled(input(P)), name);
        r.fw.log.length = 0;
        change(P, "2"); // a stale event on a disabled control
        await sleep(60);
        assert.equal(r.fw.log.filter((l) => l.startsWith("set ")).length, 0, name + ": nothing sent");
        await r.done();
      }
    });

    await test(`${P}: one switch at a time, and none while a save is running`, async () => {
      const r = await mount(c, { saveMs: 150 });
      await r.shows(1);
      change(P, "2");
      change(P, "3");
      await r.shows(2);
      assert.equal(r.fw.log.filter((l) => l.startsWith(`set ${P}`)).length, 1);
      await waitFor(() => !isDisabled(button(c.saveLabel)!), "Save");
      click(c.saveLabel);
      await waitFor(() => r.fw.count("save") === 1, "save sent");
      assert.ok(isDisabled(input(P)), "locked while saving");
      change(P, "3");
      await r.shows(2);
      assert.equal(r.fw.log.filter((l) => l.startsWith(`set ${P}`)).length, 1, "nothing sent during the save");
      await r.done();
    });

    await test(`${P}: a refused switch shows the reply and keeps the edits`, async () => {
      const r = await mount(c);
      await r.shows(1);
      /* P4: the throttle shaping section reads its keys after the Rates page is ready. */
      if (P === "rate_profile") await waitFor(() => !!byTestId("throttle-shaping") && value("throttle_boost") !== "", "P4 section loaded");
      const edit = P === "pid_profile" ? "pid_roll_p" : "rate_max_pitch";
      change(edit, P === "pid_profile" ? "0.0044" : "555");
      r.fw.replyOnce.set(`set ${P} 2`, ["set failed: armed\r\n"]);
      r.fw.log.length = 0;
      change(P, "2");
      await waitFor(() => !!byTestId(c.id + "-error") && !isDisabled(input(P)), "error shown");
      assert.match(visibleText(byTestId(c.id + "-error")!), /set failed: armed/);
      assert.equal(chosen(P), "1");
      assert.equal(value(edit), P === "pid_profile" ? "0.0044" : "555", "edit kept");
      assert.deepEqual(r.fw.log, [`set ${P} 2`]);
      await r.done();
    });

    await test(`${P}: an unreadable reply re-reads the controller instead of guessing`, async () => {
      const r = await mount(c);
      await r.shows(1);
      r.fw.replyOnce.set(`set ${P} 3`, ["garbled\r\n"]);
      change(P, "3");
      await waitFor(() => !!byTestId(c.id + "-error"), "error shown");
      await r.shows(1);
      await r.done();
    });

    await test(`${P}: pre-P2 firmware is honestly disabled with no *_profile command`, async () => {
      const r = await mount(c, { scope: STORAGE_SCOPE_V14_N12 }, {}, { tuned: false });
      await waitFor(() => !!byTestId(c.id + "-unsupported"), "unsupported note");
      assert.equal(visibleText(byTestId(c.id + "-unsupported")!), "Requires newer firmware");
      assert.ok(isDisabled(input(P)));
      change(P, "2");
      await sleep(80);
      assert.deepEqual(r.fw.log.filter(isProfile), []);
      assert.ok(!isDisabled(input(P === "pid_profile" ? "pid_roll_p" : "rate_max_roll")), "the rest of the page works");
      await r.done();
    });

    await test(`${P}: P2 board swapped for a pre-P2 board with the tab open, and back`, async () => {
      const r = await mount(c);
      await r.shows(1);
      change(P, "2");
      await r.shows(2);
      await r.host.disconnect();
      r.set({ connectionStatus: "disconnected" });
      assert.ok(isDisabled(input(P)), "disabled while disconnected");
      r.fw.mockOptions.scope = STORAGE_SCOPE_V14_N12;
      await r.connect();
      r.fw.log.length = 0;
      r.set({ connectionStatus: "connected" });
      assert.ok(isDisabled(input(P)), "disabled until the new board is read");
      change(P, "3");
      await waitFor(() => !!byTestId(c.id + "-unsupported"), "unsupported note");
      await sleep(80);
      change(P, "3");
      await sleep(40);
      assert.deepEqual(r.fw.log.filter(isProfile), [], "no *_profile command to the pre-P2 board");
      assert.ok(isDisabled(input(P)));
      await r.host.disconnect();
      r.set({ connectionStatus: "disconnected" });
      r.fw.mockOptions.scope = STORAGE_SCOPE_V14_P2;
      await r.connect();
      await r.tune();
      r.set({ connectionStatus: "connected" });
      await r.shows(1);
      await r.done();
    });

    await test(`${P}: a restored backup shows the restored profile and values`, async () => {
      const r = await mount(c);
      await r.shows(1);
      assert.match(await r.host.sendCommand(`set ${P} 3` as never), /^ok /);
      const dump = await r.host.sendCommand("dump all");
      assert.match(await r.host.sendBackupCommand!(`set ${c.key} ${c.values[0]}`), /^ok /);
      assert.match(await r.host.sendCommand(`set ${P} 1` as never), /^ok /);
      // Restore from the storage panel (its own tab), then open this tab again.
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
      await r.shows(3);
      await r.done();
    });
  }
  const presets: PageCase = { selector: "rate_profile", page: <PresetsPage />, id: "", field: "", key: "", values: ["", "", ""], saveLabel: "" };
  const clickId = (id: string) => {
    const e = byTestId(id);
    assert.ok(e, id);
    assert.ok(!isDisabled(e), id + " is enabled");
    flushSync(() => reactProps(e).onClick({}));
  };
  const rowOf = (key: string) => { const e = byTestId("preset-preview-row-" + key); assert.ok(e, "row " + key); return e; };

  await test("Presets: profile 1 or 2 customized and active shows its change and can be applied", async () => {
    for (const active of [1, 2]) {
      const r = await mount(presets, {}, {}, { tuned: false });
      await r.host.sendCommand(`set rate_profile ${active}` as never);
      await r.host.sendBackupCommand!("set rate_max_roll 410");
      clickId("preset-rates-balanced-freestyle");
      await waitFor(() => !!byTestId("preset-preview-table"), "preview");
      assert.equal(rowOf("rate_max_roll").getAttribute("data-changed"), "yes", "rate profile " + active);
      assert.match(visibleText(rowOf("rate_max_roll")), /410/);
      assert.equal(byTestId("preset-already-matches"), undefined);
      await waitFor(() => !isDisabled(byTestId("preset-apply-ram")!), "Apply to RAM enabled");
      await r.done();
    }
  });

  await test("Presets: preview reads the active profile of three, and Apply changes only that profile", async () => {
    for (const active of [1, 2]) {
      const r = await mount(presets, {}, {}, { tuned: false });
      for (const n of [1, 2, 3, active]) {
        await r.host.sendCommand(`set rate_profile ${n}` as never);
        await r.host.sendBackupCommand!(`set rate_max_roll ${400 + 10 * n}`);
      }
      clickId("preset-rates-crisp-racing");
      await waitFor(() => !!byTestId("preset-preview-table"), "preview");
      assert.match(visibleText(rowOf("rate_max_roll")), new RegExp(String(400 + 10 * active)));
      await waitFor(() => !isDisabled(byTestId("preset-apply-ram")!), "Apply to RAM enabled");
      clickId("preset-apply-ram");
      await waitFor(() => !!byTestId("preset-already-matches"), "matches after Apply", 10000);
      for (const n of [1, 2, 3]) {
        await r.host.sendCommand(`set rate_profile ${n}` as never);
        const now = Number((await r.host.getSetting("rate_max_roll")).value);
        assert.equal(now, n === active ? 1100 : 400 + 10 * n, `profile ${n} with ${active} active`);
      }
      await r.done();
    }
  });

  console.log(`PASS P2 profiles UI: ${passed} tests`);
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
