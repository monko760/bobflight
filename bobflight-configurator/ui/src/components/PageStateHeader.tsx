// SPDX-License-Identifier: Apache-2.0
import type { ReactNode } from "react";

type Props = {
  title: string;
  status: ReactNode;
  actions?: ReactNode;
};

/** Pages own their status vocabulary, controls and all action semantics. */
export function PageStateHeader({ title, status, actions }: Props) {
  return (
    <header className="page-state">
      <div className="page-state-heading">
        <h2>{title}</h2>
        <div role="status" aria-atomic="true" className="page-state-status">
          {status}
        </div>
      </div>
      {actions && (
        <div role="group" aria-label={title + " actions"} className="page-state-actions">
          {actions}
        </div>
      )}
    </header>
  );
}
