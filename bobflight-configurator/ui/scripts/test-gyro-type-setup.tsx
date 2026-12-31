/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/* W4-001 render: Setup status grid shows gyro_type from the live status poll. */
import assert from "node:assert/strict";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installFakeDom } from "./fixtures/fakeDom";
import { SetupPage } from "../src/pages/SetupPage";
import { CommandGate } from "../src/protocol/commandGate";
import { MockBobFlightHost } from "../src/protocol/mockHost";
import type { CliCommand } from "../src/protocol/types";

const { container } = installFakeDom();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, ms: number) { const end = Date.now() + ms; while (Date.now() < end) { if (pred()) return true; await wait(50); } return pred(); }
function cell(): string | null {
  const el = container.findAll((e: any) => e.getAttribute && e.getAttribute("data-gyro-type") === "setup")[0];
  return el ? el.textContent : null;
}
async function rig(gyroType: string | null) {
  const mock = new MockBobFlightHost({ connectDelayMs: 0, gyroHealthy: true, loopRateScenario: "8000/2", gyroHealthScenario: "ok" } as never);
  await mock.connect({ path: "mock://bobflight", baudRate: 115200 } as never);
  const gate = new CommandGate(() => 1);
  const host = {
    getConnectionStatus: () => mock.getConnectionStatus(),
    sendCommand: async (cmd: CliCommand) => {
      const reply = await gate.run(() => mock.sendCommand(cmd));
      if (cmd !== "status" || typeof reply !== "string") return reply;
      if (gyroType === null) return reply;
      return reply.replace(/(gyro_bind: [^\r\n]*\r\n)/, `$1gyro_type: ${gyroType}\r\n`);
    },
    saveSettings: () => gate.run(() => mock.saveSettings()),
    restoreDefaults: () => gate.run(() => mock.restoreDefaults()),
  };
  (globalThis as Record<string, unknown>).__setupTestHost = {
    host, connectionStatus: "connected", getConnectionStatus: () => mock.getConnectionStatus(),
    version: "BobFlight test", status: null,
    refreshStatus: async () => {}, pollAfterConnect: async () => {}, setLastError: () => {}, postFlashGate: false,
  };
  const root: Root = createRoot(container as never);
  flushSync(() => root.render(<SetupPage />));
  return { mock, root };
}
let passed = 0;
for (const [sent, want] of [["MPU6000", "MPU6000"], ["BMI270", "BMI270"], ["ICM42688", "ICM42688"], ["unknown", "unknown"], ["FUTURECHIP", "unknown"], [null, "unknown"]] as const) {
  const { mock, root } = await rig(sent);
  const ok = await waitFor(() => (cell() ?? "").startsWith(want) && (sent !== null || cell() === "unknown"), 3000);
  assert.ok(ok, `Setup gyro_type for ${sent}: got ${cell()}`);
  assert.equal(cell(), want, `Setup gyro_type for ${sent}`);
  root.unmount(); await mock.disconnect();
  passed++; console.log(`PASS Setup gyro_type ${sent ?? "(older firmware, key missing)"} -> ${want}`);
}
console.log(`PASS Setup detected gyro render: ${passed} cases`);
