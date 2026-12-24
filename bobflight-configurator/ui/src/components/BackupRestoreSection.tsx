/* SPDX-License-Identifier: Apache-2.0 */
import { useEffect, useRef, useState } from "react";
import { useHost } from "../hooks/useHost";
import {
  parseBackupFile,
  parseStorage,
  matchBackupBoard,
  restoreRefusalReason,
  runRestoreSequence,
  type ParsedBackupFile,
  type StorageSnapshot,
} from "../protocol";
import { parseBoardIdentity, boardIdentityComplete } from "@bobflight/protocol";

const CALIBRATION_NOTE =
  "Sensor and accelerometer calibration is not replayed by backup restore. Recalibrate if flash was lost.";
const DIFF_NOTE =
  "A diff backup only overwrites settings that differed from defaults when it was exported. A dump writes every exported setting.";
const RAM_NOTE =
  "Restoring applies settings to RAM only. Review them, then click Save to controller to persist to flash.";

export function BackupRestoreSection({
  blocked = false,
  storage: panelStorage = null,
  onStorageChanged,
}: {
  blocked?: boolean;
  storage?: StorageSnapshot | null;
  onStorageChanged?: () => void;
}) {
  const { host, connectionStatus, postFlashGate, status } = useHost();
  const connected = connectionStatus === "connected" && !postFlashGate;
  const [filename, setFilename] = useState("");
  const [parsed, setParsed] = useState<ParsedBackupFile | null>(null);
  const [parseError, setParseError] = useState("");
  const [storage, setStorage] = useState<StorageSnapshot | null>(null);
  const [connectedBoard, setConnectedBoard] = useState<string | null>(status?.board ?? null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState("");
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const cancel = useRef(false);
  const abort = useRef<AbortController | null>(null);

  async function refreshLive() {
    if (host.getConnectionStatus() !== "connected") {
      setStorage(null);
      setConnectedBoard(null);
      return;
    }
    try {
      const raw = await host.sendCommand("storage");
      setStorage(parseStorage(raw));
    } catch {
      setStorage(null);
    }
    if (status?.board) {
      setConnectedBoard(status.board);
      return;
    }
    try {
      const version = await host.getVersion();
      const id = parseBoardIdentity(version.endsWith("\r\n") ? version : `${version}\r\n`);
      if (boardIdentityComplete(id) && id.board_id.kind === "value") {
        setConnectedBoard(id.board_id.token);
        return;
      }
    } catch {
      /* fall through to status board */
    }
    try {
      const live = await host.getStatus();
      setConnectedBoard(live.board ?? null);
    } catch {
      setConnectedBoard(status?.board ?? null);
    }
  }

  useEffect(() => {
    if (panelStorage) setStorage(panelStorage);
  }, [panelStorage]);

  useEffect(() => {
    return () => {
      cancel.current = true;
      abort.current?.abort();
    };
  }, [host, connected]);

  useEffect(() => {
    if (!connected) {
      setStorage(null);
      setConnectedBoard(null);
      return;
    }
    if (status?.board) setConnectedBoard(status.board);
    if (parsed) void refreshLive();
    // refreshLive reads the current host/status; parsed is included so a file picked
    // while disconnected re-checks the board as soon as a connection appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, connected, status?.board, parsed]);

  async function onFile(file: File | undefined) {
    setParseError("");
    setParsed(null);
    setResult("");
    setError("");
    setFilename(file?.name ?? "");
    if (!file) return;
    try {
      const raw = await file.text();
      setParsed(parseBackupFile(raw));
      await refreshLive();
    } catch (e) {
      setParseError(e instanceof Error ? e.message : String(e));
    }
  }

  const liveStorage = storage ?? panelStorage;
  const board = parsed ? matchBackupBoard(parsed.board, connectedBoard) : null;
  const refusal = parsed
    ? restoreRefusalReason({
        connected,
        postFlashGate,
        armed: !!liveStorage?.armed,
        benchActive: !!liveStorage?.benchActive,
        calibrationActive: !!liveStorage?.calibrationActive,
        backend: liveStorage?.backend,
        lastError: liveStorage?.lastError,
        backupBoard: parsed.board,
        connectedBoard,
        commandCount: parsed.commands.length,
      })
    : !connected
      ? restoreRefusalReason({
          connected,
          postFlashGate,
          armed: false,
          benchActive: false,
          calibrationActive: false,
          backend: storage?.backend,
          lastError: storage?.lastError,
          backupBoard: "pending",
          connectedBoard,
          commandCount: 1,
        })
      : null;
  const applyDisabled = blocked || running || !parsed || !!parseError || !!refusal || !host.sendBackupCommand;

  async function apply() {
    if (!parsed || applyDisabled) return;
    if (!host.sendBackupCommand) {
      setError("Restore refused: this connection cannot send backup commands.");
      return;
    }
    cancel.current = false;
    abort.current = new AbortController();
    setRunning(true);
    setProgress("");
    setResult("");
    setError("");
    try {
      let liveStorage = storage;
      let liveBoard = connectedBoard;
      try {
        liveStorage = parseStorage(await host.sendCommand("storage"));
        setStorage(liveStorage);
      } catch {
        liveStorage = null;
        setStorage(null);
      }
      try {
        const live = await host.getStatus();
        liveBoard = live.board ?? liveBoard;
        setConnectedBoard(liveBoard);
      } catch {
        /* keep the last verified board */
      }
      const outcome = await runRestoreSequence({
        send: (cmd) => host.sendBackupCommand!(cmd, { signal: abort.current?.signal }),
        commands: parsed.commands,
        guards: {
          connected: host.getConnectionStatus() === "connected" && !postFlashGate,
          postFlashGate,
          armed: !!liveStorage?.armed,
          benchActive: !!liveStorage?.benchActive,
          calibrationActive: !!liveStorage?.calibrationActive,
          backend: liveStorage?.backend,
          lastError: liveStorage?.lastError,
          backupBoard: parsed.board,
          connectedBoard: liveBoard,
          commandCount: parsed.commands.length,
        },
        shouldCancel: () => cancel.current,
        signal: abort.current.signal,
        onProgress: (p) => setProgress(`Applying command ${p.index} of ${p.total}…`),
      });
      if (outcome.status === "ok") {
        setResult(
          `Applied ${outcome.appliedCount} of ${outcome.total} commands to RAM only. Nothing was saved to flash. Click Save to controller to persist these settings.`,
        );
      } else if (outcome.status === "cancelled") {
        setResult(outcome.reason);
      } else {
        setError(outcome.reason);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
      setProgress("");
      await refreshLive();
      onStorageChanged?.();
    }
  }

  return (
    <section aria-label="Backup restore" className="panel" data-testid="backup-restore" style={{ marginTop: "1rem" }}>
      <h3>Restore settings from a backup</h3>
      <p className="muted">
        Choose a BobFlight <code>diff all</code> or <code>dump all</code> text export. Nothing is sent until you review the preview and click Apply.
      </p>
      <label htmlFor="backup-restore-file">Backup file (.txt)</label>
      <input
        id="backup-restore-file"
        data-testid="backup-restore-file"
        type="file"
        accept=".txt,text/plain"
        disabled={running}
        onChange={(e) => void onFile(e.target.files?.[0])}
      />
      {parseError && (
        <p role="alert" data-testid="backup-restore-parse-error">
          {parseError}
        </p>
      )}
      {parsed && (
        <div data-testid="backup-restore-preview" className="status-card" style={{ marginTop: "0.75rem" }}>
          <p data-testid="backup-restore-filename">File: {filename}</p>
          <p data-testid="backup-restore-kind">Kind: {parsed.kind}</p>
          <p data-testid="backup-restore-identity">
            Board: {parsed.board} · Firmware: {parsed.firmware} · Schema: {parsed.schema}
          </p>
          <p data-testid="backup-restore-count">
            {parsed.commands.length === 0
              ? "This backup has 0 commands. There is nothing to apply."
              : `${parsed.commands.length} command${parsed.commands.length === 1 ? "" : "s"} will be sent.`}
          </p>
          <p className="muted" data-testid="backup-restore-cal-note">
            {CALIBRATION_NOTE}
          </p>
          <p className="muted" data-testid="backup-restore-kind-note">
            {DIFF_NOTE}
          </p>
          <p className="muted" data-testid="backup-restore-ram-note">
            {RAM_NOTE}
          </p>
          <pre
            data-testid="backup-restore-commands"
            className="console"
            style={{ minHeight: "6rem", maxHeight: "12rem" }}
          >
            {parsed.commands.join("\n") || "(no commands)"}
          </pre>
        </div>
      )}
      {parsed && board && (
        <p data-testid="backup-restore-board" role={board.ok ? "status" : "alert"}>
          {board.reason}
        </p>
      )}
      {refusal && parsed && (
        <p role="alert" data-testid="backup-restore-block">
          {refusal}
        </p>
      )}
      {!parsed && !connected && (
        <p role="alert" data-testid="backup-restore-block">
          Restore refused: not connected.
        </p>
      )}
      <button data-testid="backup-restore-apply" disabled={applyDisabled} onClick={() => void apply()}>
        Apply backup to RAM
      </button>{" "}
      <button
        className="ghost"
        data-testid="backup-restore-cancel"
        disabled={!running}
        onClick={() => {
          cancel.current = true;
        }}
      >
        Cancel restore
      </button>
      {progress && (
        <p role="status" data-testid="backup-restore-progress">
          {progress}
        </p>
      )}
      {error && (
        <p role="alert" data-testid="backup-restore-error">
          {error}
        </p>
      )}
      {result && (
        <p role="status" data-testid="backup-restore-result">
          {result}
        </p>
      )}
    </section>
  );
}
