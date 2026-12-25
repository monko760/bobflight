/* Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  parseProfileReply,
  PROFILE_NUMBERS,
  scopeHasProfiles,
  type BobFlightHost,
  type CliCommand,
  type ProfileNumber,
  type ProfileSelector as SelectorKey,
  type StorageSnapshot,
} from "../protocol";

/**
 * P2 PID / rate profile selector, at the top of the PID and Rates pages.
 *
 * Live only when the `storage` snapshot advertises `profiles`. The page passes a snapshot
 * read from the board connected now, never one kept from the board before it, so
 * firmware without profiles gets no `pid_profile` / `rate_profile` command at all,
 * also when the board is swapped while the page stays open. A switch sends one `set`,
 * then the page re-reads every value from the controller.
 */
export const PROFILES_REQUIRED_TEXT = "Requires newer firmware";

const COPY: Record<SelectorKey, { label: string; holds: string }> = {
  pid_profile: {
    label: "PID profile",
    holds: "Each PID profile has its own P/I/D, D-term low-pass (Filters tab), feedforward, TPA and I-term relax. Min throttle and AirMode are shared.",
  },
  rate_profile: {
    label: "Rate profile",
    holds: "Each rate profile has its own center sensitivity, max rate and expo for all three axes.",
  },
};

export interface ProfileSelectorProps {
  selector: SelectorKey;
  /** `storage` snapshot of the board connected now; null while loading or unreadable. */
  storage: StorageSnapshot | null;
  /** The page shows controller values (not loading, not failed). */
  ready: boolean;
  /** Demo memory or local preview: no controller to switch. */
  local?: boolean;
  host: BobFlightHost;
  connectionStatus: string;
  postFlashGate?: boolean;
  /** Live `status` says armed (the storage snapshot may be older). */
  armed?: boolean;
  /** Another read, save or switch on this page is running. */
  busy: boolean;
  /** True from the `set` until the page has re-read its values: the page must not save meanwhile. */
  onSwitchingChange: (switching: boolean) => void;
  /** Re-read all values of this page. */
  onReload: () => Promise<unknown>;
  /** The controller confirmed a different profile (RAM only until Save). */
  onSwitched?: (profile: ProfileNumber) => void;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function ProfileSelector({ selector, storage, ready, local = false, host, connectionStatus, postFlashGate = false, armed = false, busy, onSwitchingChange, onReload, onSwitched }: ProfileSelectorProps) {
  const { label, holds } = COPY[selector];
  const connected = connectionStatus === "connected";
  const live = connected && !local ? storage : null;
  const supported = !!live && scopeHasProfiles(live.scope);
  const [active, setActive] = useState<ProfileNumber | null>(null);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const lock = useRef(false);
  const epoch = useRef(0);

  const read = useCallback(async () => {
    const token = ++epoch.current;
    setActive(null);
    if (!supported || postFlashGate) return;
    try {
      const raw = await host.sendCommand(`get ${selector}` as CliCommand);
      if (token !== epoch.current) return;
      const n = parseProfileReply(raw, selector, "get");
      if (n === null) throw new Error(`get ${selector} failed: ${JSON.stringify(raw.trim())}`);
      setActive(n);
    } catch (e) {
      if (token === epoch.current) setError(errorText(e));
    }
  }, [host, selector, supported, postFlashGate]);
  // Every page load brings a new snapshot, so a reload or a restored backup is re-read here too.
  useEffect(() => { void read(); return () => { epoch.current++; }; }, [read, live]);
  useEffect(() => { setError(""); setMessage(""); }, [host, connectionStatus]);

  const blockedText = !supported || !live ? ""
    : postFlashGate ? "Verify the controller after flashing before switching profiles."
    : armed || live.armed ? "Disarm to switch profiles."
    : live.benchActive || live.calibrationActive ? "Finish motor tests or calibration before switching profiles."
    : "";
  const disabled = !ready || !supported || active === null || busy || switching || !!blockedText;

  async function change(value: string) {
    const next = PROFILE_NUMBERS.find((n) => String(n) === value);
    if (!next || next === active || disabled || lock.current) return;
    lock.current = true;
    setSwitching(true);
    onSwitchingChange(true);
    setError("");
    setMessage("");
    let reread = true;
    try {
      const raw = await host.sendCommand(`set ${selector} ${next}` as CliCommand);
      if (parseProfileReply(raw, selector, "set") !== next) {
        // A refusal changes nothing on the controller, so the values and edits on the page stay.
        reread = !/^set failed\b/.test(raw.trim());
        throw new Error(raw.trim() || `set ${selector} ${next}: no reply`);
      }
      setMessage(`${label} ${next} is active on the controller. It is not saved yet: press Save to keep it after a reboot.`);
      onSwitched?.(next);
    } catch (e) {
      setError(`${label} was not switched: ${errorText(e)}`);
    } finally {
      try { if (reread) await onReload(); } catch { /* the page shows its own read error */ }
      lock.current = false;
      setSwitching(false);
      onSwitchingChange(false);
    }
  }

  const id = selector.replace("_", "-");
  return (
    <div className="status-card" data-testid={`${id}-selector`} style={{ marginBottom: "1rem" }}>
      <label htmlFor={selector}>{label}</label>{" "}
      <select id={selector} aria-label={label} value={active === null ? "" : String(active)} disabled={disabled} onChange={(e) => void change(e.target.value)}>
        {active === null && <option value="">—</option>}
        {PROFILE_NUMBERS.map((n) => <option key={n} value={String(n)}>{n}</option>)}
      </select>
      {switching && <span role="status"> Switching…</span>}
      {local && <p className="muted">Profiles need a connected controller.</p>}
      {!local && ready && connected && !!live && !supported && <p className="muted" role="note" data-testid={`${id}-unsupported`}>{PROFILES_REQUIRED_TEXT}</p>}
      {supported && <p className="muted">{holds} Switching applies at once and replaces unsaved edits on this page.</p>}
      {blockedText && <p className="muted" data-testid={`${id}-blocked`}>{blockedText}</p>}
      {error && <p className="fail" role="alert" data-testid={`${id}-error`}>{error}</p>}
      {message && !error && <p className="muted" role="status" data-testid={`${id}-message`}>{message}</p>}
    </div>
  );
}
