// SPDX-License-Identifier: Apache-2.0
// Display only. Single configured stage, not an elapsed-time measurement.
// bobflight-firmware/src/flight/filter.c:17–49, 233–241. For the first-order
// stage H(z) = a / (1 - (1-a)z^-1), phase delay is -arg H / ω in samples.
export function phaseSamples(cutoff: number, rate: number, signal: number): number | null {
  if (![cutoff, rate, signal].every(Number.isFinite) || rate <= 0 ||
      cutoff <= 0 || cutoff >= rate / 2 || signal <= 0 || signal >= rate / 2) return null;
  const k = 4 * Math.sin(Math.PI * cutoff / rate) ** 2;
  const a = (Math.sqrt(k * k + 4 * k) - k) / 2;
  const w = 2 * Math.PI * signal / rate;
  const delay = Math.atan2((1 - a) * Math.sin(w), 1 - (1 - a) * Math.cos(w)) / w;
  return a > 0 && a < 1 && Number.isFinite(delay) && delay > 0 ? delay : null;
}
