// SPDX-License-Identifier: Apache-2.0
export function OpenLocalLog() {
  return (
    <div style={{ marginBottom: '1rem' }}>
      <button
        type="button"
        className="primary"
        style={{ maxWidth: '100%' }}
        aria-describedby="bb-local-help"
        onClick={(event) => {
          // The viewer remounts after each import. Use its current file picker.
          const picker = event.currentTarget.closest('section')
            ?.querySelector<HTMLInputElement>('.bb-trace input[type="file"]');
          picker?.focus({ preventScroll: true });
          picker?.scrollIntoView({ block: 'center' });
          picker?.click();
        }}
      >
        Open local log
      </button>
      <p id="bb-local-help" className="muted">
        No connection needed. Open an onboard .BBL or a flight-trace CSV.
        USB bench CSV and JSON exports cannot be opened here.
      </p>
    </div>
  );
}
