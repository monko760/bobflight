/** SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Robert Leclercq
 * Normal STM32F405 application image rules, matching bobflight-firmware/cmake/stm32f405.ld:
 * vectors in sector 0, settings in sectors 1 and 2, application from sector 3 to 1 MiB.
 */
import type { ParsedHex } from './intel-hex';

export const F405_MAIN_IMAGE = {
  base: 0x08000000,
  applicationEnd: 0x08100000,
  settingsStart: 0x08004000,
  settingsEnd: 0x0800c000,
  stack: 0x20020000,
} as const;
const VECTOR_BYTES = 392; // 16 core vectors + 82 interrupts
const STAMP = { size: 112, mcuAt: 60, profileAt: 84 };

function textAt(data: Uint8Array, at: number, text: string): boolean {
  if (at + text.length > data.length) return false;
  for (let i = 0; i < text.length; i++) if (data[at + i] !== text.charCodeAt(i)) return false;
  return true;
}

/** Board identity record of an STM32F405 main image. Every such image has one, so
 *  anything without it is not accepted as normal F405 firmware. */
export function hasF405MainStamp(image: ParsedHex): boolean {
  for (const { data } of image.regions)
    for (let i = data.indexOf(0x42); i >= 0 && i + STAMP.size <= data.length; i = data.indexOf(0x42, i + 1))
      if (textAt(data, i, 'BFBID01\0') && textAt(data, i + STAMP.mcuAt, 'stm32f405\0') && textAt(data, i + STAMP.profileAt, 'main\0')) return true;
  return false;
}

export function validateF405MainImage(image: ParsedHex): void {
  const p = F405_MAIN_IMAGE;
  if (image.mcu !== undefined && image.mcu !== 'F405') throw new Error('Firmware MCU tag must match F405.');
  if (image.baseAddress !== p.base || image.bytes.length < VECTOR_BYTES || !image.regions.length)
    throw new Error('F405 image must include the application vector table at 0x08000000.');
  let previous: number = p.base;
  for (const r of [...image.regions].sort((a, b) => a.address - b.address)) {
    const end = r.address + r.data.length;
    if (!Number.isSafeInteger(r.address) || !Number.isSafeInteger(end) || !r.data.length || r.address < previous || end > p.applicationEnd || end > p.base + image.bytes.length)
      throw new Error('F405 image ranges overlap, are empty, or leave the 1 MiB application window.');
    if (r.address < p.settingsEnd && end > p.settingsStart) throw new Error('F405 image overlaps the reserved settings sectors.');
    for (let i = 0; i < r.data.length; i++)
      if (image.bytes[r.address - p.base + i] !== r.data[i]) throw new Error('F405 image bytes and programmed regions disagree.');
    previous = end;
  }
  const mapped = (a: number) => image.regions.some(r => a >= r.address && a < r.address + r.data.length);
  for (let i = 0; i < VECTOR_BYTES; i++) if (!mapped(p.base + i)) throw new Error('F405 vector table contains missing bytes.');
  const v = new DataView(image.bytes.buffer, image.bytes.byteOffset, image.bytes.byteLength);
  if (v.getUint32(0, true) !== p.stack) throw new Error('Initial stack pointer does not match the BobFlight F405 build policy.');
  const reset = v.getUint32(4, true);
  if (!(reset & 1) || !mapped((reset & ~1) >>> 0)) throw new Error('Reset vector is not a mapped Thumb application address.');
  if (image.entryAddress !== undefined && (!Number.isSafeInteger(image.entryAddress) || !mapped((image.entryAddress & ~1) >>> 0)))
    throw new Error('HEX entry address is outside programmed application data.');
  if (!hasF405MainStamp(image)) throw new Error('F405 firmware has no embedded board identity record.');
}
