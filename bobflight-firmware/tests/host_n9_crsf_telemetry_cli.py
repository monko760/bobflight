# Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
"""Actual host firmware CLI: N9 CRSF telemetry.
get/set crsf_telemetry (strict 0|1, default 1); rejects 01, 00, +1, 2, -1, 1.0, junk;
set marks storage dirty; defaults pid|rates|filters unchanged and never touch it;
`receiver` report adds telemetry_enabled / telemetry_tx_frames / telemetry_tx_errors
before receiver_end; dump all lists it, diff all only when 0; storage + export scope
end in ,crsf_telemetry (32 tokens); save + reboot round trip; worst-case dump <= 8192."""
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
def rb(lines):
    return [l for l in lines if l.startswith('crsf_telemetry=')]

lines, _ = run(['get crsf_telemetry'])
assert rb(lines) == ['crsf_telemetry=1'], rb(lines)
lines, _ = run(['set crsf_telemetry 0', 'get crsf_telemetry', 'set crsf_telemetry 1', 'get crsf_telemetry'])
assert [l for l in lines if l.startswith('ok ')] == ['ok crsf_telemetry=0', 'ok crsf_telemetry=1'], lines
assert rb(lines) == ['crsf_telemetry=0', 'crsf_telemetry=1'], rb(lines)

bad = ['01', '00', '+1', '2', '-1', '1.0', '0.0', 'true', 'on', 'x', '', '1 0', '0x1']
cmds = ['set crsf_telemetry 0'] + [f'set crsf_telemetry {b}'.rstrip() for b in bad] + ['get crsf_telemetry']
lines, _ = run(cmds)
fails = [l for l in lines if l.startswith('set failed') or l == 'unknown key']
assert len(fails) == len(bad), (len(fails), fails)
assert rb(lines) == ['crsf_telemetry=0'], rb(lines)

# Dirty.
lines, _ = run(['save', 'storage', 'set crsf_telemetry 0', 'storage'])
assert values(lines, 'dirty') == ['0', '1'], values(lines, 'dirty')

# Receiver report additive fields, before receiver_end.
lines, raw = run(['receiver', 'set crsf_telemetry 0', 'receiver'])
text = raw.decode().replace('\r', '')
blocks = [b for b in text.split('receiver_api: 1')[1:]]
assert len(blocks) == 2, text
for b, en in zip(blocks, ['1', '0']):
    assert f'rx_loss_reason: ' in b and f'telemetry_enabled: {en}\ntelemetry_tx_frames: 0\ntelemetry_tx_errors: 0\nreceiver_end: 1' in b, b

# defaults groups untouched.
lines, _ = run(['set crsf_telemetry 0', 'defaults pid', 'defaults rates', 'defaults filters', 'defaults telemetry', 'get crsf_telemetry'])
assert 'defaults_error: unknown_group' in lines, lines
assert 'defaults_end: pid 11' in lines, lines
assert not any('crsf_telemetry' in l for l in lines if l.startswith('defaults_key: ')), lines
assert rb(lines) == ['crsf_telemetry=0'], rb(lines)

# Exports.
lines, _ = run(['dump all', 'diff all'])
assert [l for l in lines if l.startswith('set crsf_telemetry')] == ['set crsf_telemetry 1'], lines
lines, _ = run(['set crsf_telemetry 0', 'dump all', 'diff all'])
assert [l for l in lines if l.startswith('set crsf_telemetry')] == ['set crsf_telemetry 0', 'set crsf_telemetry 0'], lines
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
         'set motor_direction props-in', 'receiver_map TAER', 'control_mode horizon',
         'mode_range ARM 1 12 1701 2099', 'mode_range ANGLE 1 11 901 2099', 'mode_range ACRO 1 10 901 2099', 'mode_range HORIZON 1 9 901 2099',
         'mode_range BEEPER 1 8 1701 2099', 'mode_range PREARM 1 7 1501 1899', 'mode_range AIRMODE 1 6 1801 2099', 'mode_range FAILSAFE 1 5 1701 1999']
lines, raw = run(worst + ['dump all'])
text = raw.decode().replace('\r', '')
s = text.rindex('# bobflight_config: 1'); e = text.index('# config_end: 1', s) + len('# config_end: 1\n')
size = len(text[s:e].replace('\n', '\r\n').encode())
assert size <= 8192, size
assert 'set crsf_telemetry 0' in text[s:e]
refused = [l for l in lines if l.startswith('set failed') or l.startswith('mode_range refused')]
assert not refused, refused

# Save + reboot keeps 0.
lines, _ = run(['set crsf_telemetry 0', 'save', 'reboot', ' ' * 64, 'get crsf_telemetry', 'storage'], reinit=True)
assert rb(lines) == ['crsf_telemetry=0'], rb(lines)
assert values(lines, 'state')[-1] == 'saved', lines
print(f'PASS N9 CRSF telemetry CLI ({board}): default 1, strict 0|1, dirty, receiver additive fields, defaults untouched, dump/diff, scope ,crsf_telemetry (32), worst-case dump {size} bytes <= 8192, save+reboot')
