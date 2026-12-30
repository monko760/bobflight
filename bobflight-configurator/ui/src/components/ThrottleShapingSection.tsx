// Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { storageSnapshotFromRaw } from "../tuning/saveHonesty";
import type { BobFlightHost } from "../protocol";
import {
  canSaveStorage,
  scopeHasThrottleShaping,
  throttleShapingExportValueValid,
  evaluateThrottleCurve,
  THROTTLE_SHAPING_KEYS,
  THROTTLE_LIMIT_TYPES,
  type ThrottleShapingKey,
  type CliCommand,
  type StorageSnapshot,
  type ThrottleLimitType,
} from "../protocol";

/**
 * P4 throttle shaping and limit on the Rates tab. All five keys belong to the
 * active rate profile, so the section re-reads whenever the Rates page re-reads
 * (profile switch, StoragePanel save/restore/defaults, reconnect).
 * Live only when the connected firmware advertises throttle_shaping in its storage
 * scope. Pre-P4 firmware sees the section honestly disabled and no P4 command is sent,
 * including after a reconnect or board swap.
 */

export const THROTTLE_SHAPING_REQUIRED_TEXT =
  "Requires newer firmware with throttle shaping (storage scope throttle_shaping). Rates and rate profiles keep working on this firmware.";

type Draft = Record<ThrottleShapingKey, string>;

export const THROTTLE_SHAPING_FIELDS: readonly { key: Exclude<ThrottleShapingKey, "throttle_limit_type">; label: string }[] = [
  { key: "throttle_mid", label: "Throttle mid (0..100 %): stick point where expo flattens; default 50" },
  { key: "throttle_expo", label: "Throttle expo (0..100 %): flattens the curve around throttle mid; 0 = linear" },
  { key: "throttle_limit_percent", label: "Throttle limit (25..100 %): ceiling used by scale and clip; default 100" },
  { key: "throttle_boost", label: "Throttle boost (0..100): transient punch on rapid stick movement; 0 = off" },
];

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const firstLine = (raw: string) => raw.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";

export function throttleShapingDraftValid(key: ThrottleShapingKey, text: string): boolean {
  return throttleShapingExportValueValid(key, text.trim());
}

function parseGet(raw: string, key: ThrottleShapingKey): string {
  const line = firstLine(raw);
  if (!line.startsWith(key + "=")) throw new Error("get " + key + " failed: " + JSON.stringify(raw.trim()));
  const v = line.slice(key.length + 1);
  if (!throttleShapingExportValueValid(key, v)) throw new Error("get " + key + " returned an invalid value: " + JSON.stringify(v));
  return v;
}

const sameValue = (a: string, b: string) => a.trim() === b.trim();

function curveSettings(draft: Draft) {
  return {
    throttle_mid: Number(draft.throttle_mid),
    throttle_expo: Number(draft.throttle_expo),
    throttle_limit_type: draft.throttle_limit_type as ThrottleLimitType,
    throttle_limit_percent: Number(draft.throttle_limit_percent),
  };
}

/** Live SVG preview: input 0..100% vs shaped and limited output, linear reference, mid marker. */
export function ThrottleCurvePreview({ draft }: { draft: Draft }) {
  const ok = (["throttle_mid", "throttle_expo", "throttle_limit_type", "throttle_limit_percent"] as const).every((k) => throttleShapingDraftValid(k, draft[k]));
  const s = curveSettings(draft);
  const x = (t: number) => 40 + t * 260;
  const y = (v: number) => 230 - v * 200;
  const path = ok
    ? Array.from({ length: 101 }, (_, k) => {
        const t = k / 100;
        return `${k ? "L" : "M"}${x(t).toFixed(2)},${y(evaluateThrottleCurve(t, s)).toFixed(2)}`;
      }).join(" ")
    : "";
  const mid = ok ? s.throttle_mid / 100 : 0.5;
  return (
    <svg data-testid="throttle-curve" viewBox="0 0 320 260" width="320" height="260" role="img" aria-label="Throttle curve preview">
      <line x1={x(0)} y1={y(0)} x2={x(1)} y2={y(1)} stroke="currentColor" strokeDasharray="4 4" opacity={0.45} data-testid="throttle-curve-linear" />
      {ok && <line x1={x(mid)} x2={x(mid)} y1={y(0)} y2={y(1)} stroke="#e0a100" strokeDasharray="2 3" data-testid="throttle-curve-mid" />}
      {ok && <path d={path} fill="none" stroke="#599be8" strokeWidth={2} data-testid="throttle-curve-shaped" />}
      <text x={x(0)} y={250} fill="currentColor" fontSize={11}>0%</text>
      <text x={x(1) - 24} y={250} fill="currentColor" fontSize={11}>100%</text>
      <text x={4} y={y(1) + 4} fill="currentColor" fontSize={11}>100%</text>
      <text x={8} y={y(0)} fill="currentColor" fontSize={11}>0%</text>
    </svg>
  );
}

export interface ThrottleShapingSectionProps {
  storage: StorageSnapshot | null;
  ready: boolean;
  usingFallback: boolean;
  host: BobFlightHost;
  connectionStatus: string;
  postFlashGate?: boolean;
  refreshStatus?: () => Promise<unknown>;
  onDraftChange?: (dirty: boolean) => void;
  onBusyChange?: (saving: boolean) => void;
  /** A rate profile switch is running. Saving now could write this draft into the other profile. */
  locked?: boolean;
}

export function ThrottleShapingSection({ storage, ready, usingFallback, host, connectionStatus, postFlashGate, refreshStatus, onBusyChange, onDraftChange, locked }: ThrottleShapingSectionProps) {
  const supported = !!storage && scopeHasThrottleShaping(storage.scope);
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
    for (const k of THROTTLE_SHAPING_KEYS) next[k] = parseGet(await host.sendCommand(("get " + k) as CliCommand), k);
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
        if (!live || !scopeHasThrottleShaping(live.scope)) {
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

  const dirty = !!draft && !!loaded && THROTTLE_SHAPING_KEYS.some((k) => !sameValue(draft[k], loaded[k]));
  useLayoutEffect(() => {
    onDraftChange?.(ready && supported && !usingFallback && !liveUnsupported && dirty);
    return () => onDraftChange?.(false);
  }, [onDraftChange, ready, supported, usingFallback, liveUnsupported, dirty]);

  if (!ready) return null;

  if (!supported || usingFallback || liveUnsupported) {
    return (
      <fieldset className="tuning-axis" data-testid="throttle-shaping-unsupported" disabled>
        <legend>Throttle Shaping &amp; Limit</legend>
        <p className="muted" role="note">{THROTTLE_SHAPING_REQUIRED_TEXT}</p>
      </fieldset>
    );
  }

  const connected = connectionStatus === "connected";
  const draftOk = !!draft && THROTTLE_SHAPING_KEYS.every((k) => throttleShapingDraftValid(k, draft[k]));
  const canSave = !!draft && !!loaded && draftOk && dirty && !busy && !locked && !blocked && !postFlashGate
    && canSaveStorage(storage, connected, busy);

  function update(key: ThrottleShapingKey, raw: string) {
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
      for (const k of THROTTLE_SHAPING_KEYS) {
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
      for (const k of THROTTLE_SHAPING_KEYS) {
        if (!sameValue(next[k], draft[k])) throw new Error("Readback mismatch: " + k);
      }
      if (token !== epoch.current) return;
      setLoaded(next); setDraft({ ...next });
      setMessage("Throttle shaping saved to controller flash and verified.");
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
    <fieldset className="tuning-axis" data-testid="throttle-shaping">
      <legend>Throttle Shaping &amp; Limit</legend>
      <p className="muted">Per rate profile. Expo flattens the throttle around throttle mid. Scale multiplies shaped throttle by the limit; clip caps it at the limit. Boost adds a short punch on rapid stick movement and never exceeds the active limit. Defaults (expo 0, limit off, boost 0) fly exactly like firmware without throttle shaping. defaults rates resets these keys on the active rate profile.</p>
      {!loaded && !error && <p className="muted">Loading throttle shaping settings…</p>}
      <fieldset disabled={!loaded || busy} style={{ border: 0, padding: 0 }}>
        <div className="tuning-grid">
          {THROTTLE_SHAPING_FIELDS.map((f) => {
            const value = draft ? draft[f.key] : "";
            const invalid = !!draft && !throttleShapingDraftValid(f.key, value);
            return (
              <div key={f.key} className="tuning-field">
                <label htmlFor={f.key}>{f.label}</label>
                <input
                  id={f.key}
                  aria-label={f.key}
                  type="text"
                  inputMode="numeric"
                  value={value}
                  aria-invalid={invalid ? true : undefined}
                  onChange={(e) => update(f.key, e.target.value)}
                />
              </div>
            );
          })}
          <div className="tuning-field">
            <label htmlFor="throttle_limit_type">Throttle limit type: off, scale or clip</label>
            <select
              id="throttle_limit_type"
              aria-label="throttle_limit_type"
              value={draft ? draft.throttle_limit_type : "off"}
              onChange={(e) => update("throttle_limit_type", e.target.value)}
            >
              {THROTTLE_LIMIT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
        </div>
      </fieldset>
      {draft && <ThrottleCurvePreview draft={draft} />}
      {draft && !draftOk && <p className="fail" data-testid="throttle-shaping-invalid">Enter whole numbers: throttle_mid, throttle_expo and throttle_boost within 0..100, throttle_limit_percent within 25..100, and throttle_limit_type off, scale or clip.</p>}
      {storage?.armed && <p className="muted">Disarm to change throttle shaping settings.</p>}
      <div className="row" style={{ marginTop: "0.5rem" }}>
        <button type="button" className="primary" disabled={!canSave} onClick={() => void onSave()}>Save Throttle Shaping</button>
        <button type="button" disabled={busy} onClick={() => { setMessage(""); void load(); }}>Reload Throttle Shaping</button>
      </div>
      {error && <p className="fail" data-testid="throttle-shaping-error">{error}</p>}
      {message && <p className="muted" data-testid="throttle-shaping-message">{message}</p>}
    </fieldset>
  );
}
