/**
 * Copy tool results into canonical JSON without an assertion through `unknown`.
 * @module @deepseek-ai/dsh-patent-tools/tool/internal/json-value
 */

import { snapshotJsonValue, type JsonValue } from '@deepseek-ai/dsh-util-values'
import { PatentToolError } from '../../error.ts'

/**
 * Drop object properties whose value is `undefined`. JSON omits those
 * properties; a lossless snapshot rejects the whole value instead.
 *
 * Properties whose values survive keep their declared types. A property whose
 * value is `undefined` is omitted even when `T` marks it required, so callers
 * must not use such a property as evidence of presence. The two assertions
 * below cover the array and object copies, which the compiler cannot prove
 * equal to `T` on its own.
 * @template T - type of the candidate data.
 * @param value - candidate data.
 * @param seen - objects already visited, so a cycle is left for the snapshot to reject.
 * @returns data with undefined object properties removed.
 */
function omitUndefined<T>(value: T, seen: Set<object>): T {
  if (typeof value !== 'object' || value === null) return value
  if (seen.has(value)) return value
  seen.add(value)
  if (Array.isArray(value)) {
    const items: readonly unknown[] = value
    return items.map(item => omitUndefined(item, seen)) as T
  }
  const copy: Record<string, unknown> = {}
  for (const [key, child] of Object.entries(value)) {
    if (child !== undefined) copy[key] = omitUndefined(child, seen)
  }
  return copy as T
}

/**
 * Copy one tool field into canonical JSON.
 *
 * The result is typed as the caller's field type intersected with
 * {@link JsonValue}: the snapshot proves the copy is JSON, and present
 * properties keep their declared field types. Undefined-valued properties are
 * omitted, including required properties whose type admits `undefined`. A tool
 * whose output schema describes the field precisely keeps its field type,
 * while a `{ type: 'json' }` field still accepts the result. The shared
 * `dsh-util-values` helper of the same name mirrors `JSON.stringify` and drops
 * values it cannot represent; this one rejects them with a tool failure.
 * @template T - type of the field the tool is about to return.
 * @param value - plain data the tool is about to return.
 * @returns a detached JSON copy with the field's type.
 * @throws PatentToolError when the value cannot round-trip through JSON.
 */
export function toJsonValue<T extends object>(value: T): T & JsonValue {
  const prepared = omitUndefined(value, new Set<object>())
  const snapshot = snapshotJsonValue(prepared)
  if (snapshot === undefined) {
    throw new PatentToolError('tool_execution_failed', '工具结果含有不能无损写入 JSON 的值', {})
  }
  return snapshot as T & JsonValue
}

/** Whether a canonical JSON value is an array. */
function isJsonArray(value: JsonValue): value is JsonValue[] {
  return Array.isArray(value)
}

/**
 * Copy one tool field into a canonical JSON array.
 * @template T - element type of the array the tool is about to return.
 * @param value - array the tool is about to return.
 * @returns a detached JSON array of the same element type.
 * @throws PatentToolError when the value is not a JSON array.
 */
export function toJsonArray<T extends object>(value: readonly T[]): T[]
/**
 * Accept an object candidate at an untyped boundary. Non-array candidates fail
 * at runtime rather than being silently coerced.
 * @param value - candidate object from an untyped caller.
 * @returns a detached JSON array, or throws when the candidate is not an array.
 * @throws PatentToolError when the value is not a JSON array.
 */
export function toJsonArray(value: object): JsonValue[]
export function toJsonArray(value: object): JsonValue[] {
  const snapshot = toJsonValue(value)
  if (!isJsonArray(snapshot)) {
    throw new PatentToolError('tool_execution_failed', '工具结果不是可无损写入 JSON 的数组', {})
  }
  return snapshot
}
