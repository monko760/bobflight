/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/* P2 PID and rate profiles protocol: scope token profiles (34th), CLI allowlist through the real
 * BobFlightCliClient, fail-closed export parser, six-profile backup/restore/diff round trip,
 * restore planning for older backups and older firmware. */
const assert = require('node:assert/strict');
const p = { ...require('../dist'), ...require('../dist/storage-sim') };

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const N12 = p.STORAGE_SCOPE_V14_N12, P2 = p.STORAGE_SCOPE_V14_P2;
const storage = (scope) => ['storage_api: 1', 'backend: flash', 'schema: 14', 'state: saved', 'dirty: 0', 'generation: 2', 'last_error: none', 'scope: ' + scope, 'armed: 0', 'bench_active: 0', 'calibration_active: 0', 'flight_enabled: 0', 'accel_cal_saved: no', 'stored_schema: 14', 'storage_end: 1', ''].join('\r\n');
const exported = (kind, scope, cmds = [], schema = '14') => ['# bobflight_config: 1', '# schema: ' + schema, '# board: mock-board', '# firmware: 0.2.0', '# kind: ' + kind, '# mode_count: 8',
  '# scope: ' + scope, '# excludes: gyro_calibration', '# accel_calibrated: no', '# accel_bias: 0 0 0', '# accel_scale: 1 1 1',
  '# accel_storage: not-calibrated', '# calibration_restore: metadata-only-recalibrate-if-flash-lost', ...cmds, '# config_end: 1', ''].join('\n');
const parses = (cmds, scope = P2, kind = 'dump') => p.parseConfigurationExport(exported(kind, scope, cmds), kind);

/** The real client over the simulated controller; `fw.log` holds every line that reached the wire. */
async function withClient(options, fn) {
  const fw = new p.MockStorageFirmware(options);
  const client = new p.BobFlightCliClient(new p.StorageSimTransportFactory(fw));
  await client.connect({ path: 'sim://bobflight-storage', transport: 'serial' });
  await new Promise((r) => setTimeout(r, 30)); // the boot banner is printed after connect
  try { return await fn(client, fw); } finally { await client.disconnect(); }
}
/** One settings line on the path a backup restore uses. */
const ok = async (client, line) => assert.match((await client.sendRaw(line)).trim(), /^ok /, line);

test('scope: 34 tokens, ends ,profiles; pre-P2 scopes stay accepted and are flagged as older firmware', () => {
  assert.equal(p.STORAGE_SCOPE_V14, P2 + ',antigravity_dmin,throttle_shaping,motor_output_limit');
  assert.equal(P2, N12 + ',profiles');
  assert.equal(P2.split(',').length, 34);
  for (const s of p.STORAGE_SCOPE_V14_ACCEPTED) { assert.equal(p.parseStorage(storage(s)).scope, s); assert.equal(p.scopeHasProfiles(s), s === P2 || s === p.STORAGE_SCOPE_V14_P3 || s === p.STORAGE_SCOPE_V14_P4 || s === p.STORAGE_SCOPE_V14_P5); }
  assert.throws(() => p.parseStorage(storage(P2 + ',profiles')));
  assert.throws(() => p.parseStorage(storage(N12 + ',profile')));
  assert.equal(p.scopeHasProfiles(undefined), false);
  assert.deepEqual(p.detectOlderFirmware(p.readVerifiedLiveStorage(storage(N12))).missingScopes, ['profiles', 'antigravity_dmin', 'throttle_shaping', 'motor_output_limit']);
  assert.deepEqual(p.detectOlderFirmware(p.readVerifiedLiveStorage(storage(P2))).missingScopes, ['antigravity_dmin', 'throttle_shaping', 'motor_output_limit']);
});

test('profile contents: 17 PID keys, 9 rate keys, everything else shared', () => {
  assert.equal(p.PID_PROFILE_KEYS.length, 25); /* 17 P2 keys + 7 P3 Anti-Gravity/D-Min keys */
  assert.equal(p.RATE_PROFILE_KEYS.length, 14);
  for (const k of ['dterm_lpf_hz', 'pid_yaw_f', 'tpa_rate', 'tpa_breakpoint', 'iterm_relax', 'iterm_relax_cutoff_hz']) assert.equal(p.profileSelectorFor(k), 'pid_profile', k);
  for (const k of p.RATE_PROFILE_KEYS) assert.equal(p.profileSelectorFor(k), 'rate_profile', k);
  for (const k of ['gyro_lpf_hz', 'min_throttle', 'airmode', 'angle_strength', 'pid_profile', 'pid_i_limit']) assert.equal(p.profileSelectorFor(k), null, k);
});

test('replies: only this selector, this verb and 1|2|3 count as confirmation', () => {
  assert.equal(p.parseProfileReply('pid_profile=2\r\n', 'pid_profile', 'get'), 2);
  assert.equal(p.parseProfileReply('ok rate_profile=3\r\n', 'rate_profile', 'set'), 3);
  for (const [raw, verb] of [['ok pid_profile=2', 'get'], ['pid_profile=2', 'set'], ['rate_profile=2', 'get'], ['pid_profile=0', 'get'], ['pid_profile=4', 'get'], ['pid_profile=2.0', 'get'],
    ['pid_profile=2 x', 'get'], ['set failed: armed', 'set'], ['unknown key', 'get'], ['', 'set']]) assert.equal(p.parseProfileReply(raw, 'pid_profile', verb), null, raw + ' ' + verb);
});

test('real client allowlist: six sets and two gets pass; every malformed form is rejected before the wire', async () => {
  await withClient({}, async (client, fw) => {
    for (const key of p.PROFILE_SELECTORS) {
      for (const n of [2, 3, 1]) {
        assert.equal(p.parseProfileReply(await client.sendCommand(`set ${key} ${n}`), key, 'set'), n);
        assert.equal(p.parseProfileReply(await client.sendCommand('get ' + key), key, 'get'), n);
      }
      const before = fw.log.length;
      for (const v of ['0', '4', '-1', '+1', '1.0', '2.5', '1e0', '01', '0x1', '1 ', ' 1', '1 2', '1x', 'one', 'nan', '', '1\nsave', '1\r'])
        await assert.rejects(async () => client.sendCommand(`set ${key} ${v}`), undefined, JSON.stringify(v));
      for (const line of [`get ${key} 1`, `get ${key}s`, `set ${key}`, `SET ${key} 1`]) await assert.rejects(async () => client.sendCommand(line), undefined, line);
      assert.equal(fw.log.length, before, 'nothing malformed reached the controller');
    }
  });
});

test('armed and motor bench: the switch is refused, nothing changes', async () => {
  await withClient({ mock: { armCli: 'old-fc', gyroHealthy: true, armSwitchOn: true } }, async (client) => {
    const before = await client.getAllSettings();
    await client.sendCommand('arm');
    assert.match(await client.sendCommand('status'), /arm: armed/);
    for (const key of p.PROFILE_SELECTORS) {
      const reply = await client.sendCommand(`set ${key} 2`);
      assert.equal(reply.trim(), 'set failed: armed');
      assert.equal(p.parseProfileReply(reply, key, 'set'), null);
      assert.equal((await client.sendCommand('get ' + key)).trim(), key + '=1');
    }
    assert.deepEqual(await client.getAllSettings(), before);
  });
  const written = [];
  const mock = new p.MockProfiles({ read: () => 1, write: (k) => written.push(k), defaultValue: () => 2, format: (_k, v) => String(v) });
  for (const key of p.PROFILE_SELECTORS) {
    // The gate answers before the value is looked at.
    for (const v of ['2', '9', '']) {
      assert.equal(mock.handle(`set ${key} ${v}`, false, true).trim(), 'set failed: finish motor tests/calibration first');
      assert.equal(mock.handle(`set ${key} ${v}`, true).trim(), 'set failed: armed');
    }
    assert.equal(mock.handle('get ' + key, true, true).trim(), key + '=1');
  }
  assert.deepEqual(written, []);
});

/** A different value for every profile key; `n` also makes the profiles differ from each other. */
const tune = {
  pid_roll_p: [0.0021, 0.0032, 0.0043], dterm_lpf_hz: [110, 120, 130], pid_yaw_f: [0.004, 0.005, 0.006], tpa_rate: [10, 20, 30],
  tpa_breakpoint: [40, 50, 60], iterm_relax: [1, 0, 1], iterm_relax_cutoff_hz: [10, 20, 30],
  rate_max_roll: [610, 720, 830], rate_center_pitch: [110, 120, 130], rate_expo_yaw: [0.1, 0.2, 0.3],
};
async function tuneAll(client) {
  for (const n of [1, 2, 3]) {
    for (const key of p.PROFILE_SELECTORS) await ok(client, `set ${key} ${n}`);
    for (const [k, v] of Object.entries(tune)) await ok(client, `set ${k} ${v[n - 1]}`);
  }
}
async function checkAll(client) {
  for (const n of [3, 1, 2]) {
    for (const key of p.PROFILE_SELECTORS) await ok(client, `set ${key} ${n}`);
    for (const [k, v] of Object.entries(tune)) {
      const got = Number((await client.sendRaw('get ' + k)).trim().split('=')[1]);
      assert.ok(Math.abs(got - v[n - 1]) < 1e-6 * Math.max(1, v[n - 1]), `profile ${n} ${k}: ${got}`);
    }
  }
}

for (const kind of ['dump', 'diff']) test(`${kind} all: six profiles restore on a clean controller, active profiles included`, async () => {
  let raw = '';
  await withClient({}, async (client) => {
    await tuneAll(client);
    await ok(client, 'set pid_profile 2');
    await ok(client, 'set rate_profile 3');
    raw = await client.sendCommand(kind + ' all');
    assert.equal((await client.sendCommand('get pid_profile')).trim(), 'pid_profile=2', 'the export leaves the active profile alone');
  });
  assert.ok(raw.length <= p.CONFIG_EXPORT_MAX_BYTES);
  assert.equal(p.CONFIG_EXPORT_MAX_BYTES, 8192);
  const lines = p.exportCommandLines(raw);
  assert.equal(lines.filter((l) => l.startsWith('set pid_profile ')).at(-1), 'set pid_profile 2');
  assert.equal(lines.filter((l) => l.startsWith('set rate_profile ')).at(-1), 'set rate_profile 3');
  if (kind === 'dump') for (const k of [...p.PID_PROFILE_KEYS, ...p.RATE_PROFILE_KEYS]) assert.equal(lines.filter((l) => l.startsWith(`set ${k} `)).length, 3, k);
  await withClient({}, async (client) => {
    const parsed = p.parseBackupFile(raw);
    const plan = p.planRestoreCommands(parsed.commands, p.parseStorage(await client.sendCommand('storage')).scope);
    assert.equal(plan.refusal, null);
    assert.deepEqual(plan.commands, [...parsed.commands], 'a backup with selectors is sent as written');
    for (const line of plan.commands) assert.doesNotMatch(await client.sendRaw(line), /failed|unknown/i, line);
    assert.equal((await client.sendCommand('get pid_profile')).trim(), 'pid_profile=2');
    assert.equal((await client.sendCommand('get rate_profile')).trim(), 'rate_profile=3');
    const again = await client.sendCommand(kind + ' all');
    assert.deepEqual(p.exportCommandLines(again), lines, 'the restored controller exports the same settings');
    await checkAll(client);
  });
});

test('diff all: no selector lines while only profile 1 is tuned; a switch alone is one change', async () => {
  await withClient({}, async (client) => {
    assert.equal(p.exportCommandLines(await client.sendCommand('diff all')).filter((l) => /_profile /.test(l)).length, 0);
    await ok(client, 'set tpa_rate 12');
    let changed = p.parseChangedSettings(await client.sendCommand('diff all'));
    assert.ok(changed.rows.some((r) => r.key === 'set tpa_rate' && r.value === '12'));
    assert.ok(!changed.rows.some((r) => /profile/i.test(r.key)));
    await ok(client, 'set pid_profile 3');
    changed = p.parseChangedSettings(await client.sendCommand('diff all'));
    assert.ok(changed.rows.some((r) => r.key === 'set pid_profile' && r.value === '3'));
    assert.ok(changed.rows.some((r) => r.key === 'set tpa_rate' && r.value === '12'), 'profile 1 keeps its plain name');
    await ok(client, 'set tpa_rate 33');
    changed = p.parseChangedSettings(await client.sendCommand('diff all'));
    assert.ok(changed.rows.some((r) => r.key === 'PID profile 3: set tpa_rate' && r.value === '33'));
    assert.equal(new Set(changed.rows.map((r) => r.key)).size, changed.rows.length, 'row keys are unique');
  });
});

test('Settings Diff: profiles compare with the same profile, and a pre-P2 backup with profile 1', async () => {
  await withClient({}, async (client) => {
    await tuneAll(client);
    const backup = await client.sendCommand('dump all');
    await ok(client, 'set pid_profile 2');
    await ok(client, 'set tpa_rate 21');
    const after = p.diffConfigurationExports(await client.sendCommand('dump all'), backup);
    assert.deepEqual(after.changed.map((c) => [c.entry, c.currentValue, c.backupValue]), [['PID profile 2: set tpa_rate', '21', '20'], ['set pid_profile', '2', '3']]);
    assert.equal(after.onlyInBackup.length + after.onlyOnController.length, 0);
    const old = exported('dump', N12, ['set tpa_rate 11', 'set rate_max_roll 610']);
    const older = p.diffConfigurationExports(await client.sendCommand('dump all'), old);
    assert.deepEqual(older.changed.map((c) => [c.entry, c.currentValue, c.backupValue]), [['set tpa_rate', '10', '11']]);
  });
});

test('export parser fails closed: bad selectors, wrong scope, duplicates in one profile, unknown keys', () => {
  assert.equal(parses(['set pid_profile 1', 'set tpa_rate 1', 'set pid_profile 2', 'set tpa_rate 2', 'set rate_profile 2', 'set rate_max_roll 700', 'set pid_profile 1']).kind, 'dump');
  for (const v of ['0', '4', '01', '1.0', '1e0', '-1', '+1', 'x', '', '1 2', '1 ']) for (const key of p.PROFILE_SELECTORS)
    assert.throws(() => parses([`set ${key} ${v}`]), /profile selector|Unsupported|Invalid/, key + JSON.stringify(v));
  for (const scope of [N12, p.STORAGE_SCOPE_V14_N9]) assert.throws(() => parses(['set pid_profile 1'], scope), /profile selector/);
  assert.throws(() => p.parseConfigurationExport(exported('dump', p.STORAGE_SCOPE_V13 ?? p.STORAGE_SCOPE_V14_PRE_N4, ['set pid_profile 1'], '13'), 'dump'));
  assert.throws(() => parses(['set pid_i_limit 50']), /Unsupported|Invalid exported setting/);
  assert.throws(() => parses(['get pid_profile']), /Unsupported|Invalid/);
  for (const kind of ['dump', 'diff']) {
    assert.throws(() => parses(['set tpa_rate 1', 'set tpa_rate 2'], P2, kind), /Duplicate exported setting: tpa_rate appears twice in pid_profile 1/);
    assert.throws(() => parses(['set pid_profile 2', 'set tpa_rate 1', 'set pid_profile 3', 'set pid_profile 2', 'set tpa_rate 2'], P2, kind), /Duplicate exported setting: tpa_rate/);
    assert.throws(() => parses(['set rate_profile 3', 'set rate_max_yaw 700', 'set pid_profile 2', 'set rate_max_yaw 700'], P2, kind), /Duplicate exported setting: rate_max_yaw/);
  }
});

test('size limit: 8192 bytes parse, 8193 do not', () => {
  const at = (n) => { const base = exported('dump', P2); return base.replace('# firmware: 0.2.0', '# firmware: ' + 'x'.repeat(n - base.length + 5)); };
  assert.equal(at(8192).length, 8192);
  let over = null;
  try { p.parseConfigurationExport(at(8193), 'dump'); } catch (e) { over = e; }
  assert.ok(over, '8193 bytes refused');
});

test('restore plan: older backups land in profile 1; selector backups are refused on firmware without profiles', async () => {
  const old = ['set gyro_lpf_hz 200', 'set pid_roll_p 0.0033', 'set tpa_rate 9', 'set rate_max_roll 640'];
  assert.deepEqual(p.planRestoreCommands(old, P2), { commands: ['set gyro_lpf_hz 200', 'set pid_profile 1', 'set pid_roll_p 0.0033', 'set tpa_rate 9', 'set rate_profile 1', 'set rate_max_roll 640'], refusal: null });
  assert.deepEqual(p.planRestoreCommands(old, N12), { commands: old, refusal: null });
  assert.deepEqual(p.planRestoreCommands(['set gyro_lpf_hz 200'], P2).commands, ['set gyro_lpf_hz 200']);
  assert.deepEqual(p.planRestoreCommands(old, null).commands, old);
  assert.equal(p.planRestoreCommands(['set pid_profile 2', 'set tpa_rate 9'], N12).refusal, p.RESTORE_NEEDS_PROFILES_TEXT);
  await withClient({}, async (client) => {
    await ok(client, 'set pid_profile 2');
    await ok(client, 'set tpa_rate 44');
    for (const line of p.planRestoreCommands(old, P2).commands) await ok(client, line);
    assert.equal((await client.sendCommand('get pid_profile')).trim(), 'pid_profile=1');
    assert.equal((await client.sendRaw('get tpa_rate')).trim(), 'tpa_rate=9');
    await ok(client, 'set pid_profile 2');
    assert.equal((await client.sendRaw('get tpa_rate')).trim(), 'tpa_rate=44', 'profile 2 untouched');
  });
});

test('pre-P2 simulator: selectors are unknown and exports carry none', async () => {
  await withClient({ scope: N12 }, async (client) => {
    for (const key of p.PROFILE_SELECTORS) assert.doesNotMatch(await client.sendCommand('get ' + key), /_profile=/);
    const raw = await client.sendCommand('dump all');
    assert.equal(p.parseBackupFile(raw).commands.filter((l) => /_profile /.test(l)).length, 0);
  });
});

(async () => {
  for (const [name, fn] of tests) {
    try { await fn(); } catch (e) { console.error('FAIL ' + name); throw e; }
    console.log('PASS ' + name);
  }
  console.log(`PASS P2 profiles protocol: ${tests.length} tests`);
})().catch((e) => { console.error(e); process.exit(1); });
