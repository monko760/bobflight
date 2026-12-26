/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * P7 Pre-Flight / Bring-Up Readiness panel (Setup tab).
 * Read-only: status, storage, receiver, calibration, dump all, get motor_direction,
 * and get motor_output_limit only when the storage scope advertises motor_output_limit.
 * Never sends arm, set, save, motor or beacon commands. No CLI traffic while disconnected.
 * Overlapping refreshes are dropped while one is running; results from an older
 * connection or after unmount are discarded (epoch counter).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  evaluatePreflightReadiness,
  scopeHasMotorOutputLimit,
  type BobFlightHost,
  type CliCommand,
  type PreflightReadinessInput,
  type PreflightReadinessReport,
  type PreflightStatus,
} from "../protocol";
import { storageSnapshotFromRaw } from "../tuning/saveHonesty";

export interface PreflightReadinessPanelProps {
  host: Pick<BobFlightHost, "sendCommand">;
  connected: boolean;
  postFlashGate?: boolean;
}

const STATUS_LABEL: Record<PreflightStatus, string> = { pass: "PASS", warn: "WARN", fail: "FAIL", unknown: "UNKNOWN" };
const STATUS_COLOR: Record<PreflightStatus, { bg: string; border: string; fg: string }> = {
  pass: { bg: "#143a24", border: "#166534", fg: "#4ade80" },
  warn: { bg: "#2a1c0f", border: "#b45309", fg: "#fbbf24" },
  fail: { bg: "#3a1a1a", border: "#7f1d1d", fg: "#fecaca" },
  unknown: { bg: "#1f2937", border: "#4b5563", fg: "#d1d5db" },
};

function Badge({ status }: { status: PreflightStatus }) {
  const c = STATUS_COLOR[status];
  return (
    <span
      data-status={status}
      style={{ display: "inline-block", minWidth: "5.2rem", textAlign: "center", padding: "0.1rem 0.45rem", borderRadius: 6, fontWeight: 600, fontSize: "0.8rem", background: c.bg, border: `1px solid ${c.border}`, color: c.fg }}
    >
      {STATUS_LABEL[status]}
    </span>
  );
}

export function PreflightReadinessPanel({ host, connected, postFlashGate = false }: PreflightReadinessPanelProps) {
  const [report, setReport] = useState<PreflightReadinessReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [readAt, setReadAt] = useState<string | null>(null);
  const epoch = useRef(0);
  const running = useRef(false);

  const refresh = useCallback(async () => {
    if (!connected || postFlashGate || running.current) return;
    running.current = true;
    const token = ++epoch.current;
    setBusy(true);
    setError(null);
    const input: PreflightReadinessInput = {};
    const read = async (cmd: string): Promise<string | null> => {
      try { return await host.sendCommand(cmd as CliCommand); } catch { return null; }
    };
    try {
      input.status = await read("status");
      if (token !== epoch.current) return;
      input.storage = await read("storage");
      if (token !== epoch.current) return;
      input.receiver = await read("receiver");
      if (token !== epoch.current) return;
      input.calibration = await read("calibration");
      if (token !== epoch.current) return;
      input.dump = await read("dump all");
      if (token !== epoch.current) return;
      input.motorDirection = await read("get motor_direction");
      if (token !== epoch.current) return;
      const snap = storageSnapshotFromRaw(input.storage);
      let scope = snap?.scope;
      if (!scope && input.dump) scope = /^# scope: (\S+)$/m.exec(input.dump)?.[1];
      if (scopeHasMotorOutputLimit(scope)) {
        input.motorOutputLimit = await read("get motor_output_limit");
        if (token !== epoch.current) return;
      }
      setReport(evaluatePreflightReadiness(input));
      setReadAt(new Date().toLocaleTimeString());
      if (!input.status && !input.storage && !input.dump) setError("No readiness data could be read from the flight controller.");
    } finally {
      running.current = false;
      if (token === epoch.current) setBusy(false);
    }
  }, [host, connected, postFlashGate]);

  useEffect(() => {
    epoch.current++;
    running.current = false;
    setReport(null);
    setError(null);
    setReadAt(null);
    setBusy(false);
    if (connected && !postFlashGate) void refresh();
    return () => { epoch.current++; running.current = false; };
  }, [connected, postFlashGate, refresh]);

  return (
    <section style={{ marginTop: "1rem" }} data-testid="preflight-readiness" aria-labelledby="preflight-readiness-title">
      <div className="row" style={{ alignItems: "center" }}>
        <h3 id="preflight-readiness-title" style={{ margin: 0 }}>Pre-flight readiness</h3>
        <button
          type="button"
          className="ghost"
          data-testid="preflight-refresh"
          disabled={!connected || busy || postFlashGate}
          onClick={() => void refresh()}
        >
          {busy ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      <p className="muted">
        Read-only check of settings, calibration, receiver, failsafe, arming blockers, motors and beacon.
        Nothing is changed, armed or spun.
      </p>
      {!connected ? (
        <p className="muted" data-testid="preflight-disconnected">Disconnected — connect to run the readiness check.</p>
      ) : (
        <>
          {report && (
            <div
              role="status"
              data-testid="preflight-overall"
              data-overall={report.overall}
              style={{ margin: "0.5rem 0", padding: "0.65rem 0.75rem", borderRadius: 8, background: STATUS_COLOR[report.overall].bg, border: `1px solid ${STATUS_COLOR[report.overall].border}`, color: STATUS_COLOR[report.overall].fg }}
            >
              <strong>{STATUS_LABEL[report.overall]}</strong> — {report.headline}
              {readAt && <span className="muted"> (read {readAt})</span>}
            </div>
          )}
          {!report && busy && <p className="muted">Reading readiness…</p>}
          {error && <p className="fail">{error}</p>}
          {report && (
            <ul style={{ listStyle: "none", padding: 0, margin: 0 }} data-testid="preflight-checks">
              {report.checks.map((c) => (
                <li key={c.id} data-testid={`preflight-check-${c.id}`} data-status={c.status} style={{ display: "flex", gap: "0.6rem", alignItems: "flex-start", padding: "0.4rem 0", borderBottom: "1px solid #243244" }}>
                  <Badge status={c.status} />
                  <div>
                    <strong>{c.label}</strong>
                    <div>{c.summary}</div>
                    {c.detail && <div className="muted">{c.detail}</div>}
                    {c.tabHint && (c.status === "warn" || c.status === "fail" || c.status === "unknown") && (
                      <div className="muted" data-testid={`preflight-hint-${c.id}`}>Where: {c.tabHint}</div>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
