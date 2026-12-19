/**
 * Assemble raw worker measurements into the benchmark report and render both
 * JSON-ready data and a readable Markdown table set.
 *
 * @module patent-figure-bench/report
 */

import type { SampleDefinition, SampleRunner } from './sample-types.ts'
import type {
  BenchmarkReport,
  BottleneckRecord,
  CheckValue,
  ComparisonRecord,
  EngineRecord,
  LatencySummary,
  MeasurementRecord,
  WorkerSampleResult,
} from './types.ts'
import { BOTTLENECK_CRITERIA, bytesToMiB, compareLatency, evaluateBottleneck, summarizeLatency } from './stats.ts'
import type { BottleneckPair, ComparisonPair } from './samples.ts'
import type { HostEnvironment } from './host.ts'

/** Raw parent-side result for one sample worker. */
export type RawMeasurement = {
  /** Sample definition. */
  readonly sample: SampleDefinition
  /** Effective run count. */
  readonly runs: number
  /** Worker result. */
  readonly result: WorkerSampleResult
  /** Peak process-tree RSS in bytes observed by the parent. */
  readonly peakTreeRssBytes: number | null
}

/** Inputs needed to assemble the report. */
export type ReportInput = {
  /** Host environment. */
  readonly host: HostEnvironment
  /** Engine metadata probes. */
  readonly engines: readonly EngineRecord[]
  /** Raw sample results in execution order. */
  readonly raw: readonly RawMeasurement[]
  /** Bottleneck pairs. */
  readonly pairs: readonly BottleneckPair[]
  /** Candidate comparison pairs. */
  readonly comparisons: readonly ComparisonPair[]
  /** Candidate reviews not tied to a measured comparison. */
  readonly notEvaluated: BenchmarkReport['notEvaluated']
  /** Optional fixed timestamp for tests. */
  readonly generatedAt?: string
}

/** Zero latency placeholder for a sample that failed before producing a timing. */
const EMPTY_LATENCY: LatencySummary = {
  runs: 0,
  minMs: 0,
  p50Ms: 0,
  p95Ms: 0,
  maxMs: 0,
  firstMs: 0,
}

/**
 * Build one measurement record.
 * @param raw - Parent-side raw result.
 * @returns Measurement record.
 */
function measurementRecord(raw: RawMeasurement): MeasurementRecord {
  const result = raw.result
  const latencyMs = result.timingsMs.length === 0 ? EMPTY_LATENCY : summarizeLatency(result.timingsMs)
  const treeMiB = bytesToMiB(raw.peakTreeRssBytes)
  const workerMiB = bytesToMiB(result.workerPeakRssBytes)
  let peakMemoryMiB: number | null
  if (treeMiB !== null) {
    peakMemoryMiB = workerMiB === null ? treeMiB : Math.max(treeMiB, workerMiB)
  } else {
    peakMemoryMiB = workerMiB
  }
  return {
    sample: raw.sample.id,
    engine: raw.sample.engine,
    scenario: raw.sample.scenario,
    variant: raw.sample.variant,
    runs: raw.result.timingsMs.length,
    timingsMs: result.timingsMs,
    latencyMs,
    peakMemoryMiB,
    workerPeakMemoryMiB: workerMiB,
    ...(result.warmupMs === undefined ? {} : { warmupMs: result.warmupMs }),
    correct: result.correct,
    checks: result.checks,
    ...(result.details === undefined ? {} : { details: result.details }),
    ...(result.error === undefined ? {} : { error: result.error }),
  }
}

/**
 * Return the P95 of a completed measurement, or null when it has no timing.
 * @param record - Measurement lookup.
 * @returns P95 in milliseconds or null.
 */
function p95Of(record: MeasurementRecord | undefined): number | null {
  if (record === undefined || record.runs === 0) return null
  return record.latencyMs.p95Ms
}

/**
 * Evaluate one bottleneck pair against its measurements.
 * @param pair - Pair definition.
 * @param bySample - Measurements keyed by sample id.
 * @returns Bottleneck record.
 */
function bottleneckRecord(pair: BottleneckPair, bySample: ReadonlyMap<string, MeasurementRecord>): BottleneckRecord {
  const normal = bySample.get(pair.normalSample)
  const stress = bySample.get(pair.stressSample)
  const evaluation = evaluateBottleneck(p95Of(normal), p95Of(stress))
  const bothCorrect = normal?.correct === true && stress?.correct === true
  const reproduced = evaluation.reproduced && bothCorrect
  const correctnessNote = evaluation.reproduced && !bothCorrect
    ? '测量未同时通过正确性检查，不能判定为已复现瓶颈'
    : undefined
  const notes = [pair.note, evaluation.note, correctnessNote].filter((value): value is string => value !== undefined)
  return {
    id: pair.id,
    engine: pair.engine,
    normalSample: pair.normalSample,
    stressSample: pair.stressSample,
    criteria: BOTTLENECK_CRITERIA,
    normalP95Ms: p95Of(normal),
    stressP95Ms: p95Of(stress),
    ratio: evaluation.ratio === null ? null : Number(evaluation.ratio.toFixed(2)),
    reproduced,
    ...(notes.length === 0 ? {} : { note: notes.join(' ') }),
  }
}

/**
 * Evaluate one candidate comparison against its measurements.
 * @param pair - Comparison definition.
 * @param bySample - Measurements keyed by sample id.
 * @returns Comparison record.
 */
function comparisonRecord(pair: ComparisonPair, bySample: ReadonlyMap<string, MeasurementRecord>): ComparisonRecord {
  const baseline = bySample.get(pair.baselineSample)
  const candidate = bySample.get(pair.candidateSample)
  const latency = compareLatency(p95Of(baseline), p95Of(candidate))
  const bothCorrect = baseline?.correct === true && candidate?.correct === true
  return {
    id: pair.id,
    changedComponent: pair.changedComponent,
    baselineSample: pair.baselineSample,
    candidateSample: pair.candidateSample,
    baselineP95Ms: p95Of(baseline),
    candidateP95Ms: p95Of(candidate),
    ratio: latency.ratio === null ? null : Number(latency.ratio.toFixed(2)),
    changePct: latency.changePct === null ? null : Number(latency.changePct.toFixed(1)),
    bothCorrect,
    decision: bothCorrect ? pair.decision : 'not-assessed',
    rationale: bothCorrect
      ? pair.rationale
      : `${pair.rationale}（本次测量未同时通过正确性检查，结论未评估）`,
  }
}

/**
 * Assemble the complete benchmark report from raw measurements.
 * @param input - Host, engines, raw results, pairs, and reviews.
 * @returns Report ready for JSON or Markdown.
 */
export function assembleReport(input: ReportInput): BenchmarkReport {
  const measurements = input.raw.map(measurementRecord)
  const bySample = new Map(measurements.map(record => [record.sample, record]))
  const bottlenecks = input.pairs.map(pair => bottleneckRecord(pair, bySample))
  const reproducedIds = new Set(bottlenecks.filter(record => record.reproduced).map(record => record.id))
  return {
    schemaVersion: 1,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    host: {
      platform: input.host.platform,
      arch: input.host.arch,
      release: input.host.release,
      node: input.host.node,
    },
    measurements,
    bottlenecks,
    comparisons: input.comparisons.map(pair => comparisonRecord(pair, bySample)),
    engines: [...input.engines],
    notEvaluated: input.notEvaluated.filter(entry => !reproducedIds.has(entry.bottleneck)),
  }
}

/**
 * Format a latency value for Markdown tables.
 * @param value - Milliseconds or null.
 * @returns Display text.
 */
function ms(value: number | null): string {
  if (value === null) return 'n/a'
  if (value >= 100) return value.toFixed(0)
  if (value >= 10) return value.toFixed(1)
  return value.toFixed(2)
}

/**
 * Format MiB.
 * @param value - Value or null.
 * @returns Display text.
 */
function mib(value: number | null): string {
  return value === null ? 'n/a' : value.toFixed(1)
}

/**
 * Render a scalar check map compactly.
 * @param checks - Check entries.
 * @returns Comma-separated key=value text.
 */
function checkSummary(checks: Readonly<Record<string, CheckValue>>): string {
  return Object.entries(checks)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join('; ')
}

/**
 * Render the measurements table.
 * @param report - Report.
 * @returns Markdown section.
 */
function renderMeasurements(report: BenchmarkReport): string {
  const lines = [
    '## Measurements',
    '',
    '| Sample | Engine | Scenario | Variant | Runs | P50 ms | P95 ms | Peak MiB | Correct |',
    '| --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- |',
  ]
  for (const measurement of report.measurements) {
    const checkError = typeof measurement.checks['error'] === 'string' ? measurement.checks['error'] : undefined
    const failure = measurement.error ?? checkError
    let correctness = 'yes'
    if (!measurement.correct) {
      const failureSuffix = failure === undefined ? '' : ` (${failure})`
      correctness = `no${failureSuffix}`
    }
    const cells = [
      measurement.sample,
      measurement.engine,
      measurement.scenario,
      measurement.variant,
      String(measurement.runs),
      ms(measurement.runs === 0 ? null : measurement.latencyMs.p50Ms),
      ms(measurement.runs === 0 ? null : measurement.latencyMs.p95Ms),
      mib(measurement.peakMemoryMiB),
      correctness,
    ]
    lines.push(`| ${cells.join(' | ')} |`)
  }
  lines.push(
    '',
    'Timing boundary: one measured call includes the production operation plus its result validation; fixture construction, engine discovery, and output hashing of inputs happen before the measured loop. Peak memory is the larger of the parent-side process-tree RSS sample and the worker-reported peak RSS.',
  )
  return lines.join('\n')
}

/**
 * Render the bottleneck table.
 * @param report - Report.
 * @returns Markdown section.
 */
function renderBottlenecks(report: BenchmarkReport): string {
  const lines = [
    '## Bottlenecks',
    '',
    'Reproduction requires stress P95 ≥ 250 ms and stress/normal P95 ratio ≥ 3.',
    '',
    '| Pair | Engine | Normal P95 ms | Stress P95 ms | Ratio | Reproduced | Note |',
    '| --- | --- | ---: | ---: | ---: | --- | --- |',
  ]
  for (const bottleneck of report.bottlenecks) {
    const cells = [
      bottleneck.id,
      bottleneck.engine,
      ms(bottleneck.normalP95Ms),
      ms(bottleneck.stressP95Ms),
      bottleneck.ratio === null ? 'n/a' : bottleneck.ratio.toFixed(2),
      bottleneck.reproduced ? 'yes' : 'no',
      (bottleneck.note ?? '').replaceAll('|', '\\|'),
    ]
    lines.push(`| ${cells.join(' | ')} |`)
  }
  return lines.join('\n')
}

/**
 * Render the comparisons table.
 * @param report - Report.
 * @returns Markdown section.
 */
function renderComparisons(report: BenchmarkReport): string {
  const lines = [
    '## Single-component comparisons',
    '',
    '| Comparison | Changed component | Baseline P95 ms | Candidate P95 ms | Change | Both correct | Decision |',
    '| --- | --- | ---: | ---: | ---: | --- | --- |',
  ]
  for (const comparison of report.comparisons) {
    const cells = [
      comparison.id,
      comparison.changedComponent.replaceAll('|', '\\|'),
      ms(comparison.baselineP95Ms),
      ms(comparison.candidateP95Ms),
      comparison.changePct === null ? 'n/a' : `${comparison.changePct.toFixed(1)}%`,
      comparison.bothCorrect ? 'yes' : 'no',
      comparison.decision,
    ]
    lines.push(`| ${cells.join(' | ')} |`)
  }
  for (const comparison of report.comparisons) {
    lines.push('', `- **${comparison.id}**: ${comparison.rationale}`)
  }
  return lines.join('\n')
}

/**
 * Render the engine metadata table.
 * @param report - Report.
 * @returns Markdown section.
 */
function renderEngines(report: BenchmarkReport): string {
  const lines = [
    '## Engines, licenses, platform support, and fallbacks',
    '',
    '| Engine | Host version | License | Platforms | Install MiB | Fallback |',
    '| --- | --- | --- | --- | ---: | --- |',
  ]
  for (const engine of report.engines) {
    const cells = [
      engine.name,
      engine.hostVersion,
      engine.license.replaceAll('|', '\\|'),
      engine.platforms.join(', '),
      mib(bytesToMiB(engine.installBytes)),
      engine.fallback.replaceAll('|', '\\|'),
    ]
    lines.push(`| ${cells.join(' | ')} |`)
  }
  const components = report.engines.flatMap(engine => engine.components ?? [])
  if (components.length > 0) {
    lines.push('', '| Component | Version | License | Size MiB |', '| --- | --- | --- | ---: |')
    for (const component of components) {
      lines.push(`| ${component.name} | ${component.version} | ${component.license.replaceAll('|', '\\|')} | ${mib(bytesToMiB(component.bytes))} |`)
    }
  }
  return lines.join('\n')
}

/**
 * Render the accuracy and non-evaluated candidate sections.
 * @param report - Report.
 * @returns Markdown section.
 */
function renderAccuracyAndReviews(report: BenchmarkReport): string {
  const lines = ['## Accuracy and candidate reviews', '']
  const accuracy = report.measurements.filter(measurement => measurement.variant === 'accuracy')
  for (const measurement of accuracy) {
    lines.push(`- **${measurement.sample}** (${measurement.engine}): ${checkSummary(measurement.checks)}`)
  }
  if (accuracy.length === 0) lines.push('- No accuracy measurement was recorded on this host.')
  lines.push('')
  for (const review of report.notEvaluated) {
    lines.push(`- **${review.candidate}** (${review.bottleneck}): ${review.reason}`)
  }
  return lines.join('\n')
}

/**
 * Render the complete report as Markdown.
 * @param report - Report to render.
 * @returns Markdown text.
 */
export function renderMarkdown(report: BenchmarkReport): string {
  const reproduced = report.bottlenecks.filter(item => item.reproduced).map(item => item.id)
  const summary = [
    '# Patent figure engine benchmark',
    '',
    `Host: ${report.host.platform}/${report.host.arch} (${report.host.release}), Node ${report.host.node}. Generated ${report.generatedAt}.`,
    '',
    `Reproduced bottlenecks: ${reproduced.length === 0 ? 'none' : reproduced.join(', ')}.`,
    '',
    renderMeasurements(report),
    '',
    renderBottlenecks(report),
    '',
    renderComparisons(report),
    '',
    renderEngines(report),
    '',
    renderAccuracyAndReviews(report),
    '',
  ]
  return summary.join('\n')
}

/** Expose the runner type so callers can type custom samples in tests. */
export type { SampleRunner }
