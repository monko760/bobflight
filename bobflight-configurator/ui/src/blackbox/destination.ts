// SPDX-License-Identifier: Apache-2.0
import { crc32Ieee, formatCrc32, type CliCommand } from '@bobflight/protocol';

export type Medium = 'sd' | 'nor';
const states = ['unbound', 'unavailable', 'unprepared', 'scanning', 'cancelling', 'ready',
  'read-only', 'full', 'held', 'file', 'reading', 'error'] as const;
export interface Destination {
  selected: Medium;
  active: Medium | 'none';
  sd: boolean;
  bound: boolean;
  writable: boolean;
  state: typeof states[number];
  count: number | null;
  bytes: number;
}

function check(ok: unknown, message = 'Invalid Blackbox storage reply.'): asserts ok {
  if (!ok) throw new Error(message);
}

// Exact v1 frames only. Never combine partial responses, repeat keys or ignore trailing data.
function frame(raw: string) {
  check(raw.length <= 2048);
  const lines = raw.replace(/(?:\r\n?|\n)$/, '').split(/\r\n?|\n/);
  check(lines.pop() === 'blackbox_end: 1');
  if (lines.length === 1 && /^blackbox (refused|unavailable): /.test(lines[0])) throw new Error(lines[0]);
  function take(key: string) {
    const prefix = 'blackbox_' + key + ': ';
    const line = lines.shift();
    check(line?.startsWith(prefix));
    return line!.slice(prefix.length);
  }
  function num(key: string) {
    const value = take(key);
    check(/^(0|[1-9][0-9]{0,9})$/.test(value) && Number(value) <= 0xffffffff);
    return Number(value);
  }
  function flag(key: string) {
    const v = take(key);
    check(v === 'yes' || v === 'no');
    return v === 'yes';
  }
  return { take, num, flag, end: () => check(!lines.length) };
}

export function destination(raw: string): Destination {
  const f = frame(raw);
  check(f.num('dest_api') === 1, 'Unsupported recording destination API.');
  const selected = f.take('selected'), active = f.take('destination_active');
  check((selected === 'sd' || selected === 'nor') && (active === 'none' || active === selected));
  const sd = f.flag('sd_declared'), bound = f.flag('nor_bound'), writable = f.flag('nor_write_grant');
  const state = f.take('nor_state') as Destination['state'];
  check(states.includes(state));
  const records = f.take('nor_records');
  const count = records === 'unknown' ? null : Number(records);
  const bytes = f.num('nor_region_bytes');
  f.end();
  check(count === null || (/^(0|[1-9][0-9]{0,9})$/.test(records) && count <= bytes / 512));
  check(bytes % 512 === 0 && (bytes > 0) === bound && (!writable || bound));
  check(bound !== (state === 'unbound' || state === 'unavailable'));
  check(bound || count === null);
  if (['ready', 'read-only', 'held', 'full', 'reading'].includes(state)) check(count !== null);
  if (['unprepared', 'scanning', 'error'].includes(state)) check(count === null);
  if (state === 'ready') check(writable);
  if (state === 'read-only') check(!writable);
  return { selected, active, sd, bound, writable, state, count, bytes };
}

export function inUse(d: Destination) {
  return d.active !== 'none' || ['file', 'reading', 'scanning', 'cancelling'].includes(d.state);
}
export function canRecord(d: Destination) {
  return !inUse(d) && (d.selected === 'sd' ? d.sd : d.bound && d.writable && d.state === 'ready');
}
export function canRead(d: Destination) {
  return d.selected === 'nor' && d.bound && d.active === 'none' &&
    ['ready', 'read-only', 'held', 'full'].includes(d.state) && !!d.count;
}

type Pull = (cmd: CliCommand) => Promise<string>;
export const pause = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

// A pending reply contains no bytes. A verified reply seals the exact LL02 byte sequence.
// Never return a chunk to the caller or expose a partial file.
export async function readLog(send: Pull, record: number, region: number, claim: (token: number) => void) {
  const open = frame(await send('blackbox nor open ' + record as CliCommand));
  check(open.num('data_api') === 1 && open.take('data_state') === 'pending');
  const token = open.num('token');
  check(token && open.num('record') === record && open.num('offset') === 0);
  open.end();
  claim(token);
  const limit = Math.min(region, 32 * 1024 * 1024);
  let data = new Uint8Array(Math.min(65536, limit) + 12);
  data.set([76, 76, 48, 50]); // LL02
  new DataView(data.buffer).setUint32(4, record, true);
  let offset = 0, deadline = performance.now() + 3000;
  for (;;) {
    const f = frame(await send(('blackbox nor next ' + token + ' ' + offset) as CliCommand));
    check(performance.now() <= deadline, 'Flash read stalled.');
    check(f.num('data_api') === 1);
    const state = f.take('data_state');
    check(f.num('token') === token && f.num('record') === record && f.num('offset') === offset,
      'Flash transfer identity or offset changed.');
    if (state === 'pending') {
      f.end();
      await pause(25);
      continue;
    }
    if (state === 'verified') {
      const crc = f.take('record_crc32');
      f.end();
      new DataView(data.buffer).setUint32(8, offset, true);
      check(offset > 0 && crc === formatCrc32(crc32Ieee(data.subarray(0, offset + 12))),
        'Final record checksum or length mismatch.');
      return data.slice(12, offset + 12);
    }
    check(state === 'provisional');
    const n = f.num('length'), crc = f.take('data_crc32'), hex = f.take('data_hex');
    f.end();
    check(n > 0 && n <= 512 && n + offset <= limit && hex.length === 2 * n && /^[A-F0-9]+$/.test(hex));
    if (data.length < offset + n + 12) {
      const next = new Uint8Array(Math.min(limit + 12, data.length * 2));
      next.set(data);
      data = next;
    }
    const part = data.subarray(12 + offset, 12 + offset + n);
    for (let i = 0; i < n; i++) part[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    check(crc === formatCrc32(crc32Ieee(part)), 'Flash chunk checksum mismatch.');
    offset += n;
    deadline = performance.now() + 3000;
  }
}
