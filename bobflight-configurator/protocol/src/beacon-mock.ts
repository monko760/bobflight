/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * Mock FW for the N8 DShot beacon settings and `beacon test` (same wire as
 * drivers/beacon_cli.h).
 *   get dshot_beacon_tone|dshot_beacon_rx_lost|dshot_beacon_rx_set -> <key>=<n>
 *   set refused while armed: "set failed: armed"; bad value: "set failed".
 *   beacon test [1..5] -> "ok: beacon tone <n>" or "error: armed" |
 *   "error: motor_test_active" | "error: beacon_disabled" |
 *   "error: beacon_cooldown" | "error: invalid_tone".
 * The mock mirrors the FW only to produce FW-identical replies.
 */
import { beaconExportValueValid } from "./storage";

export interface BeaconMockValues { dshot_beacon_tone: string; dshot_beacon_rx_lost: string; dshot_beacon_rx_set: string }
const DEFAULTS: BeaconMockValues = { dshot_beacon_tone: "0", dshot_beacon_rx_lost: "0", dshot_beacon_rx_set: "0" };

export class MockBeaconSettings {
  private v: BeaconMockValues = { ...DEFAULTS };
  private lastBeaconMs: number | null = null;
  constructor(private readonly now: () => number = () => Date.now()) {}
  snapshot(): BeaconMockValues { return { ...this.v }; }
  isDefault(key: keyof BeaconMockValues): boolean { return Number(this.v[key]) === 0; }
  exportValue(key: keyof BeaconMockValues): string { return String(Number(this.v[key])); }
  handle(line: string, armed: boolean, benchActive = false): string | null {
    const g = /^get (dshot_beacon_[a-z_]+)$/.exec(line);
    if (g) {
      const k = g[1] as keyof BeaconMockValues;
      if (!(k in this.v)) return "unknown key\r\n";
      return k + "=" + this.v[k] + "\r\n";
    }
    if (/^set dshot_beacon_/.test(line)) {
      if (armed) return "set failed: armed\r\n";
      const m = /^set (dshot_beacon_[a-z_]+)(?: (.*))?$/.exec(line);
      if (!m || m[2] === undefined || m[2].trim() === "") return "set failed\r\n";
      const k = m[1] as keyof BeaconMockValues;
      const value = m[2].trim();
      if (!(k in this.v) || !beaconExportValueValid(k, value)) return "set failed\r\n";
      this.v[k] = value;
      return "ok " + k + "=" + value + "\r\n";
    }
    if (line !== "beacon" && !line.startsWith("beacon ")) return null;
    let tone = 0;
    if (line !== "beacon test") {
      const m = /^beacon test (\S+)$/.exec(line);
      if (!m || !/^[1-5]$/.test(m[1])) return armed ? "error: armed\r\n" : "error: invalid_tone\r\n";
      tone = Number(m[1]);
    }
    if (armed) return "error: armed\r\n";
    if (benchActive) return "error: motor_test_active\r\n";
    if (tone === 0) tone = Number(this.v.dshot_beacon_tone);
    if (tone < 1 || tone > 5) return "error: beacon_disabled\r\n";
    const now = this.now();
    if (this.lastBeaconMs !== null && now - this.lastBeaconMs < 1000) return "error: beacon_cooldown\r\n";
    this.lastBeaconMs = now;
    return "ok: beacon tone " + tone + "\r\n";
  }
}
