/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
import type { LoopRateReport, LoopRateView } from "../protocol";
import type { LoopRatePollState } from "./loopRatePoller";

interface Props {
  connected: boolean;
  stale: boolean;
  poll: LoopRatePollState;
  loop: LoopRateView;
  report: LoopRateReport | null;
  settingError: boolean;
}

const descriptions = {
  target: "Active PID target after any fallback",
  actual: "Includes disarmed runs",
  overruns: "Cycles longer than the gyro period",
};

export function Clockwork({ connected, stale, poll, loop, report, settingError }: Props) {
  const available = connected && poll.raw !== null && !poll.error;
  const [gyro, divider] = connected ? report?.active?.split("/") ?? [] : [];
  return (
    <div style={{ overflowWrap: "anywhere" }}>
      <h3>Clockwork · Loop rate</h3>
      <p className={stale ? "banner-warn" : "muted"}>
        {!connected ? "Disconnected · timing unknown."
          : !available ? "No current status report · timing unknown."
          : stale ? "Stale status · last reported values only."
          : "Last status report · Setup checks about once per second."}
      </p>
      <div className="status-grid">
        {loop.items.map((item) => (
          <div key={item.key} className="status-card">
            <div className="k">{item.key === "actual" ? "Scheduler cascades (Hz)" : item.label}</div>
            <div className="v">{available ? item.value : "unknown"}</div>
            <small className="muted">{descriptions[item.key]}</small>
          </div>
        ))}
      </div>
      {connected && loop.notice && <p className="muted">{loop.notice}</p>}
      {connected && poll.error && <p className="fail">Loop-rate read failed: {poll.error}</p>}

      <h4>Gyro schedule · last loop-rate report</h4>
      <p className="muted">
        Scheduled gyro task <strong>{gyro ? gyro + " Hz" : "unknown"}</strong>
        {" · "}PID divider <strong>{divider ?? "unknown"}</strong>
      </p>
      <p className="muted">
        Setup reads the schedule separately from status. A new status reply can repeat an older window.
        During a stall, the average can cover a longer interval. These reports cannot verify
        fresh gyro samples, successful PID calculations or physical clock speed.
      </p>
      {connected && settingError && (
        <p className="banner-warn">The last setting operation failed. Schedule and setting values may be stale.</p>
      )}
    </div>
  );
}
