/**
 * Forward migrations for persisted libraries.
 *
 * Every backup and every full export carries a `schemaVersion`. On import we
 * run it up to `SCHEMA_VERSION` one step at a time, then validate — so a
 * migration only has to know how to get from N to N+1, and the schema stays the
 * only thing that decides whether the result is acceptable.
 */
import { LIBRARY_BOUNDS, overBounds } from './bounds';
import { LibrarySchema, SCHEMA_VERSION, type Library } from './schema';

import { migrateLibraryJson } from '@/lib/core';

export type ImportResult =
  | { ok: true; library: Library; migratedFrom: number }
  | { ok: false; error: string; issues?: string[] };

/**
 * Parse untrusted library JSON: a backup file, an `.notabene-backup` payload,
 * or anything an agent handed us. Never throws — callers get a result they must
 * branch on, which is what keeps a malformed file from taking down the app.
 */
export function safeImportLibrary(input: unknown): ImportResult {
  if (typeof input !== 'object' || input === null) {
    return { ok: false, error: 'not an object' };
  }

  const excess = overBounds(input, LIBRARY_BOUNDS);
  if (excess) return { ok: false, error: `the library is too large to read: ${excess}` };

  const record = { ...(input as Record<string, unknown>) };
  const declared = record.schemaVersion;
  if (typeof declared !== 'number' || !Number.isInteger(declared) || declared < 1) {
    return { ok: false, error: 'missing or invalid schemaVersion' };
  }
  if (declared > SCHEMA_VERSION) {
    return {
      ok: false,
      error: `library was written by a newer NotaBene (schema v${declared}, this build understands v${SCHEMA_VERSION})`,
    };
  }

  let working: unknown = record;
  if (declared < SCHEMA_VERSION) {
    try {
      working = JSON.parse(migrateLibraryJson(JSON.stringify(record)));
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  }

  const parsed = LibrarySchema.safeParse(working);
  if (!parsed.success) {
    return {
      ok: false,
      error: 'library failed validation',
      issues: parsed.error.issues.map(
        (issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`,
      ),
    };
  }

  return { ok: true, library: parsed.data, migratedFrom: declared };
}
