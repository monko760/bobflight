/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * In-app Blackbox trace viewer: three synchronized SVG panes, event markers,
 * zoom/pan, and a flight summary. Offline file bytes only; never talks to the FC.
 */
import { useCallback, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from "react";
import {
  blackboxTraceEvents,
  decodeBfEvents,
  downsampleMinMax,
  nearestSampleIndex,
  summarizeBlackboxTrace,
  type BlackboxSample,
  type BlackboxTrace,
} from "@bobflight/protocol";

export const TRACE_PLOT_WIDTH = 800;
const PLOT_HEIGHT = 168;
const PAD = { l: 48, r: 12, t: 10, b: 22 };
const AXIS_NAMES = ["Roll", "Pitch", "Yaw"] as const;
const MODE_NAMES = ["angle", "acro", "horizon"] as const;
const FAILSAFE_NAMES = ["idle", "hold", "procedure"] as const;

export interface BlackboxTraceViewerProps {
  trace: BlackboxTrace | null;
  error: string | null;
  loading?: boolean;
  onPickFile: (file: File) => void;
  onClear?: () => void;
}

interface ViewWindow {
  tStart: number;
  tEnd: number;
}

function clampWindow(fullStart: number, fullEnd: number, tStart: number, tEnd: number): ViewWindow {
  const span = Math.max(1e-9, fullEnd - fullStart);
  let a = tStart;
  let b = tEnd;
  if (!(b > a)) {
    a = fullStart;
    b = fullEnd;
  }
  const width = Math.min(span, Math.max(span / 500, b - a));
  if (a < fullStart) {
    a = fullStart;
    b = a + width;
  }
  if (b > fullEnd) {
    b = fullEnd;
    a = b - width;
  }
  if (a < fullStart) a = fullStart;
  return { tStart: a, tEnd: b };
}

function seriesTimes(samples: BlackboxSample[]): Float64Array {
  const t = new Float64Array(samples.length);
  for (let i = 0; i < samples.length; i++) t[i] = samples[i].timeS;
  return t;
}

function seriesValues(samples: BlackboxSample[], pick: (s: BlackboxSample) => number): Float64Array {
  const v = new Float64Array(samples.length);
  for (let i = 0; i < samples.length; i++) v[i] = pick(samples[i]);
  return v;
}

function yRange(values: number[]): { min: number; max: number } {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: -1, max: 1 };
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 1;
    return { min: min - pad, max: max + pad };
  }
  const pad = (max - min) * 0.08;
  return { min: min - pad, max: max + pad };
}

function xOf(t: number, view: ViewWindow): number {
  return PAD.l + ((t - view.tStart) / (view.tEnd - view.tStart)) * (TRACE_PLOT_WIDTH - PAD.l - PAD.r);
}

function yOf(v: number, min: number, max: number): number {
  return PAD.t + (1 - (v - min) / (max - min)) * (PLOT_HEIGHT - PAD.t - PAD.b);
}

function pathFor(
  times: ArrayLike<number>,
  values: ArrayLike<number>,
  view: ViewWindow,
  yMin: number,
  yMax: number,
): string {
  const down = downsampleMinMax(times, values, view.tStart, view.tEnd, TRACE_PLOT_WIDTH - PAD.l - PAD.r);
  if (!down.buckets.length) return "";
  const parts: string[] = [];
  if (down.mode === "samples") {
    down.buckets.forEach((b, i) => {
      parts.push(`${i ? "L" : "M"}${xOf(b.minT, view).toFixed(2)},${yOf(b.min, yMin, yMax).toFixed(2)}`);
    });
  } else {
    down.buckets.forEach((b, i) => {
      const x = xOf((b.tStart + b.tEnd) / 2, view);
      const yMinB = yOf(b.max, yMin, yMax);
      const yMaxB = yOf(b.min, yMin, yMax);
      parts.push(`${i ? "L" : "M"}${x.toFixed(2)},${yMinB.toFixed(2)}`);
      parts.push(`L${x.toFixed(2)},${yMaxB.toFixed(2)}`);
    });
  }
  return parts.join(" ");
}

function clientXOf(e: { clientX: number; currentTarget: EventTarget | null }): number {
  const el = e.currentTarget as {
    getScreenCTM?: () => { a: number; e: number } | null;
    getBoundingClientRect?: () => { left: number; width: number };
  } | null;
  const ctm = el?.getScreenCTM?.();
  if (ctm && ctm.a > 0) return (e.clientX - ctm.e) / ctm.a;
  const rect = el?.getBoundingClientRect?.();
  const width = rect && rect.width > 0 ? rect.width : TRACE_PLOT_WIDTH;
  const left = rect ? rect.left : 0;
  return ((e.clientX - left) / width) * TRACE_PLOT_WIDTH;
}

function timeAtX(x: number, view: ViewWindow): number {
  const inner = TRACE_PLOT_WIDTH - PAD.l - PAD.r;
  const clamped = Math.min(TRACE_PLOT_WIDTH - PAD.r, Math.max(PAD.l, x));
  return view.tStart + ((clamped - PAD.l) / inner) * (view.tEnd - view.tStart);
}

function fmt(n: number, digits = 2): string {
  return Number.isFinite(n) ? n.toFixed(digits) : "—";
}

export function BlackboxTraceViewer({ trace, error, loading, onPickFile, onClear }: BlackboxTraceViewerProps) {
  const samples = trace?.samples ?? [];
  const fullStart = samples[0]?.timeS ?? 0;
  const fullEnd = samples.length ? samples[samples.length - 1].timeS : 1;
  const [axis, setAxis] = useState<0 | 1 | 2>(0);
  const [showUnfilt, setShowUnfilt] = useState(false);
  const [pidOn, setPidOn] = useState({ p: true, i: true, d: true, out: true });
  const [motorOn, setMotorOn] = useState({ m1: true, m2: true, m3: true, m4: true, thr: true });
  const [view, setView] = useState<ViewWindow>({ tStart: fullStart, tEnd: fullEnd });
  const [hoverT, setHoverT] = useState<number | null>(null);
  const [pinnedT, setPinnedT] = useState<number | null>(null);
  const drag = useRef<{ kind: "zoom" | "pan"; x0: number; t0: number; view: ViewWindow } | null>(null);
  const [dragX, setDragX] = useState<{ x0: number; x1: number } | null>(null);
  const summary = useMemo(() => (trace ? summarizeBlackboxTrace(trace) : null), [trace]);
  const events = useMemo(() => (trace ? blackboxTraceEvents(trace) : []), [trace]);
  const times = useMemo(() => seriesTimes(samples), [samples]);
  const cursorT = pinnedT ?? hoverT;
  const cursorIndex = cursorT === null || !samples.length ? -1 : nearestSampleIndex(samples, cursorT);
  const cursor = cursorIndex >= 0 ? samples[cursorIndex] : null;

  const applyView = useCallback(
    (next: ViewWindow) => setView(clampWindow(fullStart, fullEnd, next.tStart, next.tEnd)),
    [fullStart, fullEnd],
  );

  const zoomBy = (factor: number, center?: number) => {
    setView((prev) => {
      const mid = center ?? (prev.tStart + prev.tEnd) / 2;
      const half = ((prev.tEnd - prev.tStart) * factor) / 2;
      return clampWindow(fullStart, fullEnd, mid - half, mid + half);
    });
  };

  const panBy = (frac: number) => {
    setView((prev) => {
      const dt = (prev.tEnd - prev.tStart) * frac;
      return clampWindow(fullStart, fullEnd, prev.tStart + dt, prev.tEnd + dt);
    });
  };

  const onWheel = (e: ReactWheelEvent<SVGSVGElement>) => {
    e.preventDefault?.();
    const x = clientXOf(e);
    const center = timeAtX(x, view);
    zoomBy(e.deltaY > 0 ? 1.25 : 0.8, center);
  };

  const endDrag = () => {
    drag.current = null;
    setDragX(null);
  };

  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    e.preventDefault?.();
    const svg = e.currentTarget;
    svg.setPointerCapture?.(e.pointerId);
    const x = clientXOf(e);
    const pan = e.shiftKey || e.button === 1;
    drag.current = { kind: pan ? "pan" : "zoom", x0: x, t0: timeAtX(x, view), view };
    if (!pan) setDragX({ x0: x, x1: x });
  };

  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const x = clientXOf(e);
    setHoverT(timeAtX(x, view));
    const d = drag.current;
    if (!d) return;
    if (d.kind === "pan") {
      const dt = timeAtX(d.x0, d.view) - timeAtX(x, d.view);
      applyView({ tStart: d.view.tStart + dt, tEnd: d.view.tEnd + dt });
    } else {
      setDragX({ x0: d.x0, x1: x });
    }
  };

  const onPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    const x = clientXOf(e);
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    endDrag();
    if (!d) return;
    if (d.kind === "zoom" && Math.abs(x - d.x0) > 8) {
      const t0 = timeAtX(Math.min(d.x0, x), d.view);
      const t1 = timeAtX(Math.max(d.x0, x), d.view);
      applyView({ tStart: t0, tEnd: t1 });
    } else {
      setPinnedT(timeAtX(x, view));
    }
  };

  const onPointerCancel = (e: ReactPointerEvent<SVGSVGElement>) => {
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    endDrag();
  };

  const gyroSeries = useMemo(() => {
    if (!samples.length) return [];
    const rows = [
      { key: "gyro", label: `Gyro ${AXIS_NAMES[axis]}`, color: "#60a5fa", values: seriesValues(samples, (s) => s.gyroAdc[axis]), on: true },
      { key: "setpoint", label: `Setpoint ${AXIS_NAMES[axis]}`, color: "#fbbf24", values: seriesValues(samples, (s) => s.setpoint[axis]), on: true },
      { key: "unfilt", label: `Unfiltered ${AXIS_NAMES[axis]}`, color: "#a78bfa", values: seriesValues(samples, (s) => s.gyroUnfilt[axis]), on: showUnfilt },
    ];
    return rows.filter((r) => r.on);
  }, [samples, axis, showUnfilt]);

  const pidSeries = useMemo(() => {
    if (!samples.length) return [];
    return [
      { key: "p", label: "P", color: "#f87171", values: seriesValues(samples, (s) => s.axisP[axis]), on: pidOn.p },
      { key: "i", label: "I", color: "#34d399", values: seriesValues(samples, (s) => s.axisI[axis]), on: pidOn.i },
      { key: "d", label: "D", color: "#38bdf8", values: seriesValues(samples, (s) => s.axisD[axis]), on: pidOn.d },
      { key: "out", label: "Output", color: "#fbbf24", values: seriesValues(samples, (s) => s.bfOutput[axis]), on: pidOn.out },
    ].filter((r) => r.on);
  }, [samples, axis, pidOn]);

  const motorSeries = useMemo(() => {
    if (!samples.length) return [];
    return [
      { key: "m1", label: "M1", color: "#f87171", values: seriesValues(samples, (s) => s.motorPct[0]), on: motorOn.m1 },
      { key: "m2", label: "M2", color: "#60a5fa", values: seriesValues(samples, (s) => s.motorPct[1]), on: motorOn.m2 },
      { key: "m3", label: "M3", color: "#34d399", values: seriesValues(samples, (s) => s.motorPct[2]), on: motorOn.m3 },
      { key: "m4", label: "M4", color: "#fbbf24", values: seriesValues(samples, (s) => s.motorPct[3]), on: motorOn.m4 },
      { key: "thr", label: "Throttle", color: "#e879f9", values: seriesValues(samples, (s) => s.throttlePct), on: motorOn.thr },
    ].filter((r) => r.on);
  }, [samples, motorOn]);

  const renderPane = (
    id: string,
    title: string,
    yLabel: string,
    series: Array<{ key: string; label: string; color: string; values: Float64Array }>,
  ) => {
    const visibleVals: number[] = [];
    for (const s of series) {
      const down = downsampleMinMax(times, s.values, view.tStart, view.tEnd, TRACE_PLOT_WIDTH);
      for (const b of down.buckets) {
        visibleVals.push(b.min, b.max);
      }
    }
    const yr = yRange(visibleVals);
    const cursorX = cursor ? xOf(cursor.timeS, view) : null;
    return (
      <div className="bb-trace-pane" data-testid={`bb-trace-pane-${id}`}>
        <div className="bb-trace-pane-title">
          <strong>{title}</strong>
          <span className="muted">{yLabel}</span>
        </div>
        <svg
          data-testid={`bb-trace-svg-${id}`}
          viewBox={`0 0 ${TRACE_PLOT_WIDTH} ${PLOT_HEIGHT}`}
          width="100%"
          height={PLOT_HEIGHT}
          role="img"
          aria-label={title}
          onWheel={onWheel}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onPointerLeave={() => { if (!drag.current) setHoverT(null); }}
        >
          {[0, 0.25, 0.5, 0.75, 1].map((f) => {
            const y = PAD.t + f * (PLOT_HEIGHT - PAD.t - PAD.b);
            const v = yr.max - f * (yr.max - yr.min);
            return (
              <g key={f}>
                <line x1={PAD.l} x2={TRACE_PLOT_WIDTH - PAD.r} y1={y} y2={y} stroke="#2c3a4f" />
                <text x={4} y={y + 4} fill="#8b9bb0" fontSize="10">
                  {fmt(v, 1)}
                </text>
              </g>
            );
          })}
          {[0, 0.5, 1].map((f) => {
            const t = view.tStart + f * (view.tEnd - view.tStart);
            const x = xOf(t, view);
            return (
              <g key={f}>
                <line x1={x} x2={x} y1={PAD.t} y2={PLOT_HEIGHT - PAD.b} stroke="#2c3a4f" />
                <text x={x} y={PLOT_HEIGHT - 6} fill="#8b9bb0" fontSize="10" textAnchor="middle">
                  {fmt(t, 3)}s
                </text>
              </g>
            );
          })}
          {events
            .filter((ev) => ev.timeS >= view.tStart && ev.timeS <= view.tEnd)
            .map((ev, i) => (
              <line
                key={`${ev.timeS}-${i}`}
                data-testid="bb-trace-event"
                x1={xOf(ev.timeS, view)}
                x2={xOf(ev.timeS, view)}
                y1={PAD.t}
                y2={PLOT_HEIGHT - PAD.b}
                stroke="#fb7185"
                strokeDasharray="3 3"
              />
            ))}
          {series.map((s) => (
            <path key={s.key} d={pathFor(times, s.values, view, yr.min, yr.max)} fill="none" stroke={s.color} strokeWidth="1.4" data-series={s.key} />
          ))}
          {dragX && (
            <rect
              x={Math.min(dragX.x0, dragX.x1)}
              width={Math.abs(dragX.x1 - dragX.x0)}
              y={PAD.t}
              height={PLOT_HEIGHT - PAD.t - PAD.b}
              fill="#3b82f633"
            />
          )}
          {cursorX !== null && <line data-testid="bb-trace-crosshair" x1={cursorX} x2={cursorX} y1={PAD.t} y2={PLOT_HEIGHT - PAD.b} stroke="#e7ecf1" />}
        </svg>
        <ul className="bb-trace-legend">
          {series.map((s) => (
            <li key={s.key}>
              <span style={{ background: s.color }} /> {s.label}
            </li>
          ))}
        </ul>
      </div>
    );
  };

  return (
    <section aria-labelledby="bb-trace-title" data-testid="bb-trace-viewer" className="bb-trace">
      <h3 id="bb-trace-title">In-app Blackbox trace viewer</h3>
      <p>
        Open a BobFlight onboard <code>.BBL</code> log or a flight-trace <code>.CSV</code> on this computer.
        The viewer works offline and never sends controller commands.
      </p>
      <p>
        <label className="bb-trace-file-label">
          Open log file
            <input
            data-testid="bb-trace-file"
            type="file"
            accept=".bbl,.BBL,.csv,text/csv,application/octet-stream"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onPickFile(file);
              if (e.target) e.target.value = "";
            }}
          />
        </label>{" "}
        {trace && onClear && (
          <button type="button" onClick={onClear}>
            Clear viewer
          </button>
        )}
        <span role="status">{loading ? " Reading file…" : null}</span>
      </p>
      {error && (
        <p role="alert" data-testid="bb-trace-error" className="banner-warn">
          Could not open this log. {error} Use “Open log file” to try another file.
        </p>
      )}
      {trace?.warning && (
        <p role="status" data-testid="bb-trace-truncation" className="banner-warn">
          {/* The parser reports a cut end marker and an incomplete frame with the same warning. */}
          {trace.warning.startsWith("This .BBL log ends with a truncated trailing frame")
            ? `The end of this log could not be read. Complete frames read: ${samples.length}. Trailing bytes skipped: ${trace.truncatedTrailingBytes}.`
            : trace.warning}
        </p>
      )}
      {trace && (
        <p data-testid="bb-trace-file-name">
          Open file: <code>{trace.fileName ?? "unnamed log"}</code>
        </p>
      )}
      {trace && (
        <p data-testid="bb-trace-source" style={{ overflowWrap: "anywhere" }}>
          {trace.source === "bbl" ? (
            <>
              Parsed as BBL · File header (unverified) · Board <bdi>{trace.header?.board?.trim() || "unavailable"}</bdi>
              {" · "}Firmware <bdi>{trace.header?.firmware?.trim() || "unavailable"}</bdi>
            </>
          ) : (
            "Parsed as CSV · Board and firmware unavailable from this import."
          )}
        </p>
      )}
      {summary && (
        <dl className="bb-trace-summary" data-testid="bb-trace-summary">
          <div>
            <dt>Duration</dt>
            <dd data-testid="bb-trace-stat-duration">{fmt(summary.durationS, 3)} s ({fmt(summary.durationMs, 1)} ms)</dd>
          </div>
          <div>
            <dt>Effective sample rate</dt>
            <dd data-testid="bb-trace-stat-rate">{fmt(summary.sampleRateHz, 1)} Hz</dd>
          </div>
          <div>
            <dt>{trace?.warning ? "Complete frames read" : "Frames"}</dt>
            <dd data-testid="bb-trace-stat-frames">
              {summary.frameCount} (I {summary.iFrames} / P {summary.pFrames})
            </dd>
          </div>
          <div>
            <dt>Peak gyro rate</dt>
            <dd data-testid="bb-trace-stat-gyro">{fmt(summary.peakGyroDegS, 1)} deg/s</dd>
          </div>
          <div>
            <dt>Motor output</dt>
            <dd data-testid="bb-trace-stat-motor">
              {fmt(summary.motorMinPct, 1)}% … {fmt(summary.motorMaxPct, 1)}%
            </dd>
          </div>
          <div>
            <dt>Dropped frames</dt>
            <dd data-testid="bb-trace-stat-dropped">{summary.droppedFrames}</dd>
          </div>
          <div>
            <dt>Armed time</dt>
            <dd data-testid="bb-trace-stat-armed">{fmt(summary.armedTimeS, 3)} s</dd>
          </div>
          <div>
            <dt>Event count</dt>
            <dd data-testid="bb-trace-stat-events">{summary.eventCount}</dd>
          </div>
        </dl>
      )}
      {trace && samples.length > 0 && (
        <>
          <div className="bb-trace-toolbar" data-testid="bb-trace-toolbar">
            <span>Axis</span>
            {AXIS_NAMES.map((name, i) => (
              <button key={name} type="button" data-testid={`bb-trace-axis-${name.toLowerCase()}`} aria-pressed={axis === i} onClick={() => setAxis(i as 0 | 1 | 2)}>
                {name}
              </button>
            ))}
            <label>
              <input type="checkbox" data-testid="bb-trace-toggle-unfilt" checked={showUnfilt} onChange={(e) => setShowUnfilt(e.target.checked)} /> Unfiltered gyro
            </label>
            <label>
              <input type="checkbox" data-testid="bb-trace-toggle-p" checked={pidOn.p} onChange={(e) => setPidOn((s) => ({ ...s, p: e.target.checked }))} /> P
            </label>
            <label>
              <input type="checkbox" data-testid="bb-trace-toggle-i" checked={pidOn.i} onChange={(e) => setPidOn((s) => ({ ...s, i: e.target.checked }))} /> I
            </label>
            <label>
              <input type="checkbox" data-testid="bb-trace-toggle-d" checked={pidOn.d} onChange={(e) => setPidOn((s) => ({ ...s, d: e.target.checked }))} /> D
            </label>
            <label>
              <input type="checkbox" data-testid="bb-trace-toggle-out" checked={pidOn.out} onChange={(e) => setPidOn((s) => ({ ...s, out: e.target.checked }))} /> Output
            </label>
            {(["m1", "m2", "m3", "m4", "thr"] as const).map((k) => (
              <label key={k}>
                <input
                  type="checkbox"
                  data-testid={`bb-trace-toggle-${k}`}
                  checked={motorOn[k]}
                  onChange={(e) => setMotorOn((s) => ({ ...s, [k]: e.target.checked }))}
                />{" "}
                {k === "thr" ? "Throttle" : k.toUpperCase()}
              </label>
            ))}
          </div>
          <div className="bb-trace-toolbar">
            <button type="button" data-testid="bb-trace-zoom-in" onClick={() => zoomBy(0.5)}>
              Zoom In
            </button>
            <button type="button" data-testid="bb-trace-zoom-out" onClick={() => zoomBy(2)}>
              Zoom Out
            </button>
            <button
              type="button"
              data-testid="bb-trace-zoom-reset"
              onClick={() => applyView({ tStart: fullStart, tEnd: fullEnd })}
            >
              Reset Zoom
            </button>
            <button type="button" data-testid="bb-trace-pan-left" onClick={() => panBy(-0.25)}>
              Pan Left
            </button>
            <button type="button" data-testid="bb-trace-pan-right" onClick={() => panBy(0.25)}>
              Pan Right
            </button>
            <label className="bb-trace-slider">
              View start
              <input
                data-testid="bb-trace-range"
                type="range"
                min={fullStart}
                max={Math.max(fullStart, fullEnd - (view.tEnd - view.tStart))}
                step={(fullEnd - fullStart) / 1000 || 0.001}
                value={view.tStart}
                onChange={(e) => {
                  const tStart = Number(e.target.value);
                  const width = view.tEnd - view.tStart;
                  applyView({ tStart, tEnd: tStart + width });
                }}
              />
            </label>
            <span data-testid="bb-trace-window">
              {fmt(view.tStart, 3)}–{fmt(view.tEnd, 3)} s
            </span>
          </div>
          {renderPane("gyro", "Gyro vs Setpoint", "deg/s", gyroSeries)}
          {renderPane("pid", "PID Terms", "normalized", pidSeries)}
          {renderPane("motors", "Motors & Throttle", "%", motorSeries)}
          {events.length > 0 && (
            <p data-testid="bb-trace-events">
              Events:{" "}
              {events
                .slice(0, 12)
                .map((ev) => `${ev.labels.join("/")} @ ${fmt(ev.timeS, 3)} s`)
                .join(" · ")}
              {events.length > 12 ? ` · +${events.length - 12} more` : ""}
            </p>
          )}
          <div className="bb-trace-cursor" data-testid="bb-trace-cursor">
            {cursor ? (
              <>
                <strong>
                  Cursor {fmt(cursor.timeS, 4)} s / {fmt(cursor.timeMs, 2)} ms
                </strong>
                <div>
                  Gyro R/P/Y {fmt(cursor.gyroAdc[0], 1)} / {fmt(cursor.gyroAdc[1], 1)} / {fmt(cursor.gyroAdc[2], 1)} deg/s
                </div>
                <div>
                  Setpoint R/P/Y {fmt(cursor.setpoint[0], 1)} / {fmt(cursor.setpoint[1], 1)} / {fmt(cursor.setpoint[2], 1)} deg/s
                </div>
                <div>
                  P/I/D/Out {fmt(cursor.axisP[axis], 3)} / {fmt(cursor.axisI[axis], 3)} / {fmt(cursor.axisD[axis], 3)} / {fmt(cursor.bfOutput[axis], 3)}
                </div>
                <div>
                  M1–M4 {cursor.motorPct.map((p, i) => `${fmt(p, 1)}% (${cursor.motorDshot[i]})`).join(" · ")}
                </div>
                <div>Throttle {fmt(cursor.throttlePct, 1)}%</div>
                <div>
                  Armed {cursor.bfArmed ? "yes" : "no"} · Mode {MODE_NAMES[cursor.bfMode] ?? cursor.bfMode} · Failsafe{" "}
                  {FAILSAFE_NAMES[cursor.bfFailsafe] ?? cursor.bfFailsafe}
                  {cursor.bfEvents ? ` · Events ${decodeBfEvents(cursor.bfEvents).join(", ")}` : ""}
                </div>
              </>
            ) : (
              "Hover or click a plot to inspect a sample."
            )}
          </div>
        </>
      )}
    </section>
  );
}
