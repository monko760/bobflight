/* SPDX-License-Identifier: Apache-2.0 */
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');const path=require('node:path');
const {parseStorage,parseModes,parseConfigurationExport,parseSaveReply,canSaveStorage,CONFIG_EXPORT_MAX_BYTES,StorageFirmwareUpdateError,StorageFreshInstallError}=require('../../bobflight-configurator/protocol/dist');
const binary=process.argv[2]?path.resolve(process.argv[2]):path.resolve(__dirname,'../../bobflight-firmware/build-contract/bobflight_host');
const commands=['storage','diff all','dump all','mode_range ACRO 1 5 1300 1600','mode_range HORIZON 1 6 1600 1900','control_mode horizon','control_source aux','power_config 12.25 27.5 100 6 3.6 3.2 1500','dshot 600','storage','save','storage','diff all','dump all','modes'];
const run=spawnSync(binary,[],{input:commands.join('\n')+'\n',encoding:'utf8',maxBuffer:1024*1024});assert.equal(run.status,0,run.stderr);
const states=[...run.stdout.matchAll(/storage_api: 1\r?\n[\s\S]*?storage_end: 1\r?\n/g)].map(m=>parseStorage(m[0]));
assert.equal(states.length,3);assert.equal(states[0].state,'defaults');assert.equal(states[1].dirty,true);assert.equal(states[2].state,'saved');assert.equal(states[2].dirty,false);assert.equal(states[2].backend,'host_sim');assert.equal(canSaveStorage(states[2],true,false),false,'simulation must not offer physical flash save');
const backups=[...run.stdout.matchAll(/# bobflight_config: 1\r?\n[\s\S]*?# config_end: 1\r?\n/g)].map((m,i)=>parseConfigurationExport(m[0],i%2?'dump':'diff'));
assert.equal(backups.length,4);assert.match(backups[3].raw,/power_config 12.25 27.5 100 6/);assert.match(backups[3].raw,/dshot 600/);assert(!backups[0].raw.includes('\r\nmode_range '));assert.equal(backups[3].modeCount,8); /* N6: 8 modes */
for(const command of ['mode_range ACRO 1 5 1300 1600','mode_range HORIZON 1 6 1600 1900','control_mode horizon'])assert(backups[2].raw.includes(command+'\r\n'));
for(const e of backups){assert.equal(CONFIG_EXPORT_MAX_BYTES,8192);assert(Buffer.byteLength(e.raw)<CONFIG_EXPORT_MAX_BYTES);assert(!e.raw.includes('\r\narm\r\n'));assert(!e.raw.includes('\r\nsave\r\n'));}
assert(!parseSaveReply('saved\r\n').ok);assert(!parseSaveReply('saved: host_sim verified\r\n').ok);assert(parseSaveReply('saved: flash verified\r\n').ok);
assert.equal(states[2].schema,14);assert.equal(states[0].storedSchema,'none','fresh host: nothing loaded');assert.equal(states[2].storedSchema,'14','after a verified save');assert.match(states[2].scope,/,loop_rate_hz,gyro_notch1_hz,gyro_notch1_cutoff_hz,gyro_notch2_hz,gyro_notch2_cutoff_hz,rpm_filter_harmonics,rpm_filter_min_hz,rpm_filter_q_x100,motor_poles,motor_direction,align_board_roll,align_board_pitch,align_board_yaw,actual_rates,failsafe,beacon,modes_aux,level_tuning,crsf_telemetry,pid_extras,profiles,antigravity_dmin,throttle_shaping,motor_output_limit$/);
for(const invalid of ['storage_api: 1\r\n',run.stdout.match(/storage_api: 1\r?\n[\s\S]*?storage_end: 1\r?\n/)[0].replace('schema: 14','schema: 15')]){if(invalid!==undefined)assert.throws(()=>parseStorage(invalid));}
assert.match(backups[3].raw,/^# bobflight_config: 1\r\n# schema: 14\r\n/);
assert.throws(()=>parseConfigurationExport(backups[3].raw.replace('# schema: 14','# schema: 15'),'dump'));
assert.doesNotThrow(()=>parseConfigurationExport(backups[3].raw.replace('# schema: 14','# schema: 13').replace(',failsafe,beacon,modes_aux,level_tuning,crsf_telemetry,pid_extras,profiles,antigravity_dmin,throttle_shaping,motor_output_limit','').replace('# mode_count: 8','# mode_count: 4').split('\n').filter(((p)=>(l)=>{const m=/^set (pid|rate)_profile ([123])/.exec(l);if(m){p[m[1]]=m[2];return false;}const o=/^set (?:rate_|throttle_)/.test(l)?'rate':/^set (?:pid_|dterm_lpf_hz |tpa_|iterm_)/.test(l)?'pid':'';return !o||p[o]==='1';})({pid:'1',rate:'1'})/* schema 13 has one profile */).filter(l=>!l.startsWith('set failsafe_')&&!l.startsWith('set dshot_beacon_')&&!/^mode_range (BEEPER|PREARM|AIRMODE|FAILSAFE) /.test(l) && !/^set (angle_|horizon_transition_pct )/.test(l) && !l.startsWith('set crsf_telemetry')&&!/^set (?:pid_(?:roll|pitch|yaw)_f|tpa_rate|tpa_breakpoint|iterm_relax|iterm_relax_cutoff_hz) /.test(l)&&!/^set (?:antigravity_|d_min_)/.test(l)&&!/^set throttle_/.test(l)&&!l.startsWith('set motor_output_limit ')).join('\n'),'dump'),'N3: a schema 13 backup still imports');
// Schema 10 motor_direction: dump carries it right after motor_poles, diff omits the default props-out; a schema 9 export cannot carry it.
assert.match(backups[3].raw,/\r\nset motor_poles 14\r\nset align_board_roll 0\r\nset align_board_pitch 0\r\nset align_board_yaw 0\r\n[\s\S]*?set motor_direction props-out\r\n/);assert(!/set motor_direction/.test(backups[0].raw),'diff omits the default props-out');
for(const bad of ['set motor_direction props-mixed','set motor_direction 1','set motor_direction PROPS-IN'])assert.throws(()=>parseConfigurationExport(backups[3].raw.replace('set motor_direction props-out',bad),'dump'),bad);
assert.doesNotThrow(()=>parseConfigurationExport(backups[3].raw.replace('set motor_direction props-out','set motor_direction props-in'),'dump'));
assert.match(backups[3].raw,/\r\nset loop_rate_hz (1000|4000|8000)\r\n/);assert(!/set loop_rate_hz/.test(backups[0].raw),'diff omits the board-default loop rate');
for(const bad of ['set loop_rate_hz 2000','set loop_rate_hz 4000.0'])assert.throws(()=>parseConfigurationExport(backups[3].raw.replace(/set loop_rate_hz \d+/,bad),'dump'));
// Schema 8 manual gyro notches: dump carries all four (cutoff before centre), diff omits the default-off pairs; a schema 7 export cannot carry them.
assert.match(backups[3].raw,/\r\nset gyro_notch1_cutoff_hz 0\r\nset gyro_notch1_hz 0\r\nset gyro_notch2_cutoff_hz 0\r\nset gyro_notch2_hz 0\r\n/);assert(!/set gyro_notch/.test(backups[0].raw),'diff omits default-off notches');
for(const bad of ['set gyro_notch1_hz 10','set gyro_notch1_hz 1200','set gyro_notch1_hz -1'])assert.throws(()=>parseConfigurationExport(backups[3].raw.replace('set gyro_notch1_hz 0',bad),'dump'),bad);
assert.throws(()=>parseConfigurationExport(backups[3].raw.replace('set gyro_notch2_cutoff_hz 0','set gyro_notch2_cutoff_hz 1000'),'dump'));
// P2: a fresh dump lists three PID and three rate profiles and ends on the active one (1 / 1); a fresh diff names no profile.
{const selectors=raw=>raw.split(/\r?\n/).filter(l=>/^set (?:pid|rate)_profile /.test(l)).join(';');
 assert.equal(selectors(backups[3].raw),'set pid_profile 1;set pid_profile 2;set pid_profile 3;set pid_profile 1;set rate_profile 1;set rate_profile 2;set rate_profile 3;set rate_profile 1');assert.equal(selectors(backups[0].raw),'');
 assert.throws(()=>parseConfigurationExport(backups[3].raw.replace(',pid_extras,profiles,antigravity_dmin,throttle_shaping,motor_output_limit',',pid_extras'),'dump'),/profile selector/,'selector lines need the profiles scope');
 assert.throws(()=>parseConfigurationExport(backups[3].raw.replace('set pid_profile 2','set pid_profile 1'),'dump'),/Duplicate exported setting/);}
// Schema 9 RPM filter: dump carries all four whole numbers, diff omits defaults; a schema 8 export cannot carry them.
assert.match(backups[3].raw,/\r\nset rpm_filter_harmonics 0\r\nset rpm_filter_min_hz 100\r\nset rpm_filter_q_x100 500\r\nset motor_poles 14\r\n/);assert(!/set (rpm_filter|motor_poles)/.test(backups[0].raw),'diff omits default RPM filter');
const rpmDefault={rpm_filter_harmonics:'0',rpm_filter_min_hz:'100',rpm_filter_q_x100:'500',motor_poles:'14'};
for(const bad of ['set rpm_filter_harmonics 4','set rpm_filter_harmonics 1.5','set rpm_filter_min_hz 49','set rpm_filter_q_x100 1001','set motor_poles 13','set motor_poles 38']){const key=bad.split(' ')[1];assert.throws(()=>parseConfigurationExport(backups[3].raw.replace(`set ${key} ${rpmDefault[key]}`,bad),'dump'),bad);}
assert.doesNotThrow(()=>parseConfigurationExport(backups[3].raw.replace('set rpm_filter_harmonics 0','set rpm_filter_harmonics 3').replace('set motor_poles 14','set motor_poles 36'),'dump'));
assert.throws(()=>parseConfigurationExport(backups[3].raw.replace('# config_end: 1','arm\r\n# config_end: 1'),'dump'));
assert.throws(()=>parseConfigurationExport(backups[3].raw.replace('mode_range HORIZON 1 6 1600 1900','mode_range HORIZON 1 257 1600 1900'),'dump'));
const actual=run.stdout.match(/storage_api: 1\r?\n[\s\S]*?storage_end: 1\r?\n/)[0];
const ready=parseStorage(actual.replace('backend: host_sim','backend: flash'));
assert(canSaveStorage(ready,true,false));assert(canSaveStorage({...ready,flightEnabled:true},true,false));for(const key of ['armed','benchActive','calibrationActive'])assert(!canSaveStorage({...ready,[key]:true},true,false));assert(!canSaveStorage(ready,false,false));assert(!canSaveStorage(ready,true,true));
console.log('PASS real firmware → storage/export parsers: four modes, Horizon + manual selection, unsupported AUX refusal, defaults/deltas, dirty/verified simulation distinction, unsafe save locks, legacy/truncated/invalid exports, no arm/save in backups');

assert.match(run.stdout,/control_source refused: manual only/);
assert.match(backups[3].raw,/control_source manual\r\n/);
assert(!backups[3].raw.includes('control_source aux'));
console.log('PASS refused AUX command cannot corrupt saved manual source; Save remains available in main image while disarmed');

// Mounting keys are current schema only; retain strict old/future-schema boundaries.
assert.throws(()=>parseConfigurationExport(backups[3].raw.replace('# schema: 14','# schema: 10'),'dump'),'schema10 cannot carry mounting keys');
assert(!/set align_board_/.test(backups[0].raw),'default mounting omitted from diff');
for(const invalid of ['181','-181','0.5','NaN'])assert.throws(()=>parseConfigurationExport(backups[3].raw.replace('set align_board_roll 0','set align_board_roll '+invalid),'dump'));
const mount=spawnSync(binary,[],{input:'set align_board_roll 180\nset align_board_yaw 90\ndiff all\ndump all\nsave\nstorage\n',encoding:'utf8',maxBuffer:1024*1024});assert.equal(mount.status,0,mount.stderr);
for(const [i,m] of [...mount.stdout.matchAll(/# bobflight_config: 1\r?\n[\s\S]*?# config_end: 1\r?\n/g)].entries()){
 const exp=parseConfigurationExport(m[0],i?'dump':'diff');assert.match(exp.raw,/set align_board_roll 180\r?\n/);assert.match(exp.raw,/set align_board_yaw 90\r?\n/);
}
assert.match(mount.stdout,/saved: host_sim verified/);assert.match(mount.stdout,/state: saved/);
console.log('PASS actual schema14 mounting exports and Save, bounded current domain, old/future schema rejection');

for(let schema=1;schema<=15;schema++)if(schema!==14){assert.throws(()=>parseStorage(actual.replace('schema: 14',`schema: ${schema}`)),schema===13?StorageFirmwareUpdateError:schema<13?StorageFreshInstallError:/is not schema 14/);if(schema!==13)assert.throws(()=>parseConfigurationExport(backups[3].raw.replace('# schema: 14',`# schema: ${schema}`),'dump'));}
// N3 stored_schema: required, by name, only 14|13|none; newer_settings is a schema 14 error state.
assert.throws(()=>parseStorage(actual.replace(/stored_schema: [a-z0-9]+\r?\n/,'')),/missing stored_schema/);
assert.throws(()=>parseStorage(actual.replace(/stored_schema: [a-z0-9]+/,'stored_schema: 12')),/unknown stored_schema/);
for(const axis of ['roll','pitch','yaw'])for(const parameter of ['center','max','expo'])assert(backups[3].raw.includes(`set rate_${parameter}_${axis} `));
for(const removed of ['rate_type','rate_expo'])assert.throws(()=>parseConfigurationExport(backups[3].raw.replace('# config_end: 1',`set ${removed} 0\r\n# config_end: 1`),'dump'));
console.log('PASS Actual-only nine-key export, schema 13/14 import, schema1..12/15 rejection, schema 13 FC = firmware update (not fresh install), stored_schema strict, removed legacy keys refused');

const badRate=spawnSync(binary,[],{input:'get rate_center_roll\nset rate_center_roll 123junk\nget rate_center_roll\n',encoding:'utf8'});assert.equal(badRate.status,0);assert.match(badRate.stdout,/set failed/);const rateReads=[...badRate.stdout.matchAll(/^rate_center_roll=(\S+)/gm)].map(m=>Number(m[1]));assert.deepEqual(rateReads,[200,200],'malformed rate input must not change configuration');
