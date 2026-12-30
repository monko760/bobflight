/* Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0 */
/**
 * Clean-room BobFlight schema-4 Blackbox trace parser and helpers.
 * Written from BobFlight's own encoder (blackbox_encode.c), field docs
 * (BLACKBOX-FIELDS.md) and the in-repo host decoder test. No third-party
 * Blackbox Explorer code.
 *
 * Physical units follow BLACKBOX-FIELDS.md:
 *   time µs; gyroADC/gyroUnfilt × 0.1 deg/s; setpoint[0..2] deg/s;
 *   setpoint[3] × 0.1 % throttle; axisP/I/D and bfOutput ÷ 1000;
 *   motor DShot 0 stop, 48..2047 active → 0..100 %.
 */

export const BLACKBOX_TRACE_MAX_BYTES = 64 * 1024 * 1024;
export const BLACKBOX_DSHOT_MIN_ACTIVE = 48;
export const BLACKBOX_DSHOT_MAX = 2047;

export const BF_EVENT_ARM = 1 << 0;
export const BF_EVENT_DISARM = 1 << 1;
export const BF_EVENT_FAILSAFE = 1 << 2;
export const BF_EVENT_RX_LOST = 1 << 3;
export const BF_EVENT_MODE = 1 << 4;
export const BF_EVENT_LOOP_RATE = 1 << 5;
export const BF_EVENT_TELEM_FAIL = 1 << 6;

export const BF_EVENT_LABELS: ReadonlyArray<{ bit: number; name: string }> = [
  { bit: BF_EVENT_ARM, name: "arm" },
  { bit: BF_EVENT_DISARM, name: "disarm" },
  { bit: BF_EVENT_FAILSAFE, name: "failsafe" },
  { bit: BF_EVENT_RX_LOST, name: "rx-lost" },
  { bit: BF_EVENT_MODE, name: "mode" },
  { bit: BF_EVENT_LOOP_RATE, name: "loop-rate" },
  { bit: BF_EVENT_TELEM_FAIL, name: "telem-fail" },
];

export type BlackboxTraceErrorCode =
  | "empty"
  | "oversized"
  | "no-samples"
  | "malformed"
  | "usb-bench-snapshot"
  | "not-trace"
  | "unsupported";

export class BlackboxTraceError extends Error {
  readonly code: BlackboxTraceErrorCode;
  constructor(code: BlackboxTraceErrorCode, message: string) {
    super(message);
    this.name = "BlackboxTraceError";
    this.code = code;
  }
}

export interface BlackboxFieldDef {
  name: string;
  signed: boolean;
  iPredictor: number;
  iEncoding: number;
  pPredictor: number;
  pEncoding: number;
}

export interface BlackboxHeader {
  raw: Record<string, string>;
  fields: BlackboxFieldDef[];
  fieldCount: number;
  motorPoles: number | null;
  logSchema: number | null;
  firmware: string | null;
  board: string | null;
}

export interface BlackboxSample {
  index: number;
  kind: "I" | "P" | "csv";
  timeUs: number;
  timeMs: number;
  timeS: number;
  gyroAdc: [number, number, number];
  gyroUnfilt: [number, number, number];
  setpoint: [number, number, number];
  throttlePct: number;
  axisP: [number, number, number];
  axisI: [number, number, number];
  axisD: [number, number, number];
  bfOutput: [number, number, number];
  motorDshot: [number, number, number, number];
  motorPct: [number, number, number, number];
  bfArmed: number;
  bfMode: number;
  bfFailsafe: number;
  bfDropped: number;
  bfEvents: number;
  raw: Record<string, number>;
}

export interface BlackboxTrace {
  source: "bbl" | "csv";
  fileName: string | null;
  header: BlackboxHeader | null;
  samples: BlackboxSample[];
  iFrames: number;
  pFrames: number;
  truncatedTrailingBytes: number;
  warning: string | null;
  schemaWarning?: string;
}

export interface BlackboxTraceSummary {
  durationS: number;
  durationMs: number;
  sampleRateHz: number;
  frameCount: number;
  iFrames: number;
  pFrames: number;
  peakGyroDegS: number;
  motorMinPct: number;
  motorMaxPct: number;
  droppedFrames: number;
  armedTimeS: number;
  eventCount: number;
  truncatedTrailingBytes: number;
  warning: string | null;
}

export interface MinMaxBucket {
  tStart: number;
  tEnd: number;
  min: number;
  max: number;
  minT: number;
  maxT: number;
  count: number;
}

export interface DownsampleResult {
  mode: "samples" | "envelope";
  buckets: MinMaxBucket[];
}

export interface TraceEventMarker {
  timeS: number;
  timeMs: number;
  bits: number;
  labels: string[];
}

const USB_BENCH_MESSAGE =
  "This file is a BobFlight USB-bench snapshot CSV (low-rate sensor/status replies), not a flight-rate blackbox log. Open an onboard .BBL log or a flight-trace CSV with time, gyro and motor columns.";

const END_MARKER = [0xff, 0x45, 0x6e, 0x64, 0x20, 0x6f, 0x66, 0x20, 0x6c, 0x6f, 0x67, 0x00];

export function motorDshotToPercent(dshot: number): number {
  if (!Number.isFinite(dshot) || dshot <= 0) return 0;
  const clamped = Math.min(BLACKBOX_DSHOT_MAX, Math.max(BLACKBOX_DSHOT_MIN_ACTIVE, dshot));
  return ((clamped - BLACKBOX_DSHOT_MIN_ACTIVE) / (BLACKBOX_DSHOT_MAX - BLACKBOX_DSHOT_MIN_ACTIVE)) * 100;
}

export function decodeBfEvents(bits: number): string[] {
  const labels: string[] = [];
  for (const e of BF_EVENT_LABELS) if (bits & e.bit) labels.push(e.name);
  return labels;
}

function fail(code: BlackboxTraceErrorCode, message: string): never {
  throw new BlackboxTraceError(code, message);
}

function asBytes(data: Uint8Array | ArrayBuffer | string): Uint8Array {
  if (typeof data === "string") return new TextEncoder().encode(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return data;
}

function looksLikeBbl(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x48 && bytes[1] === 0x20;
}

function decodeText(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes).replace(/^\uFEFF/, "");
}

function isUsbBenchText(text: string, fileName: string | null): boolean {
  const head = text.slice(0, 4000).toLowerCase();
  if (fileName && /^bobflight-bench-/i.test(fileName)) return true;
  if (head.includes("bobflight-usb-bench")) return true;
  const first = text.split(/\r?\n/, 1)[0]?.replace(/"/g, "").toLowerCase() ?? "";
  return first.includes("command") && first.includes("requested_ms") && first.includes("received_ms") && first.includes("field") && first.includes("value");
}

function readVarint(buf: Uint8Array, pos: number): { value: number; pos: number } | null {
  let value = 0;
  let shift = 0;
  while (pos < buf.length) {
    const b = buf[pos++];
    value |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return { value: value >>> 0, pos };
    shift += 7;
    if (shift > 28) fail("malformed", "This .BBL log has a variable-length integer longer than 5 bytes.");
  }
  return null;
}

function unzigzag(raw: number): number {
  return (raw >>> 1) ^ -(raw & 1);
}

function decodeEncoded(encoding: number, raw: number): number {
  if (encoding === 1) return raw >>> 0;
  if (encoding === 0) return unzigzag(raw);
  fail("unsupported", `This .BBL log uses encoding ${encoding}, which BobFlight schema-4 logs do not use.`);
}

function applyPredictor(predictor: number, decoded: number, previous: number | null): number {
  if (predictor === 0) return decoded;
  if (predictor === 1) {
    if (previous === null) fail("malformed", "This .BBL log has a P-frame predictor before any absolute I-frame.");
    return previous + decoded;
  }
  fail("unsupported", `This .BBL log uses predictor ${predictor}, which BobFlight schema-4 logs do not use.`);
}

function parseIntList(value: string, what: string, n: number): number[] {
  const parts = value.split(",");
  if (parts.length !== n) fail("malformed", `This .BBL header ${what} list has ${parts.length} values; expected ${n}.`);
  return parts.map((p, i) => {
    const v = Number(p);
    if (!Number.isInteger(v)) fail("malformed", `This .BBL header ${what} value ${i} is not an integer.`);
    return v;
  });
}

function parseHeader(bytes: Uint8Array): { header: BlackboxHeader; pos: number; schemaCount: number } {
  let schemaCount = 0;
  let pos = 0;
  const raw: Record<string, string> = {};
  while (pos < bytes.length) {
    if (bytes[pos] !== 0x48 || bytes[pos + 1] !== 0x20) break;
    let end = pos + 2;
    while (end < bytes.length && bytes[end] !== 0x0a) end++;
    if (end >= bytes.length) fail("malformed", "This .BBL log header is truncated before the field definitions finished.");
    const line = decodeText(bytes.subarray(pos + 2, end)).replace(/\r$/, "");
    if (line.length > 1023) fail("malformed", "This .BBL log has a header line longer than 1023 characters.");
    const colon = line.indexOf(":");
    if (colon <= 0) fail("malformed", "This .BBL log has a header line without a key.");
    const key = line.slice(0, colon);
    if (key === "BobFlight log_schema") schemaCount++;
    raw[key] = line.slice(colon + 1);
    pos = end + 1;
  }
  const names = (raw["Field I name"] ?? "").split(",").filter((s) => s.length > 0);
  if (!names.length) fail("malformed", "This .BBL log is missing the Field I name header.");
  const n = names.length;
  if (n !== 71 && n !== 79) {
    fail("malformed", `This .BBL log has ${n} fields; BobFlight schema-4 logs have 71 fields, or 79 when the barometer is present.`);
  }
  const signed = parseIntList(raw["Field I signed"] ?? "", "Field I signed", n);
  const iPred = parseIntList(raw["Field I predictor"] ?? "", "Field I predictor", n);
  const iEnc = parseIntList(raw["Field I encoding"] ?? "", "Field I encoding", n);
  const pPred = parseIntList(raw["Field P predictor"] ?? "", "Field P predictor", n);
  const pEnc = parseIntList(raw["Field P encoding"] ?? "", "Field P encoding", n);
  const fields: BlackboxFieldDef[] = names.map((name, i) => ({
    name,
    signed: signed[i] === 1,
    iPredictor: iPred[i],
    iEncoding: iEnc[i],
    pPredictor: pPred[i],
    pEncoding: pEnc[i],
  }));
  const polesRaw = raw["motor_poles"] ?? raw["BobFlight motor_poles"];
  const poles = polesRaw !== undefined ? Number(polesRaw) : NaN;
  const schemaRaw = raw["BobFlight log_schema"]?.trim() ?? "";
  const schema = schemaCount === 1 && /^\d+$/.test(schemaRaw) ? Number(schemaRaw) : NaN;
  return {
    pos,
    schemaCount,
    header: {
      raw,
      fields,
      fieldCount: n,
      motorPoles: Number.isFinite(poles) ? poles : null,
      logSchema: Number.isSafeInteger(schema) ? schema : null,
      firmware: raw["BobFlight fw_version"] ?? raw["Firmware revision"] ?? null,
      board: raw["BobFlight board"] ?? null,
    },
  };
}

function num(raw: Record<string, number>, key: string, fallback = 0): number {
  const v = raw[key];
  return v === undefined ? fallback : v;
}

function triple(raw: Record<string, number>, prefix: string, scale: number): [number, number, number] {
  return [num(raw, `${prefix}[0]`) * scale, num(raw, `${prefix}[1]`) * scale, num(raw, `${prefix}[2]`) * scale];
}

function sampleFromRaw(index: number, kind: BlackboxSample["kind"], raw: Record<string, number>): BlackboxSample {
  const timeUs = num(raw, "time");
  const motors: [number, number, number, number] = [
    num(raw, "motor[0]"),
    num(raw, "motor[1]"),
    num(raw, "motor[2]"),
    num(raw, "motor[3]"),
  ];
  return {
    index,
    kind,
    timeUs,
    timeMs: timeUs / 1000,
    timeS: timeUs / 1e6,
    gyroAdc: triple(raw, "gyroADC", 0.1),
    gyroUnfilt: triple(raw, "gyroUnfilt", 0.1),
    setpoint: [num(raw, "setpoint[0]"), num(raw, "setpoint[1]"), num(raw, "setpoint[2]")],
    throttlePct: num(raw, "setpoint[3]") * 0.1,
    axisP: triple(raw, "axisP", 0.001),
    axisI: triple(raw, "axisI", 0.001),
    axisD: triple(raw, "axisD", 0.001),
    bfOutput: triple(raw, "bfOutput", 0.001),
    motorDshot: motors,
    motorPct: [motorDshotToPercent(motors[0]), motorDshotToPercent(motors[1]), motorDshotToPercent(motors[2]), motorDshotToPercent(motors[3])],
    bfArmed: num(raw, "bfArmed"),
    bfMode: num(raw, "bfMode"),
    bfFailsafe: num(raw, "bfFailsafe"),
    bfDropped: num(raw, "bfDropped"),
    bfEvents: num(raw, "bfEvents"),
    raw,
  };
}

function readEndMarker(bytes: Uint8Array, pos: number): number | null {
  if (pos >= bytes.length || bytes[pos] !== 0x45) return null;
  if (pos + 1 + END_MARKER.length > bytes.length) return null;
  for (let i = 0; i < END_MARKER.length; i++) if (bytes[pos + 1 + i] !== END_MARKER[i]) return null;
  return pos + 1 + END_MARKER.length;
}

// Field encodings drive decoding. Schema markers describe interpretation only.
// Even matching markers cannot authenticate the writer or validate every field.
function schemaNotice(header: BlackboxHeader, count: number, samples: BlackboxSample[]): string | undefined {
  const fields = header.fields.filter(f => f.name === "bfSchema").length;
  const first = samples[0].raw.bfSchema;
  const varies = samples.some(s => s.raw.bfSchema !== first);
  if (header.logSchema === 4 && fields === 1 && first === 4 && !varies) return undefined;

  const declared = count === 0 ? "Log schema header missing."
    : count > 1 ? "Multiple log schema headers."
    : header.logSchema === null ? "Invalid log schema header."
    : `Header declares schema ${header.logSchema}.`;
  const recorded = fields === 0 ? "Frame schema field missing."
    : fields > 1 ? "Multiple frame schema fields."
    : varies ? "Schema values vary across complete frames."
    : `Complete frames report schema ${first}.`;
  return `${declared} ${recorded}`;
}

// With no frame to decode, recognize only the current session encoder's
// schema-4 layout. Never return an empty trace to summary or plotting code.
function isSessionHeader(header: BlackboxHeader, bytes: Uint8Array): boolean {
  const h = header.raw;
  if (bytes.length > 5120 || header.logSchema !== 4 || h["BobFlight log_schema"] !== "4" ||
      h["Data version"] !== "2" || h["Firmware type"] !== "BobFlight" ||
      h.Product !== "Blackbox flight data recorder by Nicholas Sherlock") return false;
  // parseHeader normally keeps the last value for repeated header keys.
  const lines = decodeText(bytes).trimEnd().split(/\r?\n/);
  if (lines.length !== Object.keys(h).length || !lines[lines.length - 1].startsWith("H Field P encoding:")) return false;

  const axes = (name: string, count = 3) => Array.from({ length: count }, (_, i) => `${name}[${i}]`);
  const baro = header.fieldCount === 79;
  const names = [
    "loopIteration", "time", ...axes("gyroADC"), ...axes("gyroUnfilt"), ...axes("setpoint", 4),
    ...axes("axisP"), ...axes("axisI"), ...axes("axisD"), ...axes("bfOutput"), ...axes("motor", 4),
    ...axes("rcCommand", 4), ...axes("bfError"), "bfArmed", "bfMode", "bfFailsafe", "bfDtUs",
    "bfDropped", "bfSchema", "bfPidValid", "bfGyroValid", "bfRxFresh", "bfOutputHealthy",
    ...axes("accSmooth"), ...axes("imuQuaternion"), "bfAccelValid", "bfAttitudeValid", "rssi",
    ...axes("bfRssiDbm", 2), "bfLinkQuality", "bfLinkSnr", "bfRxAntenna", "bfRfMode", "bfLinkAgeMs", "bfLinkValid",
    ...(baro ? ["baroAlt", "bfBaroTempCentiC", "bfPressurePa", "bfBaroReferencePa",
      "bfBaroAgeMs", "bfBaroValid", "bfBaroAltValid", "bfBaroSample"] : []),
    ...axes("eRPM", 4), "bfTelemOk", "bfFilterFlags", "bfEvents", "bfLoopCode", "bfOverruns",
  ];
  const signed = names.map((_, i) => Number((i >= 2 && i < 35) || (i >= 45 && i < 51) ||
    i === 54 || i === 55 || i === 57 || (baro && (i === 62 || i === 63))));
  const zeros = names.map(() => 0).join(",");
  return h["Field I name"] === names.join(",") && h["Field I signed"] === signed.join(",") &&
    h["Field I predictor"] === zeros && h["Field I encoding"] === signed.map(v => 1 - v).join(",") &&
    h["Field P predictor"] === names.map(() => 1).join(",") && h["Field P encoding"] === zeros;
}

function parseBbl(bytes: Uint8Array, fileName: string | null): BlackboxTrace {
  const { header, pos: start, schemaCount } = parseHeader(bytes);
  const samples: BlackboxSample[] = [];
  let pos = start;
  let previous: number[] | null = null;
  let iFrames = 0;
  let pFrames = 0;
  let truncatedTrailingBytes = 0;
  let warning: string | null = null;

  const finishTruncation = (from: number) => {
    truncatedTrailingBytes = bytes.length - from;
    warning = `This .BBL log ends with a truncated trailing frame (${truncatedTrailingBytes} leftover byte${truncatedTrailingBytes === 1 ? "" : "s"}). The ${samples.length} complete frame${samples.length === 1 ? "" : "s"} before it were kept.`;
  };

  while (pos < bytes.length) {
    const tag = bytes[pos];
    if (tag === 0x45) {
      const end = readEndMarker(bytes, pos);
      if (end === null) {
        if (samples.length) {
          finishTruncation(pos);
          break;
        }
        fail("malformed", "This .BBL log has a damaged end-of-log marker and no complete frames.");
      }
      if (pos === start && end === bytes.length && isSessionHeader(header, bytes.subarray(0, start))) {
        fail("no-samples", "Session closed without recorded samples.");
      }
      pos = end;
      if (pos < bytes.length) {
        truncatedTrailingBytes = bytes.length - pos;
        warning = `This .BBL log has ${truncatedTrailingBytes} extra byte${truncatedTrailingBytes === 1 ? "" : "s"} after the end-of-log marker. The complete frames were kept.`;
      }
      break;
    }
    if (tag !== 0x49 && tag !== 0x50) {
      if (samples.length) {
        finishTruncation(pos);
        break;
      }
      fail("malformed", `This .BBL log has an unexpected frame tag 0x${tag.toString(16)} before any complete frame.`);
    }
    const kind: "I" | "P" = tag === 0x49 ? "I" : "P";
    if (kind === "P" && previous === null) {
      if (samples.length) {
        finishTruncation(pos);
        break;
      }
      fail("malformed", "This .BBL log starts with a P-frame before any absolute I-frame.");
    }
    let cursor = pos + 1;
    const values: number[] = [];
    let truncated = false;
    for (let i = 0; i < header.fields.length; i++) {
      const field = header.fields[i];
      const got = readVarint(bytes, cursor);
      if (!got) {
        truncated = true;
        break;
      }
      cursor = got.pos;
      const encoding = kind === "I" ? field.iEncoding : field.pEncoding;
      const predictor = kind === "I" ? field.iPredictor : field.pPredictor;
      const decoded = decodeEncoded(encoding, got.value);
      values.push(applyPredictor(predictor, decoded, previous ? previous[i] : null));
    }
    if (truncated) {
      if (samples.length) {
        finishTruncation(pos);
        break;
      }
      fail("malformed", "This .BBL log ends inside the first frame, so no complete samples could be read.");
    }
    const raw: Record<string, number> = {};
    for (let i = 0; i < header.fields.length; i++) raw[header.fields[i].name] = values[i];
    samples.push(sampleFromRaw(samples.length, kind, raw));
    previous = values;
    if (kind === "I") iFrames++;
    else pFrames++;
    pos = cursor;
    if (pos === bytes.length) {
      warning = "No end-of-log marker was found. File completeness is unknown. Only complete frames are shown.";
    }
  }

  if (!samples.length) fail("malformed", "This .BBL log has a header but no complete I or P frames.");
  const schemaWarning = schemaNotice(header, schemaCount, samples);
  return { source: "bbl", fileName, header, samples, iFrames, pFrames, truncatedTrailingBytes, warning, schemaWarning };
}

function splitCsvLine(line: string, timestampCol = -1): string[] {
  // The permissive splitter can turn broken quotes into valid-looking digits.
  // Check the original timestamp cell before accepting its decoded value.
  let start = 0;
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  const finish = (end: number) => {
    if (out.length === timestampCol) {
      const raw = line.slice(start, end).trim();
      if (raw.includes('"') && !/^"[^"]*"$/.test(raw)) cur = "";
    }
    out.push(cur);
    cur = "";
    start = end + 1;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else quoted = false;
      } else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      finish(i);
    } else cur += c;
  }
  finish(line.length);
  return out.map((s) => s.trim());
}

function csvColumn(header: string[], names: string[]): number {
  const lower = header.map((h) => h.replace(/^\uFEFF/, "").trim());
  for (const name of names) {
    const i = lower.findIndex((h) => h === name || h.toLowerCase() === name.toLowerCase());
    if (i >= 0) return i;
  }
  return -1;
}

// Numeric sample members retain the existing fallbacks. The CSV raw map
// contains only supplied finite values, so consumers can distinguish zero.
function readCsvField(raw: Record<string, number>, key: string, cell: string | undefined, scale = 1): void {
  if (!cell) return;
  const value = Number(cell) * scale;
  if (Number.isFinite(value)) raw[key] = value;
}

function parseCsv(text: string, fileName: string | null): BlackboxTrace {
  if (isUsbBenchText(text, fileName)) fail("usb-bench-snapshot", USB_BENCH_MESSAGE);
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) fail("malformed", "This CSV file has no flight-trace rows.");
  const header = splitCsvLine(lines[0]);
  const timeUsCol = csvColumn(header, ["time_us"]);
  const timeMsCol = csvColumn(header, ["time_ms"]);
  const timeCol = csvColumn(header, ["time"]);
  if (timeUsCol < 0 && timeMsCol < 0 && timeCol < 0) {
    fail("not-trace", "This CSV is not a flight-trace log: it needs a time, time_us or time_ms column.");
  }
  const timestampCol = timeUsCol >= 0 ? timeUsCol : timeMsCol >= 0 ? timeMsCol : timeCol;
  const timeScale = timestampCol === timeMsCol ? 1000 : 1;
  const gyroAdc = [0, 1, 2].map((i) => csvColumn(header, [`gyroADC[${i}]`]));
  const gyroNamed = [
    csvColumn(header, ["gyro_roll", "gyroRoll"]),
    csvColumn(header, ["gyro_pitch", "gyroPitch"]),
    csvColumn(header, ["gyro_yaw", "gyroYaw"]),
  ];
  const hasGyroAdc = gyroAdc.every((i) => i >= 0);
  const hasGyroNamed = gyroNamed.every((i) => i >= 0);
  const motorCols = [0, 1, 2, 3].map((i) => csvColumn(header, [`motor[${i}]`, `motor${i}`]));
  const hasMotor = motorCols.every((i) => i >= 0);
  if (!hasGyroAdc && !hasGyroNamed && !hasMotor) {
    fail("not-trace", "This CSV is not a flight-trace log: it needs gyroADC[0..2], gyro_roll/pitch/yaw, or motor[0..3] columns.");
  }
  const unfilt = [0, 1, 2].map((i) => csvColumn(header, [`gyroUnfilt[${i}]`]));
  const setpoint = [0, 1, 2, 3].map((i) => csvColumn(header, [`setpoint[${i}]`]));
  const axisP = [0, 1, 2].map((i) => csvColumn(header, [`axisP[${i}]`]));
  const axisI = [0, 1, 2].map((i) => csvColumn(header, [`axisI[${i}]`]));
  const axisD = [0, 1, 2].map((i) => csvColumn(header, [`axisD[${i}]`]));
  const output = [0, 1, 2].map((i) => csvColumn(header, [`bfOutput[${i}]`, `axisSum[${i}]`]));
  const armedCol = csvColumn(header, ["bfArmed", "armed"]);
  const modeCol = csvColumn(header, ["bfMode", "mode"]);
  const failsafeCol = csvColumn(header, ["bfFailsafe", "failsafe"]);
  const droppedCol = csvColumn(header, ["bfDropped", "dropped"]);
  const eventsCol = csvColumn(header, ["bfEvents", "events"]);

  const samples: BlackboxSample[] = [];
  for (let r = 1; r < lines.length; r++) {
    const cells = splitCsvLine(lines[r], timestampCol);
    // The plot and nearest-sample lookup need an ordered time axis. Never
    // substitute zero for an unreadable timestamp or reorder the file.
    const token = cells[timestampCol] ?? "";
    const timeUs = Number(token) * timeScale;
    if (!/^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:e[+-]?[0-9]+)?$/i.test(token) || !Number.isFinite(timeUs)) {
      fail("malformed", `CSV ${header[timestampCol]} is missing or invalid at data row ${r}.`);
    }
    if (samples.length && timeUs < samples[samples.length - 1].timeUs) {
      fail("malformed", `CSV ${header[timestampCol]} goes backward at data row ${r}.`);
    }
    const raw: Record<string, number> = { time: timeUs };
    for (let a = 0; a < 3; a++) {
      // Preserve complete-group precedence. Motor CSVs may also supply individual axes.
      if (hasGyroAdc || (!hasGyroNamed && gyroAdc[a] >= 0)) {
        readCsvField(raw, `gyroADC[${a}]`, cells[gyroAdc[a]]);
      } else if (gyroNamed[a] >= 0) {
        readCsvField(raw, `gyroADC[${a}]`, cells[gyroNamed[a]], 10);
      }
      if (unfilt[a] >= 0) readCsvField(raw, `gyroUnfilt[${a}]`, cells[unfilt[a]]);
      if (setpoint[a] >= 0) readCsvField(raw, `setpoint[${a}]`, cells[setpoint[a]]);
      if (axisP[a] >= 0) readCsvField(raw, `axisP[${a}]`, cells[axisP[a]]);
      if (axisI[a] >= 0) readCsvField(raw, `axisI[${a}]`, cells[axisI[a]]);
      if (axisD[a] >= 0) readCsvField(raw, `axisD[${a}]`, cells[axisD[a]]);
      if (output[a] >= 0) readCsvField(raw, `bfOutput[${a}]`, cells[output[a]]);
    }
    if (setpoint[3] >= 0) readCsvField(raw, "setpoint[3]", cells[setpoint[3]]);
    for (let m = 0; m < 4; m++) if (motorCols[m] >= 0) readCsvField(raw, `motor[${m}]`, cells[motorCols[m]]);
    if (armedCol >= 0) readCsvField(raw, "bfArmed", cells[armedCol]);
    if (modeCol >= 0) readCsvField(raw, "bfMode", cells[modeCol]);
    if (failsafeCol >= 0) readCsvField(raw, "bfFailsafe", cells[failsafeCol]);
    if (droppedCol >= 0) readCsvField(raw, "bfDropped", cells[droppedCol]);
    if (eventsCol >= 0) readCsvField(raw, "bfEvents", cells[eventsCol]);
    samples.push(sampleFromRaw(samples.length, "csv", raw));
  }
  if (!samples.length) fail("malformed", "This CSV file has no flight-trace rows.");
  return {
    source: "csv",
    fileName,
    header: null,
    samples,
    iFrames: 0,
    pFrames: 0,
    truncatedTrailingBytes: 0,
    warning: null,
  };
}

/** Parse a BobFlight .BBL binary log or a flight-trace CSV. Throws BlackboxTraceError. */
export function parseBlackboxTrace(data: Uint8Array | ArrayBuffer | string, fileName?: string | null): BlackboxTrace {
  const name = fileName ?? null;
  if (typeof data === "string") {
    if (!data.trim()) fail("empty", "This file is empty.");
    if (data.length > BLACKBOX_TRACE_MAX_BYTES) fail("oversized", "This file is larger than the 64 MiB log limit.");
    if (isUsbBenchText(data, name)) fail("usb-bench-snapshot", USB_BENCH_MESSAGE);
    if (data.startsWith("H ")) return parseBbl(new TextEncoder().encode(data), name);
    return parseCsv(data, name);
  }
  const bytes = asBytes(data);
  if (!bytes.length) fail("empty", "This file is empty.");
  if (bytes.length > BLACKBOX_TRACE_MAX_BYTES) fail("oversized", "This file is larger than the 64 MiB log limit.");
  if (looksLikeBbl(bytes)) return parseBbl(bytes, name);
  const text = decodeText(bytes);
  if (!text.trim()) fail("empty", "This file is empty.");
  if (isUsbBenchText(text, name)) fail("usb-bench-snapshot", USB_BENCH_MESSAGE);
  if (/^[\x09\x0a\x0d\x20-\x7e]*$/.test(text.slice(0, 200)) && text.includes(",")) return parseCsv(text, name);
  fail("not-trace", "This file is not a BobFlight .BBL blackbox log or a flight-trace CSV.");
}

export function blackboxTraceEvents(trace: BlackboxTrace): TraceEventMarker[] {
  const out: TraceEventMarker[] = [];
  for (const s of trace.samples) {
    if (!s.bfEvents) continue;
    const labels = decodeBfEvents(s.bfEvents);
    if (!labels.length) continue;
    out.push({ timeS: s.timeS, timeMs: s.timeMs, bits: s.bfEvents, labels });
  }
  return out;
}

export function summarizeBlackboxTrace(trace: BlackboxTrace): BlackboxTraceSummary {
  const samples = trace.samples;
  const first = samples[0];
  const last = samples[samples.length - 1];
  const durationS = samples.length > 1 ? Math.max(0, last.timeS - first.timeS) : 0;
  const sampleRateHz = durationS > 0 ? (samples.length - 1) / durationS : 0;
  let peakGyroDegS = 0;
  let motorMinPct = Number.POSITIVE_INFINITY;
  let motorMaxPct = 0;
  let armedTimeS = 0;
  let eventCount = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    for (let a = 0; a < 3; a++) peakGyroDegS = Math.max(peakGyroDegS, Math.abs(s.gyroAdc[a]), Math.abs(s.gyroUnfilt[a]));
    for (let m = 0; m < 4; m++) {
      motorMinPct = Math.min(motorMinPct, s.motorPct[m]);
      motorMaxPct = Math.max(motorMaxPct, s.motorPct[m]);
    }
    if (s.bfEvents) eventCount += decodeBfEvents(s.bfEvents).length;
    if (i > 0 && samples[i - 1].bfArmed) armedTimeS += Math.max(0, s.timeS - samples[i - 1].timeS);
  }
  if (!Number.isFinite(motorMinPct)) motorMinPct = 0;
  return {
    durationS,
    durationMs: durationS * 1000,
    sampleRateHz,
    frameCount: samples.length,
    iFrames: trace.iFrames,
    pFrames: trace.pFrames,
    peakGyroDegS,
    motorMinPct,
    motorMaxPct,
    droppedFrames: last?.bfDropped ?? 0,
    armedTimeS,
    eventCount,
    truncatedTrailingBytes: trace.truncatedTrailingBytes,
    warning: trace.warning,
  };
}

/**
 * Reduce a visible time window to at most `columns` buckets.
 * When the window holds more samples than columns, each bucket keeps the
 * exact min and max so peaks and troughs survive. When zoomed in far enough
 * that samples fit, each sample is its own bucket.
 */
export function downsampleMinMax(
  times: ArrayLike<number>,
  values: ArrayLike<number>,
  tStart: number,
  tEnd: number,
  columns: number,
): DownsampleResult {
  const n = Math.min(times.length, values.length);
  const cols = Math.max(1, Math.floor(columns));
  if (n === 0 || !(tEnd > tStart)) return { mode: "samples", buckets: [] };
  let i0 = 0;
  while (i0 < n && times[i0] < tStart) i0++;
  let i1 = n - 1;
  while (i1 >= 0 && times[i1] > tEnd) i1--;
  if (i1 < i0) return { mode: "samples", buckets: [] };
  const count = i1 - i0 + 1;
  if (count <= cols) {
    const buckets: MinMaxBucket[] = [];
    for (let i = i0; i <= i1; i++) {
      const t = times[i];
      const v = values[i];
      buckets.push({ tStart: t, tEnd: t, min: v, max: v, minT: t, maxT: t, count: 1 });
    }
    return { mode: "samples", buckets };
  }
  const span = tEnd - tStart;
  const buckets: MinMaxBucket[] = Array.from({ length: cols }, (_, c) => ({
    tStart: tStart + (span * c) / cols,
    tEnd: tStart + (span * (c + 1)) / cols,
    min: Number.POSITIVE_INFINITY,
    max: Number.NEGATIVE_INFINITY,
    minT: tStart,
    maxT: tStart,
    count: 0,
  }));
  for (let i = i0; i <= i1; i++) {
    const t = times[i];
    let c = Math.floor(((t - tStart) / span) * cols);
    if (c >= cols) c = cols - 1;
    if (c < 0) c = 0;
    const b = buckets[c];
    const v = values[i];
    if (b.count === 0 || v < b.min) {
      b.min = v;
      b.minT = t;
    }
    if (b.count === 0 || v > b.max) {
      b.max = v;
      b.maxT = t;
    }
    b.count++;
  }
  return { mode: "envelope", buckets: buckets.filter((b) => b.count > 0) };
}

export function nearestSampleIndex(samples: BlackboxSample[], timeS: number): number {
  if (!samples.length) return -1;
  let lo = 0;
  let hi = samples.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].timeS < timeS) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(samples[lo - 1].timeS - timeS) <= Math.abs(samples[lo].timeS - timeS)) return lo - 1;
  return lo;
}
