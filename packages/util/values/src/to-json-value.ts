/**
 * Convert arbitrary in-process values into the JSON tree a model-facing result carries.
 * @module @deepseek-ai/dsh-util-values/to-json-value
 */

import type { JsonValue } from './index.ts'

/**
 * Convert a value into a detached JSON tree, following `JSON.stringify` where it can.
 *
 * Record keys whose value is `undefined`, a function, or a symbol are dropped; array
 * entries with those values and array holes become `null`; non-finite numbers become
 * `null`; `bigint` values and circular structures throw. Class instances are read as
 * their own enumerable string keys. This mirrors `JSON.stringify`; callers that must
 * reject a value which cannot round-trip losslessly use `snapshotJsonValue` instead.
 * @param value - value to convert.
 * @returns a JSON tree that shares no array or record with the input.
 * @throws TypeError for `bigint` values or circular structures.
 */
export function toJsonValue(value: unknown): JsonValue {
  return convertJsonValue(value, new Set())
}

/** Recursive worker for {@link toJsonValue}; `ancestors` detects cycles on the current path. */
function convertJsonValue(value: unknown, ancestors: Set<object>): JsonValue {
  if (value === null) return null
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value
    case 'number':
      return Number.isFinite(value) ? value : null
    case 'bigint':
      throw new TypeError('toJsonValue: bigint is not JSON-serializable')
    case 'object':
      break
    default:
      return null
  }
  if (ancestors.has(value)) throw new TypeError('toJsonValue: circular structure')
  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      // Array.from visits holes as undefined, so every position becomes a JSON value.
      return Array.from(value, (item) => {
        const kind = typeof item
        return kind === 'undefined' || kind === 'function' || kind === 'symbol'
          ? null
          : convertJsonValue(item, ancestors)
      })
    }
    const record: { [key: string]: JsonValue } = {}
    for (const [key, item] of Object.entries(value)) {
      const kind = typeof item
      if (kind === 'undefined' || kind === 'function' || kind === 'symbol') continue
      record[key] = convertJsonValue(item, ancestors)
    }
    return record
  } finally {
    ancestors.delete(value)
  }
}
