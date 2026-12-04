/**
 * Summarize the plan selections that `patent_workflow_run` writes to
 * `data/cases/<caseId>/outputs/plan-selection.json`.
 *
 * The shipped patent preset runs `enforce`, so the report audits recorded
 * selections: fallback rate, how often a run dropped an analysis stage, cases
 * left without any analyzed ground, and the disposition distribution. A fallback
 * means the coverage table missed an asserted ground and the run executed every
 * analysis stage, so a high fallback rate costs extra model calls rather than
 * under-selecting.
 *
 * Usage: `pnpm run patent-plan-shadow-report [case-root] [--json]`
 * (`case-root` defaults to `data/cases`).
 */

import { globSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const REPORT = 'patent-plan-shadow-report'

type ShadowFallback = 'none' | 'all-unknown-ground' | 'empty-signal'
type ShadowMode = 'shadow' | 'enforce'
type ShadowDisposition = 'analyzed' | 'not-analyzed' | 'handled-by-draft' | 'handled-by-deterministic' | 'unknown'

/** The fields this report reads from one persisted plan selection. */
interface ShadowSelection {
  planId: string
  mode: ShadowMode
  applied: boolean
  executed: readonly string[]
  skipped: ReadonlyArray<{ reasonCode: string; groundIds: readonly string[] }>
  grounds: ReadonlyArray<{ disposition: ShadowDisposition }>
  fallback: ShadowFallback
  signalSource: 'grounds_text' | 'input'
}

const FALLBACKS: readonly ShadowFallback[] = ['none', 'all-unknown-ground', 'empty-signal']
const MODES: readonly ShadowMode[] = ['shadow', 'enforce']
const DISPOSITIONS: readonly ShadowDisposition[] = [
  'analyzed',
  'not-analyzed',
  'handled-by-draft',
  'handled-by-deterministic',
  'unknown',
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && allowed.includes(value as T)
}

/**
 * Narrow one persisted file into the fields the report aggregates.
 * @param value - parsed JSON from a plan-selection file.
 * @returns the selection, or undefined when the file does not carry the contract.
 */
function parseSelection(value: unknown): ShadowSelection | undefined {
  if (!isRecord(value)) return undefined
  const { planId, mode, applied, executed, skipped, grounds, fallback, signalSource } = value
  if (typeof planId !== 'string' || planId === '') return undefined
  if (!oneOf(mode, MODES) || typeof applied !== 'boolean') return undefined
  if (!isStringArray(executed)) return undefined
  if (!Array.isArray(skipped) || !skipped.every(item => isRecord(item)
    && typeof item['reasonCode'] === 'string'
    && isStringArray(item['groundIds']))) return undefined
  if (!Array.isArray(grounds) || !grounds.every(item => isRecord(item) && oneOf(item['disposition'], DISPOSITIONS))) return undefined
  if (!oneOf(fallback, FALLBACKS)) return undefined
  if (!oneOf(signalSource, ['grounds_text', 'input'] as const)) return undefined
  return {
    planId,
    mode,
    applied,
    executed,
    skipped: skipped as ShadowSelection['skipped'],
    grounds: grounds as ShadowSelection['grounds'],
    fallback,
    signalSource,
  }
}

/** Aggregated counts for one report run. */
interface Summary {
  plans: number
  invalid: number
  fallbacks: Record<ShadowFallback, number>
  modes: Record<ShadowMode, number>
  dispositions: Record<ShadowDisposition, number>
  skipReasons: Record<string, number>
  signalSources: Record<'grounds_text' | 'input', number>
  wouldSkip: number
  skippedStages: number
  noAnalyzedGround: number
  unknownGrounds: number
  unknownCases: number
}

function emptySummary(): Summary {
  return {
    plans: 0,
    invalid: 0,
    fallbacks: { none: 0, 'all-unknown-ground': 0, 'empty-signal': 0 },
    modes: { shadow: 0, enforce: 0 },
    dispositions: {
      analyzed: 0,
      'not-analyzed': 0,
      'handled-by-draft': 0,
      'handled-by-deterministic': 0,
      unknown: 0,
    },
    skipReasons: {},
    signalSources: { grounds_text: 0, input: 0 },
    wouldSkip: 0,
    skippedStages: 0,
    noAnalyzedGround: 0,
    unknownGrounds: 0,
    unknownCases: 0,
  }
}

function add(counts: Record<string, number>, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1
}

function summarize(selections: readonly ShadowSelection[]): Summary {
  const summary = emptySummary()
  for (const selection of selections) {
    summary.plans += 1
    summary.fallbacks[selection.fallback] += 1
    summary.modes[selection.mode] += 1
    summary.signalSources[selection.signalSource] += 1
    if (selection.skipped.length > 0) summary.wouldSkip += 1
    summary.skippedStages += selection.skipped.length
    for (const skipped of selection.skipped) add(summary.skipReasons, skipped.reasonCode)
    for (const ground of selection.grounds) summary.dispositions[ground.disposition] += 1
    const unknown = selection.grounds.filter(ground => ground.disposition === 'unknown').length
    summary.unknownGrounds += unknown
    if (unknown > 0) summary.unknownCases += 1
    if (!selection.grounds.some(ground => ground.disposition === 'analyzed')) summary.noAnalyzedGround += 1
  }
  return summary
}

function rate(count: number, total: number): string {
  return total === 0 ? '0.0%' : `${((count / total) * 100).toFixed(1)}%`
}

function render(summary: Summary, root: string): string {
  const lines = [`${REPORT}: ${String(summary.plans)} 个计划记录（${root}）`]
  const fallbackTotal = summary.fallbacks['all-unknown-ground'] + summary.fallbacks['empty-signal']
  lines.push(`  回退: ${String(fallbackTotal)} (${rate(fallbackTotal, summary.plans)})`
    + ` — empty-signal=${String(summary.fallbacks['empty-signal'])}`
    + `, all-unknown-ground=${String(summary.fallbacks['all-unknown-ground'])}`)
  lines.push(`  会跳过阶段: ${String(summary.wouldSkip)} (${rate(summary.wouldSkip, summary.plans)})；跳过阶段数 ${String(summary.skippedStages)}`)
  lines.push(`  无已分析理由: ${String(summary.noAnalyzedGround)} (${rate(summary.noAnalyzedGround, summary.plans)})`)
  lines.push(`  未登记理由: ${String(summary.unknownGrounds)} 个，涉及 ${String(summary.unknownCases)} 个案卷`)
  lines.push(`  模式: shadow=${String(summary.modes.shadow)}, enforce=${String(summary.modes.enforce)}`)
  lines.push('  理由处置: ' + DISPOSITIONS.map(item => `${item}=${String(summary.dispositions[item])}`).join(', '))
  const reasons = Object.entries(summary.skipReasons).sort(([a], [b]) => a.localeCompare(b))
  lines.push(`  跳过原因: ${reasons.length === 0 ? '(无)' : reasons.map(([key, value]) => `${key}=${String(value)}`).join(', ')}`)
  lines.push(`  信号来源: grounds_text=${String(summary.signalSources.grounds_text)}, input=${String(summary.signalSources.input)}`)
  if (summary.invalid > 0) lines.push(`  无法解析: ${String(summary.invalid)} 个文件`)
  return lines.join('\n')
}

/**
 * Read every plan selection under the case root and aggregate the shadow metrics.
 * @param root - case root containing `<caseId>/outputs/plan-selection.json`.
 * @param asJson - print the summary as JSON instead of text.
 */
function main(root: string, asJson: boolean): void {
  const files = globSync(join(root, '*', 'outputs', 'plan-selection.json')).sort()
  const selections: ShadowSelection[] = []
  let invalid = 0
  for (const file of files) {
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      // A truncated or non-JSON artifact is counted and skipped; one bad file
      // must not hide the rest of the docket.
      invalid += 1
      continue
    }
    const selection = parseSelection(parsed)
    if (selection === undefined) {
      invalid += 1
      continue
    }
    selections.push(selection)
  }
  const summary = summarize(selections)
  summary.invalid = invalid
  if (asJson) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    console.log(render(summary, root))
  }
  if (summary.plans === 0) {
    console.log(`${REPORT}: 没有计划记录；先运行一份带 caseId 的无效或复审案卷。`)
  }
  if (invalid > 0) process.exitCode = 1
}

const args = process.argv.slice(2)
const asJson = args.includes('--json')
const root = resolve(args.find(item => !item.startsWith('--')) ?? join('data', 'cases'))
main(root, asJson)
