export type {
  BobFlightHost,
  CliCommand,
  ConnectOptions,
  ConnectionStatus,
  ParsedStatus,
  PortInfo,
  SettingsKey,
  WebSerialRequestPortOptions,
} from "./types";
export { ALLOWED_CLI_COMMANDS, SETTINGS_KEYS, parseCliInput, isBootloaderCommand } from "./types";
export { parseStatus, parseVersionLine, shouldDisableArm, statusArmRefusal } from "./parseStatus";
export { MockBobFlightHost } from "./mockHost";
export {
  createHost,
  getDefaultBaudRates,
  MOCK_PORT_PATH,
  resolveConnectOptions,
  isWebSerialAvailable,
  webSerialUnavailableReason,
} from "./createHost";
export type { ProtocolMode } from "./createHost";
export {
  parseGetReply,
  parseSetReply,
  parseSaveReply,
  parseDefaultsReply,
  isSettingsKey,
  DEFAULT_SETTINGS,
  validateSettingValue,ACTUAL_RATE_KEYS,
  SCHEMA5_FLOAT_KEYS,
  isR0bDshotCliCommand,
} from "@bobflight/protocol";
export type { ParsedGetReply, ParsedSetReply, Schema5FloatKey } from "@bobflight/protocol";

export { parsePorts, parseModes, modeRangeCommand, isModeRangeCommand, controlSourceCommand, isControlSourceCommand, controlModeCommand, isControlModeCommand, canEditModeRanges, canSelectControlSource, canSelectControlMode } from "@bobflight/protocol";
export type { ParsedPorts, ParsedModes, ModeRow, LevelFallbackStatus, LevelFallbackReason, AttitudeState } from "@bobflight/protocol";

export {scopeHasFailsafe,failsafeExportValueValid,FAILSAFE_SETTING_KEYS} from "@bobflight/protocol";
export {scopeHasBeacon,beaconExportValueValid,BEACON_SETTING_KEYS,BEACON_DEFAULTS} from "@bobflight/protocol";
export {scopeHasModesAux,STORAGE_SCOPE_V14_N6,AUX_MODE_NAMES,BASE_MODE_NAMES,N6_MODE_NAMES} from "@bobflight/protocol";
export {scopeHasLevelTuning,STORAGE_SCOPE_V14_N7,LEVEL_TUNING_KEYS,LEVEL_TUNING_DEFAULTS,LEVEL_TUNING_BOUNDS,isLevelTuningKey,validateLevelTuningValue,levelTuningExportValueValid} from "@bobflight/protocol";
export type {LevelTuningKey} from "@bobflight/protocol";
export {scopeHasCrsfTelemetry,STORAGE_SCOPE_V14_N9,crsfTelemetryExportValueValid,isCrsfTelemetryCliCommand} from "@bobflight/protocol";
export {scopeHasPidExtras,STORAGE_SCOPE_V14_N12,PID_EXTRAS_KEYS,PID_EXTRAS_DEFAULTS,PID_EXTRAS_BOUNDS,isPidExtrasKey,pidExtrasKeyIsFloat,validatePidExtrasValue,pidExtrasExportValueValid,isPidExtrasCliCommand} from "@bobflight/protocol";
export type {PidExtrasKey} from "@bobflight/protocol";
export type {ModeName} from "@bobflight/protocol";
export {parseStorage,parseConfigurationExport,canSaveStorage,isVerifiedFlashSave,StorageReplyError,StorageFreshInstallError,StorageFirmwareUpdateError,STORAGE_SCHEMA,STORAGE_CARRY_OVER_TEXT,STORAGE_FIRMWARE_UPDATE_TEXT,STORAGE_DOWNGRADE_NOTE,STORAGE_NEWER_SETTINGS_TEXT} from "@bobflight/protocol";
export {scopeHasProfiles,STORAGE_SCOPE_V14_P2,PROFILE_SELECTORS,PROFILE_NUMBERS,PID_PROFILE_KEYS,RATE_PROFILE_KEYS,isProfileCliCommand,parseProfileReply,profileSelectorFor,type ProfileSelector,type ProfileNumber} from "@bobflight/protocol";
export {planRestoreCommands,RESTORE_NEEDS_PROFILES_TEXT} from "@bobflight/protocol";
export {parseBackupFile,matchBackupBoard,restoreRefusalReason,restoreReplyFailed,runRestoreSequence,assertSafeBackupCommand,isUnsafeBackupCommand,BackupFileError,BACKUP_BLOCKED_LAST_ERRORS} from "@bobflight/protocol";
export type {ParsedBackupFile,BoardMatchResult,RestoreGuardState,RestoreProgress,RestoreSequenceOptions,RestoreSequenceResult} from "@bobflight/protocol";
export {BOBFLIGHT_PRESETS,PRESET_CATEGORIES,PRESET_FORBIDDEN_COMMANDS,presetById,filterBobFlightPresets,checkPresetCompatibility,buildPresetPreview,applyPresetSequence,applyPresetRefusalReason,assertSafePresetCommand,isUnsafePresetCommand,presetDumpExport} from "@bobflight/protocol";
export type {BobFlightPreset,PresetCategory,PresetCompatibility,PresetPreview,PresetPreviewRow,ApplyPresetGuardState,ApplyPresetProgress,ApplyPresetSequenceOptions,ApplyPresetSequenceResult} from "@bobflight/protocol";
export {parseChangedSettings,diffConfigurationExports,formatSettingsDiffReport,normalizeExportEntry,exportCommandLines,settingsDiffGroup,SETTINGS_DIFF_GROUPS,SETTINGS_DIFF_READ_ONLY_NOTICE,SETTINGS_DIFF_CALIBRATION_NOTE,SETTINGS_DIFF_BACKUP_NOTE,SETTINGS_DIFF_EMPTY_TEXT} from "@bobflight/protocol";
export type {SettingsDiffGroup,SettingsDiffRow,ChangedSettingsResult,SettingsDiffIdentity,SettingsDiffChangedEntry,SettingsDiffSideEntry,ConfigurationExportDiff,SettingsDiffReportInput} from "@bobflight/protocol";
export {detectOlderFirmware,readVerifiedLiveStorage} from "@bobflight/protocol";
export type {OlderFirmwareNotice,OlderFirmwareStorageInput,VerifiedLiveStorageSnapshot} from "@bobflight/protocol";
export {readAccelCalSaved,ACCEL_CAL_SAVED_UNKNOWN,type AccelCalSaved} from "@bobflight/protocol";
export type {StorageSnapshot} from "@bobflight/protocol";

export { parseLoopStatus, loopRateView, LOOP_LABELS, LOOP_STATUS_KEYS, LOOP_UNKNOWN, mockLoopStatusLines, LOOP_RATE_MOCK_SCENARIOS } from "@bobflight/protocol";
export type { LoopStatus, LoopRateView, LoopRateItem, LoopRateMockScenario } from "@bobflight/protocol";
export { LOOP_RATE_SETTING_KEY, LOOP_RATE_OPTIONS, LOOP_RATE_OPTION_LABELS, LOOP_RATE_SETTING_UNKNOWN, isLoopRateOption, loopRateSetCommand, parseLoopRateGetReply, parseLoopRateSetReply, parseLoopRateReport, loopRateSettingView, LOOP_RATE_REASON_UNKNOWN, LOOP_RATE_REASON_TEXT, loopRateReasonView } from "@bobflight/protocol";
export type { LoopRateOption, LoopRateGetResult, LoopRateSetResult, LoopRateReport, LoopRateSettingView, LoopRateReasonView } from "@bobflight/protocol";
export { GYRO_NOTCH_KEYS, GYRO_NOTCH_INDEXES, GYRO_NOTCH_UNKNOWN, notchCenterKey, notchCutoffKey, isGyroNotchKey, notchPairProblem, notchWritePlan, parseNotchGetReply, parseFiltersReport, notchRowView, GYRO_NOTCH_MOCK_SCENARIOS } from "@bobflight/protocol";
export type { GyroNotchKey, GyroNotchIndex, NotchPair, NotchGetResult, FiltersReportResult, NotchRowView, GyroNotchMockScenario } from "@bobflight/protocol";
export { gyroHealthView, GYRO_HEALTH_KEYS, GYRO_HEALTH_UNKNOWN, GYRO_HEALTH_TOKENS, GYRO_HEALTH_MOCK_SCENARIOS, GYRO_HEALTH_MOCK_BIG_SAT, GYRO_HEALTH_MOCK_FUTURE_TOKEN, mockGyroHealthLines, mockGyroHealthForcesUnhealthy } from "@bobflight/protocol";
export type { GyroHealthKey, GyroHealthView, GyroHealthMockScenario } from "@bobflight/protocol";
export { RPM_FILTER_KEYS, RPM_FILTER_MOTORS, RPM_FILTER_UNKNOWN, isRpmFilterKey, rpmValueProblem, qFromX100, qToX100, parseRpmFilterReport, rpmFilterView, RPM_FILTER_MOCK_SCENARIOS } from "@bobflight/protocol";
export type { RpmFilterKey, RpmFilterMotor, RpmGetResult, RpmFilterReportResult, RpmFilterView, RpmFilterMockScenario } from "@bobflight/protocol";
export {
  MOTOR_DIRECTION_OPTIONS, MOTOR_DIRECTION_UNKNOWN, MOTOR_DIRECTION_COPY, MOTOR_DIRECTION_BENCH_TEST, MOTOR_DIRECTION_MOCK_SCENARIOS,
  isMotorDirectionOption, motorDirectionSetCommand, parseMotorDirectionGetReply, parseMotorDirectionSetReply, parseMixerReport, motorDirectionView,
} from "@bobflight/protocol";
export type { MotorDirectionOption, MotorDirectionGetResult, MixerReport, MotorDirectionView, MotorDirectionMockScenario } from "@bobflight/protocol";
export { DEFAULTS_GROUPS, DEFAULTS_GROUP_KEYS, DEFAULTS_ERROR_CODES, DEFAULTS_ERROR_PREFIX, DEFAULTS_RESULT_UNKNOWN, DEFAULTS_NOT_TOUCHED, isDefaultsGroup, parseDefaultsGroupReply } from "@bobflight/protocol";
export type { DefaultsGroup, DefaultsGroupResult, DefaultsKeyLine } from "@bobflight/protocol";

// CommandGate (P1): stable error types, codes and predicates. Match on these, never on message text.
export {
  CommandGate, commandGateOptions, isReadOnlyCliCommand, isMotorStartCommand,
  GateError, GateBusyError, GateQueueTimeoutError, GateCancelledError, GateDisconnectedError, GateSessionChangedError,
  gateErrorCode, isGateBusy, isGateNotSent, GATE_ERROR_CODES,
  GATE_BUSY_MESSAGE, GATE_START_BUSY_MESSAGE, GATE_DISCONNECTED_MESSAGE, GATE_CANCELLED_MESSAGE, GATE_SESSION_CHANGED_MESSAGE,
  GATE_QUEUE_LIMIT, GATE_QUEUE_TIMEOUT_MS,
} from "./commandGate";
export type { GateErrorCode, GatePriority, GateRunOptions, YieldToUrgent } from "./commandGate";
export {scopeHasAntigravityDmin,STORAGE_SCOPE_V14_P3,ANTIGRAVITY_DMIN_KEYS,ANTIGRAVITY_DMIN_DEFAULTS,ANTIGRAVITY_DMIN_BOUNDS,isAntigravityDminKey,antigravityDminKeyIsFloat,validateAntigravityDminValue,antigravityDminExportValueValid,isAntigravityDminCliCommand,type AntigravityDminKey} from "@bobflight/protocol";
export {scopeHasThrottleShaping,STORAGE_SCOPE_V14_P4,THROTTLE_SHAPING_KEYS,THROTTLE_SHAPING_DEFAULTS,THROTTLE_SHAPING_BOUNDS,THROTTLE_LIMIT_TYPES,isThrottleShapingKey,isThrottleLimitType,throttleShapingExportValueValid,isThrottleShapingCliCommand,shapeThrottle,throttleActiveCeiling,evaluateThrottleCurve,type ThrottleShapingKey,type ThrottleLimitType,type ThrottleCurveSettings} from "@bobflight/protocol";
export {scopeHasMotorOutputLimit,STORAGE_SCOPE_V14_P5,MOTOR_OUTPUT_LIMIT_KEY,MOTOR_OUTPUT_LIMIT_DEFAULT,MOTOR_OUTPUT_LIMIT_BOUNDS,motorOutputLimitExportValueValid,validateMotorOutputLimitValue,isMotorOutputLimitCliCommand} from "@bobflight/protocol";
export {parseBlackboxTrace,summarizeBlackboxTrace,downsampleMinMax,nearestSampleIndex,motorDshotToPercent,decodeBfEvents,blackboxTraceEvents,BlackboxTraceError,BLACKBOX_TRACE_MAX_BYTES,BF_EVENT_LABELS} from "@bobflight/protocol";
export type {BlackboxTrace,BlackboxSample,BlackboxTraceSummary,BlackboxHeader,MinMaxBucket,DownsampleResult,TraceEventMarker,BlackboxTraceErrorCode} from "@bobflight/protocol";
export {evaluatePreflightReadiness,summarizePreflightChecks,PREFLIGHT_UNKNOWN_TEXT,PREFLIGHT_BENCH_ARM_NOTE,PREFLIGHT_RX_BENCH_NOTE,PREFLIGHT_LIMIT_IDLE_NOTE,PREFLIGHT_READ_COMMANDS} from "@bobflight/protocol";
export type {PreflightStatus,PreflightCheckId,PreflightCheckRow,PreflightReadinessSummary,PreflightReadinessReport,PreflightReadinessInput} from "@bobflight/protocol";
