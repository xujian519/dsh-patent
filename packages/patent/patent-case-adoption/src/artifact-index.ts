import type { LegacyArtifactIndexEntry, LegacyArtifactIndexParse } from './types.ts'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Parse one old `artifacts/index.json` as discovery clues only; malformed entries never become state.
 * @param text - Complete index text decoded as UTF-8.
 * @returns Valid entries found and whether the index was malformed or partly malformed.
 */
export function parseLegacyArtifactIndex(text: string): LegacyArtifactIndexParse {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (_invalidJson) {
    return { entries: [], malformed: true }
  }
  if (!isRecord(value)) return { entries: [], malformed: true }
  const rawEntries = value.artifacts
  if (!Array.isArray(rawEntries)) return { entries: [], malformed: true }
  const entries: LegacyArtifactIndexEntry[] = []
  let malformed = false
  for (const raw of rawEntries) {
    if (!isRecord(raw)) {
      malformed = true
      continue
    }
    const ref = raw.ref
    if (typeof ref !== 'string' || ref.length === 0) {
      malformed = true
      continue
    }
    const digest = raw.digest
    entries.push({ ref, digest: typeof digest === 'string' ? digest : null })
  }
  return { entries, malformed }
}
