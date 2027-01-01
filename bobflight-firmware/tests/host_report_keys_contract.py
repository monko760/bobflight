# Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
"""Report contract (safety S1): the real host firmware's `status`, `filters`,
`loop_rate` and `receiver` replies keep exactly the keys, in the same order,
that b77b845 (main before S1) sends for the same board. Values may differ
(e.g. filters_sample_hz is the gyro rate since S1); keys and order may not.
`rpm_filter` is not on b77b845; its keys in the golden were captured from
the #60 tip 04769f9 (feat/rpm-filter, before S1) host builds, and are checked
the same way. A report recorded as null in the golden would be skipped.

Golden: tests/golden/report_keys_b77b845.json, captured from b77b845 host
builds of each board with:  python3 host_report_keys_contract.py --capture <bobflight_host> <board>
Usage (ctest):  python3 host_report_keys_contract.py <bobflight_host> <board>"""
import json, os, subprocess, sys

REPORTS = ['status', 'filters', 'loop_rate', 'receiver', 'rpm_filter']
SEP = 'zz_report_sep'                       # unknown command -> "unknown — try help"
UNKNOWN = 'unknown \u2014 try help'
GOLDEN = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'golden', 'report_keys_b77b845.json')
# S2 (fix/crsf-link-loss, frozen spec): `receiver` gains exactly three keys,
# rx_link_stats, rx_link_lq, rx_loss_reason, in that order, immediately before
# receiver_end. The b77b845 golden is NOT re-captured: the expected key list is
# the golden with exactly these three keys inserted at exactly that place, so
# any other receiver key/order change still fails.
S2_RECEIVER_LINK_KEYS = ['rx_link_stats', 'rx_link_lq', 'rx_loss_reason']

def s2_expected_receiver(golden):
    keys = golden.get('receiver')
    if keys is None:
        return golden
    assert keys.count('receiver_end') == 1 and keys[-1] == 'receiver_end', keys
    assert not set(S2_RECEIVER_LINK_KEYS) & set(keys), 'golden already has S2 keys'
    print('NOTE receiver: expected = b77b845 keys + S2 rx_link_stats, rx_link_lq, rx_loss_reason right before receiver_end')
    return dict(golden, receiver=keys[:-1] + S2_RECEIVER_LINK_KEYS + ['receiver_end'])

def capture(exe):
    cmds = []
    for r in REPORTS:
        cmds += [r, SEP]
    out = subprocess.run([exe], input=('\n'.join(cmds) + '\n').encode(), stdout=subprocess.PIPE,
                         stderr=subprocess.PIPE, timeout=60, check=True).stdout.decode('utf-8')
    lines = out.split('\r\n')
    # Drop the banner (everything up to the "... ready" line).
    start = next(i for i, l in enumerate(lines) if l.endswith(' ready')) + 1
    blocks, cur = [], []
    for l in lines[start:]:
        if l == UNKNOWN:
            blocks.append(cur); cur = []
        elif l:
            cur.append(l)
    assert len(blocks) >= len(REPORTS), (len(blocks), out[:2000])
    res = {}
    # Each report's lines end at its separator's "unknown" line; an absent
    # report prints its own "unknown" line first, i.e. one extra empty block.
    i = 0
    for r in REPORTS:
        blk = blocks[i]; i += 1
        if not blk:                          # the report itself was unknown
            res[r] = None
            i += 1                           # skip the separator's (empty) block
            continue
        keys = []
        for l in blk:
            k, sep, _ = l.partition(': ')
            assert sep, f'{r}: line without "key: value": {l!r}'
            keys.append(k)
        res[r] = keys
    return res

# S3 (fix/gyro-sanity, frozen spec): `status` gains exactly two keys,
# gyro_health then gyro_sat_count, immediately after gyro_ok. The b77b845
# golden is NOT re-captured: the expected key list is the golden with exactly
# these two keys inserted at exactly that place, so any other status key/order
# change still fails.
S3_GYRO_STATUS_KEYS = ['gyro_health', 'gyro_sat_count']

def s3_expected_status(golden):
    keys = golden['status']
    assert keys.count('gyro_ok') == 1, keys
    assert not set(S3_GYRO_STATUS_KEYS) & set(keys), 'golden already has S3 keys'
    i = keys.index('gyro_ok') + 1
    print('NOTE status: expected = b77b845 keys + S3 gyro_health, gyro_sat_count right after gyro_ok')
    return dict(golden, status=keys[:i] + S3_GYRO_STATUS_KEYS + keys[i:])

# W4-001 (additive): status gains exactly one key, gyro_type, immediately
# after gyro_bind (MPU6000 | BMI270 | ICM42688 | unknown).
def w4_expected_status(golden):
    keys = golden['status']
    assert keys.count('gyro_bind') == 1, keys
    assert 'gyro_type' not in keys, 'golden already has gyro_type'
    i = keys.index('gyro_bind') + 1
    print('NOTE status: expected also has W4-001 gyro_type right after gyro_bind')
    return dict(golden, status=keys[:i] + ['gyro_type'] + keys[i:])

# N2 (feat/arm-gate-elrs-rfmode, frozen by the Config Lead): `status` gains
# exactly one key, arm_cli, immediately after arm (value pinned byte for byte
# by host_report_bytes_contract.py: `arm_cli: check`).
N2_ARM_CLI_STATUS_KEYS = ['arm_cli']

def n2_expected_status(golden):
    keys = golden['status']
    assert keys.count('arm') == 1, keys
    assert 'arm_cli' not in keys, 'golden already has arm_cli'
    i = keys.index('arm') + 1
    print('NOTE status: expected also has N2 arm_cli right after arm')
    return dict(golden, status=keys[:i] + N2_ARM_CLI_STATUS_KEYS + keys[i:])

# F2 (Audit 2, frozen by the Config Lead): status gains exactly one key,
# settings_ok, immediately after failsafe (value yes|no; no only while the
# saved settings failed to load, which blocks arming: settings-not-loaded).
F2_SETTINGS_OK_STATUS_KEYS = ['settings_ok']

def f2_expected_status(golden):
    keys = golden['status']
    assert keys.count('failsafe') == 1, keys
    assert 'settings_ok' not in keys, 'golden already has settings_ok'
    i = keys.index('failsafe') + 1
    print('NOTE status: expected also has F2 settings_ok right after failsafe')
    return dict(golden, status=keys[:i] + F2_SETTINGS_OK_STATUS_KEYS + keys[i:])

# N9 CRSF telemetry (frozen contract): `receiver` gains exactly three keys,
# telemetry_enabled, telemetry_tx_frames, telemetry_tx_errors, in that order,
# right after the S2 link keys and immediately before receiver_end.
N9_RECEIVER_TELEMETRY_KEYS = ['telemetry_enabled', 'telemetry_tx_frames', 'telemetry_tx_errors']

def n9_expected_receiver(golden):
    keys = golden.get('receiver')
    if keys is None:
        return golden
    assert keys[-1] == 'receiver_end' and keys[-4:-1] == S2_RECEIVER_LINK_KEYS, keys
    assert not set(N9_RECEIVER_TELEMETRY_KEYS) & set(keys), 'already has N9 keys'
    return dict(golden, receiver=keys[:-1] + N9_RECEIVER_TELEMETRY_KEYS + ['receiver_end'])

# Preserve the full golden ordering, with exactly one additive request list.
def expected_loop_pairs(golden):
    keys = golden['loop_rate']
    if keys is None:
        return golden
    assert keys[-2:] == ['loop_rate_gyro_spi_hz', 'loop_rate_end'], keys
    assert 'loop_rate_pairs' not in keys
    return dict(golden, loop_rate=keys[:-1] + ['loop_rate_pairs', 'loop_rate_end'])

def main():
    if sys.argv[1] == '--capture':
        exe, board = sys.argv[2], sys.argv[3]
        print(json.dumps({board: capture(exe)}, indent=1))
        return
    exe, board = sys.argv[1], sys.argv[2]
    golden = json.load(open(GOLDEN))['tmotor_f7_v2' if board=='matek_f722_px' else board]
    golden = n9_expected_receiver(s2_expected_receiver(golden))
    golden = expected_loop_pairs(golden)
    got = capture(exe)
    golden = w4_expected_status(f2_expected_status(n2_expected_status(s3_expected_status(golden))))
    notes = []
    for r in REPORTS:
        if golden[r] is None:
            notes.append(f'{r}: absent in golden, skipped')
            continue
        assert got[r] == golden[r], f'{board} {r}: keys/order changed vs b77b845\n golden {golden[r]}\n got    {got[r]}'
    print(f'PASS report keys ({board}): status/filters/loop_rate/receiver keys and order == b77b845 plus documented extensions including loop_rate_pairs, rpm_filter == #60 04769f9'
          + (' (' + '; '.join(notes) + ')' if notes else ''))

if __name__ == '__main__':
    main()
