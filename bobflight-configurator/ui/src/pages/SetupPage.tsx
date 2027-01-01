/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
import { Dock } from "../components/ActionDock";
import { StoragePanel } from "../components/StoragePanel";
import { Fragment, useEffect, useMemo, useState } from "react";
import { useHost } from "../hooks/useHost";
import {
  LOOP_RATE_OPTIONS,
  LOOP_RATE_OPTION_LABELS,
  LOOP_RATE_SETTING_UNKNOWN,
  isLoopRateOption,
  loopRateSettingView,
  loopRateView,
  parseLoopStatus,
  shouldDisableArm,
} from "../protocol";
import { LOOP_RATE_MAX_SKIPS, LOOP_RATE_POLL_MS, LoopRatePoller, type LoopRatePollState } from "../setup/loopRatePoller";
import { PreflightReadinessPanel } from "../components/PreflightReadinessPanel";
import { TimingSnapshot } from "../setup/TimingSnapshot";
import { Clockwork } from "../setup/Clockwork";
import { LoopRateReasonCard } from "../setup/LoopRateReasonCard";
import { GyroHealthCards, GyroHealthNote } from "../setup/GyroHealthCards";
import { parseGyroType } from "../sensors/gyroType";
import {
  LOOP_RATE_SAVED_MESSAGE,
  LOOP_RATE_SETTING_EMPTY,
  LoopTargetWatcher,
  readLoopRateSetting,
  saveLoopRate,
  selectLoopRate,
  type LoopRateSettingState,
} from "../setup/loopRateSetting";

/** Setup MVP status fields only (Lead lock). */
const SETUP_STATUS_FIELDS = [
  "board",
  "ir",
  "mcu",
  "gyro_ok",
  "gyro_bind",
  "arm",
  "failsafe",
] as const;

type SetupStatusField = (typeof SETUP_STATUS_FIELDS)[number];

export function SetupPage({onRestoreBusy}: {onRestoreBusy?: (busy: boolean) => void} = {}) {
  const [storage, setStorage] = useState(false);
  const [pending, setPending] = useState(false);
  // Only one view is mounted. Returning to the overview reads fresh values
  // after a restore instead of leaving its loop selector on a stale snapshot.
  if (storage) return <div className="panel setup-storage">
    <h2>Setup · Storage &amp; backups</h2>
    <button type="button" className="ghost" disabled={pending} onClick={() => setStorage(false)}>Back to Setup</button>
    <p>Review the controller report before saving. Restore applies supported settings to RAM. Reopen the relevant page to check them.</p>
    <StoragePanel home onPending={setPending} onRestoreBusy={onRestoreBusy} />
  </div>;
  return <SetupOverview openStorage={() => setStorage(true)} />;
}

function SetupOverview({openStorage}: {openStorage: () => void}) {
  const {
    host,
    connectionStatus,
    version,
    status,
    refreshStatus,
    pollAfterConnect,
    setLastError,
    postFlashGate,
  } = useHost();
  const [settingsActivity, setSettingsActivity] = useState({ pending: false });
  const [busy, setBusy] = useState(false);
  const [actionErr, setActionErr] = useState<string | null>(null);

  const connected = connectionStatus === "connected";
  const connectionMessage = {
    disconnected: "Disconnected — connect on the Connect page first.",
    connecting: "Connecting…",
    connected: status ? "Connected." : "Connected — board status unavailable.",
    reconnecting: "Reconnecting…",
    error: "Connection error — see the Connect page for details.",
  }[connectionStatus];
  // Loop-rate readout: read-only `status` every 1 s, local to this section only
  // (never the shared status, never a StoragePanel `blocked`).
  const [loopPoll, setLoopPoll] = useState<LoopRatePollState>({ raw: null, error: "" });
  const loopPoller = useMemo(
    () => new LoopRatePoller(() => host.sendCommand("status"), setLoopPoll),
    [host],
  );
  const [loopSettingRead, setLoopSettingRead] = useState(false);
  // Bumped after every action: pauseLoopPoll() disables the poller directly, and
  // busy true->false can batch into one render when the action fails instantly.
  const [loopPollKick, setLoopPollKick] = useState(0);
  useEffect(() => {
    // The initial setting read pauses polling and discards any in-flight reply.
    // Start after it settles (including failure), so the first poll can be displayed.
    loopPoller.setEnabled(connected && !busy && !postFlashGate && loopSettingRead);
    if (!connected) loopPoller.reset();
  }, [loopPoller, connected, busy, postFlashGate, loopSettingRead, loopPollKick]);
  useEffect(() => () => loopPoller.setEnabled(false), [loopPoller]);
  const loop = loopRateView(loopPoll.raw === null ? null : parseLoopStatus(loopPoll.raw));

  // Age one reply across all displays. Identical text in a new reply is still new evidence.
  const [expired, setExpired] = useState<LoopRatePollState | null>(null);
  useEffect(() => {
    if (!connected || loopPoll.raw === null) return;
    if (postFlashGate) { setExpired(loopPoll); return; }
    const timer = setTimeout(() => setExpired(loopPoll), LOOP_RATE_MAX_SKIPS * LOOP_RATE_POLL_MS);
    return () => clearTimeout(timer);
  }, [connected, loopPoll, postFlashGate]);
  const stale = connected && loopPoll.raw !== null && (busy || postFlashGate || expired === loopPoll);

  /** Stop the loop-rate poll and let an in-flight read finish before an action. */
  async function pauseLoopPoll() {
    setExpired(loopPoll); // Resuming alone cannot make an old reply current.
    loopPoller.setEnabled(false);
    await loopPoller.idle();
  }

  // Loop-rate setting (FW `loop_rate_hz`): read once per connection, written
  // only by the selector, persisted by the existing verified save flow.
  const [loopSetting, setLoopSetting] = useState<LoopRateSettingState>(LOOP_RATE_SETTING_EMPTY);
  const loopTarget = loopPoll.raw === null ? null : parseLoopStatus(loopPoll.raw).targetHz;
  const loopSelector = loopRateSettingView(loopSetting.get, loopSetting.report, stale ? null : loopTarget);
  const loopSelectorEnabled = connected && !busy && !postFlashGate && loopSelector.supported === true;

  // One firmware setting. A gyro choice only narrows the PID list locally.
  const [gyroChoice, setGyroChoice] = useState<string | null>(null);
  const pairs = connected && loopSelector.selected === loopSetting.report?.settingHz
    ? loopSetting.report?.gyroByPid : undefined;
  const configuredGyro = loopSelector.selected ? pairs?.[loopSelector.selected] : undefined;
  const gyro = gyroChoice ?? configuredGyro;
  const choosing = gyro !== configuredGyro;
  const editable = loopSelectorEnabled && !!pairs && !loopSetting.error;

  /** Selector actions: busy (poll paused), one CLI command at a time. */
  async function runLoopRateAction(action: () => Promise<LoopRateSettingState>, mayWrite = false) {
    if (!connected || busy) return;
    if (mayWrite) setSettingsActivity({ pending: true });
    setGyroChoice(null);
    setBusy(true);
    try {
      await pauseLoopPoll();
      const next = await action();
      setLoopSetting(next);
      // F2 follow-up: a verified Save loop rate (LOOP_RATE_SAVED_MESSAGE; a failed save reports
      // error instead) re-reads status so the settings-not-loaded banner follows settings_ok.
      if (!next.error && next.message === LOOP_RATE_SAVED_MESSAGE) void refreshStatus?.().catch(() => {});
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLoopSetting((prev) => ({ ...prev, message: "", error: msg }));
    } finally {
      if (mayWrite) setSettingsActivity({ pending: false });
      setLoopSettingRead(true);
      setBusy(false);
      setLoopPollKick((k) => k + 1);
    }
  }
  useEffect(() => {
    if (!connected) {
      setGyroChoice(null);
      setLoopSetting(LOOP_RATE_SETTING_EMPTY);
      setLoopSettingRead(false);
      return;
    }
    if (!loopSettingRead && !busy && !postFlashGate) void runLoopRateAction(() => readLoopRateSetting(host));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, loopSettingRead, busy, postFlashGate, host]);
  // A runtime fallback changes the polled target without any selector action:
  // re-read the report so the reason card never pairs a new target with a
  // stale reason token. Deferred while busy (the effect re-runs when idle).
  const loopTargetWatcher = useMemo(() => new LoopTargetWatcher(), []);
  useEffect(() => {
    if (!connected) {
      loopTargetWatcher.reset();
      return;
    }
    if (busy || postFlashGate) return;
    if (loopTargetWatcher.changed(loopTarget)) setLoopSettingRead(false);
  }, [loopTargetWatcher, connected, loopTarget, busy, postFlashGate]);
  async function onRefresh() {
    if (!connected || busy) return;
    setBusy(true);
    setActionErr(null);
    setLastError(null);
    try {
      await pauseLoopPoll();
      // Re-fetch version + status via existing host APIs (no new commands).
      await pollAfterConnect();
      await refreshStatus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLastError(msg);
      setActionErr(msg);
    } finally {
      setBusy(false);
      setLoopPollKick((k) => k + 1);
    }
  }

  const armBlocked = shouldDisableArm(status);
  const blockerReasons: string[] =
    status?.failClosedReasons?.length
      ? status.failClosedReasons
      : [
          ...(status?.gyro_ok === "no" ? ["gyro_ok:no"] : []),
          ...(status?.failsafe === "ACTIVE" ? ["failsafe:ACTIVE"] : []),
        ];

  function fieldValue(key: SetupStatusField): string {
    if (!status) return "—";
    const val = status[key];
    return val === undefined || val === "" ? "—" : String(val);
  }

  function fieldWarn(key: SetupStatusField, val: string): boolean {
    return (
      (key === "gyro_ok" && val === "no") ||
      (key === "failsafe" && val === "ACTIVE")
    );
  }

  return (
    <div className="panel">
      <h2>Setup</h2>
      <Dock slot="actions">
        <div className="page-state-actions" role="group" aria-label="Loop-rate actions">
          <button
            type="button"
            className="primary"
            disabled={!loopSelectorEnabled || choosing}
            onClick={() => void runLoopRateAction(() => saveLoopRate(host, loopSetting), true)}
          >
            Save loop rate
          </button>
          <button
            type="button"
            className="ghost"
            disabled={!connected || busy || postFlashGate}
            onClick={() => void runLoopRateAction(() => readLoopRateSetting(host))}
          >
            Re-read loop rate
          </button>
        </div>
      </Dock>
      <button type="button" className="ghost" disabled={busy} onClick={openStorage}>Storage &amp; backups</button>
      <span className="muted"> Export, compare and restore settings.</span>
      <p className="muted">
        Phase A setup: CLI version, board status, honest calibrate gate and
        fail-closed arming blockers. Defaults are per tab (PID, Rates, Filters).
      </p>

      <div
        role="status"
        aria-label="Setup connection"
        className={connectionStatus === "error" || connectionStatus === "disconnected" ? "fail" : "banner-info"}
      >
        {connectionMessage}
      </div>
      {connected && (
        <p className="muted">CLI/CDC is available only after leave-DFU (not while the board is in DFU mode).</p>
      )}

      {/* P7: read-only pre-flight / bring-up readiness (no mutating commands). */}
      <PreflightReadinessPanel settingsActivity={settingsActivity} host={host} connected={connected} postFlashGate={postFlashGate} />

      {/* Version — CLI `version` string from host context */}
      <section style={{ marginTop: "1rem" }}>
        <h3>Version</h3>
        <div className="row" style={{ alignItems: "center" }}>
          <div>
            <span className="muted">CLI version</span>
            <div className="v">{connected ? (version ?? "—") : "—"}</div>
          </div>
          <button
            type="button"
            className="ghost"
            disabled={!connected || busy}
            onClick={() => void onRefresh()}
          >
            Refresh
          </button>
        </div>
      </section>

      {/* Status subset (Lead lock) */}
      <section style={{ marginTop: "1.25rem" }}>
        <h3>Status</h3>
        <p className="muted">
          {connected && status ? "Last shared status snapshot · age unknown." : "No shared status snapshot."}{" "}
          Only gyro_health and gyro_sat_count in this grid use periodic status replies.
        </p>
        <div className="status-grid">
          {SETUP_STATUS_FIELDS.map((key) => {
            const val = fieldValue(key);
            const warn = fieldWarn(key, val);
            return (
              <Fragment key={key}>
                <div className={`status-card${warn ? " status-card-warn" : ""}`}>
                  <div className="k">{key}</div>
                  <div className="v">{val}</div>
                </div>
                {/* Gyro sanity readout next to the gyro rows (live Setup poll). */}
                {key === "gyro_bind" && <GyroHealthCards raw={connected ? loopPoll.raw : null} stale={stale} />}
                {/* W4-001: detected gyro type from the additive status gyro_type line (display only). */}
                {key === "gyro_bind" && (
                  <div className="status-card">
                    <div className="k">gyro_type</div>
                    <div className="v" data-gyro-type="setup">{!connected || loopPoll.raw === null ? "unknown" : stale ? "unknown (stale report)" : parseGyroType(loopPoll.raw)}</div>
                  </div>
                )}
              </Fragment>
            );
          })}
        </div>
        {connected && <GyroHealthNote raw={loopPoll.raw} stale={stale} />}
      </section>

      {/* Loop rate — frozen status keys loop_target_hz / loop_actual_hz / loop_overruns */}
      <section style={{ marginTop: "1.25rem" }}>
        <Clockwork
          connected={connected}
          stale={stale}
          poll={loopPoll}
          loop={loop}
          report={loopSetting.report}
          settingError={!!loopSetting.error}
        />

        <TimingSnapshot host={host} enabled={connected && !busy && !postFlashGate} />

        <h4 style={{ marginTop: "1rem" }}>Loop-rate setting</h4>
        <p className="muted">
          Selected is the requested PID rate in RAM. Applied at boot is the
          startup setting. The active target can differ from both. Actual Hz counts scheduled PID runs, including disarmed runs.
          Saving <code>loop_rate_hz</code> stores all current controller settings (flash-verified).
        </p>
        <div className="row" style={{ alignItems: "center" }}>
          <label>
            <span className="muted">Gyro task rate</span>{" "}
            <select aria-label="Gyro task rate" value={gyro ?? ""} disabled={!editable}
              onChange={(e) => {
                const value = e.target.value;
                if (editable && isLoopRateOption(value) && pairs && Object.values(pairs).includes(value))
                  setGyroChoice(value);
              }}>
              {!gyro && <option value="">{LOOP_RATE_SETTING_UNKNOWN}</option>}
              {LOOP_RATE_OPTIONS.map((value) => (
                <option key={value} value={value} disabled={!pairs || !Object.values(pairs).includes(value)}>
                  {LOOP_RATE_OPTION_LABELS[value]}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="muted">PID rate</span>{" "}
            <select
              aria-label="PID rate"
              value={choosing ? "" : loopSelector.selected ?? ""}
              disabled={!editable}
              onChange={(e) => {
                const value = e.target.value;
                if (editable && isLoopRateOption(value) && pairs?.[value] && pairs[value] === gyro && value !== loopSelector.selected)
                  void runLoopRateAction(() => selectLoopRate(host, loopSetting, value), true);
              }}
            >
              {(choosing || loopSelector.selected === null) && (
                <option value="" disabled>{choosing ? "Choose PID rate" : LOOP_RATE_SETTING_UNKNOWN}</option>
              )}
              {LOOP_RATE_OPTIONS.map((value) => (
                <option key={value} value={value} disabled={!gyro || pairs?.[value] !== gyro}>
                  {LOOP_RATE_OPTION_LABELS[value]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="muted">
          {!pairs ? "Selectable pairs unavailable. Rate choices are read-only."
            : "Choosing a gyro rate only narrows the PID list. Selecting a PID rate sets the pair in RAM. Runtime limits may lower either rate."}
        </p>
        <div className="status-grid" style={{ marginTop: "0.5rem" }}>
          <div className="status-card">
            <div className="k">Selected (controller RAM)</div>
            <div className="v">{connected ? loopSelector.display : LOOP_RATE_SETTING_UNKNOWN}</div>
          </div>
          <div className="status-card">
            <div className="k">Applied at boot</div>
            <div className="v">{connected ? loopSelector.bootDisplay : LOOP_RATE_SETTING_UNKNOWN}</div>
          </div>
        </div>
        <LoopRateReasonCard report={loopSetting.report} connected={connected} />
        {connected &&
          loopSelector.notices.map((notice) => (
            <p key={notice} className={loopSelector.pendingReboot && notice.startsWith("Pending") ? "banner-warn" : "muted"}>
              {notice}
            </p>
          ))}
        {connected && loopSetting.message && <p className="muted">{loopSetting.message}</p>}
        {connected && loopSetting.error && (
          <p className="fail">Loop-rate setting: {loopSetting.error}</p>
        )}
      </section>

      {/* Accel calibration lives on Sensors (`calibrate_accel`). No control on this page. */}
      <section style={{ marginTop: "1.25rem" }} data-testid="setup-accel-cal">
        <h3>Accelerometer calibration</h3>
        <p>
          Use the Sensors tab. It sends <code>calibrate_accel level</code> for level
          calibration and the advanced six-face <code>calibrate_accel</code> commands.
          This Setup page does not calibrate the accelerometer.
        </p>
      </section>

      {/* Defaults: per tab only (D1). There is no full reset on this page. */}
      <section style={{ marginTop: "1.25rem" }} data-testid="setup-defaults-note">
        <h3>Defaults</h3>
        <p className="muted">
          Defaults are restored per tab: use <strong>Defaults…</strong> on the PID, Rates or
          Filters tab. Each resets only that tab's settings (<code>defaults pid</code>,{" "}
          <code>defaults rates</code>, <code>defaults filters</code>) and nothing is saved
          until you press Save. Board alignment, motor direction, loop rate and accelerometer
          calibration are never reset by them. There is no full reset on this page.
        </p>
      </section>

      {/* Arming blockers — gyro_ok:no, failsafe:ACTIVE and/or settings_ok:no */}
      <section style={{ marginTop: "1.25rem" }}>
        <h3>Arming blockers</h3>
        <p className="muted">
          {connected && status && "Last shared status snapshot · age unknown. "}
          Fail-closed (gyro_ok:no, failsafe:ACTIVE or settings_ok:no) via{" "}
          <code>shouldDisableArm</code> / <code>failClosedReasons</code> —
          shown even when not arming.
        </p>
        {!connected && (
          <p className="muted">Connect to load status blockers.</p>
        )}
        {connected && !status && (
          <p className="muted">
            No status yet — use Refresh after connect.
          </p>
        )}
        {connected && status && !status.failClosed && !armBlocked && (
          <p className="muted">No fail-closed arming blockers.</p>
        )}
        {connected && (status?.failClosed || armBlocked) && (
          <div className="fail" role="alert">
            <strong>Fail-closed blocks</strong>
            <ul>
              {(blockerReasons.length
                ? blockerReasons
                : ["status unavailable"]
              ).map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
            {armBlocked && (
              <p>Arm is refused while gyro_ok:no, failsafe:ACTIVE or settings_ok:no.</p>
            )}
          </div>
        )}
      </section>

      {actionErr && <p className="fail">{actionErr}</p>}

    </div>
  );
}
