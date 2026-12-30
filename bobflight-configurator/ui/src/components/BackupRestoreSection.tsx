/* SPDX-License-Identifier: Apache-2.0 */
import { useLayoutEffect, useEffect, useRef, useState } from "react";
import { useHost } from "../hooks/useHost";
import {
  parseBackupFile,
  parseStorage,
  planRestoreCommands,
  matchBackupBoard,
  restoreRefusalReason,
  runRestoreSequence,
  type ParsedBackupFile,
  type StorageSnapshot,
} from "../protocol";
import { storageHeld, STORAGE_HOLD_NOTE, parseBoardIdentity, boardIdentityComplete } from "@bobflight/protocol";

const CALIBRATION_NOTE =
  "Sensor and accelerometer calibration is not replayed by backup restore. Recalibrate if flash was lost.";
const DIFF_NOTE =
  "A diff backup overwrites settings that differed from defaults when exported, plus always-exported entries such as power_config and dshot shown in the preview. A dump writes every exported setting.";
const REBOOT_NOTE =
  "Some restored settings (such as board alignment or loop rate) require Save to controller and a reboot to take effect.";
const RAM_NOTE =
  "Restoring applies settings to RAM only. Review changes before using Save to controller, which is a separate step.";

export function BackupRestoreSection({
  blocked = false,
  storage: panelStorage = null,
  onHeld,
  onStorageChanged,
  onRunningChange,
  onRestored,
}: {
  blocked?: boolean;
  storage?: StorageSnapshot | null;
  onHeld?: (snapshot: StorageSnapshot) => void;
  onStorageChanged?: () => void;
  onRunningChange?: (running: boolean) => void;
  onRestored?: () => void | Promise<void>;
}) {
  const { host, connectionStatus, postFlashGate, status } = useHost();
  const connected = connectionStatus === "connected" && !postFlashGate;
  const fileEpoch = useRef(0);
  const [filename, setFilename] = useState("");
  const [parsed, setParsed] = useState<ParsedBackupFile | null>(null);
  const [parseError, setParseError] = useState("");
  const [storage, setStorage] = useState<StorageSnapshot | null>(null);
  // Undefined while checking, null on failure. Never authorize from the context cache.
  const [connectedBoard, setConnectedBoard] = useState<string | null | undefined>(null);
  const [identityError, setIdentityError] = useState("");
  const identityEpoch = useRef(0);
  const [running, setRunning] = useState(false);
  const checking = connected && !!parsed && (connectedBoard === undefined || (running && connectedBoard === null));
  const [progress, setProgress] = useState("");
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const cancel = useRef(false);
  const abort = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const onRunningChangeRef = useRef(onRunningChange);
  onRunningChangeRef.current = onRunningChange;

  useEffect(() => {
    if (!connected && running) {
      setError("Restore interrupted. Changes may already be in RAM. Reconnect and review the controller before retrying or saving.");
      setProgress("");
    }
  }, [connected, running]);

  async function refreshStorage(epoch: number) {
    if (host.getConnectionStatus() !== "connected") return;
    const next = await host.sendCommand("storage").then(parseStorage).catch(() => null);
    if (identityEpoch.current === epoch) {
      setStorage(next);
      if (next && storageHeld(next.lastError, next.state)) onHeld?.(next);
    }
  }

  useEffect(() => {
    if (!parsed) setStorage(panelStorage);
  }, [panelStorage, parsed]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancel.current = true;
      abort.current?.abort();
      onRunningChangeRef.current?.(false);
    };
  }, [host, connected]);

  useLayoutEffect(() => {
    const epoch = ++identityEpoch.current;
    setConnectedBoard(null);
    setIdentityError("");
    if (!connected) setStorage(null);
    if (!connected || !parsed) return;
    setConnectedBoard(undefined);
    async function checkPreview() {
      await refreshStorage(epoch);
      if (epoch !== identityEpoch.current) return;
      let expected = status?.board;
      if (!expected) {
        try {
          const version = await host.getVersion();
          const id = parseBoardIdentity(version.endsWith("\r\n") ? version : `${version}\r\n`);
          if (boardIdentityComplete(id) && id.board_id.kind === "value") expected = id.board_id.token;
        } catch { /* A fresh status is still required. */ }
      }
      if (epoch !== identityEpoch.current) return;
      const report = await host.getStatus().catch(() => null);
      if (epoch !== identityEpoch.current) return;
      const board = report?.board?.trim();
      if (expected && board && expected.trim() !== board) {
        setIdentityError(`Board identity conflict: previously reported ${expected}, current status ${board}. Select the backup again after checking the connection.`);
        setConnectedBoard(null);
      } else {
        setConnectedBoard(host.getConnectionStatus() === "connected" && board ? board : null);
      }
    }
    void checkPreview().catch(() => {
      if (epoch === identityEpoch.current) setConnectedBoard(null);
    });
    return () => { ++identityEpoch.current; };
  }, [host, connected, status?.board, parsed]);

  async function onFile(file: File | undefined) {
    // A new selection or clear supersedes every outstanding File.text() call.
    const epoch = ++fileEpoch.current;
    setParseError("");
    setParsed(null);
    setResult("");
    setError("");
    setFilename(file?.name ?? "");
    if (!file) return;
    try {
      const raw = await file.text();
      if (epoch !== fileEpoch.current) return;
      setParsed(parseBackupFile(raw));
    } catch (e) {
      if (epoch !== fileEpoch.current) return;
      setParseError(e instanceof Error ? e.message : String(e));
    }
  }

  // A missing file-specific read cannot inherit an older panel approval.
  const liveStorage = storageHeld(panelStorage?.lastError, panelStorage?.state) ? panelStorage : storage;
  const held = storageHeld(liveStorage?.lastError, liveStorage?.state);
  const board = parsed ? matchBackupBoard(parsed.board, connectedBoard) : null;
  /** What Apply sends on the connected firmware (P2: a backup without profile lines goes to profile 1). */
  const plan = parsed ? planRestoreCommands(parsed.commands, liveStorage?.scope) : null;
  const refusal = parsed
    ? plan?.refusal ?? restoreRefusalReason({
        connected,
        postFlashGate,
        armed: !!liveStorage?.armed,
        benchActive: !!liveStorage?.benchActive,
        calibrationActive: !!liveStorage?.calibrationActive,
        backend: liveStorage?.backend,
        state: liveStorage?.state, lastError: liveStorage?.lastError,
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
          state: storage?.state, lastError: storage?.lastError,
          backupBoard: "pending",
          connectedBoard,
          commandCount: 1,
        })
      : null;
  const applyDisabled = checking || blocked || running || !parsed || !!parseError || !!refusal || !host.sendBackupCommand;

  async function apply() {
    if (!parsed || applyDisabled) return;
    if (!host.sendBackupCommand) {
      setError("Restore refused: this connection cannot send backup commands.");
      return;
    }
    cancel.current = false;
    abort.current = new AbortController();
    setRunning(true);
    onRunningChangeRef.current?.(true);
    setProgress("Checking storage and board identity. Stay in Setup or cancel before applying changes.");
    setResult("");
    setError("");
    const epoch = identityEpoch.current;
    let attempted = false;
    setConnectedBoard(null);
    try {
      let liveStorage = storage;
      try {
        liveStorage = parseStorage(await host.sendCommand("storage"));
        if (epoch === identityEpoch.current) setStorage(liveStorage);
      } catch {
        liveStorage = null;
        if (epoch === identityEpoch.current) setStorage(null);
      }
      if (epoch !== identityEpoch.current || cancel.current) return;
      const report = await host.getStatus().catch(() => null);
      if (epoch !== identityEpoch.current || cancel.current) return;
      if (liveStorage && storageHeld(liveStorage.lastError, liveStorage.state)) {
        onHeld?.(liveStorage);
        setError("Restore refused: " + liveStorage?.lastError + ". " + STORAGE_HOLD_NOTE);
        return;
      }
      const liveBoard = host.getConnectionStatus() === "connected" ? report?.board?.trim() || null : null;
      setConnectedBoard(liveBoard);
      const identity = matchBackupBoard(parsed.board, liveBoard);
      if (!identity.ok) {
        setIdentityError("Board check failed before Apply. Select the backup again to recheck.");
        return;
      }
      let rebootNeeded = false;
      // Planned again from the scope read just now: another board may be connected.
      const live = planRestoreCommands(parsed.commands, liveStorage?.scope);
      if (live.refusal) { if (mounted.current) setError(live.refusal); return; }
      attempted = true;
      const outcome = await runRestoreSequence({
        send: async (cmd) => {
          const reply = await host.sendBackupCommand!(cmd, { signal: abort.current?.signal });
          if (/reboot/i.test(reply) || /^set align_board_/.test(cmd) || /^set loop_rate_hz /.test(cmd)) rebootNeeded = true;
          return reply;
        },
        commands: live.commands,
        guards: {
          connected: host.getConnectionStatus() === "connected" && !postFlashGate,
          postFlashGate,
          armed: !!liveStorage?.armed,
          benchActive: !!liveStorage?.benchActive,
          calibrationActive: !!liveStorage?.calibrationActive,
          backend: liveStorage?.backend,
          state: liveStorage?.state, lastError: liveStorage?.lastError,
          backupBoard: parsed.board,
          connectedBoard: liveBoard,
          commandCount: live.commands.length,
        },
        shouldCancel: () => cancel.current,
        signal: abort.current.signal,
        onProgress: (p) => setProgress(`Applying command ${p.index} of ${p.total}…`),
      });
      if (!mounted.current) return;
      if (outcome.status === "ok") {
        setResult(
          `Applied ${outcome.appliedCount} of ${outcome.total} commands to RAM only during the last restore. Restore does not save to flash. Check storage status for any later save.${rebootNeeded ? ` ${REBOOT_NOTE}` : ""}`,
        );
      } else if (outcome.status === "cancelled") {
        setResult(rebootNeeded && outcome.appliedCount > 0 ? `${outcome.reason} ${REBOOT_NOTE}` : outcome.reason);
      } else {
        setError(rebootNeeded && outcome.status === "error" && outcome.appliedCount > 0 ? `${outcome.reason} ${REBOOT_NOTE}` : outcome.reason);
      }
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      // Keep navigation and Save locked while the existing readback is in flight.
      try {
        if (mounted.current && epoch === identityEpoch.current) {
          if (attempted) {
            setProgress("Reading storage after restore…");
            await refreshStorage(epoch);
          } else if (cancel.current) {
            setResult("Restore cancelled before any settings were sent. Select the backup again to recheck it.");
          }
        }
      } finally {
        if (mounted.current) {
          setRunning(false);
          setProgress("");
        }
        onRunningChangeRef.current?.(false);
      }
      if (!mounted.current || !attempted || epoch !== identityEpoch.current) return;
      onStorageChanged?.();
      await onRestored?.();
    }
  }

  return (
    <section aria-label="Backup restore" className="panel" data-testid="backup-restore" style={{ marginTop: "1rem" }}>
      <h3>Restore settings from a backup</h3>
      <p className="muted">
        Choose a BobFlight <code>diff all</code> or <code>dump all</code> text export. Preview reads storage and board status. No settings are sent before Apply.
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
            {held || !liveStorage ? "Preview only. Restore is blocked." : plan!.commands.length === 0
              ? "This backup has 0 commands. There is nothing to apply."
              : applyDisabled
                ? `${running ? "Restore in progress" : "Preview only"} · ${plan!.commands.length} command${plan!.commands.length === 1 ? "" : "s"} listed.`
                : `If you apply and checks pass, ${plan!.commands.length} command${plan!.commands.length === 1 ? "" : "s"} will be sent.`}
          </p>
          <p className="muted" data-testid="backup-restore-cal-note">
            {held ? "Historical calibration is unverified." : CALIBRATION_NOTE}
          </p>
          <p className="muted" data-testid="backup-restore-kind-note">
            {DIFF_NOTE}
          </p>
          <p className="muted" data-testid="backup-restore-ram-note">
            {held ? STORAGE_HOLD_NOTE : !liveStorage ? "Current storage status is unknown."
              : applyDisabled ? "Backup restore affects RAM only. Saving to flash is a separate action." : RAM_NOTE}
          </p>
          <pre
            data-testid="backup-restore-commands"
            className="console"
            style={{ minHeight: "6rem", maxHeight: "12rem" }}
          >
            {plan!.commands.join("\n") || "(no commands)"}
          </pre>
        </div>
      )}
      {identityError && <p role="alert" data-testid="backup-identity-error">{identityError}</p>}
      {checking && <p role="status" data-testid="backup-restore-checking">Checking current board identity...</p>}
      {parsed && board && !checking && (
        <p data-testid="backup-restore-board" role={board.ok ? "status" : "alert"}>
          {board.reason}
          {board.ok && held && <span> Board ID does not establish sensor frame compatibility.</span>}
          {board.ok && <span data-testid="backup-restore-match-limit"> A board ID match does not verify the physical revision, firmware compatibility or migration from another configurator.</span>}
        </p>
      )}
      {refusal && parsed && !checking && (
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
      {result && !held && (
        <p role="status" data-testid="backup-restore-result">
          {result}
        </p>
      )}
    </section>
  );
}
