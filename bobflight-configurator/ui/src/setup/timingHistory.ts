// SPDX-License-Identifier: Apache-2.0
// One Setup overview mount. Never interpret browser time as a controller clock.
export const HISTORY_LIMIT = 32;
export const RAW_LIMIT = 8192; // UTF-16 code units per reply. Never truncate a report.

export interface Receipt {
  receivedUtc: string;
  offsetMs: number;
  connectionGeneration: number;
  source: "live transport" | "demo or unverified";
  display: "timing v1 rows" | "unsupported or incomplete";
  raw: string;
}

export interface History {
  replies: Receipt[];
  evicted: number;
  oversized: number;
}

export function emptyHistory(): History {
  return { replies: [], evicted: 0, oversized: 0 };
}

export function appendReply(history: History, reply: Receipt): History {
  if (reply.raw.length > RAW_LIMIT) return { ...history, oversized: history.oversized + 1 };
  const full = history.replies.length === HISTORY_LIMIT;
  return {
    ...history,
    evicted: history.evicted + Number(full),
    replies: [...history.replies.slice(1 - HISTORY_LIMIT), reply],
  };
}

export const scopes = {
  receipt: "Browser UTC and monotonic milliseconds since opening this Setup overview. These are not event times.",
  connection: "A local connection generation groups replies between host changes or connection notifications. Device identity, boot, rate epoch and timebase continuity are unverified.",
  window: "Elapsed time, task counts, task averages and maximum jitter cover the interval since scheduler start or the last rate change. Maxima do not locate events.",
  cumulative: "Skipped gyro slots and execution overruns are separate totals since startup.",
  evidence: "Raw decoded manual replies only. Display parsing does not verify authenticity, physical delay or flight readiness.",
};

export function historyJson(history: History) {
  return JSON.stringify({
    format: "bobflight-manual-timing", version: 1, scopes,
    representedGenerations: new Set(history.replies.map(r => r.connectionGeneration)).size,
    maxReplies: HISTORY_LIMIT, maxRawCodeUnits: RAW_LIMIT, ...history,
  }, null, 2);
}
