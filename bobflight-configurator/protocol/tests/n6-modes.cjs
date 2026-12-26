/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/* N6 radio-switch modes: modes reply (exact 4 or 8), no false flight-mode conflict, mode_range allowlist,
   schema 14 scopes / # mode_count, backup parsing and the prearm arm-refusal label. */
const assert = require('node:assert/strict');
const p = require('../dist');
let passed = 0;
function test(name, fn) { fn(); passed++; console.log('PASS ' + name); }

const mock = new p.MockPortsModes();
const raw8 = mock.handle('modes', false, false);
const newRows = ['mode: BEEPER,0,1,1700,2100,0', 'mode: PREARM,0,1,1700,2100,0', 'mode: AIRMODE,0,1,1700,2100,0', 'mode: FAILSAFE,0,1,1700,2100,0'];
const raw4 = raw8.split('\r\n').filter((l) => !newRows.includes(l)).join('\r\n');

test('modes: N6 mock reports all 8 modes, pre-N6 4-row reply still parses', () => {
  const s8 = p.parseModes(raw8);
  assert.equal(s8.modes.length, 8);
  assert.deepEqual(s8.modes.map((m) => m.name), ['ARM', 'ANGLE', 'ACRO', 'HORIZON', 'BEEPER', 'PREARM', 'AIRMODE', 'FAILSAFE']);
  for (const m of s8.modes.slice(4)) { assert.equal(m.enabled, false); assert.equal(m.aux, 1); assert.equal(m.minUs, 1700); assert.equal(m.maxUs, 2100); }
  const s4 = p.parseModes(raw4);
  assert.equal(s4.modes.length, 4);
  assert.deepEqual(s4.modes.map((m) => m.name), ['ARM', 'ANGLE', 'ACRO', 'HORIZON']);
});

test('modes: partial mixes (5, 6, 7 rows) and unknown names are rejected', () => {
  for (const n of [1, 2, 3]) {
    const partial = raw8.split('\r\n').filter((l) => !newRows.slice(0, n).includes(l)).join('\r\n');
    assert.throws(() => p.parseModes(partial), /Expected exactly one of each supported mode/, 'dropped ' + n);
  }
  assert.throws(() => p.parseModes(raw8.replace('mode: FAILSAFE', 'mode: TURTLE')), /Invalid mode row/);
  assert.throws(() => p.parseModes(raw8.replace('mode: BEEPER,0', 'mode: PREARM,0')), /Expected exactly one of each supported mode/);
});

test('modes: active BEEPER/PREARM/AIRMODE/FAILSAFE never count as a flight-mode conflict', () => {
  const aux = (s) => s.replace('rx_fresh: 0', 'rx_fresh: 1');
  const one = aux(raw8).replace('mode: ANGLE,1,2,900,2100,0', 'mode: ANGLE,1,2,900,2100,1').replace('mode: BEEPER,0,1,1700,2100,0', 'mode: BEEPER,1,1,1700,2100,1').replace('mode: PREARM,0,1,1700,2100,0', 'mode: PREARM,1,1,1700,2100,1');
  const s = p.parseModes(one);
  assert.equal(s.modeConflict, false);
  assert.equal(s.modes.find((m) => m.name === 'BEEPER').active, true);
  const two = aux(raw8).replace('mode: ANGLE,1,2,900,2100,0', 'mode: ANGLE,1,2,900,2100,1').replace('mode: ACRO,0,2,900,2100,0', 'mode: ACRO,1,2,900,2100,1').replace('mode_conflict: 0', 'mode_conflict: 1');
  assert.throws(() => p.parseModes(two), /conflict/, 'two active flight modes still conflict under manual routing');
});

test('mode_range: the 4 new names are accepted with the same syntax and bounds', () => {
  for (const n of ['BEEPER', 'PREARM', 'AIRMODE', 'FAILSAFE']) {
    assert.equal(p.isModeRangeCommand('mode_range ' + n + ' 1 3 1700 2100'), true, n);
    assert.equal(p.modeRangeCommand({ name: n, enabled: true, aux: 12, minUs: 900, maxUs: 2100 }), 'mode_range ' + n + ' 1 12 900 2100');
    assert.equal(p.isModeRangeCommand('mode_range ' + n + ' 1 13 1700 2100'), false);
    assert.equal(p.isModeRangeCommand('mode_range ' + n + ' 1 3 2100 1700'), false);
    const m = new p.MockPortsModes();
    assert.match(m.handle('mode_range ' + n + ' 1 4 1600 2000', false, false), new RegExp('mode: ' + n + ',1,4,1600,2000,0'));
    assert.match(m.handle('mode_range ' + n + ' 1 4 1600 2000', true, false), /refused/);
  }
  assert.equal(p.isModeRangeCommand('mode_range TURTLE 1 3 1700 2100'), false);
});

function dump(scope, count, extra = []) {
  return ['# bobflight_config: 1', '# schema: 14', '# board: matek_f722_px', '# firmware: test-actual', '# kind: dump', '# mode_count: ' + count, '# scope: ' + scope,
    '# excludes: gyro_calibration', '# accel_calibrated: no', '# accel_bias: 0 0 0', '# accel_scale: 1 1 1', '# accel_storage: not-calibrated', '# calibration_restore: metadata-only-recalibrate-if-flash-lost',
    'mode_range ARM 1 1 1751 2100', ...extra, '# config_end: 1', ''].join('\n');
}

test('storage: schema 14 scopes pre-N4 (27) / N4 (28) / N8 (29) / N6 (30) accepted; current scope ends ,modes_aux', () => {
  assert.ok(p.STORAGE_SCOPE_V14.endsWith(',failsafe,beacon,modes_aux,level_tuning,crsf_telemetry,pid_extras,profiles,antigravity_dmin,throttle_shaping,motor_output_limit'));
  assert.equal(p.STORAGE_SCOPE_V14, p.STORAGE_SCOPE_V14_P5);
  assert.equal(p.STORAGE_SCOPE_V14_N7, p.STORAGE_SCOPE_V14_N6 + ',level_tuning');
  assert.deepEqual([p.STORAGE_SCOPE_V14_PRE_N4, p.STORAGE_SCOPE_V14_N4, p.STORAGE_SCOPE_V14_N8, p.STORAGE_SCOPE_V14_N6].map((s) => s.split(',').length), [27, 28, 29, 30]);
  for (const s of [p.STORAGE_SCOPE_V14_PRE_N4, p.STORAGE_SCOPE_V14_N4, p.STORAGE_SCOPE_V14_N8, p.STORAGE_SCOPE_V14_N6]) assert.equal(p.isAcceptedV14Scope(s), true, s);
  assert.equal(p.scopeHasModesAux(p.STORAGE_SCOPE_V14_N6), true);
  assert.equal(p.scopeHasModesAux(p.STORAGE_SCOPE_V14_N8), false);
});

test('export: # mode_count 8 and new mode_range rows only with modes_aux', () => {
  const n6 = ['mode_range BEEPER 1 3 1700 2100', 'mode_range PREARM 0 1 1700 2100', 'mode_range AIRMODE 0 1 1700 2100', 'mode_range FAILSAFE 0 1 1700 2100'];
  assert.equal(p.parseConfigurationExport(dump(p.STORAGE_SCOPE_V14_N6, 8, n6), 'dump').modeCount, 8);
  assert.equal(p.parseConfigurationExport(dump(p.STORAGE_SCOPE_V14_N8, 4), 'dump').modeCount, 4, 'pre-N6 export');
  assert.throws(() => p.parseConfigurationExport(dump(p.STORAGE_SCOPE_V14_N8, 8), 'dump'), /Unsupported export identity\/schema/, 'mode_count 8 without modes_aux');
  assert.throws(() => p.parseConfigurationExport(dump(p.STORAGE_SCOPE_V14_N8, 4, ['mode_range BEEPER 1 3 1700 2100']), 'dump'), /without modes_aux/, 'new mode_range without modes_aux');
  assert.throws(() => p.parseConfigurationExport(dump(p.STORAGE_SCOPE_V14_N4, 4, ['mode_range PREARM 1 3 1700 2100']), 'dump'), /without modes_aux/);
  assert.throws(() => p.parseConfigurationExport(dump(p.STORAGE_SCOPE_V14_N6, 8, ['mode_range BEEPER 1 3 2100 1700']), 'dump'), /Invalid export range|Unsupported export command/);
  const n8 = p.detectOlderFirmware(p.readVerifiedLiveStorage(['storage_api: 1', 'backend: flash', 'schema: 14', 'state: saved', 'dirty: 0', 'generation: 2', 'last_error: none', 'scope: ' + p.STORAGE_SCOPE_V14_N8, 'armed: 0', 'bench_active: 0', 'calibration_active: 0', 'flight_enabled: 0', 'storage_end: 1', ''].join('\r\n')));
  assert.deepEqual(n8.missingScopes, ['modes_aux', 'level_tuning', 'crsf_telemetry', 'pid_extras', 'profiles', 'antigravity_dmin', 'throttle_shaping', 'motor_output_limit'], 'older-firmware flags pre-N6 schema 14');
});

test('arm refusal: prearm token is known and explained', () => {
  assert.ok(p.ARM_REFUSAL_TOKENS.includes('prearm'));
  assert.equal(p.ARM_REFUSAL_TOKENS.indexOf('prearm'), p.ARM_REFUSAL_TOKENS.indexOf('failsafe') + 1, 'firmware check order: after failsafe');
  assert.equal(p.ARM_REFUSAL_TEXT.prearm, 'Prearm switch not active');
  assert.equal(p.parseArmReply('arm refused: prearm').token, 'prearm');
});

console.log('PASS N6 radio-switch modes protocol: ' + passed + ' tests');
