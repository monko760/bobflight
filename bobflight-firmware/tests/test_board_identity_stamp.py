#!/usr/bin/env python3
# Copyright 2026 Robert Leclercq
# SPDX-License-Identifier: Apache-2.0
"""Wave 3 Step 2: embedded HEX board identity stamp encode/decode and rejection cases."""
import struct
import sys
import tempfile
import unittest
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import board_identity_stamp as bis  # noqa: E402

BASE = 0x08000000


def ihex(memory: dict) -> str:
    """Minimal Intel HEX writer (extended linear address + data + EOF)."""
    def rec(kind, addr, data):
        body = bytes([len(data), addr >> 8, addr & 255, kind]) + data
        return ':' + (body + bytes([(-sum(body)) & 255])).hex().upper()
    lines, upper = [], None
    addrs = sorted(memory)
    i = 0
    while i < len(addrs):
        start = addrs[i]
        chunk = [memory[start]]
        j = i + 1
        while j < len(addrs) and addrs[j] == start + len(chunk) and len(chunk) < 16 and (addrs[j] & 0xFFFF) != 0:
            chunk.append(memory[addrs[j]]); j += 1
        if upper != start >> 16:
            upper = start >> 16
            lines.append(rec(4, 0, upper.to_bytes(2, 'big')))
        lines.append(rec(0, start & 0xFFFF, bytes(chunk)))
        i = j
    lines.append(rec(1, 0, b''))
    return '\n'.join(lines) + '\n'


def image_with(records, gap_at=None):
    mem = {BASE + i: b for i, b in enumerate(bytes.fromhex('0000012009040008'))}
    addr = BASE + 0x400
    for r in records:
        for i, b in enumerate(r):
            mem[addr + i] = b
        addr += 0x200
    if gap_at is not None:
        del mem[gap_at]
    return mem


class Stamp(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, mem, name='image.hex'):
        p = self.dir / name
        p.write_text(ihex(mem), encoding='ascii')
        return p

    def test_layout_is_deterministic_and_checksummed(self):
        rec = bis.encode_record('kakute_f7_hdv', 'stm32f745', 'main')
        self.assertEqual(len(rec), 112)
        self.assertEqual(rec[:8], b'BFBID01\0')
        self.assertEqual(struct.unpack_from('<HH', rec, 8), (1, 112))
        self.assertEqual(rec[12:12 + 13], b'kakute_f7_hdv')
        self.assertEqual(struct.unpack_from('<I', rec, 108)[0], zlib.crc32(rec[:108]) & 0xFFFFFFFF)
        self.assertEqual(rec, bis.encode_record('kakute_f7_hdv', 'stm32f745', 'main'))
        self.assertEqual(bis.decode_record(rec)['mcu'], 'stm32f745')

    def test_every_board_definition_encodes(self):
        for path in sorted((ROOT / 'boards').glob('*.yaml')):
            ident = bis.expected_identity(path.stem)
            self.assertEqual(bis.decode_record(bis.encode_record(**ident))['board_id'], path.stem)

    def test_generated_c_matches_record(self):
        out = self.dir / 'stamp.c'
        bis.write_c('matek_f722_px', out)
        text = out.read_text()
        self.assertIn('SPDX-License-Identifier: Apache-2.0', text)
        self.assertIn('section(".rodata.bobflight_board_id")', text)
        data = bytes(int(x, 16) for x in text.split('{', 1)[1].split('}')[0].replace('\n', ' ').split(',') if x.strip())
        self.assertEqual(data, bis.encode_record('matek_f722_px', 'stm32f722', 'main'))

    def test_valid_extraction(self):
        p = self.write(image_with([bis.encode_record('tmotor_f7_v2', 'stm32f722', 'main')]))
        got = bis.verify(p, 'tmotor_f7_v2', 'main')
        self.assertEqual((got['board_id'], got['mcu'], got['image_profile']), ('tmotor_f7_v2', 'stm32f722', 'main'))

    def test_wrong_board_rejected(self):
        p = self.write(image_with([bis.encode_record('kakute_f7_hdv', 'stm32f745', 'main')]))
        with self.assertRaisesRegex(bis.StampError, 'embedded board_id kakute_f7_hdv does not match tmotor_f7_v2'):
            bis.verify(p, 'tmotor_f7_v2')

    def test_wrong_mcu_rejected(self):
        p = self.write(image_with([bis.encode_record('matek_f722_px', 'stm32f745', 'main')]))
        with self.assertRaisesRegex(bis.StampError, 'embedded mcu stm32f745'):
            bis.verify(p, 'matek_f722_px')

    def test_wrong_profile_rejected(self):
        p = self.write(image_with([bis.encode_record('mltempf4', 'stm32f405', 'main')]))
        with self.assertRaisesRegex(bis.StampError, 'embedded image_profile main'):
            bis.verify(p, 'mltempf4')

    def test_corrupt_crc_rejected(self):
        rec = bytearray(bis.encode_record('kakute_f7_hdv', 'stm32f745', 'main'))
        rec[110] ^= 0x01
        p = self.write(image_with([bytes(rec)]))
        self.assertEqual(bis.read_stamp(p)['status'], 'corrupt')
        with self.assertRaisesRegex(bis.StampError, 'CRC-32 mismatch'):
            bis.verify(p, 'kakute_f7_hdv')

    def test_corrupt_payload_rejected(self):
        rec = bytearray(bis.encode_record('kakute_f7_hdv', 'stm32f745', 'main'))
        rec[13] = ord('X')  # board_id changed without fixing the CRC
        p = self.write(image_with([bytes(rec)]))
        with self.assertRaisesRegex(bis.StampError, 'corrupt'):
            bis.verify(p, 'kakute_f7_hdv')

    def test_truncated_record_rejected(self):
        rec = bis.encode_record('kakute_f7_hdv', 'stm32f745', 'main')
        p = self.write(image_with([rec], gap_at=BASE + 0x400 + 50))
        with self.assertRaisesRegex(bis.StampError, 'truncated'):
            bis.verify(p, 'kakute_f7_hdv')

    def test_duplicate_records_rejected(self):
        rec = bis.encode_record('kakute_f7_hdv', 'stm32f745', 'main')
        p = self.write(image_with([rec, rec]))
        with self.assertRaisesRegex(bis.StampError, '2 board identity records'):
            bis.verify(p, 'kakute_f7_hdv')

    def test_untagged_rejected_by_verifier(self):
        p = self.write(image_with([]))
        self.assertEqual(bis.read_stamp(p)['status'], 'untagged')
        with self.assertRaisesRegex(bis.StampError, 'no embedded board identity'):
            bis.verify(p, 'kakute_f7_hdv')

    def test_bad_hex_checksum_rejected(self):
        p = self.dir / 'bad.hex'
        p.write_text(':020000040800F2\n:0400000000000120DA\n:00000001FF\n')
        with self.assertRaises(bis.StampError):
            bis.read_stamp(p)


if __name__ == '__main__':
    unittest.main()
