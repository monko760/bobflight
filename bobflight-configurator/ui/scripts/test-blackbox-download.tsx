/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * Render test for the Blackbox tab SD download (BB2a): the real BlackboxPage in
 * the #57 fake DOM (useHost and saveBlob stubbed by run-blackbox-download.mjs)
 * over the real BobFlightCliClient, the real UI CommandGate and the protocol
 * SdSectorReader, talking to a FW-faithful `sd` CLI model with a sparse FAT32
 * card (protocol/src/sd-read-mock.ts). Asserts what a user sees (visible text
 * only), what was sent on the wire, and what was saved.
 */
import assert from "node:assert/strict";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { savedFiles } from "./fixtures/saveBlobStub";
import { BlackboxPage } from "../src/pages/BlackboxPage";
import { CommandGate, GATE_BUSY_MESSAGE, GATE_QUEUE_LIMIT } from "../src/protocol/commandGate";
import { SdDownloadController, RECORDER_STATE_UNKNOWN, ARM_STATE_UNKNOWN, GATE_BUSY_TEXT, GATE_BUSY_MID_READ_TEXT } from "../src/blackbox/sdDownload";
import { StorageActivity, isStorageCommand, STORAGE_ACTIVITY_HOLD_MS } from "../src/protocol/storageActivity";
import { createHost } from "../src/protocol/createHost";
import {
  BobFlightCliClient,
  SdSectorReader,
  parseStatus,
  crc32Ieee,
  formatCrc32,
  SD_DATA_ERROR_TEXTS,
  SD_PROBE_TIMEOUT_MS,
  type CliCommand,
} from "@bobflight/protocol";
import { SparseFat32Card, MockSdCliFirmware, SdSimTransportFactory, MOCK_BLACKBOX_IDLE_STATUS, type MockSdFirmwareOptions } from "../../protocol/src/sd-read-mock";

const { container } = installFakeDom();
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, ms = 6000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(5); }
  return pred();
}

// ---- what a user sees -------------------------------------------------------
const isEl = (n: unknown): n is FakeElement => !!n && (n as FakeElement).nodeType === 1;
/** Hidden to a user: hidden attr, aria-hidden, display:none, visibility:hidden, opacity 0, screen-reader-only classes. */
function isHidden(e: FakeElement): boolean {
  const cls = (e.getAttribute("class") ?? "").split(/\s+/);
  return e.hasAttribute("hidden") || e.getAttribute("aria-hidden") === "true" || e.style.display === "none" ||
    e.style.visibility === "hidden" || e.style.opacity === "0" || cls.includes("sr-only") || cls.includes("visually-hidden");
}
/** Text a user can see: hidden subtrees skipped, closed <details> show only their <summary>. */
function visibleText(n: FakeElement): string {
  if (isHidden(n)) return "";
  const kids = n.tagName === "DETAILS" && !n.hasAttribute("open") ? n.childNodes.filter((c) => isEl(c) && c.tagName === "SUMMARY") : n.childNodes;
  return kids.map((c) => (isEl(c) ? visibleText(c) : c.textContent)).join("");
}
const byTestId = (id: string) => container.findAll((e) => e.getAttribute("data-testid") === id)[0] ?? null;
/** Visible text of a test id, or null when absent/hidden anywhere up the tree. */
function shown(id: string): string | null {
  const el = byTestId(id);
  if (!el) return null;
  for (let p: FakeElement | null = el; p && p !== container; p = p.parentNode as FakeElement | null) if (isHidden(p)) return null;
  return visibleText(el);
}
const pageText = () => visibleText(container);
const isDisabled = (e: FakeElement) => e.disabled || e.hasAttribute("disabled");
function button(text: string): FakeElement {
  const b = container.findAll((e) => e.tagName === "BUTTON" && visibleText(e).trim() === text)[0];
  assert.ok(b, `button "${text}" rendered; buttons: ${container.findAll((e) => e.tagName === "BUTTON").map((e) => visibleText(e).trim()).join(" | ")}`);
  return b;
}
function reactProps(e: FakeElement): Record<string, (ev: unknown) => void> {
  const k = Object.keys(e).find((x) => x.startsWith("__reactProps$"));
  assert.ok(k, "React props on the node");
  return (e as unknown as Record<string, Record<string, (ev: unknown) => void>>)[k];
}
function click(text: string) {
  const b = button(text);
  assert.ok(!isDisabled(b), `button "${text}" is enabled`);
  flushSync(() => reactProps(b).onClick({}));
}
const fileRows = () => container.findAll((e) => e.tagName === "TR" && e.hasAttribute("data-file"))
  .map((tr) => tr.childNodes.filter(isEl).slice(0, 2).map((td) => visibleText(td).trim()));
const counterRows = () => (byTestId("bb-fc-counters")?.childNodes ?? []).filter(isEl)
  .map((d) => [d.getAttribute("data-key"), visibleText(d.childNodes.filter(isEl)[1]).trim()]);

// ---- rig: real client + real CommandGate + SdSectorReader over the FW model -----
interface Rig {
  fw: MockSdCliFirmware; card: SparseFat32Card; factory: SdSimTransportFactory; client: BobFlightCliClient;
  ctx: Record<string, unknown>; root: Root; rerender(): void; setVisible(v: boolean): void;
  hostReads: { current: number; max: number }; wireReads: { current: number; max: number };
  storage: StorageActivity; saveSettings(): Promise<void>; gate: CommandGate;
  /** Holds the real CommandGate (as a slow page/other-tab command would) for `ms`. */
  holdGate(ms: number): Promise<unknown>;
  mark(): number; sdSince(mark: number): string[]; done(): Promise<void>;
}
const FILES = [
  { name: "BFL00001.BBL", size: 40116, clusters: [3, 4, 5] },
  { name: "BFL00002.BBL", size: 700, clusters: [6] },
  { name: "BFL00003.BBL", size: 20000, clusters: [10, 7] },
];
const MOCK_IDLE = MOCK_BLACKBOX_IDLE_STATUS;
const RECORDING_STATUS = "blackbox_api: 2\r\nblackbox_state: recording\r\nblackbox_reason: recording\r\nblackbox_file: BFL00004.BBL\r\nblackbox_bytes: 1024\r\nblackbox_frames: 10\r\nblackbox_rate_hz: 500\r\nblackbox_dropped: 0\r\nblackbox_missed: 0\r\nblackbox_invalid: 0\r\nblackbox_queue: 0\r\nblackbox_active: 1\r\nblackbox_rate_requested_hz: 500\r\nblackbox_rate_reason: default\r\nblackbox_drop_pct: 0.0\r\nblackbox_end: 1\r\n";

/** `gateLimit`: the real gate's queue bound. 0 reproduces the gate's overflow busy refusal for the busy-path tests (P1). */
async function rig(fwOpts: MockSdFirmwareOptions = {}, readTimeoutMs = 4000, gateLimit = GATE_QUEUE_LIMIT): Promise<Rig> {
  savedFiles().length = 0;
  const card = fwOpts.card ?? new SparseFat32Card({ files: FILES });
  const fw = new MockSdCliFirmware({ ...fwOpts, card });
  const factory = new SdSimTransportFactory(fw);
  const client = new BobFlightCliClient(factory);
  await client.connect({ path: "sim://bobflight-sd", transport: "serial" });
  await sleep(5);
  let generation = 0;
  const gate = new CommandGate(() => generation, gateLimit);
  const hostReads = { current: 0, max: 0 };
  const wireReads = { current: 0, max: 0 };
  const reader = new SdSectorReader(gate, async (cmd, opts) => {
    wireReads.max = Math.max(wireReads.max, ++wireReads.current);
    try { return await client.sendCommand(cmd, opts); } finally { wireReads.current--; }
  }, readTimeoutMs);
  // Same storage-activity wiring as createHost: storage/save/defaults lines and saveSettings are tracked host-wide.
  const storage = new StorageActivity(120);
  let pendingSave: Promise<void> = Promise.resolve();
  const host = {
    getConnectionStatus: () => client.getConnectionStatus(),
    onStatus: client.onStatus.bind(client),
    sendCommand: (cmd: CliCommand) => {
      const run = () => gate.run(() => client.sendCommand(cmd));
      return isStorageCommand(cmd) ? storage.track(run) : run();
    },
    storageActionPending: () => storage.pending,
    onStorageActivity: (cb: () => void) => storage.subscribe(cb),
    /** A save the test controls: pending until the test resolves `pendingSave`'s gate. */
    saveSettings: () => storage.track(() => pendingSave),
    readSdSector: async (sector: number) => {
      hostReads.max = Math.max(hostReads.max, ++hostReads.current);
      try { return await reader.read(sector); } finally { hostReads.current--; }
    },
  };
  (globalThis as Record<string, unknown>).__setPendingSave = (p: Promise<void>) => { pendingSave = p; };
  let visible = true;
  let root: Root | null = null;
  const rerender = () => { if (root) flushSync(() => root!.render(<BlackboxPage visible={visible} />)); };
  const ctx: Record<string, unknown> = {
    host, connectionStatus: client.getConnectionStatus(), version: "BobFlight 0.1.0-sdsim", status: null, postFlashGate: false,
    refreshStatus: async () => { const raw = await host.sendCommand("status"); ctx.status = parseStatus(raw); setTimeout(rerender, 0); },
    pollAfterConnect: async () => {}, setLastError: () => {},
  };
  client.onStatus((s) => { generation++; ctx.connectionStatus = s; if (root) setTimeout(rerender, 0); });
  (globalThis as Record<string, unknown>).__setupTestHost = ctx;
  root = createRoot(container as never);
  rerender();
  // The page's own polls tell it the recorder state and arm state before the user acts.
  assert.ok(await waitFor(() => fw.log.includes("blackbox status") && fw.log.includes("status") && !!ctx.status, 4000), `initial polls: ${fw.log.join(", ")}`);
  await sleep(20);
  return {
    fw, card, factory, client, ctx, root, rerender, hostReads, wireReads, storage, gate,
    holdGate: (ms: number) => gate.run(() => sleep(ms)).catch((e) => e),
    saveSettings: () => host.saveSettings(),
    setVisible(v: boolean) { visible = v; rerender(); },
    mark: () => fw.log.length,
    sdSince: (m: number) => fw.log.slice(m).filter((l) => l.startsWith("sd ")),
    async done() { root!.unmount(); root = null; await client.disconnect(); await sleep(5); },
  };
}

const IDLE = "No SD download in progress.";
async function listCard(r: Rig) {
  click("Probe card and list logs");
  assert.ok(await waitFor(() => shown("bb-download-phase") === IDLE && fileRows().length > 0), `files listed; message: ${shown("bb-download-message")}`);
}
async function expectMessage(re: RegExp, ms = 8000) {
  const ok = await waitFor(() => shown("bb-download-phase") === IDLE && re.test(shown("bb-download-message") ?? ""), ms);
  assert.ok(ok, `message ${re} visible; got phase "${shown("bb-download-phase")}" message "${shown("bb-download-message")}"`);
}
const dataLba = (r: Rig, name: string, sectorIndex: number) => r.card.fileSectorLba(name, sectorIndex * 512);
async function savedBytes(i = 0) { return new Uint8Array(await savedFiles()[i].blob.arrayBuffer()); }
const readsOf = (r: Rig, lba: number, since = 0) => r.fw.log.slice(since).filter((l) => l === `sd read ${lba}`).length;

let passed = 0;
async function test(name: string, fn: () => Promise<void>) { await fn(); passed++; console.log(`PASS ${name}`); }

// Destination API v1 over the same in-memory CLI client and command gate as SD.
// Independent zlib CRC32 vectors for ABC, DEF and LL02 + LE32(1) + LE32(6) + ABCDEF.
function locker(r: Rig) {
  const state = { selected: "sd", active: "none", mode: "unprepared", fault: "", hold: false,
    token: 17, release: () => {}, pending: true };
  const fallback = r.fw.handle.bind(r.fw);
  const end = "\r\nblackbox_end: 1\r\n";
  const refused = "blackbox refused: invalid, unavailable, unsafe or busy log request" + end;
  function report() {
    const bound = !["unbound", "unavailable"].includes(state.mode);
    const prepared = bound && !["unprepared", "scanning"].includes(state.mode);
    return ["blackbox_dest_api: 1", "blackbox_selected: " + state.selected,
      "blackbox_destination_active: " + state.active, "blackbox_sd_declared: yes",
      "blackbox_nor_bound: " + (bound ? "yes" : "no"),
      "blackbox_nor_write_grant: " + (bound && state.mode !== "read-only" ? "yes" : "no"),
      "blackbox_nor_state: " + state.mode, "blackbox_nor_records: " + (prepared ? 1 : "unknown"),
      "blackbox_nor_region_bytes: " + (bound ? 8192 : 0)].join("\r\n") + end;
  }
  function data(kind: string, offset: number, tail = "") {
    return "blackbox_data_api: 1\r\nblackbox_data_state: " + kind + "\r\nblackbox_token: " + state.token +
      "\r\nblackbox_record: 1\r\nblackbox_offset: " + offset + tail + end;
  }
  r.fw.handle = (line, emit) => {
    if (!/^blackbox (destination|nor |start)/.test(line)) return fallback(line, emit);
    r.fw.log.push(line);
    const fault = state.fault;
    if (line === "blackbox start") {
      state.active = state.selected; state.mode = "file";
      return emit(RECORDING_STATUS.replace("BFL00004.BBL", ""));
    }
    if (line === "blackbox destination") return emit(fault === "old" ? "unknown — try help\r\n" :
      fault === "bad" ? report().replace("api: 1", "api: 9") : report());
    if (line.startsWith("blackbox destination ")) {
      if (fault === "refuse") return emit(refused);
      state.selected = line.split(" ")[2]; return emit(report());
    }
    if (line === "blackbox nor prepare") {
      state.mode = "scanning"; emit(report()); state.mode = "ready"; return;
    }
    if (line === "blackbox nor cancel") return emit("blackbox_data_state: discarded" + end);
    if (line === "blackbox nor open 1") return emit(data("pending", 0));
    if (line === "blackbox nor next " + state.token + " 0") {
      if (state.pending) { state.pending = false; return emit(data("pending", 0)); }
      return emit(data("provisional", 0, "\r\nblackbox_length: 3\r\nblackbox_data_crc32: A3830348\r\nblackbox_data_hex: 414243"));
    }
    if (line === "blackbox nor next " + state.token + " 3") {
      if (fault === "interrupted") return emit(refused);
      return emit(data("provisional", 3, "\r\nblackbox_length: 3\r\nblackbox_data_crc32: 9A63A3EB\r\nblackbox_data_hex: 444546")
        .replace("444546", fault === "chunk" ? "444547" : "444546"));
    }
    if (line === "blackbox nor next " + state.token + " 6") {
      if (fault === "revoked") state.mode = "unavailable";
      const reply = data("verified", 6, "\r\nblackbox_record_crc32: 06AD50DA")
        .replace("06AD50DA", fault === "crc" ? "06AD50DB" : "06AD50DA")
        .replace("token: 17", fault === "token" ? "token: 18" : "token: 17")
        .replace("record: 1", fault === "record" ? "record: 2" : "record: 1")
        .replace("offset: 6", fault === "length" ? "offset: 5" : "offset: 6");
      if (state.hold) { state.release = () => emit(reply); return; }
      return emit(reply);
    }
    emit(refused);
  };
  return state;
}
const medium = () => byTestId("bb-medium")!;
const storageText = () => shown("bb-medium-status") || "";
function selectMedium(value: string) {
  assert.ok(!isDisabled(medium()));
  flushSync(() => reactProps(medium()).onChange({ currentTarget: { value } }));
}
async function checkDestination(expected: RegExp) {
  click("Check destinations");
  assert.ok(await waitFor(() => expected.test(storageText())), storageText() + shown("bb-storage-result"));
}
function acknowledge() {
  const input = container.findAll(e => e.tagName === "INPUT" && e.getAttribute("type") === "checkbox")[0];
  assert.ok(input && !isDisabled(input));
  flushSync(() => reactProps(input).onChange({ target: { checked: true } }));
}

async function main() {
  await test("SD stays selected while flash inventory and recording availability are distinguished", async () => {
    const r = await rig(), s = locker(r);
    for (const [mode, message] of [
      ["held", /occupied or unrecognized data/i],
      ["full", /insufficient space/i],
      ["read-only", /Flash recording unavailable/],
      ["unprepared", /scan required/i],
      ["ready", /Select Onboard flash/],
    ] as const) {
      s.mode = mode;
      await checkDestination(new RegExp("Onboard flash " + mode));
      assert.match(storageText(), message);
      assert.equal(s.selected, "sd");
    }
    assert.deepEqual(r.fw.log.filter(x => x.startsWith("blackbox ") && x !== "blackbox status"),
      Array(5).fill("blackbox destination"));
    s.mode = "held";
    await checkDestination(/Onboard flash held/);
    selectMedium("nor");
    assert.ok(await waitFor(() => /Sealed records 1/.test(storageText())));
    assert.ok(isDisabled(container.findAll(e => e.tagName === "INPUT" && e.getAttribute("type") === "checkbox")[0]));
    assert.ok(isDisabled(button("Start onboard recording")));
    assert.ok(!isDisabled(button("Download flash record")));
    assert.ok(!r.fw.log.includes("blackbox start"));
    await r.done();
  });
  await test("SD unsupported remains explicit. Active recorder keeps Stop and disconnect clears the menu", async () => {
    const r = await rig({ blackboxStatus: "blackbox unavailable: unsupported SD backend\r\nblackbox_end: 1\r\n" });
    assert.match(shown("bb-availability") || "", /SD recording is unsupported/);
    assert.ok(isDisabled(button("Start onboard recording")));
    assert.ok(r.fw.log.every(x => x === "blackbox status" || x === "status"));
    const s = locker(r);
    s.selected = s.active = "nor"; s.mode = "unavailable";
    r.fw.blackboxStatus = RECORDING_STATUS.replace("BFL00004.BBL", "");
    assert.ok(await waitFor(() => !isDisabled(button("Stop recording"))));
    await checkDestination(/Outstanding flash session/);
    assert.ok(!isDisabled(button("Stop recording")));
    assert.ok(isDisabled(medium()));
    await r.client.disconnect();
    assert.ok(await waitFor(() => /Destination unknown/.test(storageText())));
    assert.ok(isDisabled(medium()));
    assert.ok(isDisabled(button("Start onboard recording")));
    await r.done();
  });
  await test("API 2 without destination API keeps SD recording available and flash disabled", async () => {
    const r = await rig();
    await checkDestination(/SD card only/);
    assert.ok(isDisabled(medium()));
    acknowledge();
    assert.ok(!isDisabled(button("Start onboard recording")));
    assert.ok(!r.fw.log.some(x => x.startsWith("blackbox nor ")));
    await r.done();
  });
  await test("unbound flash disabled, refused selection and invalid API never imply a switch", async () => {
    const r = await rig(), s = locker(r);
    s.mode = "unbound";
    await checkDestination(/unbound/);
    assert.ok(isDisabled(medium().findAll(e => e.tagName === "OPTION" && visibleText(e) === "Onboard flash")[0]));
    s.mode = "unprepared"; s.fault = "refuse";
    await checkDestination(/unprepared/);
    selectMedium("nor");
    assert.ok(await waitFor(() => /refused/.test(shown("bb-storage-result") || "")));
    assert.ok(isDisabled(button("Start onboard recording")));
    for (const fault of ["bad", "old"]) {
      s.fault = fault;
      click("Check destinations");
      assert.ok(await waitFor(() => /Unsupported|Invalid/.test(shown("bb-storage-result") || "")));
      assert.ok(isDisabled(medium()));
    }
    await r.done();
  });
  await test("selects both media in RAM, scans explicitly and confirms the destination before start", async () => {
    const r = await rig(), s = locker(r);
    await checkDestination(/unprepared/);
    selectMedium("nor");
    assert.ok(await waitFor(() => /Sealed records unknown/.test(storageText())));
    assert.ok(isDisabled(button("Start onboard recording")));
    click("Scan flash records");
    assert.ok(await waitFor(() => /Sealed records 1/.test(storageText())), shown("bb-storage-result") || "");
    selectMedium("sd");
    assert.ok(await waitFor(() => s.selected === "sd" && !isDisabled(medium())));
    selectMedium("nor");
    assert.ok(await waitFor(() => /Sealed records 1/.test(storageText())));
    acknowledge();
    s.selected = "sd";
    click("Start onboard recording");
    assert.ok(await waitFor(() => /changed/.test(shown("bb-storage-result") || "")));
    assert.ok(!r.fw.log.includes("blackbox start"));
    s.selected = "nor";
    await checkDestination(/Sealed records 1/);
    acknowledge();
    click("Start onboard recording");
    assert.ok(await waitFor(() => !isDisabled(button("Stop recording"))));
    assert.equal(r.fw.log.filter(x => x === "blackbox start").length, 1);
    assert.deepEqual(r.fw.log.filter(x => x.startsWith("blackbox destination ")),
      ["blackbox destination nor", "blackbox destination sd", "blackbox destination nor"]);
    assert.deepEqual(r.sdSince(0), []);
    await r.done();
  });
  await test("outstanding session after grant loss never implies permission or writes", async () => {
    const r = await rig(), s = locker(r);
    s.selected = s.active = "nor"; s.mode = "unavailable";
    await checkDestination(/Outstanding flash session/);
    assert.match(storageText(), /unavailable.*Writes unconfirmed/);
    for (const label of ["Probe card and list logs", "Start recording", "Start onboard recording"])
      assert.ok(isDisabled(button(label)));
    assert.ok(isDisabled(medium()));
    s.fault = "bad";
    click("Check destinations");
    assert.ok(await waitFor(() => /Unsupported/.test(shown("bb-storage-result") || "")));
    assert.ok(isDisabled(button("Probe card and list logs")));
    s.fault = ""; s.active = "none";
    await checkDestination(/unavailable.*Sealed/);
    assert.ok(!isDisabled(button("Probe card and list logs")));
    await r.done();
  });
  await test("read-only flash saves verified bytes once, rejects same-session replay", async () => {
    const r = await rig(), s = locker(r);
    s.selected = "nor"; s.mode = "read-only";
    await checkDestination(/read-only/);
    assert.ok(isDisabled(button("Start onboard recording")));
    click("Download flash record");
    assert.ok(await waitFor(() => savedFiles().length === 1), shown("bb-storage-result") || "");
    assert.equal(savedFiles()[0].name, "NOR-1.BBL");
    assert.deepEqual(Buffer.from(await savedBytes()), Buffer.from("ABCDEF"));
    click("Download flash record");
    assert.ok(await waitFor(() => /Stale/.test(shown("bb-storage-result") || "")));
    assert.equal(savedFiles().length, 1);
    await r.done();
  });
  for (const fault of ["interrupted", "chunk", "crc", "token", "record", "length", "revoked", "cancel", "disconnect", "leave"]) {
    await test("flash discards provisional bytes on " + fault, async () => {
      const r = await rig(), s = locker(r);
      s.selected = "nor"; s.mode = "held"; s.fault = fault;
      s.hold = ["cancel", "disconnect", "leave"].includes(fault);
      await checkDestination(/held/);
      assert.ok(isDisabled(button("Start onboard recording")));
      click("Download flash record");
      if (s.hold) {
        assert.ok(await waitFor(() => r.fw.log.includes("blackbox nor next 17 6")));
        assert.equal(savedFiles().length, 0);
        if (fault === "cancel") click("Cancel flash operation");
        if (fault === "disconnect") await r.client.disconnect();
        if (fault === "leave") r.setVisible(false);
        s.release();
      }
      if (!["disconnect", "leave"].includes(fault)) {
        assert.ok(await waitFor(() => !!shown("bb-storage-result")));
        assert.equal(r.fw.log.filter(x => x === "blackbox nor cancel").length, fault === "revoked" ? 0 : 1);
      } else {
        await sleep(70);
        assert.ok(!r.fw.log.includes("blackbox nor cancel"));
      }
      assert.equal(savedFiles().length, 0);
      await r.done();
    });
  }
  await test("lists 3 BFL*.BBL files with sizes from a sparse FAT32 card and downloads multi-cluster + fragmented files (fresh probe first, sd cancel last, one sd read in flight, byte/sector progress, no transfer rate)", async () => {
    const r = await rig({ readDelayMs: 2 });
    let m = r.mark();
    await listCard(r);
    assert.deepEqual(fileRows(), [["BFL00001.BBL", "40,116"], ["BFL00002.BBL", "700"], ["BFL00003.BBL", "20,000"]]);
    let sd = r.sdSince(m);
    assert.equal(sd[0], "sd probe", `list starts with a fresh probe: ${sd.slice(0, 3)}`);
    assert.equal(sd[1], "sd status", "then polls sd status");
    assert.equal(sd.at(-1), "sd cancel", "and finishes with sd cancel");
    assert.match(shown("bb-download-message") ?? "", /Found 3 log files in the card root\. Sent sd cancel\./);

    m = r.mark();
    click("Download BFL00001.BBL");
    assert.ok(await waitFor(() => /^\d[\d,]* of 40,116 bytes · \d+ of 79 sectors$/.test(shown("bb-download-progress") ?? "")), `progress visible: ${shown("bb-download-progress")}`);
    assert.ok(!/\/s\b|KiB|rate/i.test(shown("bb-download-progress") ?? ""), "no transfer rate shown");
    assert.ok(isDisabled(button("Probe card and list logs")) && !isDisabled(button("Cancel download")), "List locked and Cancel available while downloading");
    await expectMessage(/^Assembled BFL00001\.BBL: 40,116 bytes, 79 sectors CRC-verified\. Browser download requested\. Saving to disk is unconfirmed\. Sent sd cancel\.$/);
    sd = r.sdSince(m);
    assert.equal(sd[0], "sd probe", "download re-probes even though the list just probed");
    assert.equal(sd.at(-1), "sd cancel");
    assert.ok(sd.indexOf("sd cancel") === sd.length - 1, "sd cancel only at the end");
    assert.equal(shown("bb-download-progress"), "40,116 of 40,116 bytes · 79 of 79 sectors", "byte/sector counts only, no derived rate");
    assert.equal(savedFiles().length, 1);
    assert.equal(savedFiles()[0].name, "BFL00001.BBL");
    assert.deepEqual(Buffer.from(await savedBytes(0)), Buffer.from(r.card.payload("BFL00001.BBL")));
    // Every data sector of the 3-cluster chain was read exactly once, in order.
    const expected = Array.from({ length: 79 }, (_, i) => `sd read ${dataLba(r, "BFL00001.BBL", i)}`);
    const reads = r.fw.log.slice(m).filter((l) => l.startsWith("sd read "));
    assert.deepEqual(reads.slice(-79), expected);

    m = r.mark();
    click("Download BFL00003.BBL");
    await expectMessage(/^Assembled BFL00003\.BBL: 20,000 bytes, 40 sectors CRC-verified\. Browser download requested\. Saving to disk is unconfirmed\. Sent sd cancel\.$/);
    assert.deepEqual(Buffer.from(await savedBytes(1)), Buffer.from(r.card.payload("BFL00003.BBL")), "fragmented chain 10 -> 7");
    assert.equal(r.sdSince(m)[0], "sd probe");
    assert.equal(r.hostReads.max, 1, "the page never requests a second sd read while one is outstanding");
    assert.equal(r.wireReads.max, 1, "exactly one sd read on the wire at a time");
    assert.equal(r.fw.readsWhileActive, 0, "FW never saw a read while another was active");
    assert.equal(r.fw.maxReadsInFlight, 1, "FW counted at most one sd read in flight (receipt to sd_data_end)");
    assert.ok(!r.fw.log.some((l) => l === "sd read" || / 0\d/.test(l)), "canonical sector numbers only");
    await r.done();
  });

  await test("CRC mismatch once on a sector: re-read once, file saved intact", async () => {
    const r = await rig();
    await listCard(r);
    const lba = dataLba(r, "BFL00001.BBL", 40);
    r.fw.addFault(lba, { type: "crc" });
    const m = r.mark();
    click("Download BFL00001.BBL");
    await expectMessage(/^Assembled BFL00001\.BBL: 40,116 bytes/);
    assert.equal(readsOf(r, lba, m), 2, "the corrupted sector was retried once");
    assert.deepEqual(Buffer.from(await savedBytes()), Buffer.from(r.card.payload("BFL00001.BBL")));
    await r.done();
  });

  await test("CRC mismatch twice: abort naming the sector, nothing saved, sd cancel sent", async () => {
    const r = await rig();
    await listCard(r);
    const lba = dataLba(r, "BFL00001.BBL", 40);
    r.fw.addFault(lba, { type: "crc" }, { type: "crc" });
    const m = r.mark();
    click("Download BFL00001.BBL");
    await expectMessage(new RegExp(`^CRC mismatch on sector ${lba} \\(FC sent [0-9A-F]{8}, data computes to [0-9A-F]{8}\\) after one retry\\. Download aborted\\. Nothing was saved\\. Sent sd cancel\\.$`));
    assert.ok(pageText().includes(`CRC mismatch on sector ${lba}`));
    assert.equal(byTestId("bb-download-result")?.getAttribute("role"), "alert");
    assert.equal(savedFiles().length, 0, "no file saved");
    assert.equal(readsOf(r, lba, m), 2, "retried at most once");
    const sd = r.sdSince(m);
    assert.equal(sd.at(-1), "sd cancel");
    assert.equal(sd.at(-2), `sd read ${lba}`, "no read after the failed sector");
    assert.equal(shown("bb-download-progress"), null, "partial progress/data discarded");
    await r.done();
  });

  await test("every sd_data_error line (immediate, mid-read async, host sim, unknown future) is shown verbatim and visible; download stops; nothing saved; sd cancel sent", async () => {
    const r = await rig();
    await listCard(r);
    const lba = dataLba(r, "BFL00001.BBL", 1);
    const texts = [...SD_DATA_ERROR_TEXTS, "flux capacitor desync (code 7)"];
    for (const t of texts) {
      const line = `sd_data_error: ${t}`;
      r.fw.addFault(lba, { type: /^(guard check failed|driver error)$/.test(t) ? "async" : "immediate", line });
      const m = r.mark();
      click("Download BFL00001.BBL");
      await expectMessage(new RegExp(`^The flight controller stopped the read of sector ${lba}\\. Nothing was saved\\. Sent sd cancel\\.$`));
      assert.equal(shown("bb-download-fw-line"), line, `verbatim and visible: ${line}`);
      assert.ok(pageText().includes(`Controller reply: ${line}`), `rendered as visible text: ${line}`);
      assert.equal(byTestId("bb-download-result")?.getAttribute("role"), "alert");
      assert.equal(savedFiles().length, 0, `nothing saved after ${t}`);
      const sd = r.sdSince(m);
      assert.equal(sd[0], "sd probe");
      assert.deepEqual(sd.slice(-2), [`sd read ${lba}`, "sd cancel"], `stopped at the failing sector: ${t}`);
    }
    await r.done();
  });

  await test("FW guard: arming mid-read gives `guard check failed` verbatim; nothing saved", async () => {
    const r = await rig();
    await listCard(r);
    const target = dataLba(r, "BFL00001.BBL", 10);
    r.fw.onReadBegin = (s) => { if (s === target) r.fw.setArmed(true); };
    click("Download BFL00001.BBL");
    await expectMessage(/stopped the read of sector/);
    assert.equal(shown("bb-download-fw-line"), "sd_data_error: guard check failed");
    assert.equal(savedFiles().length, 0);
    await r.done();
  });

  await test("stale probe: a `done` probe from before a recording is never trusted; list and download always re-probe", async () => {
    const r = await rig({ initialPhase: "done", stale: true });
    let m = r.mark();
    await listCard(r);
    assert.equal(r.sdSince(m)[0], "sd probe");
    r.fw.recordingCycle(); // a recording between list and download: the old probe still says done
    m = r.mark();
    click("Download BFL00002.BBL");
    await expectMessage(/^Assembled BFL00002\.BBL: 700 bytes, 2 sectors CRC-verified\./);
    assert.equal(r.sdSince(m)[0], "sd probe");
    assert.ok(!pageText().includes("driver error"));
    assert.deepEqual(Buffer.from(await savedBytes()), Buffer.from(r.card.payload("BFL00002.BBL")));
    await r.done();
  });

  await test("probe refusals matched on the `sd refused:` / `sd unavailable:` prefix, full line verbatim (default and varied tails): recording owns the card, armed, host simulation; no sd read is sent", async () => {
    const cases: Array<[MockSdFirmwareOptions, (fw: MockSdCliFirmware) => string]> = [
      [{ recorderOwnsCard: true }, (fw) => fw.recorderRefusalLine],
      [{ armed: true }, (fw) => fw.guardRefusalLine],
      [{ hostSimulation: true }, (fw) => fw.hostSimRefusalLine],
      // Future FW wording: only the prefix is contract; the tail must still be shown as sent.
      [{ recorderOwnsCard: true, recorderRefusalLine: "sd unavailable: recorder is closing BFL00009.BBL (FW 2.x wording)" }, (fw) => fw.recorderRefusalLine],
      [{ armed: true, guardRefusalLine: "sd refused: motor test 3 running; try again later" }, (fw) => fw.guardRefusalLine],
    ];
    for (const [opts, emitted] of cases) {
      const r = await rig(opts); // FC still reports idle + disarmed: only the FW lock refuses (race)
      const line = emitted(r.fw);
      click("Probe card and list logs");
      await expectMessage(/^The flight controller refused sd probe\. Nothing was saved\./);
      assert.equal(shown("bb-download-fw-line"), line, "refusal shown verbatim");
      assert.ok(pageText().includes(`Controller reply: ${line}`));
      assert.ok(!r.fw.log.some((l) => l.startsWith("sd read")), "no sd read after a refused probe");
      assert.equal(r.sdSince(0).at(-1), "sd cancel", "stopped with sd cancel");
      assert.equal(fileRows().length, 0);
      await r.done();
    }
  });

  await test("UI locks: Download/List disabled while recording, armed, post-flash, SD check busy or disconnected (reason shown)", async () => {
    let r = await rig({ blackboxStatus: RECORDING_STATUS });
    assert.ok(await waitFor(() => /Onboard recording owns the SD card/.test(shown("bb-download-blocked") ?? "")), `recording lock: ${shown("bb-download-blocked")}`);
    assert.ok(isDisabled(button("Probe card and list logs")));
    await r.done();

    r = await rig();
    await listCard(r);
    r.fw.statusLines = ["arm: armed", "loop_overruns: 3"];
    assert.ok(await waitFor(() => /Disarm before downloading/.test(shown("bb-download-blocked") ?? ""), 5000), `armed lock: ${shown("bb-download-blocked")}`);
    assert.ok(isDisabled(button("Probe card and list logs")) && isDisabled(button("Download BFL00001.BBL")));
    r.fw.statusLines = ["arm: disarmed", "loop_overruns: 3"];
    assert.ok(await waitFor(() => shown("bb-download-blocked") === null, 5000));
    r.ctx.postFlashGate = true; r.rerender();
    assert.match(shown("bb-download-blocked") ?? "", /post-flash/);
    assert.ok(isDisabled(button("Download BFL00001.BBL")));
    r.ctx.postFlashGate = false; r.rerender();
    click("Check SD card"); // SD diagnostic probe owns the link until its status poll says done
    assert.ok(await waitFor(() => /Finish the SD card check/.test(shown("bb-download-blocked") ?? ""), 2000), `storage lock: ${shown("bb-download-blocked")}`);
    assert.ok(isDisabled(button("Probe card and list logs")));
    await r.client.disconnect();
    assert.ok(await waitFor(() => /Connect to the controller/.test(shown("bb-download-blocked") ?? "")));
    assert.ok(isDisabled(button("Probe card and list logs")));
    await r.done();
  });

  await test("timeout on the final sector (all other sectors verified): plain 'timed out, USB link reset, reconnect' text, visible as an alert; no file is ever written", async () => {
    const r = await rig({}, 300);
    await listCard(r);
    const lba = dataLba(r, "BFL00001.BBL", 78); // last of 79: everything else is already in the buffer
    r.fw.addFault(lba, { type: "silent" });
    const m = r.mark();
    click("Download BFL00001.BBL");
    const text = `The download timed out (no reply to sd read ${lba} within 0.3 s) and the USB link was reset. Reconnect, then download again. Nothing was saved. sd cancel was not sent (not connected).`;
    assert.ok(await waitFor(() => shown("bb-download-message") === text, 8000), `visible timeout text; got "${shown("bb-download-message")}"`);
    assert.ok(pageText().includes("timed out") && pageText().includes("the USB link was reset. Reconnect"), "rendered as visible page text");
    assert.equal(byTestId("bb-download-result")?.getAttribute("role"), "alert");
    assert.equal(savedFiles().length, 0, "a timeout never writes a file");
    const expected = Array.from({ length: 79 }, (_, i) => `sd read ${dataLba(r, "BFL00001.BBL", i)}`);
    assert.deepEqual(r.fw.log.slice(m).filter((l) => l.startsWith("sd read")).slice(-79), expected, "all 79 data sectors were requested (78 verified)");
    assert.equal(r.fw.log.slice(m).filter((l) => l.startsWith("sd read")).at(-1), `sd read ${lba}`, "no read after the timed-out sector");
    // Existing client policy: a framed reply that never terminates drops the link (late bytes are never misattributed).
    assert.equal(r.client.getConnectionStatus(), "disconnected");
    await sleep(100);
    assert.equal(savedFiles().length, 0, "still nothing written after the link reset");
    await r.done();
  });

  await test("timeout while listing: same plain reset text (list again), nothing saved, no file rows", async () => {
    const r = await rig({}, 300);
    const boot = 0; // the first sd read of a list (MBR / boot sector)
    r.fw.addFault(boot, { type: "silent" });
    click("Probe card and list logs");
    await expectMessage(new RegExp(`^Listing the card timed out \\(no reply to sd read ${boot} within 0\\.3 s\\) and the USB link was reset\\. Reconnect, then list the card again\\. Nothing was saved\\.`));
    assert.equal(byTestId("bb-download-result")?.getAttribute("role"), "alert");
    assert.equal(fileRows().length, 0);
    assert.equal(savedFiles().length, 0);
    await r.done();
  });

  await test("Cancel sends sd cancel after the in-flight reply, discards partial data, no further reads", async () => {
    const r = await rig({ readDelayMs: 3 });
    await listCard(r);
    const target = dataLba(r, "BFL00001.BBL", 10);
    r.fw.onReadBegin = (s) => { if (s === target) setTimeout(() => click("Cancel download"), 0); };
    const m = r.mark();
    click("Download BFL00001.BBL");
    await expectMessage(/^Download cancelled\. Partial data was discarded\. Sent sd cancel\.$/);
    assert.equal(savedFiles().length, 0);
    const sd = r.sdSince(m);
    assert.deepEqual(sd.slice(-2), [`sd read ${target}`, "sd cancel"]);
    assert.equal(shown("bb-download-progress"), null);
    // Cancel while the probe is still running.
    r.fw.probeMs = Infinity;
    const m2 = r.mark();
    click("Probe card and list logs");
    assert.ok(await waitFor(() => r.sdSince(m2).includes("sd status")));
    click("Cancel download");
    await expectMessage(/^Listing cancelled\. Partial data was discarded\. Sent sd cancel\.$/);
    assert.equal(r.sdSince(m2).at(-1), "sd cancel");
    assert.equal(r.fw.phase, "cancelled");
    await r.done();
  });

  await test("disconnect mid-read: abort, nothing saved, nothing sent after the unplug", async () => {
    const r = await rig();
    await listCard(r);
    const target = dataLba(r, "BFL00001.BBL", 10);
    let at = -1;
    r.fw.onReadBegin = (s) => { if (s === target) { at = r.fw.log.length; r.factory.port!.unplug(); } };
    click("Download BFL00001.BBL");
    await expectMessage(/^Download stopped: the USB connection closed\. Partial data was discarded\. sd cancel was not sent \(not connected\)\.$/);
    assert.equal(savedFiles().length, 0);
    assert.equal(r.fw.log.length, at, "no command after the unplug");
    assert.equal(r.client.getConnectionStatus(), "disconnected");
    await r.done();
  });

  await test("leaving the tab mid-download: sd cancel sent, nothing saved, reason shown on return", async () => {
    const r = await rig({ readDelayMs: 2 });
    await listCard(r);
    const target = dataLba(r, "BFL00001.BBL", 10);
    r.fw.onReadBegin = (s) => { if (s === target) setTimeout(() => r.setVisible(false), 0); };
    const m = r.mark();
    click("Download BFL00001.BBL");
    assert.ok(await waitFor(() => r.sdSince(m).at(-1) === "sd cancel"), `sd cancel after tab leave: ${r.sdSince(m).slice(-3)}`);
    await sleep(30);
    assert.equal(shown("bb-download-message"), null, "hidden tab shows nothing");
    r.setVisible(true);
    await expectMessage(/^Download stopped because you left the Blackbox tab\. Partial data was discarded\. Sent sd cancel\.$/);
    assert.equal(savedFiles().length, 0);
    await r.done();
  });

  await test("not ready: done without sd_sectors, or sd_io_error not 0, aborts before any sd read", async () => {
    for (const [opts, re] of [[{ omitSectors: true }, /sd_sectors missing/], [{ sdIoError: 5 }, /sd_io_error: 5/]] as const) {
      const r = await rig(opts);
      click("Probe card and list logs");
      await expectMessage(re);
      assert.ok(!r.fw.log.some((l) => l.startsWith("sd read")));
      assert.equal(r.sdSince(0).at(-1), "sd cancel");
      await r.done();
    }
  });

  await test("verbatim counters: loop_overruns from status; when the card cannot show the reply, all recorder fields verbatim, unknown tokens as-is, missing = unknown", async () => {
    let r = await rig();
    assert.ok(await waitFor(() => counterRows().length === 2));
    assert.deepEqual(counterRows(), [["arm", "disarmed"], ["loop_overruns", "12"]], "card fields are not duplicated; only the gap is filled");
    await r.done();
    // Missing loop_overruns (and arm) in status: "unknown", never 0.
    r = await rig({ statusLines: ["board: kakute_f7_hdv", "failsafe: ok"] });
    assert.ok(await waitFor(() => counterRows().length === 2));
    assert.deepEqual(counterRows(), [["arm", "unknown"], ["loop_overruns", "unknown"]]);
    assert.ok(pageText().includes("loop_overrunsunknown"), "visible");
    await r.done();
    const odd = "blackbox_api: 2\r\nblackbox_state: done\r\nblackbox_reason: stopped\r\nblackbox_file: BFL00001.BBL\r\nblackbox_bytes: 40116\r\nblackbox_frames: 0650\r\nblackbox_rate_hz: 2000\r\nblackbox_dropped: 3731\r\nblackbox_missed: 0\r\nblackbox_invalid: 0\r\nblackbox_active: 0\r\nblackbox_rate_requested_hz: 2000\r\nblackbox_rate_reason: Auto-Lowered-CPU\r\nblackbox_drop_pct: 85.2\r\nblackbox_end: 1\r\n";
    r = await rig({ blackboxStatus: odd, statusLines: ["arm: disarmed", "loop_overruns: n/a"] });
    assert.ok(await waitFor(() => counterRows().length === 11), `rows: ${JSON.stringify(counterRows())}`);
    assert.deepEqual(counterRows(), [
      ["blackbox_frames", "0650"], ["blackbox_dropped", "3731"], ["blackbox_missed", "0"], ["blackbox_invalid", "0"],
      ["blackbox_queue", "unknown"], ["blackbox_drop_pct", "85.2"], ["blackbox_rate_hz", "2000"],
      ["blackbox_rate_requested_hz", "2000"], ["blackbox_rate_reason", "Auto-Lowered-CPU"], ["arm", "disarmed"], ["loop_overruns", "n/a"],
    ]);
    assert.ok(pageText().includes("blackbox_rate_reasonAuto-Lowered-CPU"), "visible");
    await r.done();
  });

  await test("pre-read `blackbox status`: recording refuses with no sd read (list and download), verbatim state line, sd cancel sent", async () => {
    const r = await rig();
    // Listing: recording starts between the page's last poll and the click (the FW lock is not hit in this race).
    let m = r.mark();
    click("Probe card and list logs");
    r.fw.blackboxStatus = RECORDING_STATUS;
    await expectMessage(/^Onboard recording is active, so the recorder owns the SD card: stop recording and wait for done, then try again\. No sd read was sent\. Nothing was saved\. Sent sd cancel\.$/);
    assert.equal(shown("bb-download-fw-line"), "blackbox_state: recording");
    let log = r.fw.log.slice(m);
    assert.ok(log.indexOf("blackbox status") > log.indexOf("sd probe"), `blackbox status re-read after the fresh probe: ${log.join(", ")}`);
    assert.ok(!log.some((l) => l.startsWith("sd read")), "no sd read while recording");
    assert.equal(log.filter((l) => l.startsWith("sd ")).at(-1), "sd cancel");
    assert.equal(fileRows().length, 0);
    // Download: listed while idle, then recording starts before the click is handled.
    r.fw.blackboxStatus = MOCK_IDLE;
    assert.ok(await waitFor(() => shown("bb-download-blocked") === null, 5000));
    await listCard(r);
    m = r.mark();
    click("Download BFL00002.BBL");
    r.fw.blackboxStatus = RECORDING_STATUS;
    await expectMessage(/^Onboard recording is active/);
    log = r.fw.log.slice(m);
    assert.ok(log.includes("blackbox status") && !log.some((l) => l.startsWith("sd read")), `download refused before any sd read: ${log.join(", ")}`);
    assert.equal(savedFiles().length, 0);
    // An unreadable reply that still says a session is active also refuses (fail safe).
    r.fw.blackboxStatus = MOCK_IDLE;
    assert.ok(await waitFor(() => shown("bb-download-blocked") === null, 5000));
    m = r.mark();
    click("Download BFL00002.BBL");
    r.fw.blackboxStatus = "blackbox_state: draining\r\nblackbox_active: 1\r\nblackbox_end: 1\r\n"; // strict parser rejects it (fields missing)
    await expectMessage(/^Onboard recording is active/);
    assert.equal(shown("bb-download-fw-line"), "blackbox_state: draining");
    assert.ok(!r.fw.log.slice(m).some((l) => l.startsWith("sd read")));
    assert.equal(savedFiles().length, 0);
    await r.done();
  });

  await test("pre-read `blackbox status` unknown (older FW `unknown — try help`): list and download proceed and 'Recorder state unknown' is visible", async () => {
    const r = await rig({ blackboxStatus: "unknown — try help\r\n" });
    let m = r.mark();
    await listCard(r);
    assert.ok(r.fw.log.slice(m).includes("blackbox status"));
    assert.equal(shown("bb-download-recorder-note"), RECORDER_STATE_UNKNOWN);
    assert.ok(pageText().includes("Recorder state unknown"), "visible");
    m = r.mark();
    click("Download BFL00002.BBL");
    await expectMessage(/^Assembled BFL00002\.BBL: 700 bytes, 2 sectors CRC-verified\. Browser download requested\. Saving to disk is unconfirmed\. Sent sd cancel\.$/);
    const log = r.fw.log.slice(m);
    const bb = log.indexOf("blackbox status");
    assert.ok(bb > log.indexOf("sd probe") && bb < log.findIndex((l) => l.startsWith("sd read")), `order: probe, blackbox status, reads: ${log.join(", ")}`);
    assert.ok(pageText().includes("Recorder state unknown"), "still visible after the download");
    assert.deepEqual(Buffer.from(await savedBytes()), Buffer.from(r.card.payload("BFL00002.BBL")));
    // A readable idle reply clears the note.
    r.fw.blackboxStatus = MOCK_IDLE;
    await listCard(r);
    assert.equal(shown("bb-download-recorder-note"), null);
    await r.done();
  });

  await test("non-FAT32 card (sd_filesystem_hint: exFAT): refused before any sd read, hint shown verbatim, card-reader fallback named", async () => {
    const r = await rig({ filesystemHint: "exFAT" });
    click("Probe card and list logs");
    await expectMessage(/^This card is not FAT32 \(sd_filesystem_hint: exFAT\)\. Only FAT32 cards can be read over USB here; take the card out and copy the logs with an SD card reader\. Nothing was saved\. Sent sd cancel\.$/);
    assert.equal(shown("bb-download-fw-line"), "sd_filesystem_hint: exFAT");
    assert.ok(pageText().includes("SD card reader"));
    assert.ok(!r.fw.log.some((l) => l.startsWith("sd read")));
    assert.equal(fileRows().length, 0);
    await r.done();
  });

  await test("storage lock: a pending settings save (or storage refresh) disables List and Download with its reason; enabled again when it settles", async () => {
    const r = await rig();
    await listCard(r);
    let release!: () => void;
    (globalThis as Record<string, (p: Promise<void>) => void>).__setPendingSave(new Promise<void>((res) => { release = res; }));
    const save = r.saveSettings();
    assert.ok(await waitFor(() => /settings storage action \(save, defaults or storage refresh\) is in progress/.test(shown("bb-download-blocked") ?? ""), 2000), `save lock: ${shown("bb-download-blocked")}`);
    assert.ok(isDisabled(button("Probe card and list logs")) && isDisabled(button("Download BFL00001.BBL")) && isDisabled(button("Download BFL00002.BBL")));
    await sleep(300);
    assert.ok(isDisabled(button("Download BFL00001.BBL")), "stays disabled while the save is pending");
    const m = r.mark();
    release();
    await save;
    assert.ok(await waitFor(() => shown("bb-download-blocked") === null, 2000), "unlocked after the save settles");
    assert.ok(!isDisabled(button("Download BFL00001.BBL")));
    assert.ok(!r.fw.log.slice(m).some((l) => l.startsWith("sd ")), "nothing SD was sent by the lock");
    // A StoragePanel refresh (`storage` through the host) holds the same lock.
    void (r.ctx.host as { sendCommand(c: CliCommand): Promise<string> }).sendCommand("storage");
    assert.ok(await waitFor(() => /settings storage action/.test(shown("bb-download-blocked") ?? ""), 1000), "storage refresh locks Download");
    assert.ok(await waitFor(() => shown("bb-download-blocked") === null, 3000));
    assert.ok(isStorageCommand("storage") && isStorageCommand("save") && isStorageCommand("defaults") && !isStorageCommand("status"));
    await r.done();
  });

  // ---- real CommandGate contention (adapted from the Lead's gate harness) --------------------
  /** Controller over the real client + real CommandGate + SdSectorReader, no page. These contention tests
   * cover the busy path, so the gate's queue bound defaults to 0 (overflow busy refusal, P1). */
  async function lowRig(fwOpts: MockSdFirmwareOptions = {}, gateLimit = 0) {
    const fw = new MockSdCliFirmware({ card: new SparseFat32Card({ files: FILES }), ...fwOpts });
    const client = new BobFlightCliClient(new SdSimTransportFactory(fw));
    await client.connect({ path: "sim://bobflight-sd", transport: "serial" });
    await sleep(5);
    let generation = 0; client.onStatus(() => generation++);
    const gate = new CommandGate(() => generation, gateLimit);
    const reader = new SdSectorReader(gate, (cmd, o) => client.sendCommand(cmd, o));
    const link = {
      getConnectionStatus: () => client.getConnectionStatus(),
      sendCommand: (cmd: CliCommand) => gate.run(() => client.sendCommand(cmd)),
      readSdSector: (s: number) => reader.read(s),
    };
    const saved: string[] = [];
    const ctl = new SdDownloadController(link, { save: (n) => saved.push(n) });
    const hold = (ms: number) => gate.run(() => sleep(ms)).catch((e) => e);
    return { fw, client, gate, link, ctl, saved, hold };
  }

  await test("real gate held 3 s when List is pressed: plain 'another command' text + visible raw detail; no SD command went out, so no sd cancel is sent or claimed", async () => {
    const r = await rig({}, 4000, 0);
    const m = r.mark();
    void r.holdGate(3000);
    click("Probe card and list logs");
    assert.ok(await waitFor(() => shown("bb-download-phase") === IDLE && !!shown("bb-download-message"), 8000));
    assert.equal(shown("bb-download-message"), GATE_BUSY_TEXT, "plain wording, nothing claimed about sd cancel");
    assert.equal(shown("bb-download-detail") ?? "", `Detail: ${GATE_BUSY_MESSAGE}`, "raw line kept in a small visible detail");
    assert.ok(!pageText().includes("Sent sd cancel"));
    assert.deepEqual(r.sdSince(m), [], "no SD command reached the FC (nothing to cancel)");
    await r.done();
  });

  await test("real gate held 3 s at the pre-read `blackbox status` while the FC is recording: visible abort, the re-read never counts as 'state unknown', zero sd reads", async () => {
    const r = await rig({}, 4000, 0);
    const host = r.ctx.host as { sendCommand(c: CliCommand): Promise<string> };
    const send = host.sendCommand;
    let armHold = false;
    host.sendCommand = (cmd: CliCommand) => { if (armHold && cmd === "blackbox status") { armHold = false; void r.holdGate(3000); } return send(cmd); };
    const m = r.mark();
    click("Probe card and list logs");
    armHold = true;
    r.fw.blackboxStatus = RECORDING_STATUS; // recording starts in the race window (FW sd lock not hit)
    assert.ok(await waitFor(() => shown("bb-download-phase") === IDLE && !!shown("bb-download-message"), 10000));
    assert.equal(shown("bb-download-message"), `${GATE_BUSY_TEXT} Sent sd cancel.`, "the probe went out, so sd cancel is sent and claimed");
    assert.match(shown("bb-download-detail") ?? "", /request not queued/);
    assert.equal(byTestId("bb-download-result")?.getAttribute("role"), "alert");
    assert.equal(shown("bb-download-recorder-note"), null, "not treated as 'Recorder state unknown'");
    const log = r.fw.log.slice(m);
    assert.ok(!log.some((l) => l.startsWith("sd read")), `zero sd reads: ${log.join(", ")}`);
    assert.equal(log.filter((l) => l.startsWith("sd ")).at(-1), "sd cancel");
    assert.equal(fileRows().length, 0);
    host.sendCommand = send;
    await r.done();
    // Controller level, both FW states: gate held at the re-read always aborts with zero reads.
    for (const st of [RECORDING_STATUS, MOCK_IDLE]) {
      const lr = await lowRig({ blackboxStatus: st });
      const lsend = lr.link.sendCommand; let once = true;
      lr.link.sendCommand = (cmd: CliCommand) => { if (once && cmd === "blackbox status") { once = false; void lr.hold(3000); } return lsend(cmd); };
      assert.equal(await lr.ctl.list(), false);
      assert.equal(lr.ctl.message?.text, `${GATE_BUSY_TEXT} Sent sd cancel.`);
      assert.equal(lr.ctl.recorderNote, null);
      assert.equal(lr.fw.log.filter((l) => l.startsWith("sd read")).length, 0);
      await lr.client.disconnect();
    }
  });

  await test("lock re-read errors other than a real reply abort visibly (client error, USB session changed) for both `blackbox status` and `status`; zero sd reads", async () => {
    for (const [cmd, err] of [["blackbox status", "boom: client failure"], ["status", "USB session changed; request cancelled"], ["blackbox status", "USB session changed; request cancelled"], ["status", "boom: client failure"]] as const) {
      const lr = await lowRig();
      const lsend = lr.link.sendCommand;
      lr.link.sendCommand = (c: CliCommand) => (c === cmd ? Promise.reject(new Error(err)) : lsend(c));
      assert.equal(await lr.ctl.list(), false);
      assert.equal(lr.ctl.message?.text, `${cmd} could not be read, so the recorder and arm locks were not checked. No sd read was sent. Nothing was saved. Sent sd cancel.`, `${cmd}: ${err}`);
      assert.equal(lr.ctl.message?.detail, err);
      assert.equal(lr.ctl.recorderNote, null);
      assert.equal(lr.ctl.armNote, null);
      assert.equal(lr.fw.log.filter((l) => l.startsWith("sd read")).length, 0);
      await lr.client.disconnect();
    }
  });

  await test("lock re-read timeout (the FW never answers) for `blackbox status` and for `status`: visible timeout abort, never 'state unknown', zero sd reads, no recorder/arm note", async () => {
    // Real client timeouts over the real CommandGate: `blackbox status` is framed (terminator missing -> link reset), `status` is not (empty-reply timeout, link kept).
    for (const cmd of ["blackbox status", "status"] as const) {
      const lr = await lowRig();
      lr.fw.noReplyOnce.push(cmd);
      assert.equal(await lr.ctl.list(), false, `${cmd}: list must abort`);
      const msg = lr.ctl.message;
      assert.equal(msg?.tone, "error", `${cmd}: error tone (rendered as an alert)`);
      if (cmd === "blackbox status") {
        assert.equal(msg?.text, "Listing the card timed out (no complete reply: Incomplete Blackbox response: terminator missing (blackbox_end: 1). Reconnect for a fresh report. Verify any pending changes before repeating an action. No text received before timeout.) and the USB link was reset. Reconnect, then list the card again. Nothing was saved. sd cancel was not sent (not connected).");
      } else {
        assert.equal(msg?.text, "Listing the card timed out (no complete reply: CLI command timed out with empty response). Try again: list the card again. Nothing was saved. Sent sd cancel.");
      }
      assert.equal(lr.ctl.recorderNote, null, `${cmd}: no 'Recorder state unknown'`);
      assert.equal(lr.ctl.armNote, null, `${cmd}: no 'Arm state unknown'`);
      assert.equal(lr.ctl.files, null, `${cmd}: no file list`);
      assert.ok(lr.fw.log.includes(cmd), `${cmd} reached the FW`);
      assert.equal(lr.fw.log.filter((l) => l.startsWith("sd read")).length, 0, `${cmd}: zero sd reads`);
      await lr.client.disconnect();
    }
    // Page level: the `status` timeout is a visible alert and no unknown note is shown.
    const r = await rig();
    const host = r.ctx.host as { sendCommand(c: CliCommand): Promise<string> };
    const send = host.sendCommand;
    let armSilence = false;
    host.sendCommand = (cmd: CliCommand) => { if (armSilence && cmd === "status" && r.fw.log.includes("blackbox status") && r.fw.log.lastIndexOf("sd status") > r.fw.log.lastIndexOf("sd probe")) { armSilence = false; r.fw.noReplyOnce.push("status"); } return send(cmd); };
    click("Probe card and list logs");
    armSilence = true;
    await expectMessage(/^Listing the card timed out \(no complete reply: CLI command timed out with empty response\)\. Try again: list the card again\. Nothing was saved\. Sent sd cancel\.$/);
    assert.equal(armSilence, false, "the silenced reply was the controller's pre-read `status`");
    assert.equal(byTestId("bb-download-result")?.getAttribute("role"), "alert");
    assert.equal(shown("bb-download-arm-note"), null);
    assert.equal(shown("bb-download-recorder-note"), null);
    assert.equal(fileRows().length, 0);
    assert.ok(!r.fw.log.some((l) => l.startsWith("sd read")));
    host.sendCommand = send;
    await r.done();
  });

  await test("Cancel while a lock re-read waits on a busy gate: the cancel text (not the busy text), sd cancel still sent once the gate frees, zero sd reads", async () => {
    const lr = await lowRig();
    const lsend = lr.link.sendCommand; let once = true; let heldAt = 0;
    lr.link.sendCommand = (cmd: CliCommand) => {
      if (once && cmd === "blackbox status") { once = false; heldAt = Date.now(); void lr.hold(2000); setTimeout(() => lr.ctl.cancel("user"), 300); }
      return lsend(cmd);
    };
    assert.equal(await lr.ctl.list(), false);
    assert.ok(heldAt > 0, "gate held at the re-read");
    assert.equal(lr.ctl.message?.text, "Listing cancelled. Partial data was discarded. Sent sd cancel.");
    assert.equal(lr.ctl.message?.tone, "info");
    assert.ok(!(lr.ctl.message?.text ?? "").includes("Another command"), "busy text not shown for a user Cancel");
    assert.equal(lr.ctl.recorderNote, null);
    assert.equal(lr.fw.log.filter((l) => l.startsWith("sd read")).length, 0);
    assert.equal(lr.fw.sdCommands().at(-1), "sd cancel");
    await lr.client.disconnect();
  });

  await test("SD check running: the 2 s `status` refresh pauses (no `status` on the wire, counters marked 'last read before the SD card check'), resumes and clears after the check", async () => {
    const r = await rig({ probeMs: 5000 });
    assert.ok(await waitFor(() => counterRows().length === 2));
    click("Check SD card");
    assert.ok(await waitFor(() => /Finish the SD card check/.test(shown("bb-download-blocked") ?? ""), 2000), "SD check running");
    assert.ok(await waitFor(() => /^Last read before the SD card check/.test(shown("bb-fc-counters-stale") ?? ""), 2000), `stale marker during the SD check: ${shown("bb-fc-counters-stale")}`);
    await sleep(300); // a refresh already in flight when the check started may still finish
    const m = r.mark();
    await sleep(3500);
    assert.ok(/Finish the SD card check/.test(shown("bb-download-blocked") ?? ""), "still checking");
    const during = r.fw.log.slice(m);
    assert.ok(during.includes("sd status"), `SD check polled: ${during.join(", ")}`);
    assert.ok(!during.includes("status"), `no status refresh while the SD check runs: ${during.join(", ")}`);
    // Hold the first status refresh after the check (before it reaches the gate) so "after the check, before a good refresh" is observable.
    const host = r.ctx.host as { sendCommand(c: CliCommand): Promise<string> };
    const send = host.sendCommand;
    let release = () => {}; const held = new Promise<void>((res) => { release = res; });
    let refreshAsked = false;
    host.sendCommand = (cmd: CliCommand) => (cmd === "status" ? (refreshAsked = true, held.then(() => send(cmd))) : send(cmd));
    assert.ok(await waitFor(() => shown("bb-download-blocked") === null, 6000), "SD check done");
    assert.match(shown("bb-fc-counters-stale") ?? "", /^Last read before the SD card check/, "still marked right after the check ends");
    assert.ok(await waitFor(() => refreshAsked, 3000), "status refresh resumed after the check");
    await sleep(1200);
    assert.match(shown("bb-fc-counters-stale") ?? "", /^Last read before the SD card check/, "still marked while the first refresh after the check has not completed");
    assert.equal(byTestId("bb-fc-counters")?.getAttribute("data-stale"), "true");
    const after = r.mark();
    release();
    assert.ok(await waitFor(() => r.fw.log.slice(after).includes("status"), 3000), "the held refresh went out");
    assert.ok(await waitFor(() => shown("bb-fc-counters-stale") === null, 5000), "marker cleared by that good refresh");
    host.sendCommand = send;
    await r.done();
  });

  await test("Cancel while the gate stays held > 2.5 s: the closing sd cancel gives up after ~2.5 s, 'sd cancel could not be sent' is visible and no sd cancel reaches the FC", async () => {
    const r = await rig({}, 4000, 0);
    const host = r.ctx.host as { sendCommand(c: CliCommand): Promise<string> };
    const send = host.sendCommand;
    let armHold = false; let heldUntil = 0;
    host.sendCommand = (cmd: CliCommand) => {
      if (armHold && cmd === "blackbox status") { armHold = false; heldUntil = Date.now() + 4500; void r.holdGate(4500); }
      return send(cmd);
    };
    const m = r.mark();
    click("Probe card and list logs");
    armHold = true;
    assert.ok(await waitFor(() => heldUntil > 0, 8000), "gate held at the pre-read `blackbox status`");
    await sleep(300);
    const cancelAt = Date.now();
    assert.ok(heldUntil - cancelAt >= 4000, "gate held >= 4 s after Cancel");
    click("Cancel download");
    assert.ok(await waitFor(() => shown("bb-download-phase") === IDLE && !!shown("bb-download-message"), 6000), "settled");
    const took = Date.now() - cancelAt;
    assert.ok(took >= 2400 && took < 3600, `bounded wait for the gate: ${took} ms`);
    assert.equal(shown("bb-download-message"), "Listing cancelled. Partial data was discarded. sd cancel could not be sent: another command was using the connection.");
    assert.ok(pageText().includes("sd cancel could not be sent"), "visible");
    assert.ok(!pageText().includes("Sent sd cancel"), "never claimed");
    await sleep(Math.max(0, heldUntil - Date.now()) + 300);
    const sd = r.sdSince(m);
    assert.ok(sd.includes("sd probe"), `the probe went out: ${sd.join(", ")}`);
    assert.ok(!sd.includes("sd cancel"), `no sd cancel on the wire: ${sd.join(", ")}`);
    assert.ok(!sd.some((l) => l.startsWith("sd read")));
    host.sendCommand = send;
    await r.done();
  });

  await test("closing sd cancel sent but its reply times out: 'Sent sd cancel (no reply from the FC).', never 'could not be sent'", async () => {
    const lr = await lowRig();
    lr.fw.noReplyOnce.push("sd cancel");
    assert.equal(await lr.ctl.list(), true);
    assert.equal(lr.ctl.message?.text, "Found 3 log files in the card root. Sent sd cancel (no reply from the FC).");
    assert.equal(lr.fw.sdCommands().at(-1), "sd cancel", "it went on the wire");
    await lr.client.disconnect();
  });

  await test("real gate held 3 s between sector reads: plain mid-read text, raw detail, sd cancel sent (reads went out), nothing saved; a 1 s hold is ridden out", async () => {
    let lr = await lowRig({ readDelayMs: 1 });
    assert.equal(await lr.ctl.list(), true);
    const read = lr.link.readSdSector; let n = 0;
    lr.link.readSdSector = (s: number) => { if (++n === 20) void lr.hold(3000); return read(s); };
    assert.equal(await lr.ctl.download("BFL00001.BBL"), false);
    assert.equal(lr.ctl.message?.text, `${GATE_BUSY_MID_READ_TEXT} Sent sd cancel.`);
    assert.match(lr.ctl.message?.detail ?? "", /request not queued/);
    assert.equal(lr.fw.sdCommands().at(-1), "sd cancel");
    assert.equal(lr.saved.length, 0);
    await lr.client.disconnect();
    lr = await lowRig({ readDelayMs: 1 });
    await lr.ctl.list();
    const read2 = lr.link.readSdSector; let n2 = 0;
    lr.link.readSdSector = (s: number) => { if (++n2 === 20) void lr.hold(1000); return read2(s); };
    assert.equal(await lr.ctl.download("BFL00001.BBL"), true);
    assert.deepEqual(lr.saved, ["BFL00001.BBL"]);
    assert.equal(lr.fw.maxReadsInFlight, 1);
    await lr.client.disconnect();
  });

  await test("pre-read `status`: armed refuses with no sd read (FW guard not hit in the race), `arm: armed` verbatim", async () => {
    const r = await rig();
    const m = r.mark();
    click("Probe card and list logs");
    r.fw.statusLines = ["arm: armed", "loop_overruns: 12"];
    await expectMessage(/^The flight controller reports it is armed: disarm, then try again\. No sd read was sent\. Nothing was saved\. Sent sd cancel\.$/);
    assert.equal(shown("bb-download-fw-line"), "arm: armed");
    const log = r.fw.log.slice(m);
    assert.ok(log.indexOf("status") > log.indexOf("sd probe"), `status re-read after the probe: ${log.join(", ")}`);
    assert.ok(!log.some((l) => l.startsWith("sd read")));
    assert.equal(log.filter((l) => l.startsWith("sd ")).at(-1), "sd cancel");
    await r.done();
  });

  await test("pre-read `status` without an arm line: proceeds, 'Arm state unknown' (UI arm lock inactive, FC guard applies) visible; file saved", async () => {
    const r = await rig({ statusLines: ["board: kakute_f7_hdv", "loop_overruns: 12"] });
    await listCard(r);
    assert.equal(shown("bb-download-arm-note"), ARM_STATE_UNKNOWN);
    assert.ok(pageText().includes("Arm state unknown") && pageText().includes("arm lock is inactive"), "visible");
    click("Download BFL00002.BBL");
    await expectMessage(/^Assembled BFL00002\.BBL: 700 bytes/);
    assert.ok(pageText().includes("Arm state unknown"));
    assert.deepEqual(Buffer.from(await savedBytes()), Buffer.from(r.card.payload("BFL00002.BBL")));
    await r.done();
  });

  await test("stale markers: counters/arm say 'last read before download' during and right after a download, and 'refresh failed' after a failed status refresh; cleared by the next good poll", async () => {
    const r = await rig({ readDelayMs: 4 });
    assert.ok(await waitFor(() => counterRows().length === 2));
    assert.equal(shown("bb-fc-counters-stale"), null, "live before any download");
    await listCard(r);
    click("Download BFL00001.BBL");
    assert.ok(await waitFor(() => /^\d/.test(shown("bb-download-progress") ?? "")));
    assert.match(shown("bb-fc-counters-stale") ?? "", /^Last read before download/, "visible while polls are paused");
    await expectMessage(/^Assembled BFL00001\.BBL/);
    assert.match(shown("bb-fc-counters-stale") ?? "", /^Last read before download/, "still marked until a fresh poll");
    assert.ok(await waitFor(() => shown("bb-fc-counters-stale") === null, 5000), "cleared by the next successful refresh");
    const good = r.ctx.refreshStatus;
    r.ctx.refreshStatus = async () => { throw new Error("status refresh failed in test"); };
    r.rerender();
    assert.ok(await waitFor(() => /^Refresh failed: these are the last values read and may be out of date\. \(status refresh failed in test\)$/.test(shown("bb-fc-counters-stale") ?? ""), 5000), `refresh failed marker: ${shown("bb-fc-counters-stale")}`);
    assert.equal(byTestId("bb-fc-counters")?.getAttribute("data-stale"), "true");
    r.ctx.refreshStatus = good;
    r.rerender();
    assert.ok(await waitFor(() => shown("bb-fc-counters-stale") === null, 5000), "cleared after a good refresh");
    await r.done();
  });

  await test("post-flash gate raised mid-download: aborts, sd cancel sent, partial data discarded, nothing saved", async () => {
    const r = await rig({ readDelayMs: 2 });
    await listCard(r);
    const target = dataLba(r, "BFL00001.BBL", 10);
    r.fw.onReadBegin = (s) => { if (s === target) setTimeout(() => { r.ctx.postFlashGate = true; r.rerender(); }, 0); };
    const m = r.mark();
    click("Download BFL00001.BBL");
    await expectMessage(/^Download stopped: post-flash connection checks are required\. Partial data was discarded\. Sent sd cancel\.$/);
    assert.equal(savedFiles().length, 0);
    const sd = r.sdSince(m);
    assert.equal(sd.at(-1), "sd cancel");
    assert.ok(sd.filter((l) => l.startsWith("sd read")).length < 79, "stopped before the end of the file");
    await r.done();
  });

  await test("file size changed on the card between list and download: abort before any data sector is read, nothing saved", async () => {
    const r = await rig();
    await listCard(r);
    r.card.setDirEntrySize("BFL00001.BBL", 30000);
    const m = r.mark();
    click("Download BFL00001.BBL");
    await expectMessage(/^BFL00001\.BBL changed since it was listed \(40116 to 30000 bytes\); list the card again\. Nothing was saved\. Sent sd cancel\.$/);
    const data = new Set(Array.from({ length: 79 }, (_, i) => `sd read ${dataLba(r, "BFL00001.BBL", i)}`));
    assert.ok(!r.fw.log.slice(m).some((l) => data.has(l)), "no data sector read");
    assert.equal(savedFiles().length, 0);
    await r.done();
  });

  await test("a BFL-named subdirectory in the card root is shown as a visible error (like tools/download_blackbox.py), the real files stay listed", async () => {
    const card = new SparseFat32Card({ files: FILES });
    card.addRootSubdirectory("BFL00004.BBL", 20);
    const r = await rig({ card });
    await listCard(r);
    assert.deepEqual(fileRows().map((f) => f[0]), ["BFL00001.BBL", "BFL00002.BBL", "BFL00003.BBL"]);
    assert.match(shown("bb-download-warnings") ?? "", /^BFL00004\.BBL in the card root is a subdirectory, not a log file: it is not listed and cannot be downloaded here\./);
    assert.equal(byTestId("bb-download-warnings")?.getAttribute("role"), "alert");
    await r.done();
  });

  await test("createHost adapter by behaviour: sd read passes the 8 s timeout and 16 KiB cap to the client; save/defaults/storage tracked; default 400 ms hold spans storage -> save -> storage", async () => {
    const host = createHost("mock") as ReturnType<typeof createHost> & { getClient(): BobFlightCliClient };
    const client = host.getClient() as unknown as Record<string, unknown>;
    const zero = new Uint8Array(512);
    const sectorReply = (n: number) => `sd_data_api: 1\r\nsd_data_sector: ${n}\r\nsd_data_hex: ${"00".repeat(512)}\r\nsd_data_crc32: ${formatCrc32(crc32Ieee(zero))}\r\nsd_data_end: 1\r\n`;
    const calls: Array<[string, unknown]> = [];
    const deferred = () => { let res!: (v: string) => void; const p = new Promise<string>((r) => { res = r; }); return { p, res }; };
    let next: { p: Promise<string>; res: (v: string) => void } | null = null;
    client.sendCommand = (cmd: string, opts?: unknown) => { calls.push([cmd, opts]); if (cmd.startsWith("sd read ")) return Promise.resolve(sectorReply(Number(cmd.slice(8)))); return next ? next.p : Promise.resolve("ok\r\n"); };
    const r5 = await host.readSdSector!(5);
    assert.equal(r5.kind, "data");
    assert.deepEqual(calls[0], ["sd read 5", { timeoutMs: 8000, maxResponseChars: 16384 }], "createHost forwards SdSectorReader's limits");
    assert.equal(STORAGE_ACTIVITY_HOLD_MS, 400);
    assert.equal(host.storageActionPending!(), false);
    let notified = 0;
    const unsub = host.onStorageActivity!(() => notified++);
    // `status` is not a storage action.
    next = deferred(); const st = host.sendCommand("status"); assert.equal(host.storageActionPending!(), false); next.res("arm: disarmed\r\n"); await st; next = null;
    // StoragePanel sequence: storage -> save -> storage with 150 ms gaps: pending throughout.
    const samples: boolean[] = [];
    next = deferred(); const a = host.sendCommand("storage"); samples.push(host.storageActionPending!()); next.res("storage_end: 1\r\n"); await a; next = null;
    await sleep(150); samples.push(host.storageActionPending!());
    let saveRes!: () => void;
    client.saveSettings = () => new Promise<void>((r) => { saveRes = r; });
    const sv = host.saveSettings(); await sleep(5); samples.push(host.storageActionPending!()); saveRes(); await sv;
    await sleep(150); samples.push(host.storageActionPending!());
    next = deferred(); const b = host.sendCommand("storage"); samples.push(host.storageActionPending!()); next.res("storage_end: 1\r\n"); await b; next = null;
    assert.deepEqual(samples, [true, true, true, true, true], "pending through the whole sequence, including the gaps");
    await sleep(250); assert.equal(host.storageActionPending!(), true, "still held 250 ms after the last action");
    await sleep(250); assert.equal(host.storageActionPending!(), false, "released after the 400 ms hold");
    assert.ok(notified >= 2, `subscribers told about start and release (${notified})`);
    // defaults is tracked too.
    let defRes!: (v: Record<string, string>) => void;
    client.restoreDefaults = () => new Promise<Record<string, string>>((r) => { defRes = r; });
    const df = host.restoreDefaults(); await sleep(5);
    assert.equal(host.storageActionPending!(), true, "defaults in flight");
    defRes({}); await df;
    unsub();
  });

  await test("controller: 15 s probe cap by default; a probe that never completes aborts with sd cancel", async () => {
    const fw = new MockSdCliFirmware({ card: new SparseFat32Card(), probeMs: Infinity });
    const client = new BobFlightCliClient(new SdSimTransportFactory(fw));
    await client.connect({ path: "sim://bobflight-sd", transport: "serial" });
    await sleep(5);
    const gate = new CommandGate(() => 1);
    const link = {
      getConnectionStatus: () => client.getConnectionStatus(),
      sendCommand: (cmd: "sd probe" | "sd status" | "sd cancel") => gate.run(() => client.sendCommand(cmd)),
      readSdSector: (s: number) => new SdSectorReader(gate, (cmd, o) => client.sendCommand(cmd, o)).read(s),
    };
    const saved: string[] = [];
    assert.equal((new SdDownloadController(link, { save: () => {} }) as unknown as { probeTimeoutMs: number }).probeTimeoutMs, SD_PROBE_TIMEOUT_MS);
    assert.equal(SD_PROBE_TIMEOUT_MS, 15000);
    const c = new SdDownloadController(link, { save: (n) => saved.push(n), probeTimeoutMs: 250, pollIntervalMs: 20 });
    assert.equal(await c.list(), false);
    assert.match(c.message?.text ?? "", /^The card did not reach sd_state: done within 0\.25 s of the probe\. Nothing was saved\. Sent sd cancel\.$/);
    assert.equal(fw.sdCommands().at(-1), "sd cancel");
    assert.ok(!fw.log.some((l) => l.startsWith("sd read")));
    assert.equal(saved.length, 0);
    // A settings storage action in flight: refused before anything is sent.
    const before = fw.log.length;
    const locked = new SdDownloadController({ ...link, storageActionPending: () => true }, { save: (n) => saved.push(n) });
    assert.equal(await locked.list(), false);
    assert.match(locked.message?.text ?? "", /settings storage action .* Nothing was sent\.$/);
    assert.equal(fw.log.length, before, "nothing sent while storage is busy");
    await client.disconnect();
  });

  for (const downloaded of [false, true]) {
    await test(`disconnect after ${downloaded ? "download" : "listing"} clears card state until an explicit new list`, async () => {
      const r = await rig();
      await listCard(r);
      if (downloaded) {
        click("Download BFL00002.BBL");
        await expectMessage(/^Assembled BFL00002/);
        assert.deepEqual(Buffer.from(await savedBytes()), Buffer.from(r.card.payload("BFL00002.BBL")));
        assert.ok(shown("bb-download-progress"));
      }
      const mark = r.mark();
      await r.client.disconnect();
      r.rerender();
      await sleep(30);
      const stale = fileRows().length;
      for (const id of ["open-trace", "progress", "message", "warnings"]) {
        assert.equal(shown("bb-download-" + id), null, id);
      }
      await r.client.connect({ path: "sim://bobflight-sd", transport: "serial" });
      r.rerender();
      assert.ok(await waitFor(() => !isDisabled(button("Probe card and list logs"))));
      assert.equal(stale, 0);
      assert.deepEqual(fileRows(), []);
      assert.deepEqual(r.sdSince(mark), [], "no automatic card requests");
      await listCard(r);
      assert.equal(fileRows().length, 3);
      assert.equal(savedFiles().length, downloaded ? 1 : 0);
      await r.done();
    });
  }

  await test("cancel during final list cleanup discards the directory and sends cleanup only once", async () => {
    const r = await rig();
    const host = r.ctx.host as { sendCommand(cmd: CliCommand): Promise<string> };
    const send = host.sendCommand.bind(host);
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    let held = false;
    host.sendCommand = async cmd => {
      const reply = await send(cmd);
      if (cmd === "sd cancel") { held = true; await hold; }
      return reply;
    };
    click("Probe card and list logs");
    assert.ok(await waitFor(() => held));
    click("Cancel download");
    release();
    assert.ok(await waitFor(() => shown("bb-download-phase") === IDLE));
    assert.equal(r.fw.log.filter(cmd => cmd === "sd cancel").length, 1);
    assert.equal(savedFiles().length, 0);
    assert.deepEqual(fileRows(), []);
    assert.equal(shown("bb-download-message"), "Listing cancelled. Sent sd cancel.");
    await r.done();
  });

  for (const change of ["moved", "missing", "resized"] as const) {
    await test(`stale selection (${change}) drops the listing before file reads or save`, async () => {
      const r = await rig();
      await listCard(r);
      const name = "BFL00002.BBL";
      const root = r.card.sector(r.card.clusterLba(r.card.rootClus));
      // The second synthetic directory entry starts at byte 32, originally cluster 6.
      const replacement = r.card.clusterLba(11);
      if (change === "missing") root[32] = 0xe5;
      else if (change === "resized") r.card.setDirEntrySize(name, 699);
      else {
        root[32 + 26] = 11;
        r.card.setFat(11, 0x0fffffff);
        r.card.sector(replacement).fill(99);
      }
      const mark = r.mark();
      click("Download " + name);
      assert.ok(await waitFor(() => shown("bb-download-phase") === IDLE && !!shown("bb-download-message")));
      const sd = r.sdSince(mark);
      assert.equal(sd.filter(cmd => cmd === "sd cancel").length, 1);
      assert.equal(sd.at(-1), "sd cancel");
      assert.equal(savedFiles().length, 0);
      for (const sector of [dataLba(r, name, 0), dataLba(r, name, 1), replacement, replacement + 1]) {
        assert.equal(readsOf(r, sector, mark), 0);
      }
      assert.deepEqual(fileRows(), []);
      assert.match(shown("bb-download-message") ?? "", /list the card again\. Nothing was saved\./);
      await r.done();
    });
  }

  for (const refused of [false, true]) {
    await test(`cancel during final download cleanup keeps the first ${refused ? "refusal" : "reply"} without repeating cleanup`, async () => {
      const r = await rig();
      await listCard(r);
      const mark = r.mark();
      const host = r.ctx.host as { sendCommand(cmd: CliCommand): Promise<string> };
      const send = host.sendCommand.bind(host);
      const refusal = "sd refused: synthetic cleanup refusal";
      let release!: () => void;
      const hold = new Promise<void>(resolve => { release = resolve; });
      let held = false;
      host.sendCommand = async cmd => {
        const reply = await send(cmd);
        if (cmd === "sd cancel" && !held) {
          held = true;
          await hold;
          if (refused) return refusal + "\r\n";
        }
        return reply;
      };
      click("Download BFL00002.BBL");
      assert.ok(await waitFor(() => held));
      assert.equal(shown("bb-download-progress"), "700 of 700 bytes · 2 of 2 sectors");
      const before = r.sdSince(mark);
      assert.equal(before.at(-1), "sd cancel");
      assert.equal(before.filter(cmd => cmd === "sd cancel").length, 1);
      click("Cancel download");
      release();
      assert.ok(await waitFor(() => shown("bb-download-phase") === IDLE));
      assert.equal(savedFiles().length, 0);
      assert.equal(shown("bb-download-progress"), null);
      assert.equal(shown("bb-download-open-trace"), null);
      assert.deepEqual(r.sdSince(mark), before, "no further SD requests after final cleanup");
      const note = refused ? "Sent sd cancel; the controller replied: " + refusal : "Sent sd cancel.";
      assert.equal(shown("bb-download-message"), "Download cancelled. Partial data was discarded. " + note);
      await r.done();
    });
  }

  console.log(`PASS Blackbox SD download render: ${passed} tests`);
}
const guard = setTimeout(() => { console.error("timeout"); process.exit(1); }, 180000);
main().then(() => { clearTimeout(guard); process.exit(0); }).catch((e) => { clearTimeout(guard); console.error(e); process.exit(1); });
