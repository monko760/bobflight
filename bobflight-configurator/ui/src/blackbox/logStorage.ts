// SPDX-License-Identifier: Apache-2.0
import type { BobFlightHost, CliCommand } from '../protocol/types';
import { canRead, canRecord, destination, inUse, pause, readLog, type Destination, type Medium } from './destination';
import { parseOnboardReply, type OnboardController } from './onboard';
import { armVerdict } from './sdDownload';

type Action = 'check' | Medium | 'prepare' | 'download' | 'start';
function requireState(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}

// Page-local RAM preference snapshot. API 2 recording status alone says nothing about NOR.
export class LogStorage {
  info: Destination | null = null;
  legacy = false;
  message = '';
  record = 1;
  job: Action | null = null;
  outstanding = false;
  private seenApi = false;
  private lastToken = 0;
  private epoch = 0;
  private abort?: AbortController;
  constructor(private host: BobFlightHost, private onboard: OnboardController,
    private changed: () => void, private resetAck: () => void,
    private save: (name: string, data: Blob) => void) {}

  get busy() { return this.job !== null; }
  get available() { return this.legacy || !!this.info && canRecord(this.info); }
  get validRecord() {
    return !!this.info && canRead(this.info) && Number.isInteger(this.record) &&
      this.record > 0 && this.record <= this.info.count!;
  }
  cancel() { this.abort?.abort(); }
  reset(disconnected: boolean) {
    this.epoch++;
    this.cancel();
    this.job = this.info = null;
    this.legacy = false;
    this.message = '';
    this.record = 1;
    if (disconnected) {
      this.outstanding = false;
      this.lastToken = 0;
      this.seenApi = false;
    }
    this.resetAck();
    this.changed();
  }

  async run(action: Action, blocked: () => boolean) {
    if (this.busy || blocked()) return;
    const previous = this.info, legacy = this.legacy, record = this.record;
    const epoch = this.epoch;
    const signal = (this.abort = new AbortController()).signal;
    const current = () => this.epoch === epoch && this.host.getConnectionStatus() === 'connected';
    const guard = () => {
      requireState(current() && !signal.aborted, 'Transfer cancelled.');
      requireState(!blocked() && !this.host.storageActionPending?.(), 'Storage action blocked.');
    };
    const send = async (cmd: CliCommand) => {
      guard();
      const raw = await this.host.sendCommand(cmd, { signal });
      // An acknowledgement can arrive after Cancel. Clean up an accepted operation
      // only on this connection, never an unrelated refused open.
      if (cmd.startsWith('blackbox nor open ') && raw.startsWith('blackbox_data_api: 1')) cleanup = true;
      if (cmd === 'blackbox nor prepare' && raw.startsWith('blackbox_dest_api: 1')) cleanup = true;
      guard();
      return raw;
    };
    let cleanup = false;
    this.job = action;
    this.message = '';
    if (action !== 'start') this.resetAck();
    this.changed();
    try {
      const raw = await send('blackbox destination');
      const old = !this.seenApi && /^unknown(?: — try help| command)?$/.test(raw.trim());
      if (!old) this.seenApi = true;
      const d = old ? null : destination(raw);
      if (d) this.outstanding = inUse(d);
      if (action === 'check') {
        this.legacy = old;
        this.info = d;
        this.record = 1;
        return;
      }
      requireState(old === legacy && d?.selected === previous?.selected && d?.bytes === previous?.bytes &&
        (!d || !inUse(d)), 'Destination changed or busy. Check destinations again.');
      if (action === 'start') {
        requireState(old || d && canRecord(d), 'Recording destination unavailable.');
        guard();
        // Existing recorder handles the guarded start and any refusal. Recheck before reuse.
        this.info = null;
        this.legacy = false;
        this.resetAck();
        const started = await this.onboard.command('blackbox start');
        if (current() && started && d && this.onboard.active) {
          const reply = await this.host.sendCommand('blackbox destination', { signal });
          if (!current()) return;
          this.info = destination(reply);
          this.outstanding = inUse(this.info);
        }
        return;
      }
      requireState(d, 'Destination selection is unavailable.');
      if (action === 'sd' || action === 'nor') {
        requireState(action === 'sd' ? d.sd : d.bound, 'Requested medium unavailable.');
        const ack = destination(await send(action === 'sd' ? 'blackbox destination sd' : 'blackbox destination nor'));
        const confirmed = destination(await send('blackbox destination'));
        requireState(ack.selected === action && confirmed.selected === action, 'Destination not confirmed.');
        this.outstanding = inUse(confirmed);
        this.info = confirmed;
        this.record = 1;
        return;
      }
      requireState(d.selected === 'nor' && d.bound, 'Onboard flash unavailable.');
      const status = parseOnboardReply(await send('blackbox status'));
      requireState(!status.active && !status.unavailable && armVerdict(await send('status')).kind === 'disarmed',
        'An idle recorder and disarmed status are required.');
      if (action === 'prepare') {
        requireState(d.state === 'unprepared', 'Check the current flash inventory.');
        const first = await send('blackbox nor prepare');
        let next = destination(first);
        const end = performance.now() + 60000;
        while (next.state === 'scanning') {
          requireState(performance.now() < end, 'Flash inventory timed out.');
          await pause(200);
          next = destination(await send('blackbox destination'));
        }
        requireState(next.selected === 'nor' && next.bytes === d.bytes, 'Flash inventory changed.');
        this.outstanding = inUse(next);
        this.info = next;
        return;
      }
      const matches = (s: Destination) => canRead(s) && s.bytes === previous?.bytes &&
        s.state === previous.state && s.writable === previous.writable && s.count === previous.count;
      requireState(this.validRecord && matches(d), 'Flash inventory changed. Check destinations again.');
      const bytes = await readLog(send, record, d.bytes, token => {
        requireState(token > this.lastToken, 'Stale flash transfer token.');
        this.lastToken = token;
      });
      cleanup = false;
      const final = destination(await send('blackbox destination'));
      requireState(matches(final), 'Flash inventory changed. File discarded.');
      guard();
      this.info = final;
      this.save('NOR-' + record + '.BBL', new Blob([bytes], { type: 'application/octet-stream' }));
      this.message = 'Record ' + record + ' verified (' + bytes.length + ' bytes). Browser download requested.';
    } catch (error) {
      if (!current()) return;
      this.info = null;
      this.legacy = false;
      this.resetAck();
      this.message = (signal.aborted ? 'Cancelled.' : String(error)) + ' Check destinations again.';
      if (cleanup) {
        this.outstanding = true;
        try {
          const reply = await this.host.sendCommand('blackbox nor cancel');
          if (!/^blackbox_data_state: discarded\r?\nblackbox_end: 1(?:\r\n?|\n)?$/.test(reply)) throw new Error();
        } catch {
          if (current()) this.message += ' Flash cleanup unconfirmed.';
        }
      }
    } finally {
      if (this.epoch === epoch) {
        this.job = null;
        this.changed();
      }
    }
  }
}
