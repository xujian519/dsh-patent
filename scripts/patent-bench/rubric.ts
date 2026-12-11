/**
 * Rubric aggregation for the Patent Drafting and Office Action Response benches.
 *
 * Implements the aggregation each suite defines, taking judge scores as input:
 *
 * - Drafting (appendix D.7, Eq. 18): `100 × Σ w·u / Σ w` over the applicable
 *   general and case-specific criteria, using each criterion's published weight.
 * - OAR (appendix D.8, Eq. 19): criteria carry a published `weight_group`; the
 *   base pools are 25% foundation, 20% amendment, and 55% argument. A pool with
 *   no applicable criterion redistributes its budget proportionally. Argument
 *   weight splits equally across applicable objection types, then equally across
 *   the type's applicable criteria, because the release publishes no finer
 *   weights.
 *
 * A criterion is not applicable when its score is `null`. Every criterion must
 * appear in the scores entry: a missing key means the case was not scored, and
 * an unscored case counts as not passing, as Eq. 21 requires.
 *
 * @module patent-bench/rubric
 */

import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { emitReport, isRecord, loadOarRecords, readJsonl, runCli } from './shared.ts'

/** Allowed judge score. */
export type RubricScore = 0 | 0.5 | 1

/** Scores for one case: criterion key to a score, or null when not applicable. */
export type CaseScores = Readonly<Record<string, RubricScore | null>>

/** Scores for a run, keyed by case id. */
export type ScoresFile = Readonly<Record<string, CaseScores>>

/** One draft criterion with its published weight. */
export type DraftCriterion = { readonly name: string; readonly weight: number }

/** One OAR criterion with its published weight pool. */
export type OarCriterion = {
  readonly metricId: string
  readonly group: 'foundation' | 'amendment' | 'argument'
}

/** Outcome for one case. */
export type CaseOutcome = {
  readonly caseId: string
  /** Quality on the 0-100 scale, or null when the case could not be scored. */
  readonly quality: number | null
  readonly reason?: string
}

/** Report produced by a run. */
export type RubricReport = {
  readonly dataset: 'drafting' | 'oar'
  readonly datasetFile: string
  readonly scoresFile: string
  readonly threshold?: number
  readonly samplesInDataset: number
  readonly samplesScored: number
  readonly samplesUnscored: string[]
  readonly metrics: readonly { readonly name: string; readonly value: number }[]
}

/** Base pools from appendix D.8. */
const OAR_POOLS: Readonly<Record<OarCriterion['group'], number>> = {
  foundation: 0.25,
  amendment: 0.2,
  argument: 0.55,
}

/**
 * Score one drafting case with Eq. 18.
 * @param criteria - Applicable general and case-specific criteria with weights.
 * @param scores - Judge scores keyed by rubric name.
 * @returns Quality on 0-100, or null with a reason when the case cannot be scored.
 */
export function scoreDraftingCase(
  criteria: readonly DraftCriterion[],
  scores: CaseScores,
): { quality: number | null; reason?: string } {
  let weightSum = 0
  let weightedSum = 0
  for (const criterion of criteria) {
    if (!(criterion.name in scores)) return { quality: null, reason: `missing score for ${criterion.name}` }
    const score = scores[criterion.name]
    if (score === null || score === undefined) continue
    weightSum += criterion.weight
    weightedSum += criterion.weight * score
  }
  if (weightSum === 0) return { quality: null, reason: 'no applicable criteria' }
  return { quality: (100 * weightedSum) / weightSum }
}

/**
 * Score one OAR case with Eq. 19.
 * @param criteria - The case's criteria with their published pools.
 * @param scores - Judge scores keyed by metric id.
 * @returns Quality rounded to one decimal, or null with a reason when the case cannot be scored.
 */
export function scoreOarCase(
  criteria: readonly OarCriterion[],
  scores: CaseScores,
): { quality: number | null; reason?: string } {
  const applicable: { criterion: OarCriterion; score: RubricScore }[] = []
  for (const criterion of criteria) {
    if (!(criterion.metricId in scores)) return { quality: null, reason: `missing score for ${criterion.metricId}` }
    const score = scores[criterion.metricId]
    if (score === null || score === undefined) continue
    applicable.push({ criterion, score })
  }
  if (applicable.length === 0) return { quality: null, reason: 'no applicable criteria' }

  const groups = new Set(applicable.map(item => item.criterion.group))
  const poolTotal = [...groups].reduce((sum, group) => sum + OAR_POOLS[group], 0)
  const scale = 1 / poolTotal

  let weightedSum = 0
  for (const group of groups) {
    const members = applicable.filter(item => item.criterion.group === group)
    const groupWeight = OAR_POOLS[group] * scale
    if (group !== 'argument') {
      const each = groupWeight / members.length
      for (const member of members) weightedSum += each * member.score
      continue
    }
    const types = new Map<string, typeof members>()
    for (const member of members) {
      const type = argumentType(member.criterion.metricId)
      const bucket = types.get(type) ?? []
      bucket.push(member)
      types.set(type, bucket)
    }
    const typeWeight = groupWeight / types.size
    for (const bucket of types.values()) {
      const each = typeWeight / bucket.length
      for (const member of bucket) weightedSum += each * member.score
    }
  }
  return { quality: Math.round(weightedSum * 1000) / 10 }
}

function argumentType(metricId: string): string {
  const match = /^(G6\.\d+)/.exec(metricId)
  return match?.[1] ?? metricId
}

/**
 * Aggregate case outcomes into the report metrics.
 * @param outcomes - Per-case outcomes.
 * @param threshold - Pass threshold on the 0-100 scale; omitted reports mean quality only.
 * @returns Metric rows.
 */
export function summarize(
  outcomes: readonly CaseOutcome[],
  threshold: number | undefined,
): { metrics: { name: string; value: number }[]; scored: number } {
  const scoredOutcomes = outcomes.filter(outcome => outcome.quality !== null)
  const meanQuality = scoredOutcomes.length === 0
    ? 0
    : scoredOutcomes.reduce((sum, outcome) => sum + (outcome.quality ?? 0), 0) / scoredOutcomes.length
  const metrics = [{ name: 'mean quality', value: meanQuality }]
  if (threshold !== undefined) {
    const passing = outcomes.filter(outcome => outcome.quality !== null && outcome.quality >= threshold).length
    metrics.push({ name: 'pass rate', value: (100 * passing) / outcomes.length })
  }
  return { metrics, scored: scoredOutcomes.length }
}

function requireString(record: Record<string, unknown>, field: string, file: string, index: number): string {
  const value = record[field]
  if (typeof value !== 'string' || value === '') throw new Error(`${file}:${index + 1}: ${field} must be a non-empty string`)
  return value
}

/** Load drafting cases as weighted criteria and an id. */
function loadDrafting(file: string): { caseId: string; criteria: DraftCriterion[] }[] {
  return readJsonl(file).map((value, index) => {
    if (!isRecord(value)) throw new Error(`${file}:${index + 1}: record must be a JSON object`)
    const fields = value['document_fields']
    if (!isRecord(fields)) throw new Error(`${file}:${index + 1}: document_fields must be an object`)
    const caseId = requireString(fields, 'case_id', file, index)
    const criteria: DraftCriterion[] = []
    for (const field of ['general_rubrics', 'differential_rubrics']) {
      const rubrics = value[field]
      if (!Array.isArray(rubrics)) throw new Error(`${file}:${index + 1}: ${field} must be an array`)
      for (const [rubricIndex, rubric] of rubrics.entries()) {
        if (!isRecord(rubric)) throw new Error(`${file}:${index + 1}: ${field}[${rubricIndex}] must be an object`)
        const name = requireString(rubric, 'rubric_name', file, index)
        const weight = rubric['weight']
        if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0) {
          throw new Error(`${file}:${index + 1}: ${field}[${rubricIndex}].weight must be a non-negative number`)
        }
        criteria.push({ name, weight })
      }
    }
    const names = new Set(criteria.map(criterion => criterion.name))
    if (names.size !== criteria.length) throw new Error(`${file}:${index + 1}: duplicate rubric_name in case ${caseId}`)
    return { caseId, criteria }
  })
}

/** Load OAR cases as pooled criteria and an id. */
function loadOar(file: string): { caseId: string; criteria: OarCriterion[] }[] {
  return loadOarRecords(file).map((record) => {
    const criteria = record.rubrics.map((rubric): OarCriterion => {
      const metricId = rubric['metric_id']
      if (typeof metricId !== 'string' || metricId === '') {
        throw new Error(`${file}: case ${record.caseId} rubric metric_id must be a non-empty string`)
      }
      const group = rubric['weight_group']
      if (group !== 'foundation' && group !== 'amendment' && group !== 'argument') {
        throw new Error(`${file}: case ${record.caseId} ${metricId} has unknown weight_group ${String(group)}`)
      }
      return { metricId, group }
    })
    return { caseId: record.caseId, criteria }
  })
}

/** Read and validate the judge scores file. */
function loadScores(file: string): ScoresFile {
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
  if (!isRecord(parsed)) throw new Error(`${file}: top-level value must be an object keyed by case id`)
  const out: Record<string, CaseScores> = {}
  for (const [caseId, value] of Object.entries(parsed)) {
    if (!isRecord(value)) throw new Error(`${file}: case ${caseId} must map to an object of criterion scores`)
    const scores: Record<string, RubricScore | null> = {}
    for (const [criterion, score] of Object.entries(value)) {
      if (score !== null && score !== 0 && score !== 0.5 && score !== 1) {
        throw new Error(`${file}: case ${caseId} criterion ${criterion} must be 0, 0.5, 1, or null`)
      }
      scores[criterion] = score
    }
    out[caseId] = scores
  }
  return out
}

/** Render the report as Markdown. */
function renderMarkdown(report: RubricReport): string {
  const lines = [
    `# PatentBench — ${report.dataset}`,
    '',
    `- Dataset: \`${report.datasetFile}\` (${report.samplesInDataset} cases)`,
    `- Scores: \`${report.scoresFile}\``,
    `- Threshold: ${report.threshold === undefined ? 'not set (pass rate omitted)' : report.threshold}`,
    `- Cases scored: ${report.samplesScored}`,
    `- Cases unscored: ${report.samplesUnscored.length}`,
    '',
    '| Metric | Value |',
    '| --- | ---: |',
  ]
  for (const metric of report.metrics) lines.push(`| ${metric.name} | ${metric.value.toFixed(2)} |`)
  if (report.samplesUnscored.length > 0) {
    lines.push('', 'Unscored cases:', '', ...report.samplesUnscored.map(caseId => `- ${caseId}`))
  }
  return `${lines.join('\n')}\n`
}

/**
 * Evaluate a run.
 * @param cases - Loaded cases with criteria.
 * @param scores - Judge scores.
 * @param threshold - Optional pass threshold on 0-100.
 * @param scoreCase - Per-case scorer for the suite.
 * @returns Outcomes and aggregated metrics.
 */
function evaluate<Criterion extends DraftCriterion | OarCriterion>(
  cases: readonly { caseId: string; criteria: readonly Criterion[] }[],
  scores: ScoresFile,
  threshold: number | undefined,
  scoreCase: (criteria: readonly Criterion[], scores: CaseScores) => { quality: number | null; reason?: string },
): { outcomes: CaseOutcome[]; metrics: { name: string; value: number }[]; scored: number } {
  const outcomes: CaseOutcome[] = cases.map((item) => {
    const caseScores = scores[item.caseId]
    if (caseScores === undefined) return { caseId: item.caseId, quality: null, reason: 'no scores submitted' }
    const result = scoreCase(item.criteria, caseScores)
    if (result.quality === null) {
      const unscored: CaseOutcome = { caseId: item.caseId, quality: null }
      if (result.reason !== undefined) return { ...unscored, reason: result.reason }
      return unscored
    }
    return { caseId: item.caseId, quality: result.quality }
  })
  const { metrics, scored } = summarize(outcomes, threshold)
  return { outcomes, metrics, scored }
}

/**
 * Evaluate a drafting run.
 * @param cases - Drafting cases with weighted criteria.
 * @param scores - Judge scores keyed by case id.
 * @param threshold - Optional pass threshold on 0-100.
 * @returns Outcomes and aggregated metrics.
 */
export function evaluateDrafting(
  cases: readonly { caseId: string; criteria: readonly DraftCriterion[] }[],
  scores: ScoresFile,
  threshold: number | undefined,
): { outcomes: CaseOutcome[]; metrics: { name: string; value: number }[]; scored: number } {
  return evaluate(cases, scores, threshold, (criteria, caseScores) => scoreDraftingCase(criteria, caseScores))
}

/**
 * Evaluate an OAR run.
 * @param cases - OAR cases with pooled criteria.
 * @param scores - Judge scores keyed by case id.
 * @param threshold - Optional pass threshold on 0-100.
 * @returns Outcomes and aggregated metrics.
 */
export function evaluateOar(
  cases: readonly { caseId: string; criteria: readonly OarCriterion[] }[],
  scores: ScoresFile,
  threshold: number | undefined,
): { outcomes: CaseOutcome[]; metrics: { name: string; value: number }[]; scored: number } {
  return evaluate(cases, scores, threshold, (criteria, caseScores) => scoreOarCase(criteria, caseScores))
}

const USAGE = `Score patent drafting or Office Action response outputs from judge scores.

Usage:
  pnpm exec tsx scripts/patent-bench/rubric.ts --dataset <drafting|oar> --scores <scores.json> [options]

Input: { "<case id>": { "<rubric_name or metric_id>": 0 | 0.5 | 1 | null } }
  null marks a criterion as not applicable for that case.

Options:
  --file <path>     Dataset JSONL (default .dsh-work/patent-bench/<dataset>/test.jsonl)
  --scores <path>   Judge scores (required)
  --threshold <n>   Pass threshold on the 0-100 scale (oar defaults to 80; drafting has no published threshold)
  --format <fmt>    markdown (default) or json
  --out <path>      Also write the JSON report here
  --help            Show this help
`

type Options = {
  readonly dataset: 'drafting' | 'oar'
  readonly file: string
  readonly scores: string
  readonly threshold?: number
  readonly format: 'markdown' | 'json'
  readonly out?: string
}

function parseArgs(argv: readonly string[]): Options | 'help' {
  let dataset: 'drafting' | 'oar' | undefined
  let file: string | undefined
  let scores: string | undefined
  let threshold: number | undefined
  let format: 'markdown' | 'json' = 'markdown'
  let out: string | undefined
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help') return 'help'
    const value = argv[index + 1]
    if (arg === '--dataset' || arg === '--file' || arg === '--scores' || arg === '--threshold' || arg === '--format' || arg === '--out') {
      if (value === undefined) throw new Error(`${arg} requires a value`)
      index += 1
    }
    switch (arg) {
      case '--dataset':
        if (value !== 'drafting' && value !== 'oar') throw new Error('--dataset must be drafting or oar')
        dataset = value
        break
      case '--file':
        file = value
        break
      case '--scores':
        scores = value
        break
      case '--threshold':
        threshold = Number(value)
        if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
          throw new Error('--threshold must be between 0 and 100')
        }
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
  if (dataset === undefined) throw new Error(`--dataset is required\n\n${USAGE}`)
  if (scores === undefined) throw new Error(`--scores is required\n\n${USAGE}`)
  if (dataset === 'oar' && threshold === undefined) threshold = 80
  const base: Options = {
    dataset,
    file: file ?? `.dsh-work/patent-bench/${dataset}/test.jsonl`,
    scores,
    format,
  }
  const withThreshold = threshold === undefined ? base : { ...base, threshold }
  return out === undefined ? withThreshold : { ...withThreshold, out }
}

function main(argv: readonly string[]): number {
  const options = parseArgs(argv)
  if (options === 'help') {
    process.stdout.write(USAGE)
    return 0
  }
  const scores = loadScores(options.scores)
  const evaluated = options.dataset === 'drafting'
    ? evaluateDrafting(loadDrafting(options.file), scores, options.threshold)
    : evaluateOar(loadOar(options.file), scores, options.threshold)
  const { outcomes, metrics, scored } = evaluated
  const report: RubricReport = {
    dataset: options.dataset,
    datasetFile: options.file,
    scoresFile: options.scores,
    ...(options.threshold === undefined ? {} : { threshold: options.threshold }),
    samplesInDataset: outcomes.length,
    samplesScored: scored,
    samplesUnscored: outcomes.filter(outcome => outcome.quality === null).map(outcome => outcome.caseId),
    metrics,
  }
  emitReport(report, options.format, renderMarkdown(report), options.out)
  return 0
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) runCli(main)
