import { describe, expect, it } from 'vitest'
import { BOTTLENECK_CRITERIA, bytesToMiB, compareLatency, evaluateBottleneck, summarizeLatency } from './stats.ts'

describe('summarizeLatency', () => {
  it('uses nearest-rank percentiles and keeps the first call separate', () => {
    const summary = summarizeLatency([10, 1, 5, 2, 8])
    expect(summary).toEqual({
      runs: 5,
      minMs: 1,
      p50Ms: 5,
      p95Ms: 10,
      maxMs: 10,
      firstMs: 10,
    })
  })

  it('selects the second largest value as P95 with twenty samples', () => {
    const values = Array.from({ length: 20 }, (_, index) => index + 1)
    const summary = summarizeLatency(values)
    expect(summary.p50Ms).toBe(10)
    expect(summary.p95Ms).toBe(19)
    expect(summary.maxMs).toBe(20)
  })

  it('handles a single sample', () => {
    expect(summarizeLatency([3.5])).toEqual({ runs: 1, minMs: 3.5, p50Ms: 3.5, p95Ms: 3.5, maxMs: 3.5, firstMs: 3.5 })
  })

  it('rejects empty, negative, and non-finite timings', () => {
    expect(() => summarizeLatency([])).toThrow(RangeError)
    expect(() => summarizeLatency([1, -1])).toThrow(RangeError)
    expect(() => summarizeLatency([1, Number.NaN])).toThrow(RangeError)
    expect(() => summarizeLatency([1, Number.POSITIVE_INFINITY])).toThrow(RangeError)
  })
})

describe('evaluateBottleneck', () => {
  it('requires both the perceptible-delay floor and a threefold ratio', () => {
    expect(BOTTLENECK_CRITERIA).toEqual({ minStressP95Ms: 250, minRatioToNormal: 3 })
    expect(evaluateBottleneck(10, 300)).toEqual({ ratio: 30, reproduced: true })
    expect(evaluateBottleneck(100, 250)).toEqual({ ratio: 2.5, reproduced: false })
    expect(evaluateBottleneck(10, 200)).toEqual({ ratio: 20, reproduced: false })
    expect(evaluateBottleneck(20, 260)).toEqual({ ratio: 13, reproduced: true })
  })

  it('reports missing measurements and zero baselines instead of guessing', () => {
    expect(evaluateBottleneck(null, 300)).toEqual({
      ratio: null,
      reproduced: false,
      note: '缺少正常或压力样例的测量',
    })
    expect(evaluateBottleneck(10, null)).toEqual({
      ratio: null,
      reproduced: false,
      note: '缺少正常或压力样例的测量',
    })
    expect(evaluateBottleneck(0, 300)).toEqual({
      ratio: null,
      reproduced: true,
      note: '正常样例 P95 为 0，无法计算倍率',
    })
    expect(evaluateBottleneck(0, 100)).toEqual({
      ratio: null,
      reproduced: false,
      note: '正常样例 P95 为 0，无法计算倍率',
    })
  })

  it('accepts custom criteria', () => {
    expect(evaluateBottleneck(100, 150, { minStressP95Ms: 100, minRatioToNormal: 1.4 }).reproduced).toBe(true)
  })
})

describe('compareLatency and bytesToMiB', () => {
  it('computes candidate-to-baseline ratio and percent change', () => {
    expect(compareLatency(200, 50)).toEqual({ ratio: 0.25, changePct: -75 })
    expect(compareLatency(100, 150)).toEqual({ ratio: 1.5, changePct: 50 })
    expect(compareLatency(null, 50)).toEqual({ ratio: null, changePct: null })
    expect(compareLatency(0, 50)).toEqual({ ratio: null, changePct: null })
  })

  it('converts bytes to two-decimal mebibytes', () => {
    expect(bytesToMiB(1024 * 1024)).toBe(1)
    expect(bytesToMiB(1024 * 1024 * 1.234)).toBe(1.23)
    expect(bytesToMiB(null)).toBeNull()
  })
})
