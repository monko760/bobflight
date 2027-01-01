import {AircraftAttitudeView} from "../components/AircraftAttitudeView";
import {BoardOrientationPanel} from "../components/BoardOrientationPanel";
import {PageStateHeader} from "../components/PageStateHeader";
import { parseGyroType } from "../sensors/gyroType";
import {StoragePanel} from "../components/StoragePanel";
/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
import { useEffect, useRef, useState } from "react";
import { useSensorTelemetry } from "../hooks/useSensorTelemetry";
import {
  AXIS_FACES,
  checkActionGates,
  countCapturedFaces,
  formatFloat,
  formatVector,
  isFaceCaptured,
} from "../sensors/telemetry";

// A rejected Apply can leave all six capture bits set in accel_wait.
function sixFaceReview(reason: string): string {
  switch (reason) {
    case "implausible-coefficients-check-sensor":
      return "Apply rejected. The calculated offset or scale failed validation.";
    case "offset-too-large-check-hardware":
      return "Apply rejected. The combined offset exceeded the limit.";
    case "opposite-face-centers-disagree-recapture":
      return "Apply rejected. Opposite face pairs disagree on the offset.";
    case "pose-residual-too-large-recapture":
      return "Apply rejected. A corrected face reading was too far from its expected value.";
    case "corrected-gravity-invalid-recapture":
      return "Apply rejected. A corrected face reading failed the gravity magnitude check.";
    default:
      return "All six captured. Apply still needs to validate them together.";
  }
}

// Keep clipboard feedback local to the visible report and its connection session.
function DiagnosticCopy({rawText,sample}:{rawText?:string;sample:number}) {
  const [result,setResult]=useState("");
  const latestRequest=useRef(0);
  return <>
    <button disabled={!rawText} onClick={async()=>{
      const request=++latestRequest.current;
      try{
        await navigator.clipboard.writeText(rawText??"");
        if(request===latestRequest.current)setResult(`Diagnostic report copied (sample ${sample})`);
      }catch{
        if(request===latestRequest.current)setResult("Clipboard unavailable; select the report below and copy it manually");
      }
    }}>Copy diagnostic report</button>
    <span role="status"> {result}</span>
  </>;
}

export function SensorsPage({ dirtyRef }: { dirtyRef?: { current: boolean } } = {}) {
  const {
    connected,
    snapshot,
    fresh: sampleFresh,
    session,
    commandError,
    fps,
    error,
    reply,
    pending,
    oldFirmware,
    propsOff,
    setPropsOff,
    stationary,
    setStationary,
    command,
    pollDetailedCalibration,
  } = useSensorTelemetry();

  const fresh = connected && sampleFresh && !!snapshot && !error;
  const [fixedHeading, setFixedHeading] = useState(false);
  useEffect(() => setFixedHeading(false), [session]);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [storagePending,setStoragePending]=useState(false);
  const [mountDraftDirty,setMountDraftDirty]=useState(false);
  // G3: the StoragePanel reloads when calibration/mounting really changes, never because a failed
  // sensor poll cleared the snapshot (the last known values are kept for the revision).
  const storageRevision=useRef("");
  if(snapshot)storageRevision.current=[snapshot.cal_state,snapshot.accel_calibrated,...(snapshot.board_align_configured??[])].join(":");
  useEffect(()=>{
    if(snapshot?.cal_apply_detail && !snapshot.accel_calibrated)setShowDiagnostics(true);
  },[snapshot?.cal_apply_detail,snapshot?.accel_calibrated]);

  useEffect(() => {
    pollDetailedCalibration(showDiagnostics);
  }, [showDiagnostics, pollDetailedCalibration]);

  const gyro = snapshot?.gyro_dps;
  const acc = snapshot?.accel_g;
  const rawAcc = snapshot?.accel_raw_g;
  const angles = snapshot?.attitude_deg ?? [0, 0, 0];

  const gyroOk = snapshot?.gyro_ok ?? false;
  const hasFreshCorrectVectors =
    connected && fresh && gyroOk && snapshot?.attitude_ready===true && angles.length === 3 && angles.every(Number.isFinite);

  const roll = hasFreshCorrectVectors ? angles[0] : 0;
  const pitch = hasFreshCorrectVectors ? angles[1] : 0;

  const magnitude =
    fresh && acc?.length === 3 ? Math.hypot(acc[0], acc[1], acc[2]) : null;

  const yawAvailable=snapshot?.yaw_reference==="gyro-relative";
  const yaw=hasFreshCorrectVectors&&yawAvailable?angles[2]:0;

  // Action gate evaluations
  const gateCtx = {
    connected,
    snapshot,
    fresh,
    propsOff,
    stationary,
    pending: pending || storagePending,
  };

  const gyroGate = checkActionGates("gyro_cal", gateCtx);
  const levelGate = checkActionGates("accel_level", gateCtx);
  const accelStartGate = checkActionGates("accel_start", gateCtx);
  const accelFaceGate = checkActionGates("accel_face", gateCtx);
  const accelApplyGate = checkActionGates("accel_apply", gateCtx);
  const accelCancelGate = checkActionGates("accel_cancel", gateCtx);

  const calFaces = snapshot?.cal_faces ?? 0;
  const calFace = snapshot?.cal_face ?? -1;
  const calState = snapshot?.cal_state ?? "idle";
  const calSamples = snapshot?.cal_samples ?? 0;
  const calRequired = snapshot?.cal_required ?? 0;
  const calReason = snapshot?.cal_reason ?? "";

  const isAccelCalActive = calState === "accel_wait" || calState === "accel_collect";

  const faceFresh = fresh;
  const collectingFace = faceFresh && calState === "accel_collect" && snapshot?.cal_manual === true;
  const facesLive = faceFresh && isAccelCalActive && snapshot?.cal_manual === true;
  const selected = collectingFace ? AXIS_FACES[calFace] : undefined;
  const faceCount = countCapturedFaces(calFaces);
  const faceFeedback = !faceFresh ? "Current face progress unavailable. Waiting for fresh telemetry."
    : calReason === "timeout" ? "Session timed out. A new session starts with no captured faces."
    : calReason === "cancelled-unsafe-stale-or-session-expired" ? "Session cancelled. Safety, freshness or connection checks failed."
    : calState === "error" ? "Collection stopped. Review the controller report."
    : !facesLive ? "No six-face session in progress."
    : !collectingFace ? faceCount === 6 ? sixFaceReview(calReason)
      : "Waiting for a face. You can take a break here while the session stays active."
    : !selected || !calRequired ? "Collection details unavailable. Waiting for the controller."
    : calReason === "moving" ? "Motion detected. This face needs a new uninterrupted sample window."
    : calReason === "noisy-or-moving" ? "Readings varied too much. The controller restarted this face."
    : calReason === "raw-face-outside-capture-envelope" ? "Pose outside the selected face limits. This window was reset."
    : calSamples >= calRequired ? "Sample target reached. Waiting for controller acceptance."
    : "Collecting a continuous sample window.";

  // A fresh mounting report describes runtime offsets only. StoragePanel
  // owns the separate last-known and verified storage messages.
  const mountingReported = fresh && !oldFirmware && snapshot?.board_alignment_api === 1 &&
    snapshot.board_align_configured && snapshot.board_align_active;
  const mountStatus = !connected || error || oldFirmware ? "Mounting status unavailable"
    : !fresh ? "Waiting for a fresh report"
    : !mountingReported ? "Mounting status unavailable"
    : snapshot.board_align_reboot_required === true ? "Configured and active offsets differ. Restart required for activation."
    : snapshot.board_align_reboot_required === false ? "Configured and active offsets match"
    : "Restart status unknown";

  return (
    <div className="panel sensor-page">
      <PageStateHeader title="Live Sensors & Calibration" status={<>
        <span className="badge">{connected ? "Connected" : "Disconnected"}</span>
        <span>{mountStatus}</span>
        {connected && mountDraftDirty && <strong>Local mounting edits</strong>}
      </>} />
      <nav aria-label="Sensor sections" className="sensor-actions">
        <a href="#sensor-live">Reported attitude</a>
        <a href="#sensor-mount">Mounting offsets</a>
        <a href="#sensor-storage">Storage & restart status</a>
        <a href="#sensor-calibration">Calibration</a>
      </nav>
      <p className="muted">Save to controller keeps applied settings. For backups and recovery, open Setup → Storage &amp; backups.</p>
      {commandError && <p role="alert">Command failed: {commandError}</p>}
      {/* W4-001: detected gyro type from the additive gyro_type field (display only). */}
      <p data-gyro-type="sensors">
        {connected && snapshot && !fresh ? "Last reported gyro (stale)" : "Detected gyro"}: <strong>{connected && snapshot ? parseGyroType(snapshot.rawText) : "unknown"}</strong>
      </p>

      {snapshot?.cal_bench_relaxed && <p role="alert" style={{border:"2px solid currentColor",padding:"12px"}}>
        <strong>EXPERIMENTAL BENCH-ONLY CALIBRATION — NOT FOR FLIGHT.</strong> Relaxed pose limits are enabled.
        Apply can install a diagnostic correction, not a flight-qualified calibration. Keep propellers removed;
        firmware arming is disabled. Pair limit: 0.10 g; pose-component limit: 0.15 g. RAM-only.
      </p>}
      {/* Banner message */}
      <p
        role="status"
        className={
          oldFirmware || error || !connected
            ? "banner-warn"
            : !fresh
            ? "banner-warn"
            : !gyroOk
            ? "banner-warn"
            : "muted"
        }
      >
        {!connected
          ? "Disconnected. Live values cleared. See Connect for the last reported error."
          : oldFirmware
          ? "Update firmware required — sensor telemetry protocol not supported by this firmware version."
          : error
          ? `Telemetry unavailable. ${error}. No current readings to display.`
          : !fresh
          ? "Waiting for fresh telemetry… (stale or unavailable)"
          : !gyroOk
          ? `Gyro health check failed (${snapshot?.cal_reason || "gyro error"}).`
          : `Receiving live sensor data (~${fps} FPS)`}
      </p>

      {/* Preflight Safety Gates */}
      <div
        style={{
          background: "#1e293b",
          padding: "12px 16px",
          borderRadius: "8px",
          marginBottom: "16px",
          display: "flex",
          gap: "24px",
          flexWrap: "wrap",
          alignItems: "center",
        }}
      >
        <label style={{ display: "flex", alignItems: "center", gap: "8px", cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={propsOff}
            onChange={(e) => setPropsOff(e.target.checked)}
          />
          <strong>Props removed / Bench safety confirmed</strong>
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: "8px", cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={stationary}
            onChange={(e) => setStationary(e.target.checked)}
          />
          <strong>Stationary on flat bench confirmed</strong>
        </label>
      </div>

      <section id="sensor-live" aria-label="Reported attitude">
      <h3>Live attitude</h3>
      <p className="muted" data-testid="sample-state" aria-live="off">
        {fresh && snapshot ? `Sample ${snapshot.sample_seq} · age at receipt ${snapshot.sensor_age_ms} ms` : 'No fresh sample'}
      </p>
      <p>The picture follows reported attitude. Editing a mounting offset does not rotate the preview.
        In the angled view, FRONT and BACK can overlap or swap vertical order. Use the side view to read pitch.
        Use a fixed preview heading to isolate roll and pitch on screen. The reported angles stay unchanged. Without relative yaw the view uses a fixed heading.</p>
      <div style={{ display: "flex", gap: 24, flexWrap: "wrap", alignItems: "center" }}>
        <div style={{ flex: "1 1 320px", maxWidth: 520 }}>
          <div className="sensor-actions">
            <button type="button" aria-pressed={fixedHeading} disabled={!hasFreshCorrectVectors || !yawAvailable}
              onClick={() => setFixedHeading(value => !value)}>Fix preview heading</button>
            <span data-testid="heading-mode">{!hasFreshCorrectVectors ? 'View unavailable' :
              fixedHeading || !yawAvailable ? 'Roll and pitch only' : 'Following relative yaw'}</span>
          </div>
          <PitchProfile pitch={hasFreshCorrectVectors ? pitch : null}/>
          <AircraftAttitudeView roll={roll} pitch={pitch} yaw={fixedHeading ? 0 : yaw} ready={hasFreshCorrectVectors}/>
          <p className="muted" style={{ marginTop: "6px", fontSize: "0.85rem" }}>
            Solid blue arrow = FRONT; dashed tail = BACK. Logical QUADX motors:
            M1 rear-right, M2 front-right, M3 rear-left, M4 front-left. These labels do not verify ESC wiring.
          </p>
        </div>

        <div style={{ flex: "1 1 260px" }}>
          <div className="status-grid">
            <div className="status-card">
              <div className="k">Roll</div>
              <div className="v">{hasFreshCorrectVectors ? `${roll.toFixed(1)}°` : "—"}</div>
            </div>
            <div className="status-card">
              <div className="k">Pitch</div>
              <div className="v">{hasFreshCorrectVectors ? `${pitch.toFixed(1)}°` : "—"}</div>
            </div>
            <div className="status-card">
              <div className="k">Yaw (relative)</div>
              <div className="v" data-yaw-readout="true">{hasFreshCorrectVectors&&yawAvailable?`${yaw.toFixed(1)}°`:"—"}</div>
            </div>
            <div className="status-card">
              <div className="k">Total Accel</div>
              <div className="v">{magnitude !== null ? `${magnitude.toFixed(3)} g` : "—"}</div>
            </div>
            <div className="status-card">
              <div className="k">Gyro Calibrated</div>
              <div className="v">
                {fresh ? (snapshot?.gyro_calibrated ? "yes" : "no") : "—"}
              </div>
            </div>
            <div className="status-card">
              <div className="k">Accel Calibrated</div>
              <div className="v">
                {fresh ? (snapshot?.accel_calibrated ? (snapshot.cal_bench_relaxed ? "BENCH ONLY" : "yes") : "no") : "—"}
              </div>
            </div>
          </div>

          <p className="muted" data-yaw-note="true">
            {!fresh?"Relative yaw unavailable without fresh telemetry.":yawAvailable?"Gyro-relative yaw, not a compass heading. It drifts over time and resets on controller reboot.":"Relative yaw unavailable: update the controller firmware as well as the configurator."}
            {" "}The existing limited-tilt estimator can pause near vertical pitch.
          </p>

          <table
            style={{
              width: "100%",
              fontVariantNumeric: "tabular-nums",
              marginTop: "12px",
            }}
          >
            <thead>
              <tr>
                <th>Axis</th>
                <th>Gyro (°/s)</th>
                <th>Accel (g)</th>
                <th>Before correction (g)</th>
              </tr>
            </thead>
            <tbody>
              {["X / roll", "Y / pitch", "Z / yaw"].map((axis, i) => (
                <tr key={axis}>
                  <td>{axis}</td>
                  <td>{fresh ? formatFloat(gyro?.[i], 2) : "—"}</td>
                  <td>{fresh ? formatFloat(acc?.[i], 3) : "—"}</td>
                  <td>{fresh ? formatFloat(rawAcc?.[i], 3) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      </section>
      <BoardOrientationPanel key={connected ? session : "offline"} snapshot={snapshot} fresh={fresh} gate={checkActionGates("mounting_set",gateCtx)} command={command} onDirty={setMountDraftDirty} dirtyRef={connected ? dirtyRef : undefined}/>
      <div id="sensor-storage">
        <StoragePanel key={connected ? session : "offline"} sensorReview requiredScope="accel_calibration" onPending={setStoragePending}
          blocked={pending || !fresh || snapshot?.cal_manual === true || mountDraftDirty}
          revision={storageRevision.current} onRestored={() => pollDetailedCalibration(showDiagnostics)}/>
      </div>
      <section id="sensor-calibration" aria-label="Calibration">
      <h3>Calibration</h3>
      {!fresh && <p role="status">Current calibration unavailable. Any retained progress is from the last report.</p>}
      <p>Gyro and accelerometer results are independent. A calibration flag does not verify mounting offsets.</p>

      {/* Gyro Calibration Section */}
      <h3 style={{ marginTop: "24px" }}>Gyro Calibration</h3>
      <p>
        Set the quad down and keep it completely still. Gyro calibration measures angular-rate offsets;
        it does not require the accelerometer to be calibrated first and does not establish flight readiness.
      </p>
      <div style={{ display: "flex", gap: "12px", alignItems: "center", flexWrap: "wrap" }}>
        <button
          disabled={!gyroGate.allowed}
          onClick={() => void command("calibrate_gyro")}
        >
          {pending ? "Sending command…" : "Calibrate gyro"}
        </button>
        {calState === "gyro" && (
          <button disabled={!accelCancelGate.allowed} onClick={()=>void command("calibration_cancel")}>
            Cancel gyro calibration
          </button>
        )}
        {fresh && calState === "gyro" && (
          <span className="muted">
            Calibrating gyro: {calSamples}/{calRequired} samples {calReason ? `(${calReason})` : ""}
          </span>
        )}
      </div>

      {!gyroGate.allowed && calState!=="gyro" && (
        <p className="muted" style={{ fontSize: "0.85rem", marginTop: "4px" }}>
          Blocked: {gyroGate.reasons.join("; ")}
        </p>
      )}

      {calState==="gyro" && <p className="muted">{fresh ? "Keep still while samples accumulate, or use Cancel gyro calibration above. " : "Current gyro calibration progress unknown. "}Cancel preserves applied coefficients but discards unfinished face captures.</p>}

      <h3 style={{marginTop:"28px"}}>Accelerometer level calibration</h3>
      <p>Place the board upright on a known level surface and keep it still. This applies a stationary offset so that level reads 0, 0, +1 g. Gravity is retained; scale is not measured by a single pose.</p>
      <p>Gyro calibration subtracts stationary rotation bias automatically. Level calibration is separate, replaces accelerometer offsets and resets scales to 1. Previous applied coefficients survive a failed or cancelled attempt.</p>
      <button disabled={!levelGate.allowed} onClick={()=>void command("calibrate_accel level")}>Calibrate accelerometer level</button>
      {calState==="accel_level" && <>
        <span role="status">{fresh
          ? ` Collecting stationary level samples: ${calSamples}/${calRequired}. ${calReason}`
          : "Current level calibration progress unknown."}</span>
        <button disabled={!accelCancelGate.allowed} onClick={()=>void command("calibration_cancel")}>Cancel level calibration</button>
      </>}
      {!levelGate.allowed && calState!=="accel_level" && <p className="muted">{levelGate.reasons.join("; ")}</p>}
      <p role="status">{!fresh?"Calibration status unavailable":snapshot?.cal_manual?"Calibration session active. Previously applied correction is retained until success.":snapshot?.calibration_storage==="flash-verified"?"Accelerometer correction saved in flash. This is not flight qualification.":snapshot?.calibration_storage==="unsaved"?"Accelerometer correction applied in RAM. Use Save to controller to keep it after power loss.":snapshot?.accel_calibrated?"Accelerometer correction applied; storage status: "+snapshot.calibration_storage:"No accelerometer correction applied."}</p>
      <p>Gyro offset applied: {fresh?(snapshot?.gyro_bias_applied===undefined?"not separately reported":snapshot.gyro_bias_applied?"yes":"no"):"unavailable"}. Gyro readiness can be temporarily withheld during any manual calibration session.</p>
      {fresh && snapshot?.cal_apply_detail && <p role="status">Calibration result: {snapshot.cal_apply_detail}</p>}
      <details className="six-face">
      <summary>Advanced: six-face offset and scale calibration</summary>
      {/* Accelerometer 6-Face Calibration Section */}
      <h3 style={{ marginTop: "28px" }}>Accelerometer 6-Face Calibration</h3>

      {/* Manual Calibration Guidance & Mandatory Notices */}
      <div
        style={{
          background: "#0f172a",
          borderLeft: "4px solid #38bdf8",
          padding: "12px 16px",
          marginBottom: "16px",
          borderRadius: "4px",
          fontSize: "0.9rem",
          lineHeight: "1.4",
        }}
      >
        <p style={{ margin: "0 0 8px 0" }}>
          <strong>Important Calibration Instructions & Diagnostics:</strong>
        </p>
        <ul style={{ margin: "0", paddingLeft: "20px" }}>
          <li>
            <strong>RAW Selected Signed Axis Dominates:</strong> When capturing each face, align the
            aligned, pre-correction axis directly vertical (+X, -X, +Y, -Y, +Z, -Z) against gravity. Do
            not rely on assumed board frame front alignment, as board rotation settings may differ.
          </li>
          <li>
            <strong>Table-Flat Disclaimer:</strong> Resting the quad flat on a table only
            provides at most one face. Choose its sign from the live raw readings, not a mounting assumption. One position does NOT calibrate all six faces.
          </li>
          <li>
            <strong>Raw Capture Is Not Corrected Gravity:</strong> A raw reading near 0.8 g
            on one face and 1.2 g on its opposite can be an offset. The updated firmware
            can stage bounded raw measurements, but Apply requires all six stationary
            faces to agree on one offset/scale solution. Gyro bias calibration is separate from accelerometer calibration;
            a calibrated gyro does not mean the accelerometer or flight checks passed.
            A large accepted offset needs investigation; it is not proof of bad hardware or flight qualification.
          </li>
          <li>
            <strong>Apply, then Save:</strong> Successful Apply updates RAM. Use Save to controller only when the connected firmware advertises flash storage, then verify after a full power cycle. Gyro bias is recalibrated at startup, not saved. Pre-correction samples and incomplete candidates are never saved.
          </li>
        </ul>
      </div>

      <p>Green cards mean <strong>captured</strong>, not calibrated. Apply must validate all six measurements together.</p>
      {snapshot?.cal_apply_detail && <p role="status" style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>
        <strong>{snapshot.accel_calibrated?(snapshot.cal_bench_relaxed?"Experimental bench Apply result":"Last Apply result"):"Apply diagnostics"}{fresh?"":" (stale)"}:</strong> {snapshot.cal_apply_detail}
      </p>}
      {/* 6-Face Controls & Progress */}
      <div style={{ marginBottom: "16px" }}>
        <div
          style={{
            display: "flex",
            gap: "12px",
            alignItems: "center",
            flexWrap: "wrap",
            marginBottom: "12px",
          }}
        >
          <button
            disabled={!accelStartGate.allowed || isAccelCalActive}
            onClick={() => void command("calibrate_accel start")}
          >
            Start 6-Face Calibration
          </button>

          <button
            disabled={!accelApplyGate.allowed}
            onClick={() => void command("calibrate_accel apply")}
          >
            Apply Calibration (All 6 Faces)
          </button>

          <button
            disabled={!accelCancelGate.allowed}
            onClick={() => void command("calibration_cancel")}
          >
            Cancel Calibration
          </button>
        </div>

        <div className="face-window" data-testid="face-window">
          <strong>{facesLive ? faceCount + " of 6 faces captured" : "Six-face status"}</strong>
          <p role="status">{faceFeedback}</p>
          {selected && calRequired > 0 && <>
            <label>{poses[selected.key].name} ({selected.shortLabel}) &middot; {calSamples} / {calRequired} sensor samples
              <progress max={calRequired} value={Math.min(calSamples,calRequired)} />
            </label>
            {calRequired === 500 && <p>Minimum 0.5 seconds of continuous data. The count can finish before the time and quality checks.</p>}
            <p>After an interruption the controller starts this window again. Other captured faces stay in the active session.</p>
          </>}
          {faceFresh && (isAccelCalActive || calState === "error") && calReason &&
            <small>Controller report: {calReason}</small>}
          {faceFresh && calState === "accel_wait" && !accelFaceGate.allowed &&
            <p>{accelFaceGate.reasons.join(". ")}</p>}
          {faceFresh && !isAccelCalActive && !accelStartGate.allowed &&
            <p>{accelStartGate.reasons.join(". ")}</p>}
          <p className="muted">Limits on this firmware: 30 seconds per capture and 5 minutes per session. A lost connection can end the session sooner. Cancel clears all pending faces. Replacing a face clears its previous capture immediately.</p>
        </div>
      </div>

      <div className="pose-note">
        <strong>Reference poses only &middot; mounting unverified</strong>
        <p>Blue marks the nose. L and R are the aircraft's left and right when facing forward. Gold marks the top.</p>
        <p>Pictures assume the aligned sensor frame matches the aircraft and upright reads positive Z. The controller checks the signed sensor reading shown under each picture. If they disagree, the picture cannot confirm the pose.</p>
      </div>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 225px), 1fr))",
          gap: "12px",
          marginBottom: "16px",
        }}
      >
        {AXIS_FACES.map((face) => {
          const captured = facesLive && isFaceCaptured(calFaces, face.index);
          const isCurrentFace = collectingFace && calFace === face.index;

          return (
            <div
              key={face.key}
              data-pose={face.key} data-state={isCurrentFace ? "requested" : captured ? "captured" : "idle"}
              style={{
                background: isCurrentFace ? "#1e3a8a" : captured ? "#064e3b" : "#1e293b",
                border: isCurrentFace
                  ? "2px solid #3b82f6"
                  : captured
                  ? "1px solid #10b981"
                  : "1px solid #334155",
                borderRadius: "8px",
                padding: "12px",
                display: "flex",
                flexDirection: "column",
                gap: "8px",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <strong>{poses[face.key].name}</strong>
                {captured ? (
                  <span style={{ color: "#10b981", fontWeight: "bold" }}>Captured</span>
                ) : (
                  <span className="muted" style={{ fontSize: "0.8rem" }}>
                    {isCurrentFace ? "Requested" : facesLive ? "Pending" : "Preview"}
                  </span>
                )}
              </div>
              <PoseGuide code={face.key}/>
              <p className="muted" style={{ fontSize: "0.85rem", margin: 0 }}>
                Aligned reading &middot; <code>{face.shortLabel}</code>
              </p>
              <button
                style={{ marginTop: "auto" }}
                disabled={!accelFaceGate.allowed}
                onClick={() => void command(`calibrate_accel ${face.key}`)}
              >
                {(isCurrentFace ? "Collecting " : captured ? "Replace " : "Capture ") + poses[face.key].name}
              </button>
            </div>
          );
        })}
      </div>

      </details>

      </section>
      {reply && fresh && (
        <p role="status" style={{ marginTop: "8px" }}>
          Command response: <code>{reply}</code>
        </p>
      )}

      {/* Diagnostics / Collapsible Config View */}
      <div style={{ marginTop: "28px" }}>
        <button
          onClick={() => setShowDiagnostics((prev) => !prev)}
          style={{ background: "transparent", border: "1px stroke #475569", color: "#94a3b8" }}
        >
          {showDiagnostics ? "Hide Sensor Diagnostics" : "Show Sensor Diagnostics & Coefficients"}
        </button>

        {showDiagnostics && !fresh && <p>Waiting for a complete, fresh report.</p>}
        {showDiagnostics && fresh && snapshot && (
          <div
            style={{
              background: "#0f172a",
              padding: "12px 16px",
              borderRadius: "8px",
              marginTop: "12px",
              fontFamily: "monospace",
              fontSize: "0.85rem",
            }}
          >
            <p style={{ margin: "0 0 6px 0" }}>
              Sensor Chip: <strong>{snapshot.sensor_chip ?? "Unknown"}</strong> | Protocol Version:{" "}
              <strong>{snapshot.sensors_version}</strong> | Storage:{" "}
              <strong>{snapshot.calibration_storage}</strong>
            </p>
            <p style={{ margin: "0 0 6px 0" }}>
              Gyro Bias: <code>{formatFloat(snapshot.gyro_bias?.[0], 3)}, {formatFloat(snapshot.gyro_bias?.[1], 3)}, {formatFloat(snapshot.gyro_bias?.[2], 3)}</code>
            </p>
            <p style={{ margin: "0 0 6px 0" }}>
              Accel Bias: <code>{formatFloat(snapshot.accel_bias?.[0], 3)}, {formatFloat(snapshot.accel_bias?.[1], 3)}, {formatFloat(snapshot.accel_bias?.[2], 3)}</code>
            </p>
            <p style={{ margin: "0 0 6px 0" }}>
              Accel Scale: <code>{formatFloat(snapshot.accel_scale?.[0], 4)}, {formatFloat(snapshot.accel_scale?.[1], 4)}, {formatFloat(snapshot.accel_scale?.[2], 4)}</code>
            </p>
            <p style={{ margin: "0" }}>
              Hex Readbacks: Gyro Config <code>{snapshot.mpu_gyro_config ?? "N/A"}</code> | Accel
              Config <code>{snapshot.mpu_accel_config ?? "N/A"}</code>
            </p>
            <p>Sensor-frame counts before rotation: <code>{snapshot.accel_counts?.join(" ") ?? "Not reported by this firmware"}</code>. Counts/g: {snapshot.accel_counts_per_g ?? "not reported"}.</p>
            <p>Acceleration register bytes: <code>{snapshot.accel_register_bytes ?? "not reported"}</code>. The g-valued before-correction readings are already scaled and aligned.</p>
            <p>Calibration policy: <strong>{snapshot.cal_bench_relaxed===true?"RELAXED BENCH ONLY — never flight-qualified":snapshot.cal_bench_relaxed===false?"Standard checks":"Not reported by this firmware"}</strong></p>
            <h4>Captured aligned pre-correction faces (g), not applied coefficients</h4>
            {snapshot.cal_raw_faces ? <table style={{width:"100%",textAlign:"left"}}>
              <thead><tr><th>Face</th><th>Raw X</th><th>Raw Y</th><th>Raw Z</th></tr></thead>
              <tbody>{AXIS_FACES.map(face=>{
                const v=snapshot.cal_raw_faces?.[face.index];
                return <tr key={face.key}><td>{face.shortLabel}</td>{v?v.map((n,i)=><td key={i}>{formatFloat(n,5)}</td>):<td colSpan={3}>{isFaceCaptured(snapshot.cal_faces,face.index)?"Unavailable":"Not captured"}</td>}</tr>;
              })}</tbody>
            </table>:<p>Staged numerical diagnostics unavailable from this firmware.</p>}
            <p>Candidate bias (g): {snapshot.cal_candidate_valid?formatVector(snapshot.cal_candidate_bias!,5):"Unavailable until a finite calibration solve"}</p>
            <p>Candidate scale: {snapshot.cal_candidate_valid?formatVector(snapshot.cal_candidate_scale!,5):"Unavailable"}. Candidates are not necessarily accepted.</p>
            <DiagnosticCopy key={session} rawText={snapshot.rawText} sample={snapshot.sample_seq}/>
            <details><summary>Plain-text report {fresh?"":"(stale)"}</summary>
              <textarea aria-label="Calibration diagnostic report" readOnly value={snapshot.rawText??""} rows={12} style={{width:"100%"}} />
            </details>
          </div>
        )}
      </div>
    </div>
  );
}

/** Side elevation of reported pitch only. SVG Y increases downwards. */
function PitchProfile({pitch}: {pitch: number | null}) {
  if (pitch === null || !Number.isFinite(pitch) || Math.abs(pitch) > 90) {
    return <p data-testid="pitch-profile">Side view unavailable</p>;
  }
  const degrees = Number(pitch.toFixed(1));
  const direction = degrees > 0 ? "Nose up" : degrees < 0 ? "Nose down" : "Level";
  const label = direction + " (" + (degrees > 0 ? "+" : "") + degrees.toFixed(1) + "°)";
  return (
    <figure style={{margin:"1rem 0", textAlign:"center"}} data-testid="pitch-profile">
      <figcaption>Side view &middot; Reported pitch <strong>{label}</strong></figcaption>
      <svg viewBox="0 0 260 154" width="260" style={{maxWidth:"100%"}} role="img"
           aria-label={"Pitch only. " + label + ". Arrow points to the nose."}>
        <path d="M22 77H238" stroke="currentColor" strokeDasharray="5 4" opacity=".5"/>
        <g transform={"rotate(" + (-degrees) + " 130 77)"} data-testid="pitch-axis">
          <path d="M75 77H179 M75 69V85" stroke="currentColor" strokeWidth="4" strokeLinecap="round"/>
          <path d="M195 77L173 66V88Z" fill="currentColor"/>
        </g>
        <circle cx="130" cy="77" r="5" fill="currentColor"/>
      </svg>
      <div className="muted">Arrow points to the nose. Dashed line marks level. Roll and yaw are excluded.</div>
    </figure>
  );
}

// Reference model only. The capture key is the signed, aligned raw channel.
// Project the documented forward/right/down frame with upright gravity at +Z.
type Point = [number,number];
const F:Point=[.79,-.35], R:Point=[.61,.45], D:Point=[0,.88];
const flip=([x,y]:Point):Point=>[-x,-y];
const poses: Record<string,{name:string; axes:[Point,Point,Point]}> = {
  "+x":{name:"Nose down",axes:[D,R,flip(F)]},
  "-x":{name:"Nose up",axes:[flip(D),R,F]},
  "+y":{name:"Right side down",axes:[F,D,flip(R)]},
  "-y":{name:"Left side down",axes:[F,flip(D),R]},
  "+z":{name:"Upright",axes:[F,R,D]},
  "-z":{name:"Upside down",axes:[F,flip(R),flip(D)]},
};

function PoseGuide({code}:{code:string}){
  const {name,axes:[front,right,down]}=poses[code];
  const project=(x:number,y:number,z=0):Point=>[
    116+x*front[0]+y*right[0]+z*down[0],
    82+x*front[1]+y*right[1]+z*down[1]
  ];
  const markers:[string,Point,string][]=[
    ["NOSE",project(75,0),"#80dcff"],["L",project(0,-73),"#fff"],
    ["R",project(0,73),"#fff"],["TOP",project(0,0,-72),"#ffdc8b"]
  ];
  return <svg className="pose-art" viewBox="0 0 232 166" role="img"
    aria-label={name+" in the reference frame. Blue nose, left L, right R, gold top."}>
    <path d="M15 58V29m-5 6 5-6 5 6" stroke="#a5b9cf" fill="none" strokeWidth="2"/>
    <text x="15" y="72" fill="#a5b9cf">UP</text>
    {[-1,1].flatMap(i=>[-1,1].map(j=>{
      const [x,y]=project(i*34,j*34);
      return <g key={i+":"+j}>
        <path d={"M116 82L"+x+" "+y} stroke="#859bb4" strokeWidth="8" strokeLinecap="round"/>
        <circle cx={x} cy={y} r="11" fill="#142033" stroke={i>0?"#80dcff":"#8193ad"} strokeWidth="2"/>
        <circle cx={x} cy={y} r="4" fill="#aec3db"/>
      </g>;
    }))}
    <polygon points={[[24,0],[10,14],[-19,12],[-19,-12],[10,-14]].map(([a,b])=>project(a,b).join(",")).join(" ")}
      fill="#344f6e" stroke="#e4edf7" strokeWidth="1.5"/>
    {markers.map(([label,[x,y],color])=>
      <g key={label} data-marker={label}>
        <line x1="116" y1="82" x2={x} y2={y} stroke={color} strokeWidth={label==="NOSE"?3:1.3}
          strokeDasharray={label==="TOP"?"4 3":undefined}/>
        <text x={x} y={y+4} fill={color}>{label}</text>
      </g>)}
    <circle cx="116" cy="82" r="4" fill="#ffdc8b"/>
  </svg>;
}
