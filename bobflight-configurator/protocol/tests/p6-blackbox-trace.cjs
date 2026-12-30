/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/* P6 Blackbox trace parser: schema-4 .BBL (71/79 fields, I+P), CSV, truncation,
 * honest rejection, min-max downsampling and summary stats. Optional firmware
 * fixture parity runs when BOBFLIGHT_BB_FIXTURE_DIR is set. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const p = require('../dist');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const FIELDS_71 = [
  'loopIteration', 'time',
  'gyroADC[0]', 'gyroADC[1]', 'gyroADC[2]',
  'gyroUnfilt[0]', 'gyroUnfilt[1]', 'gyroUnfilt[2]',
  'setpoint[0]', 'setpoint[1]', 'setpoint[2]', 'setpoint[3]',
  'axisP[0]', 'axisP[1]', 'axisP[2]',
  'axisI[0]', 'axisI[1]', 'axisI[2]',
  'axisD[0]', 'axisD[1]', 'axisD[2]',
  'bfOutput[0]', 'bfOutput[1]', 'bfOutput[2]',
  'motor[0]', 'motor[1]', 'motor[2]', 'motor[3]',
  'rcCommand[0]', 'rcCommand[1]', 'rcCommand[2]', 'rcCommand[3]',
  'bfError[0]', 'bfError[1]', 'bfError[2]',
  'bfArmed', 'bfMode', 'bfFailsafe',
  'bfDtUs', 'bfDropped', 'bfSchema',
  'bfPidValid', 'bfGyroValid', 'bfRxFresh', 'bfOutputHealthy',
  'accSmooth[0]', 'accSmooth[1]', 'accSmooth[2]',
  'imuQuaternion[0]', 'imuQuaternion[1]', 'imuQuaternion[2]',
  'bfAccelValid', 'bfAttitudeValid',
  'rssi', 'bfRssiDbm[0]', 'bfRssiDbm[1]', 'bfLinkQuality', 'bfLinkSnr', 'bfRxAntenna', 'bfRfMode', 'bfLinkAgeMs', 'bfLinkValid',
  'eRPM[0]', 'eRPM[1]', 'eRPM[2]', 'eRPM[3]',
  'bfTelemOk', 'bfFilterFlags', 'bfEvents', 'bfLoopCode', 'bfOverruns',
];
const BARO = ['baroAlt', 'bfBaroTempCentiC', 'bfPressurePa', 'bfBaroReferencePa', 'bfBaroAgeMs', 'bfBaroValid', 'bfBaroAltValid', 'bfBaroSample'];

function unsignedField(i, baro) {
  return i < 2 || (i >= 35 && i < 45) || (i >= 51 && i !== 54 && i !== 55 && i !== 57 && (!baro || (i !== 62 && i !== 63)));
}

function zigzag(n) {
  return n < 0 ? ((-n) * 2 - 1) : n * 2;
}
function uv(v) {
  const out = [];
  v = v >>> 0;
  while (v >= 128) { out.push((v & 127) | 128); v >>>= 7; }
  out.push(v);
  return out;
}

function namesFor(baro) {
  if (!baro) return FIELDS_71.slice();
  return FIELDS_71.slice(0, 62).concat(BARO, FIELDS_71.slice(62));
}

function headerText(baro, delta) {
  const names = namesFor(baro);
  const signed = names.map((_, i) => (unsignedField(i, baro) ? 0 : 1));
  const iPred = names.map(() => 0);
  const iEnc = names.map((_, i) => (unsignedField(i, baro) ? 1 : 0));
  const pPred = names.map(() => (delta ? 1 : 0));
  const pEnc = names.map((_, i) => (delta ? 0 : unsignedField(i, baro) ? 1 : 0));
  return [
    'H Product:Blackbox flight data recorder by Nicholas Sherlock',
    'H Firmware type:BobFlight',
    'H BobFlight log_schema:4',
    'H BobFlight board:kakute_f7_hdv',
    'H motor_poles:14',
    'H Field I name:' + names.join(','),
    'H Field I signed:' + signed.join(','),
    'H Field I predictor:' + iPred.join(','),
    'H Field I encoding:' + iEnc.join(','),
    'H Field P predictor:' + pPred.join(','),
    'H Field P encoding:' + pEnc.join(','),
    '',
  ].join('\n');
}

function encodeFrame(kind, values, prev, baro, delta) {
  const names = namesFor(baro);
  const bytes = [kind === 'I' ? 0x49 : 0x50];
  for (let i = 0; i < names.length; i++) {
    const unsigned = unsignedField(i, baro);
    let bits;
    if (kind === 'I' || !delta) {
      bits = unsigned ? (values[i] >>> 0) : zigzag(values[i] | 0);
    } else {
      bits = zigzag((values[i] - prev[i]) | 0);
    }
    bytes.push(...uv(bits));
  }
  return bytes;
}

function sampleValues(j, baro, extra = {}) {
  const names = namesFor(baro);
  const v = names.map(() => 0);
  const set = (name, val) => { v[names.indexOf(name)] = val; };
  set('loopIteration', extra.iteration ?? j * 2);
  set('time', extra.time ?? 10000 + j * 2000);
  set('gyroADC[0]', extra.gyro0 ?? 250);
  set('gyroADC[1]', extra.gyro1 ?? -125);
  set('gyroADC[2]', extra.gyro2 ?? 40);
  set('gyroUnfilt[0]', extra.unfilt0 ?? 260);
  set('gyroUnfilt[1]', -130);
  set('gyroUnfilt[2]', 41);
  set('setpoint[0]', extra.set0 ?? 35);
  set('setpoint[1]', -10);
  set('setpoint[2]', 5);
  set('setpoint[3]', extra.thr ?? 250);
  set('axisP[0]', extra.p0 ?? 100);
  set('axisI[0]', -10);
  set('axisD[0]', 5);
  set('bfOutput[0]', 95);
  set('motor[0]', extra.m0 ?? 447);
  set('motor[1]', extra.m1 ?? 847);
  set('motor[2]', extra.m2 ?? 1247);
  set('motor[3]', extra.m3 ?? 1647);
  set('bfArmed', extra.armed ?? 1);
  set('bfMode', extra.mode ?? 1);
  set('bfFailsafe', extra.failsafe ?? 0);
  set('bfDtUs', 1000);
  set('bfDropped', extra.dropped ?? j);
  set('bfSchema', extra.schema ?? 4);
  set('bfPidValid', 1);
  set('bfGyroValid', 1);
  set('bfRxFresh', 1);
  set('bfOutputHealthy', 1);
  set('bfEvents', extra.events ?? 0);
  if (baro) {
    set('baroAlt', -123);
    set('bfBaroTempCentiC', 2508);
    set('bfPressurePa', 100653);
    set('bfBaroReferencePa', 101000);
    set('bfBaroValid', 1);
  }
  return v;
}

function encodeLog({ baro = false, delta = false, frames = 8, extras = [], truncate = 0, end = true } = {}) {
  const parts = [Buffer.from(headerText(baro, delta), 'ascii')];
  let prev = null;
  for (let j = 0; j < frames; j++) {
    const values = sampleValues(j, baro, extras[j] ?? {});
    const kind = !delta || j === 0 || j % 32 === 0 ? 'I' : 'P';
    parts.push(Buffer.from(encodeFrame(kind, values, prev, baro, delta)));
    prev = values;
  }
  if (end) parts.push(Buffer.from([0x45, 0xff, 0x45, 0x6e, 0x64, 0x20, 0x6f, 0x66, 0x20, 0x6c, 0x6f, 0x67, 0x00]));
  let buf = Buffer.concat(parts);
  if (truncate > 0) buf = buf.subarray(0, buf.length - truncate);
  return new Uint8Array(buf);
}

test('BBL schema declarations are separate from frame layout and truncation', () => {
  const line = 'H BobFlight log_schema:4\n';
  const read = (declaration, opts = {}, edit = s => s) => {
    const bytes = Buffer.from(encodeLog({ delta: true, ...opts })).toString('latin1');
    return p.parseBlackboxTrace(Buffer.from(edit(bytes.replace(line, declaration)), 'latin1'), 'test.bbl');
  };
  for (const baro of [false, true]) {
    const base = read('H Data version:2\n' + line, { baro });
    assert.equal(base.header.logSchema, 4);
    assert.equal(base.schemaWarning, undefined);
    const other = read('H BobFlight log_schema:9\n', { baro });
    assert.equal(other.header.logSchema, 9);
    assert.deepEqual(other.samples, base.samples);
    assert.equal(other.warning, null);
    assert.match(other.schemaWarning, /header declares schema 9.*frames report schema 4/i);
  }
  assert.match(read('').schemaWarning, /missing/i);
  for (const bad of ['', ' ', '4.5', '0x4', '4e0', 'bogus']) {
    const invalid = read('H BobFlight log_schema:' + bad + '\n');
    assert.equal(invalid.header.logSchema, null);
    assert.match(invalid.schemaWarning, /invalid/i);
  }
  assert.match(read('H BobFlight log_schema:9\n' + line).schemaWarning, /multiple/i);
  assert.match(read(line, {}, s => s.replace('bfSchema', 'external')).schemaWarning, /missing/i);
  assert.match(read(line, {}, s => s.replace('bfDropped', 'bfSchema')).schemaWarning, /multiple/i);
  assert.match(read(line, { extras: [{}, { schema: 9 }] }).schemaWarning, /vary/i);
  const uniform = read('H BobFlight log_schema:9\n', { frames: 1, extras: [{ schema: 9 }] });
  assert.match(uniform.schemaWarning, /frames report schema 9/i);
  const cut = read('H BobFlight log_schema:9\n', { truncate: 3 });
  assert.ok(cut.schemaWarning);
  assert.match(cut.warning, /truncated/);
  assert.throws(() => read(line, {}, s => s.replace(/H Field I encoding:\d/, 'H Field I encoding:99')),
    e => e.code === 'unsupported');
});

test('only a closed schema-4 session without frames gets the no-samples diagnostic', () => {
  for (const baro of [false, true]) {
    const bytes = Buffer.from(encodeLog({ frames: 0, baro, delta: true })).toString('latin1')
      .replace('H Firmware type:', 'H Data version:2\nH Firmware type:');
    const read = text => p.parseBlackboxTrace(Buffer.from(text, 'latin1'), 'session.bbl');
    assert.throws(() => read(bytes), e => e.code === 'no-samples');
    for (const bad of [
      bytes.replace('H Data version:2\n', ''), bytes.replace('log_schema:4', 'log_schema:9'),
      'H BobFlight log_schema:4\n' + bytes, bytes.replace('bfSchema', 'badField'),
      bytes.replace('Field I signed:0', 'Field I signed:'), bytes.replace('Field P encoding:0', 'Field P encoding:9'),
      bytes.replace('E\xff', 'IE\xff'), bytes.replace('E\xff', 'PE\xff'),
      bytes.slice(0, -13), bytes.slice(0, -1), bytes + '\x00',
    ]) assert.throws(() => read(bad), e => e.code === 'malformed');
  }
});

test('71-field I-frame log: units, motors, events, header motor_poles', () => {
  const extras = [{ events: 1, armed: 1 }, { events: 2, armed: 0 }, { events: 4, failsafe: 1 }, { events: 8 }];
  const trace = p.parseBlackboxTrace(encodeLog({ frames: 4, extras }), 'BFL00001.BBL');
  assert.equal(trace.source, 'bbl');
  assert.equal(trace.header.fieldCount, 71);
  assert.equal(trace.header.motorPoles, 14);
  assert.equal(trace.iFrames, 4);
  assert.equal(trace.pFrames, 0);
  assert.equal(trace.samples.length, 4);
  const s0 = trace.samples[0];
  assert.equal(s0.timeUs, 10000);
  assert.equal(s0.timeMs, 10);
  assert.equal(s0.timeS, 0.01);
  assert.equal(s0.gyroAdc[0], 25);
  assert.equal(s0.gyroAdc[1], -12.5);
  assert.equal(s0.gyroUnfilt[0], 26);
  assert.equal(s0.setpoint[0], 35);
  assert.equal(s0.throttlePct, 25);
  assert.equal(s0.axisP[0], 0.1);
  assert.equal(s0.axisI[0], -0.01);
  assert.equal(s0.bfOutput[0], 0.095);
  assert.equal(s0.motorDshot[0], 447);
  assert.ok(Math.abs(s0.motorPct[0] - p.motorDshotToPercent(447)) < 1e-9);
  assert.equal(p.motorDshotToPercent(0), 0);
  assert.equal(p.motorDshotToPercent(48), 0);
  assert.equal(p.motorDshotToPercent(2047), 100);
  assert.deepEqual(p.decodeBfEvents(1 | 2 | 4 | 8 | 16 | 32 | 64), ['arm', 'disarm', 'failsafe', 'rx-lost', 'mode', 'loop-rate', 'telem-fail']);
  assert.equal(trace.samples[0].bfEvents, 1);
  assert.equal(trace.samples[1].bfArmed, 0);
});

test('71-field I+P delta log reconstructs previous-value predictors', () => {
  const extras = [];
  for (let j = 0; j < 40; j++) extras.push({ gyro0: 250 + j, dropped: j, events: j === 5 ? 1 : 0, time: 10000 + j * 2000 });
  const trace = p.parseBlackboxTrace(encodeLog({ delta: true, frames: 40, extras }), 'delta.bbl');
  assert.equal(trace.samples.length, 40);
  assert.ok(trace.iFrames >= 2);
  assert.ok(trace.pFrames >= 30);
  assert.equal(trace.samples[0].kind, 'I');
  assert.equal(trace.samples[1].kind, 'P');
  assert.equal(trace.samples[5].gyroAdc[0], 25.5);
  assert.equal(trace.samples[39].bfDropped, 39);
  assert.equal(trace.samples[5].bfEvents, 1);
});

test('79-field barometer I and I+P logs decode', () => {
  const iOnly = p.parseBlackboxTrace(encodeLog({ baro: true, frames: 3 }), 'baro.bbl');
  assert.equal(iOnly.header.fieldCount, 79);
  assert.equal(iOnly.samples[0].raw.baroAlt, -123);
  assert.equal(iOnly.samples[0].raw.bfPressurePa, 100653);
  const extras = [];
  for (let j = 0; j < 35; j++) extras.push({ gyro0: 100 + j, time: j * 2000 });
  const delta = p.parseBlackboxTrace(encodeLog({ baro: true, delta: true, frames: 35, extras }), 'baro-delta.BBL');
  assert.equal(delta.header.fieldCount, 79);
  assert.ok(delta.pFrames > 0);
  assert.equal(delta.samples[10].gyroAdc[0], 11);
  assert.equal(delta.samples[10].raw.bfBaroTempCentiC, 2508);
});

test('CSV flight traces: time/time_us/time_ms and named gyro columns', () => {
  const csv = [
    'time_us,gyroADC[0],gyroADC[1],gyroADC[2],setpoint[0],setpoint[1],setpoint[2],setpoint[3],axisP[0],axisI[0],axisD[0],motor[0],motor[1],motor[2],motor[3],bfArmed,bfEvents',
    '0,250,-125,40,35,-10,5,250,100,-10,5,447,847,1247,1647,1,1',
    '2000,260,-125,40,35,-10,5,500,110,-10,5,447,847,1247,1647,1,0',
  ].join('\n');
  const trace = p.parseBlackboxTrace(csv, 'flight.csv');
  assert.equal(trace.source, 'csv');
  assert.equal(trace.samples.length, 2);
  assert.equal(trace.samples[0].gyroAdc[0], 25);
  assert.equal(trace.samples[1].timeMs, 2);
  assert.equal(trace.samples[1].throttlePct, 50);
  const named = 'time_ms,gyro_roll,gyro_pitch,gyro_yaw,motor[0],motor[1],motor[2],motor[3]\n0,25,-12.5,4,0,48,2047,447\n10,26,-12.5,4,0,48,2047,447\n';
  const t2 = p.parseBlackboxTrace(named, 'named.csv');
  assert.equal(t2.samples[0].gyroAdc[0], 25);
  assert.equal(t2.samples[0].motorDshot[0], 0);
  assert.equal(t2.samples[0].motorPct[2], 100);
  assert.equal(t2.samples[1].timeS, 0.01);
  assert.equal(t2.samples[0].raw["motor[0]"], 0);
  for (const key of ["bfArmed", "bfMode", "bfFailsafe", "bfDropped", "bfEvents", "setpoint[3]"]) {
    assert.equal(Object.hasOwn(t2.samples[0].raw, key), false);
  }
});

test('motor CSV preserves partial named and raw gyro axes with original scaling', () => {
  const trace = p.parseBlackboxTrace('time_ms,motor0,motor1,motor2,motor3,gyro_roll,gyroADC[2]\n0,0,0,0,0,11,-20\n10,0,0,0,0,0,', 'axes.csv');
  assert.equal(trace.samples[0].gyroAdc[0], 11);
  assert.equal(trace.samples[0].gyroAdc[2], -2);
  assert.equal(trace.samples[0].raw['gyroADC[1]'], undefined);
  assert.equal(trace.samples[1].raw['gyroADC[0]'], 0);
  assert.equal(trace.samples[1].raw['gyroADC[2]'], undefined);
});

test('CSV timestamps distinguish real zero from invalid or backward data rows', () => {
  for (const column of ['time', 'time_us', 'time_ms']) {
    const csv = t => `${column},gyro_roll,gyro_pitch,gyro_yaw,motor[0],motor[1],motor[2],motor[3]\n0,1,2,3,0,0,0,0\n\n${t},1,2,3,0,0,0,0\n`;
    const valid = p.parseBlackboxTrace(csv('"1.25e1"'), 'local.csv');
    assert.deepEqual(valid.samples.map(s => s.timeUs), [0, column === 'time_ms' ? 12500 : 12.5]);
    for (const value of ['', ' ', 'bad', 'NaN', 'Infinity', '0x10', '1e999', '-1']) {
      assert.throws(() => p.parseBlackboxTrace(csv(value), 'local.csv'),
        e => e.code === 'malformed' && e.message.includes(column) && e.message.includes('data row 2'), value);
    }
    if (column === 'time_ms') assert.throws(() => p.parseBlackboxTrace(csv('1e308'), 'local.csv'), /data row 2/);
  }
});

test('final CSV timestamp requires intact quotes and accepts equal times', () => {
  const csv = last => [
    'gyro_roll,gyro_pitch,gyro_yaw,motor[0],motor[1],motor[2],motor[3],time_us',
    '1,2,3,4,5,6,7,10000',
    '1,2,3,4,5,6,7,' + last,
  ].join('\n');
  for (const token of ['"12000', '12"00"0', '12000"', '"12"000', '"12""000"']) {
    assert.throws(() => p.parseBlackboxTrace(csv(token), 'local.csv'),
      e => e.code === 'malformed' && /time_us.*data row 2/.test(e.message), token);
  }
  for (const token of ['10000', '"10000.0"', ' "1.0e4" ']) {
    assert.deepEqual(p.parseBlackboxTrace(csv(token), 'local.csv').samples.map(s => s.timeUs), [10000, 10000]);
  }
});

test('EOF exactly after a complete I or P frame leaves completeness unknown', () => {
  for (const delta of [false, true]) {
    const read = end => p.parseBlackboxTrace(encodeLog({ delta, frames: 2, end }), 'tail.bbl');
    const full = read(true);
    const open = read(false);
    assert.equal(full.warning, null);
    assert.deepEqual(open.samples, full.samples);
    assert.equal(open.truncatedTrailingBytes, 0);
    assert.match(open.warning, /No end-of-log marker.*completeness is unknown/);
    assert.equal(p.summarizeBlackboxTrace(open).warning, open.warning);
  }
});

test('truncated trailing frame keeps complete frames and warns', () => {
  const full = encodeLog({ frames: 6, end: true });
  const cut = full.subarray(0, full.length - 8);
  const trace = p.parseBlackboxTrace(cut, 'cut.bbl');
  assert.ok(trace.samples.length >= 5);
  assert.ok(trace.truncatedTrailingBytes > 0);
  assert.match(trace.warning, /truncated trailing frame/);
  const summary = p.summarizeBlackboxTrace(trace);
  assert.equal(summary.truncatedTrailingBytes, trace.truncatedTrailingBytes);
  assert.equal(summary.warning, trace.warning);
});

test('rejects empty, oversized, malformed, non-trace and USB-bench snapshot CSV', () => {
  assert.throws(() => p.parseBlackboxTrace(new Uint8Array(), 'empty.bbl'), (e) => e instanceof p.BlackboxTraceError && e.code === 'empty');
  assert.throws(() => p.parseBlackboxTrace('', 'empty.csv'), (e) => e.code === 'empty');
  const huge = new Uint8Array(p.BLACKBOX_TRACE_MAX_BYTES + 1);
  assert.throws(() => p.parseBlackboxTrace(huge, 'huge.bbl'), (e) => e.code === 'oversized');
  assert.throws(() => p.parseBlackboxTrace(Uint8Array.from([0, 1, 2, 3, 4, 5]), 'noise.bin'), (e) => e.code === 'not-trace');
  assert.throws(() => p.parseBlackboxTrace('H Product:x\nH Field I name:onlyone\nI', 'bad.bbl'), (e) => e.code === 'malformed');
  const bench = '"command","requested_ms","received_ms","field","value"\n"sensors","0","1","gyro","0"\n';
  assert.throws(() => p.parseBlackboxTrace(bench, 'bobflight-bench-now.csv'), (e) => e.code === 'usb-bench-snapshot' && /USB-bench snapshot/.test(e.message));
  assert.throws(() => p.parseBlackboxTrace('{"format":"bobflight-usb-bench","schema":1}', 'bench.json'), (e) => e.code === 'usb-bench-snapshot');
  assert.throws(() => p.parseBlackboxTrace('foo,bar\n1,2\n', 'other.csv'), (e) => e.code === 'not-trace');
});

test('min-max downsampling preserves peaks and troughs, including a large synthetic log', () => {
  const n = 120000;
  const times = new Float64Array(n);
  const values = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    times[i] = i * 0.002;
    values[i] = Math.sin(i / 50);
  }
  values[12345] = 9.5;
  values[54321] = -8.25;
  const env = p.downsampleMinMax(times, values, times[0], times[n - 1], 400);
  assert.equal(env.mode, 'envelope');
  assert.ok(env.buckets.length <= 400);
  const peak = Math.max(...env.buckets.map((b) => b.max));
  const trough = Math.min(...env.buckets.map((b) => b.min));
  assert.equal(peak, 9.5);
  assert.equal(trough, -8.25);
  const zoom = p.downsampleMinMax(times, values, times[100], times[120], 400);
  assert.equal(zoom.mode, 'samples');
  assert.equal(zoom.buckets.length, 21);
  assert.equal(zoom.buckets[0].min, values[100]);
});

test('summary stats: duration, rate, frames, peak gyro, motors, drops, armed time, events', () => {
  const extras = [
    { armed: 1, events: 1, dropped: 0, gyro0: 250, m0: 447 },
    { armed: 1, events: 0, dropped: 1, gyro0: -400, m0: 2047 },
    { armed: 1, events: 4, dropped: 2, gyro0: 100, m0: 48 },
    { armed: 0, events: 2, dropped: 3, gyro0: 0, m0: 0 },
  ];
  const trace = p.parseBlackboxTrace(encodeLog({ frames: 4, extras }), 'stats.bbl');
  const s = p.summarizeBlackboxTrace(trace);
  assert.equal(s.frameCount, 4);
  assert.equal(s.iFrames, 4);
  assert.equal(s.pFrames, 0);
  assert.ok(Math.abs(s.durationS - 0.006) < 1e-12);
  assert.ok(Math.abs(s.sampleRateHz - 500) < 1e-6);
  assert.equal(s.peakGyroDegS, 40);
  assert.equal(s.droppedFrames, 3);
  assert.ok(s.armedTimeS > 0);
  assert.equal(s.eventCount, 3);
  assert.equal(s.motorMaxPct, 100);
  assert.equal(s.motorMinPct, 0);
});

function pythonDecode(file) {
  const script = path.join(__dirname, '..', '..', '..', 'bobflight-firmware', 'tests', 'host_blackbox_decode.py');
  const py = `
import importlib.util, json, sys
from pathlib import Path
spec = importlib.util.spec_from_file_location("decode", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
headers, names, frames = mod.decode(Path(sys.argv[2]).read_bytes())
print(json.dumps({"names": names, "frames": frames, "schema": headers.get("BobFlight log_schema"), "poles": headers.get("motor_poles")}))
`;
  const r = spawnSync('python3', ['-c', py, script, file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return JSON.parse(r.stdout);
}

function compareFirmware(file, label) {
  const py = pythonDecode(file);
  const ts = p.parseBlackboxTrace(new Uint8Array(fs.readFileSync(file)), path.basename(file));
  assert.equal(ts.header.fieldCount, py.names.length, label + ' field count');
  assert.equal(ts.samples.length, py.frames.length, label + ' frame count');
  for (let i = 0; i < py.frames.length; i++) {
    for (const name of py.names) {
      assert.equal(ts.samples[i].raw[name], py.frames[i][name], `${label} frame ${i} ${name}`);
    }
  }
  return { fields: py.names.length, frames: py.frames.length, i: ts.iFrames, p: ts.pFrames };
}

const SKIP = Symbol('skip');

test('optional real host-firmware .BBL parity against host_blackbox_decode.py', () => {
  const dir = process.env.BOBFLIGHT_BB_FIXTURE_DIR;
  if (dir === undefined) return SKIP;
  assert.ok(dir.trim(), 'empty fixture directory setting');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.bbl') || f.endsWith('.BBL'));
  assert.ok(files.length >= 2, 'expected firmware fixtures');
  for (const f of files) {
    const r = compareFirmware(path.join(dir, f), f);
    console.log(`PARITY ${f}: ${r.fields} fields, ${r.frames} frames (I ${r.i} / P ${r.p}) match host_blackbox_decode.py`);
  }
});

(async () => {
  let failed = 0;
  let skipped = 0;
  for (const [name, fn] of tests) {
    try {
      if (await fn() === SKIP) {
        skipped++;
        console.log('SKIP ' + name + ' (BOBFLIGHT_BB_FIXTURE_DIR unset)');
      } else {
        console.log('PASS ' + name);
      }
    } catch (e) { failed++; console.error('FAIL ' + name); console.error(e); }
  }
  console.log(`${tests.length - failed - skipped}/${tests.length - skipped} passed, ${skipped} skipped`);
  if (failed) process.exit(1);
})();
