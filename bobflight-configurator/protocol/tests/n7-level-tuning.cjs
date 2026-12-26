/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/* N7 Angle/Horizon tuning protocol: scope token level_tuning (31), schema 14 scopes 27..31 accepted,
   N7 set lines only with level_tuning, fail-closed value parsing (integer keys, binary32 strength),
   CLI allowlist, older-firmware flags pre-N7 schema 14, mock FW get/set/export. */
const assert = require('node:assert/strict');
const p = require('../dist');
let passed = 0;
function test(name, fn) { fn(); passed++; console.log('PASS ' + name); }

const KEYS = ['angle_limit_deg', 'angle_strength', 'angle_max_rate_dps', 'horizon_transition_pct'];
const storage = (scope, schema = 14) => ['storage_api: 1', 'backend: flash', 'schema: ' + schema, 'state: saved', 'dirty: 0', 'generation: 2', 'last_error: none', 'scope: ' + scope, 'armed: 0', 'bench_active: 0', 'calibration_active: 0', 'flight_enabled: 0', 'accel_cal_saved: no', 'stored_schema: 14', 'storage_end: 1', ''].join('\r\n');
const dump = (scope, cmds = [], schema = '14') => ['# bobflight_config: 1', '# schema: ' + schema, '# board: mock-board', '# firmware: 0.2.0', '# kind: dump', '# mode_count: 8',
  '# scope: ' + scope, '# excludes: gyro_calibration', '# accel_calibrated: no', '# accel_bias: 0 0 0', '# accel_scale: 1 1 1',
  '# accel_storage: not-calibrated', '# calibration_restore: metadata-only-recalibrate-if-flash-lost', ...cmds, '# config_end: 1', ''].join('\n');

test('storage: scopes pre-N4 (27) / N4 (28) / N8 (29) / N6 (30) / N7 (31) accepted; current ends ,level_tuning', () => {
  assert.equal(p.STORAGE_SCOPE_V14, p.STORAGE_SCOPE_V14_P5);
  assert.equal(p.STORAGE_SCOPE_V14_N7, p.STORAGE_SCOPE_V14_N6 + ',level_tuning');
  assert.deepEqual([p.STORAGE_SCOPE_V14_PRE_N4, p.STORAGE_SCOPE_V14_N4, p.STORAGE_SCOPE_V14_N8, p.STORAGE_SCOPE_V14_N6, p.STORAGE_SCOPE_V14_N7].map((s) => s.split(',').length), [27, 28, 29, 30, 31]);
  for (const s of [p.STORAGE_SCOPE_V14_PRE_N4, p.STORAGE_SCOPE_V14_N4, p.STORAGE_SCOPE_V14_N8, p.STORAGE_SCOPE_V14_N6, p.STORAGE_SCOPE_V14_N7]) {
    assert.equal(p.isAcceptedV14Scope(s), true, s);
    assert.equal(p.parseStorage(storage(s)).scope, s);
  }
  assert.equal(p.isAcceptedV14Scope(p.STORAGE_SCOPE_V14_N7 + ',extra'), false);
  assert.equal(p.scopeHasLevelTuning(p.STORAGE_SCOPE_V14_N7), true);
  assert.equal(p.scopeHasLevelTuning(p.STORAGE_SCOPE_V14_N6), false);
  assert.equal(p.scopeHasLevelTuning(undefined), false);
  assert.deepEqual(KEYS, [...p.LEVEL_TUNING_KEYS]);
  assert.deepEqual({ ...p.LEVEL_TUNING_DEFAULTS }, { angle_limit_deg: 25, angle_strength: 4, angle_max_rate_dps: 200, horizon_transition_pct: 10 });
});

test('older-firmware: pre-N7 schema 14 (N6 scope) flagged missing level_tuning; N7 silent', () => {
  const live = (scope) => p.readVerifiedLiveStorage(storage(scope));
  assert.deepEqual(p.detectOlderFirmware(live(p.STORAGE_SCOPE_V14_N6)).missingScopes, ['level_tuning', 'crsf_telemetry', 'pid_extras', 'profiles', 'antigravity_dmin', 'throttle_shaping', 'motor_output_limit']);
  assert.deepEqual(p.detectOlderFirmware(live(p.STORAGE_SCOPE_V14_N8)).missingScopes, ['modes_aux', 'level_tuning', 'crsf_telemetry', 'pid_extras', 'profiles', 'antigravity_dmin', 'throttle_shaping', 'motor_output_limit']);
  assert.deepEqual(p.detectOlderFirmware(live(p.STORAGE_SCOPE_V14_N7)).missingScopes, ['crsf_telemetry', 'pid_extras', 'profiles', 'antigravity_dmin', 'throttle_shaping', 'motor_output_limit']);
});

test('values: integer keys whole numbers in range; angle_strength binary32 1..10', () => {
  for (const v of [10, 25, 65]) assert.equal(p.validateLevelTuningValue('angle_limit_deg', v), true, String(v));
  for (const v of [9, 66, 25.5, NaN, Infinity]) assert.equal(p.validateLevelTuningValue('angle_limit_deg', v), false, String(v));
  for (const v of [50, 200, 500]) assert.equal(p.validateLevelTuningValue('angle_max_rate_dps', v), true, String(v));
  for (const v of [49, 501, 200.5]) assert.equal(p.validateLevelTuningValue('angle_max_rate_dps', v), false, String(v));
  for (const v of [0, 10, 90]) assert.equal(p.validateLevelTuningValue('horizon_transition_pct', v), true, String(v));
  for (const v of [-1, 91, 10.5]) assert.equal(p.validateLevelTuningValue('horizon_transition_pct', v), false, String(v));
  for (const v of [1, 4, 6.5, 10, 1.23456789]) assert.equal(p.validateLevelTuningValue('angle_strength', v), true, String(v));
  for (const v of [0.99, 10.01, NaN, -4]) assert.equal(p.validateLevelTuningValue('angle_strength', v), false, String(v));
  assert.equal(p.validateLevelTuningValue('pid_roll_p', 1), false);
  for (const [k, v] of [['angle_limit_deg', '25'], ['angle_limit_deg', '65'], ['angle_strength', '1.23456788'], ['angle_strength', '6.5'], ['angle_strength', '5'], ['angle_max_rate_dps', '500'], ['horizon_transition_pct', '0']])
    assert.equal(p.levelTuningExportValueValid(k, v), true, k + ' ' + v);
  for (const [k, v] of [['angle_limit_deg', '25.0'], ['angle_limit_deg', '025'], ['angle_limit_deg', '+25'], ['angle_limit_deg', '2.5e1'], ['angle_limit_deg', '66'],
    ['angle_strength', '10.5'], ['angle_strength', '-4'], ['angle_strength', 'nan'], ['angle_strength', '1e0'], ['angle_strength', '0x4'], ['horizon_transition_pct', '10.5'], ['angle_max_rate_dps', '']])
    assert.equal(p.levelTuningExportValueValid(k, v), false, k + ' ' + v);
});

test('CLI allowlist: get/set N7 keys with valid values only', () => {
  for (const c of ['get angle_limit_deg', 'get angle_strength', 'get angle_max_rate_dps', 'get horizon_transition_pct', 'set angle_limit_deg 30', 'set angle_strength 6.5', 'set angle_max_rate_dps 300', 'set horizon_transition_pct 0'])
    assert.equal(p.isLevelTuningCliCommand(c), true, c);
  for (const c of ['get angle_limit', 'set angle_limit_deg 5', 'set angle_limit_deg 30.5', 'set angle_strength 11', 'set angle_strength', 'set horizon_transition_pct 91', 'set pid_roll_p 1'])
    assert.equal(p.isLevelTuningCliCommand(c), false, c);
});

test('export: N7 set lines accepted only when # scope has level_tuning', () => {
  const n7 = ['set angle_limit_deg 25', 'set angle_strength 1.23456788', 'set angle_max_rate_dps 200', 'set horizon_transition_pct 10'];
  assert.equal(p.parseConfigurationExport(dump(p.STORAGE_SCOPE_V14_N7, n7), 'dump').kind, 'dump');
  assert.equal(p.parseConfigurationExport(dump(p.STORAGE_SCOPE_V14_N7, ['set angle_limit_deg 45', 'set angle_strength 6.5', 'set horizon_transition_pct 90']), 'dump').kind, 'dump');
  assert.equal(p.parseConfigurationExport(dump(p.STORAGE_SCOPE_V14_N6), 'dump').kind, 'dump', 'pre-N7 N6 export still imports');
  for (const scope of [p.STORAGE_SCOPE_V14_N6, p.STORAGE_SCOPE_V14_N8, p.STORAGE_SCOPE_V14_N4])
    assert.throws(() => p.parseConfigurationExport(dump(scope, ['set angle_limit_deg 25']), 'dump'), /Angle\/Horizon/, 'without level_tuning: ' + scope);
  for (const bad of ['set angle_limit_deg 9', 'set angle_limit_deg 66', 'set angle_limit_deg 25.5', 'set angle_strength 0.5', 'set angle_strength 10.5', 'set angle_max_rate_dps 501', 'set horizon_transition_pct 91', 'set angle_foo 1', 'set angle_limit_deg', 'set angle_limit_deg 25 1'])
    assert.throws(() => p.parseConfigurationExport(dump(p.STORAGE_SCOPE_V14_N7, [bad]), 'dump'), /Angle\/Horizon|Unsupported export command/, bad);
});

(async () => {
  const m = new p.MockLevelTuning();
  assert.equal(m.handle('get angle_limit_deg', false), 'angle_limit_deg=25\r\n');
  assert.equal(m.handle('get angle_strength', false), 'angle_strength=4\r\n');
  assert.equal(m.handle('get horizon_transition_pct', false), 'horizon_transition_pct=10\r\n');
  assert.equal(m.handle('set angle_strength 1.23456789', false), 'ok angle_strength=1.23456788\r\n');
  assert.equal(m.handle('set angle_limit_deg 25.0', false), 'set failed\r\n');
  assert.equal(m.handle('set angle_max_rate_dps 49', false), 'set failed\r\n');
  assert.equal(m.handle('set angle_limit_deg 30', true), 'set failed: armed\r\n');
  assert.equal(m.handle('set angle_limit_deg 30', false, true), 'set failed: finish motor tests/calibration first\r\n');
  assert.equal(m.handle('get pid_roll_p', false), null);
  assert.equal(m.exportValue('angle_strength'), '1.23456788');
  assert.equal(p.formatFw9g(6.5), '6.5');
  assert.equal(p.formatFw9g(25), '25');
  passed++; console.log('PASS mock FW: defaults, binary32 %.9g strength, refusals');
  console.log('PASS N7 level tuning protocol: ' + passed + ' checks');
})().catch((e) => { console.error(e); process.exit(1); });
