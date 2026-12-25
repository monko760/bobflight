# Copyright 2026 Robert Leclercq
# SPDX-License-Identifier: Apache-2.0
"""Actual host firmware CLI: P2 PID and rate profiles, per board.

3 PID profiles and 3 rate profiles; strict 1|2|3 selectors; independent values;
get/set and `defaults pid|rates|filters` act on the active profile; refusals while
armed or in a motor test change nothing; save + reload; dump all / diff all round
trip for all six profiles; full dump <= 8192 bytes."""
import os
import subprocess
import sys
import tempfile

from cli_state_harness import build_harness, run_harness

exe, board = sys.argv[1], sys.argv[2]
AXES = ('roll', 'pitch', 'yaw')
EXTRAS = ['pid_roll_f', 'pid_pitch_f', 'pid_yaw_f', 'tpa_rate', 'tpa_breakpoint', 'iterm_relax', 'iterm_relax_cutoff_hz']
P3 = ['antigravity_gain', 'antigravity_cutoff_hz', 'd_min_roll', 'd_min_pitch', 'd_min_yaw', 'd_min_gain', 'd_min_advance']
PID = [f'pid_{a}_{t}' for a in AXES for t in 'pid'] + ['dterm_lpf_hz'] + EXTRAS + P3  # P3 keys follow the N12 extras
RATE = [f'rate_{f}_{a}' for f in ('max', 'center', 'expo') for a in AXES]
SCOPE_END = ',crsf_telemetry,pid_extras,profiles,antigravity_dmin,throttle_shaping,motor_output_limit'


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


def commands(export):
    return [l for l in export if l and not l.startswith('#')]


def blocks(export, selector):
    """{profile: [lines]} for the block of one selector, profile 1 before any selector line."""
    members = PID if selector == 'pid_profile' else RATE
    cur, out, order = 1, {}, []
    for l in commands(export):
        w = l.split(' ')
        if w[0] != 'set':
            continue
        if w[1] == selector:
            cur = int(w[2])
            order.append(cur)
        elif w[1] in members:
            out.setdefault(cur, []).append(l)
    return out, order


def no_refusals(lines):
    bad = [l for l in lines if l.startswith(('set failed', 'get failed', 'unknown')) or 'refused' in l]
    assert not bad, (board, bad)


# 1. Defaults and strict selector values.
lines = run(['get pid_profile', 'get rate_profile', 'storage'])
assert get(lines, 'pid_profile') == ['1'] and get(lines, 'rate_profile') == ['1'], lines
assert next(l for l in lines if l.startswith('scope: ')).endswith(SCOPE_END), lines
BAD = ['0', '4', '10', '1.0', '2.', '.2', '1e0', '2E0', '+1', '-1', '01', '0x1', 'two', 'nan', 'inf', '1 2', '2x', '1,', '']
for sel in ('pid_profile', 'rate_profile'):
    for value in BAD:
        lines = run([f'set {sel} 2', f'set {sel} {value}', f'get {sel}'])
        assert get(lines, sel) == ['2'], (sel, value, lines)
        assert len([l for l in lines if l.startswith('ok ')]) == 1, (sel, value, lines)
        lines = run(['storage', f'set {sel} {value}', f'get {sel}', 'storage'])
        dirty = [l for l in lines if l.startswith('dirty: ')]
        assert dirty[0] == dirty[1] and get(lines, sel) == ['1'], (sel, value, lines)
    for value in '123':
        lines = run([f'set {sel} {value}', f'get {sel}'])
        assert f'ok {sel}={value}' in lines and get(lines, sel) == [value], (sel, value, lines)

# 2. Independent values: every member key gets another value in each profile.
def value(key, n):
    if key.startswith('rate_max'):
        return str(500 + 50 * n)
    if key.startswith('rate_center'):
        return str(100 + 10 * n)
    if key.startswith('rate_expo'):
        return ('0.125', '0.25', '0.5')[n - 1]
    if key == 'dterm_lpf_hz':
        return str(80 + 10 * n)
    if key == 'tpa_rate':
        return str(20 * n)
    if key == 'tpa_breakpoint':
        return str(40 + 10 * n)
    if key == 'iterm_relax':
        return str(n % 2)
    if key == 'iterm_relax_cutoff_hz':
        return str(10 * n)
    if key.endswith('_f'):
        return ('0.00390625', '0.0078125', '0.015625')[n - 1]
    if key == 'antigravity_gain':
        return ('1.5', '2.25', '3')[n - 1]
    if key == 'antigravity_cutoff_hz':
        return str(5 * n)
    if key in ('d_min_roll', 'd_min_pitch', 'd_min_yaw'):
        return ('0.015625', '0.03125', '0.046875')[n - 1]
    if key == 'd_min_gain':
        return str(30 + n)
    if key == 'd_min_advance':
        return str(20 * n)
    return ('0.125', '0.25', '0.5')[n - 1]


TUNE = []
for sel, keys in (('pid_profile', PID), ('rate_profile', RATE)):
    for n in (1, 2, 3):
        TUNE += [f'set {sel} {n}'] + [f'set {k} {value(k, n)}' for k in keys]
lines = run(TUNE)
no_refusals(lines)
for sel, keys, other in (('pid_profile', PID, 'rate_profile'), ('rate_profile', RATE, 'pid_profile')):
    for n in (2, 1, 3):
        lines = run(TUNE + [f'set {sel} {n}'] + [f'get {k}' for k in keys] + [f'get {other}', 'get min_throttle'])
        got = {k: get(lines, k)[-1] for k in keys}
        assert got == {k: value(k, n) for k in keys}, (board, sel, n, got)
        assert get(lines, other) == ['3'], lines
        assert get(lines, 'min_throttle') == get(run(['get min_throttle']), 'min_throttle'), lines  # shared setting

# 3. defaults acts on the active profile only.
for group, sel, keys in (('pid', 'pid_profile', [k for k in PID if k[-2:] in ('_p', '_i', '_d')]),
                         ('rates', 'rate_profile', RATE), ('filters', 'pid_profile', ['dterm_lpf_hz'])):
    fresh = run([f'get {k}' for k in keys])
    want = {k: get(fresh, k)[-1] for k in keys}
    lines = run(TUNE + [f'set {sel} 2', f'defaults {group}'] + [f'get {k}' for k in keys])
    no_refusals(lines)
    assert {k: get(lines, k)[-1] for k in keys} == want, (group, lines)
    for n in (1, 3):
        lines = run(TUNE + [f'set {sel} 2', f'defaults {group}', f'set {sel} {n}'] + [f'get {k}' for k in keys])
        assert {k: get(lines, k)[-1] for k in keys} == {k: value(k, n) for k in keys}, (group, n, lines)
    if group == 'pid':  # The exact pre-P2 key list: feedforward, TPA and relax stay.
        lines = run(TUNE + ['set pid_profile 2', 'defaults pid'] + [f'get {k}' for k in EXTRAS])
        assert {k: get(lines, k)[-1] for k in EXTRAS} == {k: value(k, 2) for k in EXTRAS}, lines

# 4. dump all: six full profiles, the active selectors last. Fresh and tuned round trips.
for tune, tail, active in (([], [], (1, 1)), (TUNE, ['set pid_profile 1', 'set rate_profile 2'], (1, 2)),
                           (TUNE, [], (3, 3)), (TUNE, ['set pid_profile 2', 'set rate_profile 1'], (2, 1))):
    lines = run(tune + tail + ['dump all', 'diff all', 'get pid_profile', 'get rate_profile'])
    dump, diff = exports(lines)
    # Exporting does not move the selectors.
    assert (get(lines, 'pid_profile')[-1], get(lines, 'rate_profile')[-1]) == (str(active[0]), str(active[1])), lines
    for sel, keys, want in (('pid_profile', PID, active[0]), ('rate_profile', RATE, active[1])):
        got, order = blocks(dump, sel)
        assert sorted(got) == [1, 2, 3] and all([l.split(' ')[1] for l in got[n]] == keys for n in got), (board, sel, got)
        assert order == ([1, 2, 3] if want == 3 else [1, 2, 3, want]), (sel, order)
        if tune:
            for n in (1, 2, 3):
                assert got[n] == [f'set {k} {value(k, n)}' for k in keys], (sel, n, got[n])
        got, order = blocks(diff, sel)
        if tune:
            assert order[-1:] == [want] or (want == 1 and not order), (sel, order)
        else:
            assert not got and not order, (sel, got, order)
    # Restore both kinds into a fresh board: identical dump and selectors.
    for kind, export in (('dump', dump), ('diff', diff)):
        again = run(commands(export) + ['dump all', 'diff all'])
        no_refusals(again)
        dump2, diff2 = exports(again)
        assert dump2 == dump and diff2 == diff, (board, kind, [p for p in zip(dump, dump2) if p[0] != p[1]])
    # A full dump also restores over a completely different tune.
    if not tune:
        again = run(TUNE + commands(dump) + ['dump all'])
        no_refusals(again)
        assert exports(again)[0] == dump, (board, [p for p in zip(dump, exports(again)[0]) if p[0] != p[1]])

def sets(export):
    return [l for l in commands(export) if l.startswith('set ')]


# 5. diff all: profile 1 alone needs no selector; others switch only when needed.
diff = exports(run(['set pid_roll_p 0.125', 'set rate_max_roll 600', 'diff all']))[0]
assert sets(diff) == ['set pid_roll_p 0.125', 'set rate_max_roll 600'], diff
diff = exports(run(['set pid_profile 3', 'set tpa_rate 25', 'set pid_profile 1', 'diff all']))[0]
assert sets(diff) == ['set pid_profile 3', 'set tpa_rate 25', 'set pid_profile 1'], diff
diff = exports(run(['set rate_profile 2', 'diff all']))[0]
assert sets(diff) == ['set rate_profile 2'], diff
diff = exports(run(['set pid_profile 2', 'set dterm_lpf_hz 90', 'diff all']))[0]
assert sets(diff) == ['set pid_profile 2', 'set dterm_lpf_hz 90'], diff

# 6. Size of a dump with every profile on long values.
LONG = []
for sel, keys in (('pid_profile', PID), ('rate_profile', RATE)):
    for n in (1, 2, 3):
        LONG.append(f'set {sel} {n}')
        for k in keys:
            LONG.append(f'set {k} ' + ({'tpa_rate': '75', 'tpa_breakpoint': '95', 'iterm_relax': '1', 'iterm_relax_cutoff_hz': '50',
                                       'dterm_lpf_hz': '123.456787',
                                       'antigravity_gain': '9.87654305', 'antigravity_cutoff_hz': '50', 'd_min_gain': '100',
                                       'd_min_advance': '200'}.get(k) or
                                      ('1234.56787' if k.startswith(('rate_max', 'rate_center')) else
                                       '0.0123456791' if k.startswith('rate_expo') else '0.0000123456791')))
lines = run(LONG + ['set pid_profile 1', 'set rate_profile 1', 'dump all'])
no_refusals(lines)
size = len('\r\n'.join(exports(lines)[0])) + 2
assert 4000 < size <= 8192, size

# 7. save + reload keeps all six profiles and both selectors.
lines = run(TUNE + ['set pid_profile 2', 'set rate_profile 3', 'dump all', 'save', 'reboot', ' ' * 64, 'get pid_profile', 'get rate_profile',
                    'storage', 'dump all'], {'BOBFLIGHT_HOST_REBOOT_REINIT': '1'})
assert any(l.startswith('saved: ') for l in lines), lines
before, after = exports(lines)
assert after == before, (board, 'reload', [p for p in zip(before, after) if p[0] != p[1]])
assert get(lines, 'pid_profile') == ['2'] and get(lines, 'rate_profile') == ['3'], lines
assert [l for l in lines if l.startswith('dirty: ')] == ['dirty: 0'], lines

# 8. Armed / motor test: refused, and nothing changes.
with tempfile.TemporaryDirectory(prefix='p2-armed-') as work:
    harness = build_harness(exe, work)
    prefix = ['set pid_profile 2', 'set pid_roll_p 0.25', 'set rate_profile 3', 'set rate_max_yaw 450']
    base = run_harness(harness, prefix + ['storage', 'dump all'])
    base_dirty = [l for l in base if l.startswith('dirty: ')][-1]
    clean_dirty = [l for l in run_harness(harness, ['storage']) if l.startswith('dirty: ')][-1]
    for mode, reply in (('@armed', 'set failed: armed'), ('@bench', 'set failed: finish motor tests/calibration first')):
        for sel in ('pid_profile', 'rate_profile'):
            for value_ in ('1', '2', '3', '0', 'x'):
                lines = run_harness(harness, prefix + [mode, f'set {sel} {value_}', f'get {sel}', 'storage', '@idle', 'dump all'])
                assert reply in lines, (mode, sel, value_, lines)
                assert not any(l.startswith(f'ok {sel}={value_}') for l in lines[lines.index(reply):]), lines
                assert get(lines, sel)[-1] == ('2' if sel == 'pid_profile' else '3'), (mode, sel, value_, lines)
                assert [l for l in lines if l.startswith('dirty: ')][-1] == base_dirty, (mode, sel, value_)
                assert exports(lines)[0] == exports(base)[0], (mode, sel, value_, 'settings changed')
                lines = run_harness(harness, [mode, f'set {sel} {value_}', 'storage'])
                assert [l for l in lines if l.startswith('dirty: ')][-1] == clean_dirty, (mode, sel, value_, 'dirty')
    lines = run_harness(harness, ['@armed', 'set pid_profile 2', '@idle', 'set pid_profile 2', 'get pid_profile'])
    assert get(lines, 'pid_profile')[-1] == '2', lines

print(f'PASS P2 profiles CLI ({board}): {2 * len(BAD)} bad selectors rejected, 3+3 independent profiles, defaults on the active profile, '
      f'dump/diff round trips, long dump {size} bytes, save + reload, armed + motor-test refusals change nothing')
