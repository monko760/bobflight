/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * App-wide older-firmware notice. Reads a live `storage` snapshot only.
 * Never flashes firmware and never writes controller RAM or flash.
 */
import { useEffect, useRef, useState } from "react";
import { useHost } from "../hooks/useHost";
import {
  detectOlderFirmware,
  readVerifiedLiveStorage,
  type OlderFirmwareNotice,
} from "../protocol";

export const OLDER_FIRMWARE_STILL_WORKS =
  "Existing tabs plus Backup, Restore, and Settings diff still work.";
export const OLDER_FIRMWARE_UPDATE_TEXT =
  "Newer controls stay disabled until the controller is updated via the Firmware Flasher tab. This notice never flashes firmware.";

export function olderFirmwareReportedText(notice: OlderFirmwareNotice): string {
  const schema = `The controller reported storage schema ${notice.reportedSchema}; this Configurator expects schema ${notice.expectedSchema}.`;
  if (notice.missingScopes.length === 0) return schema;
  return `${schema} The controller storage scope is missing: ${notice.missingScopes.join(", ")}.`;
}

export function OlderFirmwareBanner({
  onOpenFlasher,
}: {
  onOpenFlasher?: () => void;
}) {
  const { host, connectionStatus, postFlashGate } = useHost();
  const connected = connectionStatus === "connected" && !postFlashGate;
  const [notice, setNotice] = useState<OlderFirmwareNotice | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [loading, setLoading] = useState(false);
  const mounted = useRef(true);
  const epoch = useRef(0);
  const abort = useRef<AbortController | null>(null);

  function stale(id: number): boolean {
    return !mounted.current || id !== epoch.current;
  }

  useEffect(() => {
    mounted.current = true;
    const id = ++epoch.current;
    abort.current?.abort();
    abort.current = new AbortController();
    setNotice(null);
    setDismissed(false);
    setLoading(false);

    if (!connected || !host || typeof host.sendCommand !== "function") {
      return () => {
        mounted.current = false;
        abort.current?.abort();
      };
    }

    setLoading(true);
    const signal = abort.current.signal;
    void (async () => {
      try {
        const raw = await host.sendCommand("storage", { signal });
        if (stale(id)) return;
        if (host.getConnectionStatus() !== "connected") return;
        const live = readVerifiedLiveStorage(raw);
        setNotice(detectOlderFirmware(live));
      } catch {
        if (stale(id)) return;
        setNotice(null);
      } finally {
        if (!stale(id)) setLoading(false);
      }
    })();

    return () => {
      mounted.current = false;
      abort.current?.abort();
    };
  }, [host, connected]);

  if (!connected || loading || dismissed || !notice) return null;

  return (
    <div className="banner-warn" role="status" data-testid="older-firmware-banner">
      <p data-testid="older-firmware-reported">{olderFirmwareReportedText(notice)}</p>
      <p data-testid="older-firmware-still-works">{OLDER_FIRMWARE_STILL_WORKS}</p>
      <p data-testid="older-firmware-update">{OLDER_FIRMWARE_UPDATE_TEXT}</p>
      <div>
        {onOpenFlasher && (
          <button type="button" data-testid="older-firmware-flasher" onClick={onOpenFlasher}>
            Firmware Flasher
          </button>
        )}{" "}
        <button
          type="button"
          className="ghost"
          data-testid="older-firmware-dismiss"
          onClick={() => setDismissed(true)}
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}
