// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {installFakeDom, type FakeElement} from './fixtures/fakeDom';
import {MockStorageFirmware, StorageSimTransportFactory} from '../../protocol/src/storage-sim';

const {container, document} = installFakeDom();
Object.assign(window,{scrollTo:()=>{}});
Object.assign(globalThis,{document:Object.assign(document,{visibilityState:'visible'})});
const root = createRoot(container as never);
const fw = new MockStorageFirmware({liveSensors:true});
const get = (id:string) => container.findAll(e=>e.getAttribute('data-testid')===id)[0];
const button = (label:string) => container.findAll(e=>e.tagName==='BUTTON' && e.textContent===label)[0];
const blocked = (e:FakeElement) => e.disabled || e.hasAttribute('disabled');
function fire(e:FakeElement, event:string, target={}) {
  assert.ok(e && !blocked(e), 'control should be available');
  const k=Object.keys(e).find(key=>key.startsWith('__reactProps$'))!;
  flushSync(()=>(e as any)[k][event]({target}));
}
import {saveSequence} from '../src/components/storageSequence';
import {Shell} from '../src/App'

let raw="", reads=0
const listeners=new Set<(status:string)=>void>(), other:string[]=[]
const host={getConnectionStatus:()=>ctx.connectionStatus,onStatus(fn:(status:string)=>void){listeners.add(fn);fn(ctx.connectionStatus);return ()=>listeners.delete(fn)},async sendCommand(k:string){
 if(k==='sensors')return fw.sensorsReply()
 if(k==='storage'){
   reads++;return raw
 }
 other.push(k);throw Error('unexpected')
}}
const ctx={host,connectionStatus:'connected',postFlashGate:false,status:{settings_ok:'no'}}
Object.assign(globalThis,{__setupTestHost:ctx})
const render=()=>root.render(<Shell/>)
async function waitForReport(start:number) {
 const until=Date.now()+3000;
 while(Date.now()<until){
   if(reads>start && /^(Storage held|Controller flash)/.test(get('storage-status')?.textContent??''))return;
   await new Promise(r=>setTimeout(r,10));
 }
 assert.fail('No new storage report');
}
import {restoreRefusalReason} from '../../protocol/src/backup-restore';
import {parseStorage, canSaveStorage} from '../../protocol/src/storage';
const phase=(value:string)=>{ctx.connectionStatus=value;for(const fn of listeners) fn(value);render()};
const cases=['dshot_restore_failed','invalid_uart','control_mode_failed','control_source_failed','calibration_active','storage_identity_mismatch','frame_mismatch','ambiguous_settings','invalid_settings','invalid_record','newer_settings','load_required','fresh_install_required','storage_io','verify_failed','none','empty','late peer','stock mixed'];
try {
for(const scenario of cases){
 const late=scenario==='late peer',mixed=scenario==='stock mixed';
 const token=late?'storage_identity_mismatch':mixed?'fresh_install_required':scenario;
 const held=token!=='none'&&token!=='empty';
 const state=held?'error':token==='empty'?'defaults':'saved';
 const stored=mixed?'13':late||token==='newer_settings'||state==='saved'||token==='verify_failed'?'14':'none';
 raw=fw.storageReply().replace(/state: [^\r]+/,'state: '+state).replace(/dirty: \d/,'dirty: '+(state==='saved'?0:1)).replace(/last_error: [^\r]+/,'last_error: '+token).replace(/stored_schema: [^\r]+/,'stored_schema: '+stored).replace(/accel_cal_saved: [^\r]+/,'accel_cal_saved: '+(held?'unknown':'no')).replace(/generation: \d+/,'generation: '+(state==='saved'?1:0));
 if(late)raw=raw.replace('dirty: 1','dirty: 0').replace('generation: 0','generation: 2');
 if(token==='fresh_install_required')raw=raw.replace('accel_cal_saved: unknown','accel_cal_saved: no');
 ctx.status.settings_ok=held&&!mixed?'no':'yes';
 const start=reads;
 if(!reads){flushSync(render);fire(button('Sensors'),'onClick')}
 else {flushSync(()=>phase('disconnected'));flushSync(()=>phase('connected'));}
 await waitForReport(start);
 await new Promise(r=>setTimeout(r,120));
 const snap=parseStorage(raw);
 const status=get('storage-status')?.textContent;
 assert.ok(held ? status==='Storage held · '+token : status.includes('Controller flash · '+state),status);
 const save=!blocked(button('Save to controller'));
 assert.equal(save,canSaveStorage(snap,true,false));
 const reason=restoreRefusalReason({...snap,connected:true,postFlashGate:false,backupBoard:'matek_f722_px',connectedBoard:'matek_f722_px',commandCount:1});
 assert.equal(snap.calibrationActive,false);
 assert.equal(save,!held);
 assert.equal(reason === null,!held);
 if(held){
  const seen:string[]=[];
  await assert.rejects(saveSequence(async cmd=>{seen.push(cmd);return raw}),/Save and restore are blocked/);
  assert.deepEqual(seen,['storage']);
  assert.match(get('storage-hold').textContent,/No automatic migration or erase.*Downgrade is unsupported/);
  assert.doesNotMatch(container.textContent,/Save verified settings|Review the restored|Save explicitly|carry over|nothing is lost|no unsaved changes|not saved on the board/i);
  assert.ok(!get('storage-downgrade-note')&&!get('storage-carry-over'));
 }
 console.log(JSON.stringify({scenario,token,stored,save,carryOver:get('storage-carry-over')?.textContent,downgrade:get('storage-downgrade-note')?.textContent,restorePredicate:reason??'permits',restored:container.textContent.includes('Review the restored configuration'),carry:container.textContent.includes('schema 13 firmware carry over'),banner:get('settings-not-loaded-banner')?.textContent??'',restart:get('restart-reason')?.textContent,cal:get('accel-cal-saved-line')?.textContent,status}));
 assert.deepEqual(other,[]);
}
// The state alone must suffice, even if the reason is not on a denylist.
const probe={...parseStorage(fw.storageReply()),state:'error' as const,lastError:'none'};
assert.equal(canSaveStorage(probe,true,false),false);
assert.ok(restoreRefusalReason({...probe,connected:true,postFlashGate:false,backupBoard:'matek_f722_px',connectedBoard:'matek_f722_px',commandCount:1}));
// A late refusal after a good preflight must end the sequence without retry.
const seen:string[]=[];
await assert.rejects(saveSequence(async cmd=>{
 seen.push(cmd);
 return cmd==='storage'?fw.storageReply():'save failed: fresh_install_required\r\n';
}),/Recovery requires a separate decision/);
assert.deepEqual(seen,['storage','save']);
}finally{flushSync(()=>root.unmount())}
