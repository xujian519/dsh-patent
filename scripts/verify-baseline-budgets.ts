/**
 * Recorded-baseline budgets: a recorded allowance may shrink, never grow.
 *
 * Each gate that records its existing findings in a `scripts/` baseline rejects a finding its
 * baseline does not allow, and every baseline file can still be edited to allow more. This gate
 * measures each baseline and fails when one exceeds the ceiling recorded in
 * `scripts/baseline-budgets.json`, so allowing a new finding is a reviewed ceiling change rather
 * than an edit inside a JSON file. A baseline under its ceiling reports how far the ceiling can
 * come down; lowering it is the retirement step a follow-up change makes.
 * @module scripts/verify-baseline-budgets
 */

import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'

/** Gate name that prefixes every diagnostic. */
const GATE = 'verify-baseline-budgets'

/** Repository-relative directory holding the recorded baselines. */
export const BASELINE_DIR = 'scripts'

/** Repository-relative path of the ceiling manifest. */
export const MANIFEST_PATH = 'scripts/baseline-budgets.json'

/** Every metric a baseline can be measured by. */
const METRICS = ['recorded-counts', 'array-lengths', 'key-counts', 'skip-budget'] as const

/** How one baseline's recorded size is measured. */
export type BudgetMetric = (typeof METRICS)[number]

/** One baseline's metric and the highest value each of its measurements may reach. */
export interface BaselineBudget {
  /** Metric that measures this baseline. */
  metric: BudgetMetric
  /** Highest value each measurement may reach, keyed by measurement name. */
  ceiling: Record<string, number>
}

/** Every baseline this gate measures, and the ones it leaves to their own gate. */
export interface BaselineBudgets {
  /** Measured baselines, keyed by repository-relative path. */
  budgets: Record<string, BaselineBudget>
  /** Baselines no metric fits, keyed by repository-relative path, each with its reason. */
  exempt: Record<string, string>
}

/** One baseline's measurements, keyed by measurement name. */
export type BaselineMeasurement = Record<string, number>

/** One gate run's measurements and the ceilings that can come down. */
export interface BaselineBudgetReport {
  /** Each measured baseline's measurements, keyed by repository-relative path. */
  measurements: Record<string, BaselineMeasurement>
  /** One line per ceiling that sits above the measured value. */
  shrinkable: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMetric(value: unknown): value is BudgetMetric {
  return typeof value === 'string' && METRICS.some(metric => metric === value)
}

/**
 * Sum every positive integer leaf, which is how an inventory baseline counts its allowances.
 * @param value - parsed baseline value.
 * @returns the number of recorded allowances.
 */
function sumRecordedCounts(value: unknown): number {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? value : 0
  if (Array.isArray(value)) return value.reduce<number>((total, entry) => total + sumRecordedCounts(entry), 0)
  if (isRecord(value)) return Object.values(value).reduce<number>((total, entry) => total + sumRecordedCounts(entry), 0)
  return 0
}

/**
 * Measure one parsed baseline.
 * @param value - parsed baseline JSON.
 * @param metric - metric that measures this baseline.
 * @returns each measurement this metric produces, keyed by name.
 * @throws when the baseline is not a JSON object.
 */
export function measureBaseline(value: unknown, metric: BudgetMetric): BaselineMeasurement {
  if (!isRecord(value)) throw new Error(`${GATE}: a baseline must be a JSON object`)
  if (metric === 'recorded-counts') return { allowances: sumRecordedCounts(value) }
  const measured: BaselineMeasurement = {}
  for (const [key, entry] of Object.entries(value)) {
    if (metric === 'array-lengths' && Array.isArray(entry)) measured[key] = entry.length
    if (metric === 'key-counts' && isRecord(entry)) measured[key] = Object.keys(entry).length
    if (metric === 'skip-budget' && isRecord(entry) && typeof entry['skipped'] === 'number') {
      measured[key] = entry['skipped']
    }
  }
  return measured
}

/**
 * List every recorded baseline this gate covers.
 * @param repoRoot - repository root holding `scripts/`.
 * @returns sorted repository-relative baseline paths.
 */
export function listBaselines(repoRoot: string): string[] {
  return readdirSync(resolve(repoRoot, BASELINE_DIR))
    .filter(name => name.includes('baseline') && name.endsWith('.json'))
    .map(name => `${BASELINE_DIR}/${name}`)
    .filter(path => path !== MANIFEST_PATH)
    .sort()
}

/**
 * Read and validate the ceiling manifest.
 * @param repoRoot - repository root holding the manifest.
 * @returns the recorded budgets and exemptions.
 * @throws when the manifest is malformed.
 */
export function readBudgets(repoRoot: string): BaselineBudgets {
  const value: unknown = JSON.parse(readFileSync(resolve(repoRoot, MANIFEST_PATH), 'utf8'))
  if (!isRecord(value) || !isRecord(value['budgets']) || !isRecord(value['exempt'])) {
    throw new Error(`${GATE}: ${MANIFEST_PATH} must hold budgets and exempt objects`)
  }
  const budgets: Record<string, BaselineBudget> = {}
  for (const [path, entry] of Object.entries(value['budgets'])) {
    const metric = isRecord(entry) ? entry['metric'] : undefined
    const ceiling = isRecord(entry) ? entry['ceiling'] : undefined
    if (!isMetric(metric) || !isRecord(ceiling)) throw new Error(`${GATE}: invalid budget: ${path}`)
    const limits: Record<string, number> = {}
    for (const [key, limit] of Object.entries(ceiling)) {
      if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 0) {
        throw new Error(`${GATE}: invalid ceiling: ${path}:${key}`)
      }
      limits[key] = limit
    }
    budgets[path] = { metric, ceiling: limits }
  }
  const exempt: Record<string, string> = {}
  for (const [path, reason] of Object.entries(value['exempt'])) {
    if (typeof reason !== 'string' || reason.trim() === '') throw new Error(`${GATE}: invalid exemption reason: ${path}`)
    exempt[path] = reason
  }
  return { budgets, exempt }
}

/**
 * Verify every recorded baseline against its ceiling.
 * @param repoRoot - repository root holding `scripts/`.
 * @returns each measured baseline's measurements and the ceilings that can come down.
 * @throws when a baseline is unregistered, missing, or above its ceiling.
 */
export function verifyBaselineBudgets(repoRoot: string): BaselineBudgetReport {
  const { budgets, exempt } = readBudgets(repoRoot)
  const present = listBaselines(repoRoot)
  const problems: string[] = []
  for (const path of present) {
    if (budgets[path] === undefined && exempt[path] === undefined) {
      problems.push(`${path} has neither a budget nor an exemption reason`)
    }
    if (budgets[path] !== undefined && exempt[path] !== undefined) {
      problems.push(`${path} is recorded as both a budget and an exemption`)
    }
  }
  for (const path of [...Object.keys(budgets), ...Object.keys(exempt)]) {
    if (!present.includes(path)) problems.push(`${path} is recorded in the manifest but absent from ${BASELINE_DIR}/`)
  }
  const measurements: Record<string, BaselineMeasurement> = {}
  const shrinkable: string[] = []
  for (const [path, budget] of Object.entries(budgets)) {
    if (!present.includes(path) || exempt[path] !== undefined) continue
    const measured = measureBaseline(JSON.parse(readFileSync(resolve(repoRoot, path), 'utf8')), budget.metric)
    measurements[path] = measured
    for (const [key, count] of Object.entries(measured)) {
      const ceiling = budget.ceiling[key]
      if (ceiling === undefined) problems.push(`${path} measures ${key} = ${String(count)} with no ceiling`)
      else if (count > ceiling) problems.push(`${path} measures ${key} = ${String(count)} above its ceiling ${String(ceiling)}`)
      else if (count < ceiling) shrinkable.push(`${path} can lower ${key} from ${String(ceiling)} to ${String(count)}`)
    }
    for (const key of Object.keys(budget.ceiling)) {
      if (measured[key] === undefined) problems.push(`${path} records a ceiling for ${key}, which its metric does not measure`)
    }
  }
  if (problems.length > 0) {
    throw new Error(`${GATE}: recorded baselines exceed their budgets\n${problems.map(problem => `  ${problem}`).join('\n')}`)
  }
  return { measurements, shrinkable }
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) {
  try {
    const { shrinkable } = verifyBaselineBudgets(resolve(import.meta.dirname, '..'))
    console.log(`${GATE}: every recorded baseline is within its ceiling.`)
    for (const hint of shrinkable) console.log(`  ${hint}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
