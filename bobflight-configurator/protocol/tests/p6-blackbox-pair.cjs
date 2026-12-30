// SPDX-License-Identifier: Apache-2.0
// Offline format checks only. A matching pair cannot authenticate its producer.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');

const dir = process.env.BOBFLIGHT_BB_FIXTURE_DIR;
const decoder = path.resolve(__dirname, '../../../bobflight-firmware/tests/host_blackbox_decode.py');
const decode = `
import json, runpy, sys
if not __debug__:
    raise RuntimeError("decoder assertions disabled")
_, names, rows = runpy.run_path(sys.argv[1])["decode"](sys.stdin.buffer.read())
print(json.dumps([names, rows]))
`;

// Schema-4 field list from p6-blackbox-trace.cjs, Copyright 2026 Robert Leclercq.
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

function compare(actual, expected, label) {
  assert.equal(actual.length, 600);
  assert.equal(expected.length, 600);
  for (const [i, row] of actual.entries()) {
    assert.deepEqual(Object.keys(row), FIELDS_71);
    for (const key of FIELDS_71) {
      assert.equal(row[key], expected[i][key], `${label} row ${i} ${key}`);
    }
  }
}

function readFixture(name) {
  assert.ok(fs.readdirSync(dir).includes(name), `missing ${name}`);
  const file = path.join(dir, name);
  assert.ok(fs.lstatSync(file).isFile(), `expected regular file ${name}`);
  const bytes = fs.readFileSync(file);
  const [names, rows] = JSON.parse(execFileSync('python3', ['-I', '-B', '-c', decode, decoder], {
    input: bytes, maxBuffer: 4 * 1024 * 1024,
  }));
  const trace = require('../dist').parseBlackboxTrace(new Uint8Array(bytes), name);
  assert.deepEqual(names, FIELDS_71);
  assert.deepEqual(trace.header.fields.map(field => field.name), names);
  assert.equal(trace.header.logSchema, 4);
  assert.equal(trace.header.board, 'kakute_f7_hdv');
  assert.equal(trace.header.motorPoles, 14);
  assert.equal(trace.truncatedTrailingBytes, 0);
  assert.equal(trace.iFrames + trace.pFrames, 600);
  compare(trace.samples.map(sample => sample.raw), rows, name);
  return { rows, size: bytes.length, i: trace.iFrames, p: trace.pFrames };
}

test('named absolute and delta fixtures preserve every raw cell', {
  skip: dir === undefined ? 'BOBFLIGHT_BB_FIXTURE_DIR unset' : false,
}, () => {
  assert.ok(dir.trim(), 'empty fixture directory setting');
  const absolute = readFixture('fixture.bbl');
  assert.equal(absolute.i, 600, 'fixture.bbl must be absolute only');
  const delta = readFixture('delta.bbl');
  assert.ok(delta.i > 0 && delta.p > 0, 'delta.bbl needs both I and P frames');
  compare(delta.rows, absolute.rows, 'delta vs absolute');
  assert.ok(delta.size < absolute.size, 'delta fixture should shrink');
  for (const [i, row] of absolute.rows.entries()) {
    assert.equal(row.loopIteration, i * 2);
    assert.equal(row.time, 10000 + i * 2000);
    assert.equal(row.bfSchema, 4);
  }
});
