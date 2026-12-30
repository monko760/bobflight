// Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useHost } from "../hooks/useHost";
import {
  canSaveStorage,
  parseStorage,
  scopeHasBeacon,
  beaconExportValueValid,
  type StorageSnapshot,
} from "../protocol";
import { PageStateHeader } from "../components/PageStateHeader";
import { StoragePanel } from "../components/StoragePanel";
import type { CliCommand } from "../protocol";

/**
 * Beeper page (N8 DShot beacon).
 * Live only when the connected firmware advertises `beacon` in its `storage` scope
 * (N8, schema 14 append-only). Older firmware keeps the honest-disabled surface.
 * DShot-only: no board definition has a hardware buzzer/beeper pin.
 */

export const BEEPER_DISABLED_REASON =
  "This firmware does not advertise the DShot beacon (storage scope has no beacon).";
export const HARDWARE_BUZZER_UNAVAILABLE =
  "Unavailable: no hardware buzzer pin is defined in the board definitions. The beacon uses the DShot motors only.";
export const BEACON_TEST_SAFETY_NOTE =
  "Props off for bench tests. Test Beacon plays the selected tone on the motors through DShot while disarmed.";
export const RX_SET_N6_NOTE =
  "After saving, assign the BEEPER switch to an AUX channel on the Modes tab (Radio-switch modes).";
export const RX_LOST_NOTE =
  "Fires about every 1.2 s, only while disarmed, after a receiver link that was seen since boot is lost.";

const KEYS = ["dshot_beacon_tone", "dshot_beacon_rx_lost", "dshot_beacon_rx_set"] as const;
type Key = (typeof KEYS)[number];
export type BeeperDraft = Record<Key, string>;

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const firstLine = (raw: string) => raw.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";

function parseGet(raw: string, key: string): string {
  const line = firstLine(raw);
  if (!line.startsWith(key + "=")) throw new Error("get " + key + " failed: " + JSON.stringify(raw.trim()));
  const v = line.slice(key.length + 1);
  if (!beaconExportValueValid(key, v)) throw new Error("get " + key + " returned an invalid value: " + JSON.stringify(v));
  return v;
}

export function BeeperPage({ dirtyRef }: { dirtyRef?: { current: boolean } }) {
  const { host, connectionStatus, postFlashGate, refreshStatus } = useHost();
  const [busy, setBusy] = useState(false);
  const [storage, setStorage] = useState<StorageSnapshot | null>(null);
  const [supported, setSupported] = useState(false);
  const [loaded, setLoaded] = useState<BeeperDraft | null>(null);
  const [draft, setDraft] = useState<BeeperDraft | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [testReply, setTestReply] = useState("");
  const [cooldown, setCooldown] = useState(false);
  const [panelEligible, setPanelEligible] = useState(false);
  const [storagePending, setStoragePending] = useState(false);
  const [revision, setRevision] = useState(0);
  const epoch = useRef(0);
  const cooldownTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const connected = connectionStatus === "connected";

  const load = useCallback(async () => {
    const token = ++epoch.current;
    setPanelEligible(false); setStorage(null); setSupported(false); setLoaded(null); setDraft(null); setError(""); setMessage(""); setTestReply("");
    if (connectionStatus !== "connected") return;
    setBusy(true);
    try {
      const snap = parseStorage(await host.sendCommand("storage"));
      if (token !== epoch.current) return;
      setStorage(snap);
      if (!scopeHasBeacon(snap.scope)) return;
      const next = {} as BeeperDraft;
      for (const k of KEYS) {
        next[k] = parseGet(await host.sendCommand(("get " + k) as CliCommand), k);
        if (token !== epoch.current) return;
      }
      setLoaded(next); setDraft({ ...next }); setSupported(true);
    } catch (e) {
      if (token === epoch.current) setError(errorText(e));
    } finally {
      if (token === epoch.current) setBusy(false);
    }
  }, [host, connectionStatus]);
  useEffect(() => { void load(); return () => { epoch.current++; }; }, [load]);
  useEffect(() => () => { if (cooldownTimer.current) clearTimeout(cooldownTimer.current); }, []);

  const armed = !!storage?.armed;
  const benchActive = !!storage?.benchActive;
  const dirty = !!draft && !!loaded && KEYS.some((k) => draft[k] !== loaded[k]);
  useLayoutEffect(() => {
    if (!dirtyRef) return;
    dirtyRef.current = dirty;
    return () => { dirtyRef.current = false; };
  }, [dirtyRef, dirty]);
  const locked = busy || storagePending || armed || !!postFlashGate || !connected;
  const storageEligible = panelEligible && canSaveStorage(storage, connected, storagePending);
  const canSave = supported && !!draft && dirty && !locked && storageEligible;
  const draftTone = draft ? Number(draft.dshot_beacon_tone) : 0;
  const canTest = supported && connected && !busy && !armed && !benchActive && !postFlashGate && draftTone >= 1 && draftTone <= 5 && !cooldown;

  async function save() {
    if (!canSave || !draft || !loaded) return;
    const token = epoch.current;
    setBusy(true); setError(""); setMessage("");
    try {
      for (const k of KEYS) {
        const v = draft[k];
        if (v === loaded[k]) continue;
        if (token !== epoch.current || host.getConnectionStatus() !== "connected") throw new Error("Connection changed; reload beeper settings before continuing");
        const reply = firstLine(await host.sendCommand(("set " + k + " " + v) as CliCommand));
        if (!reply.startsWith("ok " + k + "=")) throw new Error(reply || "set " + k + " failed");
      }
      const saved = firstLine(await host.sendCommand("save"));
      if (!/^(saved|ok)/.test(saved)) throw new Error(saved || "save failed");
      const next = {} as BeeperDraft;
      for (const k of KEYS) next[k] = parseGet(await host.sendCommand(("get " + k) as CliCommand), k);
      if (token !== epoch.current) return;
      setLoaded(next); setDraft({ ...next });
      setRevision((r) => r + 1);
      setMessage(saved);
      void refreshStatus?.().catch(() => {}); // F2: re-read status after a verified Save (settings_ok)
    } catch (e) {
      if (token === epoch.current) { setStorage(null); setError(errorText(e) + ". Some values may already be applied. Reload before retrying."); }
    } finally {
      if (token === epoch.current) setBusy(false);
    }
  }

  async function testBeacon() {
    if (!canTest || !draft) return;
    const token = epoch.current;
    setBusy(true); setTestReply("");
    setCooldown(true);
    if (cooldownTimer.current) clearTimeout(cooldownTimer.current);
    cooldownTimer.current = setTimeout(() => setCooldown(false), 1000);
    try {
      const reply = (await host.sendCommand(("beacon test " + draft.dshot_beacon_tone) as CliCommand)).trim();
      if (token === epoch.current) setTestReply(reply);
    } catch (e) {
      if (token === epoch.current) setTestReply(errorText(e));
    } finally {
      if (token === epoch.current) setBusy(false);
    }
  }

  const live = supported && !!draft && !!loaded;

  const missingScope = !!storage && !scopeHasBeacon(storage.scope);
  const link = {
    connected: "Connected", connecting: "Connecting", reconnecting: "Reconnecting",
    disconnected: "Disconnected", error: "Connection error",
  }[connectionStatus];
  const readState = !connected ? null
    : error ? (live ? "Save outcome uncertain" : "Read failed")
    : postFlashGate ? "Beeper unavailable"
    : busy ? (live ? "Beeper busy" : "Loading settings…")
    : live ? "Settings loaded"
    : missingScope ? "Beacon not available" : "Waiting for settings";
  const editState = !connected || !live ? null
    : error ? "Reload required"
    : busy || postFlashGate ? null
    : dirty ? "Unsaved beacon edits" : "No local edits";

  return (
    <div className="panel">
      <PageStateHeader
        title="Beeper"
        status={<>
          <span className="badge">{link}</span>
          {readState && <span>{readState}</span>}
          {editState && <strong>{editState}</strong>}
        </>}
        actions={live && draft && (
          <>
            <button type="button" className="primary" disabled={!canSave} onClick={() => void save()}>Save</button>
            <button type="button" className="ghost" disabled={busy || !connected} onClick={() => void load()}>Reload controller</button>
          </>
        )}
      />
      <p className="muted">
        {live && !storageEligible ? "Save is unavailable. Check the current storage report." : live
          ? "Save writes beacon edits to the controller. Reload controller replaces the draft. Save applied settings stores only changes already on the controller."
          : "The DShot beacon plays a tone on the motors while disarmed. It is available only on firmware that advertises the beacon."}
      </p>

      {!connected && <p className="fail">Disconnected — connect on the Connect page first.</p>}

      {live && draft ? (
        <section style={{ marginTop: "1rem" }} data-beeper-settings="editable">
          <h3>DShot beacon</h3>
          {armed && <p className="fail">Disarm to change beeper settings or test the beacon.</p>}
          <fieldset disabled={locked} style={{ border: 0, padding: 0 }}>
            <div className="row" style={{ alignItems: "center" }}>
              <label htmlFor="dshot_beacon_tone">DShot Beacon Tone</label>
              <select id="dshot_beacon_tone" aria-label="dshot_beacon_tone" value={draft.dshot_beacon_tone}
                onChange={(e) => setDraft({ ...draft, dshot_beacon_tone: e.target.value })}>
                <option value="0">Off (0)</option>
                {[1, 2, 3, 4, 5].map((t) => <option key={t} value={String(t)}>Tone {t}</option>)}
              </select>
            </div>
            <div className="row" style={{ alignItems: "center" }}>
              <label htmlFor="dshot_beacon_rx_lost">RX Lost Beacon</label>
              <input id="dshot_beacon_rx_lost" aria-label="dshot_beacon_rx_lost" type="checkbox" checked={draft.dshot_beacon_rx_lost === "1"}
                onChange={(e) => setDraft({ ...draft, dshot_beacon_rx_lost: e.target.checked ? "1" : "0" })} />
            </div>
            <p className="muted">{RX_LOST_NOTE}</p>
            <div className="row" style={{ alignItems: "center" }}>
              <label htmlFor="dshot_beacon_rx_set">RX Set (AUX Switch) Beacon</label>
              <input id="dshot_beacon_rx_set" aria-label="dshot_beacon_rx_set" type="checkbox" checked={draft.dshot_beacon_rx_set === "1"}
                onChange={(e) => setDraft({ ...draft, dshot_beacon_rx_set: e.target.checked ? "1" : "0" })} />
            </div>
            <p className="muted" data-beeper-rx-set-note>{RX_SET_N6_NOTE}</p>
          </fieldset>
          <div className="row">
            <button type="button" data-testid="beacon-test" disabled={!canTest} onClick={() => void testBeacon()}>Test Beacon</button>
          </div>
          <p className="muted" data-beeper-test-note>{BEACON_TEST_SAFETY_NOTE} Test Beacon uses the tone selected above.</p>
          {testReply && <p data-testid="beacon-test-reply" style={{ whiteSpace: "pre-wrap" }}>{testReply}</p>}
          {message && <p className="muted">{message}</p>}
          <StoragePanel externalHold={storage} onEligibility={setPanelEligible} requiredScope="beacon" revision={revision} blocked={dirty} onPending={setStoragePending} onRestored={load} />
        </section>
      ) : (
        connected && !busy && !error && missingScope && (
          <div className="banner-warn" style={{ marginTop: "1rem" }} data-beeper-settings="disabled">
            Disabled: {BEEPER_DISABLED_REASON}
          </div>
        )
      )}

      <section style={{ marginTop: "1rem" }} data-hardware-buzzer="unavailable">
        <h3>Hardware Buzzer</h3>
        <p className="muted">{HARDWARE_BUZZER_UNAVAILABLE}</p>
      </section>
      {error && <p className="fail" role="alert">{error}</p>}
    </div>
  );
}
