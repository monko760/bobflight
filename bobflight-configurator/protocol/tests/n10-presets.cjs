/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/* N10 presets protocol: built-in catalog vs parseConfigurationExport schema 14 + STORAGE_SCOPE_V14,
   zero forbidden commands, checkPresetCompatibility across pre-N7/pre-N8/pre-N9/N9 scopes,
   buildPresetPreview diff accuracy, applyPresetSequence RAM-only guards. */
const assert = require('node:assert/strict');
const p = require('../dist');
let passed = 0;
function test(name, fn) { fn(); passed++; console.log('PASS ' + name); }
async function atest(name, fn) { await fn(); passed++; console.log('PASS ' + name); }

const dump = (scope, cmds = [], modeCount = '8') => ['# bobflight_config: 1', '# schema: 14', '# board: mock-board', '# firmware: 0.2.0', '# kind: dump', '# mode_count: ' + modeCount,
  '# scope: ' + scope, '# excludes: gyro_calibration', '# accel_calibrated: no', '# accel_bias: 0 0 0', '# accel_scale: 1 1 1',
  '# accel_storage: not-calibrated', '# calibration_restore: metadata-only-recalibrate-if-flash-lost', ...cmds, '# config_end: 1', ''].join('\n');

const DEFAULT_DUMP_CMDS = [
  'set rate_max_roll 800', 'set rate_max_pitch 800', 'set rate_max_yaw 800',
  'set pid_roll_p 0.002', 'set pid_roll_i 0.001', 'set pid_roll_d 5e-05',
  'set pid_pitch_p 0.002', 'set pid_pitch_i 0.001', 'set pid_pitch_d 5e-05',
  'set pid_yaw_p 0.002', 'set pid_yaw_i 0.001', 'set pid_yaw_d 0',
  'set min_throttle 0.05', 'set airmode 0', 'set gyro_lpf_hz 320', 'set dterm_lpf_hz 53',
  'set gyro_notch1_cutoff_hz 0', 'set gyro_notch1_hz 0', 'set gyro_notch2_cutoff_hz 0', 'set gyro_notch2_hz 0',
  'set rpm_filter_harmonics 0', 'set rpm_filter_min_hz 100', 'set rpm_filter_q_x100 500', 'set motor_poles 14',
  'set rate_center_roll 200', 'set rate_center_pitch 200', 'set rate_center_yaw 200',
  'set rate_expo_roll 0.3', 'set rate_expo_pitch 0.3', 'set rate_expo_yaw 0.3',
  'set failsafe_procedure drop', 'set failsafe_delay_ms 0', 'set failsafe_off_delay_ms 3000', 'set failsafe_throttle 0.35',
  'set dshot_beacon_tone 0', 'set dshot_beacon_rx_lost 0', 'set dshot_beacon_rx_set 0',
  'set angle_limit_deg 25', 'set angle_strength 4', 'set angle_max_rate_dps 200', 'set horizon_transition_pct 10',
  'set crsf_telemetry 1',
  'set motor_direction props-out',
  'set align_board_roll 0', 'set align_board_pitch 0', 'set align_board_yaw 0',
  'set loop_rate_hz 4000',
  'receiver_map AETR',
];

const FORBIDDEN = ['save', 'reboot', 'defaults', 'receiver_uart', 'motor_direction', 'align_board_roll', 'align_board_pitch', 'align_board_yaw', 'accel_calibration', 'power_config'];

test('catalog: ten built-in presets covering rates/tune/level/safety/radio', () => {
  assert.equal(p.BOBFLIGHT_PRESETS.length, 10);
  const titles = p.BOBFLIGHT_PRESETS.map((x) => x.title);
  for (const t of ['Smooth Cinematic', 'Balanced Freestyle', 'Crisp Racing', '5-inch Freestyle Baseline', '5-inch Noisy Build', 'Tiny Whoop / Micro Baseline', 'Beginner Gentle Level', 'Trainer Snappy Level', 'Drop Failsafe + DShot Beacon', 'Enable CRSF Telemetry'])
    assert.ok(titles.includes(t), t);
  assert.deepEqual([...new Set(p.BOBFLIGHT_PRESETS.map((x) => x.category))].sort(), ['level', 'radio', 'rates', 'safety', 'tune']);
});

test('every built-in preset validates against parseConfigurationExport schema 14 + STORAGE_SCOPE_V14 and has zero forbidden commands', () => {
  assert.equal(p.STORAGE_SCOPE_V14, p.STORAGE_SCOPE_V14_P5);
  for (const preset of p.BOBFLIGHT_PRESETS) {
    const raw = p.presetDumpExport(preset);
    const parsed = p.parseConfigurationExport(raw, 'dump');
    assert.equal(parsed.kind, 'dump');
    assert.ok(preset.commands.length > 0, preset.id);
    for (const cmd of preset.commands) {
      assert.equal(p.isUnsafePresetCommand(cmd), false, cmd);
      p.assertSafePresetCommand(cmd);
      assert.match(cmd, /^set [a-z][a-z0-9_]* \S+$/);
      const lower = cmd.toLowerCase();
      for (const bad of FORBIDDEN) assert.equal(lower.includes(bad), false, preset.id + ' ' + cmd + ' ' + bad);
      assert.equal(lower.includes('save'), false, cmd);
    }
    const joined = preset.commands.join('\n').toLowerCase();
    for (const bad of FORBIDDEN) assert.equal(joined.includes(bad), false, preset.id + ' ' + bad);
  }
});

test('forbidden commands are refused by assertSafePresetCommand', () => {
  for (const cmd of ['save', 'reboot', 'defaults', 'defaults pid', 'receiver_uart 1', 'set motor_direction props-out', 'set align_board_yaw 10', 'power_config 11 0 0 4 3.5 3.3 1300', 'diff', 'diff all'])
    assert.equal(p.isUnsafePresetCommand(cmd), true, cmd);
});

test('checkPresetCompatibility: pre-N7 / pre-N8 / pre-N9 / N9 scopes', () => {
  const byId = Object.fromEntries(p.BOBFLIGHT_PRESETS.map((x) => [x.id, x]));
  const rates = byId['rates-smooth-cinematic'];
  const tune = byId['tune-5in-freestyle'];
  const level = byId['level-beginner-gentle'];
  const safety = byId['safety-drop-failsafe-beacon'];
  const radio = byId['radio-enable-crsf-telemetry'];

  const preN7 = p.STORAGE_SCOPE_V14_N6; // has failsafe,beacon,modes_aux; missing level_tuning, crsf_telemetry
  const preN8 = p.STORAGE_SCOPE_V14_N4; // failsafe only; missing beacon
  const preN9 = p.STORAGE_SCOPE_V14_N7; // has level_tuning; missing crsf_telemetry
  const n9 = p.STORAGE_SCOPE_V14_N9;

  for (const scope of [preN7, preN8, preN9, n9, p.STORAGE_SCOPE_V14_PRE_N4, p.STORAGE_SCOPE_V14_N8]) {
    assert.equal(p.checkPresetCompatibility(rates, scope).compatible, true, 'rates ' + scope);
    assert.equal(p.checkPresetCompatibility(tune, scope).compatible, true, 'tune ' + scope);
  }

  assert.deepEqual(p.checkPresetCompatibility(level, preN7), { compatible: false, missingScopes: ['level_tuning'] });
  assert.deepEqual(p.checkPresetCompatibility(level, preN8), { compatible: false, missingScopes: ['level_tuning'] });
  assert.equal(p.checkPresetCompatibility(level, preN9).compatible, true);
  assert.equal(p.checkPresetCompatibility(level, n9).compatible, true);

  assert.equal(p.checkPresetCompatibility(safety, preN8).compatible, false);
  assert.deepEqual(p.checkPresetCompatibility(safety, preN8).missingScopes, ['beacon']);
  assert.equal(p.checkPresetCompatibility(safety, p.STORAGE_SCOPE_V14_PRE_N4).compatible, false);
  assert.deepEqual(p.checkPresetCompatibility(safety, p.STORAGE_SCOPE_V14_PRE_N4).missingScopes, ['failsafe', 'beacon']);
  assert.equal(p.checkPresetCompatibility(safety, preN7).compatible, true);
  assert.equal(p.checkPresetCompatibility(safety, n9).compatible, true);

  assert.deepEqual(p.checkPresetCompatibility(radio, preN9), { compatible: false, missingScopes: ['crsf_telemetry'] });
  assert.deepEqual(p.checkPresetCompatibility(radio, preN7), { compatible: false, missingScopes: ['crsf_telemetry'] });
  assert.equal(p.checkPresetCompatibility(radio, n9).compatible, true);
  assert.equal(p.checkPresetCompatibility(radio, undefined).compatible, false);
});

test('buildPresetPreview: changed vs unchanged rows and missing keys', () => {
  const cinematic = p.presetById('rates-smooth-cinematic');
  const balanced = p.presetById('rates-balanced-freestyle');
  const radio = p.presetById('radio-enable-crsf-telemetry');
  const level = p.presetById('level-beginner-gentle');
  const n9dump = dump(p.STORAGE_SCOPE_V14_N9, DEFAULT_DUMP_CMDS);

  const match = p.buildPresetPreview(balanced, n9dump);
  assert.equal(match.changedCount, 0);
  assert.equal(match.unchangedCount, balanced.commands.length);
  assert.ok(match.rows.every((r) => r.changed === false && r.currentValue === r.nextValue));
  assert.equal(match.rows[0].key, 'rate_center_roll');
  assert.equal(match.rows[0].command, 'set rate_center_roll 200');

  const changed = p.buildPresetPreview(cinematic, n9dump);
  assert.ok(changed.changedCount > 0);
  assert.equal(changed.changedCount + changed.unchangedCount, cinematic.commands.length);
  const rollMax = changed.rows.find((r) => r.key === 'rate_max_roll');
  assert.equal(rollMax.currentValue, '800');
  assert.equal(rollMax.nextValue, '450');
  assert.equal(rollMax.changed, true);

  const radioPreview = p.buildPresetPreview(radio, n9dump);
  assert.equal(radioPreview.changedCount, 0);
  assert.equal(radioPreview.rows[0].currentValue, '1');
  assert.equal(radioPreview.rows[0].nextValue, '1');

  const preN7cmds = DEFAULT_DUMP_CMDS.filter((c) => !/^set (?:angle_|horizon_transition_pct |crsf_telemetry )/.test(c));
  const preN7dump = dump(p.STORAGE_SCOPE_V14_N6, preN7cmds, '8');
  const missing = p.buildPresetPreview(level, preN7dump);
  assert.equal(missing.changedCount, level.commands.length);
  assert.ok(missing.rows.every((r) => r.currentValue === null && r.changed === true));

  const fwFloatDump = dump(p.STORAGE_SCOPE_V14_N9, DEFAULT_DUMP_CMDS.map((c) => c === 'set pid_roll_p 0.002' ? 'set pid_roll_p 0.00200000009' : c));
  const tune = p.presetById('tune-5in-freestyle');
  const fwFloat = p.buildPresetPreview(tune, fwFloatDump);
  const rollP = fwFloat.rows.find((r) => r.key === 'pid_roll_p');
  assert.equal(rollP.currentValue, '0.00200000009');
  assert.equal(rollP.nextValue, '0.0024');
  assert.equal(rollP.changed, true);
  const noisy = p.presetById('tune-5in-noisy');
  const sameP = p.buildPresetPreview({ ...noisy, commands: ['set pid_roll_i 0.001'] }, fwFloatDump);
  assert.equal(sameP.rows[0].currentValue, '0.001');
  const fwI = p.buildPresetPreview({ ...noisy, commands: ['set pid_roll_i 0.001'] }, dump(p.STORAGE_SCOPE_V14_N9, DEFAULT_DUMP_CMDS.map((c) => c === 'set pid_roll_i 0.001' ? 'set pid_roll_i 0.00100000005' : c)));
  assert.equal(fwI.changedCount, 0, 'firmware %.9g spelling of 0.001f matches preset 0.001');
});

const okGuards = { connected: true, postFlashGate: false, armed: false, benchActive: false, calibrationActive: false };

/** The same dump with six profiles: `profiles[n]` overrides the defaults of PID and rate profile n + 1. */
const sixProfileDump = (profiles, activePid, activeRate) => {
  const own = (selector) => DEFAULT_DUMP_CMDS.filter((c) => p.profileSelectorFor(c.split(' ')[1]) === selector);
  const cmds = DEFAULT_DUMP_CMDS.filter((c) => !p.profileSelectorFor(c.split(' ')[1]));
  for (const [selector, active] of [['pid_profile', activePid], ['rate_profile', activeRate]]) {
    profiles.forEach((values, i) => {
      cmds.push(`set ${selector} ${i + 1}`);
      for (const c of own(selector)) { const key = c.split(' ')[1]; cmds.push(key in values ? `set ${key} ${values[key]}` : c); }
    });
    cmds.push(`set ${selector} ${active}`);
  }
  return dump(p.STORAGE_SCOPE_V14_P2, cmds);
};

test('buildPresetPreview: every rate and tune preset compares with the active profile, not the last one in the dump', () => {
  const profiles = [
    { rate_max_roll: 410, rate_expo_yaw: 0.11, pid_roll_p: 0.0011, dterm_lpf_hz: 61 },
    { rate_max_roll: 420, rate_expo_yaw: 0.12, pid_roll_p: 0.0012, dterm_lpf_hz: 62 },
    { rate_max_roll: 430, rate_expo_yaw: 0.13, pid_roll_p: 0.0013, dterm_lpf_hz: 63 },
  ];
  const defaults = Object.fromEntries(DEFAULT_DUMP_CMDS.map((c) => c.split(' ').slice(1)));
  // The two selectors are independent, so every pair is checked.
  for (const pid of [1, 2, 3]) for (const rate of [1, 2, 3]) {
    const raw = sixProfileDump(profiles, pid, rate);
    for (const preset of p.BOBFLIGHT_PRESETS) {
      for (const row of p.buildPresetPreview(preset, raw).rows) {
        const owner = p.profileSelectorFor(row.key);
        const active = owner === 'pid_profile' ? profiles[pid - 1] : owner === 'rate_profile' ? profiles[rate - 1] : {};
        const want = row.key in active ? String(active[row.key]) : defaults[row.key];
        if (want !== undefined) assert.equal(row.currentValue, want, `${preset.id} ${row.key} with PID profile ${pid}, rate profile ${rate}`);
      }
    }
  }
});

test('buildPresetPreview: a customized active profile is a change although profile 3 already matches the preset', () => {
  const preset = p.presetById('rates-balanced-freestyle');
  for (const active of [1, 2]) {
    const profiles = [{}, {}, {}];
    profiles[active - 1] = { rate_max_roll: 410 };
    const preview = p.buildPresetPreview(preset, sixProfileDump(profiles, 1, active));
    assert.equal(preview.changedCount, 1, 'rate profile ' + active);
    assert.deepEqual(preview.rows.filter((r) => r.changed).map((r) => [r.key, r.currentValue, r.nextValue]), [['rate_max_roll', '410', '800']]);
  }
  assert.equal(p.buildPresetPreview(preset, sixProfileDump([{ rate_max_roll: 410 }, {}, {}], 1, 3)).changedCount, 0, 'the active profile matches');
});

test('buildPresetPreview: a dump without selector lines (pre-P2 firmware) reads as before', () => {
  const preset = p.presetById('rates-balanced-freestyle');
  const cmds = DEFAULT_DUMP_CMDS.map((c) => (c.startsWith('set rate_max_roll ') ? 'set rate_max_roll 410' : c));
  const preview = p.buildPresetPreview(preset, dump(p.STORAGE_SCOPE_V14_N12, cmds));
  assert.deepEqual(preview.rows.filter((r) => r.changed).map((r) => [r.key, r.currentValue]), [['rate_max_roll', '410']]);
});

(async () => {
  await atest('applyPresetSequence refuses disconnected / postFlashGate / armed / bench / calibration / incompatible', async () => {
    const preset = p.presetById('level-beginner-gentle');
    const sent = [];
    const send = async (cmd) => { sent.push(cmd); return 'ok ' + cmd.slice(4) + '\r\n'; };
    const cases = [
      [{ ...okGuards, connected: false }, p.STORAGE_SCOPE_V14_N9, /not connected/],
      [{ ...okGuards, postFlashGate: true }, p.STORAGE_SCOPE_V14_N9, /flashing/],
      [{ ...okGuards, armed: true }, p.STORAGE_SCOPE_V14_N9, /disarm/],
      [{ ...okGuards, benchActive: true }, p.STORAGE_SCOPE_V14_N9, /motor tests/],
      [{ ...okGuards, calibrationActive: true }, p.STORAGE_SCOPE_V14_N9, /calibration/],
      [okGuards, p.STORAGE_SCOPE_V14_N6, /level_tuning/],
    ];
    for (const [guards, scope, re] of cases) {
      sent.length = 0;
      const r = await p.applyPresetSequence({ send, preset, guards, storageScope: scope });
      assert.equal(r.status, 'refused', JSON.stringify(r));
      assert.match(r.reason, re);
      assert.equal(r.appliedCount, 0);
      assert.equal(sent.length, 0);
    }
  });

  await atest('applyPresetSequence applies to RAM only, never sends save, stops on error, supports cancel', async () => {
    const preset = p.presetById('rates-smooth-cinematic');
    const sent = [];
    const send = async (cmd) => {
      sent.push(cmd);
      const m = /^set (\S+) (\S+)$/.exec(cmd);
      return m ? 'ok ' + m[1] + '=' + m[2] + '\r\n' : 'unknown key\r\n';
    };
    const ok = await p.applyPresetSequence({ send, preset, guards: okGuards, storageScope: p.STORAGE_SCOPE_V14_N9 });
    assert.equal(ok.status, 'ok');
    assert.equal(ok.appliedCount, preset.commands.length);
    assert.deepEqual(sent, [...preset.commands]);
    assert.equal(sent.includes('save'), false);
    assert.ok(sent.every((c) => c.startsWith('set ')));

    sent.length = 0;
    let n = 0;
    const failSend = async (cmd) => {
      sent.push(cmd);
      n++;
      if (n === 3) return 'set failed: armed\r\n';
      const m = /^set (\S+) (\S+)$/.exec(cmd);
      return 'ok ' + m[1] + '=' + m[2] + '\r\n';
    };
    const stopped = await p.applyPresetSequence({ send: failSend, preset, guards: okGuards, storageScope: p.STORAGE_SCOPE_V14_N9 });
    assert.equal(stopped.status, 'error');
    assert.equal(stopped.appliedCount, 2);
    assert.equal(stopped.index, 3);
    assert.equal(sent.length, 3);
    assert.equal(sent.includes('save'), false);
    assert.match(stopped.reason, /nothing was saved to flash/);

    sent.length = 0;
    let cancel = false;
    const cancelSend = async (cmd) => {
      sent.push(cmd);
      if (sent.length === 2) cancel = true;
      const m = /^set (\S+) (\S+)$/.exec(cmd);
      return 'ok ' + m[1] + '=' + m[2] + '\r\n';
    };
    const cancelled = await p.applyPresetSequence({
      send: cancelSend, preset, guards: okGuards, storageScope: p.STORAGE_SCOPE_V14_N9,
      shouldCancel: () => cancel,
    });
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.appliedCount, 2);
    assert.equal(sent.includes('save'), false);
    assert.match(cancelled.reason, /Nothing was saved to flash/);

    const ac = new AbortController();
    sent.length = 0;
    const abortSend = async (cmd) => {
      sent.push(cmd);
      if (sent.length === 1) ac.abort();
      const m = /^set (\S+) (\S+)$/.exec(cmd);
      return 'ok ' + m[1] + '=' + m[2] + '\r\n';
    };
    const aborted = await p.applyPresetSequence({
      send: abortSend, preset, guards: okGuards, storageScope: p.STORAGE_SCOPE_V14_N9, signal: ac.signal,
    });
    assert.equal(aborted.status, 'cancelled');
    assert.equal(aborted.appliedCount, 1);
    assert.equal(sent.includes('save'), false);

    sent.length = 0;
    const closed = await p.applyPresetSequence({
      send: async (cmd) => { sent.push(cmd); throw new Error('port closed'); },
      preset, guards: okGuards, storageScope: p.STORAGE_SCOPE_V14_N9,
    });
    assert.equal(closed.status, 'error');
    assert.match(closed.reason, /Transport\/connection error|No reply was received/);
    assert.doesNotMatch(closed.reason, /Controller reply: port closed/);
    assert.equal(sent.includes('save'), false);
  });

  console.log('PASS N10 presets protocol: ' + passed + ' tests');
})().catch((e) => { console.error(e); process.exitCode = 1; });
