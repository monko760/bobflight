/* SPDX-License-Identifier: Apache-2.0 */
import { useEffect, useRef, useState } from "react";
import { settingsDiffSummary } from "@bobflight/protocol";
import { useHost } from "../hooks/useHost";
import {
  parseBackupFile,
  parseChangedSettings,
  diffConfigurationExports,
  formatSettingsDiffReport,
  SETTINGS_DIFF_GROUPS,
  SETTINGS_DIFF_READ_ONLY_NOTICE,
  SETTINGS_DIFF_CALIBRATION_NOTE,
  SETTINGS_DIFF_EMPTY_TEXT,
  type ChangedSettingsResult,
  type ConfigurationExportDiff,
} from "../protocol";

export function SettingsDiffSection({
  blocked = false,
  onRunningChange,
}: {
  blocked?: boolean;
  onRunningChange?: (running: boolean) => void;
}) {
  const { host, connectionStatus, postFlashGate } = useHost();
  const connected = connectionStatus === "connected" && !postFlashGate;
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [changed, setChanged] = useState<ChangedSettingsResult | null>(null);
  const [compared, setCompared] = useState<ConfigurationExportDiff | null>(null);
  const [filename, setFilename] = useState("");
  const [copyNote, setCopyNote] = useState("");
  const abort = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const epoch = useRef(0);
  const copyEpoch = useRef(0);
  const runningRef = useRef(false);
  const onRunningChangeRef = useRef(onRunningChange);
  onRunningChangeRef.current = onRunningChange;

  function stale(id: number): boolean {
    return !mounted.current || id !== epoch.current;
  }

  function beginRequest(): number {
    const id = ++epoch.current;
    abort.current?.abort();
    abort.current = new AbortController();
    runningRef.current = true;
    setRunning(true);
    onRunningChangeRef.current?.(true);
    return id;
  }

  function endRequest(id: number) {
    if (!mounted.current || id !== epoch.current) return;
    runningRef.current = false;
    setRunning(false);
    onRunningChangeRef.current?.(false);
  }

  function resetResults() {
    setChanged(null);
    setCompared(null);
    setError("");
    setCopyNote("");
    setFilename("");
  }

  useEffect(() => {
    mounted.current = true;
    const id = ++epoch.current;
    abort.current?.abort();
    abort.current = new AbortController();
    runningRef.current = false;
    setRunning(false);
    onRunningChangeRef.current?.(false);
    resetResults();
    return () => {
      mounted.current = false;
      abort.current?.abort();
      if (epoch.current === id) {
        runningRef.current = false;
        onRunningChangeRef.current?.(false);
      }
    };
  }, [host, connected]);

  const disabled = !connected || blocked || running;

  async function sendRead(cmd: "diff all" | "dump all"): Promise<string> {
    return host.sendCommand(cmd, { signal: abort.current?.signal });
  }

  async function viewChanged() {
    if (!connected || blocked || runningRef.current) return;
    const id = beginRequest();
    setError("");
    setCopyNote("");
    setCompared(null);
    setChanged(null);
    setFilename("");
    try {
      if (stale(id)) return;
      const raw = await sendRead("diff all");
      if (stale(id)) return;
      setChanged(parseChangedSettings(raw));
      setCompared(null);
    } catch (e) {
      if (stale(id)) return;
      setChanged(null);
      setCompared(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      endRequest(id);
    }
  }

  async function onFile(file: File | undefined) {
    if (!connected || blocked) return;
    // A newer pick supersedes an in-flight read even if the disabled input is bypassed.
    const id = beginRequest();
    setError("");
    setCopyNote("");
    setCompared(null);
    setChanged(null);
    setFilename(file?.name ?? "");
    if (!file) {
      endRequest(id);
      return;
    }
    let backupRaw = "";
    try {
      try {
        backupRaw = await file.text();
        if (stale(id)) return;
        parseBackupFile(backupRaw);
      } catch (e) {
        if (stale(id)) return;
        setError(e instanceof Error ? e.message : String(e));
        return;
      }
      if (stale(id)) return;
      if (!connected || blocked) {
        setError(connected ? "Comparison refused: storage is busy." : "Comparison refused: not connected.");
        return;
      }
      const dumpRaw = await sendRead("dump all");
      if (stale(id)) return;
      setCompared(diffConfigurationExports(dumpRaw, backupRaw));
      setChanged(null);
    } catch (e) {
      if (stale(id)) return;
      setCompared(null);
      setChanged(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      endRequest(id);
    }
  }

  async function copyReport(input: ChangedSettingsResult | ConfigurationExportDiff) {
    // Clipboard completion belongs only to this report and this copy attempt.
    const id = epoch.current;
    const attempt = ++copyEpoch.current;
    setCopyNote("");
    setError("");
    const text = formatSettingsDiffReport(input);
    try {
      await navigator.clipboard.writeText(text);
      if (!stale(id) && attempt === copyEpoch.current) setCopyNote("Report copied");
    } catch (e) {
      if (!stale(id) && attempt === copyEpoch.current) setError(e instanceof Error ? e.message : String(e));
    }
  }

  const summary = compared && settingsDiffSummary(compared);
  return (
    <section aria-label="Settings diff" className="panel" data-testid="settings-diff" style={{ marginTop: "1rem" }}>
      <h3>Settings diff</h3>
      <p className="muted" data-testid="settings-diff-readonly">
        {SETTINGS_DIFF_READ_ONLY_NOTICE}
      </p>
      <p className="muted">
        View changed settings sends <code>diff all</code>. Compare backup file vs controller reads the chosen <code>.txt</code> file first, then sends <code>dump all</code>.
      </p>
      {!connected && (
        <p role="alert" data-testid="settings-diff-disconnected">
          Settings diff refused: not connected.
        </p>
      )}
      <button data-testid="settings-diff-view" disabled={disabled} onClick={() => void viewChanged()}>
        View changed settings
      </button>
      <div style={{ marginTop: "0.75rem" }}>
        <label htmlFor="settings-diff-file">Compare backup file vs controller (.txt)</label>
        <input
          id="settings-diff-file"
          data-testid="settings-diff-file"
          type="file"
          accept=".txt,text/plain"
          disabled={disabled}
          onChange={(e) => {
            const file = e.target.files?.[0];
            const target = e.target as { value?: string } | null;
            if (target && typeof target === "object") {
              try {
                target.value = "";
              } catch {
                /* fakeDom or a frozen event target: ignore */
              }
            }
            void onFile(file);
          }}
        />
        {filename && (
          <p data-testid="settings-diff-filename">File: {filename}</p>
        )}
      </div>
      {running && (
        <p role="status" data-testid="settings-diff-running">
          Reading controller settings…
        </p>
      )}
      {error && (
        <p role="alert" data-testid="settings-diff-error">
          {error}
        </p>
      )}
      {changed && (
        <div data-testid="settings-diff-changed" className="status-card" style={{ marginTop: "0.75rem" }}>
          <p data-testid="settings-diff-changed-identity">
            Board: {changed.board} · Firmware: {changed.firmware} · Schema: {changed.schema}
          </p>
          {changed.empty ? (
            <p data-testid="settings-diff-empty">{SETTINGS_DIFF_EMPTY_TEXT}</p>
          ) : (
            <>
            <p data-testid="settings-diff-changed-count">
              {`${changed.total} changed setting${changed.total === 1 ? "" : "s"}`}
            </p>
            {SETTINGS_DIFF_GROUPS.map((group) =>
              changed.groups[group].length === 0 ? null : (
                <div key={group} data-testid={`settings-diff-group-${group}`}>
                  <h4>{group}</h4>
                  <table className="settings-diff-table">
                    <thead>
                      <tr>
                        <th>Setting</th>
                        <th>Value</th>
                      </tr>
                    </thead>
                    <tbody>
                      {changed.groups[group].map((row) => (
                        <tr key={row.command}>
                          <td>{row.key}</td>
                          <td>{row.value}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ),
            )}
            </>
          )}
          <button data-testid="settings-diff-copy-changed" className="ghost" onClick={() => void copyReport(changed)}>
            Copy report
          </button>
        </div>
      )}
      {compared && (
        <div data-testid="settings-diff-compared" className="status-card" style={{ marginTop: "0.75rem" }}>
          <p data-testid="settings-diff-compared-identity">
            Controller: {compared.controller.board} · {compared.controller.firmware} · schema {compared.controller.schema}
            {" · "}
            Backup: {compared.backup.board} · {compared.backup.firmware} · schema {compared.backup.schema} · {compared.backup.kind}
          </p>
          {compared.mismatchNotices.map((notice) => (
            <p key={notice} role="alert" data-testid="settings-diff-mismatch">
              {notice}
            </p>
          ))}
          <p data-testid="settings-diff-summary">
            Changed: {compared.changed.length} · Only in backup: {compared.onlyInBackup.length} · Only on controller: {compared.onlyOnController.length} · Unchanged: {compared.unchangedCount}
          </p>
          {compared.diffBackupNote && (
            <p className="muted" data-testid="settings-diff-backup-note">
              {compared.diffBackupNote}
            </p>
          )}
          <p className="muted" data-testid="settings-diff-cal-note">
            {compared.calibrationNote || SETTINGS_DIFF_CALIBRATION_NOTE}
          </p>
          {summary ? (
            <p data-testid="settings-diff-identical">{summary}</p>
          ) : (
            <table className="settings-diff-table" data-testid="settings-diff-table">
              <thead>
                <tr>
                  <th>Kind</th>
                  <th>Setting</th>
                  <th>Controller</th>
                  <th>Backup</th>
                  <th>Group</th>
                </tr>
              </thead>
              <tbody>
                {compared.changed.map((row) => (
                  <tr key={`changed-${row.entry}`}>
                    <td>Changed</td>
                    <td>{row.entry}</td>
                    <td>{row.currentValue}</td>
                    <td>{row.backupValue}</td>
                    <td>{row.group}</td>
                  </tr>
                ))}
                {compared.onlyInBackup.map((row) => (
                  <tr key={`backup-${row.entry}`}>
                    <td>Only in backup</td>
                    <td>{row.entry}</td>
                    <td>—</td>
                    <td>{row.value}</td>
                    <td>{row.group}</td>
                  </tr>
                ))}
                {compared.onlyOnController.map((row) => (
                  <tr key={`controller-${row.entry}`}>
                    <td>Only on controller</td>
                    <td>{row.entry}</td>
                    <td>{row.value}</td>
                    <td>—</td>
                    <td>{row.group}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <button data-testid="settings-diff-copy-compared" className="ghost" onClick={() => void copyReport(compared)}>
            Copy report
          </button>
        </div>
      )}
      {copyNote && (
        <p role="status" data-testid="settings-diff-copy-note">
          {copyNote}
        </p>
      )}
    </section>
  );
}
