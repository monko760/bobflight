/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * P6 Blackbox trace viewer render test: offline .BBL/.CSV upload, SD-download
 * handoff, axis/channel toggles, zoom/pan, cursor readout, error banners, and
 * zero unintended CLI commands.
 */
import assert from "node:assert/strict";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { savedFiles } from "./fixtures/saveBlobStub";
import { BlackboxPage } from "../src/pages/BlackboxPage";
import { CommandGate } from "../src/protocol/commandGate";
import { BLACKBOX_TRACE_MAX_BYTES, parseStatus, BobFlightCliClient, SdSectorReader, type CliCommand } from "@bobflight/protocol";
import { SparseFat32Card, MockSdCliFirmware, SdSimTransportFactory } from "../../protocol/src/sd-read-mock";
import { StorageActivity, isStorageCommand } from "../src/protocol/storageActivity";

const { container } = installFakeDom();
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, ms = 8000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(5); }
  return pred();
}

const isEl = (n: unknown): n is FakeElement => !!n && (n as FakeElement).nodeType === 1;
function isHidden(e: FakeElement): boolean {
  return e.hasAttribute("hidden") || e.getAttribute("aria-hidden") === "true" || e.style.display === "none";
}
function visibleText(n: FakeElement): string {
  if (isHidden(n)) return "";
  const kids = n.tagName === "DETAILS" && !n.hasAttribute("open") ? n.childNodes.filter((c) => isEl(c) && c.tagName === "SUMMARY") : n.childNodes;
  return kids.map((c) => (isEl(c) ? visibleText(c) : c.textContent)).join("");
}
const byTestId = (id: string) => container.findAll((e) => e.getAttribute("data-testid") === id)[0] ?? null;
function shown(id: string): string | null {
  const el = byTestId(id);
  if (!el) return null;
  for (let p: FakeElement | null = el; p && p !== (container as unknown as FakeElement); p = p.parentNode as FakeElement | null) if (isHidden(p)) return null;
  return visibleText(el);
}
const pageText = () => visibleText(container as unknown as FakeElement);
function reactProps(e: FakeElement): Record<string, (ev: unknown) => void> {
  const k = Object.keys(e).find((x) => x.startsWith("__reactProps$"));
  assert.ok(k, "React props");
  return (e as unknown as Record<string, Record<string, (ev: unknown) => void>>)[k];
}
function button(text: string): FakeElement {
  const b = container.findAll((e) => e.tagName === "BUTTON" && visibleText(e).trim() === text)[0];
  assert.ok(b, `button "${text}"; have: ${container.findAll((e) => e.tagName === "BUTTON").map((e) => visibleText(e).trim()).join(" | ")}`);
  return b;
}
function click(text: string) {
  const b = button(text);
  flushSync(() => reactProps(b).onClick({}));
}
function clickId(id: string) {
  const el = byTestId(id);
  assert.ok(el, id);
  flushSync(() => reactProps(el).onClick({}));
}
function setChecked(id: string, checked: boolean) {
  const el = byTestId(id);
  assert.ok(el, id);
  flushSync(() => reactProps(el).onChange({ target: { checked }, currentTarget: { checked } }));
}

const FIELDS_71 = [
  "loopIteration", "time",
  "gyroADC[0]", "gyroADC[1]", "gyroADC[2]",
  "gyroUnfilt[0]", "gyroUnfilt[1]", "gyroUnfilt[2]",
  "setpoint[0]", "setpoint[1]", "setpoint[2]", "setpoint[3]",
  "axisP[0]", "axisP[1]", "axisP[2]",
  "axisI[0]", "axisI[1]", "axisI[2]",
  "axisD[0]", "axisD[1]", "axisD[2]",
  "bfOutput[0]", "bfOutput[1]", "bfOutput[2]",
  "motor[0]", "motor[1]", "motor[2]", "motor[3]",
  "rcCommand[0]", "rcCommand[1]", "rcCommand[2]", "rcCommand[3]",
  "bfError[0]", "bfError[1]", "bfError[2]",
  "bfArmed", "bfMode", "bfFailsafe",
  "bfDtUs", "bfDropped", "bfSchema",
  "bfPidValid", "bfGyroValid", "bfRxFresh", "bfOutputHealthy",
  "accSmooth[0]", "accSmooth[1]", "accSmooth[2]",
  "imuQuaternion[0]", "imuQuaternion[1]", "imuQuaternion[2]",
  "bfAccelValid", "bfAttitudeValid",
  "rssi", "bfRssiDbm[0]", "bfRssiDbm[1]", "bfLinkQuality", "bfLinkSnr", "bfRxAntenna", "bfRfMode", "bfLinkAgeMs", "bfLinkValid",
  "eRPM[0]", "eRPM[1]", "eRPM[2]", "eRPM[3]",
  "bfTelemOk", "bfFilterFlags", "bfEvents", "bfLoopCode", "bfOverruns",
];
function unsignedField(i: number) {
  return i < 2 || (i >= 35 && i < 45) || (i >= 51 && i !== 54 && i !== 55 && i !== 57);
}
function zigzag(n: number) { return n < 0 ? (-n) * 2 - 1 : n * 2; }
function uv(v: number) {
  const out: number[] = [];
  v = v >>> 0;
  while (v >= 128) { out.push((v & 127) | 128); v >>>= 7; }
  out.push(v);
  return out;
}
const END_MARKER = [...Buffer.from("E\xffEnd of log\0", "latin1")];
function encodeBbl(frames = 20, extras: Array<Record<string, number>> = []): Uint8Array {
  const names = FIELDS_71;
  const signed = names.map((_, i) => (unsignedField(i) ? 0 : 1));
  const header = [
    "H Product:Blackbox flight data recorder by Nicholas Sherlock",
    "H Firmware type:BobFlight",
    "H BobFlight log_schema:4",
    "H motor_poles:14",
    "H Field I name:" + names.join(","),
    "H Field I signed:" + signed.join(","),
    "H Field I predictor:" + names.map(() => 0).join(","),
    "H Field I encoding:" + names.map((_, i) => (unsignedField(i) ? 1 : 0)).join(","),
    "H Field P predictor:" + names.map(() => 1).join(","),
    "H Field P encoding:" + names.map(() => 0).join(","),
    "",
  ].join("\n");
  const parts: number[] = [...Buffer.from(header, "ascii")];
  let prev: number[] | null = null;
  for (let j = 0; j < frames; j++) {
    const extra = extras[j] ?? {};
    const v = names.map(() => 0);
    const set = (n: string, val: number) => { v[names.indexOf(n)] = val; };
    set("loopIteration", j * 2);
    set("time", extra.time ?? 10000 + j * 2000);
    set("gyroADC[0]", extra.gyro0 ?? 250);
    set("gyroADC[1]", extra.gyro1 ?? -125);
    set("gyroADC[2]", extra.gyro2 ?? 40);
    set("gyroUnfilt[0]", 260);
    set("setpoint[0]", extra.set0 ?? 35);
    set("setpoint[1]", -10);
    set("setpoint[2]", 5);
    set("setpoint[3]", extra.thr ?? 250);
    set("axisP[0]", 100); set("axisP[1]", 80); set("axisP[2]", 60);
    set("axisI[0]", -10); set("axisD[0]", 5); set("bfOutput[0]", 95);
    set("motor[0]", 447); set("motor[1]", 847); set("motor[2]", 1247); set("motor[3]", 1647);
    set("bfArmed", extra.armed ?? 1);
    set("bfMode", 1);
    set("bfFailsafe", extra.failsafe ?? 0);
    set("bfDtUs", 1000);
    set("bfDropped", extra.dropped ?? 0);
    set("bfSchema", 4);
    set("bfEvents", extra.events ?? (j === 0 ? 1 : j === frames - 1 ? 2 : 0));
    const kind = j === 0 ? "I" : "P";
    parts.push(kind === "I" ? 0x49 : 0x50);
    for (let i = 0; i < names.length; i++) {
      const bits = kind === "I" ? (unsignedField(i) ? (v[i] >>> 0) : zigzag(v[i] | 0)) : zigzag(((v[i] - (prev as number[])[i]) | 0));
      parts.push(...uv(bits));
    }
    prev = v;
  }
  parts.push(...END_MARKER);
  return Uint8Array.from(parts);
}

function csvLog(): string {
  return [
    "time_us,gyroADC[0],gyroADC[1],gyroADC[2],setpoint[0],setpoint[1],setpoint[2],setpoint[3],axisP[0],axisI[0],axisD[0],bfOutput[0],motor[0],motor[1],motor[2],motor[3],bfArmed,bfMode,bfFailsafe,bfDropped,bfEvents",
    "10000,250,-125,40,35,-10,5,250,100,-10,5,95,447,847,1247,1647,1,1,0,0,1",
    "12000,260,-125,40,36,-10,5,300,110,-10,5,96,447,847,1247,1647,1,1,0,0,0",
    "14000,270,-125,40,37,-10,5,350,120,-10,5,97,447,847,1247,1647,0,1,0,1,2",
  ].join("\n");
}

function fakeFile(name: string, data: Uint8Array | string) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return {
    name,
    size: bytes.length,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}

async function upload(name: string, data: Uint8Array | string) {
  const input = byTestId("bb-trace-file");
  assert.ok(input, "file input");
  const file = fakeFile(name, data);
  await flushSync(() => reactProps(input).onChange({ target: { files: [file], value: "" }, currentTarget: { files: [file], value: "" } }));
  // Each successful load remounts the viewer. A previous summary must not satisfy this wait.
  assert.ok(await waitFor(() => byTestId("bb-trace-file") !== input &&
    (!!shown("bb-trace-summary") || !!shown("bb-trace-no-samples") || !!shown("bb-trace-error"))), `no new result for ${name}`);
  if (shown("bb-trace-summary")) await waitFor(() => {
    const w = shown("bb-trace-window") ?? "";
    return w.length > 0 && w !== "0.000–1.000 s";
  });
}

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); } catch (e) { console.log("FAIL " + name); throw e; }
  passed++; console.log("PASS " + name);
}

function disconnectedHost(commands: string[]) {
  return {
    getConnectionStatus: () => "disconnected",
    sendCommand: async (cmd: string) => { commands.push(cmd); throw new Error("offline viewer must not send " + cmd); },
    storageActionPending: () => false,
    onStorageActivity: () => () => {},
  };
}

async function mountDisconnected() {
  const commands: string[] = [];
  const host = disconnectedHost(commands);
  (globalThis as Record<string, unknown>).document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  const ctx: Record<string, unknown> = {
    host, connectionStatus: "disconnected", lastError: null, setLastError: () => {}, version: null, status: null,
    cliLines: [], appendCli: () => {}, clearCli: () => {}, postFlashGate: false, setPostFlashGate: () => {},
    refreshStatus: async () => {},
  };
  (globalThis as Record<string, unknown>).__setupTestHost = ctx;
  const root: Root = createRoot(container as never);
  flushSync(() => root.render(<BlackboxPage visible={true} />));
  return { commands, root, async done() { root.unmount(); } };
}

function writeCardFile(card: SparseFat32Card, name: string, bytes: Uint8Array) {
  const payload = card.payload(name);
  assert.equal(payload.length, bytes.length);
  payload.set(bytes);
  const f = card.files.find((x) => x.name === name)!;
  const clusBytes = card.secPerClus * 512;
  f.clusters.forEach((c, ci) => {
    const chunk = bytes.subarray(ci * clusBytes, (ci + 1) * clusBytes);
    for (let s = 0; s * 512 < chunk.length; s++) {
      const sector = card.sector(card.clusterLba(c) + s);
      sector.fill(0);
      sector.set(chunk.subarray(s * 512, s * 512 + 512));
    }
  });
}

async function mountSd(bbl: Uint8Array) {
  savedFiles().length = 0;
  const card = new SparseFat32Card({ files: [{ name: "BFL00001.BBL", size: bbl.length, clusters: [3] }] });
  writeCardFile(card, "BFL00001.BBL", bbl);
  const fw = new MockSdCliFirmware({ card, readDelayMs: 1 });
  const factory = new SdSimTransportFactory(fw);
  const client = new BobFlightCliClient(factory);
  await client.connect({ path: "sim://bobflight-sd", transport: "serial" });
  await sleep(5);
  let generation = 0;
  const gate = new CommandGate(() => generation);
  const reader = new SdSectorReader(gate, (cmd, opts) => client.sendCommand(cmd, opts), 4000);
  const storage = new StorageActivity(120);
  const host = {
    getConnectionStatus: () => client.getConnectionStatus(),
    sendCommand: (cmd: CliCommand) => {
      const run = () => gate.run(() => client.sendCommand(cmd));
      return isStorageCommand(cmd) ? storage.track(run) : run();
    },
    storageActionPending: () => storage.pending,
    onStorageActivity: (cb: () => void) => storage.subscribe(cb),
    readSdSector: (sector: number) => reader.read(sector),
  };
  let root: Root | null = null;
  const rerender = () => { if (root) flushSync(() => root!.render(<BlackboxPage visible={true} />)); };
  const ctx: Record<string, unknown> = {
    host, connectionStatus: client.getConnectionStatus(), version: "BobFlight 0.1.0-sdsim", status: null, postFlashGate: false,
    refreshStatus: async () => { const raw = await host.sendCommand("status"); ctx.status = parseStatus(raw); setTimeout(rerender, 0); },
    pollAfterConnect: async () => {}, setLastError: () => {},
  };
  client.onStatus((s) => { generation++; ctx.connectionStatus = s; if (root) setTimeout(rerender, 0); });
  (globalThis as Record<string, unknown>).__setupTestHost = ctx;
  root = createRoot(container as never);
  rerender();
  assert.ok(await waitFor(() => fw.log.includes("blackbox status") && fw.log.includes("status") && !!ctx.status, 4000));
  await sleep(20);
  return {
    fw, card, client, ctx, root, rerender,
    mark: () => fw.log.length,
    async done() { root!.unmount(); root = null; await client.disconnect(); await sleep(5); },
  };
}

async function main() {
  await test("local size limit rejects before reading and supersedes an earlier file", async () => {
    const page = await mountDisconnected();
    const pick = (file: Pick<File, "name" | "size" | "arrayBuffer">) => {
      const input = byTestId("bb-trace-file");
      assert.ok(input);
      flushSync(() => reactProps(input).onChange({ target: { files: [file], value: "" } }));
    };
    await upload("previous.csv", csvLog());
    assert.ok(byTestId("bb-trace-summary"));
    // Simulate file metadata and a delayed read without allocating a large buffer.
    let finish!: (buf: ArrayBuffer) => void;
    const pending = new Promise<ArrayBuffer>(resolve => { finish = resolve; });
    let reads = 0;
    pick({ name: "boundary.csv", size: BLACKBOX_TRACE_MAX_BYTES, arrayBuffer: () => { reads++; return pending; } });
    assert.equal(reads, 1);
    assert.match(pageText(), /Reading file/);
    pick({ name: "large.bbl", size: BLACKBOX_TRACE_MAX_BYTES + 1, arrayBuffer: async () => { reads++; return new ArrayBuffer(0); } });
    assert.equal(reads, 1, "oversized file must not be read");
    const alert = shown("bb-trace-error");
    assert.equal(byTestId("bb-trace-error")?.getAttribute("role"), "alert");
    assert.match(alert ?? "", /64 MiB/);
    assert.doesNotMatch(pageText(), /Reading file/);
    finish(new TextEncoder().encode(csvLog()).buffer);
    await sleep(20);
    assert.equal(shown("bb-trace-error"), alert);
    for (const id of ["file-name", "source", "summary", "pane-gyro", "events", "cursor"]) {
      assert.equal(byTestId(`bb-trace-${id}`), null, id);
    }
    await upload("retry.csv", csvLog());
    assert.equal(byTestId("bb-trace-error"), null);
    assert.match(shown("bb-trace-file-name") ?? "", /retry\.csv/);
    assert.deepEqual(page.commands, []);
    await page.done();
  });

  await test("offline .BBL upload shows summary, panes and events without CLI", async () => {
    const page = await mountDisconnected();
    assert.match(pageText(), /In-app Blackbox trace viewer/);
    assert.match(pageText(), /Open log file/);
    await upload("flight.bbl", encodeBbl(20));
    assert.ok(shown("bb-trace-summary"), pageText().slice(-800));
    assert.match(shown("bb-trace-stat-frames") ?? "", /20 \(I 1 \/ P 19\)/);
    assert.ok(byTestId("bb-trace-pane-gyro") && byTestId("bb-trace-pane-pid") && byTestId("bb-trace-pane-motors"));
    assert.match(shown("bb-trace-events") ?? "", /arm/);
    assert.deepEqual(page.commands, []);
    await page.done();
  });

  await test("offline .CSV upload opens a flight-trace log", async () => {
    const page = await mountDisconnected();
    await upload("flight.csv", csvLog());
    assert.match(shown("bb-trace-stat-frames") ?? "", /3 \(I 0 \/ P 0\)/);
    assert.match(shown("bb-trace-stat-duration") ?? "", /0\.004 s/);
    assert.deepEqual(page.commands, []);
    await page.done();
  });

  await test("BBL schema differences warn without hiding complete frames or truncation", async () => {
    const page = await mountDisconnected();
    const changed = Buffer.from(Buffer.from(encodeBbl(8)).toString("latin1")
      .replace("log_schema:4", "log_schema:9"), "latin1");
    await upload("changed.bbl", changed);
    assert.match(shown("bb-trace-schema") ?? "", /header declares schema 9.*frames report schema 4/i);
    assert.match(shown("bb-trace-schema") ?? "", /units/i);
    assert.ok(byTestId("bb-trace-summary"));
    assert.equal(byTestId("bb-trace-truncation"), null);
    await upload("cut.bbl", changed.slice(0, -3));
    assert.ok(byTestId("bb-trace-schema"));
    assert.ok(byTestId("bb-trace-truncation"));
    await upload("bad.bbl", new Uint8Array());
    assert.ok(byTestId("bb-trace-error"));
    assert.equal(byTestId("bb-trace-schema"), null);
    await upload("valid.bbl", encodeBbl(8));
    assert.equal(byTestId("bb-trace-schema"), null);
    assert.match(shown("bb-trace-source") ?? "", /unverified.*Declared log schema 4/i);
    await upload("plain.csv", csvLog());
    assert.equal(byTestId("bb-trace-schema"), null);
    assert.deepEqual(page.commands, []);
    await page.done();
  });

  await test("parsed file provenance survives renames and clears across replacements", async () => {
    const page = await mountDisconnected();
    const source = () => shown("bb-trace-source") ?? "";
    const withHeader = (h: string) => new Uint8Array([...new TextEncoder().encode(h), ...encodeBbl(8)]);
    await upload("same.csv", withHeader("H BobFlight board: Fixture-X\nH BobFlight fw_version: vTest\n"));
    assert.match(shown("bb-trace-file-name") ?? "", /same\.csv/);
    assert.match(source(), /Parsed as BBL.*Board Fixture-X.*Firmware vTest/);
    assert.match(source(), /unverified/i);
    await upload("same.csv", encodeBbl(8));
    assert.match(source(), /Board unavailable.*Firmware unavailable/);
    assert.doesNotMatch(source(), /Fixture-X|vTest/);
    await upload("blank.bbl", withHeader("H BobFlight board:   \nH Firmware revision: fallback\n"));
    assert.match(source(), /Board unavailable.*Firmware fallback/);
    await upload("renamed.bbl", csvLog());
    assert.match(shown("bb-trace-file-name") ?? "", /renamed\.bbl/);
    assert.match(source(), /Parsed as CSV.*Board and firmware unavailable/);
    assert.doesNotMatch(source(), /fallback|Fixture-X|vTest/);
    await upload("empty.csv", new Uint8Array());
    assert.ok(byTestId("bb-trace-error"));
    assert.equal(byTestId("bb-trace-source"), null);
    await upload("retry.bbl", withHeader("H BobFlight board: Retry\n"));
    assert.match(source(), /Board Retry.*Firmware unavailable/);
    assert.deepEqual(page.commands, []);
    await page.done();
  });

  await test("invalid CSV times clear the previous trace and a valid file restores it offline", async () => {
    const page = await mountDisconnected();
    for (const [value, reason] of [["", /missing or invalid/i], ["bad", /missing or invalid/i], ["9000", /backward/i]] as const) {
      await upload("previous.csv", csvLog());
      assert.ok(byTestId("bb-trace-summary"));
      await upload("broken.csv", csvLog().replace("12000,", value + ","));
      const message = shown("bb-trace-error") ?? "";
      assert.equal(byTestId("bb-trace-error")?.getAttribute("role"), "alert");
      assert.match(message, /time_us.*data row 2/);
      assert.match(message, reason);
      for (const id of ["summary", "file-name", "pane-gyro", "events", "cursor"]) {
        assert.equal(byTestId(`bb-trace-${id}`), null, id);
      }
    }
    await upload("retry.csv", csvLog());
    assert.equal(byTestId("bb-trace-error"), null);
    assert.match(shown("bb-trace-stat-rate") ?? "", /500\.0 Hz/);
    assert.deepEqual(page.commands, []);
    await page.done();
  });

  await test("malformed final timestamp quotes clear the trace and allow a quoted retry", async () => {
    const page = await mountDisconnected();
    const csv = (stamp: string) => [
      "gyro_roll,gyro_pitch,gyro_yaw,motor[0],motor[1],motor[2],motor[3],time_us",
      "1,2,3,4,5,6,7,10000",
      "1,2,3,4,5,6,7," + stamp,
    ].join("\n");
    for (const token of ['"12000', '12"00"0']) {
      await upload("previous.csv", csv('"12000.0"'));
      assert.ok(byTestId("bb-trace-summary"));
      await upload("broken.csv", csv(token));
      assert.equal(byTestId("bb-trace-error")?.getAttribute("role"), "alert");
      assert.match(shown("bb-trace-error") ?? "", /time_us.*data row 2/);
      for (const id of ["summary", "file-name", "pane-gyro", "events", "cursor"]) {
        assert.equal(byTestId(`bb-trace-${id}`), null, id);
      }
      await upload("retry.csv", csv('"1.2e4"'));
      assert.equal(byTestId("bb-trace-error"), null);
      assert.match(shown("bb-trace-stat-rate") ?? "", /500\.0 Hz/);
    }
    assert.deepEqual(page.commands, []);
    await page.done();
  });

  await test("sparse CSV distinguishes missing fields, partial columns and recorded zeros", async () => {
    const page = await mountDisconnected();
    const csv = (cols = "", a = "", b = "") => [
      "time_ms,gyro_roll,gyro_pitch,gyro_yaw,motor[0],motor[1],motor[2],motor[3]" + cols,
      "0,25,-12.5,4,0,48,2047,447" + a,
      "10,26,-12.5,4,0,48,2047,447" + b,
    ].join("\n");
    const inspect = (clientX: number) => {
      const svg = byTestId("bb-trace-svg-gyro")!;
      flushSync(() => reactProps(svg).onPointerMove({ clientX, currentTarget: svg }));
      return shown("bb-trace-cursor") ?? "";
    };
    const count = (key: string) => container.findAll(e => e.getAttribute("data-series") === key).length;
    await upload("sparse.csv", csv());
    const first = inspect(48);
    assert.match(first, /Gyro R.P.Y 25\.0/);
    assert.match(first, /Armed unavailable · Mode unavailable · Failsafe unavailable/);
    assert.match(first, /Throttle unavailable/);
    assert.match(first, /Events unavailable/);
    assert.match(first, /Setpoint R.P.Y unavailable/);
    for (const key of ["armed", "events", "dropped"]) assert.equal(shown(`bb-trace-stat-${key}`), "Unavailable");
    for (const key of ["p", "i", "d", "out", "setpoint", "thr"]) assert.equal(count(key), 0);
    assert.equal(count("gyro"), 1);
    assert.equal(count("m1"), 1);

    const cols = ",armed,mode,failsafe,dropped,events,setpoint[3],axisP[0]";
    const zero = ",0,0,0,0,0,0,0";
    await upload("zero.csv", csv(cols, zero, zero));
    assert.match(inspect(48), /Armed no · Mode angle · Failsafe idle/);
    assert.match(inspect(48), /Events none/);
    assert.match(inspect(48), /Throttle 0\.0%/);
    assert.equal(shown("bb-trace-stat-armed"), "0.000 s");
    for (const key of ["events", "dropped"]) assert.equal(shown(`bb-trace-stat-${key}`), "0");
    assert.equal(count("p"), 1);
    assert.equal(count("thr"), 1);

    await upload("partial.csv", csv(cols, ",1,1,1,4,1,250,50", ",,bad,,,NaN,,"));
    assert.match(inspect(48), /Armed yes · Mode acro · Failsafe hold/);
    assert.match(inspect(48), /Throttle 25\.0%/);
    assert.match(inspect(788), /Armed unavailable · Mode unavailable · Failsafe unavailable/);
    assert.match(inspect(788), /Throttle unavailable/);
    assert.equal(count("thr"), 0);
    for (const key of ["events", "dropped", "armed"]) assert.equal(shown(`bb-trace-stat-${key}`), "Unavailable");
    assert.match(shown("bb-trace-events") ?? "", /arm/);
    await upload("gyro.csv", "time_ms,gyro_roll,gyro_pitch,gyro_yaw\n0,0,0,0\n10,0,0,0");
    assert.equal(shown("bb-trace-stat-motor"), "Unavailable");
    assert.equal(shown("bb-trace-stat-gyro"), "0.0 deg/s");
    assert.equal(count("m1"), 0);
    await upload("motors.csv", "time_ms,motor[0],motor[1],motor[2],motor[3]\n0,0,0,0,0\n10,0,0,0,0");
    assert.equal(shown("bb-trace-stat-gyro"), "Unavailable");
    assert.equal(count("gyro"), 0);
    assert.equal(count("m1"), 1);
    assert.deepEqual(page.commands, []);
    await page.done();
  });

  await test("incomplete CSV keeps a time and event cursor without synthetic curves", async () => {
    const page = await mountDisconnected();
    const rows = "time_ms,gyroRoll,gyroPitch,gyroYaw,bfEvents\n0,11,,,1\n10,,22,33,";
    await upload("incomplete.csv", rows);
    const svg = byTestId("bb-trace-svg-timeline");
    assert.ok(svg, "missing timeline for incomplete CSV");
    assert.ok(byTestId("bb-trace-event"));
    assert.equal(container.findAll(e => e.getAttribute("data-series") != null).length, 0);
    assert.match(shown("bb-trace-cursor") ?? "", /timeline/);
    flushSync(() => reactProps(svg!).onPointerMove({ clientX: 48, currentTarget: svg }));
    assert.match(shown("bb-trace-cursor") ?? "", /11\.0 \/ unavailable \/ unavailable/);
    assert.match(shown("bb-trace-cursor") ?? "", /Events arm/);
    flushSync(() => reactProps(svg!).onPointerMove({ clientX: 788, currentTarget: svg }));
    assert.match(shown("bb-trace-cursor") ?? "", /unavailable \/ 22\.0 \/ 33\.0/);
    assert.match(shown("bb-trace-cursor") ?? "", /Events unavailable/);
    await upload("equal.csv", rows.replace("10,,22", "0,,0"));
    const slider = byTestId("bb-trace-row")!;
    assert.ok(Number.isFinite(Number.parseFloat(byTestId("bb-trace-event")!.getAttribute("x1") ?? "")));
    flushSync(() => reactProps(slider).onFocus());
    assert.match(shown("bb-trace-cursor") ?? "", /11\.0 \/ unavailable \/ unavailable/);
    flushSync(() => reactProps(slider).onChange({ currentTarget: { valueAsNumber: 2 } }));
    assert.match(shown("bb-trace-cursor") ?? "", /unavailable \/ 0\.0 \/ 33\.0/);
    assert.deepEqual(page.commands, []);
    await page.done();
  });

  await test("motor CSV retains a single named gyro axis", async () => {
    const page = await mountDisconnected();
    await upload("single.csv", "time_ms,motor0,motor1,motor2,motor3,gyro_roll\n0,0,0,0,0,11\n10,0,0,0,0,0");
    assert.ok(byTestId("bb-trace-svg-gyro"), "single supplied axis missing");
    assert.equal(byTestId("bb-trace-svg-timeline"), null);
    assert.equal(shown("bb-trace-stat-gyro"), "Unavailable");
    const svg = byTestId("bb-trace-svg-motors")!;
    flushSync(() => reactProps(svg).onPointerMove({ clientX: 48, currentTarget: svg }));
    assert.match(shown("bb-trace-cursor") ?? "", /11\.0 \/ unavailable \/ unavailable/);
    assert.deepEqual(page.commands, []);
    await page.done();
  });

  await test("equal CSV times allow choosing every sample alongside complete motor charts", async () => {
    const page = await mountDisconnected();
    const rows = "time_ms,motor0,motor1,motor2,motor3,gyro_roll,bfEvents\n0,0,0,0,0,,\n0,0,0,0,0,11,1";
    await upload("equal-motors.csv", rows);
    assert.ok(byTestId("bb-trace-svg-motors"));
    assert.equal(byTestId("bb-trace-svg-timeline"), null);
    const slider = byTestId("bb-trace-row");
    assert.ok(slider, "missing duplicate-time selector alongside complete chart");
    const choose = (valueAsNumber: number) => {
      flushSync(() => reactProps(slider!).onChange({ currentTarget: { valueAsNumber } }));
      return shown("bb-trace-cursor") ?? "";
    };
    assert.match(choose(2), /Gyro R.P.Y 11\.0 \/ unavailable \/ unavailable.*Events arm/);
    assert.match(choose(1), /Gyro R.P.Y unavailable \/ unavailable \/ unavailable.*Events unavailable/);
    await upload("mixed-times.csv", rows + "\n10,0,0,0,0,,");
    assert.ok(byTestId("bb-trace-row"));
    await upload("distinct.csv", rows.replace("\n0,0,0,0,0,11", "\n10,0,0,0,0,11"));
    assert.equal(byTestId("bb-trace-row"), null);
    assert.deepEqual(page.commands, []);
    await page.done();
  });

  await test("axis switching and channel toggles", async () => {
    const page = await mountDisconnected();
    await upload("flight.bbl", encodeBbl(12));
    clickId("bb-trace-axis-pitch");
    assert.match(pageText(), /Gyro Pitch/);
    clickId("bb-trace-axis-yaw");
    assert.match(pageText(), /Gyro Yaw/);
    clickId("bb-trace-axis-roll");
    setChecked("bb-trace-toggle-unfilt", true);
    assert.match(pageText(), /Unfiltered Roll/);
    setChecked("bb-trace-toggle-p", false);
    assert.equal(container.findAll((e) => e.getAttribute("data-series") === "p").length, 0);
    setChecked("bb-trace-toggle-m1", false);
    assert.equal(container.findAll((e) => e.getAttribute("data-series") === "m1").length, 0);
    setChecked("bb-trace-toggle-thr", false);
    assert.equal(container.findAll((e) => e.getAttribute("data-series") === "thr").length, 0);
    assert.deepEqual(page.commands, []);
    await page.done();
  });

  await test("zoom, pan, range select and reset", async () => {
    const page = await mountDisconnected();
    await upload("flight.bbl", encodeBbl(40));
    const full = shown("bb-trace-window") ?? "";
    clickId("bb-trace-zoom-in");
    const zoomed = shown("bb-trace-window") ?? "";
    assert.notEqual(zoomed, full);
    clickId("bb-trace-pan-right");
    const panned = shown("bb-trace-window") ?? "";
    assert.notEqual(panned, zoomed);
    clickId("bb-trace-pan-left");
    clickId("bb-trace-zoom-out");
    clickId("bb-trace-zoom-reset");
    assert.equal(shown("bb-trace-window"), full);
    const svg = byTestId("bb-trace-svg-gyro")!;
    flushSync(() => reactProps(svg).onPointerDown({ clientX: 80, button: 0, shiftKey: false, currentTarget: svg }));
    flushSync(() => reactProps(svg).onPointerMove({ clientX: 400, currentTarget: svg }));
    flushSync(() => reactProps(svg).onPointerUp({ clientX: 400, currentTarget: svg }));
    assert.notEqual(shown("bb-trace-window"), full);
    const range = byTestId("bb-trace-range")!;
    flushSync(() => reactProps(range).onChange({ target: { value: String(range.getAttribute("min") ?? "0") }, currentTarget: { value: "0.02" } }));
    clickId("bb-trace-zoom-reset");
    flushSync(() => reactProps(svg).onWheel({ deltaY: -100, clientX: 200, currentTarget: svg, preventDefault() {} }));
    assert.notEqual(shown("bb-trace-window"), full);
    assert.deepEqual(page.commands, []);
    await page.done();
  });

  await test("pasted NOR reports stay offline and clear stale identity on invalid input", async () => {
    const page = await mountDisconnected();
    const guidance = container.textContent ?? "";
    assert.match(guidance, /complete reply saved or copied from the Configurator CLI.*read-only flash_info/);
    assert.match(guidance, /earlier sessions after reconnecting.*source and age are unverified/);
    assert.match(guidance, /flash_probe_api: 1 through flash_info_end: 1/);
    const paste = (value: string) => {
      flushSync(() => reactProps(byTestId("nor-input")!).onChange({ currentTarget: { value } }));
      return shown("nor-result") ?? "";
    };
    const report = [
      "flash_probe_api: 1", "flash_backend: spi-nor", "flash_state: complete", "flash_reason: identified",
      "flash_jedec: EF 40 18", "flash_geometry_known: yes", "flash_capacity_bytes: 16777216",
      "flash_status_valid: yes", "flash_status: 00", "flash_read_only: yes",
      "flash_recording_supported: no", "flash_info_end: 1",
    ].join("\r\n");
    const unknown = report.replace("identified", "unknown-jedec").replace("EF 40 18", "12 34 56")
      .replace("known: yes", "known: no").replace("16777216", "unavailable");
    const error = unknown.replace("complete", "error").replace("unknown-jedec", "timeout").replace("valid: yes", "valid: no");
    const unavailable = "flash_probe_api: 1\nflash_state: unavailable\nflash_reason: unsupported-backend\n" +
      "flash_read_only: yes\nflash_recording_supported: no\nflash_info_end: 1\n";
    assert.match(paste(report), /complete.*identified.*EF 40 18.*16777216 bytes.*0x00.*valid.*Read-only.*unsupported/);
    assert.match(paste(report.replace("identified", "flash-busy").replace("status: 00", "status: 01")), /flash-busy.*0x01/);
    assert.match(paste(unknown), /12 34 56.*capacity unknown/);
    assert.match(paste(error), /error.*timeout.*status unavailable/);
    assert.doesNotMatch(paste(error), /12 34 56|0x00/);
    assert.match(paste(unavailable), /unavailable.*unsupported-backend/);
    for (const bytes of ["00", "FF"]) {
      const raw = unknown.replace("12 34 56", [bytes, bytes, bytes].join(" "))
        .replace("status: 00", "status: " + bytes)
        .replace("unknown-jedec", bytes === "FF" ? "flash-busy" : "unknown-jedec");
      const result = paste(raw);
      assert.match(result, /Chip identity and busy state unconfirmed/);
      assert.match(result, /capacity unknown/);
      assert.ok(result.includes("0x" + bytes));
      assert.doesNotMatch(result, /reported valid/);
    }
    assert.doesNotMatch(paste(report), /unconfirmed/);
    const contradictions = {
      busyWithClearBit: report.replace("identified", "flash-busy"),
      identifiedWithBusyBit: report.replace("status: 00", "status: 01"),
      unknownWithCapacity: report.replace("EF 40 18", "12 34 56"),
      wrongCapacity: report.replace("16777216", "33554432"),
      unavailableIdentified: unavailable.replace("unsupported-backend", "identified"),
      knownAsUnknown: unknown.replace("12 34 56", "EF 40 19"),
      errorIdentified: error.replace("timeout", "identified"),
      unknownWithBusyBit: unknown.replace("status: 00", "status: 03"),
    };
    const accepted = Object.entries(contradictions).filter(([, text]) => {
      paste(report);
      return !paste(text).startsWith("Cannot interpret");
    }).map(([name]) => name);
    assert.deepEqual(accepted, []);
    assert.match(paste(report.replace("EF 40 18", "ef 40 19").replace("16777216", "33554432")
      .replace("status: 00", "status: 02")), /identified.*33554432 bytes.*0x02/);
    assert.match(paste(unknown.replace("unknown-jedec", "flash-busy").replace("status: 00", "status: 03")),
      /flash-busy.*capacity unknown.*0x03/);
    assert.match(paste(unavailable.replace("unsupported-backend", "mock-no-physical-flash")), /unavailable.*mock/);
    assert.match(paste(error.replace("12 34 56", "EF 40 18")), /timeout.*Identity, capacity and status unavailable/);
    for (const bad of [report.slice(0, -1), report + "\n" + report, report.replace("api: 1", "api: 2"),
      report.replace("valid: yes", "valid: no"), report.replace("EF", "GH"), report.replace("known: yes", "known: no"),
      report.replace("supported: no", "supported: yes"), report.replace("only: yes", "only: no"),
      report.replace("identified", "timeout"), report.replace("flash_reason", "flash_state"), report + "\nextra", error.replace("valid: no", "valid: yes")]) {
      paste(report);
      assert.match(paste(bad), /^Cannot interpret/);
      assert.doesNotMatch(shown("nor-result") ?? "", /EF 40 18|16777216/);
    }
    paste(report);
    flushSync(() => reactProps(byTestId("nor-clear")!).onClick());
    assert.equal(shown("nor-result"), "No report supplied.");
    assert.deepEqual(page.commands, []);
    await page.done();
  });

  await test("synchronized cursor readout shows exact sample fields", async () => {
    const page = await mountDisconnected();
    await upload("flight.bbl", encodeBbl(10, [{ time: 10000, gyro0: 250, set0: 35, thr: 250, armed: 1, events: 1 }]));
    const svg = byTestId("bb-trace-svg-gyro")!;
    flushSync(() => reactProps(svg).onPointerMove({ clientX: 48, currentTarget: svg }));
    flushSync(() => reactProps(svg).onPointerDown({ clientX: 48, button: 0, shiftKey: false, currentTarget: svg }));
    flushSync(() => reactProps(svg).onPointerUp({ clientX: 48, currentTarget: svg }));
    const cursor = shown("bb-trace-cursor") ?? "";
    assert.match(cursor, /0\.0100 s/);
    assert.match(cursor, /10\.00 ms/);
    assert.match(cursor, /25\.0/);
    assert.match(cursor, /35\.0/);
    assert.match(cursor, /447/);
    assert.match(cursor, /Throttle 25\.0%/);
    assert.match(cursor, /Armed yes/);
    assert.match(cursor, /acro/);
    assert.ok(byTestId("bb-trace-crosshair"));
    assert.deepEqual(page.commands, []);
    await page.done();
  });

  await test("error banners for bad files and USB-bench CSV", async () => {
    const page = await mountDisconnected();
    await upload("noise.bin", Uint8Array.from([0, 1, 2, 3, 9, 8, 7]));
    assert.match(shown("bb-trace-error") ?? "", /not a BobFlight/);
    await upload("bobflight-bench-now.csv", '"command","requested_ms","received_ms","field","value"\n"sensors","0","1","gyro","x"\n');
    assert.match(shown("bb-trace-error") ?? "", /USB-bench snapshot/);
    assert.deepEqual(page.commands, []);
    await page.done();
  });

  await test("closed empty sessions have no trace and cannot hide a damaged file", async () => {
    const page = await mountDisconnected();
    const empty = Buffer.from(Buffer.from(encodeBbl(0)).toString("latin1")
      .replace("H Firmware type:", "H Data version:2\nH Firmware type:"), "latin1");
    await upload("previous.bbl", encodeBbl(4));
    await upload("empty-session.bbl", empty);
    assert.equal(byTestId("bb-trace-no-samples")?.getAttribute("role"), "status");
    assert.match(shown("bb-trace-no-samples") ?? "", /empty-session.bbl.*Session closed without recorded samples/);
    for (const id of ["error", "summary", "pane-gyro", "pane-pid", "pane-motors", "cursor", "events"]) {
      assert.equal(byTestId("bb-trace-" + id), null, id);
    }
    const damaged = Buffer.from(empty);
    damaged[damaged.length - 1] = 1;
    for (const bad of [empty.slice(0, -END_MARKER.length), empty.slice(0, -1), damaged,
      Buffer.concat([empty, Buffer.from([0])]), encodeBbl(1).slice(0, -END_MARKER.length - 1),
      Buffer.from(empty.toString("latin1").replace("log_schema:4", "log_schema:9"), "latin1")]) {
      await upload("broken.bbl", bad);
      assert.ok(byTestId("bb-trace-error"));
      assert.equal(byTestId("bb-trace-no-samples"), null);
    }
    await upload("empty-session.bbl", empty);
    await upload("retry.bbl", encodeBbl(4));
    assert.ok(byTestId("bb-trace-summary"));
    assert.equal(byTestId("bb-trace-no-samples"), null);
    assert.deepEqual(page.commands, []);
    await page.done();
  });

  await test("empty files and incomplete first frames clear the previous log and allow retry", async () => {
    const page = await mountDisconnected();
    for (const [bytes, reason] of [
      [new Uint8Array(), /file is empty/i],
      [encodeBbl(1).slice(0, -END_MARKER.length - 1), /inside the first frame/],
    ] as const) {
      await upload("previous.bbl", encodeBbl(8).slice(0, -6));
      assert.ok(shown("bb-trace-truncation") && shown("bb-trace-summary"));
      await upload("bad.bbl", bytes);
      assert.equal(byTestId("bb-trace-error")?.getAttribute("role"), "alert");
      assert.match(shown("bb-trace-error") ?? "", reason);
      assert.match(shown("bb-trace-error") ?? "", /Open log file/);
      for (const id of ["file-name", "summary", "truncation", "pane-gyro", "pane-pid", "pane-motors", "events"]) {
        assert.equal(byTestId(`bb-trace-${id}`), null, id);
      }
      await upload("retry.csv", csvLog());
      assert.match(shown("bb-trace-file-name") ?? "", /retry\.csv/);
      assert.ok(shown("bb-trace-summary"));
      assert.equal(byTestId("bb-trace-error"), null);
    }
    assert.deepEqual(page.commands, []);
    await page.done();
  });

  await test("a cut frame and a cut end marker retain different complete frame counts", async () => {
    const page = await mountDisconnected();
    const full = encodeBbl(8);
    for (const [cut, count] of [[END_MARKER.length + 1, 7], [6, 8]] as const) {
      await upload("cut.bbl", full.slice(0, -cut));
      assert.equal(byTestId("bb-trace-truncation")?.getAttribute("role"), "status");
      const warning = shown("bb-trace-truncation") ?? "";
      assert.ok(warning.includes(`Complete frames read: ${count}.`), warning);
      assert.match(warning, /Trailing bytes skipped: [1-9]\d*/);
      assert.equal(shown("bb-trace-stat-frames"), `${count} (I 1 / P ${count - 1})`);
      assert.equal(shown("bb-trace-stat-duration"), count === 7 ? "0.012 s (12.0 ms)" : "0.014 s (14.0 ms)");
      assert.match(shown("bb-trace-summary") ?? "", /^Time span of complete frames/);
      assert.ok(byTestId("bb-trace-pane-gyro"));
      assert.equal(byTestId("bb-trace-error"), null);
    }
    await upload("no-end.bbl", full.slice(0, -END_MARKER.length));
    assert.match(shown("bb-trace-truncation") ?? "", /No end-of-log marker.*completeness is unknown/);
    assert.equal(shown("bb-trace-stat-frames"), "8 (I 1 / P 7)");
    assert.ok(byTestId("bb-trace-pane-gyro"));
    assert.match(shown("bb-trace-summary") ?? "", /^Time span of complete frames/);
    await upload("good.bbl", full);
    assert.match(shown("bb-trace-summary") ?? "", /^Duration/);
    assert.equal(shown("bb-trace-stat-duration"), "0.014 s (14.0 ms)");
    assert.equal(byTestId("bb-trace-truncation"), null);
    assert.match(shown("bb-trace-file-name") ?? "", /good\.bbl/);
    assert.deepEqual(page.commands, []);
    await page.done();
  });

  await test("SD download offers Open in Trace Viewer and sends no extra commands for the viewer", async () => {
    const bbl = encodeBbl(16);
    const r = await mountSd(bbl);
    click("Probe card and list logs");
    assert.ok(await waitFor(() => pageText().includes("Download BFL00001.BBL")));
    const before = r.mark();
    click("Download BFL00001.BBL");
    assert.ok(await waitFor(() => !!shown("bb-download-open-trace") && pageText().includes("Open in Trace Viewer"), 10000), pageText().slice(-600));
    assert.match(shown("bb-download-message") ?? "", /^Assembled BFL00001\.BBL: .*sectors CRC-verified\. Browser download requested\. Saving to disk is unconfirmed\./);
    assert.match(shown("bb-download-open-trace") ?? "", /BFL00001\.BBL is available in memory/);
    assert.doesNotMatch(pageText(), /Saved BFL00001|A file is saved/i);
    const afterDownload = r.fw.log.slice(before);
    click("Open in Trace Viewer");
    assert.ok(await waitFor(() => /16 \(I 1 \/ P 15\)/.test(shown("bb-trace-stat-frames") ?? "")), shown("bb-trace-error") ?? pageText().slice(-400));
    assert.match(shown("bb-trace-file-name") ?? "", /BFL00001\.BBL/);
    const afterOpen = r.fw.log.slice(before);
    assert.deepEqual(afterOpen, afterDownload, "opening the viewer must not send CLI commands");
    assert.equal(savedFiles().length, 1);
    await r.done();
  });

  await test("letterboxed SVG uses getScreenCTM so the cursor hits the sample under the pointer", async () => {
    const page = await mountDisconnected();
    await upload("flight.bbl", encodeBbl(10));
    const svg = byTestId("bb-trace-svg-gyro")! as FakeElement & {
      getBoundingClientRect: () => { left: number; width: number; height: number };
      getScreenCTM: () => { a: number; b: number; c: number; d: number; e: number; f: number };
    };
    svg.getBoundingClientRect = () => ({ left: 0, width: 1600, height: 168 });
    svg.getScreenCTM = () => ({ a: 1, b: 0, c: 0, d: 1, e: 400, f: 0 });
    flushSync(() => reactProps(svg).onPointerMove({ clientX: 1200, currentTarget: svg }));
    flushSync(() => reactProps(svg).onPointerDown({ clientX: 1200, button: 0, shiftKey: false, pointerId: 1, currentTarget: svg }));
    flushSync(() => reactProps(svg).onPointerUp({ clientX: 1200, pointerId: 1, currentTarget: svg }));
    const cursor = shown("bb-trace-cursor") ?? "";
    assert.match(cursor, /0\.0280 s/, cursor);
    assert.deepEqual(page.commands, []);
    await page.done();
  });

  await test("drag-zoom works twice and pointercancel clears a stuck zoom box", async () => {
    const page = await mountDisconnected();
    await upload("flight.bbl", encodeBbl(40));
    const full = shown("bb-trace-window") ?? "";
    const svg = byTestId("bb-trace-svg-gyro")!;
    const drag = (x0: number, x1: number) => {
      flushSync(() => reactProps(svg).onPointerDown({ clientX: x0, button: 0, shiftKey: false, pointerId: 1, currentTarget: svg, preventDefault() {} }));
      flushSync(() => reactProps(svg).onPointerMove({ clientX: x1, pointerId: 1, currentTarget: svg }));
      flushSync(() => reactProps(svg).onPointerUp({ clientX: x1, pointerId: 1, currentTarget: svg }));
    };
    drag(80, 400);
    const first = shown("bb-trace-window") ?? "";
    assert.notEqual(first, full);
    clickId("bb-trace-zoom-reset");
    drag(120, 500);
    const second = shown("bb-trace-window") ?? "";
    assert.notEqual(second, full);
    clickId("bb-trace-zoom-reset");
    flushSync(() => reactProps(svg).onPointerDown({ clientX: 100, button: 0, shiftKey: false, pointerId: 1, currentTarget: svg, preventDefault() {} }));
    flushSync(() => reactProps(svg).onPointerMove({ clientX: 360, pointerId: 1, currentTarget: svg }));
    flushSync(() => reactProps(svg).onPointerCancel({ pointerId: 1, currentTarget: svg }));
    assert.equal(shown("bb-trace-window"), full);
    drag(140, 520);
    assert.notEqual(shown("bb-trace-window"), full);
    assert.deepEqual(page.commands, []);
    await page.done();
  });

  await test("cursor and zoom follow the SVG transform when the pane is wider than the drawing", async () => {
    const page = await mountDisconnected();
    await upload("flight.bbl", encodeBbl(41)); // 0.010 to 0.090 s
    const svg = byTestId("bb-trace-svg-gyro")! as FakeElement & Record<string, unknown>;
    // 1200 px pane: the 800-unit drawing is centered at scale 1, 200 px from the left edge.
    svg.getBoundingClientRect = () => ({ left: 0, width: 1200 });
    svg.getScreenCTM = () => ({ a: 1, e: 200 });
    const at = (f: number) => 200 + 48 + 740 * f;
    flushSync(() => reactProps(svg).onPointerMove({ clientX: at(1), currentTarget: svg }));
    assert.match(shown("bb-trace-cursor") ?? "", /Cursor 0\.0900 s/);
    flushSync(() => reactProps(svg).onPointerDown({ clientX: at(0.25), button: 0, shiftKey: false, currentTarget: svg }));
    flushSync(() => reactProps(svg).onPointerUp({ clientX: at(0.5), currentTarget: svg }));
    assert.equal(shown("bb-trace-window"), "0.030–0.050 s");
    flushSync(() => reactProps(svg).onPointerDown({ clientX: at(0.2), button: 0, shiftKey: false, currentTarget: svg }));
    flushSync(() => reactProps(svg).onPointerMove({ clientX: at(0.4), currentTarget: svg }));
    assert.equal(svg.findAll((e) => e.tagName.toLowerCase() === "rect").length, 1);
    flushSync(() => reactProps(svg).onPointerCancel({ currentTarget: svg }));
    assert.equal(svg.findAll((e) => e.tagName.toLowerCase() === "rect").length, 0);
    await page.done();
  });

  await test("Open in Trace Viewer never outlives a failed download or the connection", async () => {
    const r = await mountSd(encodeBbl(16));
    click("Probe card and list logs");
    assert.ok(await waitFor(() => pageText().includes("Download BFL00001.BBL")));
    click("Download BFL00001.BBL");
    assert.ok(await waitFor(() => !!shown("bb-download-open-trace"), 10000));
    r.fw.addFault(r.card.fileSectorLba("BFL00001.BBL", 512), { type: "crc" }, { type: "crc" });
    click("Download BFL00001.BBL");
    assert.ok(await waitFor(() => /Nothing was saved/.test(shown("bb-download-message") ?? ""), 10000));
    assert.equal(shown("bb-download-open-trace"), null, "a failed download must not still say Saved");
    click("Download BFL00001.BBL");
    assert.ok(await waitFor(() => !!shown("bb-download-open-trace"), 10000));
    await r.client.disconnect();
    r.ctx.connectionStatus = "disconnected";
    r.rerender();
    assert.ok(await waitFor(() => shown("bb-download-open-trace") === null, 2000), "disconnect clears the offer");
    await r.done();
  });

  await test("failed download or disconnect clears the previous Open in Trace Viewer offer", async () => {
    const bbl = encodeBbl(16);
    const r = await mountSd(bbl);
    click("Probe card and list logs");
    assert.ok(await waitFor(() => pageText().includes("Download BFL00001.BBL")));
    click("Download BFL00001.BBL");
    assert.ok(await waitFor(() => !!shown("bb-download-open-trace"), 10000), pageText().slice(-400));
    const sector = r.card.fileSectorLba("BFL00001.BBL", 0);
    r.fw.addFault(sector, { type: "crc" }, { type: "crc" });
    click("Download BFL00001.BBL");
    assert.ok(await waitFor(() => /CRC mismatch/.test(shown("bb-download-message") ?? "") && !shown("bb-download-open-trace"), 10000), pageText().slice(-500));
    assert.equal(shown("bb-download-open-trace"), null);
    r.fw.faults.delete(sector);
    click("Download BFL00001.BBL");
    assert.ok(await waitFor(() => !!shown("bb-download-open-trace"), 10000), pageText().slice(-400));
    await r.client.disconnect();
    r.ctx.connectionStatus = "disconnected";
    r.rerender();
    assert.ok(await waitFor(() => !shown("bb-download-open-trace")), pageText().slice(-400));
    await r.done();
  });

  console.log(`${passed} passed`);
}

main().catch((e) => { console.error(e); process.exit(1); });
