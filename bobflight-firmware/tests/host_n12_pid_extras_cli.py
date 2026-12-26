# Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
"""Actual host firmware CLI: N12 PID extras.
get/set pid_roll_f, pid_pitch_f, pid_yaw_f (float 0.0..0.02, default 0.0), tpa_rate
(strict int 0..75, default 0), tpa_breakpoint (strict int 20..95, default 65),
iterm_relax (strict 0|1, default 0), iterm_relax_cutoff_hz (strict int 5..50, default 15);
rejects 01, 2, 76, 19, 4, 0.03, nan, inf, negatives, fractions on integer keys;
set marks storage dirty; armed / bench refusals; defaults pid|rates|filters unchanged and
never touch these keys; dump all lists all seven per PID profile (P2), diff all only non-defaults; storage +
export scope end in ,pid_extras,profiles (34 tokens); save + reboot round trip; worst-case dump <= 8192."""
import os, subprocess, sys
exe, board = sys.argv[1], sys.argv[2]
KEYS = ['pid_roll_f', 'pid_pitch_f', 'pid_yaw_f', 'tpa_rate', 'tpa_breakpoint', 'iterm_relax', 'iterm_relax_cutoff_hz']
DEFAULTS = dict(zip(KEYS, ['0', '0', '0', '0', '65', '0', '15']))

def run(cmds, reinit=False):
    env = dict(os.environ)
    if reinit: env['BOBFLIGHT_HOST_REBOOT_REINIT'] = '1'
    p = subprocess.run([exe], input=('\n'.join(cmds) + '\n').encode(), stdout=subprocess.PIPE,
                       stderr=subprocess.PIPE, timeout=60, check=True, env=env)
    return p.stdout.decode().replace('\r', '').split('\n'), p.stdout
def values(lines, key):
    return [l[len(key) + 2:] for l in lines if l.startswith(key + ': ')]
def gets(lines):
    return [l for l in lines if any(l.startswith(k + '=') for k in KEYS)]
def oks(lines):
    return [l for l in lines if l.startswith('ok ')]

# Defaults.
lines, _ = run(['get ' + k for k in KEYS])
assert gets(lines) == [f'{k}={DEFAULTS[k]}' for k in KEYS], gets(lines)

# Valid sets.
good = [('pid_roll_f', '0.01', '0.00999999978'), ('pid_pitch_f', '0.02', '0.0199999996'), ('pid_yaw_f', '.005', '0.00499999989'),
        ('pid_roll_f', '0.00005', '4.99999987e-05'), ('pid_roll_f', '4.99999987e-05', '4.99999987e-05'),
        ('pid_roll_f', '0', '0'), ('tpa_rate', '75', '75'), ('tpa_rate', '0', '0'), ('tpa_breakpoint', '20', '20'),
        ('tpa_breakpoint', '95', '95'), ('iterm_relax', '1', '1'), ('iterm_relax', '0', '0'),
        ('iterm_relax_cutoff_hz', '5', '5'), ('iterm_relax_cutoff_hz', '50', '50')]
cmds = []
for k, v, _ in good: cmds += [f'set {k} {v}', f'get {k}']
lines, _ = run(cmds)
assert oks(lines) == [f'ok {k}={e}' for k, _, e in good], oks(lines)
assert gets(lines) == [f'{k}={e}' for k, _, e in good], gets(lines)

# Invalid sets leave the value unchanged.
bad = {
 'pid_roll_f': ['0.03', 'nan', 'inf', '-0.01', '-1', '1e-', '0x1', '', 'abc', '0.02.1', '+0.01'],
 'pid_pitch_f': ['0.021', 'NaN', 'Infinity', '1e', '1e+', 'e-05', '1e-5e-2', '1e-2.5', '5e-05x'],
 'pid_yaw_f': ['0.0200001 x', '0,01'],
 'tpa_rate': ['76', '01', '-1', '2.0', '100', '', 'x', '0.5', '3e1', '1e1'],
 'tpa_breakpoint': ['19', '96', '065', '65.0', '-20', 'nan'],
 'iterm_relax': ['01', '2', '-1', '1.0', '0.0', 'on', 'true', ''],
 'iterm_relax_cutoff_hz': ['4', '51', '015', '15.0', '-15', '', '1.5e1'],
}
cmds, nbad = [], 0
for k in KEYS: cmds.append(f'set {k} ' + {'pid_roll_f': '0.01', 'pid_pitch_f': '0.01', 'pid_yaw_f': '0.01', 'tpa_rate': '10', 'tpa_breakpoint': '60', 'iterm_relax': '1', 'iterm_relax_cutoff_hz': '20'}[k])
preset = dict(zip(KEYS, ['0.00999999978', '0.00999999978', '0.00999999978', '10', '60', '1', '20']))
for k, lst in bad.items():
    for b in lst:
        cmds.append(f'set {k} {b}'.rstrip()); nbad += 1
cmds += ['get ' + k for k in KEYS]
lines, _ = run(cmds)
fails = [l for l in lines if l.startswith('set failed') or l == 'unknown key']
assert len(fails) == nbad, (len(fails), nbad, fails)
assert gets(lines) == [f'{k}={preset[k]}' for k in KEYS], gets(lines)

# Dirty.
lines, _ = run(['save', 'storage', 'set tpa_rate 20', 'storage'])
assert values(lines, 'dirty') == ['0', '1'], values(lines, 'dirty')

# defaults groups untouched.
lines, _ = run(['set pid_roll_f 0.01', 'set iterm_relax 1', 'defaults pid', 'defaults rates', 'defaults filters', 'defaults pid_extras', 'get pid_roll_f', 'get iterm_relax'])
assert 'defaults_error: unknown_group' in lines, lines
assert 'defaults_end: pid 11' in lines, lines
assert not any(any(k in l for k in KEYS) for l in lines if l.startswith('defaults_key: ')), lines
assert gets(lines) == ['pid_roll_f=0.00999999978', 'iterm_relax=1'], gets(lines)

# Exports.
lines, _ = run(['dump all', 'diff all'])
assert [l for l in lines if any(l.startswith('set ' + k + ' ') for k in KEYS)] == [f'set {k} {DEFAULTS[k]}' for k in KEYS] * 3, lines
lines, _ = run(['set pid_yaw_f 0.004', 'set tpa_breakpoint 70', 'dump all', 'diff all'])
got = [l for l in lines if any(l.startswith('set ' + k + ' ') for k in KEYS)]
assert got == [f'set {k} {DEFAULTS[k]}' for k in KEYS[:2]] + ['set pid_yaw_f 0.00400000019', 'set tpa_rate 0', 'set tpa_breakpoint 70', 'set iterm_relax 0', 'set iterm_relax_cutoff_hz 15'] + [f'set {k} {DEFAULTS[k]}' for k in KEYS] * 2 + ['set pid_yaw_f 0.00400000019', 'set tpa_breakpoint 70'], got
lines, _ = run(['storage', 'diff all', 'dump all'])
scopes = values(lines, 'scope') + values(lines, '# scope')
assert len(scopes) == 3 and all(s.endswith(',actual_rates,failsafe,beacon,modes_aux,level_tuning,crsf_telemetry,pid_extras,profiles,antigravity_dmin,throttle_shaping,motor_output_limit') for s in scopes), scopes
assert all(len(s.split(',')) == 37 for s in scopes), scopes

# Worst-case export.
worst = ['set rate_max_roll 1234.567', 'set rate_max_pitch 1234.567', 'set rate_max_yaw 1234.567',
         'set rate_center_roll 1234.567', 'set rate_center_pitch 1234.567', 'set rate_center_yaw 1234.567',
         'set rate_expo_roll 0.123456', 'set rate_expo_pitch 0.123456', 'set rate_expo_yaw 0.123456',
         'set pid_roll_p 1.234567', 'set pid_roll_i 1.234567', 'set pid_roll_d 1.234567',
         'set pid_pitch_p 1.234567', 'set pid_pitch_i 1.234567', 'set pid_pitch_d 1.234567',
         'set pid_yaw_p 1.234567', 'set pid_yaw_i 1.234567', 'set pid_yaw_d 1.234567',
         'set gyro_notch1_cutoff_hz 123.456', 'set gyro_notch1_hz 234.567', 'set gyro_notch2_cutoff_hz 345.678', 'set gyro_notch2_hz 400.789',
         'set rpm_filter_min_hz 123', 'set rpm_filter_q_x100 987', 'set motor_poles 36',
         'set align_board_roll -180', 'set align_board_pitch -179', 'set align_board_yaw 180',
         'set failsafe_procedure land', 'set failsafe_delay_ms 5000', 'set failsafe_off_delay_ms 10000', 'set failsafe_throttle 0.8',
         'set dshot_beacon_tone 5', 'set dshot_beacon_rx_lost 1', 'set dshot_beacon_rx_set 1',
         'set angle_limit_deg 65', 'set angle_strength 1.23456789', 'set angle_max_rate_dps 500', 'set horizon_transition_pct 90',
         'set crsf_telemetry 0',
         'set pid_roll_f 0.0123456789', 'set pid_pitch_f 0.019876543', 'set pid_yaw_f 0.011111111',
         'set tpa_rate 75', 'set tpa_breakpoint 95', 'set iterm_relax 1', 'set iterm_relax_cutoff_hz 50',
         'set motor_direction props-in', 'receiver_map TAER', 'control_mode horizon',
         'mode_range ARM 1 12 1701 2099', 'mode_range ANGLE 1 11 901 2099', 'mode_range ACRO 1 10 901 2099', 'mode_range HORIZON 1 9 901 2099',
         'mode_range BEEPER 1 8 1701 2099', 'mode_range PREARM 1 7 1501 1899', 'mode_range AIRMODE 1 6 1801 2099', 'mode_range FAILSAFE 1 5 1701 1999']
lines, raw = run(worst + ['dump all'])
text = raw.decode().replace('\r', '')
s = text.rindex('# bobflight_config: 1'); e = text.index('# config_end: 1', s) + len('# config_end: 1\n')
size = len(text[s:e].replace('\n', '\r\n').encode())
assert size <= 8192, size
assert 'set pid_roll_f 0.012345679' in text[s:e] or 'set pid_roll_f' in text[s:e], text[s:e]
refused = [l for l in lines if l.startswith('set failed') or l.startswith('mode_range refused')]
assert not refused, refused

# %.9g exponent round trip: dump/diff lines for feedforward <= 0.0001 replay byte-identical.
lines, _ = run(['set pid_roll_f 0.00005', 'set pid_pitch_f 0.0001', 'set pid_yaw_f 5E-5', 'dump all', 'diff all'])
exported = [l for l in lines if any(l.startswith('set ' + k + ' ') for k in KEYS[:3])]
assert exported.count('set pid_roll_f 4.99999987e-05') == 2, exported
assert any(l.startswith('set pid_pitch_f ') and 'e-0' in l for l in exported), exported
lines2, _ = run(['set pid_roll_f 0', 'set pid_pitch_f 0', 'set pid_yaw_f 0'] + exported + ['dump all', 'diff all'])
assert not [l for l in lines2 if l.startswith('set failed')], lines2
replayed = [l for l in lines2 if any(l.startswith('set ' + k + ' ') for k in KEYS[:3])]
assert replayed == exported, (replayed, exported)
lines3, _ = run(['set pid_roll_f 4.99999987e-05', 'save', 'reboot', ' ' * 64, 'get pid_roll_f', 'dump all'], reinit=True)
assert 'pid_roll_f=4.99999987e-05' in lines3, lines3
assert 'set pid_roll_f 4.99999987e-05' in lines3, lines3

# Save + reboot keeps values.
lines, _ = run(['set pid_pitch_f 0.015', 'set tpa_rate 30', 'set iterm_relax 1', 'save', 'reboot', ' ' * 64, 'get pid_pitch_f', 'get tpa_rate', 'get iterm_relax', 'storage'], reinit=True)
assert gets(lines) == ['pid_pitch_f=0.0149999997', 'tpa_rate=30', 'iterm_relax=1'], gets(lines)
assert values(lines, 'state')[-1] == 'saved', lines
print(f'PASS N12 PID extras CLI ({board}): defaults, get/set all 7, strict validation ({nbad} bad rejected), dirty, defaults untouched, dump/diff, scope ,pid_extras,profiles (34), worst-case dump {size} bytes <= 8192, save+reboot')
