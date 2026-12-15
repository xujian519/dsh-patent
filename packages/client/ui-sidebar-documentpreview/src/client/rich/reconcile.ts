/**
 * Source-style-preserving three-way line merge. The original body supplies the
 * lines kept untouched; edits are the line changes from the canonical baseline
 * to the edited canonical output, mapped onto the original through normalized
 * line alignment. Any alignment or diff failure refuses the merge.
 */
import { diffArrays, type ChangeObject } from 'diff'
import { toLf } from './codec.ts'

/** Largest input size accepted by the line merger, in UTF-16 code units. */
export const RECONCILE_MAX_CODE_UNITS = 1_000_000

/** Time budget for each bounded diff call, in milliseconds. */
export const RECONCILE_DIFF_TIMEOUT_MS = 50

/** Inputs to one source-style reconciliation. */
export interface ReconcileBodyInput {
  /** Original body in LF form (BOM and frontmatter removed). */
  readonly originalBodyLf: string
  /** Canonical serialization of the opened body. */
  readonly baseCanonical: string
  /** Canonical serialization after the user's edit. */
  readonly editedCanonical: string
}

/** Outcome of reconciling an edited body toward original source style. */
export type ReconcileBodyOutcome =
  | { readonly ok: true; readonly bodyLf: string }
  | { readonly ok: false; readonly reason: 'too-large' | 'diff-timeout' | 'alignment-failed' }

interface LineEdit {
  readonly start: number
  readonly end: number
  readonly replacement: readonly string[]
}

/**
 * Reconcile edited canonical Markdown with the original body's untouched style.
 * @param input - LF original body, canonical baseline, and edited canonical body.
 * @returns merged LF body, or a fail-closed refusal.
 */
export function reconcileBody(input: ReconcileBodyInput): ReconcileBodyOutcome {
  const baseLf = stripTrailingNewline(toLf(input.baseCanonical))
  const editedLf = stripTrailingNewline(toLf(input.editedCanonical))
  const oursLf = stripTrailingNewline(toLf(input.originalBodyLf))
  if (editedLf === baseLf) return { ok: true, bodyLf: input.originalBodyLf }
  if (Math.max(input.originalBodyLf.length, input.baseCanonical.length, input.editedCanonical.length) > RECONCILE_MAX_CODE_UNITS) {
    return { ok: false, reason: 'too-large' }
  }
  const baseLines = linesOf(baseLf)
  const editedLines = linesOf(editedLf)
  const oursLines = linesOf(oursLf)
  const theirsEdits = lineEdits(baseLines, editedLines)
  if (theirsEdits === null) return { ok: false, reason: 'diff-timeout' }
  if (theirsEdits.length === 0) return { ok: true, bodyLf: input.originalBodyLf }

  const baseNorm = baseLines.map(normalizeLineForAlignment)
  const oursNorm = oursLines.map(normalizeLineForAlignment)
  const alignment = diffArrays(baseNorm, oursNorm, { timeout: RECONCILE_DIFF_TIMEOUT_MS })
  if (alignment === undefined) return { ok: false, reason: 'diff-timeout' }
  const boundary = mapBaseBoundaries(alignment, baseLines.length, oursLines.length)
  if (boundary === null) return { ok: false, reason: 'alignment-failed' }

  const merged: string[] = []
  let cursor = 0
  for (const edit of theirsEdits) {
    const from = boundary[edit.start] as number
    const to = boundary[edit.end] as number
    /* v8 ignore next -- monotonic alignment boundaries make reversed edit ranges unreachable. */
    if (from < cursor || to < from) return { ok: false, reason: 'alignment-failed' }
    for (let index = cursor; index < from; index += 1) merged.push(oursLines[index] as string)
    merged.push(...edit.replacement)
    cursor = to
  }
  for (let index = cursor; index < oursLines.length; index += 1) merged.push(oursLines[index] as string)
  const bodyLf = merged.length === 0 ? '' : `${merged.join('\n')}\n`
  return { ok: true, bodyLf }
}

/** Convert exact base lines to edited lines through a bounded diff. */
function lineEdits(baseLines: readonly string[], targetLines: readonly string[]): LineEdit[] | null {
  const changes = diffArrays([...baseLines], [...targetLines], { timeout: RECONCILE_DIFF_TIMEOUT_MS })
  if (changes === undefined) return null
  const edits: LineEdit[] = []
  let baseIndex = 0
  let targetIndex = 0
  let index = 0
  while (index < changes.length) {
    const change = changes[index] as ChangeObject<string[]>
    if (!change.added && !change.removed) {
      baseIndex += change.count
      targetIndex += change.count
      index += 1
      continue
    }
    const start = baseIndex
    let removed = 0
    const added: string[] = []
    while (index < changes.length) {
      const part = changes[index] as ChangeObject<string[]>
      if (!part.added && !part.removed) break
      if (part.removed) {
        removed += part.count
        baseIndex += part.count
      } else {
        for (let offset = 0; offset < part.count; offset += 1) {
          added.push(targetLines[targetIndex + offset] as string)
        }
        targetIndex += part.count
      }
      index += 1
    }
    edits.push({ start, end: start + removed, replacement: added })
  }
  return edits
}

/**
 * Map every base line boundary (0..baseLength) onto the corresponding boundary
 * in the original body's line sequence from a normalized-line alignment.
 */
function mapBaseBoundaries(
  changes: readonly ChangeObject<string[]>[],
  baseLength: number,
  oursLength: number,
): number[] | null {
  const map = new Array<number>(baseLength + 1).fill(0)
  let base = 0
  let ours = 0
  map[0] = 0
  for (const change of changes) {
    if (!change.added && !change.removed) {
      for (let offset = 0; offset < change.count; offset += 1) {
        base += 1
        ours += 1
        map[base] = ours
      }
    } else if (change.removed) {
      for (let offset = 0; offset < change.count; offset += 1) {
        base += 1
        map[base] = ours
      }
    } else {
      ours += change.count
      if (ours > oursLength) return null
      map[base] = ours
    }
  }
  if (base !== baseLength || ours !== oursLength) return null
  return map
}

/** Split a document body into lines without trailing newline artifacts. */
function linesOf(text: string): string[] {
  return text === '' ? [] : text.split('\n')
}

/** Drop one trailing newline before line splitting. */
function stripTrailingNewline(text: string): string {
  return text.endsWith('\n') ? text.slice(0, -1) : text
}

/**
 * Canonicalize one line for semantic alignment only, ignoring source-style
 * differences that the merge must preserve.
 * @param line - source line.
 * @returns comparison key.
 */
export function normalizeLineForAlignment(line: string): string {
  const trimmed = line.trim()
  if (trimmed === '') return ''
  if (/^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?$/u.test(trimmed)) return '|'
  let normalized = trimmed
    .replace(/^(?:#{1,6}\s+|(?:[-*+]|\d+[.)])\s+|>\s*)+/u, '')
    .replace(/\s+#+\s*$/u, '')
    .replace(/\[([^\]]+)\](?:\([^)]*\)|\[[^\]]*\])/gu, '$1')
    .replace(/[*_~`]/gu, '')
  if (normalized.includes('|')) normalized = normalized.replace(/\s*\|\s*/gu, '|')
  normalized = normalized.replace(/\s+/gu, ' ').trim()
  return normalized.length > 0 ? normalized : trimmed
}
