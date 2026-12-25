# Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
"""Actual host firmware CLI: N6 radio-switch modes.
modes keeps modes_api: 2 and lists 8 rows (BEEPER, PREARM, AIRMODE, FAILSAFE disabled
0,1,1700,2100 by default); mode_range accepts the four new names with the unchanged
syntax and bounds; unknown names refused; dump all / diff all emit '# mode_count: 8'
and the new rows (diff only non-default rows); storage + export scope end in
,failsafe,beacon,modes_aux,level_tuning; save + reboot round trip of the new modes."""
import os, subprocess, sys
exe, board = sys.argv[1], sys.argv[2]
def run(cmds, reinit=False):
    env = dict(os.environ)
    if reinit: env['BOBFLIGHT_HOST_REBOOT_REINIT'] = '1'
    out = subprocess.run([exe], input=('\n'.join(cmds) + '\n').encode(), stdout=subprocess.PIPE,
                         stderr=subprocess.PIPE, timeout=60, check=True, env=env).stdout.decode()
    return out.replace('\r', '').split('\n')
def rows(lines):
    return [l for l in lines if l.startswith('mode: ')]
def values(lines, key):
    return [l[len(key) + 2:] for l in lines if l.startswith(key + ': ')]

DEFAULT_NEW = ['mode: BEEPER,0,1,1700,2100,0', 'mode: PREARM,0,1,1700,2100,0',
               'mode: AIRMODE,0,1,1700,2100,0', 'mode: FAILSAFE,0,1,1700,2100,0']
lines = run(['modes'])
assert 'modes_api: 2' in lines, lines
r = rows(lines)
assert len(r) == 8, r
assert [x.split(',')[0] for x in r] == ['mode: ARM', 'mode: ANGLE', 'mode: ACRO', 'mode: HORIZON',
                                       'mode: BEEPER', 'mode: PREARM', 'mode: AIRMODE', 'mode: FAILSAFE'], r
assert r[4:] == DEFAULT_NEW, r

# Configure each new mode; replies are the full modes snapshot.
lines = run(['mode_range BEEPER 1 3 1700 2100', 'mode_range PREARM 1 4 1500 1900',
             'mode_range AIRMODE 1 5 1800 2100', 'mode_range FAILSAFE 1 6 1700 2000'])
r = rows(lines)
assert len(r) == 32, len(r)
assert r[-4:] == ['mode: BEEPER,1,3,1700,2100,0', 'mode: PREARM,1,4,1500,1900,0',
                  'mode: AIRMODE,1,5,1800,2100,0', 'mode: FAILSAFE,1,6,1700,2000,0'], r[-4:]

bad = ['mode_range KILL 1 3 1700 2100', 'mode_range beeper 1 3 1700 2100', 'mode_range BEEPER 2 3 1700 2100',
       'mode_range PREARM 1 13 1700 2100', 'mode_range AIRMODE 1 0 1700 2100', 'mode_range FAILSAFE 1 3 800 2100',
       'mode_range FAILSAFE 1 3 1700 2200', 'mode_range BEEPER 1 3 2000 1700', 'mode_range BEEPER 1 3 1700',
       'mode_range BEEPER 1 3 1700 2100 1']
lines = run(bad + ['modes'])
refused = [l for l in lines if l.startswith('mode_range refused')]
assert len(refused) == len(bad), refused
assert 'mode_range refused: invalid mode' in refused, refused
assert rows(lines)[4:] == DEFAULT_NEW, rows(lines)

# Exports.
lines = run(['dump all', 'diff all'])
assert values(lines, '# mode_count') == ['8', '8'], values(lines, '# mode_count')
mr = [l for l in lines if l.startswith('mode_range ')]
assert mr == ['mode_range ARM 1 1 1751 2100', 'mode_range ANGLE 1 2 900 2100', 'mode_range ACRO 0 2 900 2100',
              'mode_range HORIZON 0 2 900 2100', 'mode_range BEEPER 0 1 1700 2100', 'mode_range PREARM 0 1 1700 2100',
              'mode_range AIRMODE 0 1 1700 2100', 'mode_range FAILSAFE 0 1 1700 2100'], mr
lines = run(['mode_range PREARM 1 4 1500 1900', 'diff all'])
assert [l for l in lines if l.startswith('mode_range ')] == ['mode_range PREARM 1 4 1500 1900'], lines
lines = run(['storage', 'dump all'])
scopes = values(lines, 'scope') + values(lines, '# scope')
assert len(scopes) == 2 and all(s.endswith(',actual_rates,failsafe,beacon,modes_aux,level_tuning,crsf_telemetry,pid_extras,profiles,antigravity_dmin,throttle_shaping,motor_output_limit') for s in scopes), scopes
assert scopes[0].count(',') == 36, scopes

# Save + reboot keeps the new modes; base modes unchanged.
PAD = ' ' * 64
lines = run(['mode_range BEEPER 1 3 1700 2100', 'mode_range FAILSAFE 1 6 1700 2000', 'save', 'reboot', PAD,
             'modes', 'storage'], reinit=True)
assert rows(lines)[-4:] == ['mode: BEEPER,1,3,1700,2100,0', 'mode: PREARM,0,1,1700,2100,0',
                           'mode: AIRMODE,0,1,1700,2100,0', 'mode: FAILSAFE,1,6,1700,2000,0'], rows(lines)
assert rows(lines)[-8] == 'mode: ARM,1,1,1751,2100,0', rows(lines)
assert values(lines, 'state')[-1] == 'saved', lines
print(f'PASS N6 modes CLI ({board}): 8 mode rows, new mode_range names + bounds, refusals, # mode_count: 8, scope ,modes_aux, save+reboot')
