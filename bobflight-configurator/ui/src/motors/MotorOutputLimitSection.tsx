/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * P5 motor output limit on the Motors tab.
 * motor_output_limit is an integer 25..100 (default 100) owned by the active PID profile.
 * Live only when storage advertises motor_output_limit. Pre-P5 firmware sees this
 * section disabled ("Requires newer firmware") and no motor_output_limit command is sent,
 * including after a reconnect or a board swap in either direction.
 * The active PID profile is shown only when the scope also advertises profiles.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { storageSnapshotFromRaw } from "../tuning/saveHonesty";
import {
  canSaveStorage,
  scopeHasMotorOutputLimit,
  scopeHasProfiles,
  motorOutputLimitExportValueValid,
  type BobFlightHost,
  type CliCommand,
  type StorageSnapshot,
} from "../protocol";

export const MOTOR_OUTPUT_LIMIT_REQUIRED_TEXT =
  "Requires newer firmware with motor output limit (storage scope motor_output_limit). Motor tests and motor direction keep working on this firmware.";

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const firstLine = (raw: string) => raw.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";

export interface MotorOutputLimitSectionProps {
  host: BobFlightHost;
  ready: boolean;
  connectionStatus: string;
  postFlashGate?: boolean;
  /** Reason the Motors tab is busy (bench test, motor_direction, motor_poles, storage action) or null. */
  lock?: string | null;
  /** Bumped after a StoragePanel restore or save. */
  revision?: number;
  onBusyChange?: (busy: boolean) => void;
}

export function MotorOutputLimitSection({ host, ready, connectionStatus, postFlashGate, lock, revision = 0, onBusyChange }: MotorOutputLimitSectionProps) {
  const [storage, setStorage] = useState<StorageSnapshot | null>(null);
  const [profile, setProfile] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [unsupported, setUnsupported] = useState(false);
  const epoch = useRef(0);
  const saveLock = useRef(false);

  const load = useCallback(async () => {
    const token = ++epoch.current;
    setLoaded(null); setDraft(""); setError(""); setMessage(""); setProfile(null); setUnsupported(false);
    if (!ready || connectionStatus !== "connected") { setStorage(null); return; }
    setBusy(true);
    try {
      let live: StorageSnapshot | null = null;
      try { live = storageSnapshotFromRaw(await host.sendCommand("storage" as CliCommand)); } catch { live = null; }
      if (token !== epoch.current) return;
      setStorage(live);
      if (!live || !scopeHasMotorOutputLimit(live.scope)) {
        setUnsupported(true);
        return;
      }
      if (scopeHasProfiles(live.scope)) {
        const pr = firstLine(await host.sendCommand("get pid_profile" as CliCommand));
        if (token !== epoch.current) return;
        const m = /^pid_profile=([123])$/.exec(pr);
        setProfile(m ? m[1] : null);
      }
      const line = firstLine(await host.sendCommand("get motor_output_limit" as CliCommand));
      if (token !== epoch.current) return;
      if (!line.startsWith("motor_output_limit=")) throw new Error("get motor_output_limit failed: " + JSON.stringify(line));
      const v = line.slice("motor_output_limit=".length);
      if (!motorOutputLimitExportValueValid(v)) throw new Error("get motor_output_limit returned an invalid value: " + JSON.stringify(v));
      setLoaded(v); setDraft(v);
    } catch (e) {
      if (token === epoch.current) setError(errorText(e));
    } finally {
      if (token === epoch.current) setBusy(false);
    }
  }, [host, ready, connectionStatus, revision]);

  useEffect(() => { void load(); return () => { epoch.current++; }; }, [load]);

  if (!ready) return null;

  if (unsupported || (storage && !scopeHasMotorOutputLimit(storage.scope))) {
    return (
      <section className="motor-option-panel" data-testid="motor-output-limit-unsupported">
        <h3>Motor Output Limit</h3>
        <p className="muted" role="note">{MOTOR_OUTPUT_LIMIT_REQUIRED_TEXT}</p>
      </section>
    );
  }

  const connected = connectionStatus === "connected";
  const draftOk = motorOutputLimitExportValueValid(draft.trim());
  const dirty = loaded !== null && draft.trim() !== loaded;
  const locked = !!lock;
  const canSave = loaded !== null && draftOk && dirty && !busy && !locked && !postFlashGate && canSaveStorage(storage, connected, busy);

  async function onSave() {
    if (!canSave || loaded === null || saveLock.current) return;
    saveLock.current = true;
    const token = epoch.current;
    const v = draft.trim();
    setBusy(true); setError(""); setMessage("");
    onBusyChange?.(true);
    let sent = 0;
    try {
      sent += 1;
      const reply = firstLine(await host.sendCommand(("set motor_output_limit " + v) as CliCommand));
      if (!reply.startsWith("ok motor_output_limit=")) throw new Error(reply || "set motor_output_limit failed");
      sent += 1;
      const saved = firstLine(await host.sendCommand("save" as CliCommand));
      if (!/^saved\b/.test(saved) || !/verified/.test(saved)) throw new Error(saved || "save failed");
      const back = firstLine(await host.sendCommand("get motor_output_limit" as CliCommand));
      if (back !== "motor_output_limit=" + v) throw new Error("Readback mismatch: motor_output_limit");
      if (token !== epoch.current) return;
      setLoaded(v); setDraft(v);
      setMessage("Motor output limit saved to controller flash and verified.");
    } catch (e) {
      if (token === epoch.current) setError(errorText(e) + (sent > 0 ? ". Some values may already be applied. Reload before retrying." : ""));
    } finally {
      saveLock.current = false;
      onBusyChange?.(false);
      if (token === epoch.current) setBusy(false);
    }
  }

  return (
    <section className="motor-option-panel" data-testid="motor-output-limit">
      <h3>Motor Output Limit</h3>
      <p className="muted">Scales armed flight motor output and caps every motor at this percentage, including failsafe hold and land. 100% leaves output unchanged. Disarmed, drop and bench motor tests are not changed by this limit.</p>
      {profile && <p data-testid="motor-output-limit-profile">Applies to active <strong>PID Profile {profile}</strong>.</p>}
      {!loaded && !error && connected && <p className="muted">Loading motor output limit…</p>}
      <label htmlFor="motor_output_limit">Motor output limit (25..100 %)</label>
      <div className="row">
        <input id="motor_output_limit" aria-label="motor_output_limit" type="text" inputMode="numeric" value={draft}
          disabled={loaded === null || busy || locked}
          aria-invalid={loaded !== null && !draftOk ? true : undefined}
          onChange={(e) => { setDraft(e.target.value); setMessage(""); setError(""); }} />
        <button type="button" className="primary" disabled={!canSave} onClick={() => void onSave()}>Save Motor Output Limit</button>
        <button type="button" disabled={busy || !connected} onClick={() => void load()}>Reload Motor Output Limit</button>
      </div>
      {loaded !== null && !draftOk && <p className="fail" data-testid="motor-output-limit-invalid">Enter a whole number from 25 to 100.</p>}
      {lock && <p className="muted" data-testid="motor-output-limit-lock">{lock}</p>}
      {storage?.armed && <p className="muted">Disarm to change the motor output limit.</p>}
      {error && <p className="fail" data-testid="motor-output-limit-error">{error}</p>}
      {message && <p className="muted" data-testid="motor-output-limit-message">{message}</p>}
    </section>
  );
}
