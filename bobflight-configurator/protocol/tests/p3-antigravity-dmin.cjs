/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/* P3 Anti-Gravity and D-Min protocol: scope token antigravity_dmin (35th), seven per-PID-profile keys,
 * CLI allowlist through the real BobFlightCliClient, fail-closed export parser (scientific notation),
 * per-profile independence, six-profile dump/diff restore round trip, pre-P3 firmware. */
const assert = require('node:assert/strict');
const p = { ...require('../dist'), ...require('../dist/storage-sim') };

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const P2 = p.STORAGE_SCOPE_V14_P2, P3 = p.STORAGE_SCOPE_V14_P3;
const KEYS = ['antigravity_gain', 'antigravity_cutoff_hz', 'd_min_roll', 'd_min_pitch', 'd_min_yaw', 'd_min_gain', 'd_min_advance'];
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
const getNum = async (client, k) => Number((await client.sendRaw('get ' + k)).trim().split('=')[1]);

test('scope: 35 tokens, ends ,antigravity_dmin; pre-P3 scopes stay accepted', () => {
  assert.equal(P3, P2 + ',antigravity_dmin');
  assert.equal(p.STORAGE_SCOPE_V14, P3 + ',throttle_shaping,motor_output_limit');
  assert.equal(P3.split(',').length, 35);
  assert.equal(p.STORAGE_SCOPE_V14_ACCEPTED.length, 11);
  for (const s of p.STORAGE_SCOPE_V14_ACCEPTED) { assert.equal(p.parseStorage(storage(s)).scope, s); assert.equal(p.scopeHasAntigravityDmin(s), s === P3 || s === p.STORAGE_SCOPE_V14_P4 || s === p.STORAGE_SCOPE_V14_P5, s); }
  assert.equal(p.scopeHasAntigravityDmin(undefined), false);
  assert.throws(() => p.parseStorage(storage(P3 + ',antigravity_dmin')));
  assert.deepEqual(p.detectOlderFirmware(p.readVerifiedLiveStorage(storage(P2))).missingScopes, ['antigravity_dmin', 'throttle_shaping', 'motor_output_limit']);
  assert.deepEqual(p.detectOlderFirmware(p.readVerifiedLiveStorage(storage(P3))).missingScopes, ['throttle_shaping', 'motor_output_limit']);
});

test('keys: seven P3 keys, all owned by pid_profile, defaults and bounds', () => {
  assert.deepEqual([...p.ANTIGRAVITY_DMIN_KEYS], KEYS);
  assert.equal(p.PID_PROFILE_KEYS.length, 25);
  for (const k of KEYS) assert.equal(p.profileSelectorFor(k), 'pid_profile', k);
  assert.deepEqual({ ...p.ANTIGRAVITY_DMIN_DEFAULTS }, { antigravity_gain: 1, antigravity_cutoff_hz: 5, d_min_roll: 0, d_min_pitch: 0, d_min_yaw: 0, d_min_gain: 37, d_min_advance: 20 });
  for (const [k, v] of [['antigravity_gain', 1], ['antigravity_gain', 10], ['antigravity_cutoff_hz', 50], ['d_min_roll', 0.05], ['d_min_yaw', 5e-5], ['d_min_gain', 0], ['d_min_advance', 200]]) assert.equal(p.validateAntigravityDminValue(k, v), true, k + ' ' + v);
  for (const [k, v] of [['antigravity_gain', 0.99], ['antigravity_gain', 10.01], ['antigravity_cutoff_hz', 0], ['antigravity_cutoff_hz', 51], ['antigravity_cutoff_hz', 5.5], ['d_min_pitch', -0.001], ['d_min_pitch', 0.0501], ['d_min_gain', 101], ['d_min_gain', 1.5], ['d_min_advance', 201], ['d_min_roll', NaN], ['d_min_roll', Infinity]]) assert.equal(p.validateAntigravityDminValue(k, v), false, k + ' ' + v);
});

test('allowlist predicate: valid get/set only, scientific notation for floats', () => {
  for (const k of KEYS) assert.equal(p.isAntigravityDminCliCommand('get ' + k), true, k);
  for (const c of ['set antigravity_gain 1.5', 'set antigravity_gain 1e1', 'set d_min_roll 5e-05', 'set d_min_pitch 0.00005', 'set d_min_yaw .01', 'set antigravity_cutoff_hz 5', 'set d_min_gain 37', 'set d_min_advance 200']) assert.equal(p.isAntigravityDminCliCommand(c), true, c);
  for (const c of ['set antigravity_gain 0.5', 'set antigravity_gain +1', 'set antigravity_gain -1', 'set antigravity_gain nan', 'set antigravity_gain inf', 'set antigravity_gain 01', 'set antigravity_gain 0x1',
    'set antigravity_cutoff_hz 5.0', 'set antigravity_cutoff_hz 1e1', 'set d_min_gain 101', 'set d_min_advance 20.5', 'set d_min_roll 0.06', 'set d_min_roll', 'set d_min_roll 0.01 2',
    'get d_min_roll 1', 'SET d_min_roll 0.01', 'set d_min_rollx 0.01', 'get antigravity']) assert.equal(p.isAntigravityDminCliCommand(c), false, c);
});

test('real client allowlist: P3 get/set reach the controller; malformed forms are rejected before the wire', async () => {
  await withClient({}, async (client, fw) => {
    for (const k of KEYS) assert.match((await client.sendCommand('get ' + k)).trim(), new RegExp('^' + k + '='));
    for (const c of ['set antigravity_gain 2.5', 'set d_min_roll 5e-05', 'set d_min_pitch 0.00005', 'set antigravity_cutoff_hz 7', 'set d_min_gain 40', 'set d_min_advance 30']) assert.match((await client.sendCommand(c)).trim(), /^ok /, c);
    assert.equal(await getNum(client, 'antigravity_gain'), 2.5);
    assert.ok(Math.abs(await getNum(client, 'd_min_roll') - 5e-5) < 1e-10);
    const before = fw.log.length;
    for (const c of ['set antigravity_gain 0.5', 'set antigravity_gain 11', 'set antigravity_gain nan', 'set antigravity_cutoff_hz 5.5', 'set d_min_gain 101', 'set d_min_advance -1', 'set d_min_yaw 0.051', 'set d_min_roll 1e-3 x', 'get d_min_roll 1'])
      await assert.rejects(async () => client.sendCommand(c), undefined, c);
    assert.equal(fw.log.length, before, 'nothing malformed reached the controller');
  });
});

test('mock firmware: per-PID-profile independence, armed/bench refusals, defaults', async () => {
  await withClient({}, async (client) => {
    const vals = { 1: '1.5', 2: '2.25', 3: '3' };
    for (const n of [1, 2, 3]) { await ok(client, 'set pid_profile ' + n); await ok(client, 'set antigravity_gain ' + vals[n]); await ok(client, 'set d_min_yaw ' + (n * 0.01)); }
    for (const n of [3, 1, 2]) { await ok(client, 'set pid_profile ' + n); assert.equal(await getNum(client, 'antigravity_gain'), Number(vals[n])); assert.ok(Math.abs(await getNum(client, 'd_min_yaw') - n * 0.01) < 1e-9); }
    await ok(client, 'set pid_profile 1');
    assert.equal(await getNum(client, 'antigravity_cutoff_hz'), 5);
    assert.equal(await getNum(client, 'd_min_gain'), 37);
    assert.equal(await getNum(client, 'd_min_advance'), 20);
  });
  const mock = new p.MockAntigravityDmin();
  for (const k of KEYS) {
    assert.equal(mock.handle('set ' + k + ' 1', true).trim(), 'set failed: armed');
    assert.equal(mock.handle('set ' + k + ' 1', false, true).trim(), 'set failed: finish motor tests/calibration first');
    assert.match(mock.handle('get ' + k, true, true), new RegExp('^' + k + '='));
  }
  assert.equal(mock.handle('set d_min_roll 0.06', false).trim(), 'set failed');
  assert.equal(mock.handle('set gyro_lpf_hz 100', false), null);
});

for (const kind of ['dump', 'diff']) test(kind + ' all: six profiles with P3 values restore on a clean controller', async () => {
  const gain = { 1: 1.5, 2: 2.25, 3: 3 }, dmin = { 1: 0.015625, 2: 5e-5, 3: 0.046875 };
  let raw = '';
  await withClient({}, async (client) => {
    for (const n of [1, 2, 3]) { await ok(client, 'set pid_profile ' + n); await ok(client, 'set antigravity_gain ' + gain[n]); await ok(client, 'set d_min_roll ' + dmin[n]); await ok(client, 'set d_min_advance ' + (20 * n)); }
    await ok(client, 'set pid_profile 2');
    raw = await client.sendCommand(kind + ' all');
  });
  assert.ok(raw.length < p.CONFIG_EXPORT_MAX_BYTES, raw.length);
  const lines = p.exportCommandLines(raw);
  if (kind === 'dump') for (const k of KEYS) assert.equal(lines.filter((l) => l.startsWith('set ' + k + ' ')).length, 3, k);
  assert.match(raw, /set d_min_roll 4\.99999987e-05/, 'scientific notation spelling');
  p.parseBackupFile(raw);
  await withClient({}, async (client) => {
    const parsed = p.parseBackupFile(raw);
    const plan = p.planRestoreCommands(parsed.commands, p.parseStorage(await client.sendCommand('storage')).scope);
    assert.equal(plan.refusal, null);
    for (const line of plan.commands) assert.doesNotMatch(await client.sendRaw(line), /failed|unknown/i, line);
    assert.equal((await client.sendCommand('get pid_profile')).trim(), 'pid_profile=2');
    for (const n of [1, 2, 3]) {
      await ok(client, 'set pid_profile ' + n);
      assert.equal(await getNum(client, 'antigravity_gain'), gain[n], 'profile ' + n);
      assert.ok(Math.abs(await getNum(client, 'd_min_roll') - dmin[n]) < 1e-10, 'profile ' + n);
      assert.equal(await getNum(client, 'd_min_advance'), 20 * n);
    }
  });
});

test('export parser: P3 lines need the antigravity_dmin scope and valid values', () => {
  const good = ['set pid_profile 1', 'set antigravity_gain 1.5', 'set d_min_roll 5e-05', 'set d_min_advance 20', 'set pid_profile 2', 'set antigravity_gain 2', 'set pid_profile 1'];
  assert.doesNotThrow(() => p.parseConfigurationExport(exported('dump', P3, good), 'dump'));
  assert.throws(() => p.parseConfigurationExport(exported('dump', P2, good), 'dump'), /Anti-Gravity/);
  for (const bad of ['set antigravity_gain 0.5', 'set antigravity_gain nan', 'set d_min_roll 0.06', 'set d_min_gain 37.5', 'set d_min_advance 201', 'set antigravity_cutoff_hz 0', 'set d_min_rollx 0.01'])
    assert.throws(() => p.parseConfigurationExport(exported('dump', P3, [bad]), 'dump'), bad);
  assert.throws(() => p.parseConfigurationExport(exported('dump', P3, ['set pid_profile 2', 'set d_min_roll 0.01', 'set d_min_roll 0.02']), 'dump'), /Duplicate/);
});

test('pre-P3 simulator: P3 keys are unknown and exports carry none', async () => {
  await withClient({ scope: P2 }, async (client) => {
    for (const k of KEYS) assert.doesNotMatch(await client.sendRaw('get ' + k), new RegExp('^' + k + '='));
    const raw = await client.sendCommand('dump all');
    assert.equal(p.exportCommandLines(raw).filter((l) => /^set (?:antigravity_|d_min_)/.test(l)).length, 0);
    assert.ok(raw.includes('# scope: ' + P2));
  });
});

(async () => {
  for (const [name, fn] of tests) {
    try { await fn(); } catch (e) { console.error('FAIL ' + name); throw e; }
    console.log('PASS ' + name);
  }
  console.log('PASS P3 Anti-Gravity/D-Min protocol: ' + tests.length + ' tests');
})().catch((e) => { console.error(e); process.exit(1); });
