/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/* N9 CRSF telemetry protocol: scope token crsf_telemetry (32), schema 14 scopes 27..32 accepted,
   set crsf_telemetry only with crsf_telemetry in scope and strict 0|1, CLI allowlist strict,
   older-firmware flags pre-N9 schema 14, receiver report additive telemetry keys (pre-N9 compatible),
   mock FW get/set/refusals. */
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), ts = require('typescript');
const p = require('../dist');
let passed = 0;
function test(name, fn) { fn(); passed++; console.log('PASS ' + name); }

const rxMod = { exports: {} };
new Function('exports', 'require', 'module', ts.transpileModule(fs.readFileSync(path.join(__dirname, '../../ui/src/protocol/receiver.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(rxMod.exports, require, rxMod);
const { parseReceiver } = rxMod.exports;

const storage = (scope) => ['storage_api: 1', 'backend: flash', 'schema: 14', 'state: saved', 'dirty: 0', 'generation: 2', 'last_error: none', 'scope: ' + scope, 'armed: 0', 'bench_active: 0', 'calibration_active: 0', 'flight_enabled: 0', 'accel_cal_saved: no', 'stored_schema: 14', 'storage_end: 1', ''].join('\r\n');
const dump = (scope, cmds = [], modeCount = '8') => ['# bobflight_config: 1', '# schema: 14', '# board: mock-board', '# firmware: 0.2.0', '# kind: dump', '# mode_count: ' + modeCount,
  '# scope: ' + scope, '# excludes: gyro_calibration', '# accel_calibrated: no', '# accel_bias: 0 0 0', '# accel_scale: 1 1 1',
  '# accel_storage: not-calibrated', '# calibration_restore: metadata-only-recalibrate-if-flash-lost', ...cmds, '# config_end: 1', ''].join('\n');

test('storage: scopes 27..32 accepted; current N9 scope ends ,crsf_telemetry (32 tokens)', () => {
  assert.equal(p.STORAGE_SCOPE_V14, p.STORAGE_SCOPE_V14_P5);
  assert.equal(p.STORAGE_SCOPE_V14_N9, p.STORAGE_SCOPE_V14_N7 + ',crsf_telemetry');
  const all = [p.STORAGE_SCOPE_V14_PRE_N4, p.STORAGE_SCOPE_V14_N4, p.STORAGE_SCOPE_V14_N8, p.STORAGE_SCOPE_V14_N6, p.STORAGE_SCOPE_V14_N7, p.STORAGE_SCOPE_V14_N9];
  assert.deepEqual(all.map((s) => s.split(',').length), [27, 28, 29, 30, 31, 32]);
  for (const s of all) { assert.equal(p.isAcceptedV14Scope(s), true, s); assert.equal(p.parseStorage(storage(s)).scope, s); }
  assert.equal(p.isAcceptedV14Scope(p.STORAGE_SCOPE_V14_N9 + ',extra'), false);
  assert.equal(p.scopeHasCrsfTelemetry(p.STORAGE_SCOPE_V14_N9), true);
  assert.equal(p.scopeHasCrsfTelemetry(p.STORAGE_SCOPE_V14_N7), false);
  assert.equal(p.scopeHasCrsfTelemetry(undefined), false);
});

test('older-firmware: pre-N9 schema 14 (N7 scope) flagged missing crsf_telemetry; N9 silent', () => {
  const live = (scope) => p.readVerifiedLiveStorage(storage(scope));
  assert.deepEqual(p.detectOlderFirmware(live(p.STORAGE_SCOPE_V14_N7)).missingScopes, ['crsf_telemetry', 'pid_extras', 'profiles', 'antigravity_dmin', 'throttle_shaping', 'motor_output_limit']);
  assert.deepEqual(p.detectOlderFirmware(live(p.STORAGE_SCOPE_V14_N6)).missingScopes, ['level_tuning', 'crsf_telemetry', 'pid_extras', 'profiles', 'antigravity_dmin', 'throttle_shaping', 'motor_output_limit']);
  assert.deepEqual(p.detectOlderFirmware(live(p.STORAGE_SCOPE_V14_N9)).missingScopes, ["pid_extras", "profiles", "antigravity_dmin", "throttle_shaping", "motor_output_limit"], "pre-N12 (N9) schema 14 flagged missing pid_extras");
  assert.deepEqual(p.detectOlderFirmware(live(p.STORAGE_SCOPE_V14_N12)).missingScopes, ['profiles', 'antigravity_dmin', 'throttle_shaping', 'motor_output_limit'], 'pre-P2 (N12) schema 14 flagged missing profiles');
  assert.deepEqual(p.detectOlderFirmware(live(p.STORAGE_SCOPE_V14_P2)).missingScopes, ['antigravity_dmin', 'throttle_shaping', 'motor_output_limit']);
});

test('strict 0|1 values and CLI allowlist', () => {
  for (const v of ['0', '1']) assert.equal(p.crsfTelemetryExportValueValid(v), true, v);
  for (const v of ['01', '00', '+1', '2', '-1', '1.0', '', ' 1', 'on', 'true', '10']) assert.equal(p.crsfTelemetryExportValueValid(v), false, JSON.stringify(v));
  for (const c of ['get crsf_telemetry', 'set crsf_telemetry 0', 'set crsf_telemetry 1']) assert.equal(p.isCrsfTelemetryCliCommand(c), true, c);
  for (const c of ['set crsf_telemetry 01', 'set crsf_telemetry 2', 'set crsf_telemetry -1', 'set crsf_telemetry', 'get crsf_telemetry x', 'set crsf_telemetry 1 1']) assert.equal(p.isCrsfTelemetryCliCommand(c), false, c);
});

test('export: set crsf_telemetry accepted only with crsf_telemetry in # scope; strict value; pre-N9 exports import', () => {
  assert.equal(p.parseConfigurationExport(dump(p.STORAGE_SCOPE_V14_N9, ['set crsf_telemetry 1']), 'dump').kind, 'dump');
  assert.equal(p.parseConfigurationExport(dump(p.STORAGE_SCOPE_V14_N9, ['set crsf_telemetry 0']), 'dump').kind, 'dump');
  for (const [scope, mc] of [[p.STORAGE_SCOPE_V14_N7, '8'], [p.STORAGE_SCOPE_V14_N6, '8'], [p.STORAGE_SCOPE_V14_N8, '4'], [p.STORAGE_SCOPE_V14_N4, '4']])
    assert.equal(p.parseConfigurationExport(dump(scope, [], mc), 'dump').kind, 'dump', 'pre-N9 export ' + scope);
  for (const scope of [p.STORAGE_SCOPE_V14_N7, p.STORAGE_SCOPE_V14_N6])
    assert.throws(() => p.parseConfigurationExport(dump(scope, ['set crsf_telemetry 1']), 'dump'), /CRSF telemetry|crsf_telemetry|Unsupported export command/, 'without token: ' + scope);
  for (const bad of ['set crsf_telemetry 01', 'set crsf_telemetry 2', 'set crsf_telemetry -1', 'set crsf_telemetry 1.0', 'set crsf_telemetry', 'set crsf_telemetry 1 0'])
    assert.throws(() => p.parseConfigurationExport(dump(p.STORAGE_SCOPE_V14_N9, [bad]), 'dump'), /crsf_telemetry|Unsupported export command|Invalid/, bad);
});

test('receiver report: N9 telemetry keys optional; pre-N9 report parses unchanged', () => {
  const pre = new p.MockReceiver('present-ok').handle('receiver', false, false);
  assert.ok(!pre.includes('telemetry_'), 'pre-N9 mock report has no telemetry keys');
  const a = parseReceiver(pre);
  assert.equal(a.telemetry_enabled, undefined); assert.equal(a.telemetry_tx_frames, undefined); assert.equal(a.telemetry_tx_errors, undefined);
  assert.equal(a.rx_link_lq, '87');
  const m = new p.MockCrsfTelemetry();
  const n9 = pre.replace('receiver_end: 1', m.receiverLines().join('\r\n') + '\r\nreceiver_end: 1');
  const b = parseReceiver(n9);
  assert.equal(b.telemetry_enabled, '1'); assert.equal(b.telemetry_tx_frames, '0'); assert.equal(b.telemetry_tx_errors, '0');
  assert.equal(b.link, a.link); assert.deepEqual(b.channels, a.channels);
  const odd = parseReceiver(pre.replace('receiver_end: 1', 'telemetry_tx_frames: 4294967295\r\nreceiver_end: 1'));
  assert.equal(odd.telemetry_tx_frames, '4294967295', 'verbatim'); assert.equal(odd.telemetry_enabled, undefined);
});

const m = new p.MockCrsfTelemetry();
assert.equal(m.handle('get crsf_telemetry', false), 'crsf_telemetry=1\r\n');
assert.equal(m.handle('set crsf_telemetry 0', false), 'ok crsf_telemetry=0\r\n');
assert.equal(m.handle('get crsf_telemetry', false), 'crsf_telemetry=0\r\n');
assert.equal(m.isDefault(), false);
for (const bad of ['01', '00', '+1', '2', '-1', '1.0', 'on']) assert.equal(m.handle('set crsf_telemetry ' + bad, false), 'set failed\r\n', bad);
assert.equal(m.handle('set crsf_telemetry 1', true), 'set failed: armed\r\n');
assert.equal(m.handle('set crsf_telemetry 1', false, true), 'set failed: finish motor tests/calibration first\r\n');
assert.equal(m.handle('get crsf_telemetry', false), 'crsf_telemetry=0\r\n', 'refusals do not change the value');
assert.equal(m.handle('get pid_roll_p', false), null);
m.reset(); assert.equal(m.handle('get crsf_telemetry', false), 'crsf_telemetry=1\r\n');
passed++; console.log('PASS mock FW: default 1, strict 0|1, armed/bench refusals');
console.log('PASS N9 CRSF telemetry protocol: ' + passed + ' checks');
