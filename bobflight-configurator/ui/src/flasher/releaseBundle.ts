// Copyright 2026 Robert Leclercq. SPDX-License-Identifier: Apache-2.0
/**
 * Release HEX bundle loader/validator (Wave 3 Step 6).
 *
 * Consumes the boards.json manifest (schema_version 1) written by
 * bobflight-firmware/scripts/build_all_boards.py together with the .hex files the
 * user selects locally (multi-file or folder picker). No server is involved.
 *
 * boards.json shape:
 *   { schema_version: 1, ok: boolean,
 *     flashable: [{ board_id, image_profile, hex, sha256 }],
 *     boards: [{ board_id, display_name, support, image_profile, mcu, result, hex, sha256, manifest, board_stamp?, log }] }
 *
 * A bundle HEX is accepted only when:
 *   - schema_version === 1 and ok !== false,
 *   - the selected board has a flashable entry with hex + sha256,
 *   - the SHA-256 of the HEX file bytes equals the manifest sha256,
 *   - the HEX carries exactly one valid BFBID01 stamp whose board_id, mcu and
 *     image_profile equal the manifest entry AND the selected target board.
 */
import { parseIntelHex } from "./intelHex";
import { readHexBoardStamp, hexBoardStampProblem, type HexBoardStamp } from "./hexBoardStamp";
import type { ParsedHex } from "./types";

export interface BundleFile {
  /** File name, or path relative to the picked folder (webkitRelativePath). */
  name: string;
  bytes: Uint8Array;
}

export interface BundleEntry {
  boardId: string;
  mcu: string | null;
  imageProfile: string;
  hex: string;
  sha256: string;
}

export interface BundleManifest {
  entries: BundleEntry[];
}

export interface BundleTarget {
  boardId: string;
  /** Short MCU form used by the Flasher, e.g. F745. */
  mcu: string;
  imageProfile?: string;
}

export type BundleResult =
  | { ok: true; fileName: string; text: string; parsed: ParsedHex; entry: BundleEntry; stamp: HexBoardStamp; sha256: string; message: string }
  | { ok: false; error: string };

const SHA256_RE = /^[0-9a-f]{64}$/;
const ID_RE = /^[a-z0-9_-]+$/;

const fail = (error: string): BundleResult => ({ ok: false, error });

export function parseReleaseManifest(text: string): { ok: true; manifest: BundleManifest } | { ok: false; error: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: "boards.json is not valid JSON." };
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, error: "boards.json is not a manifest object." };
  const m = data as Record<string, unknown>;
  if (m.schema_version !== 1) return { ok: false, error: `Unsupported boards.json schema_version ${JSON.stringify(m.schema_version ?? null)}; this Configurator reads schema_version 1.` };
  if (m.ok === false) return { ok: false, error: "boards.json reports a failed all-boards build (ok: false); do not use its HEX files." };
  if (!Array.isArray(m.flashable)) return { ok: false, error: "boards.json has no flashable list." };
  const boards = Array.isArray(m.boards) ? (m.boards as Record<string, unknown>[]) : [];
  const entries: BundleEntry[] = [];
  const seen = new Set<string>();
  for (const raw of m.flashable as unknown[]) {
    if (!raw || typeof raw !== "object") return { ok: false, error: "boards.json flashable list has a malformed entry." };
    const e = raw as Record<string, unknown>;
    const boardId = e.board_id;
    if (typeof boardId !== "string" || !ID_RE.test(boardId)) return { ok: false, error: "boards.json flashable entry has an invalid board_id." };
    if (seen.has(boardId)) return { ok: false, error: `boards.json lists ${boardId} more than once.` };
    seen.add(boardId);
    if (typeof e.image_profile !== "string" || !ID_RE.test(e.image_profile)) return { ok: false, error: `boards.json entry ${boardId} has an invalid image_profile.` };
    if (typeof e.hex !== "string" || !/\.hex$/i.test(e.hex) || e.hex.includes("..")) return { ok: false, error: `boards.json entry ${boardId} has an invalid hex path.` };
    if (typeof e.sha256 !== "string" || !SHA256_RE.test(e.sha256)) return { ok: false, error: `boards.json entry ${boardId} has a missing or invalid sha256.` };
    const row = boards.find((b) => b && b.board_id === boardId);
    let mcu: string | null = null;
    if (row) {
      if (row.result !== undefined && row.result !== "hex") return { ok: false, error: `boards.json says ${boardId} did not produce a HEX (result ${String(row.result)}).` };
      if (typeof row.sha256 === "string" && row.sha256 !== e.sha256) return { ok: false, error: `boards.json sha256 for ${boardId} differs between the flashable list and the boards list.` };
      if (typeof row.hex === "string" && row.hex !== e.hex) return { ok: false, error: `boards.json hex path for ${boardId} differs between the flashable list and the boards list.` };
      if (typeof row.image_profile === "string" && row.image_profile !== e.image_profile) return { ok: false, error: `boards.json image_profile for ${boardId} differs between the flashable list and the boards list.` };
      if (typeof row.mcu === "string") mcu = row.mcu.toLowerCase();
      const st = row.board_stamp as Record<string, unknown> | undefined;
      if (st && typeof st === "object") {
        if (st.board_id !== boardId || st.image_profile !== e.image_profile || (mcu && st.mcu !== mcu)) {
          return { ok: false, error: `boards.json board_stamp for ${boardId} does not match its own entry.` };
        }
      }
    }
    entries.push({ boardId, mcu, imageProfile: e.image_profile, hex: e.hex, sha256: e.sha256 });
  }
  return { ok: true, manifest: { entries } };
}

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Pure SHA-256 (FIPS 180-4), used when crypto.subtle is unavailable (non-secure contexts). */
export function sha256HexPure(bytes: Uint8Array): string {
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const bitLen = bytes.length * 8;
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 4, bitLen >>> 0, false);
  dv.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000), false);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, "0")).join("");
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    try {
      const copy = new Uint8Array(bytes.length);
      copy.set(bytes);
      const digest = await subtle.digest("SHA-256", copy);
      return Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, "0")).join("");
    } catch {
      /* fall through to the pure implementation */
    }
  }
  return sha256HexPure(bytes);
}

const baseName = (p: string) => p.replace(/\\/g, "/").split("/").pop() ?? p;
const normPath = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "");

function findFile(files: readonly BundleFile[], want: string): BundleFile | undefined {
  const w = normPath(want);
  const byPath = files.find((f) => normPath(f.name) === w || normPath(f.name).endsWith("/" + w));
  if (byPath) return byPath;
  const same = files.filter((f) => baseName(f.name) === baseName(w));
  return same.length === 1 ? same[0] : undefined;
}

export async function loadReleaseBundleHex(
  files: readonly BundleFile[],
  target: BundleTarget | null | undefined,
): Promise<BundleResult> {
  if (!target || !target.boardId) return fail("Select a target board before loading a release HEX bundle.");
  const manifests = files.filter((f) => baseName(f.name).toLowerCase() === "boards.json");
  if (manifests.length === 0) return fail("No boards.json found in the selected files. Select the all-boards output folder (boards.json plus the hex/ folder).");
  if (manifests.length > 1) return fail("More than one boards.json was selected; select a single release bundle.");
  const parsedManifest = parseReleaseManifest(new TextDecoder().decode(manifests[0].bytes));
  if (!parsedManifest.ok) return parsedManifest;
  const entry = parsedManifest.manifest.entries.find((e) => e.boardId === target.boardId);
  if (!entry) return fail(`boards.json has no flashable HEX for the selected board ${target.boardId}.`);
  const wantProfile = target.imageProfile ?? "main";
  if (entry.imageProfile !== wantProfile) return fail(`boards.json lists ${target.boardId} as image_profile ${entry.imageProfile}, but the selected target uses ${wantProfile}.`);
  const targetMcu = "stm32" + target.mcu.toLowerCase().replace(/^stm32/, "");
  if (entry.mcu && entry.mcu !== targetMcu) return fail(`boards.json lists ${target.boardId} as mcu ${entry.mcu}, but the selected target is ${targetMcu}.`);
  const hexFile = findFile(files, entry.hex);
  if (!hexFile) return fail(`The HEX for ${target.boardId} (${entry.hex}) is missing from the selected files.`);
  const sha = await sha256Hex(hexFile.bytes);
  if (sha !== entry.sha256) return fail(`SHA-256 mismatch for ${baseName(entry.hex)}: file is ${sha}, boards.json says ${entry.sha256}. The file was changed or does not belong to this bundle.`);
  const text = new TextDecoder().decode(hexFile.bytes);
  let parsed: ParsedHex;
  try {
    parsed = parseIntelHex(text);
  } catch (err) {
    return fail(`${baseName(entry.hex)} is not a valid Intel HEX: ${err instanceof Error ? err.message : String(err)}`);
  }
  const read = readHexBoardStamp(parsed);
  if (read.status !== "valid") {
    return fail(read.status === "untagged"
      ? `${baseName(entry.hex)} has no embedded BFBID01 board identity record; a release bundle HEX must be stamped.`
      : `${baseName(entry.hex)} has a corrupt embedded BFBID01 board identity record (${read.reason}).`);
  }
  const s = read.stamp;
  const problem = hexBoardStampProblem(read, { boardId: target.boardId, mcu: target.mcu, imageProfile: wantProfile });
  if (problem) return fail(`BFBID01 stamp mismatch: ${problem}`);
  if (s.boardId !== entry.boardId || s.imageProfile !== entry.imageProfile || (entry.mcu && s.mcu !== entry.mcu)) {
    return fail(`BFBID01 stamp mismatch: HEX stamp is board_id ${s.boardId}, mcu ${s.mcu}, image_profile ${s.imageProfile}; boards.json entry is board_id ${entry.boardId}, mcu ${entry.mcu ?? "unknown"}, image_profile ${entry.imageProfile}.`);
  }
  return {
    ok: true,
    fileName: baseName(entry.hex),
    text,
    parsed,
    entry,
    stamp: s,
    sha256: sha,
    message: `Release bundle HEX verified for ${entry.boardId}: SHA-256 matches boards.json and the BFBID01 stamp matches the manifest and the selected target.`,
  };
}

export type BundleStatus = { ok: boolean; text: string } | null;
export type BundleStatusEvent =
  | { type: "board-change"; previous: string; next: string }
  | { type: "file-pick"; fromBundle: boolean };

export function reduceBundleStatus(status: BundleStatus, event: BundleStatusEvent): BundleStatus {
  if (event.type === "board-change") return event.previous === event.next ? status : null;
  return event.fromBundle ? status : null;
}
