/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/* N12 PID extras protocol: scope token pid_extras (33rd), schema 14 scopes 27..33 accepted,
   the seven set lines only with pid_extras in # scope, binary32 [0, 0.02] floats, strict integers
   for TPA / I-term relax cutoff, strict 0|1 for iterm_relax, CLI allowlist strict,
   older-firmware flags pre-N12 schema 14 as missing pid_extras, mock FW get/set/refusals and export lines. */
const assert = require('node:assert/strict');
const p = require('../dist');
let passed = 0;
const queue = [];
function test(name, fn) { queue.push([name, fn]); }
async function runAll() {
  for (const [name, fn] of queue) { try { await fn(); } catch (e) { console.log('FAIL ' + name); throw e; } passed++; console.log('PASS ' + name); }
  console.log('PASS N12 PID extras protocol: ' + passed + ' checks');
}

const storage = (scope) => ['storage_api: 1', 'backend: flash', 'schema: 14', 'state: saved', 'dirty: 0', 'generation: 2', 'last_error: none', 'scope: ' + scope, 'armed: 0', 'bench_active: 0', 'calibration_active: 0', 'flight_enabled: 0', 'accel_cal_saved: no', 'stored_schema: 14', 'storage_end: 1', ''].join('\r\n');
const dump = (scope, cmds = [], modeCount = '8', schema = '14') => ['# bobflight_config: 1', '# schema: ' + schema, '# board: mock-board', '# firmware: 0.2.0', '# kind: dump', '# mode_count: ' + modeCount,
  '# scope: ' + scope, '# excludes: gyro_calibration', '# accel_calibrated: no', '# accel_bias: 0 0 0', '# accel_scale: 1 1 1',
  '# accel_storage: not-calibrated', '# calibration_restore: metadata-only-recalibrate-if-flash-lost', ...cmds, '# config_end: 1', ''].join('\n');

const KEYS = ['pid_roll_f', 'pid_pitch_f', 'pid_yaw_f', 'tpa_rate', 'tpa_breakpoint', 'iterm_relax', 'iterm_relax_cutoff_hz'];

test('storage: scopes 27..34 accepted; N12 scope ends ,pid_extras (33 tokens), P2 scope ends ,profiles (34)', () => {
  assert.equal(p.STORAGE_SCOPE_V14, p.STORAGE_SCOPE_V14_P5);
  assert.equal(p.STORAGE_SCOPE_V14_N12, p.STORAGE_SCOPE_V14_N9 + ',pid_extras');
  const all = [p.STORAGE_SCOPE_V14_PRE_N4, p.STORAGE_SCOPE_V14_N4, p.STORAGE_SCOPE_V14_N8, p.STORAGE_SCOPE_V14_N6, p.STORAGE_SCOPE_V14_N7, p.STORAGE_SCOPE_V14_N9, p.STORAGE_SCOPE_V14_N12, p.STORAGE_SCOPE_V14_P2];
  assert.deepEqual(all.map((s) => s.split(',').length), [27, 28, 29, 30, 31, 32, 33, 34]);
  assert.equal(p.STORAGE_SCOPE_V14_ACCEPTED.length, 11);
  for (const s of all) { assert.equal(p.isAcceptedV14Scope(s), true, s); assert.equal(p.parseStorage(storage(s)).scope, s); }
  assert.equal(p.isAcceptedV14Scope(p.STORAGE_SCOPE_V14_P2 + ',extra'), false);
  assert.equal(p.isAcceptedV14Scope(p.STORAGE_SCOPE_V14_N12.replace(',pid_extras', ',pid_extrasx')), false);
  assert.equal(p.scopeHasPidExtras(p.STORAGE_SCOPE_V14_N12), true);
  assert.equal(p.scopeHasPidExtras(p.STORAGE_SCOPE_V14_N9), false);
  assert.equal(p.scopeHasPidExtras(undefined), false);
  assert.deepEqual([...p.PID_EXTRAS_KEYS], KEYS);
  assert.deepEqual({ ...p.PID_EXTRAS_DEFAULTS }, { pid_roll_f: 0, pid_pitch_f: 0, pid_yaw_f: 0, tpa_rate: 0, tpa_breakpoint: 65, iterm_relax: 0, iterm_relax_cutoff_hz: 15 });
});

test('older-firmware: pre-N12 schema 14 (N9 scope) flagged missing pid_extras; N12 silent', () => {
  const live = (scope) => p.readVerifiedLiveStorage(storage(scope));
  assert.deepEqual(p.detectOlderFirmware(live(p.STORAGE_SCOPE_V14_N9)).missingScopes, ['pid_extras', 'profiles', 'antigravity_dmin', 'throttle_shaping', 'motor_output_limit']);
  assert.equal(p.detectOlderFirmware(live(p.STORAGE_SCOPE_V14_N9)).expectedScope, p.STORAGE_SCOPE_V14_P5);
  assert.deepEqual(p.detectOlderFirmware(live(p.STORAGE_SCOPE_V14_N7)).missingScopes, ['crsf_telemetry', 'pid_extras', 'profiles', 'antigravity_dmin', 'throttle_shaping', 'motor_output_limit']);
  assert.deepEqual(p.detectOlderFirmware(live(p.STORAGE_SCOPE_V14_N12)).missingScopes, ['profiles', 'antigravity_dmin', 'throttle_shaping', 'motor_output_limit'], 'pre-P2 (N12) schema 14 flagged missing profiles');
  assert.deepEqual(p.detectOlderFirmware(live(p.STORAGE_SCOPE_V14_P2)).missingScopes, ['antigravity_dmin', 'throttle_shaping', 'motor_output_limit']);
});

test('value validation: binary32-safe pid_*_f [0, 0.02]; strict integers for TPA/cutoff; strict 0|1', () => {
  for (const k of ['pid_roll_f', 'pid_pitch_f', 'pid_yaw_f']) {
    for (const v of [0, 0.005, 0.01, 0.02, Math.fround(0.02)]) assert.equal(p.validatePidExtrasValue(k, v), true, k + ' ' + v);
    for (const v of [-0.001, 0.0201, 0.03, 1, NaN, Infinity, -Infinity]) assert.equal(p.validatePidExtrasValue(k, v), false, k + ' ' + v);
    assert.equal(p.pidExtrasKeyIsFloat(k), true);
  }
  // just above the binary32 rounding of 0.02 must be rejected; 0.02 itself (rounded) accepted
  assert.equal(p.validatePidExtrasValue('pid_roll_f', 0.020000001), false);
  const ints = { tpa_rate: [0, 75], tpa_breakpoint: [20, 95], iterm_relax_cutoff_hz: [5, 50] };
  for (const [k, [lo, hi]] of Object.entries(ints)) {
    for (const v of [lo, hi, Math.floor((lo + hi) / 2)]) assert.equal(p.validatePidExtrasValue(k, v), true, k + ' ' + v);
    for (const v of [lo - 1, hi + 1, lo + 0.5, NaN, Infinity]) assert.equal(p.validatePidExtrasValue(k, v), false, k + ' ' + v);
    assert.equal(p.pidExtrasKeyIsFloat(k), false);
  }
  for (const v of [0, 1]) assert.equal(p.validatePidExtrasValue('iterm_relax', v), true);
  for (const v of [2, -1, 0.5, NaN]) assert.equal(p.validatePidExtrasValue('iterm_relax', v), false);
  assert.equal(p.validatePidExtrasValue('pid_roll_p', 1), false);
  assert.equal(p.isPidExtrasKey('pid_roll_f'), true);
  assert.equal(p.isPidExtrasKey('pid_roll_p'), false);
});

test('export value tokens and CLI allowlist are strict (reject 01, 2, 76, 19, 4, 0.03, nan, signs, exponents)', () => {
  for (const v of ['0', '0.0', '0.01', '0.00999999978', '0.02', '0.0199999996', '.01']) assert.equal(p.pidExtrasExportValueValid('pid_roll_f', v), true, v);
  // %.9g exponent spelling of feedforward <= 0.0001 (QA PR #129 blocker 2).
  for (const v of ['4.99999987e-05', '9.99999975e-05', '1e-2', '1e-05', '0.5e-4', '5E-5']) assert.equal(p.pidExtrasExportValueValid('pid_roll_f', v), true, v);
  for (const v of ['1e', '1e+', 'e-05', '1e-5e-2', '1e-2.5', '5e-05x', '3e-2', '-1e-05', '1e+2', '1E']) assert.equal(p.pidExtrasExportValueValid('pid_pitch_f', v), false, JSON.stringify(v));
  for (const v of ['0.03', 'nan', 'NaN', 'inf', '-0.01', '+0.01', '1e-', '00.01', '01', '', ' 0.01', '0.', '0x1']) assert.equal(p.pidExtrasExportValueValid('pid_yaw_f', v), false, JSON.stringify(v));
  for (const [k, good, bad] of [
    ['tpa_rate', ['0', '30', '75'], ['76', '01', '2.0', '-1', '100', '3e1']],
    ['tpa_breakpoint', ['20', '65', '95'], ['19', '96', '065', '65.5']],
    ['iterm_relax_cutoff_hz', ['5', '15', '50'], ['4', '51', '05', '15.0', '1.5e1']],
    ['iterm_relax', ['0', '1'], ['01', '2', '-1', '1.0', 'on', '1e0']],
  ]) {
    for (const v of good) assert.equal(p.pidExtrasExportValueValid(k, v), true, k + ' ' + v);
    for (const v of bad) assert.equal(p.pidExtrasExportValueValid(k, v), false, k + ' ' + JSON.stringify(v));
  }
  for (const k of KEYS) { assert.equal(p.isPidExtrasCliCommand('get ' + k), true, k); assert.equal(p.isPidExtrasCliCommand('set ' + k + ' ' + p.PID_EXTRAS_DEFAULTS[k]), true, k); }
  for (const c of ['set tpa_rate 76', 'set tpa_breakpoint 19', 'set iterm_relax 01', 'set iterm_relax 2', 'set iterm_relax_cutoff_hz 4', 'set pid_roll_f 0.03', 'set pid_pitch_f nan', 'set pid_yaw_f', 'get pid_roll_f x', 'set pid_roll_f 0.01 0', 'set pid_roll_p 1'])
    assert.equal(p.isPidExtrasCliCommand(c), false, c);
});

test('export: N12 set lines accepted only with pid_extras in # scope; strict values; pre-N12 exports import', () => {
  const all = ['set pid_roll_f 0.005', 'set pid_pitch_f 0.01', 'set pid_yaw_f 0.0199999996', 'set tpa_rate 30', 'set tpa_breakpoint 50', 'set iterm_relax 1', 'set iterm_relax_cutoff_hz 20'];
  assert.equal(p.parseConfigurationExport(dump(p.STORAGE_SCOPE_V14_N12, all), 'dump').kind, 'dump');
  assert.equal(p.parseConfigurationExport(dump(p.STORAGE_SCOPE_V14_N12, []), 'dump').kind, 'dump');
  for (const [scope, mc] of [[p.STORAGE_SCOPE_V14_N9, '8'], [p.STORAGE_SCOPE_V14_N7, '8'], [p.STORAGE_SCOPE_V14_N6, '8'], [p.STORAGE_SCOPE_V14_N8, '4'], [p.STORAGE_SCOPE_V14_N4, '4']])
    assert.equal(p.parseConfigurationExport(dump(scope, [], mc), 'dump').kind, 'dump', 'pre-N12 export ' + scope);
  for (const scope of [p.STORAGE_SCOPE_V14_N9, p.STORAGE_SCOPE_V14_N7])
    for (const line of all) assert.throws(() => p.parseConfigurationExport(dump(scope, [line]), 'dump'), /PID extras|Unsupported export command/, 'without token: ' + line);
  for (const bad of ['set pid_roll_f 0.03', 'set pid_pitch_f -0.01', 'set pid_yaw_f nan', 'set tpa_rate 76', 'set tpa_rate 01', 'set tpa_breakpoint 19', 'set tpa_breakpoint 96', 'set iterm_relax 01', 'set iterm_relax 2', 'set iterm_relax_cutoff_hz 4', 'set iterm_relax_cutoff_hz 51', 'set tpa_rate', 'set iterm_relax 1 0'])
    assert.throws(() => p.parseConfigurationExport(dump(p.STORAGE_SCOPE_V14_N12, [bad]), 'dump'), /PID extras|Unsupported export command|Invalid/, bad);
  assert.throws(() => p.parseConfigurationExport(dump(p.STORAGE_SCOPE_V14_N12.replace(',pid_extras', ''), all, '8', '13'), 'dump'), /./, 'schema 13 never carries N12 lines');
});

test('export: %.9g exponent feedforward lines import; dump with 0.00005 round-trips', () => {
  const cmds = ['set pid_roll_f 4.99999987e-05', 'set pid_pitch_f 9.99999975e-05', 'set pid_yaw_f 1e-2'];
  assert.equal(p.parseConfigurationExport(dump(p.STORAGE_SCOPE_V14_N12, cmds), 'dump').kind, 'dump');
  assert.equal(p.parseConfigurationExport(dump(p.STORAGE_SCOPE_V14_N12, ['set pid_yaw_f 5E-5']), 'dump').kind, 'dump');
  for (const bad of ['set pid_roll_f 3e-2', 'set pid_pitch_f 1e', 'set pid_yaw_f 1e-5e-2', 'set tpa_rate 3e1', 'set iterm_relax_cutoff_hz 1.5e1'])
    assert.throws(() => p.parseConfigurationExport(dump(p.STORAGE_SCOPE_V14_N12, [bad]), 'dump'), /PID extras|Unsupported export command|Invalid/, bad);
});

test('real BobFlightCliClient: all 21 N12 get/set commands pass the sendCommand allowlist; exponent feedforward round-trips', async () => {
  const factory = new p.MockTransportFactory();
  const client = new p.BobFlightCliClient(factory);
  await client.connect({ path: p.MOCK_PORT_PATH, transport: 'mock' });
  await new Promise((r) => setTimeout(r, 30));
  try {
    const st = await client.sendCommand('storage');
    assert.ok(st.includes('pid_extras'), st);
    let n = 0;
    for (const k of KEYS) { const g = await client.sendCommand('get ' + k); assert.ok(g.trim().startsWith(k + '='), g); n++; }
    const sets = { pid_roll_f: ['0.00005', '4.99999987e-05'], pid_pitch_f: ['4.99999987e-05', '4.99999987e-05'], pid_yaw_f: ['5E-5', '4.99999987e-05'], tpa_rate: ['30', '30'], tpa_breakpoint: ['50', '50'], iterm_relax: ['1', '1'], iterm_relax_cutoff_hz: ['20', '20'] };
    for (const k of KEYS) {
      const [v, e] = sets[k];
      const r = await client.sendCommand('set ' + k + ' ' + v);
      assert.equal(r.trim(), 'ok ' + k + '=' + e, k);
      n++;
      const g = await client.sendCommand('get ' + k);
      assert.equal(g.trim(), k + '=' + e, k);
      n++;
    }
    assert.equal(n, 21);
    const d = await client.sendCommand('dump all');
    assert.ok(d.includes('set pid_roll_f 4.99999987e-05'), d);
    assert.equal(p.parseConfigurationExport(d.replace(/\r\n/g, '\n'), 'dump').kind, 'dump', 'dump with exponent feedforward imports');
    await assert.rejects(client.sendCommand('set pid_roll_f 3e-2'), /unsupported CLI command/);
    await assert.rejects(client.sendCommand('set tpa_rate 3e1'), /unsupported CLI command/);
    await assert.rejects(client.sendCommand('set pid_roll_f 0.03'), /unsupported CLI command/);
  } finally {
    await client.disconnect();
  }
});

test('mock FW: defaults, strict set, armed/bench refusals, dump all lists 7, diff all only non-default', async () => {
  const m = new p.MockPidExtras();
  const expect = { pid_roll_f: '0', pid_pitch_f: '0', pid_yaw_f: '0', tpa_rate: '0', tpa_breakpoint: '65', iterm_relax: '0', iterm_relax_cutoff_hz: '15' };
  for (const k of KEYS) assert.equal(m.handle('get ' + k, false), k + '=' + expect[k] + '\r\n', k);
  assert.equal(m.handle('set pid_roll_f 0.01', false), 'ok pid_roll_f=0.00999999978\r\n');
  assert.equal(m.handle('set tpa_rate 30', false), 'ok tpa_rate=30\r\n');
  assert.equal(m.handle('set iterm_relax 1', false), 'ok iterm_relax=1\r\n');
  for (const bad of ['set pid_roll_f 0.03', 'set tpa_rate 76', 'set tpa_breakpoint 19', 'set iterm_relax 01', 'set iterm_relax 2', 'set iterm_relax -1', 'set iterm_relax 1.0', 'set iterm_relax_cutoff_hz 4'])
    assert.equal(m.handle(bad, false), 'set failed\r\n', bad);
  assert.equal(m.handle('set tpa_rate 40', true), 'set failed: armed\r\n');
  assert.equal(m.handle('set tpa_rate 40', false, true), 'set failed: finish motor tests/calibration first\r\n');
  assert.equal(m.handle('get tpa_rate', false), 'tpa_rate=30\r\n', 'refusals do not change the value');
  assert.equal(m.handle('get pid_roll_p', false), null);
  const ser = new p.MockSerial('mock://bobflight');
  await ser.open();
  const replies = [];
  ser.on('data', (d) => replies.push(String(d)));
  const run = async (cmd) => { replies.length = 0; ser.write(cmd + '\r\n'); await new Promise((r) => setTimeout(r, 20)); return replies.join(''); };
  const st = await run('storage');
  assert.ok(st.includes('scope: ' + p.STORAGE_SCOPE_V14_N12), st);
  let d = await run('dump all');
  for (const k of KEYS) assert.ok(d.includes('set ' + k + ' ' + expect[k] + '\r\n'), 'dump lists ' + k + ': ' + d);
  let df = await run('diff all');
  for (const k of KEYS) assert.ok(!df.includes('set ' + k + ' '), 'diff omits default ' + k);
  await run('set pid_roll_f 0.01'); await run('set tpa_rate 30'); await run('set iterm_relax 1');
  df = await run('diff all');
  assert.ok(df.includes('set pid_roll_f 0.00999999978\r\n') && df.includes('set tpa_rate 30\r\n') && df.includes('set iterm_relax 1\r\n'), df);
  assert.ok(!df.includes('set tpa_breakpoint ') && !df.includes('set pid_yaw_f ') && !df.includes('set iterm_relax_cutoff_hz '), df);
  d = await run('dump all');
  assert.equal(p.parseConfigurationExport(d.replace(/\r\n/g, '\n'), 'dump').kind, 'dump', 'mock dump imports');
  await run('defaults pid');
  assert.equal(await run('get tpa_rate'), 'tpa_rate=30\r\n', 'defaults pid leaves PID extras unchanged');
  ser.close();
});
runAll().catch((e) => { console.error(e); process.exitCode = 1; });
