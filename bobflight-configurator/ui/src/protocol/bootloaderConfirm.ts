/**
 * Shared CLI `bl` / `bl discard` confirmation copy and reply handling.
 * SPDX-License-Identifier: Apache-2.0
 *
 * CliPage and FlasherPage must use the same confirmation text and the same
 * refusal rules. USB disconnect is never treated as proof of DFU.
 */

import { isBootloaderCommand, parseCliInput, type CliCommand } from "./types";

/** Exact confirmation body used by the CliPage `bl` dialog. */
export function bootloaderConfirmMessage(cmd: CliCommand): string {
  const discard = cmd === "bl discard"
    ? " DISCARD explicitly accepts losing unsaved configuration; it does not bypass firmware safety checks."
    : " Back up diff all and save supported settings first; dirty configuration will be refused.";
  return `Remove propellers; USB only. Request ST ROM bootloader entry? No automatic save. Unsaved calibration/settings and RAM-only values are lost on reset.${discard} Verify actual STM32 DFU separately; USB disconnect alone is not proof.`;
}

export function bootloaderConfirmTitle(cmd: CliCommand): string {
  return `Confirm ${cmd}`;
}

export function bootloaderConfirmLabel(cmd: CliCommand): string {
  return `Send ${cmd}`;
}

/** Parse a bootloader command through the same allowlist as the CLI page. */
export function parseBootloaderCommand(raw: string): CliCommand | null {
  const cmd = parseCliInput(raw);
  return cmd && isBootloaderCommand(cmd) ? cmd : null;
}

export function isBootloaderRefusal(reply: string): boolean {
  return /(?:^|\n)\s*bl refused:/m.test(reply) || /(?:^|\n)\s*bl unavailable:/m.test(reply);
}

export function isBootloaderResetAck(reply: string): boolean {
  return /bl: resetting to ST ROM bootloader/.test(reply);
}

/** First `bl refused:` / `bl unavailable:` line, word for word, or null. */
export function bootloaderRefusalLine(reply: string): string | null {
  for (const line of reply.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("bl refused:") || trimmed.startsWith("bl unavailable:")) return trimmed;
  }
  return null;
}

export const BOOTLOADER_RESET_NOTE =
  "Reset acknowledged; verify STM32 DFU 0483:DF11 separately. Serial disconnect alone does not prove DFU.";

export const BOOTLOADER_UNVERIFIED_NOTE =
  "Request not verified; do not retry automatically. Check the firmware reply and actual USB DFU device before proceeding.";

export const SELECT_STM32_BOOTLOADER_PROMPT =
  "Select STM32 BOOTLOADER (0483:DF11)";
