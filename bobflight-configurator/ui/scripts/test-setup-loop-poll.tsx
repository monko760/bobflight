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
import { TimingSnapshot } from "../src/setup/TimingSnapshot";
import { HISTORY_LIMIT, RAW_LIMIT, type History } from "../src/setup/timingHistory";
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
async function rig(scenario: "8000/2" | "1000/1-no8k" | "1000/1-px" | "bidir-older-fc" = "8000/2") {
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
  await test("manual timing history keeps raw replies, separates connections and never requests data", async () => {
    const root = createRoot(container as never);
    const raw = [
      "timing_version: 1", "timing_available: yes", "rates_window: since-scheduler-init",
      "timebase: synthetic", "time_high_resolution: yes", "core_clock_config_hz: 168000000",
      "rates_elapsed_us: 2000000", "skipped_gyro_slots: 9007199254740993", "cycle_overruns: 0",
      "gyro_config_hz: 1000", "gyro_period_us: 1000", "pid_denom: 1", "start_lateness_max_us: 0",
      "gyro_exec_max_us: 1", "cascade_exec_max_us: 2",
      ...["gyro", "pid"].flatMap(task => [
        "task_runs: 2000", "task_hz: 1000.00", "interval_valid: yes",
        "interval_last_us: 1000", "interval_min_us: 1000", "interval_max_us: 1000", "jitter_max_us: 0",
      ].map(line => task + "_" + line)), "timing_end: 1", "",
    ].join("\r\n");
    let connected = true, live = false;
    let notify!: () => void;
    let next: () => Promise<string> = async () => raw;
    const sent: string[] = [];
    const host = {
      onStatus(fn: () => void) { notify = fn; return () => {}; },
      getConnectionStatus: () => connected ? "connected" : "disconnected",
      isLiveConnection: () => live,
      sendCommand(cmd: string) { sent.push(cmd); return next(); },
    };
    const draw = () => flushSync(() => root.render(<TimingSnapshot host={host as never} enabled={connected} />));
    const link = () => container.findAll(e => e.getAttribute("download") === "bobflight-manual-timing.json")[0];
    const history = (): History => JSON.parse(decodeURIComponent(link().getAttribute("href")!.split(",")[1]));
    const click = (label: string) => {
      const button = container.findAll(e => e.tagName === "BUTTON" && e.textContent === label)[0];
      assert.ok(button && !button.disabled && !button.hasAttribute("disabled"));
      const key = Object.keys(button).find(k => k.startsWith("__reactProps$"))!;
      flushSync(() => Reflect.get(button, key).onClick());
    };
    let clicks = 0;
    const start = () => { click("Read timing"); clicks++; };
    async function read(text: string) {
      next = async () => text;
      start();
      assert.ok(await waitFor(() => !container.textContent.includes("Reading timing…"), 1500));
    }
    const timer = globalThis.setTimeout;
    let expire!: () => void;
    try {
      draw();
      assert.ok(!link());
      assert.deepEqual(sent, []);
      globalThis.setTimeout = ((fn, ms, ...args) => {
        if (ms === 30000) { expire = fn; return undefined; }
        return timer(fn, ms, ...args);
      }) as typeof setTimeout;
      await read(raw);
      globalThis.setTimeout = timer;
      const first = history().replies[0];
      assert.equal(first.raw, raw);
      assert.equal(first.source, "demo or unverified");
      assert.equal(first.display, "timing v1 rows");
      assert.equal(new Date(first.receivedUtc).toISOString(), first.receivedUtc);
      assert.ok(first.offsetMs >= 0);
      assert.equal(card("Skipped gyro slots since startup"), "9007199254740993");
      flushSync(expire);
      assert.match(container.textContent, /Stale report/);
      assert.deepEqual(history().replies, [first]);

      next = async () => { throw Error("synthetic failure"); };
      start();
      assert.ok(await waitFor(() => container.textContent.includes("timing read failed"), 1500));
      assert.deepEqual(history().replies, [first]);
      const hold = deferred();
      next = async () => { await hold.promise; return "late"; };
      start();
      connected = false; flushSync(notify); draw();
      connected = live = true; flushSync(notify); draw();
      hold.resolve();
      await hold.promise;
      await read(raw.replace("timing_version: 1", "timing_version: 2"));
      await read(raw.replace("gyro_task_runs: 2000", "gyro_task_runs: 1"));
      const replies = history().replies;
      assert.equal(replies.length, 3);
      assert.equal(replies[1].raw, raw.replace("timing_version: 1", "timing_version: 2"));
      assert.equal(replies[2].raw, raw.replace("gyro_task_runs: 2000", "gyro_task_runs: 1"));
      assert.notEqual(replies[1].connectionGeneration, first.connectionGeneration);
      assert.equal(replies[1].connectionGeneration, replies[2].connectionGeneration);
      assert.ok(replies.slice(1).every(r => r.source === "live transport" &&
        r.display === "unsupported or incomplete" && r.offsetMs >= first.offsetMs));
      assert.match(container.textContent, /2 local connection generations/);
      await read("x".repeat(RAW_LIMIT + 1));
      assert.equal(history().oversized, 1);
      for (let i = 0; i < HISTORY_LIMIT; i++) await read("unknown " + i);
      assert.equal(history().evicted, 3);
      assert.deepEqual(history().replies.map(r => r.raw), Array.from({length: HISTORY_LIMIT}, (_, i) => "unknown " + i));
      assert.match(container.textContent, /3 oldest removed. 1 over/);
      click("Clear history");
      assert.ok(!link());
      assert.match(container.textContent, /0 oldest removed. 0 over/);
      assert.deepEqual(sent, Array(clicks).fill("timing"));
    } finally {
      globalThis.setTimeout = timer;
      root.unmount();
    }
  });

  await test("Clockwork distinguishes status age, scheduler counts and unknown measurements", async () => {
    const root = createRoot(container as never);
    function show(actual: string, stale = false, connected = true) {
      const raw = `loop_target_hz: 1000\r\nloop_actual_hz: ${actual}\r\nloop_overruns: 0\r\n`;
      flushSync(() => root.render(<Clockwork connected={connected} stale={stale} poll={{ raw, error: "" }}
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
  for (const failSetting of [false, true]) {
    await test("Setup waits for the initial setting read before polling, including failure=" + failSetting, async () => {
      const { sent, mock, context } = await rig();
      const root = createRoot(container as never);
      if (failSetting) {
        const send = mock.sendCommand.bind(mock);
        mock.sendCommand = async cmd => {
          if (cmd === "get loop_rate_hz") throw Error("synthetic setting failure");
          return send(cmd);
        };
      }
      try {
        context.postFlashGate = true;
        openSetup(root);
        assert.deepEqual(sent, []);
        context.postFlashGate = false;
        openSetup(root);
        assert.ok(await waitFor(() => card(LOOP_LABELS.target) === "4000", 2500));
        // One readiness snapshot, then the setting reads and one usable periodic reply.
        assert.deepEqual(sent.filter(c => ["status", "get loop_rate_hz", "loop_rate"].includes(c)),
          ["status", "get loop_rate_hz", ...(failSetting ? [] : ["loop_rate"]), "status"]);
        assert.equal(container.textContent.includes("synthetic setting failure"), failSetting);
      } finally {
        root.unmount();
        await mock.disconnect();
      }
    });
  }
  await test("gyro cards and fallback use the same paused or expired reply as Clockwork", async () => {
    const { sent, mock, context } = await rig("bidir-older-fc");
    mock.setMockGates({ gyroHealthScenario: "ok" });
    const root = createRoot(container as never);
    const held = deferred(), resumed = deferred();
    const send = mock.sendCommand.bind(mock);
    const note = () => container.findAll(e => e.hasAttribute("data-gyro-health-note"))[0]?.textContent ?? "";
    const running = () => container.textContent.includes("Firmware is running 1000 Hz");
    const checkStale = () => {
      assert.ok(container.textContent.includes("Stale status"));
      assert.match(note(), /Stale.*last report/);
      assert.equal(container.findAll(e => e.tagName === "SMALL" && e.textContent === "Stale · last report").length, 2);
      assert.doesNotMatch(note(), /live 1 s/);
      assert.equal(running(), false);
      assert.equal(card("gyro_health"), "ok");
      assert.equal(card("gyro_sat_count"), "0");
    };
    try {
      openSetup(root);
      assert.ok(await waitFor(running, 2500));
      assert.equal(card("gyro_health"), "ok");
      const before = sent.length;
      mock.sendCommand = async cmd => {
        if (cmd === "get loop_rate_hz") await held.promise;
        if (cmd === "status") await resumed.promise;
        return send(cmd);
      };
      const button = container.findAll(e => e.tagName === "BUTTON" && e.textContent === "Re-read loop rate")[0];
      assert.ok(button && !button.disabled && !button.hasAttribute("disabled"));
      const key = Object.keys(button).find(k => k.startsWith("__reactProps$"))!;
      flushSync(() => Reflect.get(button, key).onClick());
      checkStale();
      held.resolve();
      assert.ok(await waitFor(() => sent.slice(before).includes("status"), 1500));
      checkStale(); // Resuming polling does not refresh an old reply.
      resumed.resolve();
      assert.ok(await waitFor(running, 1500));
      assert.deepEqual(sent.slice(before), ["get loop_rate_hz", "loop_rate", "status"]);
      assert.doesNotMatch(note(), /Stale/);
      const stalled = deferred();
      try {
        mock.sendCommand = async cmd => {
          if (cmd === "status") await stalled.promise;
          return send(cmd);
        };
        assert.ok(await waitFor(() => container.textContent.includes("Stale status"), 4500));
        checkStale();
        assert.deepEqual(sent.slice(before), ["get loop_rate_hz", "loop_rate", "status", "status"]);
      } finally { stalled.resolve(); }
      assert.ok(await waitFor(running, 1500));
      assert.doesNotMatch(note(), /Stale/);
      context.connectionStatus = "disconnected";
      openSetup(root);
      assert.equal(card("gyro_health"), "unknown");
      assert.equal(card("gyro_sat_count"), "unknown");
      assert.equal(running(), false);
    } finally {
      held.resolve();
      resumed.resolve();
      root.unmount();
      await mock.disconnect();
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
      assert.equal(container.textContent.split("Last shared status snapshot · age unknown.").length - 1, 2);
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
  await test("W4-006 Matek F722-PX picker: default 1 kHz, 4000/8000 offered and written on request", async () => {
    const { sent } = await rig("1000/1-px");
    const root = createRoot(container as never);
    try {
      openSetup(root);
      assert.ok(await waitFor(() => card("Selected (controller RAM)") === "1 kHz", 1500));
      assert.equal(card("Applied at boot"), "1 kHz");
      const gyro = select("Gyro task rate"), pid = select("PID rate");
      const enabled = (el: FakeElement) => el.options.filter(o => !o.hasAttribute("disabled")).map(o => o.value);
      assert.deepEqual(enabled(gyro), ["1000", "8000"], "PX offers the 8 kHz gyro task");
      assert.deepEqual(enabled(pid), ["1000"]);
      change(gyro, "8000");
      assert.ok(await waitFor(() => enabled(select("PID rate")).join() === "4000,8000", 1500));
      change(select("PID rate"), "8000");
      assert.ok(await waitFor(() => card("Selected (controller RAM)") === "8 kHz", 1500));
      assert.deepEqual(sent.filter(c => c.startsWith("set ")), ["set loop_rate_hz 8000"]);
      assert.equal(card("Applied at boot"), "1 kHz", "takes effect after save + reboot");
    } finally {
      flushSync(() => root.unmount());
    }
  });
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
