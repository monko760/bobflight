/**
 * Firmware Flasher: WebUSB DFU (ST ROM) or mock for CI/demo.
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MCU_FLASH_SIZE, ST_DFU_PID, ST_DFU_VID } from "@bobflight/protocol";
import {
  BOARD_OPTIONS,
  FLASH_CAPABILITIES,
  HEX_CHECKS_PERFORMED,
  createFlasher,
  isWebUsbAvailable,
  mcuDisplayName,
  mcuHintFromFilename,
  parseIntelHex,
  protocolFlasherReady,
  tryBindProtocolFlasher,
  validateFirmwareForBoard,
  readHexBoardStamp,
  hexBoardStampLabel,
  HEX_STAMP_LEGACY_NOTE,
  HEX_STAMP_VERIFIED_NOTE,
  webUsbUnavailableReason,
  type BoardId,
  type FlashPhase,
  type FlashProgress,
  type Flasher,
  type FlasherKind,
  type ParsedHex,
} from "../flasher";
import { useHost } from "../hooks/useHost";
import { identityGate, identityView, readBoardIdentity, type IdentityRead, type VersionHost } from "../flasher/boardIdentity";
import { TargetCatalog } from "../targets/TargetCatalog";
import { HexBuilder } from "../flasher/HexBuilder";
import { DiagnosticConsole } from "../flasher/DiagnosticConsole";
import { DiagnosticProfileControls, customProfileProblem } from "../flasher/DiagnosticProfileControls";
import { customProfile } from "../targets/catalog";
import {
  MCU_FAMILY_FILTERS,
  emptyPickerMessage,
  familyCounts,
  filterBoards,
  pickerOptions,
  type McuFamilyFilter,
} from "../flasher/boardPicker";
import { loadReleaseBundleHex, reduceBundleStatus, type BundleFile, type BundleStatus } from "../flasher/releaseBundle";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { parseCliInput, isBootloaderCommand, type CliCommand } from "../protocol";
import {
  BOOTLOADER_RESET_NOTE,
  BOOTLOADER_UNVERIFIED_NOTE,
  SELECT_STM32_BOOTLOADER_PROMPT,
  bootloaderConfirmLabel,
  bootloaderConfirmMessage,
  bootloaderConfirmTitle,
  bootloaderRefusalLine,
  isBootloaderResetAck,
  parseBootloaderCommand,
} from "../protocol/bootloaderConfirm";

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
}

function phasePercent(p: FlashProgress): number {
  if (p.phase === "done") return 100;
  if (p.phase === "cancelled" || p.phase === "error" || p.phase === "idle") {
    return p.bytesTotal > 0
      ? Math.min(99, Math.round((100 * p.bytesWritten) / p.bytesTotal))
      : 0;
  }
  if (p.phase === "opening") return 5;
  if (p.phase === "erasing") return 15;
  if (p.phase === "writing") {
    const frac = p.bytesTotal > 0 ? p.bytesWritten / p.bytesTotal : 0;
    return Math.min(80, Math.max(25, 25 + Math.round(55 * frac)));
  }
  if (p.phase === "verifying") {
    const frac = p.bytesTotal > 0 ? p.bytesWritten / p.bytesTotal : 1;
    return Math.min(95, Math.max(80, 80 + Math.round(15 * frac)));
  }
  if (p.phase === "leaving") return 97;
  return 0;
}

function isStDfuVidPid(vendorId: number, productId: number): boolean {
  return vendorId === ST_DFU_VID && productId === ST_DFU_PID;
}

/** Chrome empty picker / NotFoundError guidance (filters stay 0483:DF11 only). */
const DFU_EMPTY_PICKER_HELP =
  "No ST ROM DFU (0483:DF11) found in Chrome. On Windows only, Device Manager: check for STM32 BOOTLOADER (0483:DF11): not COM port. If ST DFU appears in Device Manager but Chrome picker is empty → use Zadig to install WinUSB driver on that interface, then restart Chrome. If only COM port shows → use software CLI 'bl' command or hold BOOT / bridge BOOT pads while plugging USB.";

/** Chrome Access denied on device open (still 0483:DF11 only). */
const DFU_ACCESS_DENIED_HELP =
  "Chrome Access denied opening ST DFU (0483:DF11). Close other STM/DFU software or configurator tabs; on Windows only, verify Zadig driver is set to WinUSB (not libusbK) on STM32 BOOTLOADER; restart Chrome completely; then re-enter DFU.";

function formatDfuUsbError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const name = err instanceof DOMException ? err.name : "";
  const lower = raw.toLowerCase();

  if (lower.includes("device was disconnected") || lower.includes("device disconnected")) {
    return `USB device was disconnected (${raw}).`;
  }

  const accessDenied =
    name === "SecurityError" ||
    lower.includes("access denied") ||
    lower.includes("accessdenied") ||
    lower.includes("failed to open") ||
    lower.includes("unable to claim") ||
    lower.includes("claim interface");
  if (accessDenied) {
    return `${DFU_ACCESS_DENIED_HELP} (Chrome: ${raw})`;
  }

  const emptyPicker =
    name === "NotFoundError" ||
    lower.includes("no device selected") ||
    lower.includes("no devices found") ||
    lower.includes("no compatible devices") ||
    lower.includes("not found");
  if (emptyPicker) {
    return `No device selected. Cancelling the picker makes no changes. If the list was empty: ${DFU_EMPTY_PICKER_HELP} (${raw})`;
  }
  return raw;
}

const IN_PROGRESS: ReadonlySet<FlashPhase> = new Set([
  "opening",
  "erasing",
  "writing",
  "verifying",
  "leaving",
]);

const MOCK_ONLY_DONE =
  "MOCK ONLY: no firmware written to the board";

const FLASH_FAIL_RECOVERY =
  "The board stays in, or can re-enter, the ST ROM bootloader. Re-select STM32 BOOTLOADER (0483:DF11) if the device was lost, then use Flash again. This page never retries automatically. If software bootloader entry is unavailable, use the board BOOT button or BOOT bridge while plugging USB.";

function dfuFlashSizeMismatch(flashBytes: number, mcu: string | undefined): string | null {
  if (!mcu || !(mcu in MCU_FLASH_SIZE)) return null;
  const expected = MCU_FLASH_SIZE[mcu as keyof typeof MCU_FLASH_SIZE];
  if (flashBytes !== expected) {
    return `Opened DFU device flash size ${flashBytes} bytes does not match selected ${mcu} flash (${expected} bytes).`;
  }
  return null;
}

export function FlasherPage({ onBusyChange }: { onBusyChange?: (busy: boolean) => void } = {}) {
  const {
    host,
    connectionStatus,
    postFlashGate,
    setPostFlashGate,
    clearPostFlashGateAfterReconnect,
  } = useHost();

  const [boardId, setBoardId] = useState<BoardId>("");
  const [customMcu, setCustomMcu] = useState("");
  const [customFlash, setCustomFlash] = useState("");
  const [customHse, setCustomHse] = useState("");
  const [diagnosticAssumptions, setDiagnosticAssumptions] = useState(false);
  const [diagnosticConsoleActive, setDiagnosticConsoleActive] = useState(false);
  /** Demo/mock default OFF: explicit opt-in required. */
  const [useMock, setUseMock] = useState(false);
  const [mockUnderstood, setMockUnderstood] = useState(false);
  const [propsOff, setPropsOff] = useState(false);
  const [backupTaken, setBackupTaken] = useState(false);
  const [boardMatchConfirmed, setBoardMatchConfirmed] = useState(false);
  const [identityRead, setIdentityRead] = useState<IdentityRead>({ kind: "idle" });
  const [manualBoardConfirmed, setManualBoardConfirmed] = useState(false);
  const [fullChipErase, setFullChipErase] = useState(false);
  const [fullEraseConfirmed, setFullEraseConfirmed] = useState(false);

  const [fileName, setFileName] = useState<string | null>(null);
  const [fileSize, setFileSize] = useState<number | null>(null);
  const [parsed, setParsed] = useState<ParsedHex | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const fileSeqRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [buildBusy, setBuildBusy] = useState(false);
  const [pickerFamily, setPickerFamily] = useState<McuFamilyFilter>("All");
  const [pickerQuery, setPickerQuery] = useState("");
  const [bundleStatus, setBundleStatus] = useState<BundleStatus>(null);
  const [bundleBusy, setBundleBusy] = useState(false);
  const bundleSeqRef = useRef(0);
  const bundleStatusEpochRef = useRef(0);
  const bundleBoardRef = useRef(boardId);
  useEffect(() => {
    const previous = bundleBoardRef.current;
    bundleBoardRef.current = boardId;
    if (previous !== boardId) {
      bundleStatusEpochRef.current++;
      setBundleStatus((s) => reduceBundleStatus(s, { type: "board-change", previous, next: boardId }));
    }
  }, [boardId]);
  const builderRef = useRef(false);

  const [deviceLabel, setDeviceLabel] = useState<string | null>(null);
  const [claimedVid, setClaimedVid] = useState<number | null>(null);
  const [claimedPid, setClaimedPid] = useState<number | null>(null);

  const [progress, setProgress] = useState<FlashProgress>({
    phase: "idle",
    bytesWritten: 0,
    bytesTotal: 0,
  });
  const [busy, setBusy] = useState(false);
  const operationRef = useRef(false);
  const pickerRef = useRef(false);
  const previousBoardRef = useRef("");
  const [pickerBusy, setPickerBusy] = useState(false);
  const [verifyingReconnect, setVerifyingReconnect] = useState(false);
  const loadingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [showReconnectHint, setShowReconnectHint] = useState(false);
  const [mockFlashComplete, setMockFlashComplete] = useState(false);
  const [flasher, setFlasher] = useState<Flasher | null>(null);
  const [pendingBl, setPendingBl] = useState<CliCommand | null>(null);
  const [blBusy, setBlBusy] = useState(false);
  const [blReply, setBlReply] = useState<string | null>(null);
  const [blNote, setBlNote] = useState<string | null>(null);
  const [awaitingDfuSelect, setAwaitingDfuSelect] = useState(false);
  const [dfuOpened, setDfuOpened] = useState(false);
  const [dfuFlashBytes, setDfuFlashBytes] = useState<number | null>(null);
  const [flashFailure, setFlashFailure] = useState<{ stage: FlashPhase; message: string } | null>(null);
  const lastActivePhaseRef = useRef<FlashPhase>("idle");
  const blAckedRef = useRef(false);

  const board = useMemo(
    () => BOARD_OPTIONS.find((b) => b.boardId === boardId),
    [boardId],
  );
  const pickerCounts = useMemo(() => familyCounts(BOARD_OPTIONS), []);
  const pickerMatchCount = useMemo(
    () => filterBoards(BOARD_OPTIONS, pickerFamily, pickerQuery).length,
    [pickerFamily, pickerQuery],
  );
  const pickerList = useMemo(
    () => pickerOptions(BOARD_OPTIONS, pickerFamily, pickerQuery, boardId),
    [pickerFamily, pickerQuery, boardId],
  );

  // Board auto-detect: read `version` per CDC connection (gated, bounded retry), and on 'Read again'.
  // The result is kept after CDC disconnects (DFU needs CDC closed) only to pre-select and to
  // hard-block a mismatch. In DFU the manual confirm is ALWAYS required (Config Lead ruling (c)).
  // A DFU re-plug makes it stale, so an earlier mismatch never blocks a different device.
  const [identityReadSeq, setIdentityReadSeq] = useState(0);
  useEffect(() => {
    if (connectionStatus !== "connected" || !host || typeof host.sendCommand !== "function") return;
    const ac = new AbortController();
    void readBoardIdentity(host as VersionHost, ac.signal).then((r) => {
      if (ac.signal.aborted) return;
      setIdentityRead(r);
      const v = identityView(r);
      // Auto-detect never overrides a selection the user already made (X9).
      if (v.preselect) setBoardId((cur) => (cur === "" ? (v.preselect as BoardId) : cur));
    }).catch(() => {});
    return () => ac.abort();
  }, [connectionStatus, host, identityReadSeq]);
  const idView = useMemo(() => identityView(identityRead), [identityRead]);

  const onBuildBusy = useCallback((active: boolean) => {
    builderRef.current = active; setBuildBusy(active);
    if (active) {
      if (fileInputRef.current) fileInputRef.current.value = '';
      fileSeqRef.current++; loadingRef.current = false; setFileLoading(false);
      setParsed(null); setFileName(null); setFileSize(null); setParseError(null);
      setBoardMatchConfirmed(false); setFullEraseConfirmed(false); setShowReconnectHint(false); setMockFlashComplete(false);
      setProgress({phase:"idle",bytesWritten:0,bytesTotal:0});
    }
    onBusyChange?.(active || operationRef.current);
  }, [onBusyChange]);

  const diagnostic = board?.imageProfile === 'f405-usb-diagnostic';
  const customBoard = !!customProfile(boardId);
  const customProblem = customProfileProblem(customBoard,customMcu,customFlash,customHse);
  const onDiagnosticActive = useCallback((active:boolean)=>{
    setDiagnosticConsoleActive(active);onBusyChange?.(active||operationRef.current||builderRef.current);
  },[onBusyChange]);
  const [protocolReady, setProtocolReady] = useState(() => protocolFlasherReady());
  const webUsbOk = useMemo(() => isWebUsbAvailable(), []);

  useEffect(() => {
    let cancelled = false;
    void tryBindProtocolFlasher().then((ok) => {
      if (!cancelled) setProtocolReady(ok || protocolFlasherReady());
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const liveDisabledReason = useMemo(() => {
    if (!webUsbOk) return webUsbUnavailableReason();
    if (!protocolReady) {
      return "Protocol WebUSB DFU API (createFlasher) not exported yet: mock available in demo mode";
    }
    return null;
  }, [webUsbOk, protocolReady]);

  const kind: FlasherKind = useMock ? "mock" : "webusb-dfu";
  const isLive = kind === "webusb-dfu";
  const demoMode = useMock;

  const stDfuClaimed =
    claimedVid != null &&
    claimedPid != null &&
    isStDfuVidPid(claimedVid, claimedPid);

  useEffect(() => {
    setError(null);
    try {
      const f = createFlasher(useMock ? "mock" : "webusb-dfu");
      setFlasher(f);
    } catch (err) {
      setFlasher(null);
      setError(err instanceof Error ? err.message : String(err));
    }
    setDeviceLabel(null);
    setClaimedVid(null);
    setClaimedPid(null);
    setDfuOpened(false);
    setDfuFlashBytes(null);
    setShowReconnectHint(false);
    setMockFlashComplete(false);
    setFlashFailure(null);
    setProgress({ phase: "idle", bytesWritten: 0, bytesTotal: 0 });
  }, [useMock]);

  useEffect(() => {
    if (!flasher) return;
    return flasher.onProgress((p) => {
      setProgress(p);
      if (IN_PROGRESS.has(p.phase)) lastActivePhaseRef.current = p.phase;
    });
  }, [flasher]);

  useEffect(() => {
    if (!demoMode) setMockUnderstood(false);
  }, [demoMode]);

  const validationError = useMemo(
    () => customProblem ?? validateFirmwareForBoard(parsed, boardId, fileName),
    [parsed, boardId, fileName, customProblem],
  );
  const hexStamp = useMemo(() => (parsed && !parseError ? readHexBoardStamp(parsed) : null), [parsed, parseError]);

  const flashing = busy || IN_PROGRESS.has(progress.phase);
  useEffect(() => { setManualBoardConfirmed(false); }, [boardId, fileName, identityRead]);
  useEffect(() => { setBoardMatchConfirmed(false); setFullEraseConfirmed(false); }, [boardId, parsed, fileName, deviceLabel, useMock, customMcu, customFlash, customHse, diagnosticAssumptions]);
  useEffect(() => {
    setClaimedVid(null); setClaimedPid(null); setDeviceLabel(null);
    setDfuOpened(false); setDfuFlashBytes(null);
    setDiagnosticAssumptions(false);
    if (previousBoardRef.current && previousBoardRef.current !== boardId) {
      setPropsOff(false); setBackupTaken(false);
    }
    previousBoardRef.current = boardId;
  }, [boardId, customMcu, customFlash, customHse]);
  useEffect(() => {
    const usb = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & {usb?: EventTarget}).usb;
    if (!usb?.addEventListener) return;
    const disconnected = () => { setIdentityRead((cur) => cur.kind === "idle" ? cur : { kind: "stale", message: "DFU device was disconnected; a re-plugged device may be a different board" }); setClaimedVid(null); setClaimedPid(null); setDeviceLabel(null); setDfuOpened(false); setDfuFlashBytes(null); setBoardMatchConfirmed(false); setFullEraseConfirmed(false); };
    usb.addEventListener('disconnect', disconnected);
    return () => usb.removeEventListener('disconnect', disconnected);
  }, []);
  useEffect(() => () => { fileSeqRef.current++; }, []);
  useEffect(() => () => { flasher?.cancel(); }, [flasher]);
  useEffect(() => {
    if (!flashing && !buildBusy) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [flashing, buildBusy]);
  const cdcConnected = connectionStatus === "connected";
  const cdcConnectedLive = isLive && cdcConnected;

  useEffect(() => {
    if (cdcConnected) return;
    if (blAckedRef.current) {
      setAwaitingDfuSelect(true);
      setBlNote("USB serial disconnected. That is not proof of DFU. Select STM32 BOOTLOADER (0483:DF11).");
    }
  }, [cdcConnected]);

  const deviceMcuMismatch = useMemo(() => {
    if (!isLive || dfuFlashBytes == null || !board) return null;
    return dfuFlashSizeMismatch(dfuFlashBytes, board.mcu);
  }, [isLive, dfuFlashBytes, board]);

  const onPickFile = useCallback(
    async (file: File | null, fromBuilder = false, fromBundle = false) => {
      if (flashing || diagnosticConsoleActive || operationRef.current || (builderRef.current && !fromBuilder)) return;
      const currentSeq = ++fileSeqRef.current;
      /* #239 QA follow-up: a standalone (non-bundle) pick supersedes a release
       * bundle load still in flight, so that load can no longer replace this file. */
      if (!fromBundle) bundleSeqRef.current++;
      if (!fromBundle) bundleStatusEpochRef.current++;
      setBundleStatus((s) => reduceBundleStatus(s, { type: "file-pick", fromBundle }));
      setBoardMatchConfirmed(false);
      setFullEraseConfirmed(false);
      setParseError(null);
      setParsed(null);
      setFileName(null);
      setFileSize(null);
      setShowReconnectHint(false);
      setMockFlashComplete(false);
      setProgress({ phase: "idle", bytesWritten: 0, bytesTotal: 0 });

      if (!file) {
        loadingRef.current = false;
        setFileLoading(false);
        return;
      }

      if (file.size > 8 * 1024 * 1024) {
        loadingRef.current = false;
        setFileLoading(false);
        setParseError('Firmware file exceeds the 8 MiB input limit.');
        return;
      }
      loadingRef.current = true;
      setFileName(file.name);
      setFileSize(file.size);
      setFileLoading(true);

      try {
        const text = await file.text();
        if (fileSeqRef.current !== currentSeq) return;
        const hint = mcuHintFromFilename(file.name);
        const hex = parseIntelHex(text, { mcuHint: hint });
        setParsed(hex);
      } catch (err) {
        if (fileSeqRef.current !== currentSeq) return;
        setParseError(err instanceof Error ? err.message : String(err));
      } finally {
        if (fileSeqRef.current === currentSeq) {
          loadingRef.current = false;
          setFileLoading(false);
        }
      }
    },
    [flashing, diagnosticConsoleActive],
  );

  const onPickBundle = async (list: FileList | null) => {
    if (flashing || diagnosticConsoleActive || operationRef.current || builderRef.current) return;
    const seq = ++bundleSeqRef.current;
    const statusEpoch = bundleStatusEpochRef.current;
    const showStatus = (status: BundleStatus) => {
      if (bundleStatusEpochRef.current === statusEpoch) setBundleStatus(status);
    };
    setBundleStatus(null);
    if (!list || list.length === 0) return;
    if (!board) {
      setBundleStatus({ ok: false, text: "Select a target board before loading a release HEX bundle." });
      return;
    }
    setBundleBusy(true);
    try {
      const files: BundleFile[] = [];
      for (const f of Array.from(list)) {
        if (f.size > 8 * 1024 * 1024) {
          showStatus({ ok: false, text: `${f.name} exceeds the 8 MiB input limit.` });
          return;
        }
        const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath;
        files.push({ name: rel || f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
      }
      const result = await loadReleaseBundleHex(files, {
        boardId: board.boardId,
        mcu: board.mcu,
        imageProfile: board.imageProfile ?? "main",
      });
      if (bundleSeqRef.current !== seq) return;
      if (!result.ok) {
        showStatus({ ok: false, text: result.error });
        return;
      }
      await onPickFile(new File([result.text], result.fileName, { type: "text/plain" }), false, true);
      if (bundleSeqRef.current !== seq) return;
      showStatus({ ok: true, text: result.message });
    } catch (err) {
      if (bundleSeqRef.current === seq) showStatus({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      if (bundleSeqRef.current === seq) setBundleBusy(false);
    }
  };

  async function onRequestDevice() {
    if (builderRef.current || flashing || diagnosticConsoleActive || pickerRef.current || operationRef.current || !isLive || liveDisabledReason || cdcConnectedLive) return;
    if (!flasher?.requestDevice) {
      setError("Device picker not available on this flasher");
      return;
    }
    pickerRef.current = true;
    setPickerBusy(true);
    setBoardMatchConfirmed(false);
    setFullEraseConfirmed(false);
    setError(null);
    setDeviceLabel(null);
    setClaimedVid(null);
    setClaimedPid(null);
    setDfuOpened(false);
    setDfuFlashBytes(null);
    try {
      const info = await flasher.requestDevice();
      if (!isStDfuVidPid(info.vendorId, info.productId)) {
        setError(
          `Rejected device VID ${info.vendorId.toString(16)} PID ${info.productId.toString(16)}: need ST ROM DFU ${ST_DFU_VID.toString(16)}:${ST_DFU_PID.toString(16)} (0483:DF11)`,
        );
        return;
      }
      if (!flasher.inspectDevice) {
        setError("Cannot open STM32 BOOTLOADER (0483:DF11). DFU is ready only after that device is opened.");
        return;
      }
      const opened = await flasher.inspectDevice({
        expectedMcu: board?.mcu,
        ...(diagnostic ? { imageProfile: "f405-usb-diagnostic" as const } : {}),
      });
      if (!opened.opened || !isStDfuVidPid(opened.vendorId, opened.productId)) {
        setError("STM32 BOOTLOADER (0483:DF11) was not opened. A USB disconnect is not proof of DFU.");
        return;
      }
      const sizeMismatch = dfuFlashSizeMismatch(opened.flashBytes, board?.mcu);
      if (sizeMismatch) {
        setError(sizeMismatch);
        return;
      }
      const name =
        opened.productName ??
        `VID ${opened.vendorId.toString(16)} PID ${opened.productId.toString(16)}`;
      setClaimedVid(opened.vendorId);
      setClaimedPid(opened.productId);
      setDfuOpened(true);
      setDfuFlashBytes(opened.flashBytes);
      setAwaitingDfuSelect(false);
      setDeviceLabel(
        `${name}${opened.serialNumber ? ` · ${opened.serialNumber}` : ""} · 0483:DF11 opened · ${opened.flashBytes / 1024} KiB flash`,
      );
    } catch (err) {
      setDfuOpened(false);
      setError(formatDfuUsbError(err));
    } finally {
      pickerRef.current = false;
      setPickerBusy(false);
    }
  }

  async function onFlash() {
    if (builderRef.current || flashing || diagnosticConsoleActive || pickerRef.current || operationRef.current || loadingRef.current) return;
    if (!board || !flasher || !parsed || !propsOff || !backupTaken) return;
    if (identityGate(idView, board, parsed.mcu, manualBoardConfirmed, isLive).blocked) return;
    if (fullChipErase && !fullEraseConfirmed) {
      setError("Confirm full chip erase risk and recovery preparation before flashing.");
      return;
    }
    if (diagnostic && !diagnosticAssumptions) return;

    if (validationError) {
      setError(validationError);
      return;
    }

    if (isLive) {
      if (liveDisabledReason) {
        setError(`Live DFU disabled: ${liveDisabledReason}`);
        return;
      }
      if (cdcConnectedLive) {
        setError("Configurator is still connected over CDC. Disconnect CDC before flashing in DFU mode.");
        return;
      }
      if (!stDfuClaimed || !dfuOpened) {
        setError("No opened ST DFU device (0483:DF11). Select and open STM32 BOOTLOADER before live flash.");
        return;
      }
      if (deviceMcuMismatch) {
        setError(deviceMcuMismatch);
        return;
      }
      if (!boardMatchConfirmed) {
        setError("Confirm target board match and recovery availability before live flash.");
        return;
      }
    } else {
      if (!mockUnderstood) {
        setError("Confirm mock understanding before Demo flash.");
        return;
      }
    }

    operationRef.current = true;
    onBusyChange?.(true);
    setBusy(true);
    setError(null);
    setShowReconnectHint(false);
    setMockFlashComplete(false);
    setFlashFailure(null);
    lastActivePhaseRef.current = "opening";

    if (isLive) {
      setPostFlashGate(true, board.boardId);
    }

    try {
      await flasher.flash(parsed, {
        expectedMcu: board.mcu,
        verify: true,
        leave: !diagnostic,
        ...(fullChipErase ? { eraseMode: "full-chip" as const } : {}),
        ...(diagnostic ? { imageProfile: "f405-usb-diagnostic" as const } : {}),
      });
      if (isLive) {
        setShowReconnectHint(true);
      } else {
        setMockFlashComplete(true);
        setProgress((prev) => ({
          ...prev,
          phase: "done",
          message: MOCK_ONLY_DONE,
        }));
      }
    } catch (err) {
      // Conservative recovery gate: DO NOT clear postFlashGate on live flash error!
      setShowReconnectHint(false);
      const stage = lastActivePhaseRef.current;
      const raw = err instanceof DOMException && err.name === "AbortError"
        ? "Flash cancelled"
        : formatDfuUsbError(err);
      const cancelled = (err instanceof DOMException && err.name === "AbortError")
        || raw.toLowerCase() === "flash cancelled";
      const lost = /disconnect/i.test(raw);
      setFlashFailure({
        stage: cancelled ? "cancelled" : stage,
        message: cancelled
          ? `Flash cancelled during ${stage}.`
          : lost
            ? `Flash failed at ${stage}: device disconnected. ${raw}`
            : `Flash failed at ${stage}. ${raw}`,
      });
      setError(raw);
      setProgress((prev) => ({ ...prev, phase: cancelled ? "cancelled" : "error", message: raw }));
    } finally {
      operationRef.current = false;
      onBusyChange?.(false);
      if (isLive) { setClaimedVid(null); setClaimedPid(null); setDeviceLabel(null); setDfuOpened(false); setDfuFlashBytes(null); }
      setFullEraseConfirmed(false);
      setBusy(false);
    }
  }

  function onRequestBootloader(discard: boolean) {
    if (!cdcConnected || !host || typeof host.sendCommand !== "function" || blBusy || flashing) return;
    const raw = discard ? "bl discard" : "bl";
    const cmd = parseBootloaderCommand(raw) ?? parseCliInput(raw);
    if (!cmd || !isBootloaderCommand(cmd)) return;
    if (discard && cmd !== "bl discard") return;
    if (!discard && cmd !== "bl") return;
    setPendingBl(cmd);
  }

  async function onConfirmBootloader() {
    const cmd = pendingBl;
    setPendingBl(null);
    if (!cmd || !host || typeof host.sendCommand !== "function") return;
    setBlBusy(true);
    setBlReply(null);
    setBlNote(null);
    setAwaitingDfuSelect(false);
    blAckedRef.current = false;
    try {
      const reply = await host.sendCommand(cmd);
      const refusal = bootloaderRefusalLine(reply);
      if (refusal) {
        setBlReply(refusal);
        setBlNote(null);
        return;
      }
      if (isBootloaderResetAck(reply)) {
        blAckedRef.current = true;
        setBlReply(reply.trim());
        setBlNote(BOOTLOADER_RESET_NOTE);
        if (host.getConnectionStatus() !== "connected") {
          setAwaitingDfuSelect(true);
        }
        return;
      }
      setBlReply(reply.trim() || "Bootloader request returned no acknowledgement.");
      setBlNote(BOOTLOADER_UNVERIFIED_NOTE);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setBlReply(msg);
      setBlNote(BOOTLOADER_UNVERIFIED_NOTE);
    } finally {
      setBlBusy(false);
    }
  }

  function onCancel() {
    flasher?.cancel();
  }

  async function onConfirmReconnect() {
    if (verifyingReconnect) return;
    setVerifyingReconnect(true);
    try {
      const verified = await clearPostFlashGateAfterReconnect();
      if (verified) { setShowReconnectHint(false); setError(null); }
      else setError('Reconnect a live board in Connect and verify the expected target and firmware. Configuration remains locked.');
    } finally { setVerifyingReconnect(false); }
  }

  const idGate = identityGate(idView, board, parsed?.mcu, manualBoardConfirmed, isLive);

  const canFlashLive =
    !!board &&
    !idGate.blocked &&
    !diagnosticConsoleActive &&
    !buildBusy &&
    (!diagnostic || diagnosticAssumptions) &&
    !!flasher &&
    !!parsed &&
    !parseError &&
    !fileLoading &&
    !validationError &&
    propsOff &&
    backupTaken &&
    boardMatchConfirmed &&
    (!fullChipErase || fullEraseConfirmed) &&
    !flashing &&
    !pickerBusy &&
    !cdcConnectedLive &&
    !liveDisabledReason &&
    stDfuClaimed &&
    dfuOpened &&
    !deviceMcuMismatch;

  const canFlashMock =
    !!board &&
    !idGate.blocked &&
    !diagnosticConsoleActive &&
    !buildBusy &&
    (!diagnostic || diagnosticAssumptions) &&
    !!flasher &&
    !!parsed &&
    !parseError &&
    !fileLoading &&
    !validationError &&
    propsOff &&
    backupTaken &&
    (!fullChipErase || fullEraseConfirmed) &&
    !flashing &&
    demoMode &&
    mockUnderstood;

  const canFlash = isLive ? canFlashLive : canFlashMock;

  const pct = phasePercent(progress);

  const flashTitle = !propsOff
    ? "Confirm props removed & battery unplugged first"
    : !backupTaken
      ? "Confirm diff all backup taken and recovery method prepared"
      : fullChipErase && !fullEraseConfirmed
        ? "Confirm full chip erase risk and recovery preparation"
        : diagnostic && !diagnosticAssumptions
          ? "Confirm the diagnostic MCU, clock and USB-only assumptions"
          : !boardId
            ? "Select an exact target board"
            : fileLoading
              ? "Loading firmware file…"
              : !parsed
                ? "Select a valid .hex file"
                : validationError
                  ? validationError
                  : idGate.blocked
                    ? idGate.reasons[0]
                  : isLive && liveDisabledReason
                    ? liveDisabledReason
                    : isLive && cdcConnectedLive
                      ? "Disconnect CDC connection before flashing in DFU"
                      : isLive && deviceMcuMismatch
                        ? deviceMcuMismatch
                      : isLive && (!stDfuClaimed || !dfuOpened)
                        ? "Open STM32 BOOTLOADER 0483:DF11 first"
                        : isLive && !boardMatchConfirmed
                          ? "Confirm exact board target match"
                          : demoMode && !mockUnderstood
                            ? "Confirm demo mock understanding"
                            : "Start flash process";

  return (
    <div className="panel flasher-page">
      <TargetCatalog />
      <div className="flasher-header">
        <h2>Firmware Flasher</h2>
        <span className="muted">{fullChipErase ? "Full main-flash erase" : "Sector erase"} + readback verification</span>
        <span className={`pill ${isLive ? "pill-live" : "pill-mock"}`}>
          {isLive ? (liveDisabledReason ? "live DFU unavailable" : "live WebUSB DFU") : "demo / mock"}
        </span>
      </div>

      <p className="muted">
        Stepwise firmware flashing via ST ROM USB DFU (VID 0x0483 / PID 0xDF11).{" "}
        {fullChipErase
          ? "Full chip erase clears all main flash sectors before programming and verified readback. All existing firmware and saved settings will be erased."
          : "Only sectors touched by the image are erased. Saved settings may persist or reset. Incompatible settings require separate recovery review. A fresh_install_required message does not authorize erasing settings."}
      </p>

      {!FLASH_CAPABILITIES.supportsCliFlash && (
        <p className="muted" style={{ marginTop: "-0.35rem" }}>
          Writing firmware uses DFU, not CLI. The bl command only requests bootloader entry. Alternative command below requires a raw BIN, not the HEX selected here:{" "}
          <code>{FLASH_CAPABILITIES.hostEquivalent}</code>
        </p>
      )}

      {liveDisabledReason && !useMock && (
        <div className="banner-warn" role="status">
          <strong>Live DFU unavailable:</strong> {liveDisabledReason}. You may select
          Demo mode below for UI simulation (no hardware writes).
        </div>
      )}

      {demoMode && (
        <div className="banner-warn" role="alert">
          <strong>DEMO / MOCK MODE: This will NOT reflash your flight controller.</strong>{" "}
          Demo mode performs <em>zero</em> USB writes. Board firmware is unchanged.
        </div>
      )}

      {cdcConnectedLive && (
        <div className="banner-warn" role="status">
          <strong>Disconnect Configurator CDC before flashing in DFU mode.</strong>{" "}
          Configurator is currently connected over CDC. Disconnect CDC and put board into ST ROM DFU mode (0483:DF11) before flashing.
        </div>
      )}

      {/* Stage 1 */}
      <section className="preflight" aria-label="Stage 1: Safety & Backup">
        <h3>Stage 1: Safety, Backup & Recovery Setup</h3>
        <p className="muted" style={{ marginTop: "0.25rem" }}>
          Prepare recovery before proceeding.{" "}
          {fullChipErase
            ? "Full main-flash erase will wipe all internal main flash sectors (firmware and saved settings) before programming and readback verification."
            : "Sector erase only clears sectors touched by the image; settings are not guaranteed to reset or survive."}
        </p>
        <ul className="preflight-list">
          <li>
            <strong>Backup:</strong> If the current firmware is readable, use its configurator to save a <code>diff all</code> backup. If no configuration can be read, acknowledge that it cannot be recovered by this page.
          </li>
          <li className="warn-item">
            <strong>Safety:</strong> Remove propellers, disconnect battery (USB power only), keep craft secured.
          </li>
          <li>
            <strong>Recovery plan:</strong> Ensure you have an independent recovery method. If the software bootloader CLI command fails, locate the physical BOOT button or BOOT pads on your board.
          </li>
        </ul>

        <div className="row" style={{ marginTop: "0.5rem", alignItems: "center" }}>
          <label
            htmlFor="props-off"
            style={{ display: "flex", gap: "0.5rem", color: "#fecaca" }}
          >
            <input
              id="props-off"
              type="checkbox"
              checked={propsOff}
              disabled={flashing || buildBusy || diagnosticConsoleActive}
              onChange={(e) => setPropsOff(e.target.checked)}
            />
            Propellers removed, battery disconnected / craft safe: required
          </label>
        </div>

        <div className="row" style={{ marginTop: "0.35rem", alignItems: "center" }}>
          <label
            htmlFor="backup-taken"
            style={{ display: "flex", gap: "0.5rem", color: "#fde68a" }}
          >
            <input
              id="backup-taken"
              type="checkbox"
              checked={backupTaken}
              disabled={flashing || buildBusy || diagnosticConsoleActive}
              onChange={(e) => setBackupTaken(e.target.checked)}
            />
            Saved any readable configuration (or accept that no backup is available) and confirmed independent recovery: required
          </label>
        </div>

        <div className="row" style={{ marginTop: "0.35rem", alignItems: "center" }}>
          <label
            htmlFor="full-chip-erase"
            style={{ display: "flex", gap: "0.5rem", color: "#e2e8f0" }}
          >
            <input
              id="full-chip-erase"
              type="checkbox"
              checked={fullChipErase}
              disabled={flashing || buildBusy || diagnosticConsoleActive}
              onChange={(e) => {
                setFullChipErase(e.target.checked);
                setFullEraseConfirmed(false);
              }}
            />
            Full chip erase (internal flash)
          </label>
        </div>

        {fullChipErase && (
          <div className="full-erase-details" style={{ marginTop: "0.4rem", marginLeft: "1.5rem" }}>
            <p className="muted" style={{ fontSize: "0.85rem", margin: "0.25rem 0 0.4rem 0" }}>
              Full chip erase targets internal main flash only: erase every sector, verify all flash is blank, then program and read back the HEX. Cancellation or failure cannot restore erased data; recover in DFU with the correct HEX. It does not affect OTP memory, option bytes, or external memory storage.
            </p>
            <div className="row" style={{ alignItems: "center" }}>
              <label
                htmlFor="full-erase-confirmed"
                style={{ display: "flex", gap: "0.5rem", color: "#fde68a" }}
              >
                <input
                  id="full-erase-confirmed"
                  type="checkbox"
                  checked={fullEraseConfirmed}
                  disabled={flashing || buildBusy || diagnosticConsoleActive}
                  onChange={(e) => setFullEraseConfirmed(e.target.checked)}
                />
                All firmware and saved settings will be erased. I have the matching HEX and a verified independent DFU recovery method.
              </label>
            </div>
          </div>
        )}
      </section>

      {/* Stage 2 */}
      <section className="preflight" aria-label="Stage 2: Target Selection" style={{ marginTop: "0.75rem" }}>
        <h3>Stage 2: Select Target Board</h3>
        <div className="row" style={{ marginTop: "0.5rem" }}>
          <div style={{ flex: 1 }}>
            <fieldset id="board-family-filter" style={{ border: 0, padding: 0, margin: "0 0 0.5rem" }}>
              <legend>MCU family</legend>
              <div role="group" aria-label="Filter boards by MCU family" style={{ display: "flex", gap: "0.35rem", flexWrap: "wrap" }}>
                {MCU_FAMILY_FILTERS.map((fam) => (
                  <button
                    key={fam}
                    type="button"
                    id={`board-family-${fam.toLowerCase()}`}
                    aria-pressed={pickerFamily === fam}
                    disabled={flashing || buildBusy || pickerBusy || diagnosticConsoleActive}
                    onClick={() => setPickerFamily(fam)}
                  >
                    {fam === "All" ? "All" : `STM32${fam}`} ({pickerCounts[fam]})
                  </button>
                ))}
              </div>
            </fieldset>
            <label htmlFor="board-search">Search boards</label>
            <input
              id="board-search"
              type="search"
              placeholder="Board name, board id, manufacturer or MCU"
              value={pickerQuery}
              disabled={flashing || buildBusy || pickerBusy || diagnosticConsoleActive}
              onChange={(e) => setPickerQuery(e.target.value)}
              style={{ display: "block", width: "100%", marginBottom: "0.5rem" }}
            />
            <p className="muted" id="board-picker-count" aria-live="polite" style={{ marginTop: 0 }}>
              Filters match {pickerMatchCount} of {BOARD_OPTIONS.length} target profiles. The full list includes USB-only diagnostics. Hardware compatibility is unverified.
              {pickerList.selectedHidden ? " The selected board is kept in the list although the filter hides it." : ""}
            </p>
            {pickerMatchCount === 0 && (
              <p role="status" id="board-picker-empty" className="muted">{emptyPickerMessage(pickerFamily, pickerQuery)}</p>
            )}
            <label htmlFor="board">Target Board</label>
            <select
              id="board"
              value={boardId}
              disabled={flashing || buildBusy || pickerBusy || diagnosticConsoleActive}
              onChange={(e) => setBoardId(e.target.value as BoardId)}
            >
              <option value="" disabled>Select a known board or custom profile</option>
              {pickerList.visible.map((b) => (
                <option key={b.boardId} value={b.boardId}>
                  {customProfile(b.boardId) ? b.label : `${b.label} (${b.mcuDisplay}) · ${b.support}${!b.motorOutput ? " · no motor output" : ""}`}
                  {b.primary ? ": primary" : ""}
                </option>
              ))}
            </select>
            <p className="muted" style={{ marginTop: "0.35rem" }}>
              Expected MCU gate: {board && !customProblem ? mcuDisplayName(board.mcu) : "no supported profile selected"}: firmware HEX must match this MCU family.
            </p>
          </div>
        </div>
        <div aria-label="Board identity" id="board-identity" style={{ marginTop: "0.5rem" }}>
          <p className="muted">
            Flight controller reports: board_id <code id="fc-board-id">{idView.boardId}</code>
            {" · "}board_target <code id="fc-board-target">{idView.target}</code>
            {" · "}board_mcu <code id="fc-board-mcu">{idView.mcu}</code>
            {" · "}firmware file board marker <code id="hex-board-marker">{hexStamp ? hexBoardStampLabel(hexStamp) : idGate.hexMarker}</code>
          </p>
          <p className="muted" id="hex-checks-performed">
            {hexStamp?.status === "valid" ? HEX_STAMP_VERIFIED_NOTE : hexStamp?.status === "corrupt" ? "The embedded board identity record is corrupt." : HEX_CHECKS_PERFORMED}
          </p>
          {idView.note && <p className="muted" id="board-identity-note">{idView.note}</p>}
          {idView.canRetry && connectionStatus === "connected" && (
            <button type="button" id="board-identity-reread" onClick={() => setIdentityReadSeq((n) => n + 1)}>Read again</button>
          )}
          {idGate.reasons.filter((r) => !r.startsWith("Manual")).map((r) => (
            <p key={r} role="alert" className="board-identity-block" style={{ color: "#fca5a5" }}>{r}</p>
          ))}
          {idGate.needsConfirm && (
            <label htmlFor="manual-board-confirm" style={{ display: "flex", gap: "0.5rem", color: "#fde68a" }}>
              <input
                id="manual-board-confirm"
                type="checkbox"
                checked={manualBoardConfirmed}
                disabled={flashing || buildBusy || diagnosticConsoleActive}
                onChange={(e) => setManualBoardConfirmed(e.target.checked)}
              />
              The flight controller did not confirm this board. I selected it manually and confirm it is correct: required
            </label>
          )}
        </div>
        {diagnostic && <DiagnosticProfileControls custom={customBoard} mcu={customMcu} flash={customFlash} hse={customHse} confirmed={diagnosticAssumptions} disabled={flashing||buildBusy||pickerBusy||diagnosticConsoleActive} onMcu={setCustomMcu} onFlash={setCustomFlash} onHse={setCustomHse} onConfirm={setDiagnosticAssumptions}/>}
      </section>

      {/* Stage 3 */}
      <section className="preflight" aria-label="Stage 3: Firmware File" style={{ marginTop: "0.75rem" }}>
        <h3>Stage 3: Build or Load Firmware (.hex)</h3>
        <HexBuilder boardId={boardId} customMcu={customMcu} customFlash={customFlash} customHse={customHse}
          disabled={flashing || pickerBusy || fileLoading || diagnosticConsoleActive || cdcConnectedLive || demoMode}
          onBusyChange={onBuildBusy} onLoad={(file) => onPickFile(file, true)} />
        <div className="row" style={{ marginTop: "0.5rem" }} id="release-bundle">
          <div style={{ flex: 2 }}>
            <label htmlFor="release-bundle-files">Release HEX bundle (boards.json + .hex files)</label>
            <input
              id="release-bundle-files"
              type="file"
              multiple
              disabled={flashing || pickerBusy || fileLoading || bundleBusy || diagnosticConsoleActive || buildBusy}
              onChange={(e) => { void onPickBundle(e.target.files); e.target.value = ""; }}
            />
            <label htmlFor="release-bundle-folder" style={{ marginLeft: "0.5rem" }}>or bundle folder</label>
            <input
              id="release-bundle-folder"
              type="file"
              multiple
              {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
              disabled={flashing || pickerBusy || fileLoading || bundleBusy || diagnosticConsoleActive || buildBusy}
              onChange={(e) => { void onPickBundle(e.target.files); e.target.value = ""; }}
            />
            <p className="muted" style={{ marginTop: "0.25rem" }}>
              Loads the output of <code>build_all_boards.py</code> from your computer: <code>boards.json</code> (schema_version 1) and the HEX files. The selected board&apos;s HEX is accepted only if its SHA-256 matches boards.json and its embedded BFBID01 stamp matches both the manifest and the selected target. No server is used.
            </p>
            {bundleStatus && (
              <p id="release-bundle-status" role={bundleStatus.ok ? "status" : "alert"} style={{ color: bundleStatus.ok ? undefined : "#fca5a5" }}>
                {bundleStatus.text}
              </p>
            )}
          </div>
        </div>
        <p className="muted" style={{ marginTop: "0.25rem" }}>
          Build from this local source checkout, or import an existing Intel HEX for your exact target. Building never flashes a controller; filenames alone do not prove compatibility.
        </p>
        <div className="row" style={{ marginTop: "0.5rem" }}>
          <div style={{ flex: 2 }}>
            <label htmlFor="hex-file">Firmware File (.hex)</label>
            <input
              id="hex-file"
              ref={fileInputRef}
              type="file"
              accept=".hex,application/octet-stream,text/plain"
              disabled={flashing || buildBusy || diagnosticConsoleActive}
              onChange={(e) => {
                const f = e.target.files?.[0] ?? null;
                void onPickFile(f);
              }}
            />
            {fileLoading && (
              <p className="muted" style={{ marginTop: "0.35rem" }}>
                Parsing firmware file…
              </p>
            )}
            {fileName && !fileLoading && (
              <p className="muted" style={{ marginTop: "0.35rem" }}>
                Selected: <strong>{fileName}</strong>
                {fileSize != null ? ` · ${formatBytes(fileSize)}` : ""}
                {parsed
                  ? ` · image ${formatBytes(parsed.byteLength)} @ 0x${parsed.startAddress.toString(16)}`
                  : ""}
              </p>
            )}
            {parseError && <div className="fail">{parseError}</div>}
            {validationError && !parseError && parsed && (
              <div className="fail" style={{ marginTop: "0.4rem" }}>
                {validationError}
              </div>
            )}
            {parsed && !parseError && !validationError && (
              <p className="muted" style={{ marginTop: "0.35rem" }} id="hex-stamp-note">{hexStamp?.status === "valid" ? HEX_STAMP_VERIFIED_NOTE : hexStamp?.status === "untagged" ? HEX_STAMP_LEGACY_NOTE : HEX_CHECKS_PERFORMED}</p>
            )}
          </div>
        </div>
      </section>

      {/* Stage 4 */}
      <section className="preflight" aria-label="Stage 4: DFU Bootloader Setup" style={{ marginTop: "0.75rem" }}>
        <h3>Stage 4: Enter DFU Mode & Disconnect CDC</h3>
        <ul className="preflight-list">
          <li>
            <strong>Software method:</strong> Use <em>Reboot to bootloader…</em> below, or type <code>bl</code> in the CLI tab. If dirty settings are refused, review and save them first; <code>bl discard</code> is never sent automatically. A serial disconnect alone does not prove DFU.
          </li>
          <li>
            <strong>Physical method:</strong> If the FC is unresponsive or software bootloader command is unavailable, use the board manufacturer's documented BOOT button or BOOT bridge while plugging USB, or an established SWD recovery route. If BOOT is broken or inaccessible, do not rely on software bl to recover failed firmware startup.
          </li>
          <li>
            <strong>Disconnect CDC:</strong> Ensure the CDC serial connection in Configurator is disconnected before proceeding to claim the DFU device.
          </li>
        </ul>
        {cdcConnected && (
          <div className="row" style={{ marginTop: "0.5rem", alignItems: "center", gap: "0.5rem" }}>
            <button
              type="button"
              id="reboot-to-bootloader"
              disabled={blBusy || flashing || buildBusy || diagnosticConsoleActive}
              onClick={() => onRequestBootloader(false)}
            >
              {blBusy ? "Requesting bootloader…" : "Reboot to bootloader…"}
            </button>
            <button
              type="button"
              id="reboot-to-bootloader-discard"
              className="ghost"
              disabled={blBusy || flashing || buildBusy || diagnosticConsoleActive}
              onClick={() => onRequestBootloader(true)}
            >
              Reboot to bootloader (discard unsaved)…
            </button>
          </div>
        )}
        {blReply && (
          <div className={bootloaderRefusalLine(blReply) || blNote === BOOTLOADER_UNVERIFIED_NOTE ? "fail" : "banner-info"} role="status" style={{ marginTop: "0.5rem" }}>
            {blReply}
          </div>
        )}
        {blNote && <p className="muted" style={{ marginTop: "0.35rem" }}>{blNote}</p>}
        {awaitingDfuSelect && !dfuOpened && (
          <div className="banner-warn" role="status" style={{ marginTop: "0.5rem" }}>
            <strong>{SELECT_STM32_BOOTLOADER_PROMPT}</strong>
            {" "}USB disconnect is not proof of DFU. DFU is ready only after 0483:DF11 is opened.
          </div>
        )}
      </section>

      {/* Stage 5 */}
      <section className="preflight" aria-label="Stage 5: Select DFU Device" style={{ marginTop: "0.75rem" }}>
        <h3>Stage 5: Select & Confirm DFU Device</h3>

        <div className="row" style={{ alignItems: "center" }}>
          <label htmlFor="use-mock-flash" style={{ display: "flex", gap: "0.5rem" }}>
            <input
              id="use-mock-flash"
              type="checkbox"
              checked={demoMode}
              disabled={flashing || buildBusy || pickerBusy || diagnosticConsoleActive}
              onChange={(e) => setUseMock(e.target.checked)}
            />
            Demo mode (mock DFU simulation: no USB write)
          </label>
        </div>

        {demoMode && (
          <div className="row" style={{ alignItems: "center", marginTop: "0.35rem" }}>
            <label
              htmlFor="mock-understood"
              style={{ display: "flex", gap: "0.5rem", color: "#fbbf24" }}
            >
              <input
                id="mock-understood"
                type="checkbox"
                checked={mockUnderstood}
                disabled={flashing || buildBusy || diagnosticConsoleActive}
                onChange={(e) => setMockUnderstood(e.target.checked)}
              />
              I understand this is demo / mock and will not write firmware to hardware: required for demo
            </label>
          </div>
        )}

        {isLive && (
          <div style={{ marginTop: "0.5rem" }}>
            <div className="row" style={{ alignItems: "center" }}>
              <button
                type="button"
                className="ghost"
                disabled={flashing || buildBusy || pickerBusy || diagnosticConsoleActive || cdcConnectedLive || !flasher?.requestDevice || !!liveDisabledReason}
                onClick={() => void onRequestDevice()}
              >
                {pickerBusy ? "Selecting device…" : "Select DFU device…"}
              </button>
              <span className="muted">
                {deviceLabel ??
                  (dfuOpened && stDfuClaimed
                    ? "ST DFU opened"
                    : awaitingDfuSelect
                      ? SELECT_STM32_BOOTLOADER_PROMPT
                      : "No DFU device opened (need ST 0483:DF11)")}
              </span>
            </div>

            <p className="muted" style={{ marginTop: "0.4rem", maxWidth: "42rem" }}>
              Note: <strong>0483:DF11</strong> is the generic ST ROM DFU USB bootloader ID shared by all STM32 microcontrollers. It does <em>not</em> identify your specific flight controller model or target board. After the device is opened, its reported flash size is checked against the selected MCU family.
            </p>
            {dfuOpened && (
              <p className="muted" id="dfu-ready" role="status">
                DFU ready: STM32 BOOTLOADER (0483:DF11) opened
                {dfuFlashBytes != null ? ` · ${dfuFlashBytes / 1024} KiB flash` : ""}.
              </p>
            )}
            {deviceMcuMismatch && (
              <div className="fail" role="alert">{deviceMcuMismatch}</div>
            )}

            <div className="row" style={{ marginTop: "0.5rem", alignItems: "center" }}>
              <label
                htmlFor="board-match-confirmed"
                style={{ display: "flex", gap: "0.5rem", color: "#fde68a" }}
              >
                <input
                  id="board-match-confirmed"
                  type="checkbox"
                  checked={boardMatchConfirmed}
                  disabled={flashing || buildBusy || diagnosticConsoleActive}
                  onChange={(e) => setBoardMatchConfirmed(e.target.checked)}
                />
                I confirm this HEX matches my exact board target (0483:DF11 is generic DFU, not board ID) and I have a recovery method: required for live
              </label>
            </div>
          </div>
        )}
      </section>

      {/* Stage 6 */}
      <section className="preflight" aria-label="Stage 6: Execute Flash" style={{ marginTop: "0.75rem" }}>
        <h3>Stage 6: Execute Flash</h3>

        <div className="row" style={{ marginTop: "0.5rem", alignItems: "center" }}>
          <button
            type="button"
            className="primary primary-lg"
            disabled={!canFlash}
            title={flashTitle}
            onClick={() => void onFlash()}
          >
            {flashing ? "Flashing…" : "Flash"}
          </button>
          {flashing && (
            <button type="button" className="danger" onClick={onCancel}>
              Cancel
            </button>
          )}
          {flashFailure && !flashing && (
            <button
              type="button"
              id="flash-again"
              className="primary"
              disabled={!parsed || !!parseError || !!validationError || (isLive && (!stDfuClaimed || !dfuOpened || !!deviceMcuMismatch || cdcConnectedLive || !boardMatchConfirmed || idGate.blocked))}
              onClick={() => void onFlash()}
            >
              Flash again
            </button>
          )}
        </div>

        <div className="flash-progress" aria-live="polite" style={{ marginTop: "0.75rem" }}>
          <div className="flash-progress-meta">
            <span className="flash-stage">Stage: {progress.phase}</span>
            <span className="muted">{pct}%</span>
          </div>
          <div
            className="flash-progress-bar"
            role="progressbar"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className={`flash-progress-fill phase-${progress.phase}${
                mockFlashComplete || (demoMode && progress.phase === "done")
                  ? " phase-mock-done"
                  : ""
              }`}
              style={{ width: `${pct}%` }}
            />
          </div>
          {progress.message && (
            <p className="muted" style={{ marginTop: "0.4rem" }}>
              {progress.message}
            </p>
          )}
        </div>

        {(mockFlashComplete || (demoMode && progress.phase === "done")) && (
          <div className="banner-warn" role="status" style={{ marginTop: "0.65rem" }}>
            <strong>{MOCK_ONLY_DONE}</strong>
            <br />
            Demo path succeeded in-process simulation only. Your flight controller was <em>not</em> reflashed. Do not treat this as a live hardware flash PASS.
          </div>
        )}

        {error && <div className="fail" style={{ marginTop: "0.65rem" }}>{error}</div>}
        {flashFailure && (
          <div className="banner-warn" id="flash-failure" role="alert" style={{ marginTop: "0.65rem" }}>
            <strong>{flashFailure.stage === "cancelled" ? "Flash cancelled." : `Flash failed at ${flashFailure.stage}.`}</strong> {flashFailure.message}
            <p style={{ marginTop: "0.4rem" }}>{FLASH_FAIL_RECOVERY}</p>
          </div>
        )}
      </section>

      {/* Stage 7 */}
      <section className="preflight" aria-label="Stage 7: Reconnect & Verify" style={{ marginTop: "0.75rem" }}>
        {diagnostic ? <>
          <h3>Stage 7: Cold restart &amp; read-only diagnostic check</h3>
          <p>After successful readback verification: unplug USB, remove the BOOT bridge, then reconnect USB. This image needs cold-reset state, not a direct ROM bootloader jump. Keep the board on USB power only.</p>
          <p>Expect the F405 diagnostic banner, then status should report stage=8, error=0 and increasing uptime. This identifies the reference firmware, not the physical board. Normal settings and arming controls remain locked. Use only the diagnostic console below, not normal Connect.</p>
          <DiagnosticConsole disabled={demoMode||flashing||buildBusy||pickerBusy||cdcConnectedLive||!diagnosticAssumptions||!!customProblem} onActiveChange={onDiagnosticActive}/>
        </> : <>
        <h3>Stage 7: Reconnect & Restore Configuration</h3>
        <p className="muted" style={{ marginTop: "0.25rem" }}>
          After readback verification, use Connect to select the real CDC port, not a mock port. Verify target/version, inspect settings, and restore only compatible settings from your <code>diff all</code> backup. Use <code>save</code> for deliberate persistent changes; no automatic restore or save is performed.
        </p>

        {showReconnectHint && progress.phase === "done" && isLive && (
          <div className="banner-info" role="status" style={{ marginTop: "0.5rem" }}>
            <strong>Firmware written and readback verified.</strong> Replug or connect over CDC (Connect tab), Connect reads version/status automatically and checks the expected board. CLI stays locked until live verification succeeds.
            <div className="row" style={{ marginTop: "0.65rem" }}>
              <button
                type="button"
                className="primary"
                disabled={verifyingReconnect || connectionStatus !== "connected" || !postFlashGate}
                onClick={() => void onConfirmReconnect()}
              >
                {!postFlashGate ? "Live reconnect verified" : verifyingReconnect ? "Checking live board…" : "Verify live reconnect"}
              </button>
            </div>
          </div>
        )}
        </>}
      </section>

      {pendingBl && (
        <ConfirmDialog
          open
          title={bootloaderConfirmTitle(pendingBl)}
          message={bootloaderConfirmMessage(pendingBl)}
          confirmLabel={bootloaderConfirmLabel(pendingBl)}
          danger
          onCancel={() => setPendingBl(null)}
          onConfirm={() => void onConfirmBootloader()}
        />
      )}
    </div>
  );
}
