/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/* W4-001 render: Sensors page shows the detected gyro type from gyro_type. */
import assert from 'node:assert/strict';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {installFakeDom} from './fixtures/fakeDom';
import {SensorsPage} from '../src/pages/SensorsPage';
import {setSnapshot,setConditions} from './fixtures/calibrationUiStub';
import type {SensorSnapshot} from '../src/sensors/telemetry';
const {container}=installFakeDom();const root=createRoot(container as never);
const base:SensorSnapshot={sensors_version:1,sample_seq:1,sample_ms:1,sensor_age_ms:0,gyro_ok:true,gyro_calibrated:true,accel_calibrated:false,gyro_dps:[0,0,0],accel_g:[0,0,.87],accel_raw_g:[0,0,.87],attitude_deg:[0,0,0],attitude_ready:true,arm:'disarmed',motor_active:false,cal_state:'idle',cal_manual:false,cal_samples:0,cal_required:0,cal_faces:0,cal_face:-1,cal_reason:'idle',calibration_storage:'not-calibrated',sensor_config_ok:true};
function shown(){const el=container.findAll((e:any)=>e.getAttribute&&e.getAttribute('data-gyro-type')==='sensors')[0];assert.ok(el,'Sensors gyro type line');return el.textContent;}
let n=0;
for(const [raw,want] of [
  ['gyro_type: MPU6000\r\nsensors_end: 1\r\n','MPU6000'],
  ['gyro_type: BMI270\r\nsensors_end: 1\r\n','BMI270'],
  ['gyro_type: ICM42688\r\nsensors_end: 1\r\n','ICM42688'],
  ['gyro_type: unknown\r\nsensors_end: 1\r\n','unknown'],
  ['sensors_end: 1\r\n','unknown'],
] as const){
  setConditions();setSnapshot({...base,rawText:raw});flushSync(()=>root.render(<SensorsPage/>));
  assert.equal(shown(),'Detected gyro: '+want,raw);n++;
}
setConditions({fresh:false});setSnapshot({...base,rawText:'gyro_type: BMI270\r\n'});flushSync(()=>root.render(<SensorsPage/>));
assert.equal(shown(),'Last reported gyro (stale): BMI270');n++;
setConditions({connected:false});setSnapshot({...base,rawText:'gyro_type: BMI270\r\n'});flushSync(()=>root.render(<SensorsPage/>));
assert.equal(shown(),'Detected gyro: unknown','disconnected');n++;
console.log('PASS Sensors detected gyro render: '+n+' checks');
