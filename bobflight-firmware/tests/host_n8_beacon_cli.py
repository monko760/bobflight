# Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
"""Actual host firmware CLI: N8 DShot beacon settings + beacon test.
get/set for dshot_beacon_tone (0..5), dshot_beacon_rx_lost (0|1), dshot_beacon_rx_set (0|1);
bounds / junk rejection; diff/dump lines; defaults pid|rates|filters leave them alone;
storage scope and export scope end in ,failsafe,beacon; save + reboot round trip;
beacon test [1..5] replies and refusals (beacon_disabled, invalid_tone, beacon_cooldown)."""
import os, subprocess, sys
exe, board = sys.argv[1], sys.argv[2]
def run(cmds, reinit=False):
    env = dict(os.environ)
    if reinit: env['BOBFLIGHT_HOST_REBOOT_REINIT'] = '1'
    out = subprocess.run([exe], input=('\n'.join(cmds) + '\n').encode(), stdout=subprocess.PIPE,
                         stderr=subprocess.PIPE, timeout=60, check=True, env=env).stdout.decode()
    return out.split('\r\n')
def values(lines, key):
    return [l[len(key) + 2:] for l in lines if l.startswith(key + ': ')]
KEYS = ['dshot_beacon_tone', 'dshot_beacon_rx_lost', 'dshot_beacon_rx_set']
GETALL = [f'get {k}' for k in KEYS]
def rb(lines):
    return [l for l in lines if l.split('=')[0] in KEYS and not l.startswith('ok ')]

lines = run(GETALL)
assert rb(lines) == ['dshot_beacon_tone=0', 'dshot_beacon_rx_lost=0', 'dshot_beacon_rx_set=0'], lines

lines = run(['set dshot_beacon_tone 5', 'set dshot_beacon_rx_lost 1', 'set dshot_beacon_rx_set 1'] + GETALL +
            ['set dshot_beacon_tone 0', 'set dshot_beacon_rx_lost 0', 'set dshot_beacon_rx_set 0'] + GETALL +
            ['set dshot_beacon_tone 1', 'get dshot_beacon_tone'])
oks = [l for l in lines if l.startswith('ok dshot_beacon_')]
assert oks == ['ok dshot_beacon_tone=5', 'ok dshot_beacon_rx_lost=1', 'ok dshot_beacon_rx_set=1',
               'ok dshot_beacon_tone=0', 'ok dshot_beacon_rx_lost=0', 'ok dshot_beacon_rx_set=0', 'ok dshot_beacon_tone=1'], oks
assert rb(lines) == ['dshot_beacon_tone=5', 'dshot_beacon_rx_lost=1', 'dshot_beacon_rx_set=1',
                     'dshot_beacon_tone=0', 'dshot_beacon_rx_lost=0', 'dshot_beacon_rx_set=0', 'dshot_beacon_tone=1'], rb(lines)

bad = ['set dshot_beacon_tone 6', 'set dshot_beacon_tone -1', 'set dshot_beacon_tone 1.5', 'set dshot_beacon_tone nan',
       'set dshot_beacon_tone inf', 'set dshot_beacon_tone 1e0', 'set dshot_beacon_tone abc', 'set dshot_beacon_tone +1',
       'set dshot_beacon_tone', 'set dshot_beacon_tone 0x1', 'set dshot_beacon_rx_lost 2', 'set dshot_beacon_rx_lost -1',
       'set dshot_beacon_rx_set 2', 'set dshot_beacon_rx_set on', 'set dshot_beacon_rx_set 0.5', 'set dshot_beacon_tone 5 1']
lines = run(['set dshot_beacon_tone 4', 'set dshot_beacon_rx_lost 1', 'set dshot_beacon_rx_set 1'] + bad + GETALL)
fails = [l for l in lines if l.startswith('set failed') or l == 'unknown key']
assert len(fails) == len(bad), (len(fails), fails)
assert rb(lines) == ['dshot_beacon_tone=4', 'dshot_beacon_rx_lost=1', 'dshot_beacon_rx_set=1'], rb(lines)

# diff lists only non-default keys; dump lists all three.
lines = run(['diff', 'dump'])
assert [l for l in lines if l.startswith('set dshot_beacon_')] == ['set dshot_beacon_tone 0', 'set dshot_beacon_rx_lost 0', 'set dshot_beacon_rx_set 0'], lines
lines = run(['set dshot_beacon_rx_set 1', 'set dshot_beacon_tone 2', 'diff', 'dump'])
assert [l for l in lines if l.startswith('set dshot_beacon_')] == ['set dshot_beacon_tone 2', 'set dshot_beacon_rx_set 1',
    'set dshot_beacon_tone 2', 'set dshot_beacon_rx_lost 0', 'set dshot_beacon_rx_set 1'], lines
lines = run(['storage', 'diff', 'dump'])
scopes = values(lines, 'scope') + values(lines, '# scope')
assert len(scopes) == 3 and all(s.endswith(',actual_rates,failsafe,beacon,modes_aux,level_tuning,crsf_telemetry,pid_extras,profiles,antigravity_dmin,throttle_shaping,motor_output_limit') for s in scopes), scopes
assert values(lines, 'schema') == ['14'] and values(lines, '# schema') == ['14'] * 2, lines

# defaults pid|rates|filters never touch beacon; 'defaults beacon' is an unknown group.
lines = run(['set dshot_beacon_tone 3', 'set dshot_beacon_rx_lost 1', 'set dshot_beacon_rx_set 1',
             'defaults pid', 'defaults rates', 'defaults filters', 'defaults beacon'] + GETALL)
assert 'defaults_error: unknown_group' in lines, lines
assert rb(lines) == ['dshot_beacon_tone=3', 'dshot_beacon_rx_lost=1', 'dshot_beacon_rx_set=1'], rb(lines)

# beacon test.
lines = run(['beacon test', 'beacon test 1', 'beacon test 0', 'beacon test 6', 'beacon test x', 'beacon test 1 2',
             'beacon', 'beacon foo', 'beacon test -1'])
bl = [l for l in lines if l.startswith('ok: beacon') or l.startswith('error: ')]
assert bl[0] == 'error: beacon_disabled', bl
assert sum(1 for l in bl if l == 'error: invalid_tone') >= 6, bl
lines = run(['set dshot_beacon_tone 2', 'beacon test', 'beacon test 5', 'beacon test', 'set dshot_beacon_tone 0', 'beacon test 3'])
lines2 = run(['set dshot_beacon_tone 0', 'beacon test'])
bl = [l for l in lines if l.startswith('ok: beacon') or l.startswith('error: ')]
assert bl == ['ok: beacon tone 2', 'error: beacon_cooldown', 'error: beacon_cooldown', 'error: beacon_cooldown'], bl
# save + reboot keeps all three.
PAD = ' ' * 64
lines = run(['set dshot_beacon_tone 5', 'set dshot_beacon_rx_lost 1', 'set dshot_beacon_rx_set 1',
             'save', 'reboot', PAD] + GETALL + ['storage', 'dump'], reinit=True)
assert rb(lines) == ['dshot_beacon_tone=5', 'dshot_beacon_rx_lost=1', 'dshot_beacon_rx_set=1'], rb(lines)
assert values(lines, 'state')[-1] == 'saved', lines
assert 'error: beacon_disabled' in lines2, lines2
print(f'PASS N8 beacon CLI ({board}): defaults, set/get, bounds rejection, diff/dump, scope ,failsafe,beacon, defaults groups untouched, beacon test replies/refusals/cooldown, save+reboot')
