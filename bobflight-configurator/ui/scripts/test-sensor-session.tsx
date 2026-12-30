// SPDX-License-Identifier: Apache-2.0
// Render the real SensorsPage, hook, storage, backup and CLI framing. No physical transport.
import assert from 'node:assert/strict';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {installFakeDom, type FakeElement} from './fixtures/fakeDom';
import {AircraftAttitudeView} from '../src/components/AircraftAttitudeView';
import {Shell} from '../src/App';
import {SensorsPage} from '../src/pages/SensorsPage';
import {createHostWithTransport} from '../src/protocol/createHost';
import {MockStorageFirmware, StorageSimTransportFactory} from '../../protocol/src/storage-sim';

const {container, document} = installFakeDom();
Object.assign(globalThis,{document:Object.assign(document,{visibilityState:'visible'})});
const root = createRoot(container as never);
const fw = new MockStorageFirmware({liveSensors:true});
const host = createHostWithTransport(new StorageSimTransportFactory(fw));
const ctx = {host, connectionStatus:'disconnected', postFlashGate:false, status:{board:'mock'}};
Object.assign(globalThis,{__setupTestHost:ctx});
const show = () => flushSync(()=>root.render(<SensorsPage/>));
const unsubscribe = host.onStatus(s=>{ctx.connectionStatus=s;show();});
const connect = () => host.connect({path:'sim://bobflight-storage',transport:'serial'});
const get = (id:string) => container.findAll(e=>e.getAttribute('data-testid')===id)[0];
const button = (label:string) => container.findAll(e=>e.tagName==='BUTTON' && e.textContent===label)[0];
const blocked = (e:FakeElement) => e.disabled || e.hasAttribute('disabled');
function fire(e:FakeElement, event:string, target={}) {
  assert.ok(e && !blocked(e), 'control should be available');
  const k=Object.keys(e).find(key=>key.startsWith('__reactProps$'))!;
  flushSync(()=>(e as any)[k][event]({target}));
}
async function until(predicate:()=>boolean, label:string) {
  const end=Date.now()+5000;
  while(!predicate()){
    if(Date.now()>end) throw Error(label+' | '+container.textContent.slice(0,650)+' | '+fw.log.slice(-8));
    await new Promise(r=>setTimeout(r,15));
  }
}
let configured='0 180 180', active=configured, attitude='0 0 0';
let mode:'ok'|'missing'|'stale'|'truncated'='ok';
const reply=fw.sensorsReply.bind(fw);
fw.sensorsReply=()=>{
  const frame=reply().replace('gyro_calibrated: no','gyro_calibrated: yes')
    .replace('attitude_deg: 0 0 0','attitude_deg: '+attitude)
    .replace('sensors_end: 1',[
      'board_alignment_api: 1','board_align_configured: '+configured,'board_align_active: '+active,
      'board_align_reboot_required: '+(configured===active?'no':'yes'),'sensors_end: 1'
    ].join('\r\n'));
  if(mode==='missing')return frame.replace('sensors_end: 1','');
  if(mode==='truncated')return frame.replace('gyro_ok: yes','');
  return mode==='stale'?frame.replace('sensor_age_ms: 1','sensor_age_ms: 800'):frame;
};
fw.onLine=line=>{
  if(line.startsWith('set align_board_')){
    fw.markDirty();
    fw.replyOnce.set(line,['ok '+line+'\r\n']);
  }
};
const point=(name:string)=>{
  const label=container.findAll(e=>e.getAttribute('data-label')===name)[0];
  const line=label?.findAll(e=>e.tagName.toUpperCase()==='LINE')[0];
  return [Number(line?.getAttribute('x1')),Number(line?.getAttribute('y1'))];
};
const save=()=>button('Save to controller');
const restartBlocked=()=>assert.ok(blocked(button('Restart board')));
const boxes=()=>container.findAll(e=>e.getAttribute('type')==='checkbox');
const value=(id:string)=>get(id)?.textContent;
async function checkMountNavigation() {
  const prompts: string[] = [];
  let discard = false;
  const win = window as unknown as {confirm?: (message: string) => boolean};
  win.confirm = message => { prompts.push(message); return discard; };
  const tab = () => container.findAll(e=>e.hasAttribute('data-page'))[0].getAttribute('data-page');
  const roll = () => container.findAll(e=>e.getAttribute('aria-label')==='Board roll')[0];
  const enter = async () => {
    fire(button('Sensors'),'onClick');
    await until(()=>value('configured-0')==='0°' && !blocked(save()),'clean Sensors tab');
    assert.equal(roll().value,'0');
    for (const box of boxes().slice(0,2)) fire(box,'onChange',{checked:true});
  };
  try {
    flushSync(()=>root.render(<Shell/>));
    await enter();
    fire(button('Flasher'),'onClick');
    assert.equal(tab(),'flasher');
    assert.deepEqual(prompts,[]);

    await enter();
    fire(roll(),'onChange',{value:'25'});
    await until(()=>blocked(save()) && container.textContent.includes('Local mounting edits'),'mount draft');
    fire(button('Sensors'),'onClick');
    assert.equal(prompts.length,0);
    const before = fw.log.slice();
    fire(button('Flasher'),'onClick');
    assert.equal(tab(),'sensors','Cancel must keep Sensors mounted');
    assert.deepEqual(fw.log,before);
    assert.equal(roll().value,'25');
    assert.ok(blocked(save()));
    assert.match(prompts[0],/discard.*mounting/i);
    fire(button('Discard local draft'),'onClick');
    await until(()=>!blocked(save()),'local discard clears navigation guard');
    fire(button('Flasher'),'onClick');
    assert.equal(tab(),'flasher');
    assert.equal(prompts.length,1);

    await enter();
    fire(roll(),'onChange',{value:'25'});
    await until(()=>blocked(save()),'second draft');
    discard = true;
    fire(button('Flasher'),'onClick');
    assert.equal(tab(),'flasher');
    assert.equal(prompts.length,2);

    // Save and navigation must both see the first committed edit.
    for (const timing of ['immediate', 'microtask']) {
      await enter();
      discard = false;
      const count = prompts.length;
      const requests = fw.log.slice();
      fire(roll(),'onChange',{value:'25'});
      if (timing === 'microtask') await Promise.resolve();
      assert.ok(blocked(save()), timing + ' Save must be disabled on the first mounting edit');
      fire(button('Flasher'),'onClick');
      assert.equal(tab(),'sensors',timing + ' Cancel must keep Sensors mounted');
      assert.equal(prompts.length,count+1);
      assert.equal(roll().value,'25');
      assert.deepEqual(fw.log,requests);
      if (timing === 'immediate') {
        fire(button('Discard local draft'),'onClick');
      } else {
        discard = true;
      }
      fire(button('Flasher'),'onClick');
      assert.equal(tab(),'flasher');
      assert.equal(prompts.length,count+(discard ? 2 : 1));
      assert.deepEqual(fw.log,requests);
    }
    await enter();
    assert.ok(!fw.log.some(l=>/^(set |save|reboot|calibrate)/.test(l)));
    console.log('PASS Sensors tab navigation: clean, Cancel retains mounting edits, explicit and confirmed discard');
  } finally {
    delete win.confirm;
    show();
  }
}
function checkStaticPreview() {
  const image=()=>container.findAll(e=>e.hasAttribute('data-aircraft-view'))[0];
  function checkLabels(){
    const labels=image().findAll(e=>e.hasAttribute('data-label'));
    assert.deepEqual(labels.map(e=>e.textContent),['FRONT','BACK','M1','M2','M3','M4']);
    const boxes=labels.map(e=>e.findAll(el=>el.tagName.toLowerCase()==='rect')[0]);
    for(const [i,box] of boxes.entries()){
      const x=Number(box.getAttribute('x')), y=Number(box.getAttribute('y'));
      assert.ok(y>=0,'labels stay below the face marking');
      for(const other of boxes.slice(0,i)){
        assert.ok(Math.abs(x-Number(other.getAttribute('x')))>=60 ||
          Math.abs(y-Number(other.getAttribute('y')))>=24,'labels do not overlap');
      }
    }
  }
  for(const [roll,pitch,yaw,face,rightOnLeft] of [
    [0,0,0,'Top visible',false],
    [-0.6,-2.5,0,'Top visible',false],
    [179.5,-2.5,0,'Underside visible',true],
    [179.9,-2.5,0,'Underside visible',true],
    [-179.9,-2.5,0,'Underside visible',true],
    [0,0,180,'Top visible',true],
    [180,0,180,'Underside visible',false],
    [90,0,0,'Edge-on view',null],
  ] as const) {
    flushSync(()=>root.render(<AircraftAttitudeView ready roll={roll} pitch={pitch} yaw={yaw}/>));
    for(const text of [value('aircraft-pose'),image().getAttribute('aria-label')]){
      assert.ok(text && text.includes(face));
      assert.ok(text.includes('Reported roll '+roll.toFixed(1)+'°'));
      assert.ok(text.includes('Preview heading '+yaw.toFixed(1)+'°'));
      assert.ok(text.includes('Aircraft right • M1 back right, M2 front right. Aircraft left • M3 back left, M4 front left.'));
    }
    checkLabels();
    if(roll===0 && pitch===0 && yaw===0){
      for(const [id,right,back] of [[1,true,true],[2,true,false],[3,false,true],[4,false,false]] as const){
        const [x,y]=point('motor-'+id);
        assert.ok(right ? x>240 : x<240);
        assert.ok(back ? y>160 : y<160);
      }
    }
    const [mark,color]=face==='Top visible' ? ['TOP','#67e8f9'] :
      face==='Underside visible' ? ['UNDERSIDE','#fbbf24'] : ['EDGE-ON','#cbd5e1'];
    assert.equal(value('face-marking'),mark);
    assert.equal(get('face-marking').getAttribute('fill'),'#101923');
    assert.equal(get('face-background').getAttribute('fill'),color);
    const patterns=image().findAll(e=>e.tagName.toLowerCase()==='pattern');
    assert.equal(patterns.length,mark==='UNDERSIDE' ? 1 : 0);
    const paint=patterns.length ? 'url(#'+patterns[0].getAttribute('id')+')' : color;
    assert.equal(get('aircraft-surface').getAttribute('fill'),paint);
    if(rightOnLeft!==null) assert.equal(point('motor-2')[0]<point('motor-4')[0],rightOnLeft);
  }
  // The heading follows the nose. A half roll swaps aircraft sides but leaves the nose in place.
  for(const roll of [0,180]) for(const yaw of [-90,90]){
    flushSync(()=>root.render(<AircraftAttitudeView ready roll={roll} pitch={0} yaw={yaw}/>));
    assert.equal(value('face-marking'),roll===0 ? 'TOP' : 'UNDERSIDE');
    assert.ok(value('aircraft-pose')?.includes('Preview heading '+yaw.toFixed(1)+'°'));
    checkLabels();
    assert.ok(yaw<0 ? point('front')[0]<240 && point('back')[0]>240 :
      point('front')[0]>240 && point('back')[0]<240);
  }
  flushSync(()=>root.render(<AircraftAttitudeView ready={false} roll={180} pitch={0} yaw={0}/>));
  assert.ok(!get('aircraft-pose'));
  assert.ok(!get('face-marking') && !get('aircraft-surface') && !get('face-background'));
  assert.match(image().textContent,/Orientation unavailable/);
  assert.match(image().getAttribute('aria-label')??'',/unavailable/);
  assert.deepEqual(fw.log,[]);
  console.log('PASS static preview distinguishes visible face and heading without commands');
}
try {
  checkStaticPreview();
  ctx.postFlashGate = true;
  flushSync(()=>root.render(<Shell/>));
  assert.ok(blocked(button('Sensors 🔒')));
  ctx.postFlashGate = false;
  flushSync(()=>root.render(<Shell/>));
  fire(button('Sensors'),'onClick');
  fire(button('Flasher'),'onClick');
  assert.equal(container.findAll(e=>e.hasAttribute('data-page'))[0].getAttribute('data-page'),'flasher');
  assert.deepEqual(fw.log,[]);
  show();
  restartBlocked();
  assert.match(value('restart-reason'),/unknown/);
  await connect();
  await checkMountNavigation();
  await until(()=>value('active-1')==='180°' && !blocked(save()),'initial frame');
  assert.equal(value('configured-0'),'0°');
  assert.equal(value('configured-1'),'180°');
  assert.equal(value('active-2'),'180°');
  assert.match(container.textContent,/Stored offsets: Unknown/);
  assert.ok(!button('Refresh storage') && button('Export full configuration') && get('backup-restore-file'));
  assert.ok(blocked(get('backup-restore-apply')));
  restartBlocked();
  const nose=point('front'), right=point('motor-2');
  assert.equal(nose[0],240);
  assert.match(value('pitch-profile'),/Level/);
  for(const p of [-14,-37,-51,-69,27,69,0]){
    attitude='0 '+p+' 90';
    const expected=p<0?'Nose down':p>0?'Nose up':'Level';
    await until(()=>get('pitch-axis')?.getAttribute('transform')==='rotate('+(-p)+' 130 77)','signed pitch '+p);
    assert.ok(value('pitch-profile')?.includes(expected));
    assert.ok(value('pitch-profile')?.includes((p>0?'+':'')+p.toFixed(1)));
  }
  attitude='-81 0 0';
  await until(()=>point('motor-2')[1]<point('motor-4')[1],'negative roll');
  assert.match(value('pitch-profile'),/Level/);
  attitude='20 0 0';
  await until(()=>point('motor-2')[1]>right[1],'roll');
  assert.ok(point('motor-2')[1]>point('motor-4')[1]);
  attitude='0 20 0';
  await until(()=>point('front')[1]<nose[1],'pitch');
  attitude='0 0 90';
  await until(()=>point('front')[0]>360,'yaw');
  const turned=point('front');
  fire(button('Fix preview heading'),'onClick');
  assert.deepEqual(point('front'),nose);
  assert.equal(value('heading-mode'),'Roll and pitch only');
  assert.equal(container.findAll(e=>e.hasAttribute('data-yaw-readout'))[0].textContent,'90.0°');
  fire(button('Fix preview heading'),'onClick');
  assert.deepEqual(point('front'),turned);
  assert.equal(fw.count('save'),0);
  console.log('PASS reported 0/180/180, independent pose changes, backup access and restart block');
  for(const box of boxes().slice(0,2)) fire(box,'onChange',{checked:true});
  const field=()=>container.findAll(e=>e.getAttribute('aria-label')==='Board roll')[0];
  fire(field(),'onChange',{value:'25'});
  await until(()=>blocked(save()),'local draft');
  fire(button('Discard local draft'),'onClick');
  assert.ok(!fw.log.some(l=>l.startsWith('set ')));
  await until(()=>!blocked(save()),'discard');
  fire(field(),'onChange',{value:'25'});
  fire(button('Apply mounting settings'),'onClick');
  await until(()=>container.textContent.includes('Readback differs'),'mismatch');
  assert.ok(blocked(save()));
  restartBlocked();
  assert.deepEqual(fw.log.filter(l=>l.startsWith('set ')),['set align_board_roll 25','set align_board_pitch 180','set align_board_yaw 180']);
  configured='25 180 180';
  await until(()=>value('configured-0')==='25°','reported offset');
  assert.equal(value('active-0'),'0°');
  assert.deepEqual(point('front'),turned);
  fire(button('Discard local draft'),'onClick');
  await until(()=>!blocked(save()) && value('restart-reason').includes('Unsaved'),'dirty');
  restartBlocked();
  assert.equal(fw.count('save'),0);
  fw.failNextSave='mock_failure';
  fire(save(),'onClick');
  await until(()=>!!get('storage-error'),'failed save');
  assert.ok(blocked(save()));
  restartBlocked();
  assert.match(value('restart-reason'),/unknown/);
  assert.ok(!value('storage-message'));
  // A failed save is never retried automatically. Simulate a separate connection.
  await host.disconnect();
  await connect();
  await until(()=>!!get('storage-hold'),'unresolved error on reconnect');
  assert.ok(blocked(save()));
  assert.equal(fw.count('save'),1);
  await host.disconnect();
  fw.state='dirty';
  fw.lastError='none';
  await connect();
  await until(()=>!blocked(save()) && value('active-0')==='0°','after failed save');
  assert.equal(fw.count('save'),1);
  fire(save(),'onClick');
  await until(()=>value('storage-message')?.includes('Saved to controller'),'save');
  assert.equal(fw.count('save'),2);
  assert.equal(value('active-0'),'0°');
  assert.match(value('mount-state'),/Restart required/);
  restartBlocked();
  console.log('PASS draft/discard, readback mismatch, explicit mock save, no automatic activation');
  mode='stale';
  await until(()=>value('active-0')==='—','stale');
  assert.ok(blocked(save()) && blocked(field()));
  restartBlocked();
  assert.ok(!get('pitch-axis'));
  assert.match(value('pitch-profile'),/unavailable/);
  mode='truncated';
  await until(()=>container.textContent.includes('Malformed or incomplete'),'invalid snapshot');
  assert.ok(!container.textContent.includes('Update firmware to configure'));
  mode='ok';
  await until(()=>value('active-0')==='0°','fresh after invalid frame');
  for(const box of boxes().slice(0,2)) fire(box,'onChange',{checked:true});
  await until(()=>!blocked(field()),'new session confirmations');
  fire(field(),'onChange',{value:'60'});
  assert.equal(field().value,'60');
  mode='missing';
  await until(()=>ctx.connectionStatus==='disconnected','missing end marker disconnect');
  await until(()=>!!host.getLastError()?.includes('terminator missing'),'transport error');
  assert.match(host.getLastError()!,/Incomplete sensors response: terminator missing .*sensors_end: 1.*Reconnect/);
  assert.ok(!get('pitch-axis'));
  assert.ok(blocked(save()) && !field()?.value);
  restartBlocked();
  mode='ok';
  await connect();
  await until(()=>value('active-0')==='0°','reconnect');
  assert.equal(value('configured-0'),'25°');
  assert.ok(get('pitch-axis'));
  assert.equal(host.getLastError(),null);
  assert.equal(field().value,'25');
  assert.ok(blocked(field()));
  assert.ok(!value('storage-message'));
  active=configured;
  await until(()=>value('active-0')==='25°','later active report');
  assert.match(value('mount-state'),/match/);
  assert.match(container.textContent,/Stored offsets: Unknown/);
  // The same collector error can originate in a different framed request.
  await host.disconnect();
  fw.replyOnce.set('storage',['storage_api: 1\r\n']);
  await connect();
  await until(()=>ctx.connectionStatus==='disconnected','missing storage terminator');
  await until(()=>!!host.getLastError()?.includes('terminator missing'),'storage error');
  restartBlocked();
  assert.match(host.getLastError()!,/Incomplete storage response: terminator missing .*storage_end: 1.*Reconnect/);
  assert.equal(fw.count('save'),2);
  assert.ok(!get('pitch-axis'));
  assert.ok(!fw.log.some(l=>/^(reboot|bl|calibrate|motor|arm)/.test(l)));
  console.log('PASS stale/error, real collector timeout and disconnect, reconnect with old active, later reported match only');
  // A refused face command must not hide newer reports of earlier captures.
  fw.sensorsReply=()=>reply().replace('cal_state: idle','cal_state: accel_wait')
    .replace('cal_manual: no','cal_manual: yes').replace('cal_faces: 0','cal_faces: 1')
    .replace('cal_reason: mock IMU unavailable','cal_reason: face-captured-select-next');
  const pose=()=>container.findAll(e=>e.getAttribute('data-pose')==='+x')[0]?.getAttribute('data-state');
  await connect();
  await until(()=>pose()==='captured','previously accepted face');
  for(const box of boxes().slice(0,2))fire(box,'onChange',{checked:true});
  const capture=()=>button('Capture Nose up');
  await until(()=>!blocked(capture()),'face gate');
  fw.replyOnce.set('calibrate_accel -x',['refused synthetic fixture\r\n']);
  fire(capture(),'onClick');
  await until(()=>container.textContent.includes('refused synthetic fixture'),'mock refusal');
  const before=fw.count('sensors');
  await until(()=>fw.count('sensors')>=before+4,'continuing reports');
  assert.equal(pose(),'captured');
  assert.match(value('face-window'),/1 of 6/);
  assert.match(container.textContent,/Command failed: refused synthetic fixture/);
  assert.ok(blocked(button('Apply Calibration (All 6 Faces)')) && blocked(save()));
  restartBlocked();
  assert.deepEqual(fw.log.filter(l=>l.startsWith('calibrate')),['calibrate_accel -x']);
  assert.equal(fw.count('save'),2);
  await host.disconnect();
  await until(()=>pose()==='idle','disconnected wizard');
  assert.ok(blocked(capture()));
  assert.match(value('face-window'),/unavailable/);
  console.log('PASS refused action preserves fresh reports, no retry, disconnect clears capture status');
} finally {
  unsubscribe();
  flushSync(()=>root.unmount());
  await host.disconnect();
}
