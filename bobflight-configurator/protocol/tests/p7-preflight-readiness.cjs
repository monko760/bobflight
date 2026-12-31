/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/* P7 pre-flight readiness evaluator: all 8 checks across PASS/WARN/FAIL/UNKNOWN,
 * bench-only disarmed state vs real arming blockers, older-firmware missing fields,
 * motor_output_limit idle min_throttle note, overall rollup. */
const assert = require('node:assert/strict');
const p = require('../dist');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const SCOPE_P5 = p.STORAGE_SCOPE_V14;
const SCOPE_P4 = p.STORAGE_SCOPE_V14_P4;
const SCOPE_PRE_N4 = p.STORAGE_SCOPE_V14_PRE_N4;

const CH = '0.000 0.000 0.000 0.000 -1.000 -1.000 -1.000 -1.000 -1.000 -1.000 -1.000 -1.000 -1.000 -1.000 -1.000 -1.000';
const chan = (i, v) => CH.split(' ').map((c, k) => (k === i ? v : c)).join(' ');
const status = (o = {}) => {
  const f = { board: 'kakute_f7_hdv', gyro_ok: 'yes', gyro_health: 'ok', arm: 'disarmed', 'arm_cli': 'check', failsafe: 'ok', settings_ok: 'yes',
    flight_mode: 'closed-loop-development', gyro_calibrated: 'yes', attitude_deg: '0.40 -0.30', rx_fresh: 'yes', motor_output: 'DShot300 ready', ...o };
  return Object.entries(f).filter(([, v]) => v !== null).map(([k, v]) => k + ': ' + v).join('\r\n') + '\r\n';
};
const storage = (o = {}) => {
  const f = { storage_api: '1', backend: 'flash', schema: '14', state: 'saved', dirty: '0', generation: '3', last_error: 'none', scope: SCOPE_P5,
    armed: '0', bench_active: '0', calibration_active: '0', flight_enabled: '1', accel_cal_saved: 'yes', stored_schema: '14', ...o };
  return Object.entries(f).filter(([, v]) => v !== null).map(([k, v]) => k + ': ' + v).join('\r\n') + '\r\nstorage_end: 1\r\n';
};
const receiver = (o = {}) => {
  const f = { receiver_api: '1', protocol: 'CRSF', uart: '6', map: 'AETR', link: 'live', age_ms: '4', frames: '900', armed: '0', bench_active: '0', failsafe: '0', channels: CH, rx_link_lq: '99', ...o };
  return Object.entries(f).filter(([, v]) => v !== null).map(([k, v]) => k + ': ' + v).join('\r\n') + '\r\nreceiver_end: 1\r\n';
};
const calibration = (o = {}) => {
  const f = { sensors_version: '1', gyro_ok: 'yes', gyro_calibrated: 'yes', accel_calibrated: 'yes', attitude_ready: 'yes', cal_manual: 'no', ...o };
  return Object.entries(f).filter(([, v]) => v !== null).map(([k, v]) => k + ': ' + v).join('\r\n') + '\r\ncalibration_end: 1\r\n';
};
const dump = (o = {}) => {
  const { scope = SCOPE_P5, accel = 'yes', procedure = 'land', tone = '2', lost = '1', set = '0', dir = 'props-out', limits = ['100', '100', '100'], active = 1, mode = 'angle', arm = '1 1 1751 2100', prearm = '0 1 1700 2100' } = o;
  const lines = ['# bobflight_config: 1', '# schema: 14', '# board: kakute_f7_hdv', '# firmware: test', '# kind: dump', '# mode_count: 8', '# scope: ' + scope,
    '# excludes: gyro_calibration', '# accel_calibrated: ' + accel];
  if (procedure !== null && scope.includes('failsafe')) lines.push('set failsafe_procedure ' + procedure);
  if (scope.includes('beacon')) lines.push('set dshot_beacon_tone ' + tone, 'set dshot_beacon_rx_lost ' + lost, 'set dshot_beacon_rx_set ' + set);
  lines.push('set motor_direction ' + dir, 'control_mode ' + mode, 'mode_range ARM ' + arm, 'mode_range PREARM ' + prearm);
  if (scope.includes('profiles')) {
    for (let n = 1; n <= 3; n++) {
      lines.push('set pid_profile ' + n);
      if (scope.includes('motor_output_limit')) lines.push('set motor_output_limit ' + limits[n - 1]);
    }
    lines.push('set pid_profile ' + active);
  }
  lines.push('# config_end: 1');
  return lines.join('\r\n') + '\r\n';
};
const all = (o = {}) => ({ status: status(o.status), storage: storage(o.storage), receiver: receiver(o.receiver), calibration: calibration(o.calibration),
  dump: dump(o.dump), motorDirection: 'motor_direction=' + (o.dir ?? 'props-out') + '\r\n', motorOutputLimit: 'motor_output_limit=' + (o.limit ?? '100') + '\r\n' });
const row = (rep, id) => rep.checks.find((c) => c.id === id);

test('all green: 8 checks pass, overall pass', () => {
  const rep = p.evaluatePreflightReadiness(all());
  assert.equal(rep.checks.length, 8);
  assert.deepEqual(rep.checks.map((c) => c.status), Array(8).fill('pass'), JSON.stringify(rep.checks, null, 1));
  assert.equal(rep.overall, 'pass');
  assert.deepEqual(rep.counts, { pass: 8, warn: 0, fail: 0, unknown: 0 });
  assert.match(rep.headline, /Ready: all 8 checks pass/);
});

test('1 settings storage: yes pass, no fail, missing unknown', () => {
  assert.equal(row(p.evaluatePreflightReadiness(all()), 'settings_storage').status, 'pass');
  const bad = row(p.evaluatePreflightReadiness(all({ status: { settings_ok: 'no' } })), 'settings_storage');
  assert.equal(bad.status, 'fail');
  assert.ok(bad.tabHint);
  const miss = row(p.evaluatePreflightReadiness({ ...all({ status: { settings_ok: null } }), storage: null }), 'settings_storage');
  assert.equal(miss.status, 'unknown');
  assert.match(miss.summary, /Unknown \(not reported by firmware\)/);
  assert.equal(row(p.evaluatePreflightReadiness(all({ storage: { state: 'error', dirty: '0', last_error: 'invalid_record' } })), 'settings_storage').status, 'fail');
});

test('2 unsaved RAM changes: clean pass, dirty warn with save reminder, missing unknown', () => {
  assert.equal(row(p.evaluatePreflightReadiness(all()), 'unsaved_changes').status, 'pass');
  const d = row(p.evaluatePreflightReadiness(all({ storage: { dirty: '1', state: 'dirty' } })), 'unsaved_changes');
  assert.equal(d.status, 'warn');
  assert.match(d.summary, /Save before unplugging/);
  for (const dirty of ['0', '1']) {
    const held = row(p.evaluatePreflightReadiness(all({ storage: { dirty, state: 'error', last_error: 'frame_mismatch' } })), 'unsaved_changes');
    assert.equal(held.status, 'unknown');
    assert.doesNotMatch(held.summary, /Save before unplugging/);
  }
  assert.equal(row(p.evaluatePreflightReadiness({ ...all(), storage: null }), 'unsaved_changes').status, 'unknown');
});

test('3 gyro & accel calibration: healthy pass, gyro bad fail, accel uncalibrated warn, missing unknown', () => {
  assert.equal(row(p.evaluatePreflightReadiness(all()), 'calibration').status, 'pass');
  assert.equal(row(p.evaluatePreflightReadiness(all({ status: { gyro_ok: 'no', gyro_health: 'no-data' }, calibration: { gyro_ok: 'no' } })), 'calibration').status, 'fail');
  assert.equal(row(p.evaluatePreflightReadiness(all({ status: { gyro_calibrated: 'no' }, calibration: { gyro_calibrated: 'no' } })), 'calibration').status, 'fail');
  const a = row(p.evaluatePreflightReadiness(all({ calibration: { accel_calibrated: 'no' }, dump: { accel: 'no' } })), 'calibration');
  assert.equal(a.status, 'warn');
  assert.match(a.tabHint, /Sensors/);
  const miss = row(p.evaluatePreflightReadiness({ status: 'board: x\r\n', calibration: null, dump: null }), 'calibration');
  assert.equal(miss.status, 'unknown');
});

test('4 receiver link: live pass, lost/stale/failsafe fail with bench note, missing unknown', () => {
  assert.equal(row(p.evaluatePreflightReadiness(all()), 'receiver_link').status, 'pass');
  for (const link of ['lost', 'waiting', 'unbound']) {
    const r = row(p.evaluatePreflightReadiness(all({ receiver: { link } })), 'receiver_link');
    assert.equal(r.status, 'fail', link);
    assert.match(r.detail, /transmitter is off/);
  }
  assert.equal(row(p.evaluatePreflightReadiness(all({ status: { rx_fresh: 'no' }, receiver: { link: 'lost' } })), 'receiver_link').status, 'fail');
  assert.equal(row(p.evaluatePreflightReadiness({ ...all(), status: status({ rx_fresh: null }), receiver: null }), 'receiver_link').status, 'unknown');
});

test('5 failsafe: land pass, drop warn, active fail, invalid fail, pre-N4 unknown', () => {
  assert.equal(row(p.evaluatePreflightReadiness(all()), 'failsafe').status, 'pass');
  const d = row(p.evaluatePreflightReadiness(all({ dump: { procedure: 'drop' } })), 'failsafe');
  assert.equal(d.status, 'warn');
  assert.match(d.summary, /drop/);
  assert.equal(row(p.evaluatePreflightReadiness(all({ status: { failsafe: 'ACTIVE' } })), 'failsafe').status, 'fail');
  assert.equal(row(p.evaluatePreflightReadiness(all({ receiver: { failsafe: '1' } })), 'failsafe').status, 'fail');
  assert.equal(row(p.evaluatePreflightReadiness(all({ dump: { procedure: 'hover' } })), 'failsafe').status, 'fail');
  const old = row(p.evaluatePreflightReadiness(all({ storage: { scope: SCOPE_PRE_N4 }, dump: { scope: SCOPE_PRE_N4 } })), 'failsafe');
  assert.equal(old.status, 'unknown');
  assert.match(old.summary, /not reported by firmware/);
});

test('6 arming blockers match the firmware arm gate (QA #136): level modes, throttle, ARM and PREARM switches', () => {
  const arming = (o) => row(p.evaluatePreflightReadiness(all(o)), 'arming_blockers');
  for (const [o, status, re] of [
    [{ calibration: { accel_calibrated: 'no' } }, 'fail', /gravity-not-ready/],
    [{ calibration: { accel_calibrated: 'no', attitude_ready: 'no' }, dump: { mode: 'acro' } }, 'pass', /No arming blockers/],
    [{ calibration: { attitude_ready: 'no' } }, 'fail', /attitude-not-ready/],
    [{ status: { attitude_deg: '35.00 0.00' } }, 'fail', /tilted/],
    [{ status: { attitude_deg: '35.00 0.00' }, dump: { mode: 'acro' } }, 'pass', /No arming blockers/],
    [{ receiver: { channels: chan(3, '0.300') } }, 'fail', /throttle-not-low/],
    [{ dump: { arm: '0 1 1751 2100' } }, 'fail', /arm-switch-unavailable/],
    [{ receiver: { channels: chan(4, '1.000') } }, 'fail', /arm-switch-on/],
    [{ dump: { prearm: '1 3 1700 2100' } }, 'warn', /PREARM switch is off/],
    [{ dump: { prearm: '1 3 1700 2100' }, receiver: { channels: chan(6, '1.000') } }, 'pass', /No arming blockers/],
    [{ receiver: { channels: null } }, 'unknown', /missing: channels/],
    [{ status: { arm: 'armed' }, storage: { armed: '1', bench_active: '1' } }, 'warn', /ARMED/],
  ]) { const r = arming(o); assert.equal(r.status, status, JSON.stringify(o) + ' ' + r.summary); assert.match(r.summary, re); }
  assert.equal(row(p.evaluatePreflightReadiness({ ...all(), dump: null }), 'arming_blockers').status, 'unknown');
});

test('6 arming blockers: disarmed is pass with USB note; real blockers fail and are all listed', () => {
  const ok = row(p.evaluatePreflightReadiness(all()), 'arming_blockers');
  assert.equal(ok.status, 'pass');
  assert.doesNotMatch(ok.detail, /Bench only/);
  assert.match(ok.detail, /USB is unplugged/);
  const r = row(p.evaluatePreflightReadiness(all({ status: { rx_fresh: 'no', gyro_calibrated: 'no', settings_ok: 'no', failsafe: 'ACTIVE' } })), 'arming_blockers');
  assert.equal(r.status, 'fail');
  for (const t of ['NO_RX', 'GYRO_CAL', 'SETTINGS_BAD', 'FAILSAFE']) assert.match(r.summary, new RegExp(t), t);
  assert.equal(row(p.evaluatePreflightReadiness(all({ status: { gyro_ok: 'no' } })), 'arming_blockers').status, 'fail');
  assert.equal(row(p.evaluatePreflightReadiness(all({ storage: { bench_active: '1' } })), 'arming_blockers').status, 'fail');
  assert.equal(row(p.evaluatePreflightReadiness(all({ status: { arm: 'armed' }, storage: { armed: '1', bench_active: '1' } })), 'arming_blockers').status, 'warn');
  assert.equal(row(p.evaluatePreflightReadiness({ ...all(), status: null }), 'arming_blockers').status, 'unknown');
  assert.equal(row(p.evaluatePreflightReadiness(all({ status: { settings_ok: null } })), 'arming_blockers').status, 'unknown');
});

test('6b W4-005: flight_mode label (release-candidate, or older bench-only / closed-loop-development) is never an arming blocker', () => {
  for (const fm of ['release-candidate', 'bench-only', 'closed-loop-development']) {
    const r = row(p.evaluatePreflightReadiness(all({ status: { flight_mode: fm } })), 'arming_blockers');
    assert.equal(r.status, 'pass', fm);
    assert.doesNotMatch(r.summary, /bench/i, fm);
    const st = p.parseStatus(`board: x\nflight_mode: ${fm}\ngyro_ok: yes\nfailsafe: ok\n`);
    assert.equal(st.failClosed, false, fm);
    assert.ok(!st.failClosedReasons.some((x) => /bench/i.test(x)), fm);
  }
});

test('7 motor direction & output limit: 100 pass, <100 warn with idle note, props labels, pre-P5 unknown', () => {
  const ok = row(p.evaluatePreflightReadiness(all()), 'motor_direction_limit');
  assert.equal(ok.status, 'pass');
  assert.match(ok.summary, /Props-Out/);
  const pin = row(p.evaluatePreflightReadiness(all({ dir: 'props-in', dump: { dir: 'props-in' } })), 'motor_direction_limit');
  assert.match(pin.summary, /Props-In/);
  const lim = row(p.evaluatePreflightReadiness(all({ limit: '66' })), 'motor_direction_limit');
  assert.equal(lim.status, 'warn');
  assert.match(lim.summary, /66%/);
  assert.match(lim.detail, /min_throttle/);
  // Active PID profile from the dump when get is absent: profile 2 active at 66.
  const d = row(p.evaluatePreflightReadiness({ ...all({ dump: { limits: ['100', '66', '100'], active: 2 } }), motorOutputLimit: null }), 'motor_direction_limit');
  assert.equal(d.status, 'warn');
  const old = row(p.evaluatePreflightReadiness({ ...all({ storage: { scope: SCOPE_P4 }, dump: { scope: SCOPE_P4 } }), motorOutputLimit: null }), 'motor_direction_limit');
  assert.equal(old.status, 'unknown');
  assert.match(old.summary, /Props-Out/);
  assert.match(old.summary, /motor_output_limit unknown \(not reported by firmware\)/);
});

test('8 beacon: configured pass, tone off warn, no triggers warn, pre-N8 unknown', () => {
  assert.equal(row(p.evaluatePreflightReadiness(all()), 'beacon').status, 'pass');
  assert.equal(row(p.evaluatePreflightReadiness(all({ dump: { tone: '0' } })), 'beacon').status, 'warn');
  assert.equal(row(p.evaluatePreflightReadiness(all({ dump: { lost: '0', set: '0' } })), 'beacon').status, 'warn');
  const old = row(p.evaluatePreflightReadiness(all({ storage: { scope: SCOPE_PRE_N4 }, dump: { scope: SCOPE_PRE_N4 } })), 'beacon');
  assert.equal(old.status, 'unknown');
});

test('overall rollup: fail beats warn beats unknown; unknown never claims ready', () => {
  assert.equal(p.evaluatePreflightReadiness(all({ storage: { dirty: '1', state: 'dirty' } })).overall, 'warn');
  assert.equal(p.evaluatePreflightReadiness(all({ storage: { dirty: '1', state: 'dirty' }, status: { settings_ok: 'no' } })).overall, 'fail');
  const older = p.evaluatePreflightReadiness(all({ storage: { scope: SCOPE_P4 }, dump: { scope: SCOPE_P4 } }));
  assert.equal(older.overall, 'unknown');
  assert.match(older.headline, /Incomplete/);
  const none = p.evaluatePreflightReadiness({});
  assert.equal(none.overall, 'unknown');
  assert.equal(none.counts.unknown, 8);
  const s = p.summarizePreflightChecks([]);
  assert.equal(s.overall, 'unknown');
});

test('read-only command list contains no mutating, arming or motor commands', () => {
  for (const c of p.PREFLIGHT_READ_COMMANDS) assert.match(c, /^(status|storage|receiver|calibration|dump all|get motor_direction)$/);
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log('PASS ' + name); } catch (e) { failed++; console.error('FAIL ' + name); console.error(e); }
  }
  console.log((failed ? 'FAILED ' : 'PASS ') + (tests.length - failed) + '/' + tests.length + ' p7 preflight readiness protocol tests');
  process.exitCode = failed ? 1 : 0;
})();
