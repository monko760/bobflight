# Copyright 2026 Robert Leclercq
# SPDX-License-Identifier: Apache-2.0
"""Actual host firmware CLI: P5 motor output limit, per board.

One per-PID-profile key (motor_output_limit, integer 25..100, default 100):
defaults, strict bounds and syntax, independence across PID profiles, 'defaults pid'
resets the active PID profile only, save + reload, dump all / diff all for all
three PID profiles with a restore round trip, refusals while armed or in a motor
test, scope token, worst-case dump size."""
import os
import subprocess
import sys
import tempfile

from cli_state_harness import build_harness, run_harness

exe, board = sys.argv[1], sys.argv[2]
K = 'motor_output_limit'
SCOPE_END = ',pid_extras,profiles,antigravity_dmin,throttle_shaping,motor_output_limit'
VALUE = {1: '100', 2: '66', 3: '25'}


def run(cmds, env=None):
    e = dict(os.environ)
    e.update(env or {})
    raw = subprocess.run([exe], input=('\n'.join(cmds) + '\n').encode(), stdout=subprocess.PIPE,
                         stderr=subprocess.PIPE, timeout=60, check=True, env=e).stdout.decode()
    return raw.replace('\r', '').split('\n')


def get(lines, key):
    return [l[len(key) + 1:] for l in lines if l.startswith(key + '=')]


def exports(lines):
    out, cur = [], None
    for l in lines:
        if l.startswith('# bobflight_config:'):
            cur = [l]
        elif cur is not None:
            cur.append(l)
            if l == '# config_end: 1':
                out.append(cur)
                cur = None
    return out


def refused(lines):
    return [l for l in lines if l.startswith(('set failed', 'get failed', 'unknown')) or 'refused' in l]


def tune():
    out = []
    for n in (1, 2, 3):
        out += [f'set pid_profile {n}', f'set {K} {VALUE[n]}']
    return out


def read_all():
    out = []
    for n in (1, 2, 3):
        out += [f'set pid_profile {n}', f'get {K}']
    return out


def check_profiles(lines, expect, why):
    got = get(lines, K)
    assert got == [expect(n) for n in (1, 2, 3)], (board, why, got)


# 1. Defaults, scope.
lines = run(['storage', f'get {K}'])
assert next(l for l in lines if l.startswith('scope: ')).endswith(SCOPE_END), lines
assert len(next(l for l in lines if l.startswith('scope: ')).split(',')) == 37, lines
assert get(lines, K) == ['100'], lines

# 2. Bounds and syntax.
BAD = ['nan', 'inf', '-inf', '+5', '-1', '0x1', '1e1', '1,5', '1.2.3', '1 2', '2x', '', '66.0', '66.5', '066',
       '24', '0', '101', '1000', 'off', '100%']
bad_count = 0
for v in BAD:
    lines = run([f'set {K} 50', f'set {K} {v}', f'get {K}'])
    assert get(lines, K) == ['50'], (board, v, lines)
    assert any(l.startswith('set failed') for l in lines), (board, v, lines)
    bad_count += 1
lines = run([f'set {K}', f'get {K}'])
assert get(lines, K) == ['100'] and any(l.startswith('set failed') for l in lines), lines
lines = run([f'set {K} 25', f'get {K}', f'set {K} 100', f'get {K}', f'set {K} 66'])
assert not refused(lines) and get(lines, K) == ['25', '100'] and f'ok {K}=66' in lines, lines

# 3. Per-profile independence (PID profiles; rate profile switches leave it).
lines = run(tune() + read_all())
assert not refused(lines), (board, refused(lines))
check_profiles(lines, lambda n: VALUE[n], 'independence')
lines = run(tune() + ['set pid_profile 2', f'set {K} 40'] + read_all())
check_profiles(lines, lambda n: '40' if n == 2 else VALUE[n], 'profile 2 edit')
lines = run(tune() + ['set rate_profile 3', 'set pid_profile 1', f'get {K}', 'set pid_profile 3', f'get {K}'])
assert get(lines, K) == ['100', '25'], lines

# 4. defaults pid resets the ACTIVE PID profile only; rates/filters leave it.
lines = run(tune() + ['set pid_profile 2', 'defaults pid'] + read_all())
assert not refused(lines), (board, refused(lines))
check_profiles(lines, lambda n: '100' if n == 2 else VALUE[n], 'defaults pid')
for group in ('rates', 'filters'):
    lines = run(tune() + ['set pid_profile 2', f'defaults {group}'] + read_all())
    check_profiles(lines, lambda n: VALUE[n], f'defaults {group}')

# 5. dump all / diff all carry all three PID profiles, restore round trip.
lines = run(tune() + ['set pid_profile 1', 'dump all', 'diff all'])
assert not refused(lines), (board, refused(lines))
ex = exports(lines)
assert len(ex) == 2, len(ex)
dump = [l for l in ex[0] if l.startswith('set ')]
cur, seen = 1, {}
for l in dump:
    w = l.split(' ')
    if w[1] == 'pid_profile':
        cur = int(w[2])
    elif w[1] == K:
        seen[cur] = w[2]
assert seen == {1: '100', 2: '66', 3: '25'}, (board, seen)
diff = [l for l in ex[1] if l.startswith('set ')]
assert f'set {K} 66' in diff and f'set {K} 25' in diff and f'set {K} 100' not in diff, diff
lines = run(dump + read_all())
assert not refused(lines), (board, refused(lines))
check_profiles(lines, lambda n: VALUE[n], 'restore')
lines = run(['dump all', 'diff all'])
ex = exports(lines)
assert [l for l in ex[0] if l.startswith('set ')].count(f'set {K} 100') == 3, ex[0]
assert not any(l.startswith(f'set {K}') for l in ex[1]), ex[1]

# 6. save + reload.
lines = run(tune() + ['set pid_profile 3', 'save', 'reboot', ' ' * 64, 'get pid_profile', 'storage'] + read_all(),
            {'BOBFLIGHT_HOST_REBOOT_REINIT': '1'})
assert any(l.startswith('saved: ') for l in lines), lines
assert get(lines, 'pid_profile') == ['3'], lines
check_profiles(lines, lambda n: VALUE[n], 'reload')
assert [l for l in lines if l.startswith('dirty: ')] == ['dirty: 0'], lines

# 7. Armed / motor test refusals change nothing.
with tempfile.TemporaryDirectory(prefix='p5-armed-') as work:
    harness = build_harness(exe, work)
    prefix = tune() + ['set pid_profile 2']
    base = run_harness(harness, prefix + ['storage'])
    base_dirty = [l for l in base if l.startswith('dirty: ')][-1]
    for mode, reply in (('@armed', 'set failed: armed'), ('@bench', 'set failed: finish motor tests/calibration first')):
        out = run_harness(harness, prefix + [mode, f'set {K} 30', '@idle'] + read_all() + ['storage'])
        assert reply in out, (board, mode, out)
        check_profiles(out, lambda n: VALUE[n], mode)
        assert [l for l in out if l.startswith('dirty: ')][-1] == base_dirty, (board, mode)
        out = run_harness(harness, prefix + [mode, f'get {K}'])
        assert get(out, K) == ['66'], (board, mode, out)

# 8. Worst-case dump all stays well under 8192 bytes.
worst = ['set motor_direction props-in']
for n in (1, 2, 3):
    worst += [f'set pid_profile {n}', 'set pid_roll_p 10', 'set pid_pitch_i 10', 'set pid_yaw_d 10', 'set dterm_lpf_hz 1000',
              'set pid_roll_f 0.02', 'set tpa_rate 75', 'set tpa_breakpoint 95', 'set iterm_relax 1', 'set iterm_relax_cutoff_hz 50',
              'set antigravity_gain 10', 'set antigravity_cutoff_hz 50', 'set d_min_roll 0.05', 'set d_min_pitch 0.05',
              'set d_min_yaw 0.05', 'set d_min_gain 100', 'set d_min_advance 200', f'set {K} 25']
    worst += [f'set rate_profile {n}', 'set rate_max_roll 2000', 'set rate_center_pitch 2000', 'set rate_expo_yaw 1',
              'set throttle_mid 100', 'set throttle_expo 100', 'set throttle_limit_type scale',
              'set throttle_limit_percent 25', 'set throttle_boost 100']
worst += ['set pid_profile 3', 'set rate_profile 3', 'dump all']
raw = subprocess.run([exe], input=('\n'.join(worst) + '\n').encode(), stdout=subprocess.PIPE, timeout=60, check=True).stdout
start = raw.index(b'# bobflight_config:')
end = raw.index(b'# config_end: 1') + len(b'# config_end: 1\r\n')
dump_bytes = end - start
assert dump_bytes < 8192, (board, dump_bytes)
assert raw.count(b'set motor_output_limit 25') == 3, raw[start:end]

print(f'PASS P5 motor output limit CLI ({board}): {bad_count} bad values rejected, bounds, '
      f'3 independent PID profiles, defaults pid resets active profile, dump/diff/restore, save/reload, '
      f'armed/bench refusals, worst-case dump {dump_bytes} bytes')
