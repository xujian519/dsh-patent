/**
 * 图面发现码表守卫：verify 是唯一报告源，generate 只在 strict 下用同一份发现
 * 做 fail-fast。每个类别必须同时登记来源与生成侧行为，新增类别不能绕过码表。
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DELIVERY_FINDING_CODES,
  FIGURE_FINDING_CODES,
  FIGURE_FINDING_GENERATE_GATE,
  RENDER_CHECK_FINDING_CODES,
} from '../src/figure/render-finding.ts'

const SOURCES = [
  'src/figure/render-check-findings.ts',
  'src/figure/delivery-review.ts',
  'src/figure/hierarchy-check.ts',
]

/** 源码里 `check: '...'` 的稳定类别；`render-check` 是检查口径而不是发现类别。 */
function sourceCodes(): string[] {
  const codes = new Set<string>()
  for (const file of SOURCES) {
    const text = readFileSync(resolve(import.meta.dirname, '..', file), 'utf8')
    for (const match of text.matchAll(/check: '([^']+)'/g)) {
      const code = match[1]
      if (code !== undefined && code !== 'render-check') codes.add(code)
    }
  }
  return [...codes].sort()
}

describe('figure render finding codes', () => {
  it('keeps one unique code per finding and one gate row per code', () => {
    expect(new Set(FIGURE_FINDING_CODES).size).toBe(FIGURE_FINDING_CODES.length)
    expect(Object.keys(FIGURE_FINDING_GENERATE_GATE).sort()).toEqual([...FIGURE_FINDING_CODES].sort())
    for (const code of FIGURE_FINDING_CODES) {
      expect(FIGURE_FINDING_GENERATE_GATE[code].reason.trim()).not.toBe('')
    }
  })

  it('marks render blocking findings fail-fast and advisory or verify-only findings report-only', () => {
    for (const code of ['text-crossed-by-line', 'text-clearance', 'element-overlap', 'label-gap', 'not-measured']) {
      expect(FIGURE_FINDING_GENERATE_GATE[code as keyof typeof FIGURE_FINDING_GENERATE_GATE].gate).toBe('fail-fast')
    }
    for (const code of ['leader-angle', 'leader-over-hatch', 'sheet-underfill', 'figure-hierarchy', 'font-below-minimum']) {
      expect(FIGURE_FINDING_GENERATE_GATE[code as keyof typeof FIGURE_FINDING_GENERATE_GATE].gate).toBe('report-only')
    }
    for (const code of DELIVERY_FINDING_CODES) {
      expect(FIGURE_FINDING_GENERATE_GATE[code].gate).toBe('report-only')
    }
  })

  it('covers every code the three finding producers can emit', () => {
    expect(sourceCodes()).toEqual([...FIGURE_FINDING_CODES].sort())
  })

  it('keeps render and delivery code sets disjoint', () => {
    const render = new Set<string>(RENDER_CHECK_FINDING_CODES)
    expect(DELIVERY_FINDING_CODES.some(code => render.has(code))).toBe(false)
  })
})
