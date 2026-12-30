import {PageStateHeader} from "../components/PageStateHeader";
import {StoragePanel} from "../components/StoragePanel";
import {ModeReceiver} from '../components/ModeReceiver';
import {LevelFallbackReadout} from '../components/LevelFallbackReadout';
/* SPDX-License-Identifier: Apache-2.0 */
import {useEffect,useLayoutEffect,useState} from 'react';
import {parseModes,modeRangeCommand,controlModeCommand,canEditModeRanges,canSelectControlMode,AUX_MODE_NAMES,type ModeRow,type ModeName} from '../protocol';
import {useConfigSnapshot} from './useConfigSnapshot';
const labels:Record<ModeName,string>={ARM:'ARM — preview only',ANGLE:'Angle',ACRO:'Acro',HORIZON:'Level (Horizon)',BEEPER:'Beeper',PREARM:'Prearm',AIRMODE:'AirMode',FAILSAFE:'Failsafe'};
const descriptions:Record<ModeRow['name'],string>={
 ARM:'Range preview only. This does not assign the real arm switch or change arming behavior.',
 ANGLE:'Limited-tilt self-leveling. Sticks request a tilt angle; center returns toward level.',
 ACRO:'Sticks request rotation rates. No leveling in the setpoint generator.',
 HORIZON:'Self-level near centered roll/pitch sticks, blending toward rate control with greater deflection. No altitude hold.',
 BEEPER:'Sounds the DShot beacon tone periodically while disarmed and this switch is active. Needs RX Set beacon enabled and a beacon tone of 1–5 on the Beeper tab.',
 PREARM:'Two-switch arming safety. When enabled, arming is allowed only while this switch is active; releasing it after arming does not disarm.',
 AIRMODE:'Turns AirMode on while this switch is active, even when the airmode setting is off. The airmode setting on keeps AirMode on permanently.',
 FAILSAFE:'Manual failsafe / kill switch. While active it blocks arming when disarmed and immediately runs the configured failsafe procedure (drop or land) when armed. Re-arming needs the switch off and a fresh ARM switch cycle.'
};
/** Shown for the N6 radio-switch modes when the firmware reports only the 4 base modes. */
export const MODES_AUX_REQUIRED_TEXT='Requires firmware with modes_aux support';
const NEW_MODE_DEFAULTS:ModeRow[]=AUX_MODE_NAMES.map(name=>({name,enabled:false,aux:1,minUs:1700,maxUs:2100,active:false}));
const QUICK_ASSIGN:readonly ModeName[]=['ARM',...AUX_MODE_NAMES];
const isAuxMode=(name:string)=>AUX_MODE_NAMES.includes(name as ModeName);
const modeLabel=(mode:string|undefined)=>mode==='horizon'?'Level (Horizon)':mode==='acro'?'Acro':mode==='angle'?'Angle':'Unavailable';
export function ModesPage({dirtyRef}:{dirtyRef?: {current:boolean}}){
 const q=useConfigSnapshot('modes',parseModes),s=q.connected?q.snapshot:null;
 const [drafts,setDrafts]=useState<ModeRow[]|null>(null),[reply,setReply]=useState(''),[localError,setLocalError]=useState('');
 useEffect(()=>{if(!q.connected){setDrafts(null);setReply('');setLocalError('');}else if(s&&drafts===null)setDrafts(s.modes.map(m=>({...m})));},[s,q.connected,drafts]);
 const configuredArm=s?.armSemantics==='configured';
 /* N6: an 8-row modes reply means this firmware stores the radio-switch modes (storage scope ...,modes_aux). */
 const auxModes=!!s&&s.modes.length===8;
 const label=(name:ModeRow['name'])=>name==='ARM'&&configuredArm?'ARM — configured switch':labels[name];
 const editable=canEditModeRanges(s,q.connected,q.pending);
 const modeEditable=canSelectControlMode(s,q.connected,q.pending);
 function edit(name:string,patch:Partial<ModeRow>){setReply('');setDrafts(old=>old?.map(m=>m.name===name?{...m,...patch}:m)??null);}
 async function apply(m:ModeRow){
  if(!editable)return;setLocalError('');setReply('');
  try{
   const cmd=modeRangeCommand(m);
   const result=await q.execute(cmd,v=>{
    const row=v.modes.find(r=>r.name===m.name);
    if(!row||['enabled','aux','minUs','maxUs'].some(k=>row[k as keyof ModeRow]!==m[k as keyof ModeRow]))throw Error('Mode readback does not match request');
   });
   if(result){setDrafts(old=>old?.map(x=>x.name===m.name?{...result.modes.find(r=>r.name===m.name)!}:x)??null);setReply(`${label(m.name)} applied and read back. Use Save to controller to retain it after power-off.`);}
  }catch(e){setLocalError(String(e));}
 }
 async function selectMode(mode:'angle'|'acro'|'horizon'){
  if(!modeEditable)return;setReply('');setLocalError('');
  const result=await q.execute(controlModeCommand(mode),v=>{if(v.apiVersion!==2||v.requestedMode!==mode)throw Error('Control mode readback does not match request');});
  if(result)setReply(`Manual ${modeLabel(mode)} applied and read back. Use Save to controller to retain it after power-off.`);
 }
 async function refresh(){const result=await q.execute();if(result){setDrafts(result.modes.map(m=>({...m})));setReply('');setLocalError('');}}
 const modeState=!q.connected?'No current snapshot':q.pending?(s?'Updating modes…':'Loading modes…'):
  q.error?'Snapshot unavailable':localError?'Check mode edits':s?'Snapshot loaded':'Waiting for snapshot';
 const rangeEdits=s&&drafts&&drafts.some(m=>{
  const row=s.modes.find(r=>r.name===m.name);
  return !row||m.enabled!==row.enabled||m.aux!==row.aux||m.minUs!==row.minUs||m.maxUs!==row.maxUs;
 });
 useLayoutEffect(()=>{
  if(!dirtyRef)return;
  dirtyRef.current=!!rangeEdits;
  return ()=>{dirtyRef.current=false;};
 },[dirtyRef,rangeEdits]);
 return <div className="panel">
  <PageStateHeader title="Modes" status={<>
   <span className="badge">{!q.connected?'Modes unavailable':s?.source==='mock'?'Demo':'Connected'}</span>
   <span>{modeState}</span>
   {s&&drafts&&!q.pending&&!q.error&&!localError&&(
    <strong>{rangeEdits?'Local range edits':'No local range edits'}</strong>
   )}
  </>} actions={
    <button disabled={!q.connected||q.pending} onClick={()=>void refresh()}>Refresh modes and discard drafts</button>
  }/>
  <StoragePanel revision={q.loadedAt} blocked={q.pending||!s||!drafts||drafts.some(m=>{const r=s.modes.find(x=>x.name===m.name);return !r||m.enabled!==r.enabled||m.aux!==r.aux||m.minUs!==r.minUs||m.maxUs!==r.maxUs;})} onRestored={()=>void refresh()}/>
  <p>Angle, Acro and Level (Horizon) — experimental bench development. Remove propellers and keep motor power disconnected.</p>
  {!q.connected&&<p className="banner-warn">No current board state is available. Check the Connect page.</p>}
  {(q.error||localError)&&<p role="alert" className="fail">{q.error||localError}</p>}
  <ModeReceiver drafts={(drafts??[]).filter(m=>!isAuxMode(m.name)||auxModes)} editable={editable&&!!s&&s.apiVersion===2&&configuredArm} assignable={s?.apiVersion===2&&configuredArm?(auxModes?QUICK_ASSIGN:['ARM']):auxModes?AUX_MODE_NAMES:[]} onAssign={(name,aux)=>edit(name,{aux})}/>
  {s&&<>
   <p className="banner-warn">{s.apiVersion===2?(configuredArm?'ARM range feeds the guarded arm switch. A fresh inactive-to-active transition is required; configuration alone never arms.':'Control-mode ranges are stored configuration only; routing is manual.'):'Legacy firmware: ARM and ANGLE are previews only; update both firmware and configurator for three-mode routing.'} {s.flightEnabled?'AUX mode routing is retired in this firmware: use manual selection below.':''} Not flight-qualified.</p>
   {s.source==='mock'&&<p>DEMO — no radio or motor hardware. Switch activity is not simulated.</p>}
   <p>Last snapshot: {new Date(q.loadedAt).toLocaleTimeString()}. Armed: {s.armed?'yes':'no'}; motor bench: {s.benchActive?'active':'inactive'}; calibration: {s.apiVersion===1?'not reported':s.calibrationActive?'active':'inactive'}; receiver fresh: {s.rxFresh?'yes':'no'}. These are snapshots, not continuously updated indicators.</p>
   {s.apiVersion===2&&<fieldset disabled={!modeEditable}>
    <legend>Manual control mode</legend>
    <p>Requested at snapshot: <strong>{modeLabel(s.requestedMode)}</strong>. Last controller pass: <strong>{modeLabel(s.effectiveMode)}</strong>. The controller can override the request during failsafe or rate fallback.</p>
    <p>{descriptions.ANGLE} {descriptions.ACRO} {descriptions.HORIZON}</p>
    <LevelFallbackReadout snapshot={s}/>
    <button disabled={!modeEditable||s.requestedMode==='angle'} onClick={()=>void selectMode('angle')}>Angle</button>{' '}
    <button disabled={!modeEditable||s.requestedMode==='acro'} onClick={()=>void selectMode('acro')}>Acro</button>{' '}
    <button disabled={!modeEditable||s.requestedMode==='horizon'} onClick={()=>void selectMode('horizon')}>Level (Horizon)</button>
    <p>Apply updates the running configuration; Save to controller retains the selection after a power cycle. Angle and Level additionally require a qualified accelerometer before the guarded switch can arm.</p>
   </fieldset>}
   {s.apiVersion===2&&<p>Control source: {s.controlSource}. {configuredArm?'ARM is the live arming switch.':'This report does not assign the arm switch from a range.'} Angle, Acro and Level ranges are stored only and do not select the mode. Select the control mode above.</p>}
   {s.modeConflict&&<p role="alert" className="banner-warn">Conflicting control ranges: Angle fallback. Remove the overlap and refresh before further bench checks.</p>}
   {s.controlSource==='aux'&&!s.rxFresh&&<p className="banner-warn">Receiver data is stale or unavailable. AUX selection falls back to Angle.</p>}
   {drafts?.filter(m=>!isAuxMode(m.name)).map(m=>{
    const liveArm=s.apiVersion===2&&m.name==='ARM'&&configuredArm;
    if(!liveArm)return <section key={m.name} data-testid={`mode-range-${m.name}`}>
     <h3>{label(m.name)}</h3>
     <p>{m.name==='ARM'?'Unsupported as an arm switch on this firmware report. The stored range does not assign arming. There is no control here.':'Unsupported for mode selection. Current firmware stores this range and does not use it to choose Angle, Acro, or Level. Use the manual control mode buttons. There is no control here.'}</p>
     <p>Stored snapshot: enabled {m.enabled?'yes':'no'}, AUX{m.aux}, {m.minUs}–{m.maxUs} µs. Range matched at snapshot: {s.modes.find(r=>r.name===m.name)?.active?'yes':'no'}.</p>
    </section>;
    return <fieldset key={m.name} disabled={!editable}>
    <legend>{label(m.name)}</legend><p>This range assigns the guarded arm switch. Outside the range disarms with a fresh receiver frame. Disabled or invalid input blocks arming; health, low-throttle and failsafe checks still apply.</p>
    <p>Range matched at snapshot: {s.modes.find(r=>r.name===m.name)?.active?'yes':'no'} — not proof of arming or active physical control.</p>
    <label><input type="checkbox" checked={m.enabled} onChange={e=>edit(m.name,{enabled:e.target.checked})}/> Enabled</label>{' '}
    <label>AUX <select aria-label={`${m.name} AUX`} value={m.aux} onChange={e=>edit(m.name,{aux:Number(e.target.value)})}>{Array.from({length:12},(_,i)=><option key={i+1} value={i+1}>AUX{i+1}</option>)}</select></label>{' '}
    <label>Minimum <input aria-label={`${m.name} minimum`} type="number" min={900} max={2100} step={1} value={m.minUs} onChange={e=>edit(m.name,{minUs:e.target.valueAsNumber})}/></label>{' '}
    <label>Maximum <input aria-label={`${m.name} maximum`} type="number" min={900} max={2100} step={1} value={m.maxUs} onChange={e=>edit(m.name,{maxUs:e.target.valueAsNumber})}/></label>{' '}
    <button disabled={!editable} onClick={()=>void apply(m)}>Apply ARM</button>
   </fieldset>;
   })}
   {s.apiVersion===2&&<>
    <h3>Radio-switch modes</h3>
    {!auxModes?<p data-testid="modes-aux-unsupported">{MODES_AUX_REQUIRED_TEXT}. Beeper, Prearm, AirMode and Failsafe switches are not available on this firmware.</p>
    :<p>Beeper, Prearm, AirMode and Failsafe switches. Each range is active while its AUX channel is inside the inclusive limits and the receiver is fresh. All four are disabled by default. Apply updates the running configuration; Save to controller retains it after a power cycle.</p>}
    {(auxModes?drafts?.filter(m=>isAuxMode(m.name))??[]:NEW_MODE_DEFAULTS).map(m=><fieldset key={m.name} disabled={!auxModes||!editable} data-testid={`mode-range-${m.name}`}>
     <legend>{labels[m.name]}</legend>
     <p>{descriptions[m.name]}</p>
     <p>Range matched at snapshot: {!auxModes?'not supported':s.modes.find(r=>r.name===m.name)?.active?'yes':'no'}.</p>
     <label><input type="checkbox" aria-label={`${m.name} enabled`} checked={m.enabled} onChange={e=>edit(m.name,{enabled:e.target.checked})}/> Enabled</label>{' '}
     <label>AUX <select aria-label={`${m.name} AUX`} value={m.aux} onChange={e=>edit(m.name,{aux:Number(e.target.value)})}>{Array.from({length:12},(_,i)=><option key={i+1} value={i+1}>AUX{i+1}</option>)}</select></label>{' '}
     <label>Minimum <input aria-label={`${m.name} minimum`} type="number" min={900} max={2100} step={1} value={Number.isNaN(m.minUs)?'':m.minUs} onChange={e=>edit(m.name,{minUs:e.target.valueAsNumber})}/></label>{' '}
     <label>Maximum <input aria-label={`${m.name} maximum`} type="number" min={900} max={2100} step={1} value={Number.isNaN(m.maxUs)?'':m.maxUs} onChange={e=>edit(m.name,{maxUs:e.target.valueAsNumber})}/></label>{' '}
     <button disabled={!auxModes||!editable} onClick={()=>void apply(m)}>Apply {labels[m.name]}</button>
    </fieldset>)}
   </>}
  </>}
  <p>AUX1–12 use equivalent microseconds (900–2100), not measured PWM pulses. In the main image these control-mode ranges do not switch flight modes. Live switch positions update above; refresh modes to read the controller’s applied mode snapshot.</p>
  <p>Apply on the ARM range, when that range is the live switch, updates the running configuration. Manual mode buttons update the selected mode. Save to controller retains those supported changes after a power cycle. Angle, Acro and Level ranges are not edited here. Acro uses the calibrated, healthy, fresh gyro without requiring the accelerometer; Angle and Level require qualified attitude to arm, and the selected Angle or Level mode falls back to rate (Acro) control in the air while attitude is unavailable. Keep props removed for this functional test.</p>
  {reply&&<p role="status">{reply}</p>}
 </div>;
}
