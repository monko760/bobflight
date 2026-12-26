// Copyright 2026 Robert Leclercq. SPDX-License-Identifier: Apache-2.0
// Wave 3 Step 2: embedded HEX board identity stamp in the Configurator Flasher.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { HEX_BOARD_STAMP_FIXTURES } from './hex-board-stamp-fixtures';
import { parseIntelHex } from '../src/flasher/intelHex';
import { validateFirmwareForBoard } from '../src/flasher/firmwareValidation';
import { readHexBoardStamp, hexBoardStampProblem, hexBoardStampLabel } from '../src/flasher/hexBoardStamp';
import { BOARD_OPTIONS } from '../src/flasher/types';

const load = (name: string) => parseIntelHex(HEX_BOARD_STAMP_FIXTURES[name]);
const target = (id: string) => { const b = BOARD_OPTIONS.find(o => o.boardId === id); assert(b, `catalog ${id}`); return b!; };

const expected: Record<string, [string, string, string]> = {
  'bobflight-kakute_f7_hdv-main.hex': ['kakute_f7_hdv', 'stm32f745', 'main'],
  'bobflight-matek_f722_px-main.hex': ['matek_f722_px', 'stm32f722', 'main'],
  'bobflight-tmotor_f7_v2-main.hex': ['tmotor_f7_v2', 'stm32f722', 'main'],
  'bobflight-mltempf4-usb-diagnostic.hex': ['mltempf4', 'stm32f405', 'f405-usb-diagnostic'],
  'bobflight-custom-f405xg-usb-diagnostic.hex': ['custom_f405xg_usb', 'stm32f405', 'f405-usb-diagnostic'],
};

// 1. Valid extraction from slices of every real compiled board HEX.
for (const [name, [boardId, mcu, imageProfile]] of Object.entries(expected)) {
  const read = readHexBoardStamp(load(name));
  assert.equal(read.status, 'valid', name);
  if (read.status !== 'valid') continue;
  assert.deepEqual([read.stamp.boardId, read.stamp.mcu, read.stamp.imageProfile], [boardId, mcu, imageProfile], name);
  assert.equal(hexBoardStampProblem(read, target(boardId)), null, `${name} matches its own board`);
  assert.match(hexBoardStampLabel(read), new RegExp(`^verified board_id ${boardId}, mcu ${mcu}`));
}

// 2. Wrong board: Kakute HEX selected as T-Motor (same... different MCU) and Matek HEX selected as T-Motor (same MCU).
{
  const kakute = load('bobflight-kakute_f7_hdv-main.hex');
  const err = validateFirmwareForBoard(kakute, 'tmotor_f7_v2', 'bobflight.hex');
  assert(err && /HEX embedded board identity is board_id kakute_f7_hdv, mcu stm32f745/.test(err) && /selected target is board_id tmotor_f7_v2/.test(err), `wrong board: ${err}`);
  const matek = load('bobflight-matek_f722_px-main.hex');
  const err2 = validateFirmwareForBoard(matek, 'tmotor_f7_v2', 'firmware.hex');
  assert(err2 && /board_id matek_f722_px/.test(err2) && /selected target is board_id tmotor_f7_v2, mcu F722/.test(err2), `same-MCU wrong board: ${err2}`);
}

// 3. Wrong MCU: stamp claims stm32f745 on a board whose id matches but MCU differs.
{
  const read = readHexBoardStamp(load('bobflight-tmotor_f7_v2-main.hex'));
  assert.equal(read.status, 'valid');
  if (read.status === 'valid') {
    const problem = hexBoardStampProblem({ status: 'valid', stamp: { ...read.stamp, mcu: 'stm32f745' } }, target('tmotor_f7_v2'));
    assert(problem && /mcu stm32f745/.test(problem) && /selected target is board_id tmotor_f7_v2, mcu F722/.test(problem), `wrong MCU: ${problem}`);
    const profile = hexBoardStampProblem({ status: 'valid', stamp: { ...read.stamp, imageProfile: 'f405-usb-diagnostic' } }, target('tmotor_f7_v2'));
    assert(profile && /image_profile f405-usb-diagnostic/.test(profile), `wrong profile: ${profile}`);
  }
}

// 4. Corrupted tag: flip one CRC byte in the Kakute fixture.
{
  const img = load('bobflight-kakute_f7_hdv-main.hex');
  const read = readHexBoardStamp(img);
  assert.equal(read.status, 'valid');
  const address = read.status === 'valid' ? read.stamp.address : 0;
  const corrupted = {
    ...img,
    regions: img.regions.map(r => {
      const data = r.data.slice();
      const off = address + 111 - r.address;
      if (off >= 0 && off < data.length) data[off] ^= 0xff;
      return { ...r, data };
    }),
  };
  const bad = readHexBoardStamp(corrupted);
  assert.equal(bad.status, 'corrupt');
  const err = validateFirmwareForBoard(corrupted, 'kakute_f7_hdv', 'bobflight-kakute_f7_hdv-main.hex');
  assert(err && /embedded board identity record is corrupt/.test(err) && /CRC-32 mismatch/.test(err), `corrupt: ${err}`);
  assert.match(hexBoardStampLabel(bad), /^corrupt/);
}

// 5. Legacy / untagged HEX: no magic -> flagged, not blocked, never claimed verified.
{
  const base = 0x08000000;
  const bytes = new Uint8Array(32); const dv = new DataView(bytes.buffer);
  dv.setUint32(0, 0x20010000, true); dv.setUint32(4, base + 9, true);
  const legacy = { baseAddress: base, startAddress: base, byteLength: bytes.length, bytes, regions: [{ address: base, data: bytes }] };
  const read = readHexBoardStamp(legacy);
  assert.equal(read.status, 'untagged');
  assert.equal(validateFirmwareForBoard(legacy, 'tmotor_f7_v2', 'bobflight-tmotor_f7_v2-main.hex'), null);
  assert.match(hexBoardStampLabel(read), /^legacy\/untagged/);
  assert.equal(hexBoardStampLabel(null), 'unknown');
}

// 6. Optional: full real compiled HEX files when a local all-boards build is available.
const realDir = process.env.BOBFLIGHT_ALL_BOARDS_HEX;
if (realDir && existsSync(realDir)) {
  let n = 0;
  for (const dir of readdirSync(realDir)) for (const f of readdirSync(join(realDir, dir))) if (f.endsWith('.hex')) {
    const read = readHexBoardStamp(parseIntelHex(readFileSync(join(realDir, dir, f), 'utf8')));
    assert.equal(read.status, 'valid', f);
    if (read.status === 'valid') assert.equal(read.stamp.boardId, dir, f);
    assert.equal(validateFirmwareForBoard(parseIntelHex(readFileSync(join(realDir, dir, f), 'utf8')), dir, f), null, `${f} validates for ${dir}`);
    n++;
  }
  console.log(`real compiled HEX checked: ${n}`);
}
console.log('PASS flasher HEX board identity: extraction, wrong board, wrong MCU, corrupt tag, legacy untagged');
