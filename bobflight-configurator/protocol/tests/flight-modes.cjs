/* SPDX-License-Identifier: Apache-2.0 */
const assert=require('node:assert/strict');
const path=require('node:path');
const {loadUiTs}=require('./load-ui-ts.cjs');
const P=require('../dist');
const {parseModes,MockPortsModes,isControlSourceCommand,controlModeCommand,isControlModeCommand,canEditModeRanges,canSelectControlSource,controlSourceCommand,canSelectControlMode,ResponseCollector,BobFlightCliClient,MockTransportFactory}=P;
async function main(){
 const mock=new MockPortsModes(),raw=mock.handle('modes',false,false),s=parseModes(raw);
 const configured=parseModes(raw.replace('arm_semantics: preview','arm_semantics: configured'));assert.equal(configured.armSemantics,'configured');
 assert.equal(s.apiVersion,2);assert.equal(s.modes.length,8); /* N6 mock reports the 8 radio-switch modes */assert.equal(s.armSemantics,'preview');assert.equal(s.requestedMode,'angle');assert.equal(s.controlSource,'manual');assert.equal(s.flightEnabled,true);
 const legacy=['modes_api: 1','persistence: session','semantics: preview','flight_enabled: 0','armed: 0','bench_active: 0','rx_fresh: 0','mode: ARM,1,1,1751,2100,0','mode: ANGLE,1,2,900,2100,0','modes_end: 1',''].join('\r\n');
 const old=parseModes(legacy);assert.equal(old.apiVersion,1);assert.equal(old.modes.length,2);assert.equal(canSelectControlSource(old,true,false),false);
 for(const bad of [raw.replace('modes_api: 2','modes_api: 9'),raw.replace('arm_semantics: preview','arm_semantics: control'),raw.replace('calibration_active: 0\r\n',''),raw.replace('mode_conflict: 0','mode_conflict: 1'),raw.replace('requested_mode: angle','requested_mode: unknown'),raw.replace('mode: ACRO','mode: ARM'),raw.replace('mode: HORIZON','mode: LEVEL'),raw.replace('control_source: manual','control_source: auto'),raw.replace('control_source: manual','control_source: aux').replace('requested_mode: angle','requested_mode: acro'),raw.replace('modes_end: 1','modes_end: 1\nextra')])assert.throws(()=>parseModes(bad),bad);
 const conflict=raw.replace('rx_fresh: 0','rx_fresh: 1').replace('control_source: manual','control_source: aux').replace('ANGLE,1,2,900,2100,0','ANGLE,1,2,900,2100,1').replace('ACRO,0,2,900,2100,0','ACRO,1,2,900,2100,1').replace('mode_conflict: 0','mode_conflict: 1');
 assert.throws(()=>parseModes(conflict),/AUX mode routing is unavailable/); /* unified firmware refuses aux snapshots */
 const manual=raw.replace('mode_conflict: 0','mode_conflict: 1');
 assert.throws(()=>parseModes(manual),/conflict/); /* manual routing can never be in conflict */
 assert.equal(isControlSourceCommand('control_source manual'),true);assert.equal(isControlSourceCommand('control_source aux'),true);
for(const cmd of ['control_source AUX','control_source aux extra','control_source aux\narm','control_source  aux','control_source auto']){assert.equal(isControlSourceCommand(cmd),false);assert.match(mock.handle(cmd,false,false),/refused/);}
assert.equal(parseModes(mock.handle('control_source manual',false,false)).controlSource,'manual');
for(const cmd of ['control_mode angle','control_mode acro','control_mode horizon']){assert.equal(isControlModeCommand(cmd),true);assert.equal(parseModes(mock.handle(cmd,false,false)).requestedMode,cmd.split(' ')[1]);}
for(const cmd of ['control_mode level','control_mode acro extra','control_mode angle\narm','control_mode  acro','control_mode auto']){assert.equal(isControlModeCommand(cmd),false);assert.match(mock.handle(cmd,false,false),/refused/);}
assert.equal(controlModeCommand('horizon'),'control_mode horizon');assert.throws(()=>controlModeCommand('level'));
 for(const cmd of ['control_source AUX','control_source aux extra','control_source aux\narm','control_source  aux','control_source auto']){assert.equal(isControlSourceCommand(cmd),false);assert.match(mock.handle(cmd,false,false),/refused/);}
 assert.equal(controlSourceCommand('aux'),'control_source aux');assert.throws(()=>controlSourceCommand('auto'));
 assert.match(mock.handle('control_source aux',true,false),/refused/);assert.match(mock.handle('control_mode horizon',true,false),/refused/);assert.match(parseModes(mock.handle('control_mode horizon',false,false)).raw,/requested_mode: horizon/);
 assert.equal(canEditModeRanges(s,true,false),true);assert.equal(canSelectControlSource(s,true,false),false); /* unified flight firmware: aux retired */assert.equal(canSelectControlMode(s,true,false),true);
 for(const [snapshot,connected,pending] of [[null,true,false],[s,false,false],[s,true,true],[{...s,armed:true},true,false],[{...s,benchActive:true},true,false],[{...s,calibrationActive:true},true,false]]){
  assert.equal(canEditModeRanges(snapshot,connected,pending),false);assert.equal(canSelectControlSource(snapshot,connected,pending),false);assert.equal(canSelectControlMode(snapshot,connected,pending),false);
 }
 assert.equal(canSelectControlSource({...s,flightEnabled:true},true,false),false);
assert.equal(canSelectControlMode({...s,flightEnabled:true},true,false),true); /* manual mode selection survives flight enablement */
 let response=null;const c=new ResponseCollector(x=>response=x,e=>{throw e},{endMarker:'modes_end: 1'});c.push('control_source refused: calibration');assert.equal(response,null);c.push('\r\n');assert.match(response,/refused/);
 const client=new BobFlightCliClient(new MockTransportFactory());await client.connect({path:'mock://bobflight',transport:'mock'});await new Promise(r=>setTimeout(r,20));
 assert.equal(parseModes(await client.sendCommand('control_mode horizon')).requestedMode,'horizon');
 await assert.rejects(()=>client.sendCommand('control_source aux\narm'),/unsupported/);await client.disconnect();
 // Exercise the actual ModesPage component, injecting only hooks/snapshot transport.
 const file=path.resolve(__dirname,'../../ui/src/pages/ModesPage.tsx');
 function page(snapshot,connected=true,pending=false){
  const calls=[];
  const query={snapshot,connected,pending,error:'',loadedAt:1,execute:async(cmd,verify)=>{calls.push(cmd);const v={...snapshot,requestedMode:cmd.startsWith('control_mode ')?cmd.slice(13):snapshot.requestedMode};verify?.(v);return v;}};
  const react={...require('react'),useEffect:()=>{},useLayoutEffect:()=>{},useState:initial=>[initial===null?snapshot?.modes??null:initial,()=>{}]};
  const component=loadUiTs(file,{
   react,'../protocol':P,'./useConfigSnapshot':{useConfigSnapshot:()=>query},
   '../hooks/useHost':{useHost:()=>{throw Error('Storage hook is outside the ModesPage unit render');}}
  });
  return {tree:component.ModesPage({}),calls};
 }
 function nodes(tree){if(Array.isArray(tree))return tree.flatMap(nodes);if(!tree||typeof tree!=='object')return [];return [tree,...nodes(tree.props?.children)];}
 function text(t){return Array.isArray(t)?t.map(text).join(''):t&&typeof t==='object'?text(t.props?.children):String(t??'');}
 const wired=page(configured);assert.match(text(wired.tree),/ARM — configured switch/);assert.doesNotMatch(text(wired.tree),/ARM remains preview-only/);assert.match(text(wired.tree),/configuration alone never arms/);assert.deepEqual(wired.calls,[]);
 const ready=page(s);
 const storage=nodes(ready.tree).find(n=>typeof n.type==='function'&&n.type.name==='StoragePanel');
 assert(storage,'ModesPage must include the real imported StoragePanel');
 assert.equal(storage.props.revision,1);assert.equal(storage.props.blocked,false);
 assert.equal(nodes(page(s,true,true).tree).find(n=>typeof n.type==='function'&&n.type.name==='StoragePanel').props.blocked,true);
 assert.match(text(ready.tree),/Level \(Horizon\)/);assert.match(text(ready.tree),/ARM — preview only/);
 assert.match(text(ready.tree),/AUX mode routing is retired/); /* unified flight firmware */
 const acro=nodes(ready.tree).find(n=>n.type==='button'&&text(n)==='Acro');assert.equal(acro.props.disabled,false);await acro.props.onClick();assert.deepEqual(ready.calls,['control_mode acro']);
 const horizon=nodes(ready.tree).find(n=>n.type==='button'&&text(n)==='Level \(Horizon\)');assert.equal(horizon.props.disabled,false);await horizon.props.onClick();assert.deepEqual(ready.calls,['control_mode acro','control_mode horizon']);
 const angle=nodes(ready.tree).find(n=>n.type==='button'&&text(n)==='Angle');assert.equal(angle.props.disabled,true); /* already requested */
 for(const [snap,connected,pending] of [[s,false,false],[s,true,true],[{...s,armed:true},true,false],[{...s,benchActive:true},true,false],[{...s,calibrationActive:true},true,false]]){
  const p=page(snap,connected,pending),b=nodes(p.tree).find(n=>n.type==='button'&&text(n)==='Acro');
  if(b){assert.equal(b.props.disabled,true);await b.props.onClick();}assert.deepEqual(p.calls,[]);
 }
 const disconnected=page(s,false);assert.doesNotMatch(text(disconnected.tree),/Last snapshot:/);
 function labeled(tree,prefix){return nodes(tree).filter(n=>(n.type==='input'||n.type==='select')&&String(n.props?.['aria-label']||'').startsWith(prefix));}
 assert.equal(labeled(ready.tree,'ANGLE').length,0);assert.equal(labeled(ready.tree,'ACRO').length,0);assert.equal(labeled(ready.tree,'HORIZON').length,0);assert.equal(labeled(ready.tree,'ARM').length,0);
 assert.match(text(ready.tree),/Unsupported for mode selection/);assert.match(text(ready.tree),/There is no control here/);
 assert.ok(labeled(wired.tree,'ARM').length>=1);assert.equal(labeled(wired.tree,'ANGLE').length,0);assert.equal(labeled(wired.tree,'ACRO').length,0);assert.equal(labeled(wired.tree,'HORIZON').length,0);
 assert.equal(nodes(ready.tree).some(n=>n.type==='button'&&/^Apply (ANGLE|ACRO|Level)/.test(text(n))),false);
 assert.match(text(page(old).tree),/Legacy firmware/);assert.equal(nodes(page(old).tree).some(n=>n.type==='button'&&text(n)==='Acro'),false);
 console.log('PASS unified flight modes: API2/legacy strict parsing, retired AUX refused, manual angle/acro/horizon allowlist and client roundtrip, real StoragePanel import plus ModesPage guard/readback/disconnect wiring');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
