// Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useRef, useState } from "react";
import { storageSnapshotFromRaw } from "../tuning/saveHonesty";
import type { BobFlightHost } from "../protocol";
import {
  canSaveStorage,
  scopeHasPidExtras,
  validatePidExtrasValue,
  PID_EXTRAS_KEYS,
  type CliCommand,
  type PidExtrasKey,
  type StorageSnapshot,
} from "../protocol";

/**
 * N12 PID extras section on the PID tab (Feedforward, TPA, I-term relax).
 * Live only when the connected firmware advertises `pid_extras` in its `storage` scope
 * (N12, schema 14 append-only, layout 340 -> 356). The seven `get` keys are never sent to
 * older firmware. Pre-N12 firmware sees the section honestly disabled.
 * Own verified Save (set changed keys, save, read back) so the PID Save is unchanged;
 * refreshStatus() runs only after a verified Save (F2).
 */

export const PID_EXTRAS_REQUIRED_TEXT =
  "Requires newer firmware with PID extras (storage scope pid_extras). PID, AirMode, Min throttle and Angle & Horizon keep working on this firmware.";
export const PID_EXTRAS_DEFAULTS_NOTE =
  "defaults pid resets the inner-loop P/I/D gains (plus Min throttle and AirMode) only, not PID extras.";

type Draft = Record<PidExtrasKey, string>;

export const PID_EXTRAS_FIELDS: readonly { key: PidExtrasKey; label: string; min: number; max: number; step: string; integer: boolean }[] = [
  { key: "pid_roll_f", label: "Roll feedforward (0..0.02): gain on the filtered roll setpoint derivative; 0 = off", min: 0, max: 0.02, step: "0.001", integer: false },
  { key: "pid_pitch_f", label: "Pitch feedforward (0..0.02): gain on the filtered pitch setpoint derivative; 0 = off", min: 0, max: 0.02, step: "0.001", integer: false },
  { key: "pid_yaw_f", label: "Yaw feedforward (0..0.02): gain on the filtered yaw setpoint derivative; 0 = off", min: 0, max: 0.02, step: "0.001", integer: false },
  { key: "tpa_rate", label: "TPA rate (0..75 %): P/D reduction at full throttle; 0 = off", min: 0, max: 75, step: "1", integer: true },
  { key: "tpa_breakpoint", label: "TPA breakpoint (20..95 %): throttle where TPA starts", min: 20, max: 95, step: "1", integer: true },
  { key: "iterm_relax_cutoff_hz", label: "I-term relax cutoff (5..50 Hz): setpoint low-pass for the relax detector", min: 5, max: 50, step: "1", integer: true },
];

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const firstLine = (raw: string) => raw.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";

/** Strict client-side text check: plain decimal, whole number for the integer keys, in range. */
export function pidExtrasDraftValid(key: PidExtrasKey, text: string): boolean {
  const t = text.trim();
  if (key === "iterm_relax") return t === "0" || t === "1";
  const field = PID_EXTRAS_FIELDS.find((f) => f.key === key)!;
  if (field.integer ? !/^\d+$/.test(t) : !/^(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(t)) return false;
  return validatePidExtrasValue(key, Number(t));
}

function parseGet(raw: string, key: PidExtrasKey): string {
  const line = firstLine(raw);
  if (!line.startsWith(key + "=")) throw new Error("get " + key + " failed: " + JSON.stringify(raw.trim()));
  const v = line.slice(key.length + 1);
  if (!validatePidExtrasValue(key, Number(v)) || v.trim() === "") throw new Error("get " + key + " returned an invalid value: " + JSON.stringify(v));
  return v;
}

const sameValue = (a: string, b: string) => Math.fround(Number(a)) === Math.fround(Number(b));

export interface PidExtrasSectionProps {
  storage: StorageSnapshot | null;
  ready: boolean;
  usingFallback: boolean;
  /** Passed from PidPage so test harnesses that stub PidPage useHost cover this section too. */
  host: BobFlightHost;
  connectionStatus: string;
  postFlashGate?: boolean;
  refreshStatus?: () => Promise<unknown>;
  /** P2: true while this section's Save runs, so the PID profile is not switched between its writes. */
  onBusyChange?: (saving: boolean) => void;
}

export function PidExtrasSection({ storage, ready, usingFallback, host, connectionStatus, postFlashGate, refreshStatus, onBusyChange }: PidExtrasSectionProps) {
  const supported = !!storage && scopeHasPidExtras(storage.scope);
  const [loaded, setLoaded] = useState<Draft | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [blocked, setBlocked] = useState(false);
  const epoch = useRef(0);
  const saveLock = useRef(false);
  const prevConnection = useRef(connectionStatus);
  /** P1: set synchronously during the render where the link comes back, so the load
   * effect that follows a reconnect already re-checks the live storage scope. After a
   * reconnect the PID page keeps its previous storage snapshot, which may still
   * advertise pid_extras from the board connected before. */
  const recheckScope = useRef(false);
  if (prevConnection.current !== connectionStatus) {
    if (connectionStatus === "connected" && prevConnection.current !== "connected") recheckScope.current = true;
    prevConnection.current = connectionStatus;
  }
  const [liveUnsupported, setLiveUnsupported] = useState(false);
  useEffect(() => { recheckScope.current = false; setLiveUnsupported(false); }, [storage]);

  const readAll = useCallback(async (): Promise<Draft> => {
    const next = {} as Draft;
    for (const k of PID_EXTRAS_KEYS) next[k] = parseGet(await host.sendCommand(("get " + k) as CliCommand), k);
    return next;
  }, [host]);

  const load = useCallback(async () => {
    const token = ++epoch.current;
    setLoaded(null); setDraft(null); setError(""); setBlocked(false);
    if (!supported || usingFallback || connectionStatus !== "connected") return;
    setBusy(true);
    try {
      if (recheckScope.current) {
        let live: StorageSnapshot | null = null;
        try { live = storageSnapshotFromRaw(await host.sendCommand("storage")); } catch { live = null; }
        if (token !== epoch.current) return;
        if (!live || !scopeHasPidExtras(live.scope)) {
          // Swapped to pre-N12 firmware (or scope unreadable): send no N12 get.
          setLiveUnsupported(true);
          return;
        }
        setLiveUnsupported(false);
      }
      const next = await readAll();
      if (token !== epoch.current) return;
      setLoaded(next); setDraft({ ...next });
    } catch (e) {
      if (token === epoch.current) setError(errorText(e));
    } finally {
      if (token === epoch.current) setBusy(false);
    }
  }, [supported, usingFallback, connectionStatus, readAll]);
  // Re-read when the PID page re-reads (storage snapshot identity changes on every page load).
  useEffect(() => { setMessage(""); void load(); return () => { epoch.current++; }; }, [load, storage]);

  if (!ready) return null;

  if (!supported || usingFallback || liveUnsupported) {
    return (
      <fieldset className="tuning-axis" data-testid="pid-extras-unsupported" disabled>
        <legend>PID extras</legend>
        <p className="muted" role="note">{PID_EXTRAS_REQUIRED_TEXT}</p>
      </fieldset>
    );
  }

  const connected = connectionStatus === "connected";
  const draftOk = !!draft && PID_EXTRAS_KEYS.every((k) => pidExtrasDraftValid(k, draft[k]));
  const dirty = !!draft && !!loaded && PID_EXTRAS_KEYS.some((k) => !sameValue(draft[k], loaded[k]) || (draft[k].trim() !== loaded[k] && !pidExtrasDraftValid(k, draft[k])));
  const canSave = !!draft && !!loaded && draftOk && dirty && !busy && !blocked && !postFlashGate
    && canSaveStorage(storage, connected, busy);

  function update(key: PidExtrasKey, raw: string) {
    setDraft((prev) => (prev ? { ...prev, [key]: raw } : prev));
    setMessage(""); setError("");
  }

  async function onSave() {
    if (!canSave || !draft || !loaded || saveLock.current) return;
    saveLock.current = true;
    const token = epoch.current;
    setBusy(true); setError(""); setMessage("");
    onBusyChange?.(true);
    let sent = 0;
    try {
      for (const k of PID_EXTRAS_KEYS) {
        if (sameValue(draft[k], loaded[k])) continue;
        const v = draft[k].trim();
        sent += 1;
        const reply = firstLine(await host.sendCommand(("set " + k + " " + v) as CliCommand));
        if (!reply.startsWith("ok " + k + "=")) throw new Error(reply || "set " + k + " failed");
      }
      sent += 1;
      const saved = firstLine(await host.sendCommand("save"));
      if (!/^saved\b/.test(saved) || !/verified/.test(saved)) throw new Error(saved || "save failed");
      const next = await readAll();
      for (const k of PID_EXTRAS_KEYS) {
        if (!sameValue(next[k], draft[k])) throw new Error("Readback mismatch: " + k);
      }
      if (token !== epoch.current) return;
      setLoaded(next); setDraft({ ...next });
      setMessage("PID extras saved to controller flash and verified.");
      void refreshStatus?.().catch(() => {}); // F2: re-read status after a verified Save (settings_ok)
    } catch (e) {
      if (token === epoch.current) {
        if (sent > 0) setBlocked(true);
        setError(errorText(e) + (sent > 0 ? ". Some values may already be applied. Reload before retrying." : ""));
      }
    } finally {
      saveLock.current = false;
      onBusyChange?.(false);
      if (token === epoch.current) setBusy(false);
    }
  }

  return (
    <fieldset className="tuning-axis" data-testid="pid-extras">
      <legend>PID extras</legend>
      <p className="muted">Feedforward on setpoint changes, throttle PID attenuation (TPA) and roll/pitch I-term relax. Defaults (0 / 0 / 65 / off / 15) fly exactly like firmware without PID extras. {PID_EXTRAS_DEFAULTS_NOTE}</p>
      {!loaded && !error && <p className="muted">Loading PID extras settings…</p>}
      <fieldset disabled={!loaded || busy} style={{ border: 0, padding: 0 }}>
        <div className="tuning-grid">
          <div className="tuning-field">
            <label htmlFor="iterm_relax">
              <input
                id="iterm_relax"
                aria-label="iterm_relax"
                type="checkbox"
                checked={draft ? draft.iterm_relax.trim() === "1" : false}
                onChange={(e) => update("iterm_relax", e.target.checked ? "1" : "0")}
              />{" "}
              I-term relax (roll/pitch): reduce I accumulation during fast setpoint changes
            </label>
          </div>
          {PID_EXTRAS_FIELDS.map((f) => {
            const value = draft ? draft[f.key] : "";
            const invalid = !!draft && !pidExtrasDraftValid(f.key, value);
            return (
              <div key={f.key} className="tuning-field">
                <label htmlFor={f.key}>{f.label}</label>
                <input
                  id={f.key}
                  aria-label={f.key}
                  type="number"
                  min={f.min}
                  max={f.max}
                  step={f.step}
                  value={value}
                  aria-invalid={invalid ? true : undefined}
                  onChange={(e) => update(f.key, e.target.value)}
                />
              </div>
            );
          })}
        </div>
      </fieldset>
      {draft && !draftOk && <p className="fail" data-testid="pid-extras-invalid">Enter pid_*_f within 0..0.02 and whole numbers within range for TPA and I-term relax.</p>}
      {storage?.armed && <p className="muted">Disarm to change PID extras settings.</p>}
      <div className="row" style={{ marginTop: "0.5rem" }}>
        <button type="button" className="primary" disabled={!canSave} onClick={() => void onSave()}>Save PID extras</button>
        <button type="button" disabled={busy} onClick={() => { setMessage(""); void load(); }}>Reload PID extras</button>
      </div>
      {error && <p className="fail" data-testid="pid-extras-error">{error}</p>}
      {message && <p className="muted" data-testid="pid-extras-message">{message}</p>}
    </fieldset>
  );
}
