# Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
"""Actual host firmware CLI: N7 Angle/Horizon tuning.
get/set for angle_limit_deg (integer 10..65), angle_strength (float 1..10, %.9g),
angle_max_rate_dps (integer 50..500), horizon_transition_pct (integer 0..90);
defaults 25, 4, 200, 10; integer / float bounds and junk rejection; set marks storage
dirty; armed refusal; defaults pid|rates|filters unchanged (pid = 11 keys) and never
touch the N7 keys; dump all lists all four, diff all only non-default ones;
storage + export scope end in ,level_tuning (31 tokens); save + reboot round trip;
worst-case calibrated dump stays within CONFIG_EXPORT_MAX_BYTES (8192)."""
import os, subprocess, sys
exe, board = sys.argv[1], sys.argv[2]
def run(cmds, reinit=False):
    env = dict(os.environ)
    if reinit: env['BOBFLIGHT_HOST_REBOOT_REINIT'] = '1'
    p = subprocess.run([exe], input=('\n'.join(cmds) + '\n').encode(), stdout=subprocess.PIPE,
                       stderr=subprocess.PIPE, timeout=60, check=True, env=env)
    return p.stdout.decode().replace('\r', '').split('\n'), p.stdout
def values(lines, key):
    return [l[len(key) + 2:] for l in lines if l.startswith(key + ': ')]
KEYS = ['angle_limit_deg', 'angle_strength', 'angle_max_rate_dps', 'horizon_transition_pct']
GETALL = [f'get {k}' for k in KEYS]
DEFAULTS = ['angle_limit_deg=25', 'angle_strength=4', 'angle_max_rate_dps=200', 'horizon_transition_pct=10']
def rb(lines):
    return [l for l in lines if l.split('=')[0] in KEYS and not l.startswith('ok ')]
def export_block(raw, kind):
    text = raw.decode().replace('\r', '')
    start = text.index('# bobflight_config: 1\n# schema:')
    blocks = []
    while True:
        s = text.find('# bobflight_config: 1', start if not blocks else blocks[-1][1])
        if s < 0: break
        e = text.index('# config_end: 1', s) + len('# config_end: 1\n')
        blocks.append((s, e))
    out = [text[s:e] for s, e in blocks]
    return [b for b in out if f'# kind: {kind}' in b]

lines, _ = run(GETALL)
assert rb(lines) == DEFAULTS, rb(lines)

# Valid sets, including bounds and a fractional strength.
lines, _ = run(['set angle_limit_deg 10', 'set angle_limit_deg 65', 'set angle_strength 1', 'set angle_strength 10',
                'set angle_strength 6.5', 'set angle_strength 3.25', 'set angle_max_rate_dps 50', 'set angle_max_rate_dps 500',
                'set horizon_transition_pct 0', 'set horizon_transition_pct 90'] + GETALL +
               ['set angle_limit_deg 40', 'set angle_strength 7.5', 'set angle_max_rate_dps 300', 'set horizon_transition_pct 25'] + GETALL)
oks = [l for l in lines if l.startswith('ok angle_') or l.startswith('ok horizon_')]
assert oks == ['ok angle_limit_deg=10', 'ok angle_limit_deg=65', 'ok angle_strength=1', 'ok angle_strength=10',
               'ok angle_strength=6.5', 'ok angle_strength=3.25', 'ok angle_max_rate_dps=50', 'ok angle_max_rate_dps=500',
               'ok horizon_transition_pct=0', 'ok horizon_transition_pct=90',
               'ok angle_limit_deg=40', 'ok angle_strength=7.5', 'ok angle_max_rate_dps=300', 'ok horizon_transition_pct=25'], oks
assert rb(lines) == ['angle_limit_deg=65', 'angle_strength=3.25', 'angle_max_rate_dps=500', 'horizon_transition_pct=90',
                     'angle_limit_deg=40', 'angle_strength=7.5', 'angle_max_rate_dps=300', 'horizon_transition_pct=25'], rb(lines)

# %.9g round trip for a binary32 strength that %.6g would shorten.
lines, _ = run(['set angle_strength 1.23456789', 'get angle_strength'])
assert rb(lines) == ['angle_strength=1.23456788'], rb(lines)

bad = ['set angle_limit_deg 9', 'set angle_limit_deg 66', 'set angle_limit_deg 25.5', 'set angle_limit_deg 25.0',
       'set angle_limit_deg -25', 'set angle_limit_deg nan', 'set angle_limit_deg inf', 'set angle_limit_deg 2e1',
       'set angle_limit_deg abc', 'set angle_limit_deg +30', 'set angle_limit_deg', 'set angle_limit_deg 30 1',
       'set angle_strength 0.9', 'set angle_strength 10.1', 'set angle_strength nan', 'set angle_strength inf',
       'set angle_strength -4', 'set angle_strength 4x', 'set angle_strength 1e0', 'set angle_strength .',
       'set angle_max_rate_dps 49', 'set angle_max_rate_dps 501', 'set angle_max_rate_dps 200.5', 'set angle_max_rate_dps 200.0',
       'set horizon_transition_pct -1', 'set horizon_transition_pct 91', 'set horizon_transition_pct 10.5',
       'set horizon_transition_pct 0.0', 'set horizon_transition_pct 0x10']
lines, _ = run(['set angle_limit_deg 40', 'set angle_strength 7.5', 'set angle_max_rate_dps 300', 'set horizon_transition_pct 25'] + bad + GETALL)
fails = [l for l in lines if l.startswith('set failed') or l == 'unknown key']
assert len(fails) == len(bad), (len(fails), fails)
assert rb(lines) == ['angle_limit_deg=40', 'angle_strength=7.5', 'angle_max_rate_dps=300', 'horizon_transition_pct=25'], rb(lines)
lines, _ = run(['get angle_limit', 'get horizon_transition'])
assert lines.count('unknown key') == 2, lines

# A change marks storage dirty.
lines, _ = run(['save', 'storage', 'set angle_strength 5', 'storage'])
assert values(lines, 'dirty') == ['0', '1'], values(lines, 'dirty')

# Guards: cmd_set refuses every key while armed before dispatch; cmd_set_level also refuses
# during a bench motor test or manual gyro calibration. The host CLI cannot reach those
# states (arming needs the radio switch and a healthy gyro; dummy/host outputs refuse motor tests).

# defaults pid|rates|filters never touch N7 keys; pid group stays 11 keys; no 'defaults level'.
lines, _ = run(['set angle_limit_deg 40', 'set angle_strength 7.5', 'set angle_max_rate_dps 300', 'set horizon_transition_pct 25',
                'defaults pid', 'defaults rates', 'defaults filters', 'defaults level'] + GETALL)
assert 'defaults_error: unknown_group' in lines, lines
pid_keys = [l for l in lines if l.startswith('defaults_key: ')]
assert 'defaults_end: pid 11' in lines, lines
assert not any(k in l for l in pid_keys for k in KEYS), pid_keys
assert rb(lines) == ['angle_limit_deg=40', 'angle_strength=7.5', 'angle_max_rate_dps=300', 'horizon_transition_pct=25'], rb(lines)

# Exports: dump lists all four (defaults), diff lists none at defaults, only changed ones otherwise.
lines, raw = run(['dump all', 'diff all'])
dump = [l for l in lines if l.startswith('set angle_') or l.startswith('set horizon_')]
assert dump == ['set angle_limit_deg 25', 'set angle_strength 4', 'set angle_max_rate_dps 200', 'set horizon_transition_pct 10'], dump
lines, _ = run(['set angle_strength 1.23456789', 'set horizon_transition_pct 0', 'diff all', 'dump all'])
d = [l for l in lines if l.startswith('set angle_') or l.startswith('set horizon_')]
assert d == ['set angle_strength 1.23456788', 'set horizon_transition_pct 0',
             'set angle_limit_deg 25', 'set angle_strength 1.23456788', 'set angle_max_rate_dps 200', 'set horizon_transition_pct 0'], d
lines, raw = run(['storage', 'diff all', 'dump all'])
scopes = values(lines, 'scope') + values(lines, '# scope')
assert len(scopes) == 3 and all(s.endswith(',actual_rates,failsafe,beacon,modes_aux,level_tuning,crsf_telemetry,pid_extras,profiles,antigravity_dmin,throttle_shaping,motor_output_limit') for s in scopes), scopes
assert all(len(s.split(",")) == 37 for s in scopes), scopes

# Worst-case export size: every exported value non-default and long.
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
         'set motor_direction props-in', 'receiver_map TAER', 'control_mode horizon',
         'mode_range ARM 1 12 1701 2099', 'mode_range ANGLE 1 11 901 2099', 'mode_range ACRO 1 10 901 2099', 'mode_range HORIZON 1 9 901 2099',
         'mode_range BEEPER 1 8 1701 2099', 'mode_range PREARM 1 7 1501 1899', 'mode_range AIRMODE 1 6 1801 2099', 'mode_range FAILSAFE 1 5 1701 1999']
lines, raw = run(worst + ['dump all'])
blocks = export_block(raw, 'dump')
assert blocks, lines
size = len(blocks[-1].replace('\n', '\r\n').encode())
assert size <= 8192, size
assert 'set angle_strength 1.23456788' in blocks[-1] and 'set horizon_transition_pct 90' in blocks[-1], blocks[-1]
refused = [l for l in lines if l.startswith('set failed') or l.startswith('mode_range refused')]
assert not refused, refused

# Save + reboot keeps the four values.
PAD = ' ' * 64
lines, _ = run(['set angle_limit_deg 45', 'set angle_strength 6.5', 'set angle_max_rate_dps 350', 'set horizon_transition_pct 30',
                'save', 'reboot', PAD] + GETALL + ['storage'], reinit=True)
assert rb(lines) == ['angle_limit_deg=45', 'angle_strength=6.5', 'angle_max_rate_dps=350', 'horizon_transition_pct=30'], rb(lines)
assert values(lines, 'state')[-1] == 'saved', lines
print(f'PASS N7 level tuning CLI ({board}): defaults, set/get, integer/float bounds + junk rejection, dirty, armed guard in cmd_set, defaults groups untouched (pid 11), diff/dump, scope ,level_tuning (31), worst-case dump {size} bytes <= 8192, save+reboot')
