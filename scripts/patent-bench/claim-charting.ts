/**
 * Claim Charting Bench scorer.
 *
 * Implements the three metrics defined in PatentAgentBench appendix D.6:
 *
 * - SP-F1: one-to-one matching of predicted technical features against the
 *   annotated `target_feature` items, scored as a per-case F1.
 * - CP-F1: one-to-one matching of predicted feature-plus-evidence items against
 *   the annotated comparison items, scored as a per-case F1.
 * - PB-AC: accuracy of the predicted disclosure judgment against annotations
 *   labeled 0 or 1; annotations carrying -1 or 2 are outside the binary metric.
 *
 * Case scores are averaged over scored cases and reported on a 0-100 scale.
 * Failed or missing predictions score 0 unless `--allow-partial` is set.
 *
 * The published benchmark does not release its reference matcher. `--matcher
 * exact` (the default) requires normalized string equality; `--matcher token`
 * uses token-overlap similarity and needs an explicit `--threshold`, because
 * any value would otherwise be an unfounded choice.
 *
 * @module patent-bench/claim-charting
 */

import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { emitReport, isRecord, readJsonl, runCli } from './shared.ts'

/** One annotated feature from `feature_res`. */
export type AnnotatedFeature = {
  readonly claim_num: string
  readonly target_feature: string
  readonly compare_feature: string
  readonly is_public: number
}

/** One Claim Charting Bench record. */
export type ClaimChartingRecord = {
  readonly data_id: string
  readonly lang?: string
  readonly claim: string
  readonly target_paragraph: string
  readonly compare_paragraph: string
  readonly feature_res: readonly AnnotatedFeature[]
}

/** One predicted feature. */
export type PredictedFeature = {
  readonly claim_num?: string
  readonly target_feature: string
  readonly compare_feature?: string
  readonly is_public?: number
}

/** Predictions keyed by `data_id`. */
export type ClaimChartingPredictions = Readonly<Record<string, readonly PredictedFeature[]>>

/** Text matcher used for one-to-one alignment. */
export type Matcher = {
  readonly mode: 'exact' | 'token'
  readonly threshold: number
}

/** Per-case metric values, each in [0, 1]; `null` means not applicable. */
export type CaseScores = {
  readonly spF1: number
  readonly cpF1: number
  readonly pbAccuracy: number | null
}

/** Scored output for the whole run. */
export type ClaimChartingReport = {
  readonly datasetFile: string
  readonly resultsFile: string
  readonly matcher: Matcher
  readonly scoringMode: 'strict' | 'partial'
  readonly samplesInDataset: number
  readonly samplesScored: number
  readonly samplesMissing: number
  readonly metrics: readonly { readonly name: string; readonly value: number }[]
}

/** Normalize text for matching: full-width forms folded, lower-case, punctuation as spaces. */
function normalizeText(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** Normalize a claim number to its digit run so `claim_1`, `Claim 1`, and `1` agree. */
function normalizeClaim(claim: string): string {
  const digits = claim.replace(/\D+/g, '')
  return digits === '' ? normalizeText(claim) : digits
}

/** Tokenize for the token matcher: Latin words plus CJK character bigrams. */
function tokenize(text: string): string[] {
  const out: string[] = []
  for (const word of normalizeText(text).split(' ')) {
    if (word === '') continue
    if (!/[㐀-鿿]/.test(word)) {
      out.push(word)
      continue
    }
    const points = Array.from(word)
    if (points.length === 1) out.push(points[0] ?? '')
    for (let index = 0; index + 1 < points.length; index += 1) {
      out.push(`${points[index]}${points[index + 1]}`)
    }
  }
  return out
}

/** Dice similarity over token sets. */
function diceSimilarity(left: string, right: string): number {
  const a = new Set(tokenize(left))
  const b = new Set(tokenize(right))
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const token of a) {
    if (b.has(token)) shared += 1
  }
  return (2 * shared) / (a.size + b.size)
}

function similarity(matcher: Matcher, left: string, right: string): number {
  if (matcher.mode === 'exact') return normalizeText(left) === normalizeText(right) ? 1 : 0
  return diceSimilarity(left, right)
}

/** Greedy one-to-one alignment over candidate pairs above the threshold. */
function align(
  predictedCount: number,
  annotatedCount: number,
  score: (predictedIndex: number, annotatedIndex: number) => number,
  threshold: number,
): [number, number][] {
  const candidates: { predicted: number; annotated: number; score: number }[] = []
  for (let predicted = 0; predicted < predictedCount; predicted += 1) {
    for (let annotated = 0; annotated < annotatedCount; annotated += 1) {
      const value = score(predicted, annotated)
      if (value >= threshold) candidates.push({ predicted, annotated, score: value })
    }
  }
  candidates.sort((left, right) => right.score - left.score || left.predicted - right.predicted || left.annotated - right.annotated)
  const usedPredicted = new Set<number>()
  const usedAnnotated = new Set<number>()
  const pairs: [number, number][] = []
  for (const candidate of candidates) {
    if (usedPredicted.has(candidate.predicted) || usedAnnotated.has(candidate.annotated)) continue
    usedPredicted.add(candidate.predicted)
    usedAnnotated.add(candidate.annotated)
    pairs.push([candidate.predicted, candidate.annotated])
  }
  return pairs
}

/** Per-case F1; precision and recall are 0 when their denominator is 0. */
function f1(tp: number, fp: number, fn: number): number {
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp)
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn)
  if (precision + recall === 0) return 0
  return (2 * precision * recall) / (precision + recall)
}

/**
 * Score one case.
 * @param record - Annotated case.
 * @param predicted - Predicted features; an empty list scores 0.
 * @param matcher - Text matcher and threshold.
 * @returns SP-F1, CP-F1, and PB-AC for the case.
 */
export function scoreCase(
  record: ClaimChartingRecord,
  predicted: readonly PredictedFeature[],
  matcher: Matcher,
): CaseScores {
  const annotated = record.feature_res
  const spPairs = align(
    predicted.length,
    annotated.length,
    (p, a) => {
      const item = predicted[p]
      const target = annotated[a]
      if (item === undefined || target === undefined) return 0
      if (item.claim_num !== undefined && normalizeClaim(item.claim_num) !== normalizeClaim(target.claim_num)) return 0
      return similarity(matcher, item.target_feature, target.target_feature)
    },
    matcher.threshold,
  )
  const spF1 = f1(spPairs.length, predicted.length - spPairs.length, annotated.length - spPairs.length)

  const evidencePredicted = predicted.filter(item => typeof item.compare_feature === 'string' && item.compare_feature !== '')
  const cpPairs = align(
    evidencePredicted.length,
    annotated.length,
    (p, a) => {
      const item = evidencePredicted[p]
      const target = annotated[a]
      if (item === undefined || target === undefined) return 0
      if (item.claim_num !== undefined && normalizeClaim(item.claim_num) !== normalizeClaim(target.claim_num)) return 0
      const compare = item.compare_feature ?? ''
      return (similarity(matcher, item.target_feature, target.target_feature) + similarity(matcher, compare, target.compare_feature)) / 2
    },
    matcher.threshold,
  )
  const cpF1 = f1(cpPairs.length, evidencePredicted.length - cpPairs.length, annotated.length - cpPairs.length)

  const predictedByAnnotated = new Map<number, number>()
  for (const [p, a] of spPairs) predictedByAnnotated.set(a, p)
  let judged = 0
  let correct = 0
  for (const [index, target] of annotated.entries()) {
    if (target.is_public !== 0 && target.is_public !== 1) continue
    judged += 1
    const predictedIndex = predictedByAnnotated.get(index)
    if (predictedIndex === undefined) continue
    const item = predicted[predictedIndex]
    if (item !== undefined && item.is_public === target.is_public) correct += 1
  }
  const pbAccuracy = judged === 0 ? null : correct / judged

  return { spF1, cpF1, pbAccuracy }
}

/** Read and validate a Claim Charting Bench JSONL file. */
function loadRecords(file: string): ClaimChartingRecord[] {
  return readJsonl(file).map((value, index) => {
    const record = asRecord(value, file, index)
    const dataId = record['data_id']
    if (typeof dataId !== 'string' && typeof dataId !== 'number') fail(file, index, 'data_id must be a string or number')
    const features = record['feature_res']
    if (!Array.isArray(features)) fail(file, index, 'feature_res must be an array')
    return {
      data_id: String(dataId),
      claim: typeof record['claim'] === 'string' ? record['claim'] : '',
      target_paragraph: typeof record['target_paragraph'] === 'string' ? record['target_paragraph'] : '',
      compare_paragraph: typeof record['compare_paragraph'] === 'string' ? record['compare_paragraph'] : '',
      feature_res: features.map((item, featureIndex) => {
        const feature = asRecord(item, file, index)
        return {
          claim_num: requireString(feature, 'claim_num', file, index, featureIndex),
          target_feature: requireString(feature, 'target_feature', file, index, featureIndex),
          compare_feature: requireString(feature, 'compare_feature', file, index, featureIndex),
          is_public: typeof feature['is_public'] === 'number' ? feature['is_public'] : Number.NaN,
        }
      }),
    }
  })
}

/** Read and validate predictions. */
function loadPredictions(file: string): ClaimChartingPredictions {
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
  if (!isRecord(parsed)) {
    throw new Error(`${file}: top-level value must be an object keyed by data_id`)
  }
  const out: Record<string, readonly PredictedFeature[]> = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (!Array.isArray(value)) throw new Error(`${file}: id=${key} must map to an array of features`)
    out[key] = value.map((item, index) => {
      const record = asRecord(item, file, index)
      const target = record['target_feature']
      if (typeof target !== 'string' || target === '') {
        throw new Error(`${file}: id=${key}[${index}].target_feature must be a non-empty string`)
      }
      const feature: {
        target_feature: string
        claim_num?: string
        compare_feature?: string
        is_public?: number
      } = { target_feature: target }
      if (typeof record['claim_num'] === 'string') feature.claim_num = record['claim_num']
      if (typeof record['compare_feature'] === 'string') feature.compare_feature = record['compare_feature']
      if (typeof record['is_public'] === 'number') feature.is_public = record['is_public']
      return feature
    })
  }
  return out
}

function asRecord(value: unknown, file: string, index: number): Record<string, unknown> {
  if (!isRecord(value)) fail(file, index, 'record must be a JSON object')
  return value
}

function requireString(
  record: Record<string, unknown>,
  field: string,
  file: string,
  index: number,
  featureIndex: number,
): string {
  const value = record[field]
  if (typeof value !== 'string') fail(file, index, `feature_res[${featureIndex}].${field} must be a string`)
  return value
}

function fail(file: string, index: number, message: string): never {
  throw new Error(`${file}:${index + 1}: ${message}`)
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

/** Render the report as Markdown. */
function renderMarkdown(report: ClaimChartingReport): string {
  const lines = [
    '# PatentBench — claim charting',
    '',
    `- Dataset: \`${report.datasetFile}\` (${report.samplesInDataset} cases)`,
    `- Results: \`${report.resultsFile}\``,
    `- Matcher: ${report.matcher.mode} (threshold ${report.matcher.threshold})`,
    `- Scoring: ${report.scoringMode === 'strict' ? 'strict' : 'partial (debug)'}`,
    `- Cases scored: ${report.samplesScored}`,
    `- Missing predictions: ${report.samplesMissing}${report.scoringMode === 'strict' ? ' (scored 0)' : ' (skipped)'}`,
    '',
    '| Metric | Value |',
    '| --- | ---: |',
  ]
  for (const metric of report.metrics) lines.push(`| ${metric.name} | ${metric.value.toFixed(2)} |`)
  return `${lines.join('\n')}\n`
}

/**
 * Score a Claim Charting Bench run.
 * @param records - Annotated cases.
 * @param predictions - Predicted features keyed by data id.
 * @param matcher - Text matcher and threshold.
 * @param strict - Score missing predictions as 0 instead of skipping them.
 * @returns Report with metrics on a 0-100 scale.
 */
export function evaluateClaimCharting(
  records: readonly ClaimChartingRecord[],
  predictions: ClaimChartingPredictions,
  matcher: Matcher,
  strict: boolean,
): Omit<ClaimChartingReport, 'datasetFile' | 'resultsFile' | 'matcher' | 'scoringMode'> {
  const sp: number[] = []
  const cp: number[] = []
  const pb: number[] = []
  let scored = 0
  let missing = 0
  for (const record of records) {
    let predicted = predictions[record.data_id]
    if (predicted === undefined) {
      missing += 1
      if (strict) predicted = []
      else continue
    }
    const scores = scoreCase(record, predicted, matcher)
    scored += 1
    sp.push(scores.spF1)
    cp.push(scores.cpF1)
    if (scores.pbAccuracy !== null) pb.push(scores.pbAccuracy)
  }
  return {
    samplesInDataset: records.length,
    samplesScored: scored,
    samplesMissing: missing,
    metrics: [
      { name: 'SP-F1', value: mean(sp) * 100 },
      { name: 'CP-F1', value: mean(cp) * 100 },
      { name: 'PB-AC', value: mean(pb) * 100 },
    ],
  }
}

const USAGE = `Score Claim Charting Bench predictions.

Usage:
  pnpm exec tsx scripts/patent-bench/claim-charting.ts --file <test.jsonl> --results <predictions.json> [options]

Options:
  --file <path>       Dataset JSONL (default .dsh-work/patent-bench/claim-charting/test.jsonl)
  --results <path>    JSON object { "<data_id>": [{ "claim_num", "target_feature", "compare_feature", "is_public" }, ...] }
  --matcher <mode>    exact (default) or token
  --threshold <n>     Similarity cutoff for --matcher token (required there)
  --allow-partial     Score only submitted cases (debug; not for reported numbers)
  --format <fmt>      markdown (default) or json
  --out <path>        Also write the JSON report here
  --help              Show this help
`

/** Parsed CLI options. */
type Options = {
  readonly file: string
  readonly results: string
  readonly matcher: Matcher
  readonly partial: boolean
  readonly format: 'markdown' | 'json'
  readonly out?: string
}

function parseArgs(argv: readonly string[]): Options | 'help' {
  let file = '.dsh-work/patent-bench/claim-charting/test.jsonl'
  let results: string | undefined
  let mode: 'exact' | 'token' = 'exact'
  let threshold: number | undefined
  let partial = false
  let format: 'markdown' | 'json' = 'markdown'
  let out: string | undefined
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help') return 'help'
    if (arg === '--allow-partial') {
      partial = true
      continue
    }
    const value = argv[index + 1]
    if (arg === '--file' || arg === '--results' || arg === '--matcher' || arg === '--threshold' || arg === '--format' || arg === '--out') {
      if (value === undefined) throw new Error(`${arg} requires a value`)
      index += 1
    }
    switch (arg) {
      case '--file':
        file = value ?? file
        break
      case '--results':
        results = value
        break
      case '--matcher':
        if (value !== 'exact' && value !== 'token') throw new Error('--matcher must be exact or token')
        mode = value
        break
      case '--threshold':
        threshold = Number(value)
        break
      case '--format':
        if (value !== 'markdown' && value !== 'json') throw new Error('--format must be markdown or json')
        format = value
        break
      case '--out':
        out = value
        break
      default:
        throw new Error(`Unknown argument: ${arg}\n\n${USAGE}`)
    }
  }
  if (results === undefined) throw new Error(`--results is required\n\n${USAGE}`)
  if (mode === 'token' && threshold === undefined) {
    throw new Error('--matcher token requires an explicit --threshold')
  }
  if (threshold !== undefined && (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1)) {
    throw new Error('--threshold must be in (0, 1]')
  }
  const matcher: Matcher = { mode, threshold: mode === 'exact' ? 1 : (threshold ?? 1) }
  const base: Options = { file, results, matcher, partial, format }
  return out === undefined ? base : { ...base, out }
}

function main(argv: readonly string[]): number {
  const options = parseArgs(argv)
  if (options === 'help') {
    process.stdout.write(USAGE)
    return 0
  }
  const records = loadRecords(options.file)
  const predictions = loadPredictions(options.results)
  const scored = evaluateClaimCharting(records, predictions, options.matcher, !options.partial)
  const report: ClaimChartingReport = {
    datasetFile: options.file,
    resultsFile: options.results,
    matcher: options.matcher,
    scoringMode: options.partial ? 'partial' : 'strict',
    ...scored,
  }
  emitReport(report, options.format, renderMarkdown(report), options.out)
  return 0
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) runCli(main)
