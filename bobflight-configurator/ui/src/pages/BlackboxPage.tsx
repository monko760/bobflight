/* Copyright 2026 Robert Leclercq. SPDX-License-Identifier: Apache-2.0 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useHost } from '../hooks/useHost';
import { RecordingAvailability } from '../components/RecordingAvailability';
import { Recorder, QUERIES, csv, type Query } from '../blackbox/recorder';
import { SdCardController, type SdCommand } from '../blackbox/sd-card';
import {
  OnboardController,
  ONBOARD_API1_TARGET_LABEL,
  describeOnboardApi1Target,
  describeOnboardRate,
  formatOnboardDropPct,
  formatOnboardHz,
  formatOnboardRateReason,
  onboardAutoLowered,
  onboardEffectiveHz,
  type OnboardCommand,
} from '../blackbox/onboard';
import { NorReport } from '../components/NorReport';
import { SdDownloadController, downloadBlockedReason, storageBlock } from '../blackbox/sdDownload';
import { LogStorage } from '../blackbox/logStorage';
import { canRead } from '../blackbox/destination';
import { saveBlobFile } from '../blackbox/saveBlob';
import { BLACKBOX_COUNTER_KEYS, STATUS_COUNTER_KEYS, verbatimCounters } from '../blackbox/fcCounters';
import { OpenLocalLog } from '../components/OpenLocalLog';
import { BlackboxTraceViewer } from '../components/BlackboxTraceViewer';
import { BLACKBOX_TRACE_MAX_BYTES, BlackboxTraceError, parseBlackboxTrace, type BlackboxTrace } from '@bobflight/protocol';

export function BlackboxPage({ visible }: { visible: boolean }) {
  const { host, connectionStatus, postFlashGate, status, refreshStatus } = useHost();
  const recorder = useMemo(() => new Recorder(host), [host]);
  const sd = useMemo(() => new SdCardController(host), [host]);
  const onboard = useMemo(() => new OnboardController(host), [host]);

  const [, render] = useState(0);
  const [queries, setQueries] = useState<Query[]>([...QUERIES]);
  const [replace, setReplace] = useState(false);
  const [backupAck, setBackupAck] = useState(false);
  const [trace, setTrace] = useState<BlackboxTrace | null>(null);
  const [traceError, setTraceError] = useState<string | { emptySession: string } | null>(null);
  const [traceLoading, setTraceLoading] = useState(false);
  const traceEpoch = useRef(0);
  // P7 (QA P6 note): bumped on every successful trace load so reloading a log with the
  // same filename, frame count and start timestamp still remounts the viewer (zoom/pan reset).
  const [traceLoadId, setTraceLoadId] = useState(0);

  const update = () => render((n) => n + 1);
  const logs = useMemo(() => new LogStorage(host, onboard, update, () => setBackupAck(false), saveBlobFile), [host, onboard]);
  // Onboard SD log download (BB2a): fresh probe, one CRC-checked sector at a time, sd cancel.
  const sdLogs = useMemo(
    () => new SdDownloadController(host, { save: saveBlobFile, onChange: () => render((n) => n + 1) }),
    [host]
  );

  // Host-wide settings storage actions (save, defaults, StoragePanel refresh) lock Download.
  useEffect(() => host.onStorageActivity?.(update), [host]);
  const settingsStoragePending = host.storageActionPending?.() ?? false;

  // USB Bench Recorder effect
  useEffect(() => {
    if (!visible || postFlashGate || connectionStatus !== 'connected') {
      recorder.stop(!visible ? 'left-tab' : 'disconnected');
      update();
    }
    if (!visible) return;
    const timer = setInterval(() => {
      void recorder.tick().then(update);
    }, 200);
    return () => {
      clearInterval(timer);
    };
  }, [recorder, visible, connectionStatus, postFlashGate]);

  // Onboard Blackbox Controller effect (plus a 2 s `status` refresh for arm state and loop_overruns).
  // One poll at a time, and none while an SD download holds the shared command gate.
  const onboardEnabled = visible && connectionStatus === 'connected' && !postFlashGate;
  useEffect(() => {
    const unsubscribe = host.onStatus?.(state => { if (state !== 'connected') logs.reset(true); });
    return () => { unsubscribe?.(); logs.reset(host.getConnectionStatus() !== 'connected'); };
  }, [host, logs, onboardEnabled]);
  const pollBusy = useRef(false);
  const nextStatusPoll = useRef(0);
  // Freshness of the polled values (arm state, loop_overruns, recorder counters): polls pause while an
  // SD download holds the connection, and a failed refresh keeps the last values. Both are marked visibly.
  const statusRefreshError = useRef<string | null>(null);
  // Why the 2 s status refresh last paused: an SD download or the SD check (both hold the link).
  const pausedForSd = useRef<'download' | 'sd-check' | null>(null);
  const storagePaused = useRef(false);
  if (logs.busy) storagePaused.current = true;
  if (sdLogs.busy) pausedForSd.current = 'download';
  else if (sd.busy && pausedForSd.current === null) pausedForSd.current = 'sd-check';
  useEffect(() => {
    onboard.setEnabled(onboardEnabled);
    update();
    if (!onboardEnabled) return;
    const timer = setInterval(() => {
      if (pollBusy.current || logs.busy || sdLogs.busy) return;
      pollBusy.current = true;
      void (async () => {
        try {
          await onboard.tick();
          // The status refresh pauses while the SD check runs (as during a download), so it never collides with it.
          if (!logs.busy && !sdLogs.busy && !sd.busy && performance.now() >= nextStatusPoll.current) {
            nextStatusPoll.current = performance.now() + 2000;
            try {
              await refreshStatus();
              statusRefreshError.current = null;
              if (!logs.busy && !onboard.stale) storagePaused.current = false;
              // A complete poll after the SD operation: the values are live again.
              if (!sdLogs.busy && !sd.busy && !onboard.stale) pausedForSd.current = null;
            } catch (e) {
              statusRefreshError.current = e instanceof Error ? e.message : String(e);
            }
          }
        } finally {
          pollBusy.current = false;
          update();
        }
      })();
    }, 500);
    return () => {
      clearInterval(timer);
      onboard.setEnabled(false);
    };
  }, [onboard, onboardEnabled, sdLogs, sd, refreshStatus]);

  // Abort a running SD download on disconnect, tab leave or post-flash lock (sd cancel is sent while connected).
  useEffect(() => {
    if (!sdLogs.busy) return;
    if (connectionStatus !== 'connected') sdLogs.cancel('disconnected');
    else if (!visible) sdLogs.cancel('left-tab');
    else if (postFlashGate) sdLogs.cancel('blocked');
  }, [sdLogs, visible, connectionStatus, postFlashGate]);
  useEffect(() => () => sdLogs.cancel('left-tab'), [sdLogs]);
  useEffect(() => {
    if (connectionStatus !== 'connected') sdLogs.clearDisconnectedCard();
  }, [sdLogs, connectionStatus]);

  // SD Diagnostic Controller effect
  const sdEnabled =
    visible &&
    connectionStatus === 'connected' &&
    !postFlashGate &&
    !recorder.active &&
    !onboard.active;

  useEffect(() => {
    sd.setEnabled(sdEnabled);
    update();
    if (!sdEnabled) return;
    const timer = setInterval(() => {
      if (!logs.busy && !logs.outstanding && !sdLogs.busy) void sd.tick().then(update);
    }, 1000);
    return () => {
      clearInterval(timer);
      sd.setEnabled(false);
    };
  }, [sd, sdEnabled, sdLogs]);

  function onboardCommand(command: OnboardCommand) {
    const request = onboard.command(command);
    update();
    void request.then(update);
  }

  function sdCommand(command: SdCommand) {
    const request = sd.command(command);
    update();
    void request.then(update);
  }

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (recorder.log.samples.length) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [recorder]);

  useEffect(() => () => recorder.stop('page-closed'), [recorder]);

  const loadTraceBytes = (name: string, bytes: Uint8Array) => {
    const epoch = ++traceEpoch.current;
    setTraceLoading(true);
    setTraceError(null);
    try {
      const parsed = parseBlackboxTrace(bytes, name);
      if (epoch !== traceEpoch.current) return;
      setTrace(parsed);
      setTraceLoadId((n) => n + 1);
    } catch (e) {
      if (epoch !== traceEpoch.current) return;
      setTrace(null);
      setTraceError(e instanceof BlackboxTraceError && e.code === 'no-samples'
        ? { emptySession: name }
        : e instanceof Error ? e.message : String(e));
    } finally {
      if (epoch === traceEpoch.current) setTraceLoading(false);
    }
  };

  const onPickTraceFile = (file: File) => {
    const epoch = ++traceEpoch.current;
    // Supersede any pending read before rejecting this selection. Keep the
    // parser's independent byte check for buffers from every source.
    if (file.size > BLACKBOX_TRACE_MAX_BYTES) {
      setTrace(null);
      setTraceError(`This file is larger than the ${BLACKBOX_TRACE_MAX_BYTES / (1024 * 1024)} MiB log limit.`);
      setTraceLoading(false);
      return;
    }
    setTraceLoading(true);
    setTraceError(null);
    void file.arrayBuffer().then((buf) => {
      if (epoch !== traceEpoch.current) return;
      loadTraceBytes(file.name, new Uint8Array(buf));
    }).catch((e) => {
      if (epoch !== traceEpoch.current) return;
      setTrace(null);
      setTraceError(e instanceof Error ? e.message : String(e));
      setTraceLoading(false);
    });
  };

  function download(kind: 'json' | 'csv') {
    const data =
      kind === 'json' ? JSON.stringify(recorder.log, null, 2) : csv(recorder.log);
    const url = URL.createObjectURL(
      new Blob([data], {
        type: kind === 'json' ? 'application/json' : 'text/csv',
      })
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = `bobflight-bench-${recorder.log.started.replace(/[:.]/g, '-')}.${kind}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const isArmed = status?.arm === 'armed';
  const dest = logs.info;
  const flash = dest?.selected === 'nor';
  const storageLocked = logs.busy || logs.outstanding;
  const checkBlocked = !onboardEnabled || sd.busy || sdLogs.busy || settingsStoragePending || recorder.active || onboard.pending;
  const actionBlocked = checkBlocked || onboard.active || !onboard.snapshot || onboard.snapshot.unavailable ||
    onboard.stale || !!onboard.error || isArmed || status?.arm !== 'disarmed' || statusRefreshError.current !== null;
  const locks = useRef({ checkBlocked, actionBlocked, backupAck });
  locks.current = { checkBlocked, actionBlocked, backupAck };
  function storageAction(action: Parameters<LogStorage['run']>[0]) {
    void logs.run(action, () => sd.busy || sdLogs.busy || recorder.active || onboard.pending ||
      (action === 'check' ? locks.current.checkBlocked : locks.current.actionBlocked || onboard.active ||
        (action === 'start' && !locks.current.backupAck)));
  }
  const startDisabled =
    storageLocked || actionBlocked || !logs.available ||
    !onboardEnabled ||
    onboard.pending ||
    onboard.active ||
    !backupAck ||
    isArmed ||
    postFlashGate ||
    sd.busy ||
    sdLogs.busy ||
    recorder.active;
  const downloadBlocked = storageLocked ? 'Check destinations after the current storage operation finishes.' : downloadBlockedReason({
    connected: connectionStatus === 'connected',
    postFlashGate,
    supported: sdLogs.supported,
    recording: onboard.active,
    armed: isArmed,
    // Storage lock: a settings storage action in flight, the SD diagnostic probe, or the USB bench recorder.
    storageBlocked: storageBlock({ settingsPending: settingsStoragePending, sdCheckBusy: sd.busy, benchRecording: recorder.active }),
  });
  const strictCardShown = !!onboard.snapshot && !onboard.stale && !onboard.snapshot.unavailable;
  const countersStale = storagePaused.current
    ? 'Last values before the storage action. Polling resumes after it finishes.'
    : sdLogs.busy || pausedForSd.current === 'download'
    ? 'Last read before download: status polling pauses while the SD card is read, so these values are not live until the next refresh.'
    : pausedForSd.current === 'sd-check'
    ? 'Last read before the SD card check: status polling pauses while the check runs, so these values are not live until the next refresh.'
    : statusRefreshError.current !== null || onboard.stale
    ? 'Refresh failed: these are the last values read and may be out of date.'
    : null;
  // Fill gaps only: recorder counters already in the card above are not repeated; loop_overruns always.
  const counterRows = [
    ...(strictCardShown ? [] : verbatimCounters(onboard.lastRaw, BLACKBOX_COUNTER_KEYS)),
    ...verbatimCounters(status?.raw, STATUS_COUNTER_KEYS),
  ];
  const downloadPhaseText =
    sdLogs.phase === 'probing'
      ? 'Probing the SD card (fresh sd probe, then sd status until done)…'
      : sdLogs.phase === 'scanning'
      ? 'Reading the FAT32 root directory…'
      : sdLogs.phase === 'downloading'
      ? `Downloading ${sdLogs.progress?.file ?? ''}…`
      : sdLogs.phase === 'cancelling'
      ? 'Cancelling: waiting for the current reply, then sending sd cancel…'
      : 'No SD download in progress.';

  return (
    <section hidden={!visible} className="panel">
      <h2>Blackbox</h2>
      <OpenLocalLog />

      <div className="banner-warn" style={{ marginBottom: '1rem' }}>
        <strong>Experimental Onboard Writer:</strong> The onboard log writer is
        experimental pending physical timing validation. No flight-ready claim is
        made. Perform initial tests with propellers removed.
      </div>

      <div className="banner-warn" style={{ marginBottom: '1rem' }}>
        <strong>Power & SD Card Safety:</strong> Wait until recording state is{' '}
        <code>done</code> before removing power or removing the SD card. Do not
        disconnect power during <code>draining</code> or <code>closing</code> to
        avoid filesystem corruption.
      </div>

      <section aria-labelledby="onboard-blackbox-title">
        <h3 id="onboard-blackbox-title">Onboard blackbox recording</h3>
        <fieldset>
          <legend>Log storage</legend>
          <label>
            Recording destination{' '}
            <select data-testid="bb-medium" value={dest?.selected ?? (logs.legacy ? 'sd' : '')}
              disabled={actionBlocked || storageLocked || !dest}
              onChange={e => {
                const value = e.currentTarget.value;
                if (value === 'sd' || value === 'nor') storageAction(value);
              }}>
              {!dest && !logs.legacy && <option value="" disabled>Check destinations first</option>}
              <option value="sd" disabled={!dest?.sd && !logs.legacy}>SD card</option>
              <option value="nor" disabled={!dest?.bound}>Onboard flash</option>
            </select>
          </label>{' '}
          <button disabled={checkBlocked || logs.busy} onClick={() => storageAction('check')}>Check destinations</button>
          <p className="muted">
            Selection is temporary. SD recording requires a compatible FAT32 card and writes separate .BBL files.
            Flash diagnostics alone cannot establish recording support. Firmware can refuse a start even after a successful check.
          </p>
          <p role="status" data-testid="bb-medium-status">
            {logs.busy ? 'Storage action in progress…' : logs.legacy
              ? 'This firmware has no destination selector. SD card only. Onboard flash unavailable.'
              : dest ? <>
                Last check · SD card {dest.sd ? 'declared' : 'not declared'} · Onboard flash {dest.state}
                {dest.state === 'held' && ' (occupied or unrecognized data)'}
                {dest.state === 'full' && ' (insufficient space)'}
                {dest.state === 'unprepared' && ' (scan required)'}{dest.bound && !dest.writable && ' (no write grant)'}.
                {!flash && (dest.state === 'ready' && dest.active === 'none'
                  ? ' Select Onboard flash to change destination. Starting is separate and subject to firmware checks.'
                  : ' Flash recording unavailable.')}
                {dest.active !== 'none' && <> Outstanding {flash ? 'flash' : 'SD'} session. Writes unconfirmed. Check again after it finishes.</>}
                {flash && <> Sealed records {dest.count ?? 'unknown'}. {logs.available ? 'Start subject to space and firmware checks.' : 'Flash recording unavailable.'}</>}
              </> : 'Destination unknown. Onboard flash unavailable until confirmed.'}
          </p>
          {logs.message && <p role="status" data-testid="bb-storage-result">{logs.message}</p>}
          {flash && dest.state === 'unprepared' && (
            <button disabled={actionBlocked || storageLocked} onClick={() => storageAction('prepare')}>Scan flash records</button>
          )}
          {dest && canRead(dest) && (
            <p>
              <label>Flash record (1–{dest.count}){' '}
                <input type="number" min={1} max={dest.count!} step={1} disabled={logs.busy}
                  value={logs.record || ''} onChange={e => { logs.record = Number(e.currentTarget.value); update(); }} />
              </label>{' '}
              <button disabled={actionBlocked || storageLocked || !logs.validRecord}
                onClick={() => storageAction('download')}>Download flash record</button>{' '}
              Up to 32 MiB. The browser receives a local .BBL filename only after transfer and checksum verification.
            </p>
          )}
          {(logs.job === 'download' || logs.job === 'prepare') &&
            <button onClick={() => logs.cancel()}>Cancel flash operation</button>}
        </fieldset>
        {onboardEnabled && !flash && !logs.outstanding && (
          <RecordingAvailability
            session={onboard.snapshot}
            stale={onboard.stale || !!onboard.error}
            card={sd.snapshot}
            checking={sd.busy}
            checkFailed={!!sd.error}
          />
        )}

        <label style={{ display: 'block', marginBottom: '0.5rem' }}>
          <input
            type="checkbox"
            checked={backupAck}
            disabled={logs.busy || !logs.available}
            onChange={(e) => setBackupAck(e.target.checked)}
          />{' '}
          {!dest && !logs.legacy ? 'Confirm a destination before acknowledging writes.' : flash ? 'Starting recording writes a new log to onboard flash.' :
            'Starting SD recording writes a new .bbl file to the FAT32 card root.'} I am responsible for backing up existing logs.
        </label>

        {isArmed && (
          <p className="banner-warn">
            Disarm the aircraft before starting onboard recording. Firmware disarm checks apply; UI is not the authority on arming.
          </p>
        )}
        {postFlashGate && (
          <p>
            Complete post-flash connection checks before starting onboard recording.
          </p>
        )}
        {sd.busy && (
          <p>SD card diagnostic probe is in progress. Wait for it to finish.</p>
        )}
        {recorder.active && (
          <p>
            Stop the USB bench recording before starting onboard recording.
          </p>
        )}

        <p>
          <button
            disabled={startDisabled}
            onClick={() => storageAction('start')}
          >
            Start onboard recording
          </button>{' '}
          <button
            disabled={!onboardEnabled || onboard.pending || !onboard.active}
            onClick={() => onboardCommand('blackbox stop')}
          >
            Stop recording
          </button>{' '}
          <button
            disabled={!onboardEnabled || onboard.pending || logs.busy}
            onClick={() => onboardCommand('blackbox status')}
          >
            Refresh status
          </button>
        </p>

        <p role="status" aria-live="polite">
          {connectionStatus !== 'connected'
            ? 'Connect to the controller to manage onboard recording.'
            : onboard.pending
            ? 'Communicating with controller…'
            : onboard.snapshot && onboard.stale
            ? `Status stale: the latest reply could not be read. Last known state: ${onboard.snapshot.state}${
                onboard.snapshot.active ? ' (session active; recording controls stay locked)' : ''
              }`
            : onboard.snapshot
            ? `State: ${onboard.snapshot.state}${
                onboard.snapshot.active ? ' (session active)' : ''
              }${
                onboard.snapshot.file ? ` · File: ${onboard.snapshot.file}` : ''
              }`
            : 'No onboard recording status received yet on this connection.'}
        </p>

        {!!onboard.error && <p role="alert">{onboard.error}</p>}

        {onboard.snapshot && !onboard.stale && !onboard.snapshot.unavailable && (
          <>
            <dl>
              <dt>Recording state</dt>
              <dd>
                <code>{onboard.snapshot.state}</code>
              </dd>
              <dt>Log file name</dt>
              <dd>{onboard.snapshot.file || 'No FAT filename reported'}</dd>
              <dt>Bytes written</dt>
              <dd>{onboard.snapshot.bytes.toLocaleString()} bytes</dd>
              <dt>Frames encoded</dt>
              <dd>
                {onboard.snapshot.frames.toLocaleString()} frames (encoded;
                committed when state is done)
              </dd>
              <dt>Effective logging rate</dt>
              <dd>{describeOnboardRate(onboard.snapshot)}</dd>
              {describeOnboardApi1Target(onboard.snapshot) !== null && (
                <>
                  <dt>{ONBOARD_API1_TARGET_LABEL}</dt>
                  <dd>{describeOnboardApi1Target(onboard.snapshot)}</dd>
                </>
              )}
              <dt>Requested logging rate</dt>
              <dd>{formatOnboardHz(onboard.snapshot.requestedHz)}</dd>
              <dt>Rate reason</dt>
              <dd>{formatOnboardRateReason(onboard.snapshot.rateReason)}</dd>
              <dt>Dropped frames</dt>
              <dd>{onboard.snapshot.dropped.toLocaleString()}</dd>
              <dt>Dropped percent (reported by FC)</dt>
              <dd>{formatOnboardDropPct(onboard.snapshot.dropPct)}</dd>
              <dt>Status detail / reason</dt>
              <dd>{onboard.snapshot.reason || 'None reported'}</dd>
            </dl>

            <fieldset style={{ margin: '1rem 0' }}>
              <legend>
                <strong>Data loss counters</strong>
              </legend>
              <dl
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(4, 1fr)',
                  gap: '0.5rem',
                  textAlign: 'center',
                }}
              >
                <div>
                  <dt>Dropped frames</dt>
                  <dd style={{ fontSize: '1.25rem', fontWeight: 'bold' }}>
                    {onboard.snapshot.dropped.toLocaleString('en-US')} ({formatOnboardDropPct(onboard.snapshot.dropPct)})
                  </dd>
                </div>
                <div>
                  <dt>Missed frames</dt>
                  <dd style={{ fontSize: '1.25rem', fontWeight: 'bold' }}>
                    {onboard.snapshot.missed}
                  </dd>
                </div>
                <div>
                  <dt>Invalid frames</dt>
                  <dd style={{ fontSize: '1.25rem', fontWeight: 'bold' }}>
                    {onboard.snapshot.invalid}
                  </dd>
                </div>
                <div>
                  <dt>Queue overflow / depth</dt>
                  <dd style={{ fontSize: '1.25rem', fontWeight: 'bold' }}>
                    {onboard.snapshot.queue}
                  </dd>
                </div>
              </dl>
            </fieldset>

            {onboardAutoLowered(onboard.snapshot) && (
              <p role="status">
                The storage medium could not keep up at {formatOnboardHz(onboard.snapshot.requestedHz)}, so the
                controller lowered logging to {formatOnboardHz(onboardEffectiveHz(onboard.snapshot))} for this session
                (auto-lowered-card-slow). The file header states the effective rate;
                frames lost before the change remain counted above.
              </p>
            )}
            {onboard.snapshot.dropped > 0 && <p role="alert">Samples were lost during recording. An empty final queue does not undo those losses. Preserve the file and final status for diagnosis; do not treat this as a complete tuning log.</p>}
            <p className="muted">
              <strong>Log retrieval:</strong> check destinations for flash records or use <em>Download logs from the onboard SD card</em> below.
            </p>

            <p className="muted">
              <strong>Motor commands & Blackbox Explorer:</strong> Onboard logs
              record requested mixer motor commands (not motor RPM). When
              analyzing logs in Blackbox Explorer, plot direct setpoint and{' '}
              <code>bobflightError</code> rather than legacy computed fields.
            </p>
          </>
        )}

        {onboard.snapshot && !onboard.stale && (
          <details>
            <summary>Onboard blackbox reply</summary>
            <pre style={{ whiteSpace: 'pre-wrap' }}>{onboard.snapshot.raw}</pre>
          </details>
        )}

        {connectionStatus === 'connected' && (
          <div aria-labelledby="bb-fc-counters-title">
            <h4 id="bb-fc-counters-title">Counters as reported by the FC</h4>
            <p className="muted">
              Exactly as sent (no math); “unknown” means the FC did not report it.
              {strictCardShown ? ' Recorder counters are shown in the card above; arm and loop_overruns come from status.' : ''}
            </p>
            {countersStale && (
              <p role="status" data-testid="bb-fc-counters-stale">
                <strong>{countersStale}</strong>
                {statusRefreshError.current !== null && !sdLogs.busy && pausedForSd.current === null && (
                  <small> ({statusRefreshError.current})</small>
                )}
              </p>
            )}
            <dl data-testid="bb-fc-counters" data-stale={countersStale ? 'true' : undefined}>
              {counterRows.map((row) => (
                <div key={row.key} data-key={row.key}>
                  <dt>
                    <code>{row.key}</code>
                  </dt>
                  <dd>{row.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </section>

      <hr />

      <section aria-labelledby="bb-download-title" data-testid="bb-download">
        <h3 id="bb-download-title">Download logs from the onboard SD card</h3>
        <p>
          Reads <code>BFLxxxxx.BBL</code> logs from the FAT32 card root over USB, one 512-byte
          sector at a time, checking each sector&apos;s CRC-32. Read-only: nothing is written to
          the card. Every list and download starts with a fresh SD probe and, once an sd command has
          gone out, ends with <code>sd cancel</code>. We request a browser download only after every sector passes its CRC check and the file size
          matches the directory entry. Disarm first; recording must be stopped and done (the
          recorder and arm state are re-read with <code>blackbox status</code> and <code>status</code>{' '}
          before any sector is read; arming or recording during a download is stopped by the
          controller&apos;s own guard).
        </p>
        <p>
          <button disabled={!!downloadBlocked || sdLogs.busy} onClick={() => void sdLogs.list()}>
            Probe card and list logs
          </button>{' '}
          <button
            disabled={!sdLogs.busy || sdLogs.phase === 'cancelling'}
            onClick={() => sdLogs.cancel('user')}
          >
            Cancel download
          </button>
        </p>
        {downloadBlocked && <p data-testid="bb-download-blocked">{downloadBlocked}</p>}
        <p role="status" aria-live="polite" data-testid="bb-download-phase">
          {downloadPhaseText}
        </p>
        {sdLogs.progress && (
          <div data-testid="bb-download-progress">
            <progress max={sdLogs.progress.bytesTotal} value={sdLogs.progress.bytesDone} />
            <p>
              {sdLogs.progress.bytesDone.toLocaleString('en-US')} of{' '}
              {sdLogs.progress.bytesTotal.toLocaleString('en-US')} bytes ·{' '}
              {sdLogs.progress.sectorsDone} of {sdLogs.progress.sectorsTotal} sectors
            </p>
          </div>
        )}
        {sdLogs.message && (
          <div
            role={sdLogs.message.tone === 'error' ? 'alert' : 'status'}
            data-testid="bb-download-result"
            data-tone={sdLogs.message.tone}
          >
            {sdLogs.message.fwLine !== null && (
              <p>
                Controller reply: <code data-testid="bb-download-fw-line">{sdLogs.message.fwLine}</code>
              </p>
            )}
            <p data-testid="bb-download-message">{sdLogs.message.text}</p>
            {sdLogs.message.detail && (
              <p className="muted">
                <small data-testid="bb-download-detail">Detail: {sdLogs.message.detail}</small>
              </p>
            )}
          </div>
        )}
        {sdLogs.warnings.length > 0 && (
          <ul role="alert" data-testid="bb-download-warnings">
            {sdLogs.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}
        {sdLogs.recorderNote && (
          <p role="status" data-testid="bb-download-recorder-note">
            {sdLogs.recorderNote}
          </p>
        )}
        {sdLogs.armNote && (
          <p role="status" data-testid="bb-download-arm-note">
            {sdLogs.armNote}
          </p>
        )}
        {sdLogs.lastDownload && (
          <p data-testid="bb-download-open-trace">
            {sdLogs.lastDownload.name} is available in memory.{' '}
            <button
              type="button"
              onClick={() => loadTraceBytes(sdLogs.lastDownload!.name, sdLogs.lastDownload!.bytes)}
            >
              Open in Trace Viewer
            </button>
          </p>
        )}
        {sdLogs.files && sdLogs.files.length > 0 && (
          <table data-testid="bb-download-files">
            <thead>
              <tr>
                <th>File</th>
                <th>Size (bytes)</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {sdLogs.files.map((f) => (
                <tr key={f.name} data-file={f.name}>
                  <td>
                    <code>{f.name}</code>
                  </td>
                  <td>{f.size.toLocaleString('en-US')}</td>
                  <td>
                    <button
                      disabled={!!downloadBlocked || sdLogs.busy || f.size === 0}
                      onClick={() => void sdLogs.download(f.name)}
                    >
                      Download {f.name}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="muted">
          <strong>Fallback:</strong> disconnect the configurator and run{' '}
          <code>tools/download_blackbox.py</code> on your PC to copy a named log over USB (see{' '}
          <code>USB-LOG-EXPORT.md</code>), or, after state is <code>done</code>, power off and use
          an SD card reader (also the way to read a card that is not FAT32). USB mass-storage mode
          is not offered.
        </p>
      </section>

      <hr />

      <BlackboxTraceViewer
        key={`${traceLoadId}:${trace ? `${trace.fileName ?? "log"}:${trace.samples.length}:${trace.samples[0] ? trace.samples[0].timeUs : "none"}` : typeof traceError === "string" ? traceError : traceError?.emptySession ?? "idle"}`}
        trace={trace}
        error={typeof traceError === 'string' ? traceError : null}
        emptySession={typeof traceError === 'object' ? traceError?.emptySession : undefined}
        loading={traceLoading}
        onPickFile={onPickTraceFile}
        onClear={() => {
          traceEpoch.current++;
          setTrace(null);
          setTraceError(null);
          setTraceLoading(false);
        }}
      />

      <hr />

      <section aria-labelledby="sd-card-title">
        <h3 id="sd-card-title">Onboard SD card</h3>
        <p>
          SD detection depends on the controller and firmware. This read-only
          diagnostic does not format, mount, repair or write to the card.
          Remove propellers, disarm, and stop motor tests and calibration first.
        </p>
        <p>
          <button
            disabled={storageLocked || !sdEnabled || sd.busy || onboard.active || sdLogs.busy}
            onClick={() => sdCommand('sd probe')}
          >
            Check SD card
          </button>{' '}
          <button
            disabled={storageLocked || !sdEnabled || sd.pending || sdLogs.busy}
            onClick={() => sdCommand('sd status')}
          >
            Refresh status
          </button>{' '}
          <button
            disabled={storageLocked || !sdEnabled || sd.pending || sdLogs.busy}
            onClick={() => sdCommand('sd cancel')}
          >
            Cancel probe
          </button>
        </p>
        {onboard.active && (
          <p>Stop onboard blackbox recording before checking the SD card.</p>
        )}
        {recorder.active && (
          <p>Stop the USB bench recording before checking the SD card.</p>
        )}
        {postFlashGate && (
          <p>
            Complete the post-flash connection checks before using SD
            diagnostics.
          </p>
        )}
        <p role="status" aria-live="polite">
          {connectionStatus !== 'connected'
            ? 'Connect to the controller to check its SD card.'
            : sd.pending
            ? 'Reading controller reply…'
            : sd.polling
            ? 'Checking card; refreshing status once per second…'
            : sd.snapshot
            ? `Last probe state: ${sd.snapshot.state}`
            : 'No card check requested on this connection.'}
        </p>
        {!!sd.error && <p role="alert">{sd.error}</p>}
        {sd.snapshot && !sd.snapshot.unavailable && (
          <dl>
            <dt>Reported capacity</dt>
            <dd>
              {sd.snapshot.capacityBytes
                ? `${(sd.snapshot.capacityBytes / 1e9).toFixed(2)} GB (${sd.snapshot.capacityBytes.toLocaleString()} bytes)`
                : 'Not established'}
            </dd>
            <dt>Filesystem hint</dt>
            <dd>{sd.snapshot.filesystem} (not mounted or fully validated)</dd>
            <dt>Partition start</dt>
            <dd>
              {sd.snapshot.partitionLba === null
                ? 'Not reported'
                : `${sd.snapshot.partitionLba} sectors`}
            </dd>
            <dt>Cluster size</dt>
            <dd>
              {sd.snapshot.clusterBytes
                ? `${sd.snapshot.clusterBytes.toLocaleString()} bytes`
                : 'Not established'}
            </dd>
            <dt>Diagnostic detail</dt>
            <dd>{sd.snapshot.detail || 'Not reported'}</dd>
            <dt>Card I/O error code</dt>
            <dd>{sd.snapshot.ioError ?? 'Not reported'}</dd>
          </dl>
        )}
        {sd.snapshot?.unavailable && (
          <p>
            The SD check is unavailable. See the diagnostic reply below for the reported reason.
          </p>
        )}
        {sd.snapshot && (
          <details>
            <summary>SD diagnostic reply</summary>
            <pre style={{ whiteSpace: 'pre-wrap' }}>{sd.snapshot.raw}</pre>
          </details>
        )}
      </section>

      <hr />

      <NorReport />

      <h3>USB bench recorder (JSON / CSV)</h3>
      <p>
        Record sensor, receiver, power and status replies on this computer.
        Remove propellers for bench work. Recording only reads data; it does not
        start motors or PID diagnostics.
      </p>
      <p>
        Up to five requests per second, shared between the selected sources. Each
        reply has its own timestamp; this is not a high-speed flight log or
        Blackbox Explorer file. PID values are available only during a separately
        started diagnostic session; inactive and unsupported replies are retained as
        reported.
      </p>
      <fieldset disabled={recorder.active || onboard.active}>
        <legend>Data sources</legend>
        {QUERIES.map((q) => (
          <label key={q} style={{ display: 'block' }}>
            <input
              type="checkbox"
              checked={queries.includes(q)}
              onChange={(e) =>
                setQueries(
                  e.target.checked
                    ? [...queries, q]
                    : queries.filter((x) => x !== q)
                )
              }
            />
            {q}
          </label>
        ))}
      </fieldset>
      {!!recorder.log.samples.length && !recorder.active && (
        <label style={{ display: 'block' }}>
          <input
            type="checkbox"
            checked={replace}
            onChange={(e) => setReplace(e.target.checked)}
          />
          Replace this recording when starting a new one (download it first).
        </label>
      )}
      {onboard.active && (
        <p>Stop onboard recording before starting a USB bench recording.</p>
      )}
      <p>
        <button
          disabled={
            storageLocked ||
            sd.busy ||
            sdLogs.busy ||
            onboard.active ||
            recorder.active ||
            connectionStatus !== 'connected' ||
            postFlashGate ||
            !queries.length ||
            (!!recorder.log.samples.length && !replace)
          }
          onClick={() => {
            recorder.start(queries);
            setReplace(false);
            update();
          }}
        >
          Start recording
        </button>{' '}
        <button
          disabled={!recorder.active}
          onClick={() => {
            recorder.stop();
            update();
          }}
        >
          Stop recording
        </button>{' '}
        <button
          disabled={recorder.active || !recorder.log.samples.length}
          onClick={() => download('json')}
        >
          Download JSON
        </button>{' '}
        <button
          disabled={recorder.active || !recorder.log.samples.length}
          onClick={() => download('csv')}
        >
          Download CSV
        </button>
      </p>
      <p role="status">
        {recorder.active ? 'Recording' : recorder.log.reason} ·{' '}
        {recorder.log.samples.length} replies captured
      </p>
      <p>
        Recording stops when you leave this tab, lose the connection, or reach ten
        minutes / the memory limit. Captured data stays here across tab changes;
        download it before refreshing or closing the page. Demo connections
        contain simulated data.
      </p>
      <details>
        <summary>Latest reply</summary>
        <pre style={{ whiteSpace: 'pre-wrap' }}>
          {recorder.log.samples.at(-1)?.raw ||
            recorder.log.samples.at(-1)?.error ||
            'No samples yet.'}
        </pre>
      </details>
    </section>
  );
}
