/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
 * loop_rate_hz setting: reply parsers, view model, allowlist and MockSerial get/set/loop_rate/reboot over the real client. */
const assert=require('node:assert/strict');
const {LOOP_RATE_OPTIONS,LOOP_RATE_OPTION_LABELS,LOOP_RATE_SETTING_KEY,isLoopRateCliCommand,loopRateSetCommand,parseLoopRateGetReply,parseLoopRateSetReply,parseLoopRateReport,loopRateSettingView,
  parseLoopStatus,MockLoopRateSetting,mockLoopRateBootSetting,mockLoopRateBoard,mockLoopRateBidir,LOOP_RATE_MOCK_SCENARIOS,BobFlightCliClient,MockTransportFactory,
  LOOP_RATE_ARMED_LINE,LOOP_RATE_INVALID_LINE,loopRateUnsupportedLine,loopRateReasonView,LOOP_RATE_REASON_TEXT,LOOP_RATE_REASON_UNKNOWN}=require('../dist');
let passed=0;const test=async(name,fn)=>{await fn();passed++;console.log(`PASS ${name}`);};
const NOTE='note: loop_rate_hz takes effect after save + reboot';
const report=(o={})=>['loop_rate_api: 1',`loop_rate_setting_hz: ${o.setting??'4000'}`,`loop_rate_boot_setting_hz: ${o.boot??'4000'}`,`loop_rate_pending_reboot: ${o.pending??'0'}`,
  `loop_rate_profile: ${o.profile??'8000/2'}`,`loop_rate_active: ${o.active??'8000/2'}`,`loop_rate_reason: ${o.reason??'setting'}`,'loop_rate_guard_level: 0','loop_rate_gyro_odr_hz: 8000','loop_rate_gyro_spi_hz: 13500000','loop_rate_end: 1'].join('\r\n')+'\r\n';
async function main(){
 await test('only consistent, unambiguous API 1 requests advertise linked rates',()=>{
  const key='loop_rate_pairs: 1000:1000,8000:4000,8000:8000';
  const full=report().replace('loop_rate_end',key+'\r\nloop_rate_end');
  assert.deepEqual(parseLoopRateReport(full).gyroByPid,{'1000':'1000','4000':'8000','8000':'8000'});
  for(const raw of [report(),full.replace(key,key+'\r\n'+key),full.replace(key,'loop_rate_pairs: 1000:1000'),
   full.replace('8000:4000','4000:4000'),full.replace('8000:8000','8000:4000'),full.replace('pending_reboot: 0','pending_reboot: 1'),
   full.replace('api: 1','api: 2'),full.replace('loop_rate_end: 1','')]){
   assert.equal(parseLoopRateReport(raw)?.gyroByPid,undefined,raw);
  }
 });
 await test('options are exactly 1000|4000|8000 with 1k/4k/8k labels',()=>{
  assert.deepEqual([...LOOP_RATE_OPTIONS],['1000','4000','8000']);assert.equal(LOOP_RATE_SETTING_KEY,'loop_rate_hz');
  assert.deepEqual(Object.values(LOOP_RATE_OPTION_LABELS),['1 kHz','4 kHz','8 kHz']);
  for(const v of LOOP_RATE_OPTIONS)assert.equal(loopRateSetCommand(v),`set loop_rate_hz ${v}`);
  for(const bad of ['2000','4000.0','','8000 ',4000])assert.throws(()=>loopRateSetCommand(bad));
  for(const c of ['get loop_rate_hz','set loop_rate_hz 1000','set loop_rate_hz 4000','set loop_rate_hz 8000','loop_rate'])assert.ok(isLoopRateCliCommand(c),c);
  for(const c of ['set loop_rate_hz 2000','set loop_rate_hz 4000\nsave','set loop_rate_hz','get loop_rate'])assert.ok(!isLoopRateCliCommand(c),c);
 });
 await test('get reply: value, older FC (unknown key) and malformed',()=>{
  assert.deepEqual(parseLoopRateGetReply('loop_rate_hz=4000\r\n'),{kind:'value',value:'4000'});
  assert.deepEqual(parseLoopRateGetReply('unknown key\r\n'),{kind:'unsupported'});
  for(const bad of ['loop_rate_hz=2000','loop_rate_hz=4000.0','loop_rate_hz=04000','loop_rate_hz=4000\r\nloop_rate_hz=8000','','unknown — try help'])
   assert.equal(parseLoopRateGetReply(bad).kind,'malformed',JSON.stringify(bad));
 });
 await test('set reply: accepted only when echoed exactly, with the save + reboot note',()=>{
  assert.deepEqual(parseLoopRateSetReply(`ok loop_rate_hz=8000\r\n${NOTE}\r\n`,'8000'),{ok:true,value:'8000',rebootRequired:true});
  assert.equal(parseLoopRateSetReply('ok loop_rate_hz=4000\r\n','8000').ok,false,'echo must match the request');
  assert.equal(parseLoopRateSetReply(`ok loop_rate_hz=8000\r\n${NOTE}\r\nsaved\r\n`,'8000').ok,false,'no extra lines');
  assert.equal(parseLoopRateSetReply('set failed: loop_rate_hz must be 1000, 4000 or 8000\r\n','4000').reason,'invalid');
  const board=parseLoopRateSetReply('set failed: loop_rate_hz 8000 not supported on tmotor_f7_v2 (no 8 kHz gyro path)\r\n','8000');
  assert.equal(board.reason,'unsupported-board');assert.match(board.message,/tmotor_f7_v2 \(no 8 kHz gyro path\)/);
  // N3: the FW refusal is shown verbatim (never rewritten).
  assert.deepEqual(parseLoopRateSetReply('set failed: armed\r\n','1000'),{ok:false,reason:'armed',message:'set failed: armed'});
  assert.deepEqual(parseLoopRateSetReply('set failed: loop_rate_hz 8000 not supported on tmotor_f7_v2 (no 8 kHz gyro path)\r\n','8000'),
   {ok:false,reason:'unsupported-board',message:'set failed: loop_rate_hz 8000 not supported on tmotor_f7_v2 (no 8 kHz gyro path)'});
  assert.equal(LOOP_RATE_ARMED_LINE,'set failed: armed');assert.equal(LOOP_RATE_INVALID_LINE,'set failed: loop_rate_hz must be 1000, 4000 or 8000');
  assert.equal(loopRateUnsupportedLine('8000','tmotor_f7_v2'),'set failed: loop_rate_hz 8000 not supported on tmotor_f7_v2 (no 8 kHz gyro path)');
  assert.equal(parseLoopRateSetReply('unknown key\r\n','1000').reason,'unknown-key');
  assert.equal(parseLoopRateSetReply('',"1000").reason,'unexpected');
 });
 await test('loop_rate report: framed, strict per-key, unknown when absent',()=>{
  const r=parseLoopRateReport(report({setting:'8000',pending:'1'}));
  assert.deepEqual(r,{settingHz:'8000',bootSettingHz:'4000',pendingReboot:true,profile:'8000/2',active:'8000/2',reason:'setting',guardLevel:'0'});
  assert.equal(parseLoopRateReport(report().replace('loop_rate_end: 1\r\n','')),null,'unterminated');
  const old=parseLoopRateReport('loop_rate_api: 1\r\nloop_rate_profile: 8000/2\r\nloop_rate_active: 8000/2\r\nloop_rate_reason: board-profile\r\nloop_rate_end: 1\r\n');
  assert.equal(old.settingHz,null);assert.equal(old.pendingReboot,null);assert.equal(old.reason,'board-profile');
  assert.equal(parseLoopRateReport(report()+report().replace('loop_rate_api: 1\r\n','')).settingHz,null,'duplicate key is unknown');
  assert.equal(parseLoopRateReport(report({pending:'2'})).pendingReboot,null);
 });
 await test('view: unknown for older FC, reboot needed, pending, and an applied rate that differs from the setting',()=>{
  const older=loopRateSettingView({kind:'unsupported'},null,'1000');
  assert.equal(older.display,'unknown');assert.equal(older.selected,null);assert.equal(older.supported,false);assert.match(older.notices.join(' '),/older FC/);
  // N1: the Save + reboot note only when the FC reports the setting (supported===true).
  assert.doesNotMatch(older.notices.join(' '),/takes effect|report was not understood/);assert.equal(older.bootDisplay,'unknown');
  const none=loopRateSettingView(null,null,null);assert.equal(none.display,'unknown');assert.equal(none.supported,null);assert.deepEqual(none.notices,[]);
  const bad=loopRateSettingView({kind:'malformed',raw:'x'},null,null);assert.doesNotMatch(bad.notices.join(' '),/takes effect/);
  const ok=loopRateSettingView({kind:'value',value:'4000'},parseLoopRateReport(report()),'4000');
  assert.equal(ok.display,'4 kHz');assert.equal(ok.pendingReboot,false);assert.match(ok.notices.join(' '),/takes effect after Save \+ reboot/);
  assert.equal(ok.bootDisplay,'4 kHz','N2: applied-at-boot from loop_rate_boot_setting_hz');
  assert.doesNotMatch(ok.notices.join(' '),/instead of|fallback|Pending/);
  const pend=loopRateSettingView({kind:'value',value:'8000'},parseLoopRateReport(report({setting:'8000',pending:'1'})),'4000');
  assert.equal(pend.pendingReboot,true);assert.match(pend.notices.join(' '),/Pending: 8 kHz is selected; the controller runs its boot setting \(4 kHz\)/);
  assert.doesNotMatch(pend.notices.join(' '),/instead of|fallback/,'a pending change is not reported as a fallback');
  assert.match(pend.notices.join(' '),/until you Save and reboot/);assert.doesNotMatch(pend.notices.join(' '),/A loop-rate change takes effect/,'N1: folded into the Pending banner');
  assert.equal(pend.bootDisplay,'4 kHz');
  // N4: an active fallback still shows while a change is pending.
  const pendGuard=loopRateSettingView({kind:'value',value:'1000'},parseLoopRateReport(report({setting:'1000',boot:'8000',pending:'1',profile:'8000/1',active:'8000/2',reason:'overrun-guard'})),'4000');
  assert.equal(pendGuard.pendingReboot,true);assert.match(pendGuard.notices.join(' '),/^Pending: 1 kHz is selected/);
  assert.match(pendGuard.notices.join(' | '),/running 4000 Hz instead of its boot setting 8000 Hz \(overrun-guard\)/,'fallback shown while pending');
  const pendReason=loopRateSettingView({kind:'value',value:'8000'},parseLoopRateReport(report({setting:'8000',pending:'1',active:'1000/1',reason:'no-high-res-timebase'})),null);
  assert.match(pendReason.notices.join(' | '),/fallback: no-high-res-timebase/,'reason shown while pending');
  // N5: unparsed report -> pending/fallback unknown; boot unknown.
  const noRep=loopRateSettingView({kind:'value',value:'4000'},null,'4000');
  assert.match(noRep.notices.join(' '),/Loop-rate report was not understood: pending reboot and firmware fallback are unknown\./);assert.equal(noRep.bootDisplay,'unknown');
  assert.equal(loopRateSettingView({kind:'value',value:'4000'},parseLoopRateReport(report({boot:'2000'})),'4000').bootDisplay,'unknown','malformed boot key is unknown');
  const guard=loopRateSettingView({kind:'value',value:'8000'},parseLoopRateReport(report({setting:'8000',boot:'8000',profile:'8000/1',active:'8000/2',reason:'overrun-guard'})),'4000');
  assert.match(guard.notices.join(' '),/running 4000 Hz instead of its boot setting 8000 Hz \(overrun-guard\)/);
  const bidir=loopRateSettingView({kind:'value',value:'4000'},parseLoopRateReport(report({active:'1000/1',reason:'dshot-bidir-polled-listen'})),'1000');
  assert.match(bidir.notices.join(' '),/running 1000 Hz instead of its boot setting 4000 Hz \(dshot-bidir-polled-listen\)/);
  const noTarget=loopRateSettingView({kind:'value',value:'4000'},parseLoopRateReport(report({active:'1000/1',reason:'no-high-res-timebase'})),null);
  assert.match(noTarget.notices.join(' '),/fallback: no-high-res-timebase/,'without a status target the reason is still shown');
 });
 await test('MockLoopRateSetting follows the FW wire and boots only the saved value',()=>{
  let scenario='8000/2';const m=new MockLoopRateSetting(()=>scenario);
  assert.equal(m.handle('get loop_rate_hz',false),'loop_rate_hz=4000\r\n');
  assert.equal(m.handle('set loop_rate_hz 8000',true),'set failed: armed\r\n');
  assert.equal(m.handle('set loop_rate_hz 2000',false),'set failed: loop_rate_hz must be 1000, 4000 or 8000\r\n');
  assert.equal(m.handle('set loop_rate_hz 8000',false),`ok loop_rate_hz=8000\r\n${NOTE}\r\n`);
  assert.equal(parseLoopRateReport(m.handle('loop_rate',false)).pendingReboot,true);
  // N6: an unsaved RAM change is dropped by reboot.
  assert.equal(m.reboot(),null,'unsaved change not applied');assert.equal(m.handle('get loop_rate_hz',false),'loop_rate_hz=4000\r\n');
  assert.equal(parseLoopRateReport(m.handle('loop_rate',false)).pendingReboot,false);
  m.handle('set loop_rate_hz 8000',false);m.save();m.handle('set loop_rate_hz 1000',false);
  scenario=m.reboot();assert.equal(scenario,'8000/1','the saved value boots, not the later RAM value');assert.equal(parseLoopRateReport(m.handle('loop_rate',false)).pendingReboot,false);
  assert.equal(m.handle('get loop_rate_hz',false),'loop_rate_hz=8000\r\n');
  m.defaults();assert.equal(m.handle('get loop_rate_hz',false),'loop_rate_hz=4000\r\n');
  scenario='missing';assert.equal(m.handle('get loop_rate_hz',false),'unknown key\r\n');assert.equal(m.handle('set loop_rate_hz 1000',false),'unknown key\r\n');
  assert.match(m.handle('loop_rate',false),/^unknown/);assert.equal(m.handle('status',false),null);
  assert.deepEqual(LOOP_RATE_MOCK_SCENARIOS.map(mockLoopRateBootSetting),[null,'1000','4000','4000','8000','8000','1000','4000','8000','4000','4000','4000','1000']);
  assert.deepEqual(LOOP_RATE_MOCK_SCENARIOS.filter(mockLoopRateBidir),['bidir-4k','bidir-8k-capped','bidir-capture-failed','bidir-older-fc']);
  // Bidir is RAM-only: a bidir scenario reboots into its plain setting scenario.
  let b='bidir-8k-capped';const bm=new MockLoopRateSetting(()=>b);assert.equal(bm.reboot(),'8000/1');
  b='bidir-capture-failed';assert.equal(bm.reboot(),'8000/2');
 });
 await test('mock board without the 8 kHz path (tmotor_f7_v2) refuses 4000/8000 with the exact FW line',()=>{
  let scenario='1000/1-no8k';const m=new MockLoopRateSetting(()=>scenario);
  assert.deepEqual(mockLoopRateBoard(scenario),{id:'tmotor_f7_v2',has8k:false,defaultHz:'1000'});
  assert.equal(m.handle('get loop_rate_hz',false),'loop_rate_hz=1000\r\n');
  assert.equal(m.handle('set loop_rate_hz 8000',false),'set failed: loop_rate_hz 8000 not supported on tmotor_f7_v2 (no 8 kHz gyro path)\r\n');
  assert.equal(m.handle('set loop_rate_hz 4000',false),'set failed: loop_rate_hz 4000 not supported on tmotor_f7_v2 (no 8 kHz gyro path)\r\n');
  assert.equal(m.handle('set loop_rate_hz 8000',true),'set failed: armed\r\n','FW checks armed first');
  assert.equal(m.handle('get loop_rate_hz',false),'loop_rate_hz=1000\r\n','refusal leaves the setting');
  assert.equal(m.handle('set loop_rate_hz 1000',false),`ok loop_rate_hz=1000\r\n${NOTE}\r\n`);
  m.save();assert.equal(m.reboot(),null,'board stays tmotor after reboot');m.defaults();assert.equal(m.handle('get loop_rate_hz',false),'loop_rate_hz=1000\r\n');
  const r=parseLoopRateReport(m.handle('loop_rate',false));assert.equal(r.bootSettingHz,'1000');assert.equal(r.profile,'1000/1');assert.equal(r.pendingReboot,false);
 });
 await test('W4-006 mock Matek F722-PX: 8 kHz path, default 1000, 4000/8000 opt-in',()=>{
  let scenario='1000/1-px';const m=new MockLoopRateSetting(()=>scenario);
  assert.deepEqual(mockLoopRateBoard(scenario),{id:'matek_f722_px',has8k:true,defaultHz:'1000'});
  assert.equal(m.handle('get loop_rate_hz',false),'loop_rate_hz=1000\r\n');
  const r=parseLoopRateReport(m.handle('loop_rate',false));
  assert.equal(r.bootSettingHz,'1000');assert.equal(r.profile,'1000/1');assert.equal(r.pendingReboot,false);
  assert.match(m.handle('loop_rate',false),/loop_rate_pairs: 1000:1000,8000:4000,8000:8000\r\n/,'PX offers 4000 and 8000');
  assert.equal(m.handle('set loop_rate_hz 8000',false),`ok loop_rate_hz=8000\r\n${NOTE}\r\n`);
  assert.equal(m.handle('set loop_rate_hz 4000',false),`ok loop_rate_hz=4000\r\n${NOTE}\r\n`);
  m.defaults();assert.equal(m.handle('get loop_rate_hz',false),'loop_rate_hz=1000\r\n','board default stays 1000');
  m.handle('set loop_rate_hz 8000',false);m.save();assert.equal(m.reboot(),'8000/1','saved 8000 boots 8000/1');
 });
 await test('reason card: the FC token exactly as sent, unknown when missing, text only for that token',()=>{
  const rv=o=>loopRateReasonView(parseLoopRateReport(report(o)));
  assert.equal(LOOP_RATE_REASON_UNKNOWN,'unknown');
  assert.deepEqual(loopRateReasonView(null),{token:'unknown',explanation:null,fallback:false});
  const missing=parseLoopRateReport(report().replace('loop_rate_reason: setting\r\n',''));assert.equal(missing.reason,null);
  assert.deepEqual(loopRateReasonView(missing),{token:'unknown',explanation:null,fallback:false},'missing reason is unknown, never guessed');
  assert.equal(loopRateReasonView(parseLoopRateReport(report({reason:'Bad_Token!'}))).token,'unknown','malformed reason is unknown');
  const same=rv({reason:'setting'});assert.equal(same.token,'setting');assert.equal(same.fallback,false);
  for(const token of ['dshot-bidir-reply-window','dshot-bidir-capture-failed','dshot-bidir-polled-listen','overrun-guard','no-high-res-timebase','gyro-odr-below-8k','gyro-spi-clock-slow','board-has-no-8k-gyro-path']){
   const v=rv({reason:token,active:'1000/1'});assert.equal(v.token,token,'token as sent');assert.equal(v.fallback,true);assert.equal(v.explanation,LOOP_RATE_REASON_TEXT[token]);assert.ok(v.explanation);
  }
  const future=rv({reason:'some-future-reason'});assert.equal(future.token,'some-future-reason');assert.equal(future.explanation,null,'unrecognised token: verbatim, no invented text');
  assert.equal(rv({reason:'constructor'}).explanation,null,'no prototype keys');
  // The pre-B2 "bidir forces 1 kHz" copy belongs to exactly one token.
  const forces=Object.entries(LOOP_RATE_REASON_TEXT).filter(([,t])=>/forces a 1 kHz/.test(t)).map(([k])=>k);
  assert.deepEqual(forces,['dshot-bidir-polled-listen']);
  for(const token of ['setting','dshot-bidir-reply-window','dshot-bidir-capture-failed'])assert.doesNotMatch(rv({reason:token}).explanation,/polled|forces a 1 kHz/,token);
  assert.equal(rv({reason:'dshot-bidir-reply-window'}).explanation,'Bidirectional DShot is on: the eRPM reply does not fit an 8 kHz loop period, so the firmware lowers the loop below 8 kHz; the applied rate is the Loop target above.');
  assert.doesNotMatch(rv({reason:'dshot-bidir-reply-window'}).explanation,/4 kHz/,'no hardcoded applied rate');assert.match(rv({reason:'dshot-bidir-capture-failed'}).explanation,/capture/);
 });
 await test('B2 bidir reports: 4000 kept, 8000 capped, capture failure and an older FC, each with its own reason',()=>{
  const capped=loopRateSettingView({kind:'value',value:'8000'},parseLoopRateReport(report({setting:'8000',boot:'8000',profile:'8000/1',active:'8000/2',reason:'dshot-bidir-reply-window'})),'4000');
  assert.match(capped.notices.join(' '),/running 4000 Hz instead of its boot setting 8000 Hz \(dshot-bidir-reply-window\)/);
  const failed=loopRateSettingView({kind:'value',value:'4000'},parseLoopRateReport(report({active:'1000/1',reason:'dshot-bidir-capture-failed'})),'1000');
  assert.match(failed.notices.join(' '),/running 1000 Hz instead of its boot setting 4000 Hz \(dshot-bidir-capture-failed\)/);
  const kept=loopRateSettingView({kind:'value',value:'4000'},parseLoopRateReport(report({reason:'setting'})),'4000');
  assert.doesNotMatch(kept.notices.join(' '),/instead of|fallback|bidir|1 kHz/,'bidir at 4 kHz: no fallback text');
  const noReason=loopRateSettingView({kind:'value',value:'4000'},parseLoopRateReport(report({active:'1000/1'}).replace('loop_rate_reason: setting\r\n','')),'1000');
  assert.match(noReason.notices.join(' '),/\(reason unknown\)/);assert.doesNotMatch(noReason.notices.join(' '),/bidir/);
 });
 await test('real client over MockSerial: get/set/loop_rate per scenario, framed loop_rate, reboot needed',async()=>{
  const want={'1000/1':'1000','8000/2':'4000','unavailable':'4000','8000/1':'8000','8000/1-guard':'8000','1000/1-no8k':'1000',
   'bidir-4k':'4000','bidir-8k-capped':'8000','bidir-capture-failed':'4000','bidir-older-fc':'4000','reason-missing':'4000','1000/1-px':'1000'};
  for(const scenario of LOOP_RATE_MOCK_SCENARIOS){
   const client=new BobFlightCliClient(new MockTransportFactory(scenario==='missing'?undefined:{loopRateScenario:scenario}));
   await client.connect({path:'mock://bobflight',transport:'mock'});await new Promise(r=>setTimeout(r,15));
   const get=parseLoopRateGetReply(await client.sendCommand('get loop_rate_hz'));
   if(scenario==='missing'){assert.equal(get.kind,'unsupported');assert.equal(parseLoopRateSetReply(await client.sendCommand('set loop_rate_hz 8000'),'8000').reason,'unknown-key');await client.disconnect();continue;}
   assert.deepEqual(get,{kind:'value',value:want[scenario]},scenario);
   const target=parseLoopStatus(await client.sendCommand('status')).targetHz;
   const rep=parseLoopRateReport(await client.sendCommand('loop_rate'));
   assert.equal(rep.bootSettingHz,want[scenario]);assert.equal(rep.pendingReboot,false);
   const view=loopRateSettingView(get,rep,target);
   const below=['8000/1-guard','bidir-8k-capped','bidir-capture-failed','bidir-older-fc'];
   assert.equal(/instead of/.test(view.notices.join(' ')),below.includes(scenario),`${scenario}: runs below its setting only when the FC says so`);
   const reasons={'8000/1-guard':'overrun-guard','bidir-8k-capped':'dshot-bidir-reply-window','bidir-capture-failed':'dshot-bidir-capture-failed','bidir-older-fc':'dshot-bidir-polled-listen','reason-missing':'unknown'};
   assert.equal(loopRateReasonView(rep).token,reasons[scenario]??'setting',`${scenario}: reason exactly as the mock FC sent it`);
   assert.equal(/dshot_bidir=on/.test(await client.sendCommand('get dshot_bidir')),mockLoopRateBidir(scenario),`${scenario}: bidir state matches the fixture`);
   const set=parseLoopRateSetReply(await client.sendCommand('set loop_rate_hz 1000'),'1000');assert.deepEqual(set,{ok:true,value:'1000',rebootRequired:true});
   const after=loopRateSettingView(parseLoopRateGetReply(await client.sendCommand('get loop_rate_hz')),parseLoopRateReport(await client.sendCommand('loop_rate')),target);
   assert.equal(after.pendingReboot,!['1000/1','1000/1-no8k','1000/1-px'].includes(scenario));
   if(scenario==='1000/1-no8k'){
    const no=parseLoopRateSetReply(await client.sendCommand('set loop_rate_hz 8000'),'8000');
    assert.deepEqual(no,{ok:false,reason:'unsupported-board',message:'set failed: loop_rate_hz 8000 not supported on tmotor_f7_v2 (no 8 kHz gyro path)'});
    assert.deepEqual(parseLoopRateGetReply(await client.sendCommand('get loop_rate_hz')),{kind:'value',value:'1000'});
   }
   await assert.rejects(client.sendCommand('set loop_rate_hz 2000'),/unsupported CLI command/);
   await assert.rejects(client.sendCommand('set loop_rate_hz 4000\nsave'),/unsupported CLI command/);
   await client.disconnect();
  }
 });
 console.log(`PASS loop-rate setting protocol: ${passed} tests`);
}
main().catch(e=>{console.error(e);process.exitCode=1;});
