/* Copyright 2026 Robert Leclercq. SPDX-License-Identifier: Apache-2.0 */
/**
 * Embedded BobFlight board identity record ("board stamp") read from a loaded Intel HEX.
 *
 * Layout (little-endian, 112 bytes, in .rodata inside the main flash image):
 *   0   8  magic "BFBID01\0"
 *   8   2  format_version = 1
 *   10  2  record_size = 112
 *   12  48 board_id       (NUL-terminated ASCII, zero padded)
 *   60  24 mcu            (NUL-terminated ASCII, lower case, e.g. stm32f745)
 *   84  24 image_profile  (NUL-terminated ASCII, e.g. main, f405-usb-diagnostic)
 *   108 4  CRC-32 (IEEE 802.3) over bytes [0, 108)
 *
 * Result is one of:
 *   valid    exactly one record, magic/version/size/strings/CRC all check out
 *   untagged no magic anywhere (legacy HEX built before the stamp existed)
 *   corrupt  magic found but the record is invalid, truncated, or appears more than once
 */
import { crc32Ieee } from "@bobflight/protocol";

export const HEX_BOARD_STAMP_MAGIC = [0x42, 0x46, 0x42, 0x49, 0x44, 0x30, 0x31, 0x00] as const;
export const HEX_BOARD_STAMP_FORMAT_VERSION = 1;
export const HEX_BOARD_STAMP_SIZE = 112;
const BOARD_ID_LEN = 48, MCU_LEN = 24, PROFILE_LEN = 24, CRC_OFFSET = 108;
const TOKEN = /^[a-z0-9_-]+$/;

export interface HexBoardStamp { boardId: string; mcu: string; imageProfile: string; address: number; crc32: number; }
export type HexBoardStampRead =
  | { status: "valid"; stamp: HexBoardStamp }
  | { status: "untagged" }
  | { status: "corrupt"; reason: string; addresses: number[] };

interface Region { address: number; data: Uint8Array }

function reader(regions: readonly Region[]) {
  const sorted = [...regions].sort((a, b) => a.address - b.address);
  return (address: number): number | undefined => {
    for (const r of sorted) {
      if (address >= r.address && address < r.address + r.data.length) return r.data[address - r.address];
    }
    return undefined;
  };
}

function field(rec: Uint8Array, offset: number, width: number, name: string): string {
  const raw = rec.subarray(offset, offset + width);
  const end = raw.indexOf(0);
  if (end <= 0) throw new Error(`${name} is not a non-empty NUL-terminated string`);
  for (let i = end; i < width; i++) if (raw[i] !== 0) throw new Error(`${name} has non-zero padding after its NUL`);
  let text = "";
  for (let i = 0; i < end; i++) {
    if (raw[i] > 0x7e) throw new Error(`${name} is not ASCII`);
    text += String.fromCharCode(raw[i]);
  }
  if (!TOKEN.test(text)) throw new Error(`${name} ${JSON.stringify(text)} is not a plain [a-z0-9_-] token`);
  return text;
}

export function readHexBoardStamp(image: { regions: readonly Region[] } | null | undefined): HexBoardStampRead {
  if (!image) return { status: "untagged" };
  const at = reader(image.regions);
  const hits: number[] = [];
  for (const region of image.regions) {
    for (let i = 0; i < region.data.length; i++) {
      if (region.data[i] !== HEX_BOARD_STAMP_MAGIC[0]) continue;
      const address = region.address + i;
      if (hits.includes(address)) continue;
      if (HEX_BOARD_STAMP_MAGIC.every((b, k) => at(address + k) === b)) hits.push(address);
    }
  }
  if (hits.length === 0) return { status: "untagged" };
  hits.sort((a, b) => a - b);
  if (hits.length > 1) return { status: "corrupt", reason: `${hits.length} board identity records found, expected exactly 1`, addresses: hits };
  const address = hits[0];
  const rec = new Uint8Array(HEX_BOARD_STAMP_SIZE);
  for (let i = 0; i < HEX_BOARD_STAMP_SIZE; i++) {
    const b = at(address + i);
    if (b === undefined) return { status: "corrupt", reason: "board identity record is truncated (missing bytes)", addresses: hits };
    rec[i] = b;
  }
  const view = new DataView(rec.buffer);
  try {
    const version = view.getUint16(8, true), size = view.getUint16(10, true);
    if (version !== HEX_BOARD_STAMP_FORMAT_VERSION) throw new Error(`unsupported board identity format_version ${version}`);
    if (size !== HEX_BOARD_STAMP_SIZE) throw new Error(`board identity record_size ${size} is not ${HEX_BOARD_STAMP_SIZE}`);
    const stored = view.getUint32(CRC_OFFSET, true);
    const actual = crc32Ieee(rec.subarray(0, CRC_OFFSET)) >>> 0;
    if (stored !== actual) throw new Error(`board identity CRC-32 mismatch (stored 0x${stored.toString(16).padStart(8, "0")}, computed 0x${actual.toString(16).padStart(8, "0")})`);
    const boardId = field(rec, 12, BOARD_ID_LEN, "board_id");
    const mcu = field(rec, 12 + BOARD_ID_LEN, MCU_LEN, "mcu");
    const imageProfile = field(rec, 12 + BOARD_ID_LEN + MCU_LEN, PROFILE_LEN, "image_profile");
    return { status: "valid", stamp: { boardId, mcu, imageProfile, address, crc32: stored } };
  } catch (e) {
    return { status: "corrupt", reason: e instanceof Error ? e.message : String(e), addresses: hits };
  }
}

/** Catalog MCU family form (F745) of a stamp MCU token (stm32f745), or null when unknown. */
export function stampMcuFamily(mcu: string): string | null {
  const s = mcu.toUpperCase().replace(/^STM32/, "");
  return /^[FH]\d{3}$/.test(s) ? s : null;
}

export interface StampTarget { boardId: string; mcu: string; imageProfile?: string }

/** Hard-block reason when a loaded HEX's stamp is corrupt or names another board/MCU/profile; null otherwise. */
export function hexBoardStampProblem(read: HexBoardStampRead, target: StampTarget): string | null {
  if (read.status === "untagged") return null;
  if (read.status === "corrupt") return `Firmware file rejected: its embedded board identity record is corrupt (${read.reason}). Rebuild or re-download the HEX for ${target.boardId}.`;
  const s = read.stamp;
  const wantProfile = target.imageProfile ?? "main";
  const family = stampMcuFamily(s.mcu);
  const problems: string[] = [];
  if (s.boardId !== target.boardId) problems.push(`board_id ${s.boardId}`);
  if (family === null || family !== target.mcu) problems.push(`mcu ${s.mcu}`);
  if (s.imageProfile !== wantProfile) problems.push(`image_profile ${s.imageProfile}`);
  if (problems.length === 0) return null;
  return `Firmware file rejected: HEX embedded board identity is board_id ${s.boardId}, mcu ${s.mcu}, image_profile ${s.imageProfile}; selected target is board_id ${target.boardId}, mcu ${target.mcu}, image_profile ${wantProfile}.`;
}

/** Short text for the Flasher "firmware file board marker" field. */
export function hexBoardStampLabel(read: HexBoardStampRead | null): string {
  if (!read) return "unknown";
  if (read.status === "untagged") return "legacy/untagged (no embedded board identity)";
  if (read.status === "corrupt") return `corrupt (${read.reason})`;
  return `verified board_id ${read.stamp.boardId}, mcu ${read.stamp.mcu}, image_profile ${read.stamp.imageProfile}`;
}

export const HEX_STAMP_LEGACY_NOTE =
  "Legacy/untagged HEX: this file has no embedded BobFlight board identity record, so its board cannot be verified from the file. Check the board selection carefully.";
export const HEX_STAMP_VERIFIED_NOTE =
  "Checked file integrity, address range, MCU family and the embedded checksummed board identity record.";
