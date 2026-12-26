# Copyright 2026 Robert Leclercq
# SPDX-License-Identifier: Apache-2.0
"""Actual host firmware CLI: P4 throttle shaping and limit, per board.

Five per-rate-profile keys (throttle_mid, throttle_expo, throttle_limit_type,
throttle_limit_percent, throttle_boost): defaults, strict bounds and syntax
(throttle_limit_type is the token off|scale|clip), independence across rate
profiles, `defaults rates` resets the active rate profile's five keys,
save + reload, dump all / diff all for all six profiles with a restore round
trip, refusals while armed or in a motor test, scope token, worst-case dump size."""
import os
import subprocess
import sys
import tempfile

from cli_state_harness import build_harness, run_harness

exe, board = sys.argv[1], sys.argv[2]
P4 = ['throttle_mid', 'throttle_expo', 'throttle_limit_type', 'throttle_limit_percent', 'throttle_boost']
DEFAULTS = {'throttle_mid': '50', 'throttle_expo': '0', 'throttle_limit_type': 'off',
            'throttle_limit_percent': '100', 'throttle_boost': '0'}
SCOPE_END = ',pid_extras,profiles,antigravity_dmin,throttle_shaping,motor_output_limit'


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


def value(n, k):
    if k == 'throttle_mid':
        return {1: '35', 2: '50', 3: '70'}[n]
    if k == 'throttle_expo':
        return str(20 * n)
    if k == 'throttle_limit_type':
        return {1: 'scale', 2: 'clip', 3: 'off'}[n]
    if k == 'throttle_limit_percent':
        return str(100 - 10 * n)
    return str(25 * n)


def tune(n_profiles=(1, 2, 3)):
    out = []
    for n in n_profiles:
        out.append(f'set rate_profile {n}')
        out += [f'set {k} {value(n, k)}' for k in P4]
    return out


def check_profiles(lines, expect, why):
    got = {k: get(lines, k) for k in P4}
    for k in P4:
        assert got[k] == [expect(n, k) for n in (1, 2, 3)], (board, why, k, got[k])


def read_all():
    out = []
    for n in (1, 2, 3):
        out.append(f'set rate_profile {n}')
        out += [f'get {k}' for k in P4]
    return out


# 1. Defaults, scope.
lines = run(['storage'] + [f'get {k}' for k in P4])
assert next(l for l in lines if l.startswith('scope: ')).endswith(SCOPE_END), lines
for k in P4:
    assert get(lines, k) == [DEFAULTS[k]], (board, k, get(lines, k))

# 2. Bounds and syntax.
BAD_INT = ['nan', 'inf', '-inf', '+5', '-1', '0x1', '1e1', '1,5', '1.2.3', '1 2', '2x', '', '5.0', '5.5', '01', 'off']
BAD = {
    'throttle_mid': BAD_INT + ['101', '1000'],
    'throttle_expo': BAD_INT + ['101'],
    'throttle_boost': BAD_INT + ['101'],
    'throttle_limit_percent': BAD_INT + ['24', '0', '101', '1000'],
    'throttle_limit_type': ['0', '1', '2', 'OFF', 'Scale', 'CLIP', 'clipx', 'none', 'limit', 'off off', ''],
}
bad_count = 0
for k in P4:
    for v in BAD[k]:
        lines = run([f'set {k} {v}', f'get {k}'])
        assert get(lines, k) == [DEFAULTS[k]], (board, k, v, lines)
        assert any(l.startswith('set failed') for l in lines), (board, k, v, lines)
        bad_count += 1
lines = run(['set throttle_mid 0', 'get throttle_mid', 'set throttle_mid 100', 'get throttle_mid',
             'set throttle_expo 100', 'get throttle_expo', 'set throttle_boost 100', 'get throttle_boost',
             'set throttle_limit_percent 25', 'get throttle_limit_percent',
             'set throttle_limit_type scale', 'get throttle_limit_type', 'set throttle_limit_type clip', 'get throttle_limit_type',
             'set throttle_limit_type off', 'get throttle_limit_type'])
assert not refused(lines), (board, refused(lines))
assert get(lines, 'throttle_mid') == ['0', '100'] and get(lines, 'throttle_expo') == ['100'], lines
assert get(lines, 'throttle_boost') == ['100'] and get(lines, 'throttle_limit_percent') == ['25'], lines
assert get(lines, 'throttle_limit_type') == ['scale', 'clip', 'off'], lines
lines = run(['set throttle_limit_type scale'])
assert 'ok throttle_limit_type=scale' in lines, lines

# 3. Per-profile independence (rate profiles; PID profiles untouched).
lines = run(tune() + read_all())
assert not refused(lines), (board, refused(lines))
check_profiles(lines, value, 'independence')
lines = run(tune() + ['set rate_profile 2', 'set throttle_expo 90', 'set throttle_limit_type scale'] + read_all())
def expect_changed(n, k):
    if n == 2 and k == 'throttle_expo':
        return '90'
    if n == 2 and k == 'throttle_limit_type':
        return 'scale'
    return value(n, k)
check_profiles(lines, expect_changed, 'profile 2 edit')
lines = run(tune() + ['set pid_profile 3'] + read_all())
check_profiles(lines, value, 'pid profile switch leaves rate profiles')

# 4. defaults rates resets the ACTIVE rate profile's five keys; pid/filters leave them.
def expect_reset2(n, k):
    return DEFAULTS[k] if n == 2 else value(n, k)
lines = run(tune() + ['set rate_profile 2', 'defaults rates'] + read_all())
assert not refused(lines), (board, refused(lines))
check_profiles(lines, expect_reset2, 'defaults rates')
for group in ('pid', 'filters'):
    lines = run(tune() + ['set rate_profile 2', f'defaults {group}'] + read_all())
    check_profiles(lines, value, f'defaults {group}')

# 5. dump all / diff all carry all three rate profiles, restore round trip.
lines = run(tune() + ['set rate_profile 1', 'dump all', 'diff all'])
assert not refused(lines), (board, refused(lines))
ex = exports(lines)
assert len(ex) == 2, len(ex)
dump = [l for l in ex[0] if l.startswith('set ')]
cur, seen = 1, {}
for l in dump:
    w = l.split(' ')
    if w[1] == 'rate_profile':
        cur = int(w[2])
    elif w[1] in P4:
        seen[(cur, w[1])] = w[2]
for n in (1, 2, 3):
    for k in P4:
        assert seen.get((n, k)) == value(n, k), (board, 'dump', n, k, seen.get((n, k)))
diff = [l for l in ex[1] if l.startswith('set ')]
assert 'set throttle_limit_type scale' in diff and 'set throttle_limit_type clip' in diff, diff
lines = run(dump + read_all())
assert not refused(lines), (board, refused(lines))
check_profiles(lines, value, 'restore')
# Fresh dump lists the defaults with the enum token.
lines = run(['dump all'])
fresh = [l for l in exports(lines)[0] if l.startswith('set throttle_')]
assert fresh.count('set throttle_limit_type off') == 3 and fresh.count('set throttle_mid 50') == 3, fresh

# 6. save + reload.
lines = run(tune() + ['set rate_profile 3', 'save', 'reboot', ' ' * 64, 'get rate_profile', 'storage'] + read_all(),
            {'BOBFLIGHT_HOST_REBOOT_REINIT': '1'})
assert any(l.startswith('saved: ') for l in lines), lines
assert get(lines, 'rate_profile') == ['3'], lines
check_profiles(lines, value, 'reload')
assert [l for l in lines if l.startswith('dirty: ')] == ['dirty: 0'], lines

# 7. Armed / motor test refusals change nothing.
with tempfile.TemporaryDirectory(prefix='p4-armed-') as work:
    harness = build_harness(exe, work)
    prefix = tune() + ['set rate_profile 2']
    base = run_harness(harness, prefix + ['storage'])
    base_dirty = [l for l in base if l.startswith('dirty: ')][-1]
    for mode, reply in (('@armed', 'set failed: armed'), ('@bench', 'set failed: finish motor tests/calibration first')):
        for k in P4:
            out = run_harness(harness, prefix + [mode, f'set {k} {DEFAULTS[k]}', '@idle'] + read_all() + ['storage'])
            assert reply in out, (board, mode, k, out)
            check_profiles(out, value, f'{mode} {k}')
            assert [l for l in out if l.startswith('dirty: ')][-1] == base_dirty, (board, mode, k)
        out = run_harness(harness, prefix + [mode] + [f'get {k}' for k in P4])
        assert [get(out, k) for k in P4] == [[value(2, k)] for k in P4], (board, mode, out)

# 8. Worst-case dump all stays well under 8192 bytes.
worst = ['set motor_direction props-in']
for n in (1, 2, 3):
    worst += [f'set pid_profile {n}', 'set pid_roll_p 10', 'set pid_pitch_i 10', 'set pid_yaw_d 10', 'set dterm_lpf_hz 1000',
              'set pid_roll_f 0.02', 'set tpa_rate 75', 'set tpa_breakpoint 95', 'set iterm_relax 1', 'set iterm_relax_cutoff_hz 50',
              'set antigravity_gain 10', 'set antigravity_cutoff_hz 50', 'set d_min_roll 0.05', 'set d_min_pitch 0.05',
              'set d_min_yaw 0.05', 'set d_min_gain 100', 'set d_min_advance 200']
    worst += [f'set rate_profile {n}', 'set rate_max_roll 2000', 'set rate_center_pitch 2000', 'set rate_expo_yaw 1',
              'set throttle_mid 100', 'set throttle_expo 100', 'set throttle_limit_type scale',
              'set throttle_limit_percent 25', 'set throttle_boost 100']
worst += ['set pid_profile 3', 'set rate_profile 3', 'dump all']
raw = subprocess.run([exe], input=('\n'.join(worst) + '\n').encode(), stdout=subprocess.PIPE, timeout=60, check=True).stdout
start = raw.index(b'# bobflight_config:')
end = raw.index(b'# config_end: 1') + len(b'# config_end: 1\r\n')
dump_bytes = end - start
assert dump_bytes < 8192, (board, dump_bytes)
assert raw.count(b'set throttle_limit_type scale') == 3, raw[start:end]

print(f'PASS P4 throttle shaping CLI ({board}): {bad_count} bad values rejected, bounds, enum tokens, '
      f'3 independent rate profiles, defaults rates resets active profile, dump/restore, save/reload, '
      f'armed/bench refusals, worst-case dump {dump_bytes} bytes')
