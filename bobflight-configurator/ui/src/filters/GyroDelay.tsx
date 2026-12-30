// SPDX-License-Identifier: Apache-2.0
import { useId, useState } from "react";
import { validateFilterHz } from "../tuning/mockSettingsApi";
import { phaseSamples } from "./gyroPhase";

type Props = {
  current: boolean;
  rateToken: string | null;
  rawCutoff: string | undefined;
  draft: number;
};

function describe(n: number) {
  return Number(n.toPrecision(3)).toString();
}

export function GyroDelay({ current, rateToken, rawCutoff, draft }: Props) {
  const id = useId();
  const rate = Number(rateToken);
  const last = Number(rawCutoff);
  const valid = (v: number) => validateFilterHz(v) && v > 0 && v < rate / 2;
  const reason = !current ? "Waiting for a complete, consistent read."
    : !rateToken || !/^[1-9]\d*$/.test(rateToken) || rate > 4294967295
      ? "Nominal sample rate unavailable."
    : !rawCutoff || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(rawCutoff)
      ? "Reported gyro cutoff unavailable."
    : last === 0 ? "Gyro LPF configured off."
    : !valid(last) ? "Reported cutoff outside the model range." : null;
  return <section className="gyro-delay" aria-labelledby={id}>
    <h3 id={id}>Estimated gyro LPF phase delay</h3>
    {reason ? <p role="status">Estimate unavailable. {reason}</p> :
      <Plot key={rate} rate={rate} last={last} draft={draft !== last && valid(draft) ? draft : null} />}
    {!reason && draft !== last && !valid(draft) &&
      <p role="status">{draft === 0 ? "Draft configured off." : "Draft estimate unavailable."} Showing the last read only.</p>}
    <div className="gd-total">Total controller response delay <strong>Unavailable</strong></div>
  </section>;
}

function Plot({ rate, last, draft }: { rate: number; last: number; draft: number | null }) {
  const id = useId();
  // Whole-Hz display range strictly inside (0, Nyquist). Cursor values
  // come from the model directly, never from averaging or plot interpolation.
  const end = Math.ceil(rate / 2) - 1;
  const [signal, select] = useState(Math.min(100, end));
  const series = draft === null ? [last] : [last, draft];
  const samples = series.map(c => phaseSamples(c, rate, signal));
  const hz = (i: number) => 1 + (end - 1) * i / 256;
  const traces = series.map(c => Array.from({length: 257}, (_, i) => phaseSamples(c, rate, hz(i))));
  if (samples.includes(null) || traces.some(t => t.includes(null))) return <p>Estimate unavailable.</p>;
  const max = Math.max(...traces.flat() as number[]);
  const ms = (n: number) => describe(n * 1000 / rate);
  const y = (n: number) => 100 * n / max;
  const x = 100 * (signal - 1) / (end - 1);
  const legend = (i: number) => i ? "Local draft" : "Last reported";
  const readout = series.map((c, i) => legend(i) + " " + c + " Hz cutoff, " + ms(samples[i]!) + " ms").join(". ");
  return <>
    <p className="muted">Mathematical estimate at a nominal {rate} Hz sample rate. Settings and sample rate are read separately.</p>
    <div className="gd-read">
      <label htmlFor={id}>Signal frequency <b>{signal} Hz</b></label>
      {series.map((c, i) => <span key={i} className={i ? "gd-key gd-draft" : "gd-key"}>
        {legend(i)} · {c} Hz cutoff <b>{ms(samples[i]!)} ms</b>
      </span>)}
    </div>
    <div className="gd-unit">Phase delay (ms)</div>
    <div className="gd-chart">
      <div className="gd-plot">
        <div className="gd-axis"><span>{ms(max)}</span><span>0</span></div>
        <svg role="img" aria-label={`Estimated phase delay decreases as signal frequency increases from 1 to ${end} Hz. At ${signal} Hz, ${readout}.`}
          viewBox="0 0 100 100" preserveAspectRatio="none">
          {traces.map((t, i) => <polyline key={i} className={i ? "gd-draft" : ""}
            points={t.map((n,j) => [100*j/256, 100-y(n!)].join(",")).join(" ")} />)}
          <line x1={x} x2={x} y1="0" y2="100" />
        </svg>
        {samples.map((n, i) => <span key={i} className={i ? "gd-marker gd-draft" : "gd-marker"}
          style={{left: x+"%", bottom: y(n!)+"%"}} />)}
      </div>
      <input id={id} type="range" aria-label="Signal frequency" min={1} max={end} step={1} value={signal}
        aria-valuetext={signal + " Hz. " + readout}
        onChange={e => select(Number(e.currentTarget.value))} />
      <div className="gd-x"><span>1</span><span>{end}</span></div>
    </div>
    <div className="gd-unit gd-center">Signal frequency (Hz)</div>
    <p className="muted">Use the slider or arrow keys to inspect one frequency. This models the configured gyro LPF alone. Actual timing and other stages are excluded.</p>
  </>;
}
