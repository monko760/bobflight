// Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useRef, useState } from "react";
import type { BobFlightHost } from "../protocol";
import { canSaveStorage, parseStorage, scopeHasCrsfTelemetry, type CliCommand, type StorageSnapshot } from "../protocol";
import { parseReceiver, type ReceiverReading } from "../protocol/receiver";

/**
 * N9 CRSF telemetry section on the Receiver tab.
 * Live only when the connected firmware advertises crsf_telemetry in its storage scope
 * (N9, schema 14 append-only, layout 336 -> 340). get crsf_telemetry is never sent to
 * older firmware. Pre-N9 firmware sees the section honestly disabled.
 * Own verified Save (set, save, read back); refreshStatus() runs only after a verified Save (F2).
 */
export const CRSF_TELEMETRY_REQUIRED_TEXT =
  "Requires newer firmware with CRSF telemetry (storage scope crsf_telemetry). Receiver diagnostics, link statistics and channel mapping keep working on this firmware.";
export const CRSF_TELEMETRY_HELP =
  "When enabled, the flight controller sends CRSF Battery (0x08), Attitude (0x1E) and Flight Mode (0x21) telemetry back to the radio over the receiver UART, only while the receiver link is fresh and no motor test or gyro calibration is running. Battery frames are sent only when a valid battery reading is present.";

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const firstLine = (raw: string) => raw.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
const counter = (v: string | undefined) => (v !== undefined && /^\d+$/.test(v) ? v : "—");

export interface CrsfTelemetrySectionProps {
  /** Passed from ReceiverPage so test harnesses that stub ReceiverPage useHost cover this section too. */
  host: BobFlightHost;
  connectionStatus: string;
  postFlashGate?: boolean;
  refreshStatus?: () => Promise<unknown>;
}

export function CrsfTelemetrySection({ host, connectionStatus, postFlashGate, refreshStatus }: CrsfTelemetrySectionProps) {
  const connected = connectionStatus === "connected" && !postFlashGate;
  const [storage, setStorage] = useState<StorageSnapshot | null>(null);
  const [storageRead, setStorageRead] = useState(false);
  const [loaded, setLoaded] = useState<"0" | "1" | null>(null);
  const [draft, setDraft] = useState<"0" | "1" | null>(null);
  const [reading, setReading] = useState<ReceiverReading | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [blocked, setBlocked] = useState(false);
  const epoch = useRef(0);
  const saveLock = useRef(false);

  const supported = !!storage && scopeHasCrsfTelemetry(storage.scope);

  const load = useCallback(async () => {
    const token = ++epoch.current;
    setLoaded(null); setDraft(null); setError(""); setBlocked(false); setStorage(null); setStorageRead(false);
    if (connectionStatus !== "connected") return;
    setBusy(true);
    try {
      const snap = parseStorage(await host.sendCommand("storage"));
      if (token !== epoch.current) return;
      setStorage(snap); setStorageRead(true);
      if (!scopeHasCrsfTelemetry(snap.scope)) return; // never query the N9 key on pre-N9 firmware
      const line = firstLine(await host.sendCommand("get crsf_telemetry" as CliCommand));
      if (token !== epoch.current) return;
      const m = /^crsf_telemetry=([01])$/.exec(line);
      if (!m) throw new Error("get crsf_telemetry failed: " + JSON.stringify(line));
      setLoaded(m[1] as "0" | "1"); setDraft(m[1] as "0" | "1");
    } catch (e) {
      if (token === epoch.current) { setStorageRead(true); setError(errorText(e)); }
    } finally {
      if (token === epoch.current) setBusy(false);
    }
  }, [host, connectionStatus]);
  useEffect(() => { setMessage(""); void load(); return () => { epoch.current++; }; }, [load]);

  // Live readback of the telemetry counters from the receiver report (read-only).
  useEffect(() => {
    if (!supported || !connected) { setReading(null); return; }
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = parseReceiver(await host.sendCommand("receiver"));
        if (alive) setReading(next);
      } catch { if (alive) setReading(null); }
      if (alive) timer = setTimeout(() => void poll(), 1000);
    };
    void poll();
    return () => { alive = false; clearTimeout(timer); };
  }, [supported, connected, host]);

  if (!connected || !storageRead) return null;

  if (!supported) {
    return (
      <fieldset className="tuning-axis" data-testid="crsf-telemetry-unsupported" disabled>
        <legend>CRSF telemetry</legend>
        <p className="muted" role="note">{CRSF_TELEMETRY_REQUIRED_TEXT}</p>
      </fieldset>
    );
  }

  const dirty = !!draft && !!loaded && draft !== loaded;
  const canSave = !!draft && !!loaded && dirty && !busy && !blocked && canSaveStorage(storage, connected, busy);

  async function onSave() {
    if (!canSave || !draft || saveLock.current) return;
    saveLock.current = true;
    const token = epoch.current;
    setBusy(true); setError(""); setMessage("");
    let sent = 0;
    try {
      sent += 1;
      const reply = firstLine(await host.sendCommand(("set crsf_telemetry " + draft) as CliCommand));
      if (!reply.startsWith("ok crsf_telemetry=")) throw new Error(reply || "set crsf_telemetry failed");
      sent += 1;
      const saved = firstLine(await host.sendCommand("save"));
      if (!/^saved\b/.test(saved) || !/verified/.test(saved)) throw new Error(saved || "save failed");
      const line = firstLine(await host.sendCommand("get crsf_telemetry" as CliCommand));
      const m = /^crsf_telemetry=([01])$/.exec(line);
      if (!m || m[1] !== draft) throw new Error("Readback mismatch: crsf_telemetry");
      const snap = parseStorage(await host.sendCommand("storage"));
      if (token !== epoch.current) return;
      setStorage(snap);
      setLoaded(m[1] as "0" | "1"); setDraft(m[1] as "0" | "1");
      setMessage("CRSF telemetry saved to controller flash and verified.");
      void refreshStatus?.().catch(() => {}); // F2: re-read status after a verified Save (settings_ok)
    } catch (e) {
      if (token === epoch.current) {
        if (sent > 0) setBlocked(true);
        setError(errorText(e) + (sent > 0 ? ". The value may already be applied. Reload before retrying." : ""));
      }
    } finally {
      saveLock.current = false;
      if (token === epoch.current) setBusy(false);
    }
  }

  return (
    <fieldset className="tuning-axis" data-testid="crsf-telemetry">
      <legend>CRSF telemetry</legend>
      <p className="muted">{CRSF_TELEMETRY_HELP}</p>
      {!loaded && !error && <p className="muted">Loading CRSF telemetry setting…</p>}
      <label>
        <input type="checkbox" aria-label="crsf_telemetry" disabled={!loaded || busy} checked={draft === "1"}
          onChange={(e) => { setDraft(e.target.checked ? "1" : "0"); setMessage(""); setError(""); }} />
        {" "}Send CRSF telemetry to the radio (crsf_telemetry)
      </label>
      <p data-testid="crsf-telemetry-counters">
        Telemetry frames sent: {counter(reading?.telemetry_tx_frames)} · Telemetry TX errors: {counter(reading?.telemetry_tx_errors)}
        {reading?.telemetry_enabled !== undefined ? " · Reported enabled: " + (reading.telemetry_enabled === "1" ? "yes" : reading.telemetry_enabled === "0" ? "no" : "unknown") : ""}
      </p>
      {storage?.armed && <p className="muted">Disarm to change CRSF telemetry.</p>}
      <div className="row" style={{ marginTop: "0.5rem" }}>
        <button type="button" className="primary" disabled={!canSave} onClick={() => void onSave()}>Save CRSF telemetry</button>
        <button type="button" disabled={busy} onClick={() => { setMessage(""); void load(); }}>Reload CRSF telemetry</button>
      </div>
      {error && <p className="fail" data-testid="crsf-telemetry-error">{error}</p>}
      {message && <p className="muted" data-testid="crsf-telemetry-message">{message}</p>}
    </fieldset>
  );
}
