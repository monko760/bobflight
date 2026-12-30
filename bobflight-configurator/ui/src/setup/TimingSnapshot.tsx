/* SPDX-License-Identifier: Apache-2.0 */
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { BobFlightHost } from "../protocol";
import { isGateNotSent } from "../protocol/commandGate";
import { appendReply, emptyHistory, HISTORY_LIMIT, historyJson, RAW_LIMIT, scopes, type Receipt } from "./timingHistory";

// Display lifetime only. No retry or periodic read.
const DISPLAY_MS = 30_000;
const unavailable = "Unavailable";

// Only the existing timing v1 frame. Keep wide counters as decimal strings.
function timingRows(raw: string) {
  const lines = raw.trim().split(/\r?\n/);
  if (lines[0] !== "timing_version: 1" || lines.at(-1) !== "timing_end: 1") return null;
  const fields = new Map<string, string>();
  for (const line of lines) {
    const pair = /^([a-z_]+): ([a-zA-Z0-9_.-]+)$/.exec(line);
    if (!pair || fields.has(pair[1])) return null;
    fields.set(pair[1], pair[2]);
  }
  const get = (key: string) => fields.get(key) ?? "";
  const flag = (key: string) => /^(yes|no)$/.test(get(key));
  const uint = (key: string, bits = 32) =>
    /^(0|[1-9]\d{0,19})$/.test(get(key)) && BigInt(get(key)) < (1n << BigInt(bits));
  if (get("timing_available") !== "yes" || get("rates_window") !== "since-scheduler-init" ||
      !get("timebase") || !flag("time_high_resolution") || !uint("core_clock_config_hz") ||
      !uint("rates_elapsed_us", 64) || !uint("skipped_gyro_slots", 64)) return null;

  // A valid end marker alone does not rule out dropped lines.
  const narrow = ["gyro_config_hz", "gyro_period_us", "pid_denom", "start_lateness_max_us",
    "gyro_exec_max_us", "cascade_exec_max_us"];
  const wide = ["gyro_task_runs", "pid_task_runs", "cycle_overruns"];
  if (!narrow.every(key => uint(key)) || !wide.every(key => uint(key, 64))) return null;

  const elapsedUs = BigInt(get("rates_elapsed_us"));
  const ready = elapsedUs >= 1_000_000n;
  const highRes = get("time_high_resolution") === "yes";
  for (const task of ["gyro", "pid"]) {
    const hz = get(task + "_task_hz");
    if (!["last", "min", "max"].every(k => uint(task + "_interval_" + k + "_us"))) return null;
    if (!flag(task + "_interval_valid") || !uint(task + "_jitter_max_us") ||
        (ready ? !/^(0|[1-9]\d{0,9})\.\d{2}$/.test(hz) : hz !== "unavailable")) return null;
    if (ready) {
      // Firmware prints two decimals. Compare in hundredths of Hz, allowing
      // either rounding at a half-step without converting uint64s to Number.
      const hundredths = BigInt(hz.replace(".", ""));
      const runs = BigInt(get(task + "_task_runs"));
      const twiceError = 2n * (hundredths * elapsedUs - runs * 100_000_000n);
      if (twiceError < -elapsedUs || twiceError > elapsedUs) return null;
    }
  }
  const rate = (task: string) => ready ? get(task + "_task_hz") + " Hz" : unavailable;
  const jitter = (task: string) => highRes && get(task + "_interval_valid") === "yes"
    ? get(task + "_jitter_max_us") + " µs" : unavailable;
  const clock = Number(get("core_clock_config_hz"));
  return [
    ["Configured MCU clock", clock ? clock / 1_000_000 + " MHz" : unavailable],
    ["Timebase", get("timebase") + (highRes ? " · high resolution" : " · limited resolution")],
    ["Task average window", get("rates_elapsed_us") + " µs"],
    ["Gyro task average", rate("gyro")],
    ["PID task average", rate("pid")],
    ["Skipped gyro slots since startup", get("skipped_gyro_slots")],
    ["Execution overruns since startup", get("cycle_overruns")],
    ["Max gyro jitter in window", jitter("gyro")],
    ["Max PID jitter in window", jitter("pid")],
  ];
}

type Props = { host: BobFlightHost; enabled: boolean };
type Snapshot = { message: string; rows?: string[][] };

export function TimingSnapshot({ host, enabled }: Props) {
  const [history, setHistory] = useState(emptyHistory);
  const [opened] = useState(() => performance.now());
  const generation = useRef(1);
  const lastHost = useRef(host);
  const [state, setState] = useState<Snapshot | null>(null);
  const [pending, setPending] = useState(false);
  const [storage, setStorage] = useState(false);
  const request = useRef<AbortController | null>(null);
  const expiry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useLayoutEffect(() => {
    function reset() {
      request.current?.abort();
      request.current = null;
      clearTimeout(expiry.current);
      setState(null);
      setPending(false);
    }
    reset();
    const sync = () => setStorage(!!host.storageActionPending?.());
    sync();
    const offStorage = host.onStorageActivity?.(sync);
    if (host !== lastHost.current) {
      generation.current++;
      lastHost.current = host;
    }
    const offStatus = host.onStatus?.(() => {
      generation.current++;
      reset();
    });
    return () => {
      offStatus?.();
      offStorage?.();
      request.current?.abort();
      clearTimeout(expiry.current);
    };
  }, [host, enabled]);

  async function read() {
    if (!enabled || request.current || host.storageActionPending?.() ||
        host.getConnectionStatus() !== "connected") return;
    const controller = new AbortController();
    request.current = controller;
    clearTimeout(expiry.current);
    setState(null);
    setPending(true);
    try {
      const raw = await host.sendCommand("timing", { signal: controller.signal });
      if (controller.signal.aborted || host.getConnectionStatus() !== "connected") return;
      const received = new Date();
      const offsetMs = performance.now() - opened;
      const rows = timingRows(raw);
      const reply: Receipt = {
        receivedUtc: received.toISOString(), offsetMs, raw,
        connectionGeneration: generation.current,
        source: host.isLiveConnection?.() === true ? "live transport" : "demo or unverified",
        display: rows ? "timing v1 rows" : "unsupported or incomplete",
      };
      setHistory(previous => appendReply(previous, reply));
      if (!rows) {
        setState({ message: "Unavailable · unsupported or incomplete timing report." });
        return;
      }
      setState({ rows, message: "Last report received at " + received.toLocaleTimeString() + " · expires after 30 seconds." });
      expiry.current = setTimeout(() => setState({ message: "Stale report · read timing again." }), DISPLAY_MS);
    } catch (error) {
      if (!controller.signal.aborted) setState({ message: isGateNotSent(error)
        ? "Unavailable · request was not sent." : "Unavailable · timing read failed." });
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(false);
      }
    }
  }

  const exportUrl = useMemo(() => history.replies.length
    ? "data:application/json;charset=utf-8," + encodeURIComponent(historyJson(history))
    : null, [history]);
  const generations = new Set(history.replies.map(r => r.connectionGeneration)).size;
  return (
    <section aria-label="Processor and timing" style={{ overflowWrap: "anywhere" }}>
      <h4>Processor and timing</h4>
      <button type="button" className="ghost" disabled={!enabled || pending || storage} onClick={read}>
        Read timing
      </button>
      <p role="status">{pending ? "Reading timing…" : state?.message ??
        (!enabled || storage ? "Timing read unavailable." : "No timing report yet. Read once on demand.")}</p>
      <div className="status-grid">
        {(state?.rows ?? [["Configured MCU clock", unavailable]]).map(([label, value]) => (
          <div key={label} className="status-card">
            <div className="k">{label}</div>
            <div className="v">{value}</div>
          </div>
        ))}
      </div>
      <p className="muted">Firmware reports the configured clock. Measured clock speed and CPU utilization are unknown.</p>
      {state?.rows && <p className="muted">
        {scopes.window} Task averages count scheduler invocations.
        They cannot confirm fresh samples or successful PID updates. Rates need a full second.
        Jitter needs valid intervals and a high-resolution timebase. {scopes.cumulative}
      </p>}
      <details>
        <summary>Manual timing history · {history.replies.length}/{HISTORY_LIMIT} replies</summary>
        <p>Temporary history clears when you leave Setup overview. Display expiry does not remove history.
          Only completed reads are kept, including unrecognized text. Review before sharing.</p>
        <p role="status">{generations} local connection {generations === 1 ? "generation" : "generations"} represented.
          {" "}{history.evicted} oldest removed. {history.oversized} over {RAW_LIMIT} UTF-16 units omitted.</p>
        <p>{scopes.connection} {scopes.receipt}</p>
        <p>{scopes.evidence}</p>
        <ol>{history.replies.map((r, i) => (
          <li key={i}>Local generation {r.connectionGeneration} · {r.source} · {r.receivedUtc} · {r.display}</li>
        ))}</ol>
        {exportUrl && (
          <a download="bobflight-manual-timing.json" href={exportUrl}>
            Export timing evidence (JSON)
          </a>
        )}{" "}
        <button type="button" className="ghost"
          disabled={pending || !(history.replies.length || history.oversized)}
          onClick={() => setHistory(emptyHistory())}>Clear history</button>
      </details>
    </section>
  );
}
