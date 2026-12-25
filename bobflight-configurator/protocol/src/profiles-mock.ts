/* Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0 */
/**
 * Mock FW for the P2 PID and rate profiles (same wire as drivers/profiles_cli.h and the
 * profile blocks of storage_cli.h). The owner keeps the live (active) values; this class
 * keeps the profiles that are not active and swaps values on a switch.
 *   get pid_profile | rate_profile     -> <key>=<1|2|3>
 *   set pid_profile | rate_profile <n> -> ok <key>=<n>; refused while armed / in a motor test; "set failed" for any other value
 */
import {
  PID_PROFILE_KEYS,
  PROFILE_NUMBERS,
  RATE_PROFILE_KEYS,
  type ProfileNumber,
  type ProfileSelector,
} from "./storage";

export interface MockProfileValues {
  read(key: string): number;
  write(key: string, value: number): void;
  defaultValue(key: string): number;
  /** Value token as the firmware prints it. */
  format(key: string, value: number): string;
}

const KEYS: Record<ProfileSelector, readonly string[]> = { pid_profile: PID_PROFILE_KEYS, rate_profile: RATE_PROFILE_KEYS };

export class MockProfiles {
  private active: Record<ProfileSelector, ProfileNumber> = { pid_profile: 1, rate_profile: 1 };
  private stored = new Map<string, number>();
  constructor(private readonly live: MockProfileValues) {}

  /** Profiles 2 and 3 back to defaults, profile 1 active. The owner resets the live values. */
  reset(): void {
    this.active = { pid_profile: 1, rate_profile: 1 };
    this.stored.clear();
  }

  current(selector: ProfileSelector): ProfileNumber { return this.active[selector]; }

  value(selector: ProfileSelector, profile: ProfileNumber, key: string): number {
    if (profile === this.active[selector]) return this.live.read(key);
    return this.stored.get(`${selector} ${profile} ${key}`) ?? this.live.defaultValue(key);
  }

  select(selector: ProfileSelector, profile: ProfileNumber): void {
    const from = this.active[selector];
    if (from === profile) return;
    for (const key of KEYS[selector]) {
      const next = this.value(selector, profile, key);
      this.stored.set(`${selector} ${from} ${key}`, this.live.read(key));
      this.live.write(key, next);
    }
    this.active[selector] = profile;
  }

  handle(line: string, armed: boolean, benchActive = false): string | null {
    const g = /^get (pid_profile|rate_profile)$/.exec(line);
    if (g) return `${g[1]}=${this.active[g[1] as ProfileSelector]}\r\n`;
    const s = /^set (pid_profile|rate_profile)(?:\s+(.*))?$/.exec(line);
    if (!s) return null;
    if (armed) return "set failed: armed\r\n";
    if (benchActive) return "set failed: finish motor tests/calibration first\r\n";
    if (!/^[123]$/.test(s[2] ?? "")) return "set failed\r\n";
    this.select(s[1] as ProfileSelector, Number(s[2]) as ProfileNumber);
    return `ok ${s[1]}=${s[2]}\r\n`;
  }

  /** The export's profile blocks: dump = every value of all six profiles; diff = non-default values only. The active selector comes last. */
  exportLines(full: boolean): string[] {
    const out: string[] = [];
    for (const selector of ["pid_profile", "rate_profile"] as const) {
      const blocks = PROFILE_NUMBERS.map((profile) => ({
        profile,
        rows: KEYS[selector]
          .map((key) => ({ key, value: this.value(selector, profile, key) }))
          .filter(({ key, value }) => full || Math.fround(value) !== Math.fround(this.live.defaultValue(key)))
          .map(({ key, value }) => `set ${key} ${this.live.format(key, value)}`),
      })).filter((b) => b.rows.length > 0);
      // As the firmware: no selector line at all when only profile 1 is tuned and it is active.
      const selectors = full || this.active[selector] !== 1 || blocks.some((b) => b.profile !== 1);
      let at = 0;
      for (const { profile, rows } of blocks) {
        if (selectors) out.push(`set ${selector} ${profile}`);
        at = profile;
        out.push(...rows);
      }
      if (selectors && at !== this.active[selector]) out.push(`set ${selector} ${this.active[selector]}`);
    }
    return out;
  }
}
