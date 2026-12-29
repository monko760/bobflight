/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PageStateHeader } from "../components/PageStateHeader";
import { useHost } from "../hooks/useHost";
import {
  BOBFLIGHT_PRESETS,
  applyPresetRefusalReason,
  applyPresetSequence,
  buildPresetPreview,
  checkPresetCompatibility,
  filterBobFlightPresets,
  parseStorage,
  type BobFlightPreset,
  type PresetCategory,
  type PresetPreview,
  type StorageSnapshot,
} from "../protocol";
import { StoragePanel } from "../components/StoragePanel";

const CATEGORY_CHIPS: readonly { id: PresetCategory | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "rates", label: "Rates" },
  { id: "tune", label: "Tune" },
  { id: "level", label: "Level" },
  { id: "safety", label: "Safety" },
  { id: "radio", label: "Radio" },
];

const CATEGORY_LABEL: Record<PresetCategory, string> = {
  rates: "Rates",
  tune: "Tune",
  level: "Level",
  safety: "Safety",
  radio: "Radio",
};

const RAM_ONLY_MESSAGE =
  "Applied to controller RAM only. Changes stay in RAM until you click Save to controller.";
const MATCH_MESSAGE = "The controller already matches this preset.";

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function PresetsPage() {
  const { host, connectionStatus, postFlashGate } = useHost();
  const connected = connectionStatus === "connected";
  const [category, setCategory] = useState<PresetCategory | "all">("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [storage, setStorage] = useState<StorageSnapshot | null>(null);
  const [preview, setPreview] = useState<PresetPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [applying, setApplying] = useState(false);
  const [storagePending, setStoragePending] = useState(false);
  const [error, setError] = useState("");
  const [applyError, setApplyError] = useState("");
  const [message, setMessage] = useState("");
  const [progress, setProgress] = useState("");
  const [revision, setRevision] = useState(0);
  const epoch = useRef(0);
  const cancel = useRef(false);
  const abort = useRef<AbortController | null>(null);

  const visible = useMemo(
    () => filterBobFlightPresets(BOBFLIGHT_PRESETS, category, query),
    [category, query],
  );
  const selected = BOBFLIGHT_PRESETS.find((p) => p.id === selectedId) ?? null;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const compat = selected ? checkPresetCompatibility(selected, storage?.scope) : null;

  const loadPreview = useCallback(async (preset: BobFlightPreset | null) => {
    const token = ++epoch.current;
    setError("");
    setPreview(null);
    if (connectionStatus !== "connected" || postFlashGate) {
      setStorage(null);
      return;
    }
    setBusy(true);
    try {
      const storageRaw = await host.sendCommand("storage");
      if (token !== epoch.current) return;
      const snap = parseStorage(storageRaw);
      setStorage(snap);
      const dump = await host.sendCommand("dump all");
      if (token !== epoch.current) return;
      await host.sendCommand("status");
      if (token !== epoch.current) return;
      if (preset) setPreview(buildPresetPreview(preset, dump));
    } catch (e) {
      if (token === epoch.current) {
        setStorage(null);
        setPreview(null);
        setError(errorText(e));
      }
    } finally {
      if (token === epoch.current) setBusy(false);
    }
  }, [host, connectionStatus, postFlashGate]);

  useEffect(() => {
    void loadPreview(selected);
    return () => { epoch.current++; };
  }, [loadPreview, selected]);

  useEffect(() => () => { abort.current?.abort(); }, []);
  useEffect(() => {
    if (!connected && applying) {
      cancel.current = true;
      abort.current?.abort();
    }
  }, [connected, applying]);

  const armed = !!storage?.armed;
  const benchActive = !!storage?.benchActive;
  const calibrationActive = !!storage?.calibrationActive;
  const changedCount = preview?.changedCount ?? 0;
  const applyDisabled =
    !connected ||
    !!postFlashGate ||
    !selected ||
    !storage ||
    !preview ||
    busy ||
    applying ||
    storagePending ||
    armed ||
    benchActive ||
    calibrationActive ||
    !compat?.compatible ||
    changedCount === 0 ||
    !host.sendBackupCommand;

  async function applyToRam() {
    if (applyDisabled || !selected || !storage) return;
    const token = epoch.current;
    cancel.current = false;
    abort.current = new AbortController();
    setApplying(true);
    setError("");
    setApplyError("");
    setMessage("");
    setProgress("");
    try {
      let live: StorageSnapshot;
      try {
        live = parseStorage(await host.sendCommand("storage"));
        if (token === epoch.current) setStorage(live);
      } catch (e) {
        setApplyError(`Preset apply refused: storage status could not be read (${errorText(e)}). Nothing was sent.`);
        return;
      }
      const outcome = await applyPresetSequence({
        send: async (cmd) => {
          if (!host.sendBackupCommand) throw new Error("Preset apply refused: this connection cannot send preset commands.");
          return host.sendBackupCommand(cmd, { signal: abort.current?.signal });
        },
        preset: selected,
        guards: {
          connected: host.getConnectionStatus() === "connected" && !postFlashGate,
          postFlashGate: !!postFlashGate,
          armed: !!live.armed,
          benchActive: !!live.benchActive,
          calibrationActive: !!live.calibrationActive,
        },
        storageScope: live.scope,
        signal: abort.current.signal,
        shouldCancel: () => cancel.current,
        onProgress: (p) => {
          if (token === epoch.current) setProgress(`Applying ${p.index} of ${p.total}: ${p.command}`);
        },
      });
      if (outcome.status !== "ok") setApplyError(outcome.reason);
      if (token !== epoch.current) return;
      if (outcome.status === "ok") {
        setMessage(RAM_ONLY_MESSAGE);
        setApplying(false);
        setProgress("");
        setRevision((r) => r + 1);
        await loadPreview(selected);
      } else {
        setApplying(false);
        setProgress("");
        if (outcome.appliedCount > 0) {
          setRevision((r) => r + 1);
          await loadPreview(selected);
        }
      }
    } catch (e) {
      setApplyError(errorText(e));
    } finally {
      setApplying(false);
      setProgress("");
    }
  }

  const disabledReason = (() => {
    if (!connected) return "Connect a controller to preview or apply a preset.";
    if (postFlashGate) return "Verify the controller after flashing before applying a preset.";
    if (!selected) return "Select a preset to preview the controller diff.";
    if (storage && compat && !compat.compatible) {
      return `This firmware is missing ${compat.missingScopes.join(", ")}. Unsupported preset commands are not sent.`;
    }
    if (armed) return "Disarm before applying a preset.";
    if (benchActive) return "Stop motor tests before applying a preset.";
    if (calibrationActive) return "Finish calibration before applying a preset.";
    if (preview && preview.changedCount === 0) return MATCH_MESSAGE;
    return applyPresetRefusalReason(selected, {
      connected,
      postFlashGate: !!postFlashGate,
      armed,
      benchActive,
      calibrationActive,
    }, storage?.scope);
  })();

  const connectionLabel = {
    connected: "Connected", connecting: "Connecting", reconnecting: "Reconnecting",
    disconnected: "Disconnected", error: "Connection error",
  }[connectionStatus];
  const previewState = !connected ? null
    : postFlashGate ? "Preview unavailable"
    : applying ? "Applying to RAM…"
    : applyError ? "Apply error"
    : error ? "Read failed"
    : !selected ? "No preset selected"
    : busy ? "Loading preview…"
    : storage && compat && !compat.compatible ? "Incompatible preset"
    : !preview || !storage ? "No preview"
    : changedCount === 0 ? "Preview matches controller"
    : changedCount === 1 ? "1 difference in preview"
    : `${changedCount} differences in preview`;

  return (
    <div className="panel">
      <PageStateHeader
        title="Presets"
        status={<>
          <span className="badge">{connectionLabel}</span>
          {previewState && <span>{previewState}</span>}
          {connected && !postFlashGate && message === RAM_ONLY_MESSAGE && <strong>Last apply was to RAM only</strong>}
        </>}
        actions={selected && (
          <button type="button" disabled={!connected || busy || applying} onClick={() => void loadPreview(selected)}>
            Reload preview
          </button>
        )}
      />
      <p className="muted">
        Built-in BobFlight presets apply to controller RAM only. Review the preview, click Apply to RAM, then Save to controller to keep the settings.
      </p>

      {!connected && (
        <p className="fail">Disconnected — connect on the Connect page first.</p>
      )}

      <div className="row" style={{ flexWrap: "wrap", gap: "0.5rem", marginTop: "0.75rem" }} data-testid="preset-category-chips">
        {CATEGORY_CHIPS.map((chip) => (
          <button
            key={chip.id}
            type="button"
            className={category === chip.id ? "primary" : "ghost"}
            aria-pressed={category === chip.id}
            data-testid={`preset-chip-${chip.id}`}
            onClick={() => setCategory(chip.id)}
          >
            {chip.label}
          </button>
        ))}
      </div>

      <div className="row" style={{ marginTop: "0.75rem" }}>
        <label htmlFor="preset-search">Search presets</label>
        <input
          id="preset-search"
          aria-label="Search presets"
          data-testid="preset-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      <ul data-testid="preset-list" style={{ listStyle: "none", padding: 0, marginTop: "1rem" }}>
        {visible.map((preset) => {
          const itemCompat = storage ? checkPresetCompatibility(preset, storage.scope) : { compatible: true, missingScopes: [] as string[] };
          const selectedItem = selectedId === preset.id;
          return (
            <li key={preset.id} style={{ marginBottom: "0.5rem" }}>
              <button
                type="button"
                data-testid={`preset-${preset.id}`}
                aria-pressed={selectedItem}
                disabled={applying}
                className={selectedItem ? "primary" : "ghost"}
                onClick={() => { if (applying) return; setSelectedId(preset.id); setMessage(""); setError(""); setApplyError(""); }}
                style={{ width: "100%", textAlign: "left" }}
              >
                <strong>{preset.title}</strong>
                {" · "}
                {CATEGORY_LABEL[preset.category]}
                <div className="muted">{preset.summary}</div>
                {storage && !itemCompat.compatible && (
                  <div className="fail" data-testid={`preset-incompatible-${preset.id}`}>
                    Incompatible: firmware is missing {itemCompat.missingScopes.join(", ")}
                  </div>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {visible.length === 0 && <p className="muted">No presets match this filter.</p>}

      {selected && (
        <section style={{ marginTop: "1rem" }} data-testid="preset-preview">
          <h3>Preview Diff — {selected.title}</h3>
          {storage && compat && !compat.compatible && (
            <p className="fail" data-testid="preset-incompatible-selected">
              Incompatible: firmware is missing {compat.missingScopes.join(", ")}. Apply is disabled and no unsupported commands are sent.
            </p>
          )}
          {!connected && <p className="muted">Connect a controller to load the current dump and preview this preset.</p>}
          {connected && busy && !preview && <p className="muted">Reading storage, dump all, and status…</p>}
          {preview && (
            <>
              <table data-testid="preset-preview-table" style={{ width: "100%", marginTop: "0.75rem" }}>
                <thead>
                  <tr>
                    <th>Setting</th>
                    <th>Current</th>
                    <th>After Preset</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row) => (
                    <tr
                      key={row.key}
                      data-testid={`preset-preview-row-${row.key}`}
                      data-changed={row.changed ? "yes" : "no"}
                      style={row.changed ? { fontWeight: 600, background: "rgba(255, 196, 0, 0.12)" } : undefined}
                    >
                      <td>{row.key}</td>
                      <td>{row.currentValue ?? "—"}</td>
                      <td>{row.nextValue}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="muted" data-testid="preset-preview-counts">
                {preview.changedCount} changed, {preview.unchangedCount} unchanged
              </p>
              {preview.changedCount === 0 && (
                <p data-testid="preset-already-matches">{MATCH_MESSAGE}</p>
              )}
            </>
          )}

          {armed && <p className="fail">Disarm to apply a preset.</p>}
          {disabledReason && applyDisabled && preview && preview.changedCount !== 0 && (
            <p className="muted">{disabledReason}</p>
          )}
          <div className="row">
            <button
              type="button"
              className="primary"
              data-testid="preset-apply-ram"
              disabled={applyDisabled}
              onClick={() => void applyToRam()}
            >
              Apply to RAM
            </button>
            {applying && (
              <button
                type="button"
                data-testid="preset-apply-cancel"
                onClick={() => { cancel.current = true; }}
              >
                Cancel
              </button>
            )}
          </div>
          {progress && <p className="muted" data-testid="preset-apply-progress">{progress}</p>}
          {message && <p className="muted" data-testid="preset-apply-message">{message}</p>}
        </section>
      )}

      {(applyError || error) && <p className="fail" role="alert" data-testid="preset-error">{[applyError, error].filter(Boolean).join(" ")}</p>}

      <StoragePanel
        revision={revision}
        blocked={busy || applying || !connected}
        onPending={setStoragePending}
        onRestored={() => { void loadPreview(selectedRef.current); }}
        onSaved={() => {
          // P1: a verified Save to controller persists the RAM-only preset; clear that banner.
          // A failed Save never reaches onSaved, so the banner stays visible.
          setMessage((m) => (m === RAM_ONLY_MESSAGE ? "" : m));
        }}
      />
    </div>
  );
}
