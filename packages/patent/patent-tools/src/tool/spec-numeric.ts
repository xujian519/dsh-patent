/**
 * Numeric-range checks: endpoint and midpoint example coverage.
 *
 * The range and value patterns read their separators and units from the
 * vocabulary shared with the novelty numeric-range track, so the two paths
 * cannot read the same sentence differently.
 */

import {
  NUMERIC_RANGE_SEPARATOR_CLASS,
  NUMERIC_UNIT_TOKEN_ALTERNATION,
  canonicalNumericUnit,
  convertNumericValue,
  normalizeNumericUnit,
} from '@deepseek-ai/dsh-patent-core'
import type { NumericRange } from './spec-types.ts'

/**
 * Numeric range (e.g. 20-90℃, 20℃至90℃, 20毫米至90毫米).
 *
 * Separators and units come from the vocabulary shared with the novelty
 * numeric-range track, so the two paths cannot read the same text differently.
 * The trailing unit stays required here: endpoint and midpoint coverage compares
 * single values of the same unit, which needs the range unit to be stated. The
 * alternation carries the Chinese spellings too, because this path can only see
 * a unit that follows the number: a range written 20毫米至90毫米 would otherwise
 * match nothing and the endpoint/midpoint checks would silently not run.
 */
const RANGE_PATTERN = new RegExp(
  `(\\d+(?:\\.\\d+)?)\\s*(?:(${NUMERIC_UNIT_TOKEN_ALTERNATION}))?\\s*(?:[${NUMERIC_RANGE_SEPARATOR_CLASS}])\\s*(\\d+(?:\\.\\d+)?)\\s*(${NUMERIC_UNIT_TOKEN_ALTERNATION})`,
  'g',
)

/** Single value with a unit (e.g. 60℃, 5mm, 60毫米). */
const VALUE_PATTERN = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${NUMERIC_UNIT_TOKEN_ALTERNATION})`, 'g')

/**
 * Extract numeric ranges from the text (kept only when min < max).
 * @param text - the text to scan.
 * @returns the numeric ranges found.
 */
export function extractNumericRanges(text: string): NumericRange[] {
  const ranges: NumericRange[] = []
  let m: RegExpExecArray | null
  RANGE_PATTERN.lastIndex = 0
  while ((m = RANGE_PATTERN.exec(text)) !== null) {
    const min = Number(m[1])
    const max = Number(m[3])
    /* v8 ignore next -- the range pattern always captures the trailing unit group. */
    const unit = normalizeNumericUnit(m[4] ?? '')
    if (!Number.isFinite(min) || !Number.isFinite(max)) continue
    const leading = m[2] === undefined ? '' : normalizeNumericUnit(m[2])
    const lower = leading.length > 0 && canonicalNumericUnit(leading) !== canonicalNumericUnit(unit)
      ? convertNumericValue(min, leading, unit)
      : min
    if (lower === undefined || !Number.isFinite(lower) || !(lower < max)) continue
    ranges.push({ min: lower, max, unit })
  }
  return ranges
}

function extractNumericValues(text: string): Array<{ value: number; unit: string }> {
  const body = text.replace(RANGE_PATTERN, ' ')
  const values: Array<{ value: number; unit: string }> = []
  let m: RegExpExecArray | null
  VALUE_PATTERN.lastIndex = 0
  while ((m = VALUE_PATTERN.exec(body)) !== null) {
    const value = Number(m[1])
    if (Number.isFinite(value)) {
      /* v8 ignore next -- the value pattern always captures the units group. */
      values.push({ value, unit: normalizeNumericUnit(m[2] ?? '') })
    }
  }
  return values
}

/**
 * Range endpoint + midpoint example detection: returns (missing-endpoint, missing-midpoint).
 * @param text - the text to scan.
 * @returns ranges missing an endpoint example and ranges missing a midpoint example.
 */
export function checkNumericRangeCoverage(text: string): {
  endpointMissing: NumericRange[]
  midpointMissing: NumericRange[]
} {
  const ranges = extractNumericRanges(text)
  const values = extractNumericValues(text)
  const endpointMissing: NumericRange[] = []
  const midpointMissing: NumericRange[] = []
  for (const range of ranges) {
    // 同量纲单位先换算到区间单位再比较（20毫米至90毫米的区间可用 20mm、55mm、90mm 示例），
    // 表外单位仅在写法相同时可比；展示仍用原文写法。
    const converted = values.flatMap((value) => {
      const result = convertNumericValue(value.value, value.unit, range.unit)
      return result === undefined ? [] : [result]
    })
    const hasEndpoint = converted.some(value => approximatelyEqual(value, range.min) || approximatelyEqual(value, range.max))
    const hasMidpoint = converted.some(value => value > range.min && value < range.max)
    if (!hasEndpoint) endpointMissing.push(range)
    if (!hasMidpoint) midpointMissing.push(range)
  }
  return { endpointMissing, midpointMissing }
}

/**
 * 换算后的端点比较容差：换算因子是十进制小数，数学相等的两端点可能差一个 ulp。
 * @param left - 第一个数值。
 * @param right - 第二个数值。
 * @returns 相对误差在 1e-9 内时为 true。
 */
function approximatelyEqual(left: number, right: number): boolean {
  const scale = Math.max(Math.abs(left), Math.abs(right))
  return Math.abs(left - right) <= scale * 1e-9
}

/**
 * Render one range for model-facing messages, spelling the normalized degree
 * unit back as ℃.
 * @param range - the range to render.
 * @returns the rendered range text.
 */
export function formatRange(range: NumericRange): string {
  return `${range.min}-${range.max}${range.unit === '°' ? '℃' : range.unit}`
}
