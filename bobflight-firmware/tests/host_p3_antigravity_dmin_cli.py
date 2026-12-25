# Copyright 2026 Robert Leclercq
# SPDX-License-Identifier: Apache-2.0
"""Actual host firmware CLI: P3 Anti-Gravity and D-Min, per board.

Seven per-PID-profile keys (antigravity_gain, antigravity_cutoff_hz, d_min_roll,
d_min_pitch, d_min_yaw, d_min_gain, d_min_advance): defaults, strict bounds and
syntax, scientific-notation float round trip, independence across PID profiles,
`defaults pid` leaves them as N12 extras are left, save + reload, dump all / diff all
for all six profiles, refusals while armed or in a motor test, scope token."""
import os
import subprocess
import sys
import tempfile

from cli_state_harness import build_harness, run_harness

exe, board = sys.argv[1], sys.argv[2]
P3 = ['antigravity_gain', 'antigravity_cutoff_hz', 'd_min_roll', 'd_min_pitch', 'd_min_yaw', 'd_min_gain', 'd_min_advance']
FLOATS = ['antigravity_gain', 'd_min_roll', 'd_min_pitch', 'd_min_yaw']
INTS = ['antigravity_cutoff_hz', 'd_min_gain', 'd_min_advance']
DEFAULTS = {'antigravity_gain': '1', 'antigravity_cutoff_hz': '5', 'd_min_roll': '0', 'd_min_pitch': '0',
            'd_min_yaw': '0', 'd_min_gain': '37', 'd_min_advance': '20'}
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
    if k == 'antigravity_gain':
        return {1: '1.5', 2: '2.25', 3: '3'}[n]
    if k == 'antigravity_cutoff_hz':
        return str(5 * n)
    if k.startswith('d_min_') and k[6:] in ('roll', 'pitch', 'yaw'):
        return {1: '0.015625', 2: '0.03125', 3: '0.046875'}[n]
    if k == 'd_min_gain':
        return str(30 + n)
    return str(20 * n)


def tune(n_profiles=(1, 2, 3)):
    out = []
    for n in n_profiles:
        out.append(f'set pid_profile {n}')
        out += [f'set {k} {value(n, k)}' for k in P3]
    return out


def check_profiles(lines, expect, why):
    """lines contain get results in profile order 1,2,3 for each key."""
    got = {k: get(lines, k) for k in P3}
    for k in P3:
        assert got[k] == [expect(n, k) for n in (1, 2, 3)], (board, why, k, got[k])


def read_all():
    out = []
    for n in (1, 2, 3):
        out.append(f'set pid_profile {n}')
        out += [f'get {k}' for k in P3]
    return out


# 1. Defaults, scope.
lines = run(['storage'] + [f'get {k}' for k in P3])
assert next(l for l in lines if l.startswith('scope: ')).endswith(SCOPE_END), lines
for k in P3:
    assert get(lines, k) == [DEFAULTS[k]], (board, k, get(lines, k))

# 2. Bounds and syntax.
BAD_FLOAT = ['nan', 'inf', '-inf', 'NaN', 'Infinity', '+1', '-1', '0x1', '1e', 'e5', '1e999', '1,5', '1.2.3', '1 2', '2x', '']
BAD = {
    'antigravity_gain': BAD_FLOAT + ['0.999', '10.001', '0', '11', '01', '.5'],
    'd_min_roll': BAD_FLOAT + ['0.0500001', '0.06', '1'],
    'antigravity_cutoff_hz': ['0', '51', '5.0', '5.5', '1e1', '01', '-1', '+5', 'nan', 'inf', '5x', ''],
    'd_min_gain': ['101', '37.0', '1e1', '01', '-1', 'nan', ''],
    'd_min_advance': ['201', '20.5', '01', '-1', 'nan', 'inf', ''],
}
BAD['d_min_pitch'] = BAD['d_min_yaw'] = BAD['d_min_roll']
bad_count = 0
for k in P3:
    for v in BAD[k]:
        lines = run([f'set {k} {v}', f'get {k}'])
        assert get(lines, k) == [DEFAULTS[k]], (board, k, v, lines)
        assert any(l.startswith('set failed') for l in lines), (board, k, v, lines)
        bad_count += 1
# Bounds accepted at the edges.
lines = run(['set antigravity_gain 10', 'get antigravity_gain', 'set antigravity_gain 1', 'get antigravity_gain',
             'set antigravity_cutoff_hz 1', 'get antigravity_cutoff_hz', 'set antigravity_cutoff_hz 50', 'get antigravity_cutoff_hz',
             'set d_min_roll 0.05', 'get d_min_roll', 'set d_min_gain 0', 'get d_min_gain', 'set d_min_gain 100', 'get d_min_gain',
             'set d_min_advance 0', 'get d_min_advance', 'set d_min_advance 200', 'get d_min_advance'])
assert not refused(lines), (board, refused(lines))
assert get(lines, 'antigravity_gain') == ['10', '1'] and get(lines, 'antigravity_cutoff_hz') == ['1', '50'], lines
assert get(lines, 'd_min_roll') == ['0.0500000007'] and get(lines, 'd_min_gain') == ['0', '100'] and get(lines, 'd_min_advance') == ['0', '200'], lines

# 3. Scientific notation round trip (N12 style).
lines = run(['set d_min_pitch 5e-05', 'get d_min_pitch', 'set d_min_yaw 0.00005', 'get d_min_yaw',
             'set d_min_roll 1.23456791e-05', 'get d_min_roll', 'set antigravity_gain 1.5e0', 'get antigravity_gain'])
assert not refused(lines), (board, refused(lines))
assert get(lines, 'd_min_pitch') == get(lines, 'd_min_yaw') and get(lines, 'd_min_pitch')[0] == '4.99999987e-05', lines
assert get(lines, 'd_min_roll') == ['1.23456794e-05'], lines
assert get(lines, 'antigravity_gain') == ['1.5'], lines
# Printed value re-parses to the same value.
printed = get(lines, 'd_min_pitch')[0]
lines = run([f'set d_min_pitch {printed}', 'get d_min_pitch'])
assert get(lines, 'd_min_pitch') == [printed], lines

# 4. Per-profile independence.
lines = run(tune() + read_all())
assert not refused(lines), (board, refused(lines))
check_profiles(lines, value, 'independence')
lines = run(tune() + ['set pid_profile 2', 'set antigravity_gain 7', 'set d_min_yaw 0.01953125'] + read_all())
def expect_changed(n, k):
    if n == 2 and k == 'antigravity_gain':
        return '7'
    if n == 2 and k == 'd_min_yaw':
        return '0.01953125'
    return value(n, k)
check_profiles(lines, expect_changed, 'profile 2 edit')

# 5. defaults pid / rates / filters leave P3 keys (same as N12 extras); bare defaults is refused.
for group in ('pid', 'rates', 'filters'):
    lines = run(tune() + ['set pid_profile 2', f'defaults {group}'] + read_all())
    check_profiles(lines, value, f'defaults {group}')
lines = run(tune() + ['defaults'] + read_all())
assert any(l.startswith('defaults failed') or 'group_required' in l for l in lines), lines
check_profiles(lines, value, 'bare defaults')

# 6. dump all / diff all carry all three PID profiles, restore round trip.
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
    elif w[1] in P3:
        seen[(cur, w[1])] = w[2]
for n in (1, 2, 3):
    for k in P3:
        assert seen.get((n, k)) == value(n, k), (board, 'dump', n, k, seen.get((n, k)))
assert dump[-2:] == ['set pid_profile 1', 'set rate_profile 1'] or dump[-1] == 'set rate_profile 1', dump[-3:]
restore = ['set ' + l[4:] if False else l for l in dump]
lines = run(restore + read_all() + ['diff all'])
assert not refused(lines), (board, refused(lines))
check_profiles(lines, value, 'restore')

# 7. save + reload.
lines = run(tune() + ['set pid_profile 3', 'save', 'reboot', ' ' * 64, 'get pid_profile', 'storage'] + read_all(),
            {'BOBFLIGHT_HOST_REBOOT_REINIT': '1'})
assert any(l.startswith('saved: ') for l in lines), lines
assert get(lines, 'pid_profile') == ['3'], lines
check_profiles(lines, value, 'reload')
assert [l for l in lines if l.startswith('dirty: ')] == ['dirty: 0'], lines

# 8. Armed / motor test refusals change nothing.
with tempfile.TemporaryDirectory(prefix='p3-armed-') as work:
    harness = build_harness(exe, work)
    prefix = tune() + ['set pid_profile 2']
    base = run_harness(harness, prefix + ['storage'])
    base_dirty = [l for l in base if l.startswith('dirty: ')][-1]
    for mode, reply in (('@armed', 'set failed: armed'), ('@bench', 'set failed: finish motor tests/calibration first')):
        for k in P3:
            out = run_harness(harness, prefix + [mode, f'set {k} {DEFAULTS[k]}', '@idle'] + read_all() + ['storage'])
            assert reply in out, (board, mode, k, out)
            check_profiles(out, value, f'{mode} {k}')
            assert [l for l in out if l.startswith('dirty: ')][-1] == base_dirty, (board, mode, k)
        # get stays readable while armed.
        out = run_harness(harness, prefix + [mode] + [f'get {k}' for k in P3])
        assert [get(out, k) for k in P3] == [[value(2, k)] for k in P3], (board, mode, out)

print(f'PASS P3 Anti-Gravity/D-Min CLI ({board}): {bad_count} bad values rejected, bounds, scientific notation, '
      f'3 independent PID profiles, defaults pid leaves P3, dump/restore, save/reload, armed/bench refusals')
