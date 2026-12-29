/** Shared structural validators and file checks for packaged legal-asset records. */

import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'

/** Outcome of reading one JSON manifest from disk. */
export type JsonFileReadResult =
  | { readonly ok: true; readonly value: unknown }
  | {
    readonly ok: false
    readonly code: 'manifest-missing' | 'manifest-invalid'
    readonly detail: string
  }

/** Manifest path, package root, and parsed-value result resolved together. */
export interface ResolvedLegalAssetManifest {
  readonly path: string
  readonly sourceRoot: string
  readonly read: JsonFileReadResult
}

/** Filesystem classification and digest of one package-relative asset. */
export type LegalAssetFileCheck =
  | { readonly status: 'regular'; readonly digest: string }
  | { readonly status: 'missing' | 'absolute' | 'escape' | 'not-regular' }

/**
 * Read and parse a JSON manifest while retaining a stable failure category.
 * @param path - Resolved manifest path.
 * @returns Parsed value or a categorized read/parse failure.
 */
function readJsonFile(path: string): JsonFileReadResult {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
    return { ok: true, value }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'manifest-missing' : 'manifest-invalid'
    return { ok: false, code, detail: `cannot read ${path}: ${String(error)}` }
  }
}

/**
 * Resolve a manifest and its package root before reading the JSON file.
 * @param manifestPath - Path to the packaged manifest.
 * @param sourceRoot - Optional explicit package root.
 * @returns Resolved paths and the manifest read result.
 */
export function resolveLegalAssetManifest(manifestPath: string, sourceRoot?: string): ResolvedLegalAssetManifest {
  const path = resolve(manifestPath)
  return {
    path,
    sourceRoot: sourceRoot === undefined ? resolve(dirname(path), '..') : resolve(sourceRoot),
    read: readJsonFile(path),
  }
}

/**
 * Check that an asset path stays inside its package and digest its regular-file bytes.
 * @param root - Package root.
 * @param file - Package-relative asset path.
 * @returns The file status and SHA-256 digest when the path names a regular file.
 */
export function checkLegalAssetFile(root: string, file: string): LegalAssetFileCheck {
  if (isAbsolute(file)) return { status: 'absolute' }
  const path = resolve(root, file)
  const rel = relative(root, path)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return { status: 'escape' }
  let info
  try {
    info = lstatSync(path)
  } catch {
    return { status: 'missing' }
  }
  if (!info.isFile() || info.isSymbolicLink()) return { status: 'not-regular' }
  return { status: 'regular', digest: `sha256-${createHash('sha256').update(readFileSync(path)).digest('base64')}` }
}

/**
 * Check for a non-blank string.
 * @param value - Parsed value.
 * @returns Whether the value is a string containing a non-whitespace character.
 */
export function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u
const ISO_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u

/**
 * Validate a real calendar date in `YYYY-MM-DD` form without accepting normalized overflow dates.
 * @param value - Parsed value to inspect.
 * @returns Whether the value is a valid calendar date.
 */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const match = CALENDAR_DATE.exec(value)
  if (match === null) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value
}

/**
 * Validate an RFC 3339-like timestamp with an explicit UTC or numeric offset.
 * @param value - Parsed value to inspect.
 * @returns Whether the value names a real date and time.
 */
export function isIsoDateTime(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const match = ISO_DATE_TIME.exec(value)
  if (match === null || !isCalendarDate(`${match[1]}-${match[2]}-${match[3]}`)) return false
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  if (hour > 23 || minute > 59 || second > 59) return false
  if (!value.endsWith('Z')) {
    const zone = value.slice(-6)
    if (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4, 6)) > 59) return false
  }
  return true
}
