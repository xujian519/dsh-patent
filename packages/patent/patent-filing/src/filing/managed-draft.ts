/**
 * Canonical serialization and parsing for committed managed filing drafts.
 * @module @deepseek-ai/dsh-patent-filing/filing/managed-draft
 */

import { canonicalJson, validateSpecDraft } from '@deepseek-ai/dsh-patent-core'
import type { SpecDraft } from '@deepseek-ai/dsh-patent-core'
import { PatentFilingError } from '../types.ts'

/** Domain type of managed filing draft resources. */
export const MANAGED_FILING_DRAFT_DOMAIN_TYPE = 'patent.filing.draft'

/** Media type stored for managed filing draft revisions. */
export const MANAGED_FILING_DRAFT_MEDIA_TYPE = 'application/json'

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const MANAGED_FILING_FIGURE_REF = /^drawing_artifact@[0-9a-f]{64}$/u

/** Canonical JSON bytes and validated draft for one managed revision. */
export interface SerializedManagedFilingDraft {
  /** Normalized controlled draft validated before storage. */
  readonly draft: SpecDraft
  /** Canonical UTF-8 JSON bytes written as the revision snapshot. */
  readonly bytes: Uint8Array
}

/**
 * Test whether a draft figure entry names an immutable managed drawing artifact.
 * @param ref - Draft figure reference to inspect.
 * @returns `true` for `drawing_artifact@<64 hex>` references.
 */
export function isManagedFilingFigureRef(ref: string): boolean {
  return MANAGED_FILING_FIGURE_REF.test(ref)
}

function messageOf(error: unknown): string {
  return error instanceof Error
    ? error.message
    : /* v8 ignore next -- validateSpecDraft throws DraftValidationError, an Error subclass */ String(error)
}

/**
 * Validate a controlled filing draft and serialize its canonical JSON bytes.
 * @param input - Untrusted draft value parsed from tool arguments.
 * @returns Validated draft and canonical UTF-8 bytes for the managed revision.
 * @throws PatentFilingError when the draft is invalid or names local figure paths.
 */
export function serializeManagedFilingDraft(input: unknown): SerializedManagedFilingDraft {
  let draft: SpecDraft
  try {
    draft = validateSpecDraft(input)
  } catch (error) {
    throw new PatentFilingError(
      `受管成文草案无效：${messageOf(error)}`,
      'invalid_tool_input',
      { cause: error },
    )
  }
  for (const [index, ref] of draft.figureFiles.entries()) {
    if (!isManagedFilingFigureRef(ref)) {
      throw new PatentFilingError(
        `受管成文草案的 figureFiles[${String(index)}] 必须引用 drawing_artifact@<64 位摘要>，不能引用本地路径：${ref}`,
        'invalid_tool_input',
      )
    }
  }
  return { draft, bytes: encoder.encode(canonicalJson(draft)) }
}

/**
 * Parse canonical draft bytes read from a committed managed revision.
 * @param bytes - Exact committed revision bytes.
 * @returns Validated controlled draft.
 * @throws PatentFilingError when the bytes are not valid JSON or not a valid draft.
 */
export function parseManagedFilingDraft(bytes: Uint8Array): SpecDraft {
  let raw: unknown
  try {
    raw = JSON.parse(decoder.decode(bytes))
  } catch (error) {
    throw new PatentFilingError(
      `受管成文草案版本不是有效 JSON：${messageOf(error)}`,
      'invalid_tool_input',
      { cause: error },
    )
  }
  return validateSpecDraft(raw)
}
