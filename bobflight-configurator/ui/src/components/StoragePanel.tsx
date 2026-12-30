/* SPDX-License-Identifier: Apache-2.0 */
import {storageHeld, STORAGE_HOLD_NOTE} from "@bobflight/protocol";
import {ActionDock,Dock} from "./ActionDock";
import {useContext,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {flushSync} from 'react-dom';
import {useHost} from '../hooks/useHost';
import {canSaveStorage,STORAGE_CARRY_OVER_TEXT,STORAGE_DOWNGRADE_NOTE,STORAGE_NEWER_SETTINGS_TEXT,type StorageSnapshot} from '../protocol';
import {runStorageGated,readStorage,saveSequence,exportSequence,describeStorageError,StorageCancelledError,type StorageAction,type StorageProblem,type StorageResult} from './storageSequence';
import {requestRefresh,storageDirty,browserConfirm} from './storageRefresh';
import {AccelCalSavedNote} from './AccelCalSavedNote';
import {BackupRestoreSection} from './BackupRestoreSection';
import {SettingsDiffSection} from './SettingsDiffSection';
const SAVE_CONFIRMATION='Saved to controller flash and verified. Confirm once with a complete power-cycle test.';
/**
 * Load, Save and Export each run as ONE gated storage sequence with a bounded
 * busy-only retry (storageSequence.ts). The panel reloads only on connect,
 * host change or `revision`; `blocked` flipping (a page poll error, a stale
 * sample) never resets or reloads it (G3). The automatic load waits until the
 * page first unblocks, one task after mount, so the page's own first read is
 * not refused by the panel holding the gate.
 *
 * onPending: told whenever a save / refresh / export starts or settles (and false on unmount), so a page can lock its own setters; it never feeds `blocked`. */
export function StoragePanel({home=false,onRestoreBusy,sensorReview=false,revision=0,blocked=false,requiredScope,onPending,onRestored,onSaved,onEligibility,externalHold }:{onEligibility?:(eligible:boolean)=>void;externalHold?:StorageSnapshot|null;home?:boolean;onRestoreBusy?:(busy:boolean)=>void;sensorReview?:boolean;revision?:number|string;blocked?:boolean;requiredScope?:string;onPending?:(pending:boolean)=>void;onRestored?:()=>void|Promise<void>;onSaved?:()=>void|Promise<void>}){
 // Standalone panel consumers retain the complete view. In the app, only
 // Setup hosts global operations. Other pages keep the same storage lifecycle.
 const dock=useContext(ActionDock);
 const compact=!!dock&&!home;
 const {host,connectionStatus,postFlashGate,refreshStatus}=useHost();
 const connected=connectionStatus==='connected'&&!postFlashGate;
 const [state,setState]=useState<StorageSnapshot|null>(null),[pending,setPending]=useState(false),[restoreRunning,setRestoreRunning]=useState(false),[diffRunning,setDiffRunning]=useState(false),[error,setError]=useState<StorageProblem|null>(null),[message,setMessage]=useState('');
 const panelBusy=pending||restoreRunning||diffRunning;
 // Keep Setup mounted through both existing post-restore reads. Other
 // operations never acquire this navigation lock. Disconnect releases it.
 useLayoutEffect(()=>{
  if(!connected||!panelBusy)onRestoreBusy?.(false);
  else if(restoreRunning)onRestoreBusy?.(true);
 },[connected,panelBusy,restoreRunning,onRestoreBusy]);
 useLayoutEffect(()=>()=>onRestoreBusy?.(false),[onRestoreBusy]);
 const [storageRaw,setStorageRaw]=useState('');/* D1 accel_cal_saved line: the raw reply behind `state` */
 // Sensors can recover before storage does. A read begun before the latest
 // block cannot confirm the status of the recovered page.
 const recovery=useRef(0);
 const [report,setReport]=useState<'current'|'waiting'|'busy'>('current');
 useEffect(()=>{
  if(sensorReview&&blocked){recovery.current++;setReport('waiting');}
 },[sensorReview,blocked]);
 const lastKnown=sensorReview&&connected&&!!state&&(blocked||report!=='current');
 const epoch=useRef(0),busy=useRef(false),restoreRunningRef=useRef(false),diffRunningRef=useRef(false);
 /** Aborted on unmount / revision change: drops this panel's commands still waiting in the shared CommandGate queue. */
 const abort=useRef<AbortController|null>(null);
 const live=(id:number)=>id===epoch.current&&host.getConnectionStatus()==='connected';
 /** mode: 'user' (a button), 'auto' (first load), 'quiet' (re-read after the page unblocks: keeps the shown status and message until it answers). */
 async function run(action:StorageAction,mode:'user'|'auto'|'quiet'='user'){
  if(!connected||busy.current||restoreRunningRef.current||diffRunningRef.current||(blocked&&mode==='user'))return;
  const started=recovery.current;
  const id=epoch.current;busy.current=true;setPending(true);if(mode!=='quiet'){setError(null);setMessage('');}
  try{
   const result:StorageResult=await runStorageGated(host,action,send=>
    action==='save'?saveSequence(send,requiredScope):
    action==='diff'||action==='dump'?exportSequence(send,action):
    readStorage(send),{cancelled:()=>!live(id),signal:abort.current?.signal});
   if(!live(id))return;
   if(result.export){
    const data=result.export;
    const url=URL.createObjectURL(new Blob([data.raw],{type:'text/plain'}));
    try{const a=document.createElement('a');a.href=url;a.download=`bobflight-${data.board}-${data.firmware}-${action}-config.txt`;a.click();}finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
    setMessage(`Download requested for ${data.kind==='diff'?'runtime changes (diff)':'runtime configuration (dump)'}. Check your downloads. Held records are not included. Calibration metadata cannot be replayed. Restore compatibility is unverified. Export does not save to the controller.`);
   }
   if(sensorReview&&!blocked&&started===recovery.current){
    setReport('current');
   }
   setState(result.snapshot);setStorageRaw(result.raw);setError(null);if(action==='save'){/* P1: tell the page a verified Save completed (Presets clears its RAM-only banner). */void onSaved?.();setMessage(SAVE_CONFIRMATION);/* F2: a verified Save clears the FC's load error (settings_ok: yes); re-read status so the settings-not-loaded banner and Status card follow. */void refreshStatus?.().catch(()=>{});}
  }catch(e){
   if(e instanceof StorageCancelledError||!live(id))return;
   const problem=describeStorageError(e);
   if(mode==='quiet'&&problem.kind==='busy'){
    if(sensorReview&&started===recovery.current)setReport('busy');
    return;
   }
   setError(problem);
   // Busy: nothing was read or sent, so the last verified status still stands. Anything else: status is no longer known.
   if(problem.kind!=='busy'){setState(null);setStorageRaw('');}
  }
  finally{if(id===epoch.current){busy.current=false;setPending(false);}}
 }
 useEffect(()=>{onPending?.(pending||restoreRunning||diffRunning);},[pending,restoreRunning,diffRunning,onPending]);
 useEffect(()=>()=>{onPending?.(false);},[onPending]);
 // Auto-load once per connect/host/revision. It waits while `blocked` (the page's own first read
 // goes first) and is deferred one task so a page's mount-time command gets the gate first.
 // When the page unblocks again (an apply finished), storage is re-read QUIETLY: the shown status
 // stays until the reply arrives. A `blocked` change never resets the panel (G3).
 const wantLoad=useRef(false),wantQuiet=useRef(false),wasBlocked=useRef(blocked);
 useEffect(()=>{++epoch.current;const mine=new AbortController();abort.current=mine;busy.current=false;wantLoad.current=connected;wantQuiet.current=false;setState(null);setStorageRaw('');setError(null);setMessage('');setPending(false);return()=>{++epoch.current;mine.abort();};},[host,connected,revision]);
 useEffect(()=>{
  if(wasBlocked.current&&!blocked&&!wantLoad.current)wantQuiet.current=true;
  wasBlocked.current=blocked;
  if(!connected||blocked||(!wantLoad.current&&!wantQuiet.current))return;
  const t=setTimeout(()=>{
   if(busy.current)return;
   if(wantLoad.current){wantLoad.current=false;wantQuiet.current=false;void run('refresh','auto');}
   else if(wantQuiet.current){
    wantQuiet.current=false;
    // A Sensors recovery read locks the gate immediately. Paint the disabled
    // controls in this timer turn so a visible Save cannot silently hit busy.
    if(sensorReview)flushSync(()=>{void run('refresh','quiet');});
    else void run('refresh','quiet');
   }
  },0);
  return()=>clearTimeout(t);
 });
 const supported=!requiredScope||!!state?.scope.split(",").includes(requiredScope);
 const refreshButton=!sensorReview&&<button className="ghost" disabled={!connected||panelBusy||blocked} onClick={()=>{requestRefresh({dirty:storageDirty(state),confirm:browserConfirm,refresh:()=>void run('refresh')});}}>{compact?'Retry status read':'Refresh storage'}</button>;
 const reportForHold=storageHeld(externalHold?.lastError,externalHold?.state)?externalHold:state;
 const reason=reportForHold?.lastError;
 const held=storageHeld(reason,reportForHold?.state);
 const eligible=!held&&supported&&canSaveStorage(state,connected,panelBusy||lastKnown);
 useEffect(()=>{onEligibility?.(eligible);},[eligible,onEligibility]);
 const canSave=eligible&&!blocked;
 return <section aria-label="Controller storage" className={compact?"page-storage":"panel"}>
  {!compact && <>
  <h3>Controller storage & backups</h3>
  {!held&&!error&&<p>Apply edits first, then Save to controller. This Configurator reads storage schema 14. Only compatible schema 13 settings can carry over. Corrected PX firmware does not migrate legacy records. Saved scope below is the list this connected firmware reports. Gyro bias is measured again at startup. Calibration numbers in exports are diagnostic metadata, not replayable calibration commands.</p>}
  </>}
  <Dock slot="summary">
  {lastKnown && <p role="status" className="banner-warn" data-testid="storage-last-known">
    Last known storage report. Current save status is unknown.{' '}
    {blocked ? 'Waiting for Sensors to be ready.' :
      report==='busy' ? 'Storage refresh was refused while the connection was busy or unavailable.' :
      'Waiting for a new storage report.'}
  </p>}
  <p>{lastKnown && <strong>Last known · </strong>}<span data-testid="storage-status">{!connected?(compact?'No current storage status.':'Disconnected — no current storage status.'):held?`Storage held · ${reason}`:state?`${state.backend==='flash'?'Controller flash':state.backend==='host_sim'?'Host simulation — not physical storage':'Unsupported'} · ${state.state} · ${state.dirty?'unsaved changes':'no unsaved changes'} · generation ${state.generation}`:pending?'Reading storage status…':'Storage capability not yet verified.'}</span></p>
  {held&&<p role="alert" data-testid="storage-hold">{STORAGE_HOLD_NOTE}</p>}
  </Dock>
  <Dock slot="save">
  <button className="primary" disabled={!canSave} onClick={()=>void run('save')}>{compact&&requiredScope==='beacon'?'Save applied settings':'Save to controller'}</button>{' '}
  </Dock>
  {!compact&&refreshButton}{' '}
  {!compact && <>
  <button disabled={!connected||!state||panelBusy||blocked} onClick={()=>void run('diff')}>Export changes</button>{' '}
  <button disabled={!connected||!state||panelBusy||blocked} onClick={()=>void run('dump')}>Export full configuration</button>
  <p className="muted" data-testid="diff-same-output">Export changes sends <code>diff all</code>. On current firmware, <code>diff</code> and <code>diff all</code> print the same changed-settings report. With PID and rate profiles, it covers all of them.</p>
  </>}
  {sensorReview && <div className="sensor-restart">
    <button type="button" disabled aria-describedby="restart-reason">Restart board</button>
    <p id="restart-reason" data-testid="restart-reason">
      {!connected || !state || state.backend !== 'flash' || error || held || lastKnown ? 'Storage status unknown. ' :
        state.dirty ? 'Unsaved controller settings. Save explicitly to keep them. Discarding a local draft cannot undo applied changes. ' :
        blocked || panelBusy ? 'Finish pending changes and wait for fresh data. ' :
        'Storage reports no unsaved changes. '}
      Restart unavailable here. The connection cannot check for unsaved changes and restart in one guarded operation.
      Reconnecting alone does not confirm a restart.
    </p>
  </div>}
  {state&&!held&&!lastKnown&&<AccelCalSavedNote raw={storageRaw}/>}
  {state&&!held&&state.storedSchema==='13'&&<div data-testid="storage-schema13">
   <p data-testid="storage-carry-over">{STORAGE_CARRY_OVER_TEXT}</p>
   <p className="banner-warn" role="alert" data-testid="storage-downgrade-note">{STORAGE_DOWNGRADE_NOTE}</p>
  </div>}
  {state&&state.lastError==='newer_settings'&&<p role="alert" data-testid="storage-newer-settings">{STORAGE_NEWER_SETTINGS_TEXT}</p>}
  {state&&!held&&state.lastError!=='none'&&state.lastError!=='empty'&&<p role="alert">{`Controller storage notice: ${state.lastError}. Review the storage report.`}</p>}
  {!compact&&!held&&state&&<p>Saved scope: {state.scope.replaceAll("_"," ").replaceAll(",",", ")}</p>}
  {blocked&&!held&&!error&&<p>{sensorReview ? "Save is locked. Wait for fresh data, finish pending actions and apply or discard any local edits." : "Apply all edits on this page before saving, and finish any active operation."}</p>}
  {!supported&&state&&!held&&<p role="alert">Update firmware to save this page’s settings. This firmware does not advertise that capability.</p>}
  <Dock slot="feedback">
  {error&&<p role="alert" data-testid="storage-error">{error.text}</p>}
  {error?.detail&&<p className="muted" data-testid="storage-error-detail">{error.detail}</p>}
  {compact&&error&&<div>
   {refreshButton}
   <p>Check storage before saving. For Refresh storage and recovery, open Setup → Storage &amp; backups. Leaving this page can discard local edits.</p>
  </div>}
  {message && (message!==SAVE_CONFIRMATION || (!held&&state&&!state.dirty&&!lastKnown)) &&
    <p role="status" data-testid="storage-message">{message}</p>}
  </Dock>
  {!compact && <>
  <BackupRestoreSection onHeld={snapshot=>{setState(snapshot);setStorageRaw('');setMessage('');}} blocked={blocked||pending||diffRunning||lastKnown||!state||held} storage={state} onRunningChange={running=>{restoreRunningRef.current=running;setRestoreRunning(running);}} onStorageChanged={()=>void run('refresh','quiet')} onRestored={onRestored}/>
  <SettingsDiffSection blocked={blocked||pending||restoreRunning} onRunningChange={running=>{diffRunningRef.current=running;setDiffRunning(running);}}/>
  </>}
 </section>;
}
