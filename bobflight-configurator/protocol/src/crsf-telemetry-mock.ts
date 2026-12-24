/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * Mock FW for the N9 CRSF telemetry setting (same wire as drivers/telemetry_cli.h).
 *   get crsf_telemetry       -> crsf_telemetry=<0|1>   (default 1)
 *   set crsf_telemetry 0|1   -> ok crsf_telemetry=<0|1> | set failed (strict: exactly 0 or 1)
 *   refused while armed: "set failed: armed"; bench/calibration: the bench refusal.
 */
import { crsfTelemetryExportValueValid } from "./storage";

export class MockCrsfTelemetry {
  private enabled = true;
  private frames = 0;
  private errors = 0;
  value(): "0" | "1" { return this.enabled ? "1" : "0"; }
  isDefault(): boolean { return this.enabled; }
  reset(): void { this.enabled = true; this.frames = 0; this.errors = 0; }
  /** Additive `receiver` report lines (N9). */
  receiverLines(): string[] {
    return [`telemetry_enabled: ${this.value()}`, `telemetry_tx_frames: ${this.frames}`, `telemetry_tx_errors: ${this.errors}`];
  }
  handle(line: string, armed: boolean, benchActive = false): string | null {
    if (line === "get crsf_telemetry") return "crsf_telemetry=" + this.value() + "\r\n";
    if (!/^set crsf_telemetry(?:\s|$)/.test(line) && line !== "set crsf_telemetry") return null;
    if (armed) return "set failed: armed\r\n";
    if (benchActive) return "set failed: finish motor tests/calibration first\r\n";
    const m = /^set crsf_telemetry (\S+)$/.exec(line);
    if (!m || !crsfTelemetryExportValueValid(m[1])) return "set failed\r\n";
    this.enabled = m[1] === "1";
    return "ok crsf_telemetry=" + this.value() + "\r\n";
  }
}
