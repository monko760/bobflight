// Copyright 2026 Robert Leclercq. SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { boardsForFamily, buildableBoard, catalog, diagnosticProfiles, families, type TargetFamily } from './catalog';

export function TargetCatalog() {
  const [family,setFamily] = useState<TargetFamily>('F7');
  const boards = boardsForFamily(family);
  const mcus = catalog.mcus.filter(m => m.family === family);
  const diagnostics = diagnosticProfiles.filter(p => mcus.some(m => m.id === p.mcu));
  return <details className="panel" style={{marginBottom:'1rem'}}>
    <summary>F4 / F7 / H7 target catalog</summary>
    <p className="muted">This catalog is informational. Build eligibility comes from software definitions. It is not hardware or flight qualification.</p>
    <label>Browse MCU family <select value={family} onChange={e=>setFamily(e.target.value as TargetFamily)}>{families.map(f=><option key={f}>{f}</option>)}</select></label>
    <ul>{mcus.map(m => <li key={m.id}><strong>{m.part}</strong> — {m.status === 'implemented' ? 'Software backend present' : 'Planned only'}</li>)}</ul>
    <p>A listing alone establishes no evidence tier. T1 requires software results for a specific revision. T2 requires bench evidence and T3 requires independent qualification for the exact configuration. T4 requires owner acceptance and a documented support and maintenance commitment.</p>
    {boards.length === 0 ? <p>No main board profiles listed for this family.</p> : boards.map(b => (
      <div key={b.id}>
        <h4>{b.display_name}</h4>
        <code>{b.id}</code> · {b.support}
        <p>{buildableBoard(b.id) ? 'Eligible for a main image build' : 'Listed only'} · Current build result unknown · Hardware qualification unverified</p>
        <p>Declared features · Motor output {b.id === 'matek_f722_px' && b.capabilities.motor_output
          ? 'listed (hardware unverified)'
          : b.capabilities.motor_output ? 'listed' : 'not listed'} · USB CDC {b.capabilities.usb_cdc ? 'listed' : 'not listed'} · SD logging {b.capabilities.sd_logging ? 'listed' : 'not listed'}</p>
      </div>
    ))}
    {diagnostics.length > 0 && <>
      <h4>USB diagnostics only</h4>
      <ul>{diagnostics.map(p => <li key={p.id}>{p.display_name} · <code>{p.id}</code></li>)}</ul>
    </>}
    <p className="muted">Aircraft mounting rotation, motor ordering, PID settings and saved setup remain separate from hardware definitions. No automatic firmware download or profile upload is performed here.</p>
  </details>;
}
