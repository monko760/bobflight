/* SPDX-License-Identifier: Apache-2.0 */
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {SensorSnapshot, ActionGateResult} from '../sensors/telemetry';

type Props = {
  snapshot: SensorSnapshot | null;
  fresh: boolean;
  gate: ActionGateResult;
  command: (cmd: string) => Promise<string | undefined>;
  dirtyRef?: {current: boolean};
  onDirty: (dirty: boolean) => void;
};

const axes = ['Roll', 'Pitch', 'Yaw'] as const;

export function BoardOrientationPanel({snapshot, fresh, gate, command, onDirty, dirtyRef}: Props) {
  const [draft, setDraft] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState<SensorSnapshot | null>(null);
  const [message, setMessage] = useState('');
  const busyRef = useRef(false);
  const latest = useRef(snapshot);
  latest.current = snapshot;
  const supported = snapshot?.board_alignment_api === 1;
  const configured = supported ? snapshot.board_align_configured : undefined;
  const active = supported ? snapshot.board_align_active : undefined;
  const shown = draft ?? configured?.map(String) ?? [];
  const valid = shown.length === 3 && shown.every(s => /^-?\d+$/.test(s) && Math.abs(Number(s)) <= 180);
  const locked = !fresh || !configured || !active || !gate.allowed || busy || !!waiting;
  const dirty = !!draft || busy;
  // Navigation must see this commit before the next click, even before onDirty reaches the parent.
  useLayoutEffect(() => {
    if (!dirtyRef) return;
    dirtyRef.current = dirty;
    return () => { dirtyRef.current = false; };
  }, [dirty, dirtyRef]);
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);

  // An acknowledgement alone does not establish the controller's configured values.
  useEffect(() => {
    if (!waiting || !fresh || !configured || !draft || !snapshot || snapshot.sample_seq === waiting.sample_seq) return;
    setWaiting(null);
    if (configured.every((v, i) => v === Number(draft[i]))) {
      setDraft(null);
      setMessage('Configured values confirmed by a later sample. Save is separate.');
    } else {
      setMessage('Readback differs from the draft. Review each axis before saving.');
    }
  }, [waiting, fresh, configured, draft, snapshot]);

  async function apply() {
    if (locked || !valid || !draft || !snapshot || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setMessage('');
    try {
      for (const [i, axis] of axes.entries()) {
        const reply = await command(`set align_board_${axis.toLowerCase()} ${Number(draft[i])}`);
        if (!reply?.startsWith('ok ')) throw Error('Mounting update incomplete. Some values may have changed. Review the controller report.');
      }
      setWaiting(latest.current ?? snapshot);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const pendingRestart = snapshot?.board_align_reboot_required;
  return <section className="panel" aria-label="Aircraft board orientation" id="sensor-mount">
    <h3>Mounting offsets</h3>
    <p>Configured is the controller’s current setting. Active is the rotation it reports using now.
      Matching values do not verify the physical mounting.</p>
    <p role="status" data-testid="mount-state">
      {!fresh ? 'Waiting for a fresh, complete report.' :
        !configured || !active ? 'Mounting values not reported.' :
        pendingRestart === true ? 'Configured and active differ. Restart required for activation.' :
        pendingRestart === false ? 'Configured and active match.' : 'Restart status unknown.'}
    </p>
    <table className="mount-values">
      <thead><tr><th>Axis</th><th>Configured</th><th>Active</th><th>Local edit (°)</th></tr></thead>
      <tbody>{axes.map((axis, i) => <tr key={axis}>
        <th scope="row">{axis}</th>
        <td data-testid={'configured-' + i}>{fresh && configured ? configured[i] + '°' : '—'}</td>
        <td data-testid={'active-' + i}>{fresh && active ? active[i] + '°' : '—'}</td>
        <td><input aria-label={'Board ' + axis.toLowerCase()} type="number" min={-180} max={180} step={1}
          value={draft?.[i] ?? (fresh ? shown[i] ?? '' : '')} disabled={locked}
          onChange={e => { setDraft(shown.map((v,j) => j === i ? e.target.value : v)); setMessage(''); }}/></td>
      </tr>)}</tbody>
    </table>
    <p>Stored offsets: <strong>Unknown</strong>. Storage reports overall save status, without a separate saved angle for each axis.</p>
    {(supported || draft) && <>
      <div className="sensor-actions">
        <button disabled={locked} onClick={() => { setDraft(['180','0',shown[2]]); setMessage(''); }}>Upside-down, keep yaw</button>
        <button disabled={locked || !valid || !draft} onClick={() => void apply()}>Apply mounting settings</button>
        <button disabled={busy || !draft} onClick={() => {
          setWaiting(null); setDraft(null); setMessage('Local draft discarded. This does not undo controller changes.');
        }}>Discard local draft</button>
      </div>
      {draft && !valid && <p role="alert">Enter three whole-degree angles between -180 and 180.</p>}
      {draft && <p role="status">{busy ? 'Applying edits…' : waiting ? 'Waiting for configured values from a later sample.' : 'Local draft. Save is blocked until applied or discarded.'}</p>}
      {!gate.allowed && <p className="muted">{gate.reasons.join('; ')}</p>}
    </>}
    {message && fresh && <p role="status">{message}</p>}
    {fresh && pendingRestart && <p role="alert">Check Save status before restarting. Old-frame accelerometer calibration will not be saved.</p>}
  </section>;
}
