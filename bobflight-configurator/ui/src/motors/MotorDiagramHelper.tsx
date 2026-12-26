/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * P5 visual Props-In / Props-Out and motor-order / spin-direction helper.
 * Top-down Quad-X, front arrow pointing UP. It reads `get motor_direction`
 * (schema 10) and draws the spin each motor is expected to have. It never
 * sends a set.
 *
 * Positions and yaw signs come from bobflight-firmware/src/flight/mixer.c
 * mixer_update (motor index 0..3):
 *   u[0] = -roll + pitch - yaw;  rear-right  (M1)
 *   u[1] = -roll - pitch + yaw;  front-right (M2)
 *   u[2] = +roll + pitch + yaw;  rear-left   (M3)
 *   u[3] = +roll - pitch - yaw;  front-left  (M4)
 * k_quadx_yaw = {-1, +1, +1, -1} is the props-out yaw column; props-in negates it.
 * docs/MOTOR-DIRECTION.md: "FR and RL spinning CW is the props out layout".
 * So props-out: M2 front-right CW, M3 rear-left CW, M1 rear-right CCW, M4 front-left CCW.
 * props-in flips every motor.
 */
import { useEffect, useState } from "react";

export type PropLayout = "props-out" | "props-in";
export type Spin = "CW" | "CCW";

export interface DiagramMotor {
  motor: 1 | 2 | 3 | 4;
  name: string;
  position: "front-left" | "front-right" | "rear-left" | "rear-right";
  /** mixer.c u[i] line, cited for the test. */
  mixer: string;
  /** props-out yaw coefficient from mixer.c. */
  yawSignOut: -1 | 1;
  cx: number;
  cy: number;
}

export const DIAGRAM_MOTORS: readonly DiagramMotor[] = [
  { motor: 4, name: "Front left", position: "front-left", mixer: "u[3] = +roll - pitch - yaw", yawSignOut: -1, cx: 70, cy: 78 },
  { motor: 2, name: "Front right", position: "front-right", mixer: "u[1] = -roll - pitch + yaw", yawSignOut: 1, cx: 190, cy: 78 },
  { motor: 3, name: "Rear left", position: "rear-left", mixer: "u[2] = +roll + pitch + yaw", yawSignOut: 1, cx: 70, cy: 198 },
  { motor: 1, name: "Rear right", position: "rear-right", mixer: "u[0] = -roll + pitch - yaw", yawSignOut: -1, cx: 190, cy: 198 },
];

/** Expected spin viewed from above. props-out: positive props-out yaw sign means CW (FR, RL). */
export function expectedSpin(motor: DiagramMotor, layout: PropLayout): Spin {
  const cwWhenOut = motor.yawSignOut > 0;
  const cw = layout === "props-out" ? cwWhenOut : !cwWhenOut;
  return cw ? "CW" : "CCW";
}

export function layoutLabel(layout: PropLayout): string {
  return layout === "props-out" ? "Props-Out" : "Props-In";
}

/** Arc with an arrow head. CW sweeps clockwise on screen (y down). */
function spinPath(cx: number, cy: number, spin: Spin): string {
  const r = 26;
  if (spin === "CW") return `M ${cx - r} ${cy} A ${r} ${r} 0 1 1 ${cx} ${cy + r}`;
  return `M ${cx + r} ${cy} A ${r} ${r} 0 1 0 ${cx} ${cy + r}`;
}

export function MotorDiagram({ layout }: { layout: PropLayout | null }) {
  return (
    <svg data-testid="motor-diagram" viewBox="0 0 260 270" width="260" height="270" role="img"
      aria-label={layout ? `Quad-X top view, front up, ${layoutLabel(layout)} spin directions` : "Quad-X top view, front up, spin direction unknown"}>
      <defs>
        <marker id="p5-spin-head" markerWidth="6" markerHeight="6" refX="3" refY="3" orient="auto">
          <path d="M0,0 L6,3 L0,6 Z" fill="#599be8" />
        </marker>
      </defs>
      <line x1="130" y1="34" x2="130" y2="12" stroke="currentColor" strokeWidth="2" data-testid="motor-diagram-front" />
      <path d="M124,18 L130,8 L136,18 Z" fill="currentColor" />
      <text x="140" y="22" fill="currentColor" fontSize="11">FRONT</text>
      <line x1="70" y1="78" x2="190" y2="198" stroke="currentColor" opacity="0.35" />
      <line x1="190" y1="78" x2="70" y2="198" stroke="currentColor" opacity="0.35" />
      <rect x="112" y="120" width="36" height="36" rx="6" fill="none" stroke="currentColor" opacity="0.6" />
      {DIAGRAM_MOTORS.map((m) => {
        const spin = layout ? expectedSpin(m, layout) : null;
        return (
          <g key={m.motor} data-testid={`motor-diagram-m${m.motor}`} data-motor={m.motor} data-position={m.position} data-spin={spin ?? "unknown"}>
            <circle cx={m.cx} cy={m.cy} r="18" fill="none" stroke="currentColor" strokeWidth="2" />
            <text x={m.cx} y={m.cy + 4} textAnchor="middle" fill="currentColor" fontSize="13" fontWeight="bold">{`M${m.motor}`}</text>
            {spin && <path d={spinPath(m.cx, m.cy, spin)} fill="none" stroke="#599be8" strokeWidth="2" markerEnd="url(#p5-spin-head)" data-testid={`motor-diagram-spin-m${m.motor}`} />}
            <text x={m.cx} y={m.cy + (m.position.startsWith("front") ? -34 : 46)} textAnchor="middle" fill="currentColor" fontSize="11">
              {spin ? `${spin} · ${m.name}` : m.name}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export interface MotorDiagramHelperProps {
  ready: boolean;
  /** Bumped by the Motors page after a StoragePanel restore/save so the layout is re-read. */
  revision?: number;
}

export function MotorDiagramHelper({ ready, revision = 0 }: MotorDiagramHelperProps) {
  const [layout, setLayout] = useState<PropLayout | null>(null);
  const [note, setNote] = useState("Reading motor direction…");

  useEffect(() => {
    if (!ready) {
      setLayout(null);
      setNote("Connect to read the motor direction.");
      return;
    }
    const sync = () => {
      const held = typeof document !== "undefined" ? document.querySelector?.('[data-motor-direction="held"]')?.textContent?.trim() ?? "" : "";
      if (held === "props-in" || held === "props-out") {
        setLayout(held);
        setNote("");
      } else {
        setLayout(null);
        setNote(held ? "Motor direction is " + held + ", so no spin direction is shown." : "Reading motor direction…");
      }
    };
    sync();
    const timer = setInterval(sync, 300);
    return () => clearInterval(timer);
  }, [ready, revision]);

  return (
    <section className="motor-option-panel" data-testid="motor-diagram-helper">
      <h3>Props-In / Props-Out helper</h3>
      <p data-testid="motor-diagram-layout">
        {layout ? <>Showing <strong>{layoutLabel(layout)}</strong> (<code>motor_direction {layout}</code>)</> : <span className="muted">{note}</span>}
      </p>
      <MotorDiagram layout={layout} />
      <p className="muted">Top view, front at the top. Motor order: M1 rear-right, M2 front-right, M3 rear-left, M4 front-left. Curved arrows are the expected spin viewed from above. Props-Out: M2 and M3 spin clockwise, M1 and M4 counter-clockwise. Props-In flips every motor. Change it with Motor direction below; this diagram only shows the setting.</p>
      <p className="muted" data-testid="motor-diagram-verify">Verify with props off: in Acro, armed above 5% throttle, rotate the frame clockwise (viewed from above) by hand. The clockwise-spinning motors should speed up. If the counter-clockwise motors speed up, motor_direction does not match the props.</p>
    </section>
  );
}
