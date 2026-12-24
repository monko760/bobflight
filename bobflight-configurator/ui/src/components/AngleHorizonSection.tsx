// Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useRef, useState } from "react";
import type { BobFlightHost } from "../protocol";
import {
  canSaveStorage,
  scopeHasLevelTuning,
  validateLevelTuningValue,
  LEVEL_TUNING_KEYS,
  type CliCommand,
  type LevelTuningKey,
  type StorageSnapshot,
} from "../protocol";

/**
 * N7 Angle & Horizon section on the PID tab.
 * Live only when the connected firmware advertises `level_tuning` in its `storage` scope
 * (N7, schema 14 append-only, layout 320 -> 336). The four `get` keys are never sent to
 * older firmware. Pre-N7 firmware sees the section honestly disabled.
 * Own verified Save (set changed keys, save, read back) so the PID Save is unchanged;
 * refreshStatus() runs only after a verified Save (F2).
 */

export const LEVEL_TUNING_REQUIRED_TEXT =
  "Requires newer firmware with Angle/Horizon tuning (storage scope level_tuning). PID, AirMode and Min throttle keep working on this firmware.";
export const LEVEL_DEFAULTS_NOTE =
  "defaults pid resets the inner-loop PID and Flight readiness keys only (not Angle & Horizon).";

type Draft = Record<LevelTuningKey, string>;

export const LEVEL_TUNING_FIELDS: readonly { key: LevelTuningKey; label: string; min: number; max: number; step: string; integer: boolean }[] = [
  { key: "angle_limit_deg", label: "Angle limit (10..65 deg): max commanded roll/pitch tilt at full stick", min: 10, max: 65, step: "1", integer: true },
  { key: "angle_strength", label: "Angle strength (1..10): deg/s of correction per deg of tilt error", min: 1, max: 10, step: "0.5", integer: false },
  { key: "angle_max_rate_dps", label: "Angle max rate (50..500 deg/s): roll/pitch rate-demand clamp; yaw stays +/-200", min: 50, max: 500, step: "1", integer: true },
  { key: "horizon_transition_pct", label: "Horizon transition (0..90 %): roll/pitch stick deflection kept 100% Angle", min: 0, max: 90, step: "1", integer: true },
];

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const firstLine = (raw: string) => raw.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";

/** Strict client-side text check: plain decimal, whole number for the integer keys, in range. */
export function levelTuningDraftValid(key: LevelTuningKey, text: string): boolean {
  const t = text.trim();
  const field = LEVEL_TUNING_FIELDS.find((f) => f.key === key)!;
  if (field.integer ? !/^\d+$/.test(t) : !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(t)) return false;
  return validateLevelTuningValue(key, Number(t));
}

function parseGet(raw: string, key: LevelTuningKey): string {
  const line = firstLine(raw);
  if (!line.startsWith(key + "=")) throw new Error("get " + key + " failed: " + JSON.stringify(raw.trim()));
  const v = line.slice(key.length + 1);
  if (!validateLevelTuningValue(key, Number(v)) || v.trim() === "") throw new Error("get " + key + " returned an invalid value: " + JSON.stringify(v));
  return v;
}

const sameValue = (a: string, b: string) => Math.fround(Number(a)) === Math.fround(Number(b));

export interface AngleHorizonSectionProps {
  storage: StorageSnapshot | null;
  ready: boolean;
  usingFallback: boolean;
  /** Passed from PidPage so test harnesses that stub PidPage useHost cover this section too. */
  host: BobFlightHost;
  connectionStatus: string;
  postFlashGate?: boolean;
  refreshStatus?: () => Promise<unknown>;
}

export function AngleHorizonSection({ storage, ready, usingFallback, host, connectionStatus, postFlashGate, refreshStatus }: AngleHorizonSectionProps) {
  const supported = !!storage && scopeHasLevelTuning(storage.scope);
  const [loaded, setLoaded] = useState<Draft | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [blocked, setBlocked] = useState(false);
  const epoch = useRef(0);
  const saveLock = useRef(false);

  const readAll = useCallback(async (): Promise<Draft> => {
    const next = {} as Draft;
    for (const k of LEVEL_TUNING_KEYS) next[k] = parseGet(await host.sendCommand(("get " + k) as CliCommand), k);
    return next;
  }, [host]);

  const load = useCallback(async () => {
    const token = ++epoch.current;
    setLoaded(null); setDraft(null); setError(""); setBlocked(false);
    if (!supported || usingFallback || connectionStatus !== "connected") return;
    setBusy(true);
    try {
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

  if (!supported || usingFallback) {
    return (
      <fieldset className="tuning-axis" data-testid="level-tuning-unsupported" disabled>
        <legend>Angle &amp; Horizon</legend>
        <p className="muted" role="note">{LEVEL_TUNING_REQUIRED_TEXT}</p>
      </fieldset>
    );
  }

  const connected = connectionStatus === "connected";
  const draftOk = !!draft && LEVEL_TUNING_KEYS.every((k) => levelTuningDraftValid(k, draft[k]));
  const dirty = !!draft && !!loaded && LEVEL_TUNING_KEYS.some((k) => !sameValue(draft[k], loaded[k]) || (draft[k].trim() !== loaded[k] && !levelTuningDraftValid(k, draft[k])));
  const canSave = !!draft && !!loaded && draftOk && dirty && !busy && !blocked && !postFlashGate
    && canSaveStorage(storage, connected, busy);

  function update(key: LevelTuningKey, raw: string) {
    setDraft((prev) => (prev ? { ...prev, [key]: raw } : prev));
    setMessage(""); setError("");
  }

  async function onSave() {
    if (!canSave || !draft || !loaded || saveLock.current) return;
    saveLock.current = true;
    const token = epoch.current;
    setBusy(true); setError(""); setMessage("");
    let sent = 0;
    try {
      for (const k of LEVEL_TUNING_KEYS) {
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
      for (const k of LEVEL_TUNING_KEYS) {
        if (!sameValue(next[k], draft[k])) throw new Error("Readback mismatch: " + k);
      }
      if (token !== epoch.current) return;
      setLoaded(next); setDraft({ ...next });
      setMessage("Angle & Horizon saved to controller flash and verified.");
      void refreshStatus?.().catch(() => {}); // F2: re-read status after a verified Save (settings_ok)
    } catch (e) {
      if (token === epoch.current) {
        if (sent > 0) setBlocked(true);
        setError(errorText(e) + (sent > 0 ? ". Some values may already be applied. Reload before retrying." : ""));
      }
    } finally {
      saveLock.current = false;
      if (token === epoch.current) setBusy(false);
    }
  }

  return (
    <fieldset className="tuning-axis" data-testid="level-tuning">
      <legend>Angle &amp; Horizon</legend>
      <p className="muted">Angle and Horizon self-leveling: tilt limit, leveling strength, roll/pitch rate clamp, and the Horizon stick range kept fully leveled. {LEVEL_DEFAULTS_NOTE}</p>
      {!loaded && !error && <p className="muted">Loading Angle &amp; Horizon settings…</p>}
      <fieldset disabled={!loaded || busy} style={{ border: 0, padding: 0 }}>
        <div className="tuning-grid">
          {LEVEL_TUNING_FIELDS.map((f) => {
            const value = draft ? draft[f.key] : "";
            const invalid = !!draft && !levelTuningDraftValid(f.key, value);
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
      {draft && !draftOk && <p className="fail" data-testid="level-tuning-invalid">Enter whole numbers within range (angle_strength: 1..10).</p>}
      {storage?.armed && <p className="muted">Disarm to change Angle &amp; Horizon settings.</p>}
      <div className="row" style={{ marginTop: "0.5rem" }}>
        <button type="button" className="primary" disabled={!canSave} onClick={() => void onSave()}>Save Angle &amp; Horizon</button>
        <button type="button" disabled={busy} onClick={() => { setMessage(""); void load(); }}>Reload Angle &amp; Horizon</button>
      </div>
      {error && <p className="fail" data-testid="level-tuning-error">{error}</p>}
      {message && <p className="muted" data-testid="level-tuning-message">{message}</p>}
    </fieldset>
  );
}
