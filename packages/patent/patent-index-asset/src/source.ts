/**
 * The source a transcribed entry records.
 *
 * Every entry of a shipped index carries where its text or amount came from and
 * when a person checked it. Both fields stay null until someone transcribes the
 * entry from an official source and records that, which is what lets a consumer
 * tell a transcribed value from a remembered one.
 * @module @deepseek-ai/dsh-patent-index-asset/source
 */

import { readOptionalDate, readOptionalString } from './fields.ts'
import type { AssetFail } from './errors.ts'

/** Where an entry's content came from, and when it was checked. */
export type RecordedSource = {
  /** The official document the value was taken from, or null. */
  sourceDoc: string | null
  /** Date a person checked the value against `sourceDoc`, or null. */
  verifiedOn: string | null
}

/**
 * Read the recorded source of one entry.
 *
 * A verification date without a source document would claim the value was
 * checked against a document the entry does not name, so the pair is refused at
 * load. The converse stays allowed: an entry may name the document it came from
 * before anyone has checked the value.
 * @param entry - the entry's mapping.
 * @param fail - the caller's error factory.
 * @param where - the entry's label, used in the error message when given.
 * @returns the recorded source, with nulls where nothing is recorded yet.
 */
export function readRecordedSource(
  entry: Record<string, unknown>,
  fail: AssetFail,
  where?: string,
): RecordedSource {
  const sourceDoc = readOptionalString(entry, 'sourceDoc', fail)
  const verifiedOn = readOptionalDate(entry, 'verifiedOn', fail)
  if (verifiedOn !== null && sourceDoc === null) {
    const subject = where === undefined ? '字段' : `${where} 的`
    throw fail(`${subject} verifiedOn 已记录，sourceDoc 与 verifiedOn 必须同时记录`)
  }
  return { sourceDoc, verifiedOn }
}
