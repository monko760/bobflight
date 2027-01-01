/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * P7 pre-flight readiness render test: disconnected state (no CLI), connected
 * all-green vs blockers/warnings, Refresh sends only read-only commands,
 * older firmware honest Unknown (no get motor_output_limit), and the P6
 * traceLoadId zoom/pan reset when the same log is reloaded.
 */
import assert from "node:assert/strict";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { PreflightReadinessPanel } from "../src/components/PreflightReadinessPanel";
import { StatusPage } from "../src/pages/StatusPage";
import { parseStatus } from "../src/protocol";
import { SetupPage } from "../src/pages/SetupPage";
import { BlackboxPage } from "../src/pages/BlackboxPage";
import { STORAGE_SCOPE_V14, STORAGE_SCOPE_V14_P4 } from "@bobflight/protocol";

const { container } = installFakeDom();
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, ms = 6000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(10); }
  return pred();
}
const isEl = (n: unknown): n is FakeElement => !!n && (n as FakeElement).nodeType === 1;
function visibleText(n: FakeElement): string {
  return n.childNodes.map((c) => (isEl(c) ? visibleText(c) : c.textContent)).join("");
}
const byTestId = (id: string) => container.findAll((e) => e.getAttribute("data-testid") === id)[0] ?? null;
const text = (id: string) => { const e = byTestId(id); return e ? visibleText(e) : ""; };
function reactProps(e: FakeElement): Record<string, (ev: unknown) => void> {
  const k = Object.keys(e).find((x) => x.startsWith("__reactProps$"));
  assert.ok(k, "React props");
  return (e as unknown as Record<string, Record<string, (ev: unknown) => void>>)[k];
}
function clickId(id: string) { const el = byTestId(id); assert.ok(el, id); flushSync(() => reactProps(el).onClick({})); }

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); } catch (e) { console.log("FAIL " + name); throw e; }
  passed++; console.log("PASS " + name);
}

type Replies = Record<string, string | Error>;
function fakeHost(replies: Replies) {
  const sent: string[] = [];
  return {
    sent,
    host: {
      sendCommand: async (cmd: string) => {
        sent.push(cmd);
        const r = replies[cmd];
        if (r instanceof Error) throw r;
        if (r === undefined) throw new Error("unexpected command " + cmd);
        return r;
      },
    },
  };
}

const SCOPE = STORAGE_SCOPE_V14;
function replies(o: { scope?: string; status?: Record<string, string>; storage?: Record<string, string>; link?: string; limit?: string; dir?: string; procedure?: string; tone?: string } = {}): Replies {
  const scope = o.scope ?? SCOPE;
  const st = { board: "kakute_f7_hdv", gyro_ok: "yes", gyro_health: "ok", arm: "disarmed", arm_cli: "check", failsafe: "ok", settings_ok: "yes",
    flight_mode: "closed-loop-development", gyro_calibrated: "yes", attitude_deg: "0.40 -0.30", rx_fresh: "yes", motor_output: "DShot300 ready", ...(o.status ?? {}) };
  const sg = { storage_api: "1", backend: "flash", schema: "14", state: "saved", dirty: "0", generation: "3", last_error: "none", scope,
    armed: "0", bench_active: "0", calibration_active: "0", flight_enabled: "1", accel_cal_saved: "yes", stored_schema: "14", ...(o.storage ?? {}) };
  const kv = (f: Record<string, string>, end?: string) => Object.entries(f).map(([k, v]) => k + ": " + v).join("\r\n") + "\r\n" + (end ? end + "\r\n" : "");
  const dump = ["# bobflight_config: 1", "# schema: 14", "# board: kakute_f7_hdv", "# firmware: t", "# kind: dump", "# mode_count: 8", "# scope: " + scope,
    "# accel_calibrated: yes",
    ...(scope.includes("failsafe") ? ["set failsafe_procedure " + (o.procedure ?? "land")] : []),
    ...(scope.includes("beacon") ? ["set dshot_beacon_tone " + (o.tone ?? "2"), "set dshot_beacon_rx_lost 1", "set dshot_beacon_rx_set 0"] : []),
    "set motor_direction " + (o.dir ?? "props-out"), "control_mode angle", "mode_range ARM 1 1 1751 2100", "mode_range PREARM 0 1 1700 2100",
    ...(scope.includes("motor_output_limit") ? ["set pid_profile 1", "set motor_output_limit " + (o.limit ?? "100")] : []),
    "# config_end: 1"].join("\r\n") + "\r\n";
  return {
    status: kv(st),
    storage: kv(sg, "storage_end: 1"),
    receiver: kv({ receiver_api: "1", link: o.link ?? "live", failsafe: "0", channels: "0.000 0.000 0.000 0.000" + " -1.000".repeat(12), rx_link_lq: "99" }, "receiver_end: 1"),
    calibration: kv({ gyro_ok: "yes", gyro_calibrated: "yes", accel_calibrated: "yes", attitude_ready: "yes", cal_manual: "no" }, "calibration_end: 1"),
    "dump all": dump,
    "get motor_direction": "motor_direction=" + (o.dir ?? "props-out") + "\r\n",
    "get motor_output_limit": "motor_output_limit=" + (o.limit ?? "100") + "\r\n",
    "get loop_rate_hz": "loop_rate_hz=8000\r\n",
    loop_rate: "loop_rate_end: 1\r\n",
  };
}

const READ_ONLY = /^(status|storage|receiver|calibration|dump all|get motor_direction|get motor_output_limit)$/;

async function mountPanel(connected: boolean, r: Replies) {
  const fh = fakeHost(r);
  const root: Root = createRoot(container as never);
  flushSync(() => root.render(<PreflightReadinessPanel host={fh.host as never} connected={connected} />));
  return { ...fh, root, done() { root.unmount(); } };
}

async function main() {
  await test("Status separates the legacy firmware label from live state without sending requests", async () => {
    const f = fakeHost({});
    const root = createRoot(container as never);
    for (const mode of ["bench-only", "release-candidate", ""]) {
      (globalThis as Record<string, unknown>).__setupTestHost = {
        host: f.host, connectionStatus: "connected", status: parseStatus("arm_cli: check\nflight_mode: " + mode),
      };
      flushSync(() => root.render(<StatusPage />));
      assert.equal(visibleText(container as never).includes("Legacy firmware restriction"), mode === "bench-only");
      assert.equal(!!byTestId("arm-gate-note"), mode !== "bench-only");
    }
    (globalThis as Record<string, unknown>).__setupTestHost = {
      host: f.host, connectionStatus: "connected", status: parseStatus("flight_mode: bench-only"),
    };
    flushSync(() => root.render(<StatusPage />));
    assert.ok(byTestId("arm-cli-older"), "keep the existing capability warning");
    assert.deepEqual(f.sent, []);
    root.unmount();
  });

  await test("legacy bench-only label qualifies the same readiness snapshot and clears on refresh", async () => {
    const r = replies({ status: { flight_mode: "bench-only" } });
    const p = await mountPanel(true, r);
    assert.ok(await waitFor(() => byTestId("preflight-overall") !== null));
    assert.equal(byTestId("preflight-overall")!.getAttribute("data-overall"), "pass");
    assert.match(text("preflight-overall"), /Legacy firmware restriction/);
    assert.match(text("preflight-check-arming_blockers"), /bench-only/);
    assert.doesNotMatch(text("preflight-check-arming_blockers"), /No arming blockers|radio ARM/);
    r.status = replies({ status: { flight_mode: "release-candidate" } }).status;
    clickId("preflight-refresh");
    assert.ok(await waitFor(() => p.sent.length === 14 && byTestId("preflight-overall") !== null));
    assert.doesNotMatch(text("preflight-readiness"), /bench-only|Legacy firmware restriction/);
    assert.ok(p.sent.every(c => READ_ONLY.test(c)));
    p.done();
  });

  await test("legacy label retains reported failures", async () => {
    const p = await mountPanel(true, replies({ status: { flight_mode: "bench-only", rx_fresh: "no" } }));
    assert.ok(await waitFor(() => byTestId("preflight-overall") !== null));
    assert.match(text("preflight-overall"), /Legacy firmware restriction/);
    assert.equal(byTestId("preflight-check-arming_blockers")!.getAttribute("data-status"), "fail");
    assert.match(text("preflight-check-arming_blockers"), /NO_RX/);
    p.done();
  });

  await test("partial reads keep returned rows and distinguish an empty report", async () => {
    const r = replies();
    for (const k of ["status", "storage", "dump all"]) r[k] = new Error("timeout");
    const p = await mountPanel(true, r);
    assert.ok(await waitFor(() => !!byTestId("preflight-overall")));
    assert.equal(byTestId("preflight-check-receiver_link")!.getAttribute("data-status"), "pass");
    assert.match(text("preflight-readiness"), /Missing replies.*status, storage, settings/);
    assert.doesNotMatch(text("preflight-readiness"), /No readiness data/);
    for (const k of Object.keys(r)) r[k] = new Error("timeout");
    clickId("preflight-refresh");
    assert.ok(await waitFor(() => /No readiness data/.test(text("preflight-readiness"))));
    assert.equal(byTestId("preflight-overall")!.getAttribute("data-overall"), "unknown");
    assert.ok(p.sent.every(c => READ_ONLY.test(c)));
    p.done();
  });

  await test("a warning with unknown checks does not announce readiness", async () => {
    const r = replies({ tone: "0" });
    r.receiver = new Error("timeout");
    const p = await mountPanel(true, r);
    assert.ok(await waitFor(() => !!byTestId("preflight-overall")));
    assert.equal(byTestId("preflight-overall")!.getAttribute("data-overall"), "warn");
    assert.match(text("preflight-overall"), /1 unknown/);
    assert.doesNotMatch(text("preflight-overall"), /ready/i);
    assert.match(text("preflight-readiness"), /Missing replies.*receiver/);
    p.done();
  });

  await test("mock snapshot and pending refresh cannot imply a current board result", async () => {
    const r = replies();
    const f = fakeHost(r);
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    let pause = false;
    const host = { isLiveConnection: () => false, sendCommand: async (cmd: string) => {
      if (pause && cmd === "status") await hold;
      return f.host.sendCommand(cmd);
    }};
    const root = createRoot(container as never);
    const draw = (gate: boolean) => flushSync(() => root.render(<PreflightReadinessPanel host={host} connected postFlashGate={gate} />));
    draw(true);
    assert.match(text("preflight-readiness"), /Waiting for post-flash checks/);
    assert.ok(byTestId("preflight-refresh")!.hasAttribute("disabled"));
    assert.deepEqual(f.sent, []);
    draw(false);
    assert.ok(await waitFor(() => !!byTestId("preflight-overall")));
    assert.match(text("preflight-overall"), /Demo or unverified/);
    assert.doesNotMatch(text("preflight-overall"), /ready/i);
    const first = [...f.sent];
    pause = true;
    r.calibration = new Error("timeout");
    clickId("preflight-refresh");
    assert.match(text("preflight-readiness"), /Previous snapshot/);
    assert.equal(byTestId("preflight-overall"), null);
    assert.ok(byTestId("preflight-refresh")!.hasAttribute("disabled"));
    release();
    assert.ok(await waitFor(() => !!byTestId("preflight-overall")));
    assert.match(text("preflight-overall"), /^Demo or unverified connection/, "incomplete refresh must retain the demo source label");
    assert.match(text("preflight-overall"), /INCOMPLETE.*Missing replies.*calibration/);
    assert.equal(byTestId("preflight-overall")!.getAttribute("data-overall"), "unknown");
    assert.equal(byTestId("preflight-check-calibration")!.getAttribute("data-status"), "pass", "keep the fallback row");
    assert.doesNotMatch(text("preflight-overall"), /PASS|Ready/);
    assert.doesNotMatch(text("preflight-readiness"), /Previous snapshot/);
    assert.deepEqual(f.sent, [...first, ...first]);
    root.unmount();
  });

  await test("settings activity invalidates even a refresh already in progress without another automatic read", async () => {
    const f = fakeHost(replies());
    const root = createRoot(container as never);
    const draw = (settings: { pending: boolean }) => flushSync(() => root.render(
      <PreflightReadinessPanel host={f.host as never} connected settingsActivity={settings} />));
    draw({ pending: false });
    assert.ok(await waitFor(() => !!byTestId("preflight-overall")));
    const first = [...f.sent];
    assert.equal(byTestId("preflight-overall")!.getAttribute("data-overall"), "pass");
    clickId("preflight-refresh");
    draw({ pending: true });
    draw({ pending: false });
    assert.ok(await waitFor(() => !!byTestId("preflight-overall")));
    assert.match(text("preflight-overall"), /Historical snapshot/);
    assert.equal(byTestId("preflight-overall")!.getAttribute("data-overall"), "unknown");
    assert.doesNotMatch(text("preflight-readiness"), /No unsaved changes/);
    assert.deepEqual(f.sent, [...first, ...first]);
    clickId("preflight-refresh");
    assert.ok(await waitFor(() => !!byTestId("preflight-overall")));
    assert.doesNotMatch(text("preflight-overall"), /Historical snapshot/);
    assert.match(text("preflight-check-unsaved_changes"), /No unsaved changes/);
    assert.deepEqual(f.sent, [...first, ...first, ...first]);
    root.unmount();
  });

  await test("disconnected: clean state, no CLI commands, Refresh disabled", async () => {
    const p = await mountPanel(false, replies());
    await sleep(50);
    assert.deepEqual(p.sent, []);
    assert.match(text("preflight-disconnected"), /Disconnected/);
    assert.equal(byTestId("preflight-refresh")!.hasAttribute("disabled"), true);
    p.done();
  });

  await test("connected all-green: overall PASS, 8 rows, read-only commands only", async () => {
    const p = await mountPanel(true, replies());
    assert.ok(await waitFor(() => byTestId("preflight-overall") !== null), visibleText(container as never));
    assert.equal(byTestId("preflight-overall")!.getAttribute("data-overall"), "pass");
    for (const id of ["settings_storage", "unsaved_changes", "calibration", "receiver_link", "failsafe", "arming_blockers", "motor_direction_limit", "beacon"])
      assert.equal(byTestId("preflight-check-" + id)!.getAttribute("data-status"), "pass", id);
    assert.doesNotMatch(text("preflight-check-arming_blockers"), /Bench only/);
    assert.deepEqual(p.sent, ["status", "storage", "receiver", "calibration", "dump all", "get motor_direction", "get motor_output_limit"]);
    const before = p.sent.length;
    clickId("preflight-refresh");
    assert.ok(await waitFor(() => p.sent.length >= before + 7 && byTestId("preflight-refresh")!.textContent === "Refresh"));
    assert.ok(p.sent.every((c) => READ_ONLY.test(c)), JSON.stringify(p.sent));
    assert.equal(p.sent.length, before + 7);
    p.done();
  });

  await test("connected with blockers and warnings: FAIL overall, rows and tab hints", async () => {
    const p = await mountPanel(true, replies({ status: { rx_fresh: "no", settings_ok: "no" }, storage: { dirty: "1", state: "dirty" }, link: "lost", limit: "66", procedure: "drop", tone: "0", dir: "props-in" }));
    assert.ok(await waitFor(() => byTestId("preflight-overall") !== null));
    assert.equal(byTestId("preflight-overall")!.getAttribute("data-overall"), "fail");
    assert.equal(byTestId("preflight-check-settings_storage")!.getAttribute("data-status"), "fail");
    assert.equal(byTestId("preflight-check-unsaved_changes")!.getAttribute("data-status"), "warn");
    assert.equal(byTestId("preflight-check-receiver_link")!.getAttribute("data-status"), "fail");
    assert.match(text("preflight-check-receiver_link"), /transmitter is off/);
    const arm = text("preflight-check-arming_blockers");
    assert.equal(byTestId("preflight-check-arming_blockers")!.getAttribute("data-status"), "fail");
    assert.match(arm, /NO_RX/); assert.match(arm, /SETTINGS_BAD/);
    assert.equal(byTestId("preflight-check-failsafe")!.getAttribute("data-status"), "warn");
    assert.equal(byTestId("preflight-check-motor_direction_limit")!.getAttribute("data-status"), "warn");
    assert.match(text("preflight-check-motor_direction_limit"), /Props-In/);
    assert.match(text("preflight-check-motor_direction_limit"), /min_throttle/);
    assert.equal(byTestId("preflight-check-beacon")!.getAttribute("data-status"), "warn");
    assert.ok(byTestId("preflight-hint-receiver_link"));
    p.done();
  });

  await test("older firmware (pre-P5 scope): motor_output_limit Unknown, no get motor_output_limit, overall not PASS", async () => {
    const p = await mountPanel(true, replies({ scope: STORAGE_SCOPE_V14_P4 }));
    assert.ok(await waitFor(() => byTestId("preflight-overall") !== null));
    assert.equal(byTestId("preflight-check-motor_direction_limit")!.getAttribute("data-status"), "unknown");
    assert.match(text("preflight-check-motor_direction_limit"), /unknown \(not reported by firmware\)/);
    assert.ok(!p.sent.includes("get motor_output_limit"), JSON.stringify(p.sent));
    assert.notEqual(byTestId("preflight-overall")!.getAttribute("data-overall"), "pass");
    p.done();
  });

  await test("read failures are honest Unknown, never PASS", async () => {
    const r = replies();
    r.receiver = new Error("timeout"); r.calibration = new Error("timeout"); r["dump all"] = new Error("timeout");
    const p = await mountPanel(true, r);
    assert.ok(await waitFor(() => byTestId("preflight-overall") !== null));
    assert.equal(byTestId("preflight-check-beacon")!.getAttribute("data-status"), "unknown");
    assert.notEqual(byTestId("preflight-overall")!.getAttribute("data-overall"), "pass");
    p.done();
  });

  await test("Setup page mounts the readiness panel prominently", async () => {
    const fh = fakeHost(replies());
    (globalThis as Record<string, unknown>).__setupTestHost = {
      host: { ...fh.host, getConnectionStatus: () => "connected" }, connectionStatus: "connected", version: "BobFlight test", status: null,
      refreshStatus: async () => {}, pollAfterConnect: async () => {}, setLastError: () => {}, postFlashGate: false,
    };
    const root: Root = createRoot(container as never);
    flushSync(() => root.render(<SetupPage />));
    assert.ok(byTestId("preflight-readiness"), "panel on Setup");
    assert.ok(await waitFor(() => byTestId("preflight-overall") !== null));
    root.unmount();
  });

  await test("P6 traceLoadId: reloading the identical log resets zoom/pan", async () => {
    const commands: string[] = [];
    (globalThis as Record<string, unknown>).document = { hidden: false, addEventListener() {}, removeEventListener() {} };
    (globalThis as Record<string, unknown>).__setupTestHost = {
      host: { getConnectionStatus: () => "disconnected", sendCommand: async (c: string) => { commands.push(c); throw new Error("offline " + c); }, storageActionPending: () => false, onStorageActivity: () => () => {} },
      connectionStatus: "disconnected", lastError: null, setLastError: () => {}, version: null, status: null, cliLines: [], appendCli: () => {}, clearCli: () => {},
      postFlashGate: false, setPostFlashGate: () => {}, refreshStatus: async () => {},
    };
    const root: Root = createRoot(container as never);
    flushSync(() => root.render(<BlackboxPage visible={true} />));
    const csv = [
      "time_us,gyroADC[0],gyroADC[1],gyroADC[2],setpoint[0],setpoint[1],setpoint[2],setpoint[3],axisP[0],axisI[0],axisD[0],bfOutput[0],motor[0],motor[1],motor[2],motor[3],bfArmed,bfMode,bfFailsafe,bfDropped,bfEvents",
      ...Array.from({ length: 40 }, (_, j) => `${10000 + j * 2000},${250 + j},-125,40,35,-10,5,250,100,-10,5,95,447,847,1247,1647,1,1,0,0,${j === 0 ? 1 : 0}`),
    ].join("\n");
    const upload = async () => {
      const input = byTestId("bb-trace-file");
      assert.ok(input, "file input");
      const bytes = new TextEncoder().encode(csv);
      const file = { name: "same.csv", size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(0) };
      flushSync(() => reactProps(input!).onChange({ target: { files: [file], value: "" }, currentTarget: { files: [file], value: "" } }));
      assert.ok(await waitFor(() => text("bb-trace-window").length > 0));
      await sleep(30);
    };
    await upload();
    const full = text("bb-trace-window");
    clickId("bb-trace-zoom-in");
    clickId("bb-trace-pan-right");
    const zoomed = text("bb-trace-window");
    assert.notEqual(zoomed, full, "zoom changed the window");
    await upload();
    assert.equal(text("bb-trace-window"), full, "reloading the same file resets zoom/pan");
    assert.deepEqual(commands, []);
    root.unmount();
  });

  console.log(`PASS P7 preflight readiness UI: ${passed} tests`);
}
const guard = setTimeout(() => { console.error("timeout"); process.exit(1); }, 60000);
main().then(() => clearTimeout(guard)).catch((e) => { clearTimeout(guard); console.error(e); process.exitCode = 1; });
