/* Copyright 2026 Robert Leclercq. SPDX-License-Identifier: Apache-2.0 */
/**
 * Safer flashing (PR C): hex refusal fixtures, Flasher bootloader button,
 * DFU-open honesty, and Flash-again after erase/write/verify/disconnect.
 * Mock/stub only — nothing is written to real hardware.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { scenario } from "./fixtures/flasherBackendStub";
import { FlasherPage } from "../src/pages/FlasherPage";
import { parseIntelHex } from "../src/flasher/intelHex";
import { validateFirmwareForBoard } from "../src/flasher/firmwareValidation";
import { bootloaderConfirmMessage } from "../src/protocol/bootloaderConfirm";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, "fixtures", "hex-rejects");
const { container } = installFakeDom();
const usbEvents = new EventTarget();
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { usb: usbEvents } });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, ms = 2000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(10); }
  return pred();
}

const isEl = (n: unknown): n is FakeElement => !!n && (n as FakeElement).nodeType === 1;
function visibleText(n: FakeElement): string {
  return n.childNodes.map((c) => (isEl(c) ? visibleText(c) : c.textContent)).join("");
}
const byTag = (tag: string) => container.findAll((e) => e.tagName === tag);
function inputById(id: string): FakeElement {
  const el = container.findAll((e) => e.tagName === "INPUT" && e.getAttribute("id") === id)[0];
  assert.ok(el, `input #${id}`);
  return el;
}
function selectById(id: string): FakeElement {
  const el = container.findAll((e) => e.tagName === "SELECT" && e.getAttribute("id") === id)[0];
  assert.ok(el, `select #${id}`);
  return el;
}
function buttonByText(text: string): FakeElement {
  const b = byTag("BUTTON").find((e) => visibleText(e).startsWith(text));
  assert.ok(b, `button ${text}`);
  return b;
}
function buttonById(id: string): FakeElement {
  const b = container.findAll((e) => e.tagName === "BUTTON" && e.getAttribute("id") === id)[0];
  assert.ok(b, `button #${id}`);
  return b;
}
const isDisabled = (e: FakeElement) => e.disabled || e.hasAttribute("disabled");
function reactProps(e: FakeElement): Record<string, (ev: unknown) => void> {
  const k = Object.keys(e).find((x) => x.startsWith("__reactProps$"));
  assert.ok(k, "React props on the node");
  return (e as unknown as Record<string, Record<string, (ev: unknown) => void>>)[k];
}
async function check(el: FakeElement, checked: boolean) {
  flushSync(() => reactProps(el).onChange({ target: { checked }, currentTarget: { checked } }));
  await sleep(10);
}
async function selectOption(el: FakeElement, value: string) {
  flushSync(() => reactProps(el).onChange({ target: { value }, currentTarget: { value } }));
  await sleep(10);
}
async function click(el: FakeElement) {
  flushSync(() => reactProps(el).onClick({}));
  await sleep(10);
}
function pageText() { return visibleText(container); }
function flashDisabled() { return isDisabled(buttonByText("Flash")); }

const VALID = fs.readFileSync(path.join(fixtures, "valid-f722.hex"), "utf8");

type HostState = {
  connectionStatus: string;
  reply: string | ((cmd: string) => string);
  error: string | null;
  calls: string[];
};
const hostState: HostState = { connectionStatus: "disconnected", reply: "", error: null, calls: [] };

function mount(): Root {
  (globalThis as Record<string, unknown>).__setupTestHost = {
    connectionStatus: hostState.connectionStatus,
    postFlashGate: false,
    setPostFlashGate: () => {},
    clearPostFlashGateAfterReconnect: async () => false,
    host: {
      sendCommand: async (cmd: string) => {
        hostState.calls.push(cmd);
        if (hostState.error) throw new Error(hostState.error);
        return typeof hostState.reply === "function" ? hostState.reply(cmd) : hostState.reply;
      },
      getConnectionStatus: () => hostState.connectionStatus,
    },
  };
  const root = createRoot(container as never);
  flushSync(() => root.render(<FlasherPage />));
  return root;
}
function remountStatus(root: Root, status: string) {
  hostState.connectionStatus = status;
  (globalThis as Record<string, unknown>).__setupTestHost = {
    ...(globalThis as Record<string, unknown>).__setupTestHost as object,
    connectionStatus: status,
  };
  flushSync(() => root.render(<FlasherPage />));
}

async function loadHex(name: string, text: string) {
  flushSync(() => reactProps(inputById("hex-file")).onChange({
    target: { files: [{ name, size: text.length, text: async () => text }] },
  }));
  await sleep(25);
}

async function prepareLive() {
  await check(inputById("props-off"), true);
  await check(inputById("backup-taken"), true);
  await selectOption(selectById("board"), "tmotor_f7_v2");
  await loadHex("bobflight.hex", VALID);
  scenario.pick = async () => ({ vendorId: 0x0483, productId: 0xdf11, productName: "STM32 BOOTLOADER" });
  await click(buttonByText("Select DFU device"));
  await check(inputById("board-match-confirmed"), true);
  const manual = container.findAll((e) => e.tagName === "INPUT" && e.getAttribute("id") === "manual-board-confirm")[0];
  if (manual) await check(manual, true);
}

function resetScenario() {
  scenario.available = true;
  scenario.picks = 0;
  scenario.flashes = 0;
  scenario.inspects = 0;
  scenario.flash = async () => {};
  scenario.inspect = async (opts?: { expectedMcu?: string }) => ({
    vendorId: 0x0483, productId: 0xdf11, productName: "STM32 BOOTLOADER", opened: true,
    flashBytes: opts?.expectedMcu === "F722" ? 512 * 1024 : 1024 * 1024,
    layoutName: "stub DFU layout",
  });
}

// ---- Hex rejection fixtures: parse or board validation, Flash stays disabled ----
{
  const cases: Array<{ file: string; parse?: RegExp; validate?: RegExp }> = [
    { file: "parse-error.hex", parse: /Intel HEX|expected ':'/i },
    { file: "bad-checksum.hex", parse: /checksum/i },
    { file: "missing-eof.hex", parse: /EOF/i },
    { file: "unsupported-type.hex", parse: /unsupported record type/i },
    { file: "empty.hex", parse: /empty image/i },
    { file: "overlap.hex", parse: /overlapping/i },
    { file: "below-base.hex", validate: /below 0x08000000/i },
    { file: "outside-range.hex", validate: /too big|outside|flash/i },
    { file: "too-big.hex", validate: /too big|outside|flash/i },
  ];
  for (const c of cases) {
    const text = fs.readFileSync(path.join(fixtures, c.file), "utf8");
    if (c.parse) {
      assert.throws(() => parseIntelHex(text), c.parse, c.file);
    } else {
      const parsed = parseIntelHex(text, { mcuHint: "F722" });
      const err = validateFirmwareForBoard(parsed, "tmotor_f7_v2", c.file);
      assert.ok(err, `${c.file} must be refused`);
      assert.match(err!, c.validate!, `${c.file}: ${err}`);
    }
  }
  const ok = parseIntelHex(VALID, { mcuHint: "F722" });
  assert.equal(validateFirmwareForBoard(ok, "tmotor_f7_v2", "bobflight.hex"), null);
  console.log("PASS hex fixtures: parse errors, checksum, EOF, type, empty, overlap, below base, range, too big");
}

resetScenario();
hostState.connectionStatus = "disconnected";
{
  const root = mount();
  await sleep(20);
  await check(inputById("props-off"), true);
  await check(inputById("backup-taken"), true);
  await selectOption(selectById("board"), "tmotor_f7_v2");
  await check(inputById("use-mock-flash"), true);
  await check(inputById("mock-understood"), true);
  for (const file of ["parse-error.hex", "bad-checksum.hex", "missing-eof.hex", "unsupported-type.hex", "empty.hex", "overlap.hex", "below-base.hex", "outside-range.hex", "too-big.hex"]) {
    const text = fs.readFileSync(path.join(fixtures, file), "utf8");
    await loadHex(file, text);
    const manual = container.findAll((e) => e.tagName === "INPUT" && e.getAttribute("id") === "manual-board-confirm")[0];
    if (manual) await check(manual, true);
    assert.ok(flashDisabled(), `${file}: Flash stays disabled`);
    assert.ok(pageText().includes("Flash") && (pageText().match(/Intel HEX|checksum|EOF|unsupported|empty|overlapping|below 0x08000000|too big|outside|flash/i)), `${file}: plain refusal shown`);
  }
  assert.ok(!pageText().includes("verified as built for this exact board"));
  assert.ok(pageText().includes("file integrity, address range and MCU family"));
  flushSync(() => root.unmount());
  console.log("PASS FlasherPage hex refusals keep Flash disabled and do not claim exact-board identity");
}

// ---- Bootloader button ----
resetScenario();
hostState.calls = [];
hostState.error = null;
hostState.reply = "bl refused: unsaved configuration; diff all then save, or bl discard to explicitly lose unsaved RAM changes\r\n";
hostState.connectionStatus = "connected";
{
  const root = mount();
  await sleep(20);
  assert.ok(pageText().includes("Reboot to bootloader"));
  await click(buttonById("reboot-to-bootloader"));
  assert.ok(!hostState.calls.includes("bl"), "must not send before confirmation");
  assert.ok(pageText().includes(bootloaderConfirmMessage("bl")));
  const send = byTag("BUTTON").find((e) => visibleText(e) === "Send bl");
  assert.ok(send, "confirm Send bl");
  await click(send!);
  assert.ok(await waitFor(() => pageText().includes("bl refused: unsaved configuration")));
  assert.ok(pageText().includes("bl refused: unsaved configuration; diff all then save, or bl discard to explicitly lose unsaved RAM changes"));
  assert.ok(!pageText().includes("DFU ready"));
  assert.ok(!pageText().includes("Reset acknowledged"));
  flushSync(() => root.unmount());
  console.log("PASS bootloader refusal shown word for word, never success");
}

hostState.calls = [];
hostState.reply = "";
hostState.error = "port closed";
hostState.connectionStatus = "connected";
{
  const root = mount();
  await sleep(20);
  await click(buttonById("reboot-to-bootloader"));
  await click(byTag("BUTTON").find((e) => visibleText(e) === "Send bl")!);
  assert.ok(await waitFor(() => pageText().includes("port closed")));
  assert.ok(pageText().includes("Request not verified"));
  assert.ok(!pageText().includes("DFU ready"));
  assert.ok(!pageText().includes("Reset acknowledged"));
  flushSync(() => root.unmount());
  console.log("PASS bootloader port error is not shown as success or DFU");
}

hostState.calls = [];
hostState.error = null;
hostState.reply = "bl unavailable: mock transport has no ROM bootloader\r\n";
hostState.connectionStatus = "connected";
{
  const root = mount();
  await sleep(20);
  await click(buttonById("reboot-to-bootloader"));
  await click(byTag("BUTTON").find((e) => visibleText(e) === "Send bl")!);
  assert.ok(await waitFor(() => pageText().includes("bl unavailable: mock transport has no ROM bootloader")));
  assert.ok(hostState.calls.includes("bl"));
  assert.ok(!hostState.calls.includes("bl discard"));
  assert.ok(!pageText().includes("DFU ready"));
  assert.ok(!/STM32 BOOTLOADER \(0483:DF11\) opened/.test(pageText()));
  flushSync(() => root.unmount());
  console.log("PASS mock bootloader keeps existing no-ROM refusal and does not fake DFU");
}

hostState.calls = [];
hostState.error = null;
hostState.reply = "bl: resetting to ST ROM bootloader; RAM-only calibration/settings will be lost; no automatic save\r\n";
hostState.connectionStatus = "connected";
{
  const root = mount();
  await sleep(20);
  await click(buttonById("reboot-to-bootloader"));
  assert.ok(pageText().includes("USB disconnect alone is not proof"));
  await click(byTag("BUTTON").find((e) => visibleText(e) === "Send bl")!);
  assert.ok(await waitFor(() => pageText().includes("Reset acknowledged")));
  remountStatus(root, "disconnected");
  await sleep(20);
  assert.ok(pageText().includes("Select STM32 BOOTLOADER (0483:DF11)"));
  assert.ok(pageText().includes("not proof of DFU") || pageText().includes("Serial disconnect alone does not prove DFU"));
  assert.ok(!pageText().includes("DFU ready"));
  // Opening 0483:DF11 is what makes DFU ready.
  scenario.pick = async () => ({ vendorId: 0x0483, productId: 0xdf11, productName: "STM32 BOOTLOADER" });
  await selectOption(selectById("board"), "kakute_f7_hdv");
  await click(buttonByText("Select DFU device"));
  assert.ok(await waitFor(() => pageText().includes("DFU ready: STM32 BOOTLOADER (0483:DF11) opened")));
  flushSync(() => root.unmount());
  console.log("PASS disconnect is not shown as DFU; ready only after 0483:DF11 is opened");
}

hostState.calls = [];
hostState.connectionStatus = "connected";
{
  const root = mount();
  await sleep(20);
  await click(buttonById("reboot-to-bootloader-discard"));
  assert.ok(!hostState.calls.includes("bl discard"));
  assert.ok(pageText().includes("DISCARD explicitly accepts losing unsaved configuration"));
  await click(byTag("BUTTON").find((e) => visibleText(e) === "Cancel")!);
  assert.ok(!hostState.calls.includes("bl discard"), "discard is never auto-sent");
  flushSync(() => root.unmount());
  console.log("PASS bl discard needs its own explicit confirm");
}

// ---- DFU MCU / flash size mismatch ----
resetScenario();
hostState.connectionStatus = "disconnected";
{
  scenario.inspect = async () => ({
    vendorId: 0x0483, productId: 0xdf11, productName: "STM32 BOOTLOADER", opened: true,
    flashBytes: 1024 * 1024, layoutName: "F745-sized stub",
  });
  const root = mount();
  await sleep(20);
  await check(inputById("props-off"), true);
  await check(inputById("backup-taken"), true);
  await selectOption(selectById("board"), "tmotor_f7_v2");
  await loadHex("bobflight.hex", VALID);
  await click(buttonByText("Select DFU device"));
  assert.ok(await waitFor(() => /flash size/.test(pageText()) && /does not match/.test(pageText())));
  assert.ok(!pageText().includes("DFU ready"));
  const manual = container.findAll((e) => e.tagName === "INPUT" && e.getAttribute("id") === "manual-board-confirm")[0];
  if (manual) await check(manual, true);
  await check(inputById("board-match-confirmed"), true);
  assert.ok(flashDisabled(), "MCU/flash size mismatch keeps Flash disabled");
  flushSync(() => root.unmount());
  console.log("PASS opened DFU flash size mismatch refuses and keeps Flash disabled");
}

// ---- Flash again ----
async function failAt(stage: "erasing" | "writing" | "verifying", message: string) {
  resetScenario();
  hostState.connectionStatus = "disconnected";
  scenario.flash = async () => {
    scenario.emit({ phase: "opening", bytesWritten: 0, bytesTotal: 16 });
    scenario.emit({ phase: "erasing", bytesWritten: 0, bytesTotal: 16 });
    if (stage !== "erasing") scenario.emit({ phase: "writing", bytesWritten: 8, bytesTotal: 16 });
    if (stage === "verifying") scenario.emit({ phase: "verifying", bytesWritten: 16, bytesTotal: 16 });
    throw new Error(message);
  };
  const root = mount();
  await sleep(20);
  await prepareLive();
  assert.ok(!flashDisabled());
  await click(buttonByText("Flash"));
  const failed = await waitFor(() => pageText().includes(`Flash failed at ${stage}`));
  assert.ok(failed, `expected flash failure at ${stage}; page=${pageText().slice(0, 800)}; flashes=${scenario.flashes}`);
  assert.ok(pageText().includes(message));
  assert.ok(pageText().includes("stays in, or can re-enter, the ST ROM bootloader"));
  assert.ok(pageText().includes("BOOT button") || pageText().includes("BOOT bridge"));
  assert.ok(pageText().includes("never retries automatically"));
  const again = byTag("BUTTON").find((e) => visibleText(e) === "Flash again");
  assert.ok(again, `Flash again button missing; ids=${byTag("BUTTON").map((e) => e.getAttribute("id") + ":" + visibleText(e)).join("|")}`);
  assert.ok(isDisabled(again!), "Flash again waits for DFU re-select after the attempt");
  const flashesAfterFail = scenario.flashes;
  await sleep(40);
  assert.equal(scenario.flashes, flashesAfterFail, "never auto-retry");
  scenario.flash = async () => {};
  await click(buttonByText("Select DFU device"));
  await check(inputById("board-match-confirmed"), true);
  const manual = container.findAll((e) => e.tagName === "INPUT" && e.getAttribute("id") === "manual-board-confirm")[0];
  if (manual) await check(manual, true);
  const againReady = byTag("BUTTON").find((e) => visibleText(e) === "Flash again");
  assert.ok(againReady && !isDisabled(againReady));
  const selectedBefore = pageText().includes("Selected: bobflight.hex");
  assert.ok(selectedBefore, "same hex remains loaded");
  await click(againReady!);
  assert.ok(await waitFor(() => scenario.flashes === flashesAfterFail + 1));
  flushSync(() => root.unmount());
}

await failAt("erasing", "erase failed in stub");
console.log("PASS Flash again after erase failure, same hex, no auto-retry");
await failAt("writing", "write failed in stub");
console.log("PASS Flash again after write failure, same hex, no auto-retry");
await failAt("verifying", "verify failed in stub");
console.log("PASS Flash again after verify failure, same hex, no auto-retry");

{
  resetScenario();
  hostState.connectionStatus = "disconnected";
  scenario.flash = async () => {
    scenario.emit({ phase: "opening", bytesWritten: 0, bytesTotal: 16 });
    scenario.emit({ phase: "erasing", bytesWritten: 0, bytesTotal: 16 });
    scenario.emit({ phase: "writing", bytesWritten: 4, bytesTotal: 16 });
    throw new Error("USB device was disconnected");
  };
  const root = mount();
  await sleep(20);
  await prepareLive();
  await click(buttonByText("Flash"));
  assert.ok(await waitFor(() => pageText().includes("Flash failed at writing")));
  assert.ok(/disconnect/i.test(pageText()));
  const againLost = byTag("BUTTON").find((e) => visibleText(e) === "Flash again");
  assert.ok(againLost && isDisabled(againLost));
  const n = scenario.flashes;
  await sleep(40);
  assert.equal(scenario.flashes, n, "device loss does not auto-retry");
  scenario.flash = async () => {};
  await click(buttonByText("Select DFU device"));
  await check(inputById("board-match-confirmed"), true);
  const manual = container.findAll((e) => e.tagName === "INPUT" && e.getAttribute("id") === "manual-board-confirm")[0];
  if (manual) await check(manual, true);
  await click(byTag("BUTTON").find((e) => visibleText(e) === "Flash again")!);
  assert.ok(await waitFor(() => scenario.flashes === n + 1));
  assert.ok(pageText().includes("Selected: bobflight.hex"));
  flushSync(() => root.unmount());
  console.log("PASS Flash again after device loss mid-write, re-select DFU, same hex");
}

console.log("PASS safer flashing: hex fixtures, bootloader button, DFU honesty, Flash-again. Mock/stub only.");
