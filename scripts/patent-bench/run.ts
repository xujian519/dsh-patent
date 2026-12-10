/**
 * Score a PatentBench dataset against ranked retrieval results.
 *
 * The datasets are released under CC BY-NC 4.0 and are not stored in this
 * repository. Download one into the ignored `.dsh-work/patent-bench/<dataset>/`
 * directory, then pass `--results` with a JSON object mapping each sample id to
 * the ranked identifiers your system returned.
 *
 * Default scoring is strict, matching the leaderboard protocol: a sample with
 * no ranked result scores 0 for every applicable metric. `--allow-partial`
 * averages only over submitted samples and is for debugging.
 *
 * @module patent-bench/run
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { runCli } from './shared.ts'

import { DATASET_FILE, loadDataset, loadResults, sampleKey } from './dataset.ts'
import {
  ftoGroundTruth,
  hitRateAtK,
  invalidityScores,
  mean,
  noveltyGroundTruth,
  noveltyScores,
  presScore,
} from './metrics.ts'
import type { LoadedDataset, PatentBenchDatasetId, RankedResults } from './types.ts'

/** Default K cutoffs per dataset, as published with each benchmark. */
const DEFAULT_K: Readonly<Record<PatentBenchDatasetId, readonly number[]>> = {
  novelty: [1, 3, 5, 10, 20, 50, 100],
  fto: [200],
  invalidity: [5],
}

/** Default retrieval depth for the PRES metric. */
const DEFAULT_PRES_DEPTH = 200

/** One reported metric. */
export type MetricRow = {
  readonly name: string
  readonly value: number
  readonly kind: 'percent' | 'score'
}

/** Per-dataset evaluation outcome before it is rendered. */
export type Evaluation = {
  readonly metrics: readonly MetricRow[]
  readonly samplesScored: number
  readonly samplesSkippedNoGroundTruth: number
  readonly samplesMissingResults: number
}

/** Full report written as JSON or rendered as Markdown. */
type BenchmarkReport = Evaluation & {
  readonly dataset: PatentBenchDatasetId
  readonly datasetFile: string
  readonly resultsFile: string
  readonly scoringMode: 'strict' | 'partial'
  readonly groundTruthMode?: 'collapsed' | 'non-collapsed'
  readonly samplesInDataset: number
  readonly kValues: readonly number[]
  readonly presDepth?: number
}

/** Scoring inputs shared by every dataset evaluator. */
export type EvaluationOptions = {
  readonly kValues: readonly number[]
  readonly presDepth: number
  readonly collapsed: boolean
  readonly allowPartial: boolean
}

/** Parsed command-line options. */
type CliOptions = EvaluationOptions & {
  readonly dataset: PatentBenchDatasetId
  readonly file: string
  readonly results: string
  readonly format: 'markdown' | 'json'
  readonly out?: string
}

const USAGE = `Score a PatentBench dataset against ranked retrieval results.

Usage:
  pnpm exec tsx scripts/patent-bench/run.ts --dataset <id> --results <file> [options]

Datasets:
  novelty     top@K and recall@K over pn_x ∪ pn_family_x (K default 1,3,5,10,20,50,100)
  fto         hit rate@K and PRES@N over related_patent_detail[].apno (K/N default 200)
  invalidity  Hit/Recall@K and over the full list, split core/complete (K default 5)

Options:
  --data-dir <dir>     Directory holding test.jsonl (default .dsh-work/patent-bench/<dataset>)
  --file <path>        Dataset JSONL path; overrides --data-dir
  --results <path>     JSON object { "<sample id>": ["<id>", ...] } (required)
  --k <csv>            K cutoffs, e.g. 5,10,20 (defaults per dataset)
  --pres-depth <n>     PRES retrieval depth (fto only, default 200)
  --collapsed          Use family-expanded novelty ground truth
  --allow-partial      Average only submitted samples (debug; not for reported numbers)
  --format <fmt>       markdown (default) or json
  --out <path>         Also write the JSON report here
  --help               Show this help
`

/**
 * Score the novelty dataset.
 * @param dataset - Loaded novelty records.
 * @param results - Ranked results keyed by sample id.
 * @param options - Parsed CLI options.
 * @returns Evaluation outcome.
 */
export function evaluateNovelty(
  dataset: Extract<LoadedDataset, { id: 'novelty' }>,
  results: RankedResults,
  options: EvaluationOptions,
): Evaluation {
  const strict = !options.allowPartial
  const topTotals = new Map<number, number>()
  const recallTotals = new Map<number, number>()
  for (const k of options.kValues) {
    topTotals.set(k, 0)
    recallTotals.set(k, 0)
  }
  let scored = 0
  let skipped = 0
  let missing = 0
  for (const [index, record] of dataset.records.entries()) {
    const groundTruth = noveltyGroundTruth(record, options.collapsed)
    if (groundTruth.size === 0) {
      skipped += 1
      continue
    }
    let ranked = results[sampleKey('novelty', record, index)]
    if (ranked === undefined) {
      missing += 1
      if (!strict) continue
      ranked = []
    }
    const score = noveltyScores(groundTruth, ranked, options.kValues)
    scored += 1
    for (const k of options.kValues) {
      topTotals.set(k, (topTotals.get(k) ?? 0) + (score.topAtK[k] ?? 0))
      recallTotals.set(k, (recallTotals.get(k) ?? 0) + (score.recallAtK[k] ?? 0))
    }
  }
  const metrics: MetricRow[] = []
  for (const k of options.kValues) {
    metrics.push({ name: `top@${k}`, value: divide(topTotals.get(k), scored), kind: 'percent' })
    metrics.push({ name: `recall@${k}`, value: divide(recallTotals.get(k), scored), kind: 'percent' })
  }
  return { metrics, samplesScored: scored, samplesSkippedNoGroundTruth: skipped, samplesMissingResults: missing }
}

/**
 * Score the FTO dataset.
 * @param dataset - Loaded FTO records.
 * @param results - Ranked results keyed by sample id.
 * @param options - Parsed CLI options.
 * @returns Evaluation outcome.
 */
export function evaluateFto(
  dataset: Extract<LoadedDataset, { id: 'fto' }>,
  results: RankedResults,
  options: EvaluationOptions,
): Evaluation {
  const strict = !options.allowPartial
  const k = options.kValues[0] ?? 200
  let scored = 0
  let skipped = 0
  let missing = 0
  const hits: number[] = []
  const presScores: number[] = []
  for (const [index, record] of dataset.records.entries()) {
    let ranked = results[sampleKey('fto', record, index)]
    if (ranked === undefined) {
      missing += 1
      if (!strict) continue
      ranked = []
    }
    const targets = ftoGroundTruth(record)
    const hit = hitRateAtK(targets, ranked, k)
    if (hit === null) {
      skipped += 1
      continue
    }
    scored += 1
    hits.push(hit)
    const pres = presScore(targets, ranked, options.presDepth)
    if (pres !== null) presScores.push(pres)
  }
  return {
    metrics: [
      { name: `hit rate@${k}`, value: mean(hits), kind: 'percent' },
      { name: `PRES@${options.presDepth}`, value: mean(presScores), kind: 'score' },
    ],
    samplesScored: scored,
    samplesSkippedNoGroundTruth: skipped,
    samplesMissingResults: missing,
  }
}

/**
 * Score the invalidity dataset.
 * @param dataset - Loaded invalidity records.
 * @param results - Ranked results keyed by sample id.
 * @param options - Parsed CLI options.
 * @returns Evaluation outcome.
 */
export function evaluateInvalidity(
  dataset: Extract<LoadedDataset, { id: 'invalidity' }>,
  results: RankedResults,
  options: EvaluationOptions,
): Evaluation {
  const strict = !options.allowPartial
  const k = options.kValues[0] ?? 5
  let scored = 0
  let coreScored = 0
  let skipped = 0
  let missing = 0
  const coreHitAtK: number[] = []
  const coreRecallAtK: number[] = []
  const coreHitFull: number[] = []
  const coreRecallFull: number[] = []
  const completeHitAtK: number[] = []
  const completeRecallAtK: number[] = []
  const completeHitFull: number[] = []
  const completeRecallFull: number[] = []
  for (const [index, record] of dataset.records.entries()) {
    if ((record.invalid_evidence_patent ?? []).length === 0) {
      skipped += 1
      continue
    }
    let ranked = results[sampleKey('invalidity', record, index)]
    if (ranked === undefined) {
      missing += 1
      if (!strict) continue
      ranked = []
    }
    const atK = invalidityScores(record, ranked, k)
    const full = invalidityScores(record, ranked)
    scored += 1
    completeHitAtK.push(atK.complete.hit)
    completeRecallAtK.push(atK.complete.recall)
    completeHitFull.push(full.complete.hit)
    completeRecallFull.push(full.complete.recall)
    if (atK.core !== null && full.core !== null) {
      coreScored += 1
      coreHitAtK.push(atK.core.hit)
      coreRecallAtK.push(atK.core.recall)
      coreHitFull.push(full.core.hit)
      coreRecallFull.push(full.core.recall)
    }
  }
  return {
    metrics: [
      { name: `core hit@${k}`, value: mean(coreHitAtK), kind: 'percent' },
      { name: `core recall@${k}`, value: mean(coreRecallAtK), kind: 'percent' },
      { name: 'core hit@full', value: mean(coreHitFull), kind: 'percent' },
      { name: 'core recall@full', value: mean(coreRecallFull), kind: 'percent' },
      { name: `complete hit@${k}`, value: mean(completeHitAtK), kind: 'percent' },
      { name: `complete recall@${k}`, value: mean(completeRecallAtK), kind: 'percent' },
      { name: 'complete hit@full', value: mean(completeHitFull), kind: 'percent' },
      { name: 'complete recall@full', value: mean(completeRecallFull), kind: 'percent' },
    ],
    samplesScored: scored,
    samplesSkippedNoGroundTruth: skipped,
    samplesMissingResults: missing,
  }
}

/**
 * Render one metric value for the Markdown report.
 * @param metric - Metric to render.
 * @returns Percent or score text.
 */
function formatMetric(metric: MetricRow): string {
  if (metric.kind === 'percent') return `${(metric.value * 100).toFixed(2)}%`
  return metric.value.toFixed(3)
}

/**
 * Render the whole report as Markdown.
 * @param report - Evaluation report.
 * @returns Markdown document.
 */
function renderMarkdown(report: BenchmarkReport): string {
  const lines: string[] = []
  lines.push(`# PatentBench — ${report.dataset}`)
  lines.push('')
  lines.push(`- Dataset: \`${report.datasetFile}\` (${report.samplesInDataset} samples)`)
  lines.push(`- Results: \`${report.resultsFile}\``)
  lines.push(`- Scoring: ${report.scoringMode === 'strict' ? 'strict (leaderboard)' : 'partial (debug)'}`)
  if (report.groundTruthMode !== undefined) lines.push(`- Ground truth: ${report.groundTruthMode}`)
  lines.push(`- Samples scored: ${report.samplesScored}`)
  lines.push(`- Skipped (no ground truth): ${report.samplesSkippedNoGroundTruth}`)
  const missingSuffix = report.scoringMode === 'strict' ? ' (scored 0)' : ' (skipped)'
  lines.push(`- Missing results: ${report.samplesMissingResults}${missingSuffix}`)
  lines.push('')
  lines.push('| Metric | Value |')
  lines.push('| --- | ---: |')
  for (const metric of report.metrics) {
    lines.push(`| ${metric.name} | ${formatMetric(metric)} |`)
  }
  return `${lines.join('\n')}\n`
}

/**
 * Render the report as JSON.
 * @param report - Evaluation report.
 * @returns Pretty-printed JSON text.
 */
function renderJson(report: BenchmarkReport): string {
  const metrics: Record<string, number> = {}
  for (const metric of report.metrics) metrics[metric.name] = metric.value
  return `${JSON.stringify({ ...report, metrics }, null, 2)}\n`
}

function divide(total: number | undefined, count: number): number {
  if (count === 0 || total === undefined) return 0
  return total / count
}

function fail(message: string): never {
  throw new Error(message)
}

function nextValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1]
  if (value === undefined) fail(`${flag} requires a value`)
  return value
}

function parseK(raw: string | undefined, dataset: PatentBenchDatasetId): readonly number[] {
  if (raw === undefined) return DEFAULT_K[dataset]
  const values = raw.split(',').map(part => Number(part.trim()))
  if (values.length === 0 || values.some(value => !Number.isInteger(value) || value <= 0)) {
    fail('--k must list positive integers, e.g. 5,10,20')
  }
  return values
}

function parseArgs(argv: readonly string[]): CliOptions | 'help' {
  let datasetRaw: string | undefined
  let file: string | undefined
  let dataDir: string | undefined
  let results: string | undefined
  let kRaw: string | undefined
  let presDepth = DEFAULT_PRES_DEPTH
  let collapsed = false
  let allowPartial = false
  let format: 'markdown' | 'json' = 'markdown'
  let out: string | undefined
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === undefined) continue
    switch (arg) {
      case '--help':
        return 'help'
      case '--dataset':
        datasetRaw = nextValue(argv, index, '--dataset')
        index += 1
        break
      case '--file':
        file = nextValue(argv, index, '--file')
        index += 1
        break
      case '--data-dir':
        dataDir = nextValue(argv, index, '--data-dir')
        index += 1
        break
      case '--results':
        results = nextValue(argv, index, '--results')
        index += 1
        break
      case '--k':
        kRaw = nextValue(argv, index, '--k')
        index += 1
        break
      case '--pres-depth': {
        const raw = nextValue(argv, index, '--pres-depth')
        index += 1
        const parsed = Number(raw)
        if (!Number.isInteger(parsed) || parsed <= 0) fail('--pres-depth must be a positive integer')
        presDepth = parsed
        break
      }
      case '--collapsed':
        collapsed = true
        break
      case '--allow-partial':
        allowPartial = true
        break
      case '--format': {
        const raw = nextValue(argv, index, '--format')
        index += 1
        if (raw !== 'markdown' && raw !== 'json') fail('--format must be markdown or json')
        format = raw
        break
      }
      case '--out':
        out = nextValue(argv, index, '--out')
        index += 1
        break
      default:
        fail(`Unknown argument: ${arg}\n\n${USAGE}`)
    }
  }
  if (datasetRaw !== 'novelty' && datasetRaw !== 'fto' && datasetRaw !== 'invalidity') {
    fail(`--dataset must be novelty, fto, or invalidity\n\n${USAGE}`)
  }
  if (results === undefined) fail(`--results is required\n\n${USAGE}`)
  const dataset = datasetRaw
  if (dataset !== 'novelty' && collapsed) fail('--collapsed only applies to the novelty dataset')
  const resolvedFile = file ?? join(dataDir ?? join('.dsh-work', 'patent-bench', dataset), DATASET_FILE)
  const kValues = parseK(kRaw, dataset)
  if (dataset !== 'novelty' && kValues.length > 1) {
    fail(`${dataset} reports a single cutoff; pass one --k value`)
  }
  const options: CliOptions = {
    dataset,
    file: resolvedFile,
    results,
    kValues,
    presDepth,
    collapsed,
    allowPartial,
    format,
  }
  if (out === undefined) return options
  return { ...options, out }
}

/**
 * Run the scorer.
 * @param argv - Arguments after the script path.
 * @returns Process exit code.
 */
function main(argv: readonly string[]): number {
  const options = parseArgs(argv)
  if (options === 'help') {
    process.stdout.write(USAGE)
    return 0
  }
  const dataset = loadDataset(options.dataset, options.file)
  const results = loadResults(options.results)
  let evaluation: Evaluation
  let groundTruthMode: BenchmarkReport['groundTruthMode']
  if (dataset.id === 'novelty') {
    evaluation = evaluateNovelty(dataset, results, options)
    groundTruthMode = options.collapsed ? 'collapsed' : 'non-collapsed'
  } else if (dataset.id === 'fto') {
    evaluation = evaluateFto(dataset, results, options)
  } else {
    evaluation = evaluateInvalidity(dataset, results, options)
  }
  const report: BenchmarkReport = {
    ...evaluation,
    dataset: options.dataset,
    datasetFile: options.file,
    resultsFile: options.results,
    scoringMode: options.allowPartial ? 'partial' : 'strict',
    samplesInDataset: dataset.records.length,
    kValues: options.kValues,
    ...(options.dataset === 'fto' ? { presDepth: options.presDepth } : {}),
    ...(groundTruthMode === undefined ? {} : { groundTruthMode }),
  }
  process.stdout.write(options.format === 'json' ? renderJson(report) : renderMarkdown(report))
  if (options.out !== undefined) {
    mkdirSync(dirname(options.out), { recursive: true })
    writeFileSync(options.out, renderJson(report))
    process.stderr.write(`JSON report written to: ${options.out}\n`)
  }
  return 0
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) runCli(main)
