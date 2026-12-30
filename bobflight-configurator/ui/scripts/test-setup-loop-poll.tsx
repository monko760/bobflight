/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * Render test for the real SetupPage (react-dom in a minimal fake DOM; useHost
 * stubbed by run-setup-loop-poll.mjs). QA FAIL on #57: when Setup mounted while
 * another command held the shared CommandGate, the automatic loop_rate_hz read
 * was refused within one tick, busy went true -> false in a single render and
 * the loop-rate status poll (disabled by pauseLoopPoll) never restarted. The
 * poll must start once the other command completes.
 */
import assert from "node:assert/strict";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { SetupPage } from "../src/pages/SetupPage";
import { CommandGate } from "../src/protocol/commandGate";
import { MockBobFlightHost } from "../src/protocol/mockHost";
import { Clockwork } from "../src/setup/Clockwork";
import { LOOP_LABELS, loopRateView, parseLoopStatus } from "../../protocol/src/loop-rate";
import type { CliCommand, ConnectionStatus } from "../src/protocol/types";

const { container } = installFakeDom();
/** Open Setup like the nav click does: a discrete (SyncLane) render, whose passive
 * effects React 18 flushes synchronously at commit. The busy=true render the
 * automatic setting read schedules then lands in a later task, after the busy
 * gate's instant refusal already set busy back to false (true -> false batched). */
function openSetup(root: Root) { flushSync(() => root.render(<SetupPage />)); }
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
function deferred() { let resolve!: () => void; const promise = new Promise<void>((r) => { resolve = r; }); return { promise, resolve }; }
async function waitFor(pred: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(25); }
  return pred();
}
/** Value of the Setup status card whose label is `label` ("" if absent). */
function card(label: string): string {
  const el = container.findAll((e) => (e.getAttribute("class") ?? "").split(" ").includes("status-card"))
    .find((c) => (c.childNodes[0] as FakeElement | undefined)?.textContent === label);
  return el ? (el.childNodes[1] as FakeElement).textContent : "";
}

/** Real CommandGate (as in createHost) around the UI mock host (Kakute 8000/2 scenario). */
async function rig(scenario: "8000/2" | "1000/1-no8k" | "bidir-older-fc" = "8000/2") {
  const mock = new MockBobFlightHost({ connectDelayMs: 0, loopRateScenario: scenario });
  await mock.connect({ path: "mock://bobflight", baudRate: 115200 } as never);
  const gate = new CommandGate(() => 1);
  const sent: string[] = [];
  const refused: string[] = [];
  const host = {
    getConnectionStatus: () => mock.getConnectionStatus(),
    sendCommand: (cmd: CliCommand) => gate.run(async () => { sent.push(cmd); return mock.sendCommand(cmd); })
      .catch((e: unknown) => { refused.push(cmd); throw e; }),
    saveSettings: () => gate.run(() => mock.saveSettings()),
    restoreDefaults: () => gate.run(() => mock.restoreDefaults()),
  };
  const context = {
    host, connectionStatus: "connected", version: "BobFlight test", status: null,
    refreshStatus: async () => {}, pollAfterConnect: async () => {}, setLastError: () => {}, postFlashGate: false,
  };
  (globalThis as Record<string, unknown>).__setupTestHost = context;
  return { mock, gate, sent, refused, context };
}

let passed = 0;
async function test(name: string, fn: () => Promise<void>) { await fn(); passed++; console.log(`PASS ${name}`); }

async function main() {
  await test("Clockwork distinguishes status age, scheduler counts and unknown measurements", async () => {
    const root = createRoot(container as never);
    function show(actual: string, paused = false, connected = true) {
      const raw = `loop_target_hz: 1000\r\nloop_actual_hz: ${actual}\r\nloop_overruns: 0\r\n`;
      flushSync(() => root.render(<Clockwork connected={connected} paused={paused} poll={{ raw, error: "" }}
        loop={loopRateView(parseLoopStatus(raw))} report={null} settingError={false} />));
      return card("Scheduler cascades (Hz)");
    }
    try {
      assert.equal(show("unavailable"), "unknown");
      assert.equal(card(LOOP_LABELS.target), "1000");
      assert.equal(show("0"), "0");
      assert.equal(show("997"), "997");
      assert.doesNotMatch(container.textContent, /Loop actual|Reported PID runs/);
      assert.match(container.textContent, /older window/);
      assert.match(container.textContent, /fresh gyro samples, successful PID calculations or physical clock speed/);
      assert.equal(show("997", true), "997");
      assert.match(container.textContent, /Stale status/);
      assert.equal(show("997", false, false), "unknown");
    } finally {
      root.unmount();
    }
  });
  await test("Setup replaces the connection banner as the link and board status change", async () => {
    const { mock, context } = await rig();
    const root = createRoot(container as never);
    function check(connectionStatus: ConnectionStatus, expected: string, status: { board: string } | null = null) {
      Object.assign(context, { connectionStatus, status });
      openSetup(root);
      const banners = container.findAll((e) => e.getAttribute("aria-label") === "Setup connection");
      assert.deepEqual(banners.map((e) => e.textContent), [expected], connectionStatus);
    }
    try {
      check("disconnected", "Disconnected — connect on the Connect page first.");
      check("connecting", "Connecting…");
      check("connected", "Connected — board status unavailable.");
      check("connected", "Connected.", { board: "Mock" });
      check("reconnecting", "Reconnecting…", { board: "Mock" });
      check("error", "Connection error — see the Connect page for details.");
      check("connected", "Connected — board status unavailable.");
      check("disconnected", "Disconnected — connect on the Connect page first.");
    } finally {
      root.unmount();
      await mock.disconnect();
    }
  });
  await test("Setup mounted while another command is in flight: the loop-rate poll starts once it completes (QA #57)", async () => {
    const { gate, sent, refused, mock } = await rig();
    const other = deferred();
    const inFlight = gate.run(() => other.promise); // e.g. a Sensors poll still holding the gate
    const root: Root = createRoot(container as never);
    openSetup(root);
    await sleep(300);
    // P1 FIFO: the automatic reads wait in the gate queue instead of being refused.
    assert.deepEqual(refused, [], `nothing refused by the busy gate (queued instead): ${JSON.stringify(refused)}`);
    assert.ok(gate.queued > 0, "the automatic setting read is waiting in the gate queue");
    assert.equal(sent.length, 0, `nothing reached the FC while the other command held the gate: ${JSON.stringify(sent)}`);
    other.resolve(); await inFlight;
    const started = await waitFor(() => sent.includes("status"), 2500);
    assert.ok(started, `loop-rate status poll must start after the in-flight command completes; sent=${JSON.stringify(sent)} refused=${JSON.stringify(refused)}`);
    assert.ok(await waitFor(() => card(LOOP_LABELS.target) === "4000", 1500), `target card shows the FW value: "${card(LOOP_LABELS.target)}"`);
    assert.equal(card("Scheduler cascades (Hz)"), "3998");
    root.unmount(); await mock.disconnect();
  });
  await test("control: Setup mounted on an idle gate polls status and reads the setting", async () => {
    const { sent, mock } = await rig();
    const root: Root = createRoot(container as never);
    openSetup(root);
    assert.ok(await waitFor(() => sent.includes("status") && sent.includes("get loop_rate_hz"), 2500), JSON.stringify(sent));
    assert.ok(await waitFor(() => card("Selected (controller RAM)") === "4 kHz" && card("Applied at boot") === "4 kHz", 1500),
      `${card("Selected (controller RAM)")} / ${card("Applied at boot")}`);
    root.unmount(); await mock.disconnect();
  });
  // The minimal DOM has no event dispatcher. Exercise the rendered React
  // handler directly, including values a disabled option cannot normally send.
  const select = (label: string) => container.findAll(e => e.getAttribute("aria-label") === label)[0];
  function change(el: FakeElement, value: string) {
    const key = Object.keys(el).find(k => k.startsWith("__reactProps$"));
    assert.ok(key);
    flushSync(() => Reflect.get(el, key).onChange({ target: { value } }));
  }
  for (const scenario of ["1000/1-no8k", "bidir-older-fc", "8000/2"] as const) {
    await test("linked gyro and PID requests " + scenario, async () => {
      const { mock, sent } = await rig(scenario);
      // The stock demo does not report storage. Supply a clean snapshot,
      // then simulate a dirty report after the existing mock RAM edit.
      const send = mock.sendCommand.bind(mock);
      const reads: string[] = [];
      if (scenario === "8000/2") mock.sendCommand = async cmd => {
        if (cmd !== "storage") return send(cmd);
        const dirty = sent.some(c => c.startsWith("set ")) ? "1" : "0";
        reads.push(dirty);
        return `storage_api: 1\r\ndirty: ${dirty}\r\nstorage_end: 1\r\n`;
      };
      const readiness = (id: string) => container.findAll(e => e.getAttribute("data-testid") === "preflight-" + id)[0];
      const root = createRoot(container as never);
      try {
        openSetup(root);
        const fast = scenario === "8000/2";
        const legacy = scenario === "bidir-older-fc";
        assert.ok(await waitFor(() => card("Selected (controller RAM)") ===
          (scenario === "1000/1-no8k" ? "1 kHz" : "4 kHz"), 1500));
        const gyro = select("Gyro task rate"), pid = select("PID rate");
        const enabled = (el: FakeElement) => el.options.filter(o => !o.hasAttribute("disabled")).map(o => o.value);
        assert.equal(pid.hasAttribute("disabled"), legacy);
        assert.equal(gyro.hasAttribute("disabled"), legacy);
        if (!legacy) {
          assert.deepEqual(enabled(gyro), fast ? ["1000", "8000"] : ["1000"]);
          assert.deepEqual(enabled(pid), fast ? ["4000", "8000"] : ["1000"]);
        }
        const writes = () => sent.filter(c => c.startsWith("set "));
        change(gyro, "4000");
        change(pid, fast ? "1000" : "8000");
        change(gyro, fast ? "1000" : "8000");
        await sleep(25);
        assert.deepEqual(writes(), []);
        if (fast) {
          assert.deepEqual(enabled(pid), ["1000"]);
          assert.ok(await waitFor(() => !!readiness("overall"), 1500));
          assert.match(readiness("check-unsaved_changes").textContent, /No unsaved changes/);
          assert.doesNotMatch(readiness("overall").textContent, /Historical/);
          change(pid, "1000");
          assert.ok(await waitFor(() => card("Selected (controller RAM)") === "1 kHz", 1500));
          assert.deepEqual(writes(), ["set loop_rate_hz 1000"]);
          assert.equal(card("Applied at boot"), "4 kHz");
          assert.deepEqual(reads, ["0"]);
          assert.match(readiness("overall").textContent, /Historical snapshot/);
          assert.equal(readiness("overall").getAttribute("data-overall"), "fail", "preserve existing blockers");
          assert.doesNotMatch(readiness("check-unsaved_changes").textContent, /No unsaved changes/);
          const refresh = readiness("refresh");
          assert.ok(!refresh.hasAttribute("disabled"));
          const key = Object.keys(refresh).find(k => k.startsWith("__reactProps$"))!;
          flushSync(() => Reflect.get(refresh, key).onClick());
          assert.ok(await waitFor(() => readiness("check-unsaved_changes")?.textContent.includes("Unsaved changes in RAM"), 1500));
          assert.doesNotMatch(readiness("overall").textContent, /Historical/);
          assert.deepEqual(reads, ["0", "1"]);

          // A refused save cannot establish clean storage. Do not auto-refresh.
          mock.saveSettings = async () => { throw new Error("Synthetic save refusal"); };
          const save = container.findAll(e => e.tagName === "BUTTON" && e.textContent === "Save loop rate")[0];
          assert.ok(!save.hasAttribute("disabled"));
          const saveKey = Object.keys(save).find(k => k.startsWith("__reactProps$"))!;
          flushSync(() => Reflect.get(save, saveKey).onClick());
          assert.ok(await waitFor(() => container.textContent.includes("Synthetic save refusal"), 1500));
          assert.match(readiness("overall").textContent, /Historical snapshot/);
          assert.deepEqual(reads, ["0", "1"]);
        }
      } finally { root.unmount(); await mock.disconnect(); }
    });
  }
  await test("Setup accelerometer note points at the Sensors tab and has no calibrate control", async () => {
    const { mock } = await rig();
    const root: Root = createRoot(container as never);
    openSetup(root);
    const text = container.textContent;
    assert.match(text, /Use the Sensors tab/);
    assert.match(text, /calibrate_accel level/);
    assert.match(text, /This Setup page does not calibrate the accelerometer/);
    assert.doesNotMatch(text, /waiting FW Lead/);
    assert.doesNotMatch(text, /Calibrate accel/);
    const calibrate = container.findAll((e) => e.tagName === "BUTTON" && /calibrat/i.test(e.textContent));
    assert.equal(calibrate.length, 0, "Setup must not offer a calibrate button");
    root.unmount(); await mock.disconnect();
  });
  console.log(`PASS Setup loop-rate poll render: ${passed} tests`);
}
const guard = setTimeout(() => { console.error("timeout"); process.exit(1); }, 20000);
main().then(() => clearTimeout(guard)).catch((e) => { clearTimeout(guard); console.error(e); process.exitCode = 1; });
