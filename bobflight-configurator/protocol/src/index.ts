/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @bobflight/protocol — host↔FC USB CDC CLI transport (Path B: no MSP).
 */

export type {
  PortInfo,
  ConnectionStatus,
  CliCommand,
  MotorPulsePercent,
  ConnectOptions,
  SendCommandOptions,
  ParsedStatus,
  ReconnectOptions,
} from "./types";

export {
  BobFlightCliClient,
  enumeratePorts,
  isR0bDshotCliCommand,
} from "./client";

export { parseStatus, parseVersionLine } from "./parse-status";
export {
  ARM_REFUSED_PREFIX,
  ARM_LEGACY_REFUSED,
  ARM_REFUSAL_TOKENS,
  ARM_REFUSAL_TEXT,
  isArmRefusalToken,
  parseArmReply,
  mockArmRefusal,
  mockArmSwitchEdge,
  mockLegacyArm,
  ARM_CLI_STATUS_KEY,
  ARM_CLI_CHECK,
  ARM_CLI_OLDER_FIRMWARE_TEXT,
  ARM_CLI_MOCK_SCENARIOS,
  armCliIsCheckOnly,
} from "./arm-gate";
export type { ArmRefusalToken, ArmReply, ArmReplyKind, MockArmGateState, ArmCliMockScenario } from "./arm-gate";
export {
  LineBuffer,
  ResponseCollector,
  encodeCommand,
  DEFAULT_IDLE_MS,
  DEFAULT_TIMEOUT_MS,
} from "./cli-framing";
export type { SerialPortLike, TransportFactory } from "./transport";
export { DEFAULT_BAUD_RATE } from "./transport";
export {
  MockSerial,
  MOCK_PORT_PATH,
} from "./mock-serial";
export {
  MockOnboardBlackbox,
  MOCK_BLACKBOX_UNAVAILABLE,
  formatOnboardStatus,
  formatOnboardStatusV1,
  formatDropPct,
} from "./blackbox-mock";
export type { MockBlackboxCard, OnboardStatusFields } from "./blackbox-mock";
export type { MockSerialOptions, DshotTelemStatus } from "./mock-serial";
export { DSHOT_TELEM_STATUSES } from "./mock-serial";
export {
  AutoTransportFactory,
  MockTransportFactory,
  SerialportTransportFactory,
  isSerialportAvailable,
  serialportUnavailableReason,
} from "./serial-backend";

export {
  SETTINGS_KEYS,
  SCHEMA5_FLOAT_KEYS,
  SCHEMA6_FLOAT_KEYS,
  SCHEMA8_FLOAT_KEYS,
  SCHEMA9_INT_KEYS,
  ACTUAL_RATE_KEYS,
  isOptionalSettingsKey,
  DEFAULT_SETTINGS,
  DEFAULT_SETTING_VALUES,
  cloneDefaultSettings,
  cloneDefaultSettingValues,
  formatFwFloat,
  validateSettingValue,
  parseCliFloat,
  isSettingsKey,
  parseGetReply,
  parseSetReply,
  parseSaveReply,
  parseDefaultsReply,
} from "./settings";
export type {
  SettingsKey,
  Schema5FloatKey,
  Schema6FloatKey,
  Schema8FloatKey,
  Schema9IntKey,
  ParsedGetReply,
  ParsedSetReply,
} from "./settings";

export {
  WebSerialTransportFactory,
  WebSerialPort,
  isWebSerialAvailable,
  webSerialUnavailableReason,
  pathForWebSerialPort,
} from "./web-serial";
export type {
  WebSerialPortNative,
  WebSerialRequestPortOptions,
} from "./web-serial";

// --- Firmware flasher (ST ROM USB DFU / WebUSB; separate from CDC CLI) ---
export type {
  FlashPhase,
  FlashProgress,
  FlashOptions,
  Flasher,
  FlashDeviceInfo,
  DfuInspectResult,
  DfuInspectOptions,
  BobFlightMcu,
} from "./flasher/types";
export {
  FLASH_CAPABILITIES,
  BOARD_MCU,
  MCU_FLASH_SIZE,
  DEFAULT_FLASH_BASE,
} from "./flasher/types";
export type { ParsedHex, HexRegion } from "./flasher/intel-hex";
export {
  parseIntelHex,
  loadHexFromUint8Array,
} from "./flasher/intel-hex";
export { MockFlasher } from "./flasher/mock-flasher";
export {
  WebUsbDfuFlasher,
  isWebUsbAvailable,
  webUsbUnavailableReason,
  ST_DFU_VID,
  ST_DFU_PID,
  DEFAULT_ALT,
} from "./flasher/webusb-dfu";
export type { FlasherBackend, FirmwareFileLike, ParseFirmwareOptions } from "./flasher/session";
export {
  createFlasher,
  parseFirmware,
  BobFlightFlasher,
} from "./flasher/session";
export { assertMcuGate, normalizeFirmware } from "./flasher/mcu-gate";
export { parseDfuFlashLayout, assertMainFlashLayout, planSectorErases } from "./flasher/flash-sectors";

/** Offline motor command simulator; not a hardware controller. */
export { MockMotorBench } from "./bench-mock";

export { mockSensorReply } from "./sensor-mock";
export { MockReceiver, RECEIVER_LINK_SCENARIOS, type ReceiverLinkMockScenario } from "./receiver-mock";

export * from "./parse-ports";
export * from "./parse-modes";
export { MockPortsModes } from "./ports-modes-mock";

export * from "./storage";
export * from "./backup-restore";
export * from "./presets";
export * from "./settings-diff";
export * from "./older-firmware";

export * from "./loop-rate";
export * from "./loop-rate-mock";
export * from "./loop-rate-setting";

export {
  GYRO_NOTCH_KEYS, GYRO_NOTCH_INDEXES, GYRO_NOTCH_UNKNOWN, GYRO_NOTCH_REASONS,
  notchCenterKey, notchCutoffKey, isGyroNotchKey, isGyroNotchCliCommand,
  validateNotchCenter, validateNotchCutoffAlone, notchPairProblem, notchWritePlan,
  parseNotchGetReply, parseNotchSetReply, parseFiltersReport, notchRowView,
} from "./gyro-notch";
export type { GyroNotchKey, GyroNotchIndex, NotchPair, NotchGetResult, NotchSetResult, NotchReport, FiltersReport, FiltersReportResult, NotchRowView } from "./gyro-notch";
export { MockGyroNotch, GYRO_NOTCH_MOCK_SCENARIOS } from "./gyro-notch-mock";
export type { GyroNotchMockScenario } from "./gyro-notch-mock";

export * from "./gyro-health";
// Onboard SD download: `sd read` sector helper (holds the UI CommandGate) and FAT32 root reader.
export {
  SD_SECTOR_BYTES, SD_READ_TIMEOUT_MS, SD_READ_REPLY_CAP, SD_PROBE_TIMEOUT_MS, SD_MAX_SECTOR,
  SD_DATA_ERROR_TEXTS, SD_PROBE_REFUSALS, SD_PROBE_ACTIVE_STATES,
  crc32Ieee, formatCrc32, formatSdReadCommand, parseSdReadReply, parseSdStatusReply, sdReadyCapacity,
  SdSectorReader, SdGateBusyError,
} from "./sd-read";
export type { SdReadResult, SdStatusResult, SdCommandGate, SdReadSend } from "./sd-read";
export { Fat32RootReader, Fat32Error, FAT32_MAX_FILE_BYTES, FAT32_ROOT_SCAN_SECTORS } from "./fat32-root";
export type { Fat32BblEntry } from "./fat32-root";
export {
  RPM_FILTER_KEYS, RPM_FILTER_MOTORS, RPM_FILTER_UNKNOWN, RPM_FILTER_REASONS,
  isRpmFilterKey, isRpmFilterCliCommand, rpmValueProblem, qFromX100, qToX100,
  parseRpmGetReply, parseRpmSetReply, parseRpmFilterReport, rpmFilterView, RPM_FILTER_REPORT_FIELDS, rpmFilterReportIsExact,
} from "./rpm-filter";
export type { RpmFilterKey, RpmFilterMotor, RpmGetResult, RpmSetResult, RpmFilterReport, RpmFilterReportResult, RpmFilterView } from "./rpm-filter";
export { MockRpmFilter, RPM_FILTER_MOCK_SCENARIOS } from "./rpm-filter-mock";
export type { RpmFilterMockScenario } from "./rpm-filter-mock";

export {
  MOTOR_DIRECTION_KEY, MOTOR_DIRECTION_OPTIONS, MOTOR_DIRECTION_ARMED_LINE, MOTOR_DIRECTION_MOTOR_TEST_LINE, MOTOR_DIRECTION_INVALID_LINE,
  MOTOR_DIRECTION_UNKNOWN, MOTOR_DIRECTION_COPY, MOTOR_DIRECTION_BENCH_TEST, MOTOR_DIRECTION_CLI_COMMANDS,
  isMotorDirectionOption, isMotorDirectionCliCommand, motorDirectionSetCommand,
  parseMotorDirectionGetReply, parseMotorDirectionSetReply, parseMixerReport, motorDirectionView,
} from "./motor-direction";
export type { MotorDirectionOption, MotorDirectionCliCommand, MotorDirectionGetResult, MotorDirectionSetResult, MixerReport, MotorDirectionView } from "./motor-direction";
export { MockMotorDirection, MOTOR_DIRECTION_MOCK_SCENARIOS, MOTOR_DIRECTION_MOCK_FUTURE_TOKEN } from "./motor-direction-mock";
export type { MotorDirectionMockScenario } from "./motor-direction-mock";

export { F405_MAIN_IMAGE, hasF405MainStamp, validateF405MainImage } from "./flasher/f405-main";
export { F405_USB_DIAGNOSTIC_PROFILE, F405_DIAGNOSTIC_MARKERS, hasF405DiagnosticMarkers, validateF405DiagnosticImage, assertF405DfuLayout } from "./flasher/f405-diagnostic";

export {isBoardAlignmentCommand,STORAGE_SCOPE_V13,STORAGE_PAYLOAD_BYTES_V13} from "./storage";
export {STORAGE_SCOPE_V14,STORAGE_SCOPE_V14_PRE_N4,STORAGE_SCOPE_V14_N4,FAILSAFE_SETTING_KEYS,FAILSAFE_DEFAULTS,scopeHasFailsafe,failsafeExportValueValid,isFailsafeCliCommand} from "./storage";
export type {FailsafeSettingKey} from "./storage";
export {MockFailsafeSettings} from "./failsafe-mock";
export {STORAGE_SCOPE_V14_N8,STORAGE_SCOPE_V14_ACCEPTED,isAcceptedV14Scope,BEACON_SETTING_KEYS,BEACON_DEFAULTS,scopeHasBeacon,beaconExportValueValid,isBeaconCliCommand} from "./storage";
export {STORAGE_SCOPE_V14_N6,scopeHasModesAux,AUX_MODE_RANGE_NAMES} from "./storage";
export {STORAGE_SCOPE_V14_N7,scopeHasLevelTuning,LEVEL_TUNING_KEYS,LEVEL_TUNING_DEFAULTS,LEVEL_TUNING_BOUNDS,isLevelTuningKey,validateLevelTuningValue,levelTuningExportValueValid,isLevelTuningCliCommand} from "./storage";
export {STORAGE_SCOPE_V14_N9,scopeHasCrsfTelemetry,crsfTelemetryExportValueValid,isCrsfTelemetryCliCommand} from "./storage";
export type {BeaconSettingKey} from "./storage";
export {MockBeaconSettings} from "./beacon-mock";
export {MockLevelTuning,formatFw9g} from "./level-tuning-mock";
export {MockCrsfTelemetry} from "./crsf-telemetry-mock";
export {MockPidExtras} from "./pid-extras-mock";
export {MockProfiles,type MockProfileValues} from "./profiles-mock";
export {MockAntigravityDmin} from "./antigravity-dmin-mock";

export { BOARD_ID_KEYS, BOARD_ID_TOKEN, BOARD_ID_MOCK_SCENARIOS, parseBoardIdentity, boardIdentityComplete, BOARD_ID_MAX, boardIdFieldText, boardIdMockVersion } from "./board-id";
export type { BoardIdKey, BoardIdField, BoardIdentity, BoardIdMockScenario } from "./board-id";

export {
  DEFAULTS_GROUPS,
  DEFAULTS_GROUP_KEYS,
  DEFAULTS_CLI_COMMANDS,
  DEFAULTS_ERROR_CODES,
  DEFAULTS_ERROR_PREFIX,
  FC_COMMAND_REFUSED_PREFIX,
  DEFAULTS_RESULT_UNKNOWN,
  DEFAULTS_NOT_TOUCHED,
  isDefaultsGroup,
  isDefaultsCliCommand,
  isDefaultsReplyEnd,
  parseDefaultsGroupReply,
} from "./defaults-scoped";
export type { DefaultsGroup, DefaultsCliCommand, DefaultsErrorCode, DefaultsKeyLine, DefaultsGroupResult } from "./defaults-scoped";
export { DEFAULTS_MOCK_SCENARIOS, DEFAULTS_MOCK_ERROR_LINES, MOCK_BARE_DEFAULTS_REPLY, defaultsKeyLines, mockDefaultsReply } from "./defaults-scoped-mock";
export type { DefaultsMockScenario } from "./defaults-scoped-mock";
export { DEFAULTS_REPLY_IDLE_MS } from "./client";
export { ACCEL_CAL_SAVED_PREFIX, ACCEL_CAL_SAVED_UNKNOWN, readAccelCalSaved, type AccelCalSaved } from "./accel-cal-saved";
export * from "./throttle-shaping";
export { MockThrottleShaping } from "./throttle-shaping-mock";
export * from "./motor-output-limit";
export { MockMotorOutputLimit } from "./motor-output-limit-mock";
export { STORAGE_SCOPE_V14_P5 } from "./storage";
export {
  BLACKBOX_TRACE_MAX_BYTES, BLACKBOX_DSHOT_MIN_ACTIVE, BLACKBOX_DSHOT_MAX,
  BF_EVENT_ARM, BF_EVENT_DISARM, BF_EVENT_FAILSAFE, BF_EVENT_RX_LOST, BF_EVENT_MODE, BF_EVENT_LOOP_RATE, BF_EVENT_TELEM_FAIL, BF_EVENT_LABELS,
  BlackboxTraceError, parseBlackboxTrace, summarizeBlackboxTrace, downsampleMinMax, nearestSampleIndex,
  motorDshotToPercent, decodeBfEvents, blackboxTraceEvents,
} from "./blackbox-trace";
export type {
  BlackboxTraceErrorCode, BlackboxFieldDef, BlackboxHeader, BlackboxSample, BlackboxTrace, BlackboxTraceSummary,
  MinMaxBucket, DownsampleResult, TraceEventMarker,
} from "./blackbox-trace";
export {
  evaluatePreflightReadiness, summarizePreflightChecks,
  PREFLIGHT_UNKNOWN_TEXT, PREFLIGHT_BENCH_ARM_NOTE, PREFLIGHT_RX_BENCH_NOTE, PREFLIGHT_LIMIT_IDLE_NOTE, PREFLIGHT_READ_COMMANDS,
} from "./preflight-readiness";
export type {
  PreflightStatus, PreflightCheckId, PreflightCheckRow, PreflightReadinessSummary, PreflightReadinessReport, PreflightReadinessInput,
} from "./preflight-readiness";
