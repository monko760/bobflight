/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * Read-only older-firmware notice.
 *
 * `parseStorage` only accepts a current-schema snapshot, so this helper reads
 * the live `storage` reply independently and compares the reported schema and
 * scope tokens with STORAGE_SCHEMA / STORAGE_SCOPE_V14 (the current
 * N4 schema 14 scope, which ends in `,failsafe`). It never invents a firmware
 * version and never treats a newer/unknown future schema as older firmware.
 */
import { snapshot } from "./parse-modes";
import { STORAGE_SCHEMA, STORAGE_SCOPE_V14, type StorageSnapshot } from "./storage";

/** A live `storage` reply that was framed well enough to trust schema and scope. */
export interface VerifiedLiveStorageSnapshot {
  verified: true;
  schema: number;
  scope: string;
}

/** Snapshot-shaped input accepted by `detectOlderFirmware`. */
export interface OlderFirmwareStorageInput {
  schema?: number | string | null;
  scope?: string | null;
  verified?: boolean;
}

export interface OlderFirmwareNotice {
  reportedSchema: number;
  expectedSchema: number;
  reportedScope: string;
  expectedScope: string;
  missingScopes: string[];
  schemaOlder: boolean;
}

function scopeTokens(scope: string): string[] {
  return scope.split(",").map((token) => token.trim()).filter((token) => token.length > 0);
}

function parseReportedSchema(value: number | string | null | undefined): number | null {
  if (typeof value === "number") {
    return Number.isInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value !== "string") return null;
  if (!/^(?:0|[1-9]\d{0,3})$/.test(value)) return null;
  return Number(value);
}

/**
 * Reads schema and scope from a raw live `storage` reply.
 * Returns null when the reply is missing, malformed, incomplete, or otherwise
 * not a verified storage snapshot. Schema 13 and other older schemas are
 * accepted here even though `parseStorage` refuses them.
 */
export function readVerifiedLiveStorage(raw: string | null | undefined): VerifiedLiveStorageSnapshot | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  let fields: Map<string, string>;
  let rows: string[];
  try {
    ({ fields, rows } = snapshot(raw, "storage", "unused"));
  } catch {
    return null;
  }
  if (rows.length) return null;
  const schema = parseReportedSchema(fields.get("schema"));
  const scope = fields.get("scope");
  if (schema === null || scope === undefined) return null;
  return { verified: true, schema, scope };
}

function asVerifiedInput(
  status: OlderFirmwareStorageInput | VerifiedLiveStorageSnapshot | StorageSnapshot | null | undefined,
): { schema: number; scope: string } | null {
  if (status == null || typeof status !== "object") return null;
  if ("verified" in status && status.verified === false) return null;
  const schema = parseReportedSchema(status.schema);
  if (schema === null) return null;
  if (typeof status.scope !== "string") return null;
  return { schema, scope: status.scope };
}

/**
 * Compares a verified live storage snapshot with this Configurator's
 * STORAGE_SCHEMA and STORAGE_SCOPE_V14.
 *
 * Pre-N4 schema 14 firmware reports the same schema without the `failsafe`
 * scope token, so it is reported with missingScopes `["failsafe"]`.
 *
 * Returns null (not older) when:
 * - there is no verified snapshot
 * - the reported schema is newer than STORAGE_SCHEMA
 * - the reported schema matches and every current scope token is present
 *
 * Triggers when the reported schema is older than STORAGE_SCHEMA, or when the
 * reported scope is missing one or more current capability tokens.
 */
export function detectOlderFirmware(
  status: OlderFirmwareStorageInput | VerifiedLiveStorageSnapshot | StorageSnapshot | null | undefined,
  expectedSchema: number = STORAGE_SCHEMA,
  expectedScope: string = STORAGE_SCOPE_V14,
): OlderFirmwareNotice | null {
  const live = asVerifiedInput(status);
  if (!live) return null;
  if (!Number.isInteger(expectedSchema) || expectedSchema < 0) return null;
  // Newer / unknown future schemas are not older firmware.
  if (live.schema > expectedSchema) return null;

  const expectedTokens = scopeTokens(expectedScope);
  const reported = new Set(scopeTokens(live.scope));
  const missingScopes = expectedTokens.filter((token) => !reported.has(token));
  const schemaOlder = live.schema < expectedSchema;
  if (!schemaOlder && missingScopes.length === 0) return null;

  return {
    reportedSchema: live.schema,
    expectedSchema,
    reportedScope: live.scope,
    expectedScope,
    missingScopes,
    schemaOlder,
  };
}
