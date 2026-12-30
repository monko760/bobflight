/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Line-oriented USB CDC framing for BobFlight CLI.
 * FW: commands ended by LF or CR; replies use CRLF; trim leading/trailing spaces.
 */

// Diagnostic labels only. Never reflect arbitrary collector markers or reply text.
const REPORT_NAMES = new Map([
  ["sensors_end: 1", "sensors"], ["storage_end: 1", "storage"],
  ["calibration_end: 1", "calibration"], ["barometer_end: 1", "barometer"],
  ["ports_end: 1", "ports"], ["modes_end: 1", "modes"],
  ["timing_end: 1", "timing"], ["timing_profile_end: 1", "timing profile"],
  ["flash_info_end: 1", "flash information"], ["loop_rate_end: 1", "loop rate"],
  ["pid_diag_end: 1", "PID diagnostics"], ["mixer_end: 1", "mixer"],
  ["sd_data_end: 1", "SD data"], ["sd_end: 1", "SD"],
  ["blackbox_end: 1", "Blackbox"], ["# config_end: 1", "configuration"],
]);

export const DEFAULT_IDLE_MS = 40;
export const DEFAULT_TIMEOUT_MS = 2000;

/** Split incoming bytes into CRLF/LF/CR-delimited lines (without terminators). */
export class LineBuffer {
  private buf = "";

  push(chunk: string | Buffer): string[] {
    const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    this.buf += text;
    const lines: string[] = [];
    // Normalize: treat \r\n, \n, and lone \r as line ends (FW replies are \r\n).
    let i = 0;
    while (i < this.buf.length) {
      const c = this.buf[i];
      if (c === "\r") {
        lines.push(this.buf.slice(0, i));
        if (i + 1 < this.buf.length && this.buf[i + 1] === "\n") {
          this.buf = this.buf.slice(i + 2);
        } else {
          this.buf = this.buf.slice(i + 1);
        }
        i = 0;
        continue;
      }
      if (c === "\n") {
        lines.push(this.buf.slice(0, i));
        this.buf = this.buf.slice(i + 1);
        i = 0;
        continue;
      }
      i++;
    }
    return lines;
  }

  /** Incomplete trailing text (no line ending yet). */
  remainder(): string {
    return this.buf;
  }

  clear(): void {
    this.buf = "";
  }
}

/** Encode a CLI command for the wire (exact name + LF). */
export function encodeCommand(cmd: string): string {
  const trimmed = cmd.trim();
  return trimmed + "\n";
}

/**
 * Collect a response until quiet for idleMs or timeout.
 * Used by sendCommand(); does not parse content.
 */
export class ResponseCollector {
  private chunks: string[] = [];
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private hardTimer: ReturnType<typeof setTimeout> | null = null;
  private settled = false;
  private receivedChars = 0;
  private readonly resolve: (text: string) => void;
  private readonly reject: (err: Error) => void;
  private readonly idleMs: number;
  private readonly endMarker?: string;
  /** Optional early end: finish as soon as a complete line satisfies it (otherwise the idle rule applies). */
  private readonly endLine?: (line: string) => boolean;
  private readonly maxChars: number;

  constructor(
    resolve: (text: string) => void,
    reject: (err: Error) => void,
    opts: { idleMs?: number; timeoutMs?: number; endMarker?: string; endLine?: (line: string) => boolean; maxChars?: number } = {}
  ) {
    this.resolve = resolve;
    this.reject = reject;
    this.idleMs = opts.idleMs ?? DEFAULT_IDLE_MS;
    this.endMarker = opts.endMarker;
    this.endLine = opts.endLine;
    this.maxChars = opts.maxChars ?? 65536;
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.hardTimer = setTimeout(() => {
      this.finish(true);
    }, timeoutMs);
  }

  push(text: string): void {
    if (this.settled) return;
    // Bound retained input even if a device never sends the expected terminator.
    // The CLI protocol is ASCII; this is a conservative UTF-16 storage bound.
    if (text.length > this.maxChars - this.receivedChars) {
      this.cancel(new Error(`CLI response exceeds ${this.maxChars}-character limit`));
      return;
    }
    this.receivedChars += text.length;
    this.chunks.push(text);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.endMarker) {
      // Only sensor queries use explicit framing. Never return partial snapshots
      // merely because USB packets pause; leave all legacy/motor framing alone.
      const lines = this.chunks.join("").split(/\r\n|\n|\r/).slice(0, -1);
      if (lines.includes(this.endMarker) || (this.endMarker === "modes_end: 1" && lines.some(line => (line.startsWith("mode_range refused:") || line.startsWith("control_source refused:")))) || lines.some(line => /^unknown(?: — try help| command)?$/.test(line.trim()))) this.finish(false);
      return;
    }
    if (this.endLine) {
      const done = this.chunks.join("").split(/\r\n|\n|\r/).slice(0, -1);
      if (done.some((l) => this.endLine!(l))) { this.finish(false); return; }
    }
    this.idleTimer = setTimeout(() => this.finish(false), this.idleMs);
  }

  private finish(fromTimeout: boolean): void {
    if (this.settled) return;
    this.settled = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.hardTimer) clearTimeout(this.hardTimer);
    const text = this.chunks.join("");
    if (fromTimeout && (text.length === 0 || this.endMarker)) {
      // Report the expected frame without exposing command arguments or assuming a cause.
      const report = this.endMarker && REPORT_NAMES.get(this.endMarker);
      const observed = text.length === 0 ? " No text received before timeout." : " Text received before timeout.";
      const message = report
        ? "Incomplete " + report + " response: terminator missing (" + this.endMarker +
          "). Reconnect for a fresh report. Verify any pending changes before repeating an action." + observed
        : this.endMarker ? "Incomplete CLI response: terminator missing." + observed
        : "CLI command timed out with empty response";
      this.reject(new Error(message));
      return;
    }
    this.resolve(text);
  }

  cancel(err?: Error): void {
    if (this.settled) return;
    this.settled = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.hardTimer) clearTimeout(this.hardTimer);
    this.reject(err ?? new Error("response cancelled"));
  }
}
