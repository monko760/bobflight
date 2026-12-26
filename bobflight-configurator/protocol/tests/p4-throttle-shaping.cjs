/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/* P4 throttle shaping and limit protocol: scope token throttle_shaping (36th), five per-rate-profile keys,
 * enum throttle_limit_type off|scale|clip, CLI allowlist, export parser, six-profile dump/diff restore,
 * upfront planRestoreCommands refusal of P3 and P4 keys on older firmware, curve helper parity. */
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const p = { ...require('../dist'), ...require('../dist/storage-sim') };

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const P3 = p.STORAGE_SCOPE_V14_P3, P4 = p.STORAGE_SCOPE_V14_P4;
const KEYS = ['throttle_mid', 'throttle_expo', 'throttle_limit_type', 'throttle_limit_percent', 'throttle_boost'];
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

test('scope: 36 tokens, ends ,throttle_shaping; pre-P4 scopes stay accepted', () => {
  assert.equal(P4, P3 + ',throttle_shaping');
  assert.equal(p.STORAGE_SCOPE_V14, P4 + ',motor_output_limit');
  assert.equal(P4.split(',').length, 36);
  assert.equal(p.STORAGE_SCOPE_V14_ACCEPTED.length, 11);
  for (const s of p.STORAGE_SCOPE_V14_ACCEPTED) {
    assert.equal(p.parseStorage(storage(s)).scope, s);
    assert.equal(p.scopeHasThrottleShaping(s), s === P4 || s === p.STORAGE_SCOPE_V14_P5, s);
  }
  assert.equal(p.scopeHasThrottleShaping(undefined), false);
  assert.throws(() => p.parseStorage(storage(P4 + ',throttle_shaping')));
  assert.deepEqual(p.detectOlderFirmware(p.readVerifiedLiveStorage(storage(P3))).missingScopes, ['throttle_shaping', 'motor_output_limit']);
  assert.deepEqual(p.detectOlderFirmware(p.readVerifiedLiveStorage(storage(P4))).missingScopes, ['motor_output_limit']);
  assert.equal(p.detectOlderFirmware(p.readVerifiedLiveStorage(storage(p.STORAGE_SCOPE_V14_P5))), null);
});

test('keys: five P4 keys owned by rate_profile, defaults, bounds, enum tokens', () => {
  assert.deepEqual([...p.THROTTLE_SHAPING_KEYS], KEYS);
  assert.equal(p.RATE_PROFILE_KEYS.length, 14);
  for (const k of KEYS) assert.equal(p.profileSelectorFor(k), 'rate_profile', k);
  assert.deepEqual({ ...p.THROTTLE_SHAPING_DEFAULTS }, { throttle_mid: 50, throttle_expo: 0, throttle_limit_type: 'off', throttle_limit_percent: 100, throttle_boost: 0 });
  for (const v of ['off', 'scale', 'clip']) assert.equal(p.throttleShapingExportValueValid('throttle_limit_type', v), true, v);
  for (const v of ['0', '1', '2', 'OFF', 'none', 'clip ', '']) assert.equal(p.throttleShapingExportValueValid('throttle_limit_type', v), false, v);
  for (const [k, v] of [['throttle_mid', '0'], ['throttle_mid', '100'], ['throttle_expo', '0'], ['throttle_limit_percent', '25'], ['throttle_limit_percent', '100'], ['throttle_boost', '100']]) assert.equal(p.throttleShapingExportValueValid(k, v), true, k + ' ' + v);
  for (const [k, v] of [['throttle_mid', '101'], ['throttle_expo', '-1'], ['throttle_limit_percent', '24'], ['throttle_limit_percent', '101'], ['throttle_boost', '01'], ['throttle_mid', '50.0'], ['throttle_boost', '1e1'], ['throttle_mid', '+5']]) assert.equal(p.throttleShapingExportValueValid(k, v), false, k + ' ' + v);
});

test('allowlist predicate: valid get/set only, enum tokens only', () => {
  for (const k of KEYS) assert.equal(p.isThrottleShapingCliCommand('get ' + k), true, k);
  for (const c of ['set throttle_mid 40', 'set throttle_expo 80', 'set throttle_limit_type off', 'set throttle_limit_type scale', 'set throttle_limit_type clip', 'set throttle_limit_percent 25', 'set throttle_boost 0']) assert.equal(p.isThrottleShapingCliCommand(c), true, c);
  for (const c of ['set throttle_limit_type 1', 'set throttle_limit_type OFF', 'set throttle_limit_type none', 'set throttle_mid 101', 'set throttle_limit_percent 24', 'set throttle_boost 01', 'set throttle_expo 5.5', 'set throttle_mid', 'set throttle_mid 50 1', 'get throttle_mid 1', 'set throttle_midx 1']) assert.equal(p.isThrottleShapingCliCommand(c), false, c);
});

test('real client allowlist: P4 get/set reach the controller; malformed forms are rejected before the wire', async () => {
  await withClient({}, async (client, fw) => {
    for (const k of KEYS) assert.match((await client.sendCommand('get ' + k)).trim(), new RegExp('^' + k + '='));
    assert.equal(await getVal(client, 'throttle_limit_type'), 'off');
    assert.equal(await getVal(client, 'throttle_mid'), '50');
    for (const c of ['set throttle_mid 40', 'set throttle_expo 80', 'set throttle_limit_type clip', 'set throttle_limit_percent 60', 'set throttle_boost 50']) assert.match((await client.sendCommand(c)).trim(), /^ok /, c);
    assert.equal(await getVal(client, 'throttle_limit_type'), 'clip');
    const before = fw.log.length;
    for (const c of ['set throttle_limit_type 1', 'set throttle_limit_type none', 'set throttle_mid 101', 'set throttle_limit_percent 24', 'set throttle_boost 01', 'set throttle_expo 5.5', 'set throttle_mid 50 x'])
      await assert.rejects(async () => client.sendCommand(c), undefined, c);
    assert.equal(fw.log.length, before, 'nothing malformed reached the controller');
  });
});

test('mock firmware: per-rate-profile independence, armed/bench refusals, defaults rates', async () => {
  await withClient({}, async (client) => {
    const mid = { 1: '30', 2: '45', 3: '70' };
    const typ = { 1: 'scale', 2: 'clip', 3: 'off' };
    for (const n of [1, 2, 3]) { await ok(client, 'set rate_profile ' + n); await ok(client, 'set throttle_mid ' + mid[n]); await ok(client, 'set throttle_limit_type ' + typ[n]); await ok(client, 'set throttle_expo ' + (n * 10)); }
    for (const n of [3, 1, 2]) { await ok(client, 'set rate_profile ' + n); assert.equal(await getVal(client, 'throttle_mid'), mid[n]); assert.equal(await getVal(client, 'throttle_limit_type'), typ[n]); assert.equal(await getVal(client, 'throttle_expo'), String(n * 10)); }
    await ok(client, 'set rate_profile 1');
    const reply = await client.sendCommand('defaults rates');
    assert.match(reply, /defaults_end: rates/);
    assert.equal(await getVal(client, 'throttle_mid'), '50');
    assert.equal(await getVal(client, 'throttle_expo'), '0');
    assert.equal(await getVal(client, 'throttle_limit_type'), 'off');
    await ok(client, 'set rate_profile 2');
    assert.equal(await getVal(client, 'throttle_mid'), '45', 'defaults rates resets only the active rate profile');
  });
  const mock = new p.MockThrottleShaping();
  for (const k of KEYS) {
    assert.equal(mock.handle('set ' + k + ' ' + (k === 'throttle_limit_type' ? 'clip' : '40'), true).trim(), 'set failed: armed');
    assert.equal(mock.handle('set ' + k + ' ' + (k === 'throttle_limit_type' ? 'clip' : '40'), false, true).trim(), 'set failed: finish motor tests/calibration first');
  }
  assert.equal(mock.handle('set throttle_limit_type 2', false).trim(), 'set failed');
  assert.equal(mock.value('throttle_limit_type'), 0);
});

for (const kind of ['dump', 'diff']) test(kind + ' all: six profiles with P4 enum values restore on a clean controller', async () => {
  const mid = { 1: 30, 2: 45, 3: 70 };
  const typ = { 1: 'scale', 2: 'clip', 3: 'off' };
  let raw = '';
  await withClient({}, async (client) => {
    for (const n of [1, 2, 3]) { await ok(client, 'set rate_profile ' + n); await ok(client, 'set throttle_mid ' + mid[n]); await ok(client, 'set throttle_limit_type ' + typ[n]); await ok(client, 'set throttle_limit_percent ' + (40 + n * 10)); await ok(client, 'set throttle_boost ' + (n * 5)); }
    await ok(client, 'set rate_profile 2');
    raw = await client.sendCommand(kind + ' all');
  });
  assert.ok(raw.length < p.CONFIG_EXPORT_MAX_BYTES, String(raw.length));
  const lines = p.exportCommandLines(raw);
  if (kind === 'dump') for (const k of KEYS) assert.equal(lines.filter((l) => l.startsWith('set ' + k + ' ')).length, 3, k);
  assert.match(raw, /set throttle_limit_type scale/);
  assert.match(raw, /set throttle_limit_type clip/);
  assert.doesNotMatch(raw, /set throttle_limit_type [0-9]/);
  p.parseBackupFile(raw);
  await withClient({}, async (client) => {
    const parsed = p.parseBackupFile(raw);
    const plan = p.planRestoreCommands(parsed.commands, p.parseStorage(await client.sendCommand('storage')).scope);
    assert.equal(plan.refusal, null);
    for (const line of plan.commands) assert.doesNotMatch(await client.sendRaw(line), /failed|unknown/i, line);
    assert.equal((await client.sendCommand('get rate_profile')).trim(), 'rate_profile=2');
    for (const n of [1, 2, 3]) {
      await ok(client, 'set rate_profile ' + n);
      assert.equal(await getVal(client, 'throttle_mid'), String(mid[n]), 'profile ' + n);
      assert.equal(await getVal(client, 'throttle_limit_type'), typ[n], 'profile ' + n);
      assert.equal(await getVal(client, 'throttle_limit_percent'), String(40 + n * 10));
      assert.equal(await getVal(client, 'throttle_boost'), String(n * 5));
    }
  });
});

test('export parser: P4 lines need the throttle_shaping scope; enum tokens accepted, numbers and junk rejected', () => {
  const good = ['set rate_profile 1', 'set throttle_mid 40', 'set throttle_expo 80', 'set throttle_limit_type scale', 'set throttle_limit_percent 60', 'set throttle_boost 10', 'set rate_profile 2', 'set throttle_limit_type clip', 'set rate_profile 1'];
  assert.doesNotThrow(() => p.parseConfigurationExport(exported('dump', P4, good), 'dump'));
  assert.throws(() => p.parseConfigurationExport(exported('dump', P3, good), 'dump'), /throttle shaping/);
  for (const bad of ['set throttle_limit_type 1', 'set throttle_limit_type OFF', 'set throttle_limit_type none', 'set throttle_mid 101', 'set throttle_limit_percent 24', 'set throttle_boost 01', 'set throttle_expo 5.5', 'set throttle_midx 1', 'set throttle_mid 40 1'])
    assert.throws(() => p.parseConfigurationExport(exported('dump', P4, [bad]), 'dump'), bad);
  assert.throws(() => p.parseConfigurationExport(exported('dump', P4, ['set rate_profile 2', 'set throttle_mid 40', 'set throttle_mid 41']), 'dump'), /Duplicate/);
});

test('planRestoreCommands refuses P4 keys up front on firmware without throttle_shaping', () => {
  const cmds = ['set rate_max_roll 700', 'set throttle_mid 40', 'set throttle_limit_type clip'];
  const refused = p.planRestoreCommands(cmds, P3);
  assert.equal(refused.refusal, p.RESTORE_NEEDS_THROTTLE_SHAPING_TEXT);
  assert.match(refused.refusal, /Nothing was sent/);
  assert.equal(p.planRestoreCommands(cmds, P4).refusal, null);
  assert.equal(p.planRestoreCommands(['set rate_max_roll 700'], P3).refusal, null);
});

test('planRestoreCommands refuses P3 keys up front on firmware without antigravity_dmin', () => {
  const cmds = ['set pid_roll_p 40', 'set antigravity_gain 2', 'set d_min_roll 0.01'];
  const refused = p.planRestoreCommands(cmds, p.STORAGE_SCOPE_V14_P2);
  assert.equal(refused.refusal, p.RESTORE_NEEDS_ANTIGRAVITY_DMIN_TEXT);
  assert.match(refused.refusal, /Nothing was sent/);
  assert.equal(p.planRestoreCommands(cmds, P3).refusal, null);
  assert.equal(p.planRestoreCommands(cmds, P4).refusal, null);
});

test('pre-P4 simulator: P4 keys are unknown and exports carry none', async () => {
  await withClient({ scope: P3 }, async (client) => {
    for (const k of KEYS) assert.doesNotMatch(await client.sendRaw('get ' + k), new RegExp('^' + k + '='));
    const raw = await client.sendCommand('dump all');
    assert.equal(p.exportCommandLines(raw).filter((l) => /^set throttle_/.test(l)).length, 0);
    assert.ok(raw.includes('# scope: ' + P3));
  });
});

test('curve: identity, endpoints, monotonicity, limits, and firmware parity', () => {
  for (let i = 0; i <= 20; i++) assert.equal(p.shapeThrottle(i / 20, 50, 0), i / 20);
  assert.equal(p.shapeThrottle(0, 20, 100), 0);
  assert.equal(p.shapeThrottle(1, 20, 100), 1);
  let nonmono = 0, samples = 0;
  for (let mid = 0; mid <= 100; mid += 5) for (let expo = 0; expo <= 100; expo += 5) {
    let prev = -1;
    for (let i = 0; i <= 200; i++) {
      const y = p.shapeThrottle(i / 200, mid, expo);
      samples++;
      if (!(y >= prev)) nonmono++;
      prev = y;
    }
    assert.equal(p.shapeThrottle(0, mid, expo), 0);
    assert.equal(p.shapeThrottle(1, mid, expo), 1);
  }
  assert.equal(nonmono, 0, 'non-monotonic samples ' + nonmono + ' of ' + samples);
  const flat = p.shapeThrottle(0.51, 50, 80) - p.shapeThrottle(0.49, 50, 80);
  const lin = p.shapeThrottle(0.51, 50, 0) - p.shapeThrottle(0.49, 50, 0);
  assert.ok(flat < lin * 0.5, 'expo flattens around mid');
  const base = { throttle_mid: 50, throttle_expo: 0, throttle_limit_percent: 60 };
  assert.equal(p.evaluateThrottleCurve(1, { ...base, throttle_limit_type: 'off' }), 1);
  assert.ok(Math.abs(p.evaluateThrottleCurve(1, { ...base, throttle_limit_type: 'scale' }) - 0.6) < 1e-6);
  assert.ok(Math.abs(p.evaluateThrottleCurve(1, { ...base, throttle_limit_type: 'clip' }) - 0.6) < 1e-6);
  assert.ok(Math.abs(p.evaluateThrottleCurve(0.5, { ...base, throttle_limit_type: 'scale' }) - 0.3) < 1e-6);
  assert.equal(p.evaluateThrottleCurve(0.5, { ...base, throttle_limit_type: 'clip' }), 0.5);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p4curve-'));
  const src = path.join(dir, 'curve.c');
  const bin = path.join(dir, 'curve');
  fs.writeFileSync(src, [
    '#include <stdio.h>',
    '#include "flight/throttle_shaping.h"',
    'unsigned config_rate_profile(void){return 1u;}',
    'unsigned config_throttle_mid(void){return 50u;}',
    'unsigned config_throttle_expo(void){return 0u;}',
    'unsigned config_throttle_limit_type(void){return 0u;}',
    'unsigned config_throttle_limit_percent(void){return 100u;}',
    'unsigned config_throttle_boost(void){return 0u;}',
    'int main(void){',
    '  for (unsigned mid=0; mid<=100; mid+=10) for (unsigned expo=0; expo<=100; expo+=10) for (int i=0;i<=20;i++){',
    '    float t=i/20.f; printf("%.9g\\n", throttle_shape_curve(t, mid, expo));',
    '  }',
    '  return 0;',
    '}',
    '',
  ].join('\n'));
  const fw = path.resolve(__dirname, '../../../bobflight-firmware/src');
  execFileSync('cc', ['-std=c11', '-I', fw, '-o', bin, src, '-lm']);
  const got = execFileSync(bin, { encoding: 'utf8' }).trim().split(/\n/).map(Number);
  let i = 0, worst = 0;
  for (let mid = 0; mid <= 100; mid += 10) for (let expo = 0; expo <= 100; expo += 10) for (let k = 0; k <= 20; k++) {
    const js = p.shapeThrottle(k / 20, mid, expo);
    const d = Math.abs(js - got[i++]);
    if (d > worst) worst = d;
  }
  assert.equal(i, got.length);
  assert.ok(worst < 2e-6, 'curve parity worst delta ' + worst);
  console.log('curve parity worst delta ' + worst);
  fs.rmSync(dir, { recursive: true, force: true });
});

(async () => {
  for (const [name, fn] of tests) {
    try { await fn(); } catch (e) { console.error('FAIL ' + name); throw e; }
    console.log('PASS ' + name);
  }
  console.log('PASS P4 throttle shaping protocol: ' + tests.length + ' tests');
})().catch((e) => { console.error(e); process.exit(1); });
