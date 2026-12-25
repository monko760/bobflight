// Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useRef, useState } from "react";
import { storageSnapshotFromRaw } from "../tuning/saveHonesty";
import type { BobFlightHost } from "../protocol";
import {
  canSaveStorage,
  scopeHasAntigravityDmin,
  validateAntigravityDminValue,
  antigravityDminKeyIsFloat,
  ANTIGRAVITY_DMIN_KEYS,
  type AntigravityDminKey,
  type CliCommand,
  type StorageSnapshot,
} from "../protocol";

/**
 * P3 Anti-Gravity and D-Min section on the PID tab. All seven keys belong to the
 * active PID profile, so the section re-reads whenever the PID page re-reads
 * (profile switch, StoragePanel save/restore/defaults, reconnect).
 * Live only when the connected firmware advertises antigravity_dmin in its storage
 * scope. Pre-P3 firmware sees the section honestly disabled and no P3 command is sent,
 * including after a reconnect or board swap.
 */

export const ANTIGRAVITY_DMIN_REQUIRED_TEXT =
  "Requires newer firmware with Anti-Gravity and D-Min (storage scope antigravity_dmin). PID, profiles and PID extras keep working on this firmware.";

type Draft = Record<AntigravityDminKey, string>;

export const ANTIGRAVITY_DMIN_FIELDS: readonly { key: AntigravityDminKey; label: string; min: number; max: number; step: string }[] = [
  { key: "antigravity_gain", label: "Anti-Gravity gain (1..10): I-term boost during rapid throttle changes; 1 = off", min: 1, max: 10, step: "0.1" },
  { key: "antigravity_cutoff_hz", label: "Anti-Gravity cutoff (1..50 Hz): throttle baseline low-pass", min: 1, max: 50, step: "1" },
  { key: "d_min_roll", label: "D-Min roll (0..0.05): resting D gain; 0 = off (fixed D)", min: 0, max: 0.05, step: "0.0001" },
  { key: "d_min_pitch", label: "D-Min pitch (0..0.05): resting D gain; 0 = off (fixed D)", min: 0, max: 0.05, step: "0.0001" },
  { key: "d_min_yaw", label: "D-Min yaw (0..0.05): resting D gain; 0 = off (fixed D)", min: 0, max: 0.05, step: "0.0001" },
  { key: "d_min_gain", label: "D-Min gain (0..100): gyro/setpoint demand boost gain", min: 0, max: 100, step: "1" },
  { key: "d_min_advance", label: "D-Min advance (0..200): setpoint-derivative advance weighting", min: 0, max: 200, step: "1" },
];

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const firstLine = (raw: string) => raw.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";

/** Strict client-side text check: plain decimal (scientific notation allowed for floats), whole number for integer keys, in range. */
export function antigravityDminDraftValid(key: AntigravityDminKey, text: string): boolean {
  const t = text.trim();
  if (antigravityDminKeyIsFloat(key) ? !/^(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(t) : !/^\d+$/.test(t)) return false;
  return validateAntigravityDminValue(key, Number(t));
}

function parseGet(raw: string, key: AntigravityDminKey): string {
  const line = firstLine(raw);
  if (!line.startsWith(key + "=")) throw new Error("get " + key + " failed: " + JSON.stringify(raw.trim()));
  const v = line.slice(key.length + 1);
  if (!validateAntigravityDminValue(key, Number(v)) || v.trim() === "") throw new Error("get " + key + " returned an invalid value: " + JSON.stringify(v));
  return v;
}

const sameValue = (a: string, b: string) => Math.fround(Number(a)) === Math.fround(Number(b));

export interface AntigravityDminSectionProps {
  storage: StorageSnapshot | null;
  ready: boolean;
  usingFallback: boolean;
  host: BobFlightHost;
  connectionStatus: string;
  postFlashGate?: boolean;
  refreshStatus?: () => Promise<unknown>;
  onBusyChange?: (saving: boolean) => void;
}

export function AntigravityDminSection({ storage, ready, usingFallback, host, connectionStatus, postFlashGate, refreshStatus, onBusyChange }: AntigravityDminSectionProps) {
  const supported = !!storage && scopeHasAntigravityDmin(storage.scope);
  const [loaded, setLoaded] = useState<Draft | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [blocked, setBlocked] = useState(false);
  const epoch = useRef(0);
  const saveLock = useRef(false);
  const prevConnection = useRef(connectionStatus);
  const recheckScope = useRef(false);
  if (prevConnection.current !== connectionStatus) {
    if (connectionStatus === "connected" && prevConnection.current !== "connected") recheckScope.current = true;
    prevConnection.current = connectionStatus;
  }
  const [liveUnsupported, setLiveUnsupported] = useState(false);
  useEffect(() => { recheckScope.current = false; setLiveUnsupported(false); }, [storage]);

  const readAll = useCallback(async (): Promise<Draft> => {
    const next = {} as Draft;
    for (const k of ANTIGRAVITY_DMIN_KEYS) next[k] = parseGet(await host.sendCommand(("get " + k) as CliCommand), k);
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
        if (!live || !scopeHasAntigravityDmin(live.scope)) {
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
  useEffect(() => { setMessage(""); void load(); return () => { epoch.current++; }; }, [load, storage]);

  if (!ready) return null;

  if (!supported || usingFallback || liveUnsupported) {
    return (
      <fieldset className="tuning-axis" data-testid="antigravity-dmin-unsupported" disabled>
        <legend>Anti-Gravity &amp; D-Min</legend>
        <p className="muted" role="note">{ANTIGRAVITY_DMIN_REQUIRED_TEXT}</p>
      </fieldset>
    );
  }

  const connected = connectionStatus === "connected";
  const draftOk = !!draft && ANTIGRAVITY_DMIN_KEYS.every((k) => antigravityDminDraftValid(k, draft[k]));
  const dirty = !!draft && !!loaded && ANTIGRAVITY_DMIN_KEYS.some((k) => !sameValue(draft[k], loaded[k]) || (draft[k].trim() !== loaded[k] && !antigravityDminDraftValid(k, draft[k])));
  const canSave = !!draft && !!loaded && draftOk && dirty && !busy && !blocked && !postFlashGate
    && canSaveStorage(storage, connected, busy);

  function update(key: AntigravityDminKey, raw: string) {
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
      for (const k of ANTIGRAVITY_DMIN_KEYS) {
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
      for (const k of ANTIGRAVITY_DMIN_KEYS) {
        if (!sameValue(next[k], draft[k])) throw new Error("Readback mismatch: " + k);
      }
      if (token !== epoch.current) return;
      setLoaded(next); setDraft({ ...next });
      setMessage("Anti-Gravity and D-Min saved to controller flash and verified.");
      void refreshStatus?.().catch(() => {});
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
    <fieldset className="tuning-axis" data-testid="antigravity-dmin">
      <legend>Anti-Gravity &amp; D-Min</legend>
      <p className="muted">Per PID profile. Anti-Gravity boosts the I-term during rapid throttle changes. D-Min lowers D at rest and boosts it toward the D gain under gyro or setpoint demand. Defaults (gain 1, cutoff 5 Hz, D-Min 0) fly exactly like firmware without Anti-Gravity and D-Min. defaults pid does not reset these keys.</p>
      {!loaded && !error && <p className="muted">Loading Anti-Gravity and D-Min settings…</p>}
      <fieldset disabled={!loaded || busy} style={{ border: 0, padding: 0 }}>
        <div className="tuning-grid">
          {ANTIGRAVITY_DMIN_FIELDS.map((f) => {
            const value = draft ? draft[f.key] : "";
            const invalid = !!draft && !antigravityDminDraftValid(f.key, value);
            return (
              <div key={f.key} className="tuning-field">
                <label htmlFor={f.key}>{f.label}</label>
                <input
                  id={f.key}
                  aria-label={f.key}
                  type="text"
                  inputMode="decimal"
                  value={value}
                  aria-invalid={invalid ? true : undefined}
                  onChange={(e) => update(f.key, e.target.value)}
                />
              </div>
            );
          })}
        </div>
      </fieldset>
      {draft && !draftOk && <p className="fail" data-testid="antigravity-dmin-invalid">Enter antigravity_gain within 1..10, d_min_roll/pitch/yaw within 0..0.05, and whole numbers within range for antigravity_cutoff_hz, d_min_gain and d_min_advance.</p>}
      {storage?.armed && <p className="muted">Disarm to change Anti-Gravity and D-Min settings.</p>}
      <div className="row" style={{ marginTop: "0.5rem" }}>
        <button type="button" className="primary" disabled={!canSave} onClick={() => void onSave()}>Save Anti-Gravity &amp; D-Min</button>
        <button type="button" disabled={busy} onClick={() => { setMessage(""); void load(); }}>Reload Anti-Gravity &amp; D-Min</button>
      </div>
      {error && <p className="fail" data-testid="antigravity-dmin-error">{error}</p>}
      {message && <p className="muted" data-testid="antigravity-dmin-message">{message}</p>}
    </fieldset>
  );
}
