import { GyroDelay } from "../filters/GyroDelay";
import { PageStateHeader } from "../components/PageStateHeader";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useHost } from "../hooks/useHost";
import { canSaveStorage, SETTINGS_KEYS, type SettingsKey } from "../protocol";
import {
  FILTER_KEYS,
  validateFilterHz,
  type FilterKey,
} from "../tuning/mockSettingsApi";
import type { FiltersConfig } from "../tuning/mockTuningStore";
import { browserConfirm, requestRefresh } from "../components/storageRefresh";
import { ScopedDefaults } from "../components/ScopedDefaults";
import { AccelCalSavedNote } from "../components/AccelCalSavedNote";
import type { GyroNotchIndex } from "../protocol";
import {
  applyNotch,
  draftDirty,
  draftFromRow,
  draftPair,
  draftProblem,
  emptyNotchSnapshot,
  loadedPair,
  notchesSupported,
  notchRows,
  readNotches,
  requestFiltersReload,
  type NotchDraft,
  type NotchSnapshot,
} from "../filters/gyroNotch";
import { isGateNotSent } from "../protocol/commandGate";
import {
  filterDraftValid,
  midSaveFailure,
  numberFromInput,
  storageSnapshotFromRaw,
} from "../tuning/saveHonesty";
import {
  RpmCancelled,
  applyRpmSetting,
  gated,
  emptyRpmSnapshot,
  readRpm,
  rpmDirtyKeys,
  rpmDraftFromView,
  rpmDraftProblem,
  rpmDraftValues,
  rpmView,
  type RpmDraft,
  type RpmSnapshot,
} from "../filters/rpmFilter";

const FILTER_LABELS: Record<FilterKey, string> = {
  gyro_lpf_hz: "Gyro LPF (Hz)",
  dterm_lpf_hz: "D-term LPF (Hz)",
};

/** Client-side LPF range hint; worded so it cannot be mistaken for an FC `set failed` line. */
export const LPF_RANGE_HINT = "Out of range (10–1000 or 0).";

/** Empty is not 0. A typed 0 stays legal (LPF off). */
function lpfFieldProblem(key: FilterKey, n: number): string | null {
  if (!Number.isFinite(n)) return `${FILTER_LABELS[key]}: enter a number (empty is not 0).`;
  if (!validateFilterHz(n)) return `${FILTER_LABELS[key]}: ${LPF_RANGE_HINT}`;
  return null;
}

/** No live read: blank, not 0 and not the 320/53 demo defaults. */
function emptyFilters(): FiltersConfig {
  return { gyro_lpf_hz: Number.NaN, dterm_lpf_hz: Number.NaN };
}

function sameFilter(a: number, b: number): boolean {
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}

function formatSettingValue(n: number): string {
  if (Number.isInteger(n)) return String(n);
  const s = n.toFixed(8).replace(/\.?0+$/, "");
  return s.length ? s : "0";
}

function mapFiltersFromAll(all: Record<string, string>): FiltersConfig {
  const next = emptyFilters();
  for (const key of FILTER_KEYS) {
    const raw = all[key];
    if (raw === undefined) continue;
    const n = Number(raw);
    if (Number.isFinite(n)) next[key] = n;
  }
  return next;
}

function settingsErrorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  // The FC's own refusal line is shown verbatim (e.g. "set failed: gyro_notch1_hz must be ...").
  if (/^set failed: /.test(msg)) return msg;
  if (/unknown key/i.test(msg)) return "unknown key";
  if (/set failed/i.test(msg)) return "set failed";
  if (/save failed/i.test(msg)) return "save failed";
  return msg;
}

export function FiltersPage({ dirtyRef }: { dirtyRef?: { current: boolean } }) {
  const { host, connectionStatus, postFlashGate, refreshStatus } = useHost();
  const [values, setValues] = useState<FiltersConfig>(emptyFilters);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  /** A save already sent `set` calls. Further saves stay off until a reload. */
  const [saveBlocked, setSaveBlocked] = useState(false);
  const saveLock = useRef(false);
  const [savedRev, setSavedRev] = useState(0);
  const [loadedValues, setLoadedValues] = useState<FiltersConfig>(emptyFilters);
  // Presentation only. An omitted reading and a cleared input can both be NaN.
  const [lpfEdited, setLpfEdited] = useState<Partial<Record<FilterKey, boolean>>>({});
  // Link the two sequential reads to the same completed load. A partial
  // reread after Save must not reuse a previous estimate.
  const [delayRead, setDelayRead] = useState<{
    settings: FiltersConfig; notches: NotchSnapshot; cutoff: string | undefined;
  } | null>(null);
  const [notchSnap, setNotchSnap] = useState<NotchSnapshot>(emptyNotchSnapshot);
  const [drafts, setDrafts] = useState<Record<GyroNotchIndex, NotchDraft>>({
    1: { enabled: false, center: "", cutoff: "" },
    2: { enabled: false, center: "", cutoff: "" },
  });
  const [notchFcLine, setNotchFcLine] = useState<string | null>(null);
  const [rpmSnap, setRpmSnap] = useState<RpmSnapshot>(emptyRpmSnapshot);
  const [rpmDraft, setRpmDraft] = useState<RpmDraft>({ harmonics: "", minHz: "", q: "" });
  const [rpmFcLine, setRpmFcLine] = useState<string | null>(null);
  /**
   * `getAllSettings` refused by the busy command gate (QA #60): the gate's message, shown verbatim.
   * Not `final` while it is still being retried; `final` once every try was refused. Nothing was
   * read from the FC, so values are "unknown" (`ready` stays false); this is never the local
   * fallback.
   */
  const [settingsBusy, setSettingsBusy] = useState<{ message: string; final: boolean } | null>(null);
  /**
   * The current load finished reading the notch and RPM state from the FC. "Older firmware" is
   * only said about that: never before or while reading (empty snapshots look like an older FC),
   * never while the gate is busy, never behind the local fallback (QA #60).
   */
  const [fcRead, setFcRead] = useState(false);
  /** A controller read failed after the link was up: shown with "Read again"; never the local fallback. */
  const [readErr, setReadErr] = useState<string | null>(null);

  /** Aborted on unmount: stops the RPM commands' busy-gate retries (QA #60). */
  const rpmLife = useRef<AbortController | null>(null);
  useEffect(() => { const c = new AbortController(); rpmLife.current = c; return () => c.abort(); }, []);
  /** The running load: a newer load, a disconnect or unmount aborts it, which stops its gate retries. */
  const loadCtl = useRef<AbortController | null>(null);
  /** A disconnect cut a load short: read the FC again once it reconnects. */
  const reloadOnConnect = useRef(false);

  /** No live data: blank fields. Never the 320/53 demo memory. */
  const blankUnread = useCallback(() => {
    setValues(emptyFilters());
    setLoadedValues(emptyFilters());
    setNotchSnap(emptyNotchSnapshot());
    setRpmSnap(emptyRpmSnapshot());
    setRpmDraft({ harmonics: "", minHz: "", q: "" });
    setDrafts({
      1: { enabled: false, center: "", cutoff: "" },
      2: { enabled: false, center: "", cutoff: "" },
    });
    setReady(false);
    setFcRead(false);
    setSettingsBusy(null);
    setReadErr(null);
    setErr(null);
    setMsg(null);
    setSaveBlocked(false);
  }, []);

  /** Re-read the RPM filter (`get` x4 + `rpm_filter`); inputs return to what the FC holds. */
  const reloadRpm = useCallback(async (schema: number | null, signal?: AbortSignal) => {
    const snap = await readRpm(host, signal ?? rpmLife.current?.signal);
    setRpmSnap(snap);
    setRpmDraft(rpmDraftFromView(rpmView(snap, schema)));
    return snap;
  }, [host]);

  /** Re-read the notch rows from the FC (`get` x4 + `filters` + `storage`). Never optimistic. */
  const reloadNotches = useCallback(async () => {
    const snap = await readNotches(host);
    setNotchSnap(snap);
    const rows = notchRows(snap);
    setDrafts({ 1: draftFromRow(rows[0]), 2: draftFromRow(rows[1]) });
    return snap;
  }, [host]);

  const load = useCallback(async () => {
    loadCtl.current?.abort();
    const life = rpmLife.current?.signal;
    if (life?.aborted) return; // unmounted
    const ctl = new AbortController();
    loadCtl.current = ctl;
    life?.addEventListener("abort", () => ctl.abort(), { once: true });
    const signal = ctl.signal;
    // While the gate refuses getAllSettings nothing is known about the FC: values unknown, no fallback.
    const unknownFc = (message: string, final: boolean) => {
      setValues(emptyFilters());
      setLoadedValues(emptyFilters());
      setNotchSnap(emptyNotchSnapshot());
      setRpmSnap(emptyRpmSnapshot());
      setRpmDraft({ harmonics: "", minHz: "", q: "" });
      setReady(false);
      setFcRead(false);
      setSettingsBusy({ message, final });
      if (final) setSaveBlocked(false);
    };
    if (host.getConnectionStatus() !== "connected") {
      blankUnread();
      if (loadCtl.current === ctl) loadCtl.current = null;
      return;
    }
    setErr(null);
    setReadErr(null);
    setFcRead(false);
    try {
      let all: Record<string, string>;
      try {
        // Only the gate's own refusal is retried (nothing was sent); FC replies / transport errors are not.
        all = await gated(() => host.getAllSettings(), signal, (m) => { if (!signal.aborted) unknownFc(m, false); });
      } catch (e) {
        if (signal.aborted || e instanceof RpmCancelled) return; // newer load, disconnect or unmount
        // Still busy after the last try, or never sent (queue timeout / disconnect drain): the FC was
        // not read, so values are unknown. Never the local fallback, never "older firmware".
        if (!isGateNotSent(e)) throw e;
        unknownFc((e as Error).message, true);
        return;
      }
      if (signal.aborted) return;
      setSettingsBusy(null);
      const mapped = mapFiltersFromAll(all);
      setValues(mapped);
      setLoadedValues(mapped);
      setLpfEdited({});
      setReady(true);
      const notches = await reloadNotches();
      if (signal.aborted) return;
      await reloadRpm(notches.schema, signal);
      if (signal.aborted) return;
      setDelayRead({ settings: mapped, notches, cutoff: all.gyro_lpf_hz });
      setFcRead(true);
      setSaveBlocked(false);
      if (loadCtl.current === ctl) loadCtl.current = null;
    } catch (e) {
      if (e instanceof RpmCancelled || signal.aborted) return; // unmounted, newer load or disconnect
      if (loadCtl.current === ctl) loadCtl.current = null;
      setSettingsBusy(null);
      // A controller is linked: its read failed. Never fill demo memory; Defaults and Save stay off.
      setValues(emptyFilters());
      setLoadedValues(emptyFilters());
      setNotchSnap(emptyNotchSnapshot());
      setRpmSnap(emptyRpmSnapshot());
      setRpmDraft({ harmonics: "", minHz: "", q: "" });
      setReady(false);
      setSaveBlocked(false);
      setReadErr(`Could not read the controller's filter settings (${settingsErrorMessage(e)}). Nothing was changed. Defaults and Save stay disabled until a read succeeds.`);
    }
  }, [host, reloadNotches, reloadRpm, blankUnread]);

  useEffect(() => {
    void load();
  }, [load]);

  // A disconnect stops a running load (and its gate retries); the FC is read again on reconnect.
  useEffect(() => {
    let last = host.getConnectionStatus?.() ?? null;
    return host.onStatus?.((s) => {
      if (s === last) return;
      last = s;
      if (s === "connected") {
        reloadOnConnect.current = false;
        void load();
        return;
      }
      const running = loadCtl.current;
      if (running && !running.signal.aborted) {
        running.abort();
        loadCtl.current = null;
      }
      reloadOnConnect.current = true;
      blankUnread();
    });
  }, [host, load, blankUnread]);

  function updateField(key: FilterKey, raw: string) {
    setLpfEdited((prev) => ({ ...prev, [key]: true }));
    setValues((prev) => ({ ...prev, [key]: numberFromInput(raw) }));
    setMsg(null);
    setErr(null);
  }

  async function onSave() {
    if (!canSave || saveLock.current) return;
    saveLock.current = true;
    setSaving(true);
    setErr(null);
    setMsg(null);
    setNotchFcLine(null);
    setRpmFcLine(null);
    let sent = 0;
    const sendSet = async (run: () => Promise<unknown>) => {
      sent += 1;
      try { await run(); }
      catch (e) { if (isGateNotSent(e)) sent -= 1; throw e; }
    };
    try {
      for (const key of FILTER_KEYS) {
        // Already shown beside the field. Empty is not 0, so this must not send.
        if (!validateFilterHz(values[key])) return;
      }
      const rowsNow = notchRows(notchSnap);
      const notchChanges = rowsNow.filter((r) => draftDirty(r, drafts[r.index]));
      for (const r of notchChanges) {
        // Client-side hint only; the FC re-checks and its line wins.
        const problem = draftProblem(drafts[r.index]);
        if (problem) {
          setErr(`Notch ${r.index}: ${problem}`);
          return;
        }
      }
      const rpmNow = rpmView(rpmSnap, notchSnap.schema);
      const rpmChanges = rpmDirtyKeys(rpmNow, rpmDraft);
      {
        // Client-side hint only; the FC re-checks and its line wins.
        const problem = rpmDraftProblem(rpmNow, rpmDraft);
        if (problem) {
          setErr(`RPM filter: ${problem}`);
          return;
        }
      }

      if (host.getConnectionStatus() !== "connected") {
        setErr("Disconnected. Nothing was saved.");
        return;
      }
      for (const key of FILTER_KEYS) {
        await sendSet(() => host.setSetting(key as SettingsKey, formatSettingValue(values[key])));
      }
      for (const r of notchChanges) {
        const next = draftPair(drafts[r.index]);
        if (!next) continue;
        const res = await applyNotch(host, r.index, loadedPair(r), next);
        sent += res.sent.length;
        if (!res.ok) {
          // Show the FC's refusal exactly, then re-read what the FC holds now.
          setNotchFcLine(res.fcLine);
          await reloadNotches();
          return;
        }
      }
      // RPM filter: each set is followed by `get <key>` and `rpm_filter` (never optimistic).
      let rs = rpmSnap;
      const rpmValues = rpmDraftValues(rpmDraft);
      for (const k of rpmChanges) {
        const n = rpmValues[k];
        if (n === null) continue;
        const res = await applyRpmSetting(host, rs, k, n, rpmLife.current?.signal);
        sent += res.ops.filter((op) => op.startsWith("set ")).length;
        rs = res.snap;
        setRpmSnap(rs);
        if (!res.ok) {
          // Show the FC's refusal exactly; inputs show what the FC holds now.
          setRpmFcLine(res.fcLine);
          setRpmDraft(rpmDraftFromView(rpmView(rs, notchSnap.schema)));
          await reloadNotches();
          return;
        }
      }
      // Re-read after the sets (no optimistic update) before saving.
      await reloadNotches();
      await host.saveSettings();
      const after = await host.getAllSettings();
      for (const key of FILTER_KEYS) {
        const got = Number(after[key]);
        const want = values[key];
        if (!Number.isFinite(got) || Math.abs(got - want) > Math.max(1e-6, Math.abs(want) * 2e-6)) {
          throw new Error(`Readback mismatch: ${key}`);
        }
      }
      setMsg("saved");
      void refreshStatus?.().catch(() => {}); // F2: re-read status after a verified Save (settings_ok)
      setSavedRev((r) => r + 1);
      await load();
    } catch (e) {
      if (e instanceof RpmCancelled) return; // unmounted mid-Save: nothing more is sent
      if (sent > 0) {
        setSaveBlocked(true);
        setErr(midSaveFailure(e));
      } else {
        setErr(settingsErrorMessage(e));
      }
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }

  const rows = notchRows(notchSnap);
  const supported = notchesSupported(notchSnap);
  const lpfDirty = FILTER_KEYS.some((k) => !sameFilter(values[k], loadedValues[k]));
  const rpm = rpmView(rpmSnap, notchSnap.schema);
  const rpmDirty = rpmDirtyKeys(rpm, rpmDraft);
  const rpmHint = rpmDirty.length ? rpmDraftProblem(rpm, rpmDraft) : null;
  const pageDirty = lpfDirty || rows.some((r) => draftDirty(r, drafts[r.index])) || rpmDirty.length > 0;
  // The shell checks only the committed draft, never controller storage state.
  useLayoutEffect(() => {
    if (!dirtyRef) return;
    dirtyRef.current = pageDirty;
    return () => { dirtyRef.current = false; };
  }, [dirtyRef, pageDirty]);

  function visibleLpfProblem(key: FilterKey) {
    if (!ready || settingsBusy || (!lpfEdited[key] && !Number.isFinite(loadedValues[key]))) return null;
    return lpfFieldProblem(key, values[key]);
  }
  function lpfReadLabel(key: FilterKey) {
    const last = loadedValues[key];
    const label = !Number.isFinite(last) ? "Controller value unavailable"
      : last === 0 ? "Last read · 0 Hz (configured off)" : `Last read · ${last} Hz`;
    return sameFilter(last, values[key]) ? label : label + " · Local edit";
  }
  const notchOk = rows.every((r) => !draftDirty(r, drafts[r.index]) || !draftProblem(drafts[r.index]));
  const draftValid = filterDraftValid(values) && notchOk && !rpmHint;
  const storageSnap = storageSnapshotFromRaw(notchSnap.storageRaw);
  const canSave = ready && !settingsBusy && !saving && !saveBlocked && !postFlashGate && draftValid && pageDirty
    && canSaveStorage(storageSnap, connectionStatus === "connected", saving);

  function updateRpmDraft(patch: Partial<RpmDraft>) {
    setRpmDraft((prev) => ({ ...prev, ...patch }));
    setMsg(null);
    setErr(null);
    setRpmFcLine(null);
  }

  function updateDraft(i: GyroNotchIndex, patch: Partial<NotchDraft>) {
    setDrafts((prev) => ({ ...prev, [i]: { ...prev[i], ...patch } }));
    setMsg(null);
    setErr(null);
    setNotchFcLine(null);
  }

  function onReload() {
    requestFiltersReload({
      pageDirty,
      fcDirty: notchSnap.fcDirty,
      confirm: browserConfirm,
      reload: () => void load(),
      requestRefresh,
    });
  }

  const protocolKeys = FILTER_KEYS.filter((k) =>
    (SETTINGS_KEYS as readonly string[]).includes(k),
  );

  const connected = connectionStatus === "connected";
  // Setting keys and activity reports arrive independently. Never infer activity from a draft.
  const sample = notchSnap.report?.kind === "report" ? notchSnap.report.report.sampleHz : null;
  const manualRate = sample && /^\d+$/.test(sample) ? sample : null;
  const notchPartial = !manualRate
    || rows.some(r => r.active === "unknown" || r.reason === "unknown");
  const rpmPartial = [rpm.sampleHz, rpm.harmonicsActive, rpm.active, rpm.reason].includes("unknown")
    || rpm.motors.some(m => m.hz === "unknown");
  // The existing snapshot uses zero for an incompatible schema, not a reported version.
  const incompatible = notchSnap.schema === 0;
  const readState = readErr || settingsBusy?.final ? "Read failed"
    : settingsBusy ? "Waiting for settings"
    : !ready ? "Loading settings…"
    : !fcRead ? "Reading filter reports…"
    : FILTER_KEYS.some(k => !Number.isFinite(loadedValues[k])) || !supported || !rpm.supported
      ? "Partial read · Some settings unavailable"
    : notchSnap.notRead || rpm.busy || notchPartial || rpmPartial ? "Partial report · Some status values unknown"
    : "Settings loaded";
  const linkLabel = {
    connected: "Connected", connecting: "Connecting", reconnecting: "Reconnecting",
    disconnected: "Disconnected", error: "Connection error",
  }[connectionStatus];

  return (
    <div className="panel filters-page">
      <PageStateHeader title="Filters" status={<>
          <span className="badge">{linkLabel}</span>
          {connected && <span data-testid="filters-read-state">{readState}</span>}
          {connected && ready && (
            <strong>{saving ? "Saving…" : saveBlocked ? "Reload required" : pageDirty ? "Unsaved edits" : "No local edits"}</strong>
          )}
      </>} actions={<>
        <button type="button" className="primary" disabled={!canSave} onClick={() => void onSave()}>
          Save
        </button>
        <button type="button" className="ghost" disabled={!connected} onClick={onReload}>
          Reload{pageDirty ? " (discard edits)" : ""}
        </button>
        <ScopedDefaults
          host={host}
          group="filters"
          onReread={load}
          savedRevision={savedRev}
          pageDirty={pageDirty}
          disabled={!!settingsBusy || !ready || postFlashGate || saving}
        />
      </>} />
      {!connected && (
        <p className="banner-warn" data-testid="filters-disconnected">
          {linkLabel}. Filter settings are not loaded. See the Connect page.
        </p>
      )}
      {connected && ready && notchSnap.fcDirty === true && (
        <p className="banner-warn">The controller reports unsaved settings.</p>
      )}
      {settingsBusy && <p className="fail" data-testid="settings-busy">{settingsBusy.message}</p>}
      {(readErr || settingsBusy?.final) && (
        <div role="alert" data-testid="filters-read-error">
          {readErr && <p className="fail">{readErr}</p>}
          <button type="button" onClick={() => void load()}>Read again</button>
        </div>
      )}

      <fieldset disabled={!connected} className="tuning-axis">
        <legend>Low-pass filters</legend>
        <p className="muted">Cutoff range 10–1000 Hz. Enter 0 to turn a filter off. Effective cutoffs are not reported.</p>
        <div className="tuning-grid">
          {FILTER_KEYS.map((key) => (
            <div key={key} className="tuning-field">
              <label htmlFor={key}>{FILTER_LABELS[key]}</label>
              <input
                id={key}
                type={settingsBusy ? "text" : "number"}
                step="1"
                min={0}
                max={1000}
                disabled={!!settingsBusy || !ready}
                value={settingsBusy ? "unknown" : (Number.isFinite(values[key]) ? values[key] : "")}
                aria-describedby={connected && fcRead ? `${key}-read` : undefined}
                aria-invalid={visibleLpfProblem(key) ? true : undefined}
                onChange={(e) => updateField(key, e.target.value)}
              />
              {connected && fcRead && (
                <div id={`${key}-read`}>
                  <small className="muted">{lpfReadLabel(key)}</small>
                  {visibleLpfProblem(key) && <p className="fail">{visibleLpfProblem(key)}</p>}
                </div>
              )}
            </div>
          ))}
        </div>
      </fieldset>

      {connected && <GyroDelay
        current={ready && fcRead && !saving && !settingsBusy && !saveBlocked && !postFlashGate
          && !err && !readErr && !notchSnap.notRead && !incompatible
          && delayRead?.settings === loadedValues && delayRead.notches === notchSnap
          && (rpm.sampleHz === "unknown" || rpm.sampleHz === notchSnap.delayRate)}
        rateToken={notchSnap.delayRate ?? null}
        rawCutoff={delayRead?.cutoff}
        draft={values.gyro_lpf_hz}
      />}

      <fieldset disabled={!connected} className="tuning-axis" data-testid="gyro-notch">
        <legend>Manual gyro notches</legend>
        {connected && fcRead && (
          <p>Reported sample rate · {manualRate ? `${manualRate} Hz` : "unknown"}</p>
        )}
        <p className="muted">
          Centre 20–1000 Hz or 0 for off. Cutoff must be above 0 and below centre.
          Active and Reason show the last report, independent of draft edits.
          {fcRead && !supported && !notchSnap.notRead && (incompatible
            ? " Incompatible storage schema. Gyro notch settings are read-only."
            : " Gyro notch settings unavailable. Values are read-only.")}
          {fcRead && supported && notchPartial && " Gyro notch activity report incomplete or unavailable."}
        </p>
        {notchSnap.notRead && <p className="fail" data-testid="notch-not-read">{notchSnap.notRead}</p>}
        <FilterTable label="Manual gyro notches">
          <thead>
            <tr>
              <th scope="col">Notch</th><th scope="col">Enabled</th>
              <th scope="col" id="notch-centre">Centre (Hz)</th>
              <th scope="col" id="notch-cutoff">Cutoff (Hz)</th>
              <th scope="col">Active</th><th scope="col">Reason</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const d = drafts[r.index];
              const hint = r.supported && draftDirty(r, d) ? draftProblem(d) : null;
              return (
                <tr key={r.index} data-notch={r.index}>
                  <th scope="row" id={`notch-row-${r.index}`}>Notch {r.index}</th>
                  <td>
                    {r.supported ? (
                      <input
                        type="checkbox"
                        aria-label={`Notch ${r.index} enabled`}
                        checked={d.enabled}
                        onChange={(e) => updateDraft(r.index, { enabled: e.target.checked })}
                      />
                    ) : (
                      <span className="muted">{r.center}</span>
                    )}
                  </td>
                  <td>
                    <input
                      id={`gyro_notch${r.index}_hz`}
                      aria-labelledby={`notch-row-${r.index} notch-centre`}
                      type="text"
                      inputMode="decimal"
                      disabled={!r.supported || !d.enabled}
                      value={r.supported ? d.center : r.center}
                      placeholder={r.supported ? "off" : r.center}
                      onChange={(e) => updateDraft(r.index, { center: e.target.value })}
                    />
                  </td>
                  <td>
                    {/* Disabled while the centre is off, but the stored cutoff stays shown and is never cleared. */}
                    <input
                      id={`gyro_notch${r.index}_cutoff_hz`}
                      aria-labelledby={`notch-row-${r.index} notch-cutoff`}
                      type="text"
                      inputMode="decimal"
                      disabled={!r.supported || !d.enabled}
                      value={r.supported ? d.cutoff : r.cutoff}
                      onChange={(e) => updateDraft(r.index, { cutoff: e.target.value })}
                    />
                  </td>
                  <td><code>{r.active}</code></td>
                  <td><code>{r.reason}</code>{hint && <span className="fail"> {hint}</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </FilterTable>
        {notchFcLine && <p className="fail" data-testid="notch-fc-line">{notchFcLine}</p>}
      </fieldset>

      <fieldset disabled={!connected} className="tuning-axis" data-testid="rpm-filter">
        <legend>RPM filter</legend>
        <p className="muted">
          Harmonics 1–3 or 0 for off. Minimum frequency 50–200 Hz. Q range 1–10.
          {fcRead && !rpm.supported && !rpm.busy && (incompatible
            ? " Incompatible storage schema. RPM settings are read-only."
            : " RPM settings or report unavailable. Values are read-only.")}
          {fcRead && rpm.supported && rpmPartial && " RPM activity report incomplete."}
        </p>
        {rpm.busy && <p className="fail" data-testid="rpm-busy">{rpm.busy}</p>}
        <div className="tuning-grid">
          <div className="tuning-field">
            <label htmlFor="rpm_filter_harmonics">Requested harmonics</label>
            <input id="rpm_filter_harmonics" type="text" inputMode="numeric"
              disabled={!rpm.supported} value={rpm.supported ? rpmDraft.harmonics : rpm.harmonics}
              onChange={(e) => updateRpmDraft({ harmonics: e.target.value })} />
          </div>
          <div className="tuning-field">
            <label htmlFor="rpm_filter_min_hz">Minimum frequency (Hz)</label>
            <input id="rpm_filter_min_hz" type="text" inputMode="numeric"
              disabled={!rpm.supported} value={rpm.supported ? rpmDraft.minHz : rpm.minHz}
              onChange={(e) => updateRpmDraft({ minHz: e.target.value })} />
          </div>
          <div className="tuning-field">
            <label htmlFor="rpm_filter_q">Quality factor (Q)</label>
            <input id="rpm_filter_q" type="text" inputMode="decimal"
              disabled={!rpm.supported} value={rpm.supported ? rpmDraft.q : rpm.q}
              onChange={(e) => updateRpmDraft({ q: e.target.value })} />
          </div>
          <div className="tuning-field">
            <span>Motor poles (read-only)</span>
            <code data-rpm="motor_poles">{rpm.motorPoles}</code>
          </div>
        </div>
        {connected && fcRead && rpm.supported && (
          <p>Last requested harmonics · {rpm.harmonics}</p>
        )}
        <p className="muted" id="rpm-report-note">
          Last RPM report · The rate-limited count does not show which individual notches are active.
        </p>
        <FilterTable label="Last RPM report" describedBy="rpm-report-note">
          <thead>
            <tr><th>Filter rate (Hz)</th><th>Rate-limited harmonics</th><th>Filter active</th><th>Filter reason</th></tr>
          </thead>
          <tbody>
            <tr data-rpm-status="1">
              <td><code>{rpm.sampleHz}</code></td>
              <td><code>{rpm.harmonicsActive}</code></td>
              <td><code>{rpm.active}</code></td>
              <td><code>{rpm.reason}</code></td>
            </tr>
          </tbody>
        </FilterTable>
        {rpm.bidirOff && (
          <p className="banner-warn" data-testid="rpm-bidir-off">
            Bidirectional DShot is off. RPM tracking is inactive. The Motors tab shows telemetry status.
          </p>
        )}
        <FilterTable label="Tracked frequencies by motor">
          <thead>
            <tr><th>Motor</th><th>Tracked (Hz)</th></tr>
          </thead>
          <tbody>
            {rpm.motors.map((m) => (
              <tr key={m.motor} data-rpm-motor={m.motor}>
                <td>M{m.motor}</td>
                <td><code>{m.hz}</code></td>
              </tr>
            ))}
          </tbody>
        </FilterTable>
        {rpmHint && <p className="fail" data-testid="rpm-hint">{rpmHint}</p>}
        {rpmFcLine && <p className="fail" data-testid="rpm-fc-line">{rpmFcLine}</p>}
      </fieldset>

      <details>
        <summary>Technical diagnostics</summary>
        <p>Reported storage schema <code>{connected && fcRead ? (incompatible ? "incompatible" : notchSnap.schema ?? "unknown") : "unknown"}</code></p>
        <p>Low-pass keys <code>{protocolKeys.join(", ") || FILTER_KEYS.join(", ")}</code></p>
        <p>Manual notches (schema 8) use the lower −3 dB edge for cutoff. The controller checks the centre against its loop rate.</p>
        <p>RPM filtering (schema 9) uses bidirectional DShot eRPM. <code>rpm_filter_q_x100</code> stores Q × 100.
          Other keys include <code>rpm_filter_harmonics</code>, <code>rpm_filter_min_hz</code> and <code>motor_poles</code>.</p>
      </details>

      {ready && fcRead && <AccelCalSavedNote raw={notchSnap.storageRaw ?? ""} />}
      {msg && <p className="muted">Last reply: {msg}</p>}
      {err && <p className="fail" data-testid="save-error">{err}</p>}
      {saveBlocked && !readErr && !settingsBusy?.final && (
        <button type="button" onClick={() => void load()}>Read again</button>
      )}
    </div>
  );
}

function FilterTable({ label, describedBy, children }: {
  label: string;
  describedBy?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="filter-table-scroll" role="region" aria-label={label} tabIndex={0}>
      <table aria-label={label} aria-describedby={describedBy}>{children}</table>
    </div>
  );
}
