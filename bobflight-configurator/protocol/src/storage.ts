import { THROTTLE_SHAPING_KEYS, scopeHasThrottleShaping, throttleShapingExportValueValid } from "./throttle-shaping";
import { MOTOR_OUTPUT_LIMIT_KEY, scopeHasMotorOutputLimit, motorOutputLimitExportValueValid } from "./motor-output-limit";
import {isSettingsKey,validateSettingValue,ACTUAL_RATE_KEYS} from "./settings";
/* SPDX-License-Identifier: Apache-2.0 */
import {snapshot,bit,uint,isModeRangeCommand} from './parse-modes';
export const STORAGE_SCOPE='pid_rates,receiver_uart,receiver_map,mode_ranges,control_selection,accel_calibration,power,dshot,min_throttle,airmode,gyro_lpf_hz,dterm_lpf_hz,pid_yaw_d,loop_rate_hz,gyro_notch1_hz,gyro_notch1_cutoff_hz,gyro_notch2_hz,gyro_notch2_cutoff_hz,rpm_filter_harmonics,rpm_filter_min_hz,rpm_filter_q_x100,motor_poles,motor_direction,align_board_roll,align_board_pitch,align_board_yaw,actual_rates';
export const STORAGE_SCOPE_V13=STORAGE_SCOPE;
/** Schema 14 (N3) reports the same scope as schema 13: no new saved settings yet. */
/** Current schema 14 firmware (P2) reports the scope with `,failsafe,beacon,modes_aux,level_tuning,crsf_telemetry,pid_extras,profiles`. */
export const STORAGE_SCOPE_V14=`${STORAGE_SCOPE},failsafe,beacon,modes_aux,level_tuning,crsf_telemetry,pid_extras,profiles,antigravity_dmin,throttle_shaping,motor_output_limit`;
/** N4 failsafe settings (schema 14, append-only): N4 firmware appends `,failsafe` to the schema 14 scope. */
export const STORAGE_SCOPE_V14_PRE_N4=STORAGE_SCOPE;
export const STORAGE_SCOPE_V14_N4=`${STORAGE_SCOPE},failsafe`;
/** N8 DShot beacon settings (schema 14, append-only): N8 firmware appends `,beacon` after `,failsafe`. */
export const STORAGE_SCOPE_V14_N8=`${STORAGE_SCOPE},failsafe,beacon`;
/** N6 radio-switch modes (schema 14, append-only): N6 firmware appends `,modes_aux` after `,beacon`. */
export const STORAGE_SCOPE_V14_N6=`${STORAGE_SCOPE},failsafe,beacon,modes_aux`;
export function scopeHasModesAux(scope:string|undefined):boolean{return (scope??'').split(',').includes('modes_aux');}
/** N7 Angle/Horizon tuning (schema 14, append-only): N7 firmware appends `,level_tuning` after `,modes_aux`. */
export const STORAGE_SCOPE_V14_N7=`${STORAGE_SCOPE},failsafe,beacon,modes_aux,level_tuning`;
export function scopeHasLevelTuning(scope:string|undefined):boolean{return (scope??'').split(',').includes('level_tuning');}
/** N9 CRSF telemetry (schema 14, append-only): N9 firmware appends `,crsf_telemetry` after `,level_tuning`. */
export const STORAGE_SCOPE_V14_N9=`${STORAGE_SCOPE},failsafe,beacon,modes_aux,level_tuning,crsf_telemetry`;
export function scopeHasCrsfTelemetry(scope:string|undefined):boolean{return (scope??'').split(',').includes('crsf_telemetry');}
/** N12 PID extras (schema 14, append-only, layout 340 -> 356): N12 firmware appends `,pid_extras` after `,crsf_telemetry`. */
export const STORAGE_SCOPE_V14_N12=`${STORAGE_SCOPE},failsafe,beacon,modes_aux,level_tuning,crsf_telemetry,pid_extras`;
export function scopeHasPidExtras(scope:string|undefined):boolean{return (scope??'').split(',').includes('pid_extras');}
export const PID_EXTRAS_KEYS=['pid_roll_f','pid_pitch_f','pid_yaw_f','tpa_rate','tpa_breakpoint','iterm_relax','iterm_relax_cutoff_hz'] as const;
export type PidExtrasKey=typeof PID_EXTRAS_KEYS[number];
export const PID_EXTRAS_DEFAULTS={pid_roll_f:0,pid_pitch_f:0,pid_yaw_f:0,tpa_rate:0,tpa_breakpoint:65,iterm_relax:0,iterm_relax_cutoff_hz:15} as const;
export const PID_EXTRAS_BOUNDS={pid_roll_f:{min:0,max:0.02},pid_pitch_f:{min:0,max:0.02},pid_yaw_f:{min:0,max:0.02},tpa_rate:{min:0,max:75},tpa_breakpoint:{min:20,max:95},iterm_relax:{min:0,max:1},iterm_relax_cutoff_hz:{min:5,max:50}} as const;
export function isPidExtrasKey(key:string):key is PidExtrasKey{return (PID_EXTRAS_KEYS as readonly string[]).includes(key);}
export function pidExtrasKeyIsFloat(key:string):boolean{return key==='pid_roll_f'||key==='pid_pitch_f'||key==='pid_yaw_f';}
/** Domain check for one N12 value: finite; pid_*_f within [0, 0.02] at binary32 precision; the others whole numbers in range. */
export function validatePidExtrasValue(key:string,value:number):boolean{
 if(!isPidExtrasKey(key)||!Number.isFinite(value))return false;
 const b=PID_EXTRAS_BOUNDS[key];
 if(pidExtrasKeyIsFloat(key))return Math.fround(value)>=Math.fround(b.min)&&Math.fround(value)<=Math.fround(b.max);
 return Number.isInteger(value)&&value>=b.min&&value<=b.max;
}
/** Fail-closed check for one exported `set <n12 key> <token>` value token (exact FW spelling:
 * plain decimal without sign/exponent/leading zeros; whole-number keys have no fraction; iterm_relax exactly 0 or 1). */
export function pidExtrasExportValueValid(key:string,value:string):boolean{
 if(!isPidExtrasKey(key))return false;
 if(key==='iterm_relax')return value==='0'||value==='1';
 if(pidExtrasKeyIsFloat(key)){if(!/^(?:(?:0|[1-9]\d*)(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value))return false;}
 else if(!/^(?:0|[1-9]\d*)$/.test(value))return false;
 return validatePidExtrasValue(key,Number(value));
}
/** N12 CLI lines the Configurator may send: `get <n12 key>` and `set <n12 key> <valid>`. */
export function isPidExtrasCliCommand(cmd:string):boolean{
 const g=/^get ([a-z_]+)$/.exec(cmd);if(g)return isPidExtrasKey(g[1]);
 const s=/^set ([a-z_]+) (\S+)$/.exec(cmd);return !!s&&pidExtrasExportValueValid(s[1],s[2]);
}
/** Fail-closed check for one exported `set crsf_telemetry <token>` value: exactly 0 or 1. */
export function crsfTelemetryExportValueValid(value:string):boolean{return value==='0'||value==='1';}
/** N9 CLI lines the Configurator may send: `get crsf_telemetry` and `set crsf_telemetry 0|1` (strict). */
export function isCrsfTelemetryCliCommand(cmd:string):boolean{
 if(cmd==='get crsf_telemetry')return true;
 const s=/^set crsf_telemetry (\S+)$/.exec(cmd);return !!s&&crsfTelemetryExportValueValid(s[1]);
}
export const LEVEL_TUNING_KEYS=['angle_limit_deg','angle_strength','angle_max_rate_dps','horizon_transition_pct'] as const;
export type LevelTuningKey=typeof LEVEL_TUNING_KEYS[number];
export const LEVEL_TUNING_DEFAULTS={angle_limit_deg:25,angle_strength:4,angle_max_rate_dps:200,horizon_transition_pct:10} as const;
export const LEVEL_TUNING_BOUNDS={angle_limit_deg:{min:10,max:65},angle_strength:{min:1,max:10},angle_max_rate_dps:{min:50,max:500},horizon_transition_pct:{min:0,max:90}} as const;
export function isLevelTuningKey(key:string):key is LevelTuningKey{return (LEVEL_TUNING_KEYS as readonly string[]).includes(key);}
/** Client-side / export domain check for one N7 value: finite, within bounds, and a whole
 * number for the three integer keys. angle_strength compares at binary32 precision. */
export function validateLevelTuningValue(key:string,value:number):boolean{
 if(!isLevelTuningKey(key)||!Number.isFinite(value))return false;
 const b=LEVEL_TUNING_BOUNDS[key];
 if(key==='angle_strength')return Math.fround(value)>=Math.fround(b.min)&&Math.fround(value)<=Math.fround(b.max);
 return Number.isInteger(value)&&value>=b.min&&value<=b.max;
}
/** Fail-closed check for one exported `set <n7 key> <token>` value token (exact FW spelling:
 * plain decimal; integer keys have no fraction, sign or exponent). */
export function levelTuningExportValueValid(key:string,value:string):boolean{
 if(!isLevelTuningKey(key))return false;
 if(key==='angle_strength'){if(!/^(?:(?:0|[1-9]\d*)(?:\.\d+)?|\.\d+)$/.test(value))return false;}
 else if(!/^(?:0|[1-9]\d*)$/.test(value))return false;
 return validateLevelTuningValue(key,Number(value));
}
/** N7 CLI lines the Configurator may send: `get <n7 key>` and `set <n7 key> <valid>`. */
export function isLevelTuningCliCommand(cmd:string):boolean{
 const g=/^get ([a-z_]+)$/.exec(cmd);if(g)return isLevelTuningKey(g[1]);
 const s=/^set ([a-z_]+) (\S+)$/.exec(cmd);return !!s&&levelTuningExportValueValid(s[1],s[2]);
}
/** P2 PID and rate profiles (schema 14, append-only, layout 356 -> 544): P2 firmware appends `,profiles` after `,pid_extras`. */
export const STORAGE_SCOPE_V14_P2=`${STORAGE_SCOPE},failsafe,beacon,modes_aux,level_tuning,crsf_telemetry,pid_extras,profiles`;
export function scopeHasProfiles(scope:string|undefined):boolean{return (scope??'').split(',').includes('profiles');}
export const PROFILE_SELECTORS=['pid_profile','rate_profile'] as const;
export type ProfileSelector=typeof PROFILE_SELECTORS[number];
export const PROFILE_NUMBERS=[1,2,3] as const;
export type ProfileNumber=typeof PROFILE_NUMBERS[number];
/** Settings stored once per PID profile, in firmware export order. Everything else is shared by all profiles. */
export const ANTIGRAVITY_DMIN_KEYS=['antigravity_gain','antigravity_cutoff_hz','d_min_roll','d_min_pitch','d_min_yaw','d_min_gain','d_min_advance'] as const;
export const PID_PROFILE_KEYS=['pid_roll_p','pid_roll_i','pid_roll_d','pid_pitch_p','pid_pitch_i','pid_pitch_d','pid_yaw_p','pid_yaw_i','pid_yaw_d','dterm_lpf_hz',...PID_EXTRAS_KEYS,...ANTIGRAVITY_DMIN_KEYS,MOTOR_OUTPUT_LIMIT_KEY] as const;
/** Settings stored once per rate profile, in firmware export order. */
export const RATE_PROFILE_KEYS=['rate_max_roll','rate_max_pitch','rate_max_yaw','rate_center_roll','rate_center_pitch','rate_center_yaw','rate_expo_roll','rate_expo_pitch','rate_expo_yaw',...THROTTLE_SHAPING_KEYS] as const;
/** P3 Anti-Gravity and D-Min (schema 14, append-only, layout 544 -> 628): P3 firmware appends `,antigravity_dmin` after `,profiles`. */
export const STORAGE_SCOPE_V14_P3=`${STORAGE_SCOPE_V14_P2},antigravity_dmin`;
export function scopeHasAntigravityDmin(scope:string|undefined):boolean{return (scope??'').split(',').includes('antigravity_dmin');}
/** P4 throttle shaping and limit: P4 firmware appends `,throttle_shaping` after `,antigravity_dmin`. */
export const STORAGE_SCOPE_V14_P4=`${STORAGE_SCOPE_V14_P3},throttle_shaping`;
/** P5 motor output limit: P5 firmware appends `,motor_output_limit` after `,throttle_shaping` (37th token). */
export const STORAGE_SCOPE_V14_P5=`${STORAGE_SCOPE_V14_P4},motor_output_limit`;
export type AntigravityDminKey=typeof ANTIGRAVITY_DMIN_KEYS[number];
export const ANTIGRAVITY_DMIN_DEFAULTS={antigravity_gain:1,antigravity_cutoff_hz:5,d_min_roll:0,d_min_pitch:0,d_min_yaw:0,d_min_gain:37,d_min_advance:20} as const;
export const ANTIGRAVITY_DMIN_BOUNDS={antigravity_gain:{min:1,max:10},antigravity_cutoff_hz:{min:1,max:50},d_min_roll:{min:0,max:0.05},d_min_pitch:{min:0,max:0.05},d_min_yaw:{min:0,max:0.05},d_min_gain:{min:0,max:100},d_min_advance:{min:0,max:200}} as const;
export function isAntigravityDminKey(key:string):key is AntigravityDminKey{return (ANTIGRAVITY_DMIN_KEYS as readonly string[]).includes(key);}
/** antigravity_gain and d_min_roll/pitch/yaw are floats; the cutoff and the two D-Min weights are whole numbers. */
export function antigravityDminKeyIsFloat(key:string):boolean{return key==='antigravity_gain'||key==='d_min_roll'||key==='d_min_pitch'||key==='d_min_yaw';}
/** Domain check for one P3 value: finite and in range; floats at binary32 precision; integer keys whole numbers. */
export function validateAntigravityDminValue(key:string,value:number):boolean{
 if(!isAntigravityDminKey(key)||!Number.isFinite(value))return false;
 const b=ANTIGRAVITY_DMIN_BOUNDS[key];
 if(antigravityDminKeyIsFloat(key))return Math.fround(value)>=Math.fround(b.min)&&Math.fround(value)<=Math.fround(b.max);
 return Number.isInteger(value)&&value>=b.min&&value<=b.max;
}
/** Fail-closed check for one exported P3 value token (FW spelling: plain decimal, optional exponent for floats, no sign or leading zeros; integer keys have no fraction or exponent). */
export function antigravityDminExportValueValid(key:string,value:string):boolean{
 if(!isAntigravityDminKey(key))return false;
 if(antigravityDminKeyIsFloat(key)){if(!/^(?:(?:0|[1-9]\d*)(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value))return false;}
 else if(!/^(?:0|[1-9]\d*)$/.test(value))return false;
 return validateAntigravityDminValue(key,Number(value));
}
/** P3 CLI lines the Configurator may send: get and set of the seven P3 keys. */
export function isAntigravityDminCliCommand(cmd:string):boolean{
 const g=/^get ([a-z_]+)$/.exec(cmd);if(g)return isAntigravityDminKey(g[1]);
 const s=/^set ([a-z_]+) (\S+)$/.exec(cmd);return !!s&&antigravityDminExportValueValid(s[1],s[2]);
}
/** The selector whose profiles hold this setting, or null for a shared setting. */
export function profileSelectorFor(key:string):ProfileSelector|null{
 return (PID_PROFILE_KEYS as readonly string[]).includes(key)?'pid_profile':(RATE_PROFILE_KEYS as readonly string[]).includes(key)?'rate_profile':null;
}
/** P2 CLI lines the Configurator may send: `get pid_profile|rate_profile` and `set pid_profile|rate_profile 1|2|3` (exact). */
export function isProfileCliCommand(cmd:string):boolean{return /^(?:get (?:pid|rate)_profile|set (?:pid|rate)_profile [123])$/.test(cmd);}
/** The profile in a `pid_profile=N` / `ok pid_profile=N` reply; null for anything else (refusal, other key, bad number). */
export function parseProfileReply(raw:string,selector:ProfileSelector,verb:'get'|'set'):ProfileNumber|null{
 const m=/^(ok )?(pid_profile|rate_profile)=([123])$/.exec(raw.trim());
 return m&&m[2]===selector&&(verb==='set')===!!m[1]?Number(m[3]) as ProfileNumber:null;
}
export const AUX_MODE_RANGE_NAMES=['BEEPER','PREARM','AIRMODE','FAILSAFE'] as const;
export const BEACON_SETTING_KEYS=['dshot_beacon_tone','dshot_beacon_rx_lost','dshot_beacon_rx_set'] as const;
export type BeaconSettingKey=typeof BEACON_SETTING_KEYS[number];
export const BEACON_DEFAULTS={dshot_beacon_tone:0,dshot_beacon_rx_lost:0,dshot_beacon_rx_set:0} as const;
export function scopeHasBeacon(scope:string|undefined):boolean{return (scope??'').split(',').includes('beacon');}
/** Fail-closed domain check for one `set dshot_beacon_*` value token (exact FW spelling: plain decimal integer). */
export function beaconExportValueValid(key:string,value:string):boolean{
 if(!(BEACON_SETTING_KEYS as readonly string[]).includes(key)||!/^(?:0|[1-9]\d?)$/.test(value))return false;
 const n=Number(value);
 return key==='dshot_beacon_tone'?n<=5:n<=1;
}
/** Schema 14 scopes accepted from firmware: pre-N4 (no ,failsafe), N4 (,failsafe), N8 (,failsafe,beacon), N6 (,failsafe,beacon,modes_aux), N7 (...,modes_aux,level_tuning), N9 (...,level_tuning,crsf_telemetry), N12 (...,crsf_telemetry,pid_extras), P2 (...,pid_extras,profiles). */
export const STORAGE_SCOPE_V14_ACCEPTED=[STORAGE_SCOPE_V14_PRE_N4,STORAGE_SCOPE_V14_N4,STORAGE_SCOPE_V14_N8,STORAGE_SCOPE_V14_N6,STORAGE_SCOPE_V14_N7,STORAGE_SCOPE_V14_N9,STORAGE_SCOPE_V14_N12,STORAGE_SCOPE_V14_P2,STORAGE_SCOPE_V14_P3,STORAGE_SCOPE_V14_P4,STORAGE_SCOPE_V14_P5] as const;
export function isAcceptedV14Scope(scope:string|undefined):boolean{return (STORAGE_SCOPE_V14_ACCEPTED as readonly string[]).includes(scope??'');}
export const FAILSAFE_SETTING_KEYS=['failsafe_procedure','failsafe_delay_ms','failsafe_off_delay_ms','failsafe_throttle'] as const;
export type FailsafeSettingKey=typeof FAILSAFE_SETTING_KEYS[number];
export const FAILSAFE_DEFAULTS={failsafe_procedure:'drop',failsafe_delay_ms:0,failsafe_off_delay_ms:3000,failsafe_throttle:0.35} as const;
export function scopeHasFailsafe(scope:string|undefined):boolean{return (scope??'').split(',').includes('failsafe');}
/** Fail-closed domain check for one `set failsafe_*` value token (exact FW spelling). */
export function failsafeExportValueValid(key:string,value:string):boolean{
 if(key==='failsafe_procedure')return value==='drop'||value==='land';
 if(key==='failsafe_delay_ms')return /^(?:0|[1-9]\d{0,3})$/.test(value)&&Number(value)<=5000;
 if(key==='failsafe_off_delay_ms')return /^(?:0|[1-9]\d{0,4})$/.test(value)&&Number(value)<=10000;
 /* Compare at binary32 precision: FW stores float and prints %.9g, so 0.8f is exported as 0.800000012. */
 if(key==='failsafe_throttle'){const n=Number(value);return /^(?:0(?:\.\d+)?|\.\d+)$/.test(value)&&Number.isFinite(n)&&n>=0&&Math.fround(n)<=Math.fround(0.8);}
 return false;
}
export const STORAGE_PAYLOAD_BYTES_V13=256;
export const MOTOR_DIRECTION_EXPORT_TOKENS=['props-out','props-in'] as const;
/** P2: 3072 -> 8192 (FW CONFIG_EXPORT_MAX_BYTES), so `dump all` holds all six profiles. */
export const CONFIG_EXPORT_MAX_BYTES=8192;
/** Schema 9 export domain of the RPM filter keys (FW config_rpm_value_valid). */
export function rpmExportValueValid(key:string,n:number):boolean{
 if(!Number.isInteger(n))return false;
 if(key==='rpm_filter_harmonics')return n>=0&&n<=3;
 if(key==='rpm_filter_min_hz')return n>=50&&n<=200;
 if(key==='rpm_filter_q_x100')return n>=100&&n<=1000;
 if(key==='motor_poles')return n>=4&&n<=36&&n%2===0;
 return false;
}
const scopeFor=(v:string|undefined)=>v==='14'?STORAGE_SCOPE_V14:v==='13'?STORAGE_SCOPE_V13:undefined;
/** Export `# schema:` values this Configurator imports (frozen N3: 13 and 14, nothing else). */
export const IMPORT_EXPORT_SCHEMAS=['13','14'] as const;
const importable=(v:string|undefined)=>(IMPORT_EXPORT_SCHEMAS as readonly string[]).includes(v??'');
/** N3 `storage` line `stored_schema:` (frozen): the schema of the record the FC last loaded or saved. */
export const STORED_SCHEMA_VALUES=['14','13','none'] as const;
export type StoredSchema=typeof STORED_SCHEMA_VALUES[number];
/** Frozen N3 UI wording (Config Lead). Shown when stored_schema is 13. */
export const STORAGE_CARRY_OVER_TEXT='Compatible schema 13 settings can carry over. Corrected PX firmware holds legacy records for separate review.';
/** Config Lead wording for schema 13 firmware (StorageFirmwareUpdateError). Old firmware cannot write schema 14. */
export const STORAGE_FIRMWARE_UPDATE_TEXT='Only compatible schema 13 settings can carry over. Corrected PX firmware does not migrate legacy records.';
/** Frozen N3 downgrade note, shown with the carry-over line when stored_schema is 13. */
export const STORAGE_DOWNGRADE_NOTE='Downgrade is unsupported. A schema number does not establish frame compatibility or authorize erasure.';
/** Frozen N3 wording for last_error newer_settings. */
export const STORAGE_NEWER_SETTINGS_TEXT='The controller reports a newer settings format. Compatibility is unverified. Save is unavailable.';
export interface StorageSnapshot {backend:'flash'|'host_sim'|'unsupported';schema:14;storedSchema:StoredSchema;state:'saved'|'dirty'|'defaults'|'error'|'unsupported';dirty:boolean;generation:number;lastError:string;scope:string;armed:boolean;benchActive:boolean;calibrationActive:boolean;flightEnabled:boolean}
/**
 * The controller's `storage` reply could not be read (F5): malformed, incomplete,
 * contradictory, an unknown backend/state, a scope that does not match schema 14,
 * or a newer schema. This is NOT "fresh install required" (that is the
 * controller's own last_error token, or an older schema below). `raw` is the reply as received.
 */
export class StorageReplyError extends Error {
 constructor(readonly reason:string,readonly raw:string){super(`Storage reply could not be read: ${reason}`);this.name='StorageReplyError';}
}
/**
 * A well-formed `storage` reply from an OLDER storage schema (below 13): the
 * controller really needs a fresh install of current firmware. This is the only
 * case a storage read may be shown as "Fresh install required".
 */
export class StorageFreshInstallError extends Error {
 constructor(readonly schema:number,readonly raw:string){super(`Fresh install required: the controller reports storage schema ${schema}; this Configurator needs storage schema ${STORAGE_SCHEMA}`);this.name='StorageFreshInstallError';}
}
/**
 * A well-formed `storage` reply from schema 13 firmware (N3): NOT a fresh install.
 * Schema 14 firmware migrates the saved schema 13 record, so updating firmware keeps the settings.
 */
export class StorageFirmwareUpdateError extends Error {
 constructor(readonly schema:number,readonly raw:string){super(`Firmware update needed: the controller reports storage schema ${schema}; this Configurator needs storage schema ${STORAGE_SCHEMA}. ${STORAGE_FIRMWARE_UPDATE_TEXT}`);this.name='StorageFirmwareUpdateError';}
}
/** Storage schema this Configurator reads. */
export const STORAGE_SCHEMA=14;
export function parseStorage(raw:string):StorageSnapshot {
 const bad=(reason:string):never=>{throw new StorageReplyError(reason,raw);};
 let f:Map<string,string>,rows:string[];
 try{({fields:f,rows}=snapshot(raw,'storage','unused'));}catch(e){return bad(e instanceof Error?e.message:String(e));}
 if(rows.length)bad('unexpected storage rows');
 const get=(k:string)=>{const v=f.get(k);if(v===undefined)bad(`missing ${k}`);return v as string;};
 const schema=get('schema');
 // Schema 13 firmware: updating keeps the saved settings (N3 migration), so it is not a fresh install.
 if(schema==='13')throw new StorageFirmwareUpdateError(13,raw);
 // An older, well-formed schema (1..12) really does need a fresh install of current firmware.
 if(/^(?:0|[1-9]\d{0,3})$/.test(schema)&&Number(schema)<13)throw new StorageFreshInstallError(Number(schema),raw);
 if(schema!==String(STORAGE_SCHEMA))bad(`storage schema "${schema}" is not schema ${STORAGE_SCHEMA}`);
 const backend=get('backend'),state=get('state');
 if(!['flash','host_sim','unsupported'].includes(backend))bad(`unknown backend "${backend}"`);
 if(!['saved','dirty','defaults','error','unsupported'].includes(state))bad(`unknown state "${state}"`);
 if(get('scope')!==scopeFor(schema)&&!(schema===String(STORAGE_SCHEMA)&&isAcceptedV14Scope(get('scope'))))bad(`scope does not match storage schema ${STORAGE_SCHEMA}`);
 let dirty=false;try{dirty=bit(get('dirty'));}catch(e){if(e instanceof StorageReplyError)throw e;bad('invalid dirty flag');}
 if(state==='saved'&&dirty||state==='dirty'&&!dirty||backend==='unsupported'&&state!=='unsupported')bad('contradictory storage state');
 const lastError=get('last_error');if(!/^[a-z_]+$/.test(lastError)||state==='saved'&&lastError!=='none')bad('invalid storage status');
 const storedSchema=get('stored_schema');if(!(STORED_SCHEMA_VALUES as readonly string[]).includes(storedSchema))bad(`unknown stored_schema "${storedSchema}"`);
 // A saved state always has a loaded or saved record; newer_settings is only ever reported for a schema 14 record.
 if(state==='saved'&&storedSchema==='none'||lastError==='newer_settings'&&(storedSchema!=='14'||state!=='error'))bad('contradictory storage state');
 const num=(k:string,max:number)=>{try{return uint(get(k),0,max);}catch(e){if(e instanceof StorageReplyError)throw e;return bad(`invalid ${k}`);}};
 const flag=(k:string)=>{try{return bit(get(k));}catch(e){if(e instanceof StorageReplyError)throw e;return bad(`invalid ${k}`);}};
 return {backend:backend as StorageSnapshot['backend'],schema:14,storedSchema:storedSchema as StoredSchema,state:state as StorageSnapshot['state'],dirty,generation:num('generation',4294967295),lastError,scope:get('scope'),armed:flag('armed'),benchActive:flag('bench_active'),calibrationActive:flag('calibration_active'),flightEnabled:flag('flight_enabled')};
}
export function isVerifiedFlashSave(raw:string):boolean{return raw.trim()==='saved: flash verified';}
// Both Save and restore must respect the same record holds, even with a clean RAM flag.
export const STORAGE_HOLD_ERRORS = [
  "fresh_install_required", "invalid_record", "newer_settings", "storage_identity_mismatch",
  "dshot_restore_failed", "invalid_uart", "control_mode_failed", "control_source_failed", "calibration_active",
  "frame_mismatch", "ambiguous_settings", "invalid_settings", "load_required", "storage_io", "verify_failed",
] as const;
export function storageHeld(reason: string | undefined | null, state?: string): boolean {
  // A cleared activity flag cannot resolve a storage error. Only a fresh report can.
  return state === "error" || (!!reason && (STORAGE_HOLD_ERRORS as readonly string[]).includes(reason));
}
export const STORAGE_HOLD_NOTE = "Storage needs review. Save and restore are blocked. Historical settings and calibration are unverified. No automatic migration or erase. Recovery requires a separate decision. Downgrade is unsupported.";
export function canSaveStorage(s:StorageSnapshot|null,connected:boolean,pending:boolean):boolean{return connected&&!pending&&!!s&&s.backend==='flash'&&!storageHeld(s.lastError,s.state)&&!s.armed&&!s.benchActive&&!s.calibrationActive;}
export interface ConfigurationExport {raw:string;board:string;firmware:string;kind:'diff'|'dump';modeCount:2|4|8}
export function parseConfigurationExport(raw:string,kind:'diff'|'dump'):ConfigurationExport {
 if(raw.length>CONFIG_EXPORT_MAX_BYTES)throw Error(`Configuration export is ${raw.length} bytes; the limit is ${CONFIG_EXPORT_MAX_BYTES} bytes`);
 const lines=raw.trim().split(/\r?\n/);if(lines[0]!=='# bobflight_config: 1'||lines.at(-1)!=='# config_end: 1')throw Error('Incomplete configuration export');
 const headers=new Map<string,string>();let commands=false;
 /* P2: the profile each selector points at while reading down the file (1 before any selector line), and the settings already seen in it. */
 const active:Record<ProfileSelector,string>={pid_profile:'1',rate_profile:'1'};const seen=new Set<string>();
 for(const line of lines.slice(1,-1)){
  if(line.startsWith('# ')){if(commands)throw Error('Misplaced export header');const m=/^# ([a-z_]+): (.+)$/.exec(line);if(!m||headers.has(m[1]))throw Error('Malformed export header');headers.set(m[1],m[2]);}
  else {commands=true;if(line.startsWith('power_config ')||line.startsWith('dshot ')){
    if(!importable(headers.get('schema')))throw Error('Unexpected power/motor setting');
    if(line.startsWith('dshot ')){if(!/^dshot (300|600)$/.test(line))throw Error('Invalid DShot rate');}
    else {const v=line.split(' ').slice(1).map(Number);if(v.length!==7||line.split(' ').slice(1).some(x=>!/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(x))||v.some(x=>!Number.isFinite(x))||v[0]<1||v[0]>30||v[1]<0||v[1]>1000||(v[1]>0&&v[1]<1)||v[2]<0||v[2]>3300||!Number.isInteger(v[3])||v[3]<0||v[3]>6||v[5]<2.5||v[4]>4.3||v[5]>=v[4]||!Number.isInteger(v[6])||v[6]<0||v[6]>50000)throw Error('Invalid power setting');}
    continue;
}
   {const setKey=/^set (\S+)/.exec(line)?.[1]??'';
    if(setKey==='pid_profile'||setKey==='rate_profile'){
     /* P2: selector lines only from P2 schema 14 firmware (scope ...,pid_extras,profiles), exactly 1, 2 or 3. */
     if(headers.get('schema')!=='14'||!scopeHasProfiles(headers.get('scope'))||!isAcceptedV14Scope(headers.get('scope'))||!/^set (?:pid|rate)_profile [123]$/.test(line))throw Error('Invalid or unsupported exported profile selector');
     active[setKey]=line.slice(-1);continue;}
    const selector=profileSelectorFor(setKey);
    if(selector){const id=`${selector} ${active[selector]} ${setKey}`;if(seen.has(id))throw Error(`Duplicate exported setting: ${setKey} appears twice in ${selector} ${active[selector]}`);seen.add(id);}}
   if(line.startsWith('set failsafe_')){const parts=line.split(' ');
    if(headers.get('schema')!=='14'||!scopeHasFailsafe(headers.get('scope'))||!isAcceptedV14Scope(headers.get('scope'))||parts.length!==3||!(FAILSAFE_SETTING_KEYS as readonly string[]).includes(parts[1])||!failsafeExportValueValid(parts[1],parts[2]))throw Error('Invalid or unsupported exported failsafe setting');
    continue;}
   if(line.startsWith('set dshot_beacon_')){const parts=line.split(' ');
    /* N8: beacon lines only from N8 schema 14 firmware (scope ...,failsafe,beacon). */
    if(headers.get('schema')!=='14'||!scopeHasBeacon(headers.get('scope'))||!isAcceptedV14Scope(headers.get('scope'))||parts.length!==3||!beaconExportValueValid(parts[1],parts[2]))throw Error('Invalid or unsupported exported beacon setting');
    continue;}
   if(/^set (?:angle_|horizon_transition_pct(?:\s|$))/.test(line)){const parts=line.split(' ');
    /* N7: Angle/Horizon lines only from N7 schema 14 firmware (scope ...,modes_aux,level_tuning). */
    if(headers.get('schema')!=='14'||!scopeHasLevelTuning(headers.get('scope'))||!isAcceptedV14Scope(headers.get('scope'))||parts.length!==3||!levelTuningExportValueValid(parts[1],parts[2]))throw Error('Invalid or unsupported exported Angle/Horizon setting');
    continue;}
   if(line.startsWith('set crsf_telemetry')){const parts=line.split(' ');
    /* N9: crsf_telemetry only from N9 schema 14 firmware (scope ...,level_tuning,crsf_telemetry), strict 0|1. */
    if(headers.get('schema')!=='14'||!scopeHasCrsfTelemetry(headers.get('scope'))||!isAcceptedV14Scope(headers.get('scope'))||parts.length!==3||parts[1]!=='crsf_telemetry'||!crsfTelemetryExportValueValid(parts[2]))throw Error('Invalid or unsupported exported CRSF telemetry setting');
    continue;}
   if(/^set (?:pid_(?:roll|pitch|yaw)_f|tpa_(?:rate|breakpoint)|iterm_relax(?:_cutoff_hz)?)(?:\s|$)/.test(line)){const parts=line.split(' ');
    /* N12: PID extras lines only from N12 schema 14 firmware (scope ...,crsf_telemetry,pid_extras). */
    if(headers.get('schema')!=='14'||!scopeHasPidExtras(headers.get('scope'))||!isAcceptedV14Scope(headers.get('scope'))||parts.length!==3||!pidExtrasExportValueValid(parts[1],parts[2]))throw Error('Invalid or unsupported exported PID extras setting');
    continue;}
   if(/^set (?:antigravity_|d_min_)/.test(line)){const parts=line.split(' ');
    /* P3: Anti-Gravity / D-Min lines only from P3 schema 14 firmware (scope ...,profiles,antigravity_dmin). */
    if(headers.get('schema')!=='14'||!scopeHasAntigravityDmin(headers.get('scope'))||!isAcceptedV14Scope(headers.get('scope'))||parts.length!==3||!antigravityDminExportValueValid(parts[1],parts[2]))throw Error('Invalid or unsupported exported Anti-Gravity/D-Min setting');
    continue;}
   if(line.startsWith('set motor_output_limit')){const parts=line.split(' ');
    /* P5: motor_output_limit only from P5 schema 14 firmware (scope ...,throttle_shaping,motor_output_limit). */
    if(headers.get('schema')!=='14'||!scopeHasMotorOutputLimit(headers.get('scope'))||!isAcceptedV14Scope(headers.get('scope'))||parts.length!==3||parts[1]!=='motor_output_limit'||!motorOutputLimitExportValueValid(parts[2]))throw Error('Invalid or unsupported exported motor output limit setting');
    continue;}
   if(/^set throttle_/.test(line)){const parts=line.split(' ');
    /* P4: throttle shaping lines only from P4 schema 14 firmware (scope ...,antigravity_dmin,throttle_shaping). */
    if(headers.get('schema')!=='14'||!scopeHasThrottleShaping(headers.get('scope'))||!isAcceptedV14Scope(headers.get('scope'))||parts.length!==3||!throttleShapingExportValueValid(parts[1],parts[2]))throw Error('Invalid or unsupported exported throttle shaping setting');
    continue;}
   if(/^beacon(\s|$)/.test(line))throw Error('Unsupported export command');
   if(line.startsWith('set motor_direction ')){if(!importable(headers.get('schema'))||!/^set motor_direction (props-out|props-in)$/.test(line))throw Error('Invalid exported motor direction');continue;}
   if(!/^(set [a-z][a-z0-9_]* -?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|receiver_uart [123467]|receiver_map (AETR|TAER)|mode_range (ARM|ANGLE|ACRO|HORIZON|BEEPER|PREARM|AIRMODE|FAILSAFE) [01] (?:[1-9]|1[0-2]) \d+ \d+|control_mode (angle|acro|horizon)|control_source (manual|aux))$/.test(line))throw Error('Unsupported export command');
    if(line.startsWith('mode_range ')&&!isModeRangeCommand(line))throw Error('Invalid export range');
    /* N6: BEEPER/PREARM/AIRMODE/FAILSAFE rows only from firmware whose scope has modes_aux. */
    if(/^mode_range (BEEPER|PREARM|AIRMODE|FAILSAFE) /.test(line)&&!scopeHasModesAux(headers.get('scope')))throw Error('Unsupported export mode range without modes_aux');
    if(line.startsWith('set loop_rate_hz ')){if(!importable(headers.get('schema'))||!/^set loop_rate_hz (1000|4000|8000)$/.test(line))throw Error('Invalid exported loop rate');continue;}
    if(/^set gyro_notch[12]_(?:cutoff_)?hz /.test(line)){const [,key,value]=line.split(' ');const n=Number(value);if(!importable(headers.get('schema'))||!Number.isFinite(n)||(key.endsWith('_cutoff_hz')?(n<0||n>=1000):(n!==0&&(n<20||n>1000))))throw Error('Invalid exported gyro notch');continue;}
    if(/^set (?:rpm_filter_(?:harmonics|min_hz|q_x100)|motor_poles) /.test(line)){const [,key,value]=line.split(' ');if(!importable(headers.get('schema'))||!/^\d+$/.test(value)||!rpmExportValueValid(key,Number(value)))throw Error('Invalid exported RPM filter setting');continue;}
    if(/^set align_board_(roll|pitch|yaw) /.test(line)){if(!importable(headers.get('schema'))||!isBoardAlignmentCommand(line))throw Error('Invalid exported board alignment');continue;}
    if(line.startsWith('set ')){
     const [,key,value]=line.split(' ');const n=Number(value);
     if((ACTUAL_RATE_KEYS as readonly string[]).includes(key)&&!importable(headers.get('schema')))throw Error(`Unsupported export schema. Use a BobFlight backup with schema ${IMPORT_EXPORT_SCHEMAS.join(' or ')}.`);
     if(!isSettingsKey(key)||!validateSettingValue(key,n))throw Error('Invalid exported setting');
    }
  }
 }
 const board=headers.get('board')??'',firmware=headers.get('firmware')??'',count=headers.get('mode_count');
 const excludes='gyro_calibration';
 if(!importable(headers.get('schema'))||headers.get('kind')!==kind||(headers.get('scope')!==scopeFor(headers.get('schema'))&&!(headers.get('schema')==='14'&&isAcceptedV14Scope(headers.get('scope'))))||headers.get('excludes')!==excludes||!(count==='2'||count==='4'||(count==='8'&&headers.get('schema')==='14'&&scopeHasModesAux(headers.get('scope'))))||!/^[-a-zA-Z0-9_]+$/.test(board)||!/^[-a-zA-Z0-9._+]+$/.test(firmware))throw Error('Unsupported export identity/schema');
 if(headers.get('schema')!=='1'){
  if(!['yes','no'].includes(headers.get('accel_calibrated')??'')||headers.get('calibration_restore')!=='metadata-only-recalibrate-if-flash-lost'||!['ram-only','error','not-calibrated','unsaved','flash-verified','host-sim'].includes(headers.get('accel_storage')??''))throw Error('Invalid calibration metadata');
  for(const key of ['accel_bias','accel_scale']){const parts=(headers.get(key)??'').split(' ');if(parts.length!==3||parts.some(v=>!v||!Number.isFinite(Number(v))))throw Error('Invalid calibration vector');const v=parts.map(Number);if(key==='accel_bias'?Math.hypot(...v)>0.300001:v.some(x=>x<0.9||x>1.1))throw Error('Invalid calibration bounds');}
 }
 return {raw,board,firmware,kind,modeCount:Number(count) as 2|4|8};
}

/** Separate optional capability: do not bulk-query old firmware for these keys. */
export function isBoardAlignmentCommand(cmd:string):boolean{
 if(/^get align_board_(roll|pitch|yaw)$/.test(cmd))return true;
 const m=/^set align_board_(roll|pitch|yaw) (-?(?:0|[1-9]\d{0,2}))$/.exec(cmd);
 return !!m && Math.abs(Number(m[2]))<=180;
}
/** N4 failsafe CLI lines the Configurator may send: `get failsafe_*` and `set failsafe_* <valid value>`. */
export function isFailsafeCliCommand(cmd:string):boolean{
 const g=/^get (failsafe_[a-z_]+)$/.exec(cmd);if(g)return (FAILSAFE_SETTING_KEYS as readonly string[]).includes(g[1]);
 const s=/^set (failsafe_[a-z_]+) (\S+)$/.exec(cmd);return !!s&&(FAILSAFE_SETTING_KEYS as readonly string[]).includes(s[1])&&failsafeExportValueValid(s[1],s[2]);
}
/** N8 beacon CLI lines the Configurator may send: `get dshot_beacon_*`, `set dshot_beacon_* <valid>`, `beacon test [1..5]`. */
export function isBeaconCliCommand(cmd:string):boolean{
 if(cmd==='beacon test'||/^beacon test [1-5]$/.test(cmd))return true;
 const g=/^get (dshot_beacon_[a-z_]+)$/.exec(cmd);if(g)return (BEACON_SETTING_KEYS as readonly string[]).includes(g[1]);
 const m=/^set (dshot_beacon_[a-z_]+) (\S+)$/.exec(cmd);return !!m&&beaconExportValueValid(m[1],m[2]);
}

export { scopeHasThrottleShaping, isThrottleShapingCliCommand, throttleShapingExportValueValid, isThrottleShapingKey, evaluateThrottleCurve, shapeThrottle, throttleActiveCeiling, THROTTLE_SHAPING_KEYS, THROTTLE_SHAPING_DEFAULTS, THROTTLE_SHAPING_BOUNDS, THROTTLE_LIMIT_TYPES, type ThrottleShapingKey, type ThrottleLimitType, type ThrottleCurveSettings } from "./throttle-shaping";
export { scopeHasMotorOutputLimit, isMotorOutputLimitCliCommand, motorOutputLimitExportValueValid, validateMotorOutputLimitValue, MOTOR_OUTPUT_LIMIT_KEY, MOTOR_OUTPUT_LIMIT_DEFAULT, MOTOR_OUTPUT_LIMIT_BOUNDS } from "./motor-output-limit";
