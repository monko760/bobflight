/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/* P5 motor output limit protocol: scope token motor_output_limit (37th), one per-PID-profile key,
 * CLI allowlist, export parser, six-profile dump/diff restore, upfront planRestoreCommands refusal
 * of P5 keys on pre-P5 firmware. */
const assert = require('node:assert/strict');
const p = { ...require('../dist'), ...require('../dist/storage-sim') };

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const P4 = p.STORAGE_SCOPE_V14_P4, P5 = p.STORAGE_SCOPE_V14_P5;
const storage = (scope) => ['storage_api: 1', 'backend: flash', 'schema: 14', 'state: saved', 'dirty: 0', 'generation: 2', 'last_error: none', 'scope: ' + scope, 'armed: 0', 'bench_active: 0', 'calibration_active: 0', 'flight_enabled: 0', 'accel_cal_saved: no', 'stored_schema: 14', 'storage_end: 1', ''].join('\r\n');
const exported = (kind, scope, cmds = []) => ['# bobflight_config: 1', '# schema: 14', '# board: mock-board', '# firmware: 0.2.0', '# kind: ' + kind, '# mode_count: 8',
  '# scope: ' + scope, '# excludes: gyro_calibration', '# accel_calibrated: no', '# accel_bias: 0 0 0', '# accel_scale: 1 1 1',
  '# accel_storage: not-calibrated', '# calibration_restore: metadata-only-recalibrate-if-flash-lost', ...cmds, '# config_end: 1', ''].join('\n');

async function withClient(options, fn) {
  const fw = new p.MockStorageFirmware(options);
  const client = new p.BobFlightCliClient(new p.StorageSimTransportFactory(fw));
  await client.connect({ path: 'sim://bobflight-storage', transport: 'serial' });
  await new Promise((r) => setTimeout(r, 30));
  try { return await fn(client, fw); } finally { await client.disconnect(); }
}
const ok = async (client, line) => assert.match((await client.sendRaw(line)).trim(), /^ok /, line);
const getVal = async (client, k) => (await client.sendRaw('get ' + k)).trim().split('=')[1];

test('scope: 37 tokens, ends ,motor_output_limit; pre-P5 scopes stay accepted', () => {
  assert.equal(P5, P4 + ',motor_output_limit');
  assert.equal(p.STORAGE_SCOPE_V14, P5);
  assert.equal(P5.split(',').length, 37);
  assert.equal(p.STORAGE_SCOPE_V14_ACCEPTED.length, 11);
  for (const s of p.STORAGE_SCOPE_V14_ACCEPTED) {
    assert.equal(p.parseStorage(storage(s)).scope, s);
    assert.equal(p.scopeHasMotorOutputLimit(s), s === P5, s);
  }
  assert.equal(p.scopeHasMotorOutputLimit(undefined), false);
  assert.throws(() => p.parseStorage(storage(P5 + ',motor_output_limit')));
  assert.deepEqual(p.detectOlderFirmware(p.readVerifiedLiveStorage(storage(P4))).missingScopes, ['motor_output_limit']);
  assert.equal(p.detectOlderFirmware(p.readVerifiedLiveStorage(storage(P5))), null);
});

test('key: motor_output_limit owned by pid_profile, default 100, bounds 25..100', () => {
  assert.equal(p.MOTOR_OUTPUT_LIMIT_KEY, 'motor_output_limit');
  assert.equal(p.profileSelectorFor('motor_output_limit'), 'pid_profile');
  assert.equal(p.PID_PROFILE_KEYS.length, 25);
  assert.equal(p.PID_PROFILE_KEYS[p.PID_PROFILE_KEYS.length - 1], 'motor_output_limit');
  assert.equal(p.MOTOR_OUTPUT_LIMIT_DEFAULT, 100);
  assert.deepEqual({ ...p.MOTOR_OUTPUT_LIMIT_BOUNDS }, { min: 25, max: 100 });
  for (const v of ['25', '66', '100']) assert.equal(p.motorOutputLimitExportValueValid(v), true, v);
  for (const v of ['24', '101', '0', '01', '66.0', '6e1', '+66', '-66', ' 66', '66 ', '']) assert.equal(p.motorOutputLimitExportValueValid(v), false, v);
});

test('allowlist predicate and real client: valid get/set reach the controller; malformed forms never do', async () => {
  assert.equal(p.isMotorOutputLimitCliCommand('get motor_output_limit'), true);
  for (const c of ['set motor_output_limit 25', 'set motor_output_limit 66', 'set motor_output_limit 100']) assert.equal(p.isMotorOutputLimitCliCommand(c), true, c);
  for (const c of ['set motor_output_limit 24', 'set motor_output_limit 101', 'set motor_output_limit 66.5', 'set motor_output_limit 066', 'set motor_output_limit', 'set motor_output_limit 66 1', 'get motor_output_limit 1', 'set motor_output_limitx 66']) assert.equal(p.isMotorOutputLimitCliCommand(c), false, c);
  await withClient({}, async (client, fw) => {
    assert.equal(await getVal(client, 'motor_output_limit'), '100');
    assert.match((await client.sendCommand('set motor_output_limit 66')).trim(), /^ok motor_output_limit=66$/);
    const before = fw.log.length;
    for (const c of ['set motor_output_limit 24', 'set motor_output_limit 101', 'set motor_output_limit 66.5', 'set motor_output_limit 066', 'set motor_output_limit 66 1'])
      await assert.rejects(async () => client.sendCommand(c), undefined, c);
    assert.equal(fw.log.length, before, 'nothing malformed reached the controller');
    assert.equal(await getVal(client, 'motor_output_limit'), '66');
  });
});

test('mock firmware: per-PID-profile independence, armed/bench refusals, defaults pid', async () => {
  await withClient({}, async (client) => {
    const lim = { 1: '100', 2: '66', 3: '40' };
    for (const n of [1, 2, 3]) { await ok(client, 'set pid_profile ' + n); await ok(client, 'set motor_output_limit ' + lim[n]); }
    for (const n of [3, 1, 2]) { await ok(client, 'set pid_profile ' + n); assert.equal(await getVal(client, 'motor_output_limit'), lim[n], 'profile ' + n); }
    await ok(client, 'set pid_profile 2');
    assert.match(await client.sendCommand('defaults pid'), /defaults_end: pid/);
    assert.equal(await getVal(client, 'motor_output_limit'), '66', 'defaults pid leaves the Motors tab limit alone');
    await ok(client, 'set pid_profile 3');
    assert.equal(await getVal(client, 'motor_output_limit'), '40', 'other PID profiles keep their value');
  });
  const mock = new p.MockMotorOutputLimit();
  assert.equal(mock.handle('set motor_output_limit 50', true).trim(), 'set failed: armed');
  assert.equal(mock.handle('set motor_output_limit 50', false, true).trim(), 'set failed: finish motor tests/calibration first');
  assert.equal(mock.value(), 100);
  assert.equal(mock.handle('set motor_output_limit 24', false).trim(), 'set failed');
  assert.equal(mock.value(), 100);
});

for (const kind of ['dump', 'diff']) test(kind + ' all: PID profiles with distinct motor_output_limit restore on a clean controller', async () => {
  const lim = { 1: 90, 2: 66, 3: 40 };
  let raw = '';
  await withClient({}, async (client) => {
    for (const n of [1, 2, 3]) { await ok(client, 'set pid_profile ' + n); await ok(client, 'set motor_output_limit ' + lim[n]); }
    await ok(client, 'set pid_profile 2');
    raw = await client.sendCommand(kind + ' all');
  });
  assert.ok(raw.length < p.CONFIG_EXPORT_MAX_BYTES, String(raw.length));
  const lines = p.exportCommandLines(raw);
  if (kind === 'dump') assert.equal(lines.filter((l) => l.startsWith('set motor_output_limit ')).length, 3);
  p.parseBackupFile(raw);
  await withClient({}, async (client) => {
    const parsed = p.parseBackupFile(raw);
    const plan = p.planRestoreCommands(parsed.commands, p.parseStorage(await client.sendCommand('storage')).scope);
    assert.equal(plan.refusal, null);
    for (const line of plan.commands) assert.doesNotMatch(await client.sendRaw(line), /failed|unknown/i, line);
    assert.equal((await client.sendCommand('get pid_profile')).trim(), 'pid_profile=2');
    for (const n of [1, 2, 3]) {
      await ok(client, 'set pid_profile ' + n);
      assert.equal(await getVal(client, 'motor_output_limit'), String(lim[n]), 'profile ' + n);
    }
  });
});

test('export parser: motor_output_limit needs the motor_output_limit scope; bad values rejected', () => {
  const good = ['set pid_profile 1', 'set motor_output_limit 90', 'set pid_profile 2', 'set motor_output_limit 66', 'set pid_profile 1'];
  assert.doesNotThrow(() => p.parseConfigurationExport(exported('dump', P5, good), 'dump'));
  assert.throws(() => p.parseConfigurationExport(exported('dump', P4, good), 'dump'), /motor output limit/);
  for (const bad of ['set motor_output_limit 24', 'set motor_output_limit 101', 'set motor_output_limit 66.0', 'set motor_output_limit 066', 'set motor_output_limitx 66', 'set motor_output_limit 66 1'])
    assert.throws(() => p.parseConfigurationExport(exported('dump', P5, [bad]), 'dump'), bad);
});

test('planRestoreCommands refuses P5 keys up front on firmware without motor_output_limit', () => {
  const cmds = ['set pid_roll_p 40', 'set motor_output_limit 66'];
  for (const older of [P4, p.STORAGE_SCOPE_V14_P3, p.STORAGE_SCOPE_V14_P2]) {
    const refused = p.planRestoreCommands(cmds, older);
    assert.equal(refused.refusal, p.RESTORE_NEEDS_MOTOR_OUTPUT_LIMIT_TEXT, older);
    assert.match(refused.refusal, /Nothing was sent/);
  }
  assert.equal(p.planRestoreCommands(cmds, P5).refusal, null);
  assert.equal(p.planRestoreCommands(['set pid_roll_p 40'], P4).refusal, null);
  /* P4 and P3 keys are still refused up front on their own older firmware. */
  assert.equal(p.planRestoreCommands(['set throttle_mid 40'], p.STORAGE_SCOPE_V14_P3).refusal, p.RESTORE_NEEDS_THROTTLE_SHAPING_TEXT);
  assert.equal(p.planRestoreCommands(['set antigravity_gain 2'], p.STORAGE_SCOPE_V14_P2).refusal, p.RESTORE_NEEDS_ANTIGRAVITY_DMIN_TEXT);
});

test('pre-P5 simulator: motor_output_limit is unknown and exports carry none', async () => {
  await withClient({ scope: P4 }, async (client) => {
    assert.doesNotMatch(await client.sendRaw('get motor_output_limit'), /^motor_output_limit=/);
    const raw = await client.sendCommand('dump all');
    assert.equal(p.exportCommandLines(raw).filter((l) => /^set motor_output_limit /.test(l)).length, 0);
    assert.ok(raw.includes('# scope: ' + P4));
  });
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log('PASS ' + name); }
    catch (e) { failed++; console.log('FAIL ' + name); console.log(e && e.stack || e); }
  }
  console.log((tests.length - failed) + '/' + tests.length + ' passed');
  if (failed) process.exit(1);
})();
