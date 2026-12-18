/**
 * Latency aggregation and bottleneck classification for the figure benchmark.
 *
 * Percentiles use nearest rank over the recorded call times: P95 is the
 * smallest value at or above 95% of samples. A bottleneck counts as reproduced
 * only when the stress P95 reaches the perceptible-delay floor and is also at
 * least three times the normal P95.
 *
 * @module patent-figure-bench/stats
 */

import type { BottleneckCriteria, LatencySummary } from './types.ts'

/** Criteria a normal/stress pair must meet before a technology swap is considered. */
export const BOTTLENECK_CRITERIA: BottleneckCriteria = {
  minStressP95Ms: 250,
  minRatioToNormal: 3,
}

/**
 * Sort call times into a new ascending array.
 * @param timesMs - Recorded call times.
 * @returns Ascending copy.
 */
function sortedTimes(timesMs: readonly number[]): number[] {
  return [...timesMs].sort((left, right) => left - right)
}

/**
 * Nearest-rank percentile of sorted values.
 * @param sorted - Ascending values; must be non-empty.
 * @param fraction - Percentile fraction in (0, 1].
 * @returns The nearest-rank value.
 */
function nearestRank(sorted: readonly number[], fraction: number): number {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))
  return sorted[index] as number
}

/**
 * Summarize one measurement's call times.
 * @param timesMs - Call times in milliseconds; must be non-empty.
 * @returns Minimum, median, P95, maximum, and cold-start time.
 * @throws RangeError When the array is empty or contains non-finite values.
 */
export function summarizeLatency(timesMs: readonly number[]): LatencySummary {
  if (timesMs.length === 0) throw new RangeError('至少需要一次计时')
  if (timesMs.some(value => !Number.isFinite(value) || value < 0)) {
    throw new RangeError('计时必须是非负有限数')
  }
  const sorted = sortedTimes(timesMs)
  return {
    runs: timesMs.length,
    minMs: sorted[0] as number,
    p50Ms: nearestRank(sorted, 0.5),
    p95Ms: nearestRank(sorted, 0.95),
    maxMs: sorted[sorted.length - 1] as number,
    firstMs: timesMs[0] as number,
  }
}

/**
 * Compare a stress P95 with a normal P95 using the fixed criteria.
 * @param normalP95Ms - Normal sample P95, or null when unmeasured.
 * @param stressP95Ms - Stress sample P95, or null when unmeasured.
 * @param criteria - Reproduction criteria; defaults to {@link BOTTLENECK_CRITERIA}.
 * @returns Ratio and whether the bottleneck reproduced.
 */
export function evaluateBottleneck(
  normalP95Ms: number | null,
  stressP95Ms: number | null,
  criteria: BottleneckCriteria = BOTTLENECK_CRITERIA,
): { readonly ratio: number | null; readonly reproduced: boolean; readonly note?: string } {
  if (normalP95Ms === null || stressP95Ms === null) {
    return { ratio: null, reproduced: false, note: '缺少正常或压力样例的测量' }
  }
  const ratio = normalP95Ms > 0 ? stressP95Ms / normalP95Ms : null
  if (ratio === null) {
    return {
      ratio: null,
      reproduced: stressP95Ms >= criteria.minStressP95Ms,
      note: '正常样例 P95 为 0，无法计算倍率',
    }
  }
  return {
    ratio,
    reproduced: stressP95Ms >= criteria.minStressP95Ms && ratio >= criteria.minRatioToNormal,
  }
}

/**
 * Compare baseline and candidate P95 latencies.
 * @param baselineP95Ms - Current implementation P95.
 * @param candidateP95Ms - Candidate implementation P95.
 * @returns Ratio of candidate to baseline and percentage change; null when unmeasured.
 */
export function compareLatency(
  baselineP95Ms: number | null,
  candidateP95Ms: number | null,
): { readonly ratio: number | null; readonly changePct: number | null } {
  if (baselineP95Ms === null || candidateP95Ms === null || baselineP95Ms <= 0) {
    return { ratio: null, changePct: null }
  }
  const ratio = candidateP95Ms / baselineP95Ms
  return { ratio, changePct: (ratio - 1) * 100 }
}

/**
 * Convert bytes to mebibytes with two decimal places.
 * @param bytes - Byte count, or null.
 * @returns MiB value, or null.
 */
export function bytesToMiB(bytes: number | null): number | null {
  if (bytes === null) return null
  return Math.round((bytes / (1024 * 1024)) * 100) / 100
}
