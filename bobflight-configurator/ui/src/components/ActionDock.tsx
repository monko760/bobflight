// SPDX-License-Identifier: Apache-2.0
import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

// Portals keep the page as owner of the buttons, guards and confirmations.
// Only the active page mounts these slots. No callbacks survive navigation.
type Targets = Record<"status" | "summary" | "save" | "actions" | "feedback", HTMLDivElement | null>;
export const ActionDock = createContext<Targets | null>(null);

export function useActionDock() {
  const [status, setStatus] = useState<HTMLDivElement | null>(null);
  const [summary, setSummary] = useState<HTMLDivElement | null>(null);
  const [save, setSave] = useState<HTMLDivElement | null>(null);
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  const [feedback, setFeedback] = useState<HTMLDivElement | null>(null);
  return {
    targets: { status, summary, save, actions, feedback },
    slots: <>
      <div className="dock-status" ref={setStatus} />
      <div className="dock-summary" ref={setSummary} />
      <div className="dock-buttons" ref={setSave} />
      <div className="dock-buttons" ref={setActions} />
      <div className="dock-feedback" ref={setFeedback} />
    </>,
  };
}

export function Dock({ slot, children }: { slot: keyof Targets; children: ReactNode }) {
  const target = useContext(ActionDock)?.[slot];
  return target ? createPortal(children, target) : <>{children}</>;
}
