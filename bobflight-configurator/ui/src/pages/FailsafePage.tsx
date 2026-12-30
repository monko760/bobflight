// Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useRef, useState } from "react";
import { PageStateHeader } from "../components/PageStateHeader";
import { useHost } from "../hooks/useHost";
import {
  parseStorage,
  scopeHasFailsafe,
  failsafeExportValueValid,
  type StorageSnapshot,
} from "../protocol";
import { StoragePanel } from "../components/StoragePanel";
import type { CliCommand } from "../protocol";

/**
 * Failsafe page (N4).
 * Read-only failsafe status (ok|ACTIVE) always.
 * Failsafe settings are editable only when the connected firmware advertises
 * `failsafe` in its `storage` scope (N4, schema 14 append-only). Older firmware
 * keeps the honest-disabled surface.
 */

const FAILSAFE_DISABLED_REASON =
  "This firmware does not advertise failsafe settings (storage scope has no failsafe).";

const DISABLED_SECTIONS = [
  { id: "procedure", title: "Failsafe procedure", action: "Edit procedure…" },
  { id: "timeout", title: "RX-loss timeout", action: "Edit timeout…" },
] as const;

export interface FailsafeDraft {
  failsafe_procedure: string;
  failsafe_delay_ms: string;
  failsafe_off_delay_ms: string;
  failsafe_throttle: string;
}
const KEYS = ["failsafe_procedure", "failsafe_delay_ms", "failsafe_off_delay_ms", "failsafe_throttle"] as const;
type Key = (typeof KEYS)[number];

const RANGES: Record<Key, string> = {
  failsafe_procedure: "drop or land",
  failsafe_delay_ms: "whole milliseconds 0..5000",
  failsafe_off_delay_ms: "whole milliseconds 0..10000",
  failsafe_throttle: "normalized 0.0..0.8",
};

/** Draft problem for one field, or null. Validation mirrors the firmware domain. */
export function failsafeDraftProblem(key: Key, value: string): string | null {
  return failsafeExportValueValid(key, value.trim()) ? null : `${key} must be ${RANGES[key]}.`;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function parseGet(raw: string, key: string): string {
  const line = raw.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
  if (!line.startsWith(`${key}=`)) throw new Error(`get ${key} failed: ${JSON.stringify(raw.trim())}`);
  return line.slice(key.length + 1);
}

export function FailsafePage() {
  const { host, connectionStatus, status, refreshStatus, setLastError, postFlashGate } = useHost();
  const [busy, setBusy] = useState(false);
  const [storage, setStorage] = useState<StorageSnapshot | null>(null);
  const [supported, setSupported] = useState(false);
  const [loaded, setLoaded] = useState<FailsafeDraft | null>(null);
  const [draft, setDraft] = useState<FailsafeDraft | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [storagePending, setStoragePending] = useState(false);
  const [revision, setRevision] = useState(0);
  const epoch = useRef(0);

  const connected = connectionStatus === "connected";
  const failsafeRaw =
    status?.failsafe === undefined || status.failsafe === "" ? null : String(status.failsafe);
  const failsafeWarn = failsafeRaw === "ACTIVE";

  const load = useCallback(async () => {
    const token = ++epoch.current;
    setStorage(null); setSupported(false); setLoaded(null); setDraft(null); setError(""); setMessage("");
    if (connectionStatus !== "connected") return;
    setBusy(true);
    try {
      const snap = parseStorage(await host.sendCommand("storage"));
      if (token !== epoch.current) return;
      setStorage(snap);
      if (!scopeHasFailsafe(snap.scope)) return;
      const next = {} as FailsafeDraft;
      for (const k of KEYS) {
        next[k] = parseGet(await host.sendCommand(`get ${k}` as CliCommand), k);
        if (token !== epoch.current) return;
      }
      setLoaded(next); setDraft({ ...next }); setSupported(true);
    } catch (e) {
      if (token === epoch.current) setError(errorText(e));
    } finally {
      if (token === epoch.current) setBusy(false);
    }
  }, [host, connectionStatus]);
  useEffect(() => { void load(); return () => { epoch.current++; }; }, [load]);

  async function onRefresh() {
    if (!connected || busy) return;
    setBusy(true);
    setLastError(null);
    try {
      await refreshStatus();
    } catch (err) {
      setLastError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const armed = !!storage?.armed;
  const problems = draft ? KEYS.map((k) => failsafeDraftProblem(k, draft[k])).filter((p): p is string => !!p) : [];
  const dirty = !!draft && !!loaded && KEYS.some((k) => draft[k].trim() !== loaded[k]);
  const locked = busy || storagePending || armed || !!postFlashGate || !connected;
  const canApply = supported && !!draft && dirty && problems.length === 0 && !locked;

  async function apply() {
    if (!canApply || !draft || !loaded) return;
    const token = epoch.current;
    setBusy(true); setError(""); setMessage("");
    try {
      for (const k of KEYS) {
        const v = draft[k].trim();
        if (v === loaded[k]) continue;
        if (token !== epoch.current || host.getConnectionStatus() !== "connected") throw new Error("Connection changed; reload failsafe settings before continuing");
        const reply = await host.sendCommand(`set ${k} ${v}` as CliCommand);
        const first = reply.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
        if (!first.startsWith(`ok ${k}=`)) throw new Error(first || `set ${k} failed`);
      }
      const next = {} as FailsafeDraft;
      for (const k of KEYS) next[k] = parseGet(await host.sendCommand(`get ${k}` as CliCommand), k);
      if (token !== epoch.current) return;
      setLoaded(next); setDraft({ ...next });
      setRevision((r) => r + 1);
      setMessage("Applied to controller RAM. Use Save to controller to keep it after reboot.");
    } catch (e) {
      if (token === epoch.current) setError(`${errorText(e)}. Some values may already be applied. Reload before retrying.`);
    } finally {
      if (token === epoch.current) setBusy(false);
    }
  }

  const thr = draft ? Number(draft.failsafe_throttle) : NaN;
  const pct = Number.isFinite(thr) ? `${Number((thr * 100).toFixed(2))}%` : "—";

  const link = connected ? "Connected" : connectionStatus === "connecting" ? "Connecting…"
    : connectionStatus === "reconnecting" ? "Reconnecting…"
    : connectionStatus === "error" ? "Connection error" : "Disconnected";
  const missingScope = connected && storage && !scopeHasFailsafe(storage.scope);
  const disabledReason = missingScope ? FAILSAFE_DISABLED_REASON
    : connected && busy ? "Checking settings support…" : "Settings support unverified.";
  const settingsState = !connected ? "Settings unavailable"
    : busy ? (supported ? "Updating…" : "Loading settings…")
    : error ? (supported ? "Reload required" : "Settings read failed")
    : missingScope ? "Status only" : supported ? "Settings loaded" : "Settings unavailable";

  return (
    <div className="panel">
      <PageStateHeader
        title="Failsafe"
        status={<>
          <span className="badge">{link}</span>
          <span>{settingsState}</span>
          {connected && supported && !busy && locked && <span>Editing locked</span>}
          {connected && supported && !busy && !error && (
            <strong>{dirty ? "Local failsafe edits" : "No local failsafe edits"}</strong>
          )}
        </>}
        actions={<>
          {supported && draft && loaded && <button type="button" className="ghost" disabled={busy || !connected} onClick={() => void load()}>Reload controller</button>}
          <button type="button" className="ghost" disabled={!connected || busy} onClick={() => void onRefresh()}>
            Refresh status
          </button>
        </>}
      />
      <p className="muted">
        {supported
          ? "Apply updates controller RAM. Save to controller keeps the settings after reboot."
          : "Refresh status checks the failsafe state only."}
      </p>

      {!connected && (
        <p className="fail">Settings unavailable. Check the Connect page.</p>
      )}

      <section style={{ marginTop: "1rem" }}>
        <h3>Status</h3>
        <div className="status-grid" style={{ marginTop: "0.75rem" }}>
          <div className={`status-card${failsafeWarn ? " status-card-warn" : ""}`}>
            <div className="k">failsafe</div>
            <div className="v">{failsafeRaw ?? "—"}</div>
          </div>
        </div>
        <p className="muted" style={{ marginTop: "0.75rem" }}>
          Status is a snapshot; refresh to read the controller again.
        </p>
      </section>

      {supported && draft && loaded ? (
        <section style={{ marginTop: "1rem" }} data-failsafe-settings="editable">
          <h3>Failsafe settings</h3>
          {armed && <p className="fail">Disarm to change failsafe settings.</p>}
          <fieldset disabled={locked} style={{ border: 0, padding: 0 }}>
            <div className="row" style={{ alignItems: "center" }}>
              <label htmlFor="failsafe_procedure">Failsafe procedure</label>
              <select id="failsafe_procedure" aria-label="failsafe_procedure" value={draft.failsafe_procedure}
                onChange={(e) => setDraft({ ...draft, failsafe_procedure: e.target.value })}>
                <option value="drop">drop</option>
                <option value="land">land</option>
                {draft.failsafe_procedure !== "drop" && draft.failsafe_procedure !== "land" && (
                  <option value={draft.failsafe_procedure}>{draft.failsafe_procedure}</option>
                )}
              </select>
            </div>
            <div className="row" style={{ alignItems: "center" }}>
              <label htmlFor="failsafe_delay_ms">Stage 1 recovery window (failsafe_delay_ms, 0..5000 ms)</label>
              <input id="failsafe_delay_ms" aria-label="failsafe_delay_ms" inputMode="numeric" value={draft.failsafe_delay_ms}
                onChange={(e) => setDraft({ ...draft, failsafe_delay_ms: e.target.value })} />
            </div>
            <div className="row" style={{ alignItems: "center" }}>
              <label htmlFor="failsafe_off_delay_ms">Land duration before motor cut (failsafe_off_delay_ms, 0..10000 ms)</label>
              <input id="failsafe_off_delay_ms" aria-label="failsafe_off_delay_ms" inputMode="numeric" value={draft.failsafe_off_delay_ms}
                onChange={(e) => setDraft({ ...draft, failsafe_off_delay_ms: e.target.value })} />
            </div>
            <div className="row" style={{ alignItems: "center" }}>
              <label htmlFor="failsafe_throttle">Land throttle (failsafe_throttle, normalized 0.0..0.8)</label>
              <input id="failsafe_throttle" aria-label="failsafe_throttle" inputMode="decimal" value={draft.failsafe_throttle}
                onChange={(e) => setDraft({ ...draft, failsafe_throttle: e.target.value })} />
              <span className="muted" data-failsafe-throttle-hint>= {pct} throttle</span>
            </div>
          </fieldset>
          {problems.map((p) => <p className="fail" key={p}>{p}</p>)}
          <div className="row">
            <button type="button" className="primary" disabled={!canApply} onClick={() => void apply()}>Apply failsafe settings</button>
          </div>
          {message && <p className="muted">{message}</p>}
          <StoragePanel requiredScope="failsafe" revision={revision} blocked={dirty || problems.length > 0} onPending={setStoragePending} onRestored={load} />
        </section>
      ) : (
        <>
          {!connected ? null : (
            <div className="banner-warn" role="status" style={{ marginTop: "1rem" }} data-failsafe-settings="disabled">
              Disabled: {disabledReason}
            </div>
          )}
          {DISABLED_SECTIONS.map((section) => (
            <section key={section.id} style={{ marginTop: "1rem" }}>
              <h3>{section.title}</h3>
              <div className="row" style={{ alignItems: "center" }}>
                <button type="button" className="primary" disabled title={`Disabled: ${disabledReason}`}>
                  {section.action}
                </button>
              </div>
              <p className="muted">Disabled: {disabledReason}</p>
            </section>
          ))}
        </>
      )}
      {error && <p className="fail" role="alert">{error}</p>}
    </div>
  );
}
