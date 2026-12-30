// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';

// Offline copy of one API 1 reply. Never infer chip model or recording eligibility.
function reportText(input: string): string {
  const invalid = 'Cannot interpret this reply. Paste one complete, unedited API 1 flash_info report.';
  if (input.length > 2048) return invalid;
  const lines = input.trim().split(/\r?\n/);
  if (lines[0] !== 'flash_probe_api: 1' || lines[lines.length - 1] !== 'flash_info_end: 1') return invalid;
  const f: Record<string, string> = Object.create(null);
  for (const line of lines) {
    const match = /^(flash_[a-z_]+): ([A-Za-z0-9 -]+)$/.exec(line);
    if (!match || match[1] in f) return invalid;
    f[match[1]] = match[2];
  }
  if (f.flash_read_only !== 'yes' || f.flash_recording_supported !== 'no' ||
      !f.flash_reason || !/^[a-z0-9-]+$/.test(f.flash_reason)) return invalid;
  const state = f.flash_state;
  const scope = 'Read-only probe. NOR recording reported unsupported.';
  const outcome = `Probe ${state} (${f.flash_reason}).`;
  if (state === 'unavailable' && lines.length === 6) {
    if (!['unsupported-backend', 'mock-no-physical-flash'].includes(f.flash_reason)) return invalid;
    return `${outcome} ${scope}`;
  }
  if (lines.length !== 12 || f.flash_backend !== 'spi-nor' ||
      !/^[\dA-F]{2}( [\dA-F]{2}){2}$/i.test(f.flash_jedec) ||
      !/^[\dA-F]{2}$/i.test(f.flash_status)) return invalid;
  // Error replies can contain partial ID bytes, even a recognizable ID.
  if (state === 'error') {
    const reasons = ['unsafe-or-busy', 'unsupported-backend', 'probe-refused', 'state-changed',
      'interrupted-by-command', 'timeout', 'spi-error'];
    if (!reasons.includes(f.flash_reason) || f.flash_geometry_known !== 'no' ||
        f.flash_capacity_bytes !== 'unavailable' || f.flash_status_valid !== 'no' || f.flash_status !== '00') return invalid;
    return `${outcome} Identity, capacity and status unavailable. ${scope}`;
  }
  if (state !== 'complete' || f.flash_status_valid !== 'yes') return invalid;

  // Check internal agreement with nor_probe.c API 1, not physical identity.
  const id = f.flash_jedec.toUpperCase();
  const expectedBytes = id === 'EF 40 18' ? '16777216' : id === 'EF 40 19' ? '33554432' : 'unavailable';
  const known = expectedBytes !== 'unavailable';
  const busy = (Number.parseInt(f.flash_status, 16) & 1) !== 0;
  const reason = busy ? 'flash-busy' : known ? 'identified' : 'unknown-jedec';
  if (f.flash_geometry_known !== (known ? 'yes' : 'no') ||
      f.flash_capacity_bytes !== expectedBytes || f.flash_reason !== reason) return invalid;
  if (!known) {
    return `Chip identity and busy state unconfirmed. Reported reason: ${reason}. Raw JEDEC ID ${f.flash_jedec}. Reported capacity unknown. Raw status byte 0x${f.flash_status}. ${scope}`;
  }
  const capacity = `${f.flash_capacity_bytes} bytes`;
  return `${outcome} Raw JEDEC ID ${f.flash_jedec}. Reported capacity ${capacity}. Status byte 0x${f.flash_status} (reported valid). ${scope}`;
}

export function NorReport() {
  const [input, setInput] = useState('');
  return (
    <details>
      <summary>Inspect a saved NOR flash report</summary>
      <p>
        Use one complete reply saved or copied from the Configurator CLI for the read-only <code>flash_info</code> command.
        The console can show lines from earlier sessions after reconnecting. The report’s source and age are unverified.
      </p>
      <p>Offline copy only. This does not check the connected board or enable recording.</p>
      <label>
        Paste all lines from <code>flash_probe_api: 1</code> through <code>flash_info_end: 1</code>
        <textarea data-testid="nor-input" rows={5} style={{ width: '100%' }} spellCheck={false}
          value={input} onChange={e => setInput(e.currentTarget.value)} />
      </label>
      <button type="button" data-testid="nor-clear" onClick={() => setInput('')}>Clear report</button>
      <p role="status" data-testid="nor-result" style={{ overflowWrap: 'anywhere' }}>
        {input.trim() ? reportText(input) : 'No report supplied.'}
      </p>
    </details>
  );
}
