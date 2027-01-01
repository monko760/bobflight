// SPDX-License-Identifier: Apache-2.0
// The display unit is one original input step. Shift decimal text so a round
// trip never introduces a second floating-point rounding before validation.
const PLACES = 5;

export function displayPidGain(value: number): string {
  if (!Number.isFinite(value)) return "";
  const [mantissa, power = "0"] = Math.abs(value).toString().split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const digits = whole + fraction;
  const point = whole.length + Number(power) + PLACES;
  const integer = point <= 0 ? "0" : digits.padEnd(point, "0").slice(0, point).replace(/^0+(?=\d)/, "");
  const tail = ("0".repeat(Math.max(0, -point)) + digits.slice(Math.max(0, point))).replace(/0+$/, "");
  return (value < 0 ? "-" : "") + integer + (tail ? "." + tail : "");
}

// Return text for the existing numberFromInput path, including its blank state.
export function rawPidGain(input: string): string {
  const parts = /^([+-]?(?:\d+\.?\d*|\.\d+))(?:e([+-]?\d+))?$/i.exec(input.trim());
  if (!parts) return "";
  const raw = parts[1] + "e" + (Number(parts[2] ?? 0) - PLACES);
  // Both signs can underflow to zero. Only a zero mantissa represents an explicit zero.
  return Number(raw) === 0 && /[1-9]/.test(parts[1]) ? "" : raw;
}
